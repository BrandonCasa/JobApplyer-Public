import { request } from 'node:http';
import { createServer } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import {
  authorizeMailbox,
  type MailToken,
  type MailTokenVault,
  validMailToken,
} from '../../src/main/mailbox/oauth';
import { GmailMailbox, type MailMessage, OutlookMailbox } from '../../src/main/mailbox/providers';
import { correlateVerification } from '../../src/main/mailbox/verification';

const token: MailToken = {
  accessToken: 'test-access',
  refreshToken: 'test-refresh',
  expiresAt: Date.now() + 300_000,
  scopes: ['Mail.Read'],
};

function vault(initial: MailToken | null = token): MailTokenVault {
  let saved = initial;
  return {
    read: async () => saved,
    write: async (_provider, next) => {
      saved = next;
    },
    remove: async () => {
      saved = null;
    },
  };
}

function response(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200 });
}

function loopbackRequest(callback: URL, host: string, hostHeader = callback.host): Promise<number> {
  return new Promise((resolve, reject) => {
    const connection = request(
      {
        hostname: host,
        port: callback.port,
        path: `${callback.pathname}${callback.search}`,
        headers: { host: hostHeader },
        agent: false,
      },
      (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode ?? 0));
      },
    );
    connection.on('error', reject);
    connection.end();
  });
}

async function availableLoopbacks(): Promise<string[]> {
  // Probe OS support independently: a failed OAuth listener must still fail the test.
  const probe = createServer();
  const ipv6 = await new Promise<boolean>((resolve, reject) => {
    probe.once('error', (error) => {
      const code = 'code' in error ? error.code : undefined;
      if (code === 'EAFNOSUPPORT' || code === 'EADDRNOTAVAIL' || code === 'EPROTONOSUPPORT')
        resolve(false);
      else reject(error);
    });
    probe.listen({ host: '::1', port: 0, ipv6Only: true }, () => {
      probe.close((error) => (error ? reject(error) : resolve(true)));
    });
  });
  return ipv6 ? ['127.0.0.1', '::1'] : ['127.0.0.1'];
}

describe('mailbox authorization', () => {
  it('uses PKCE, state, and a loopback callback', async () => {
    let requestedUrl = '';
    const transport = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = new URLSearchParams(String(init?.body));
      expect(body.get('code')).toBe('oauth-code');
      expect(body.get('code_verifier')).toMatch(/^[\w-]{40,}$/);
      expect(body.get('redirect_uri')).toMatch(
        /^http:\/\/127\.0\.0\.1:\d+\/mailbox\/gmail\/callback$/,
      );
      return response({ access_token: 'connected', refresh_token: 'refresh', expires_in: 3600 });
    });
    const connected = await authorizeMailbox(
      'gmail',
      { clientId: 'desktop-client' },
      {
        fetch: transport as typeof fetch,
        openExternal: async (url) => {
          requestedUrl = url;
          const auth = new URL(url);
          expect(auth.searchParams.get('code_challenge_method')).toBe('S256');
          expect(auth.searchParams.get('scope')).toContain('gmail.readonly');
          const callback = new URL(auth.searchParams.get('redirect_uri') ?? '');
          const forged = new URL(callback);
          forged.searchParams.set('state', 'wrong-state');
          forged.searchParams.set('code', 'forged-code');
          expect((await fetch(forged)).status).toBe(400);
          callback.searchParams.set('state', auth.searchParams.get('state') ?? '');
          callback.searchParams.set('code', 'oauth-code');
          const result = await fetch(callback);
          expect(result.status).toBe(200);
          expect(await result.text()).toContain('Return to JobApplyer to check the connection');
        },
      },
    );
    expect(new URL(requestedUrl).hostname).toBe('accounts.google.com');
    expect(connected.refreshToken).toBe('refresh');
  });

  it('reports a safe provider error when Google rejects an authorization code', async () => {
    await expect(
      authorizeMailbox(
        'gmail',
        { clientId: 'desktop-client' },
        {
          fetch: (async () =>
            new Response(JSON.stringify({ error: 'invalid_grant' }), {
              status: 400,
            })) as typeof fetch,
          openExternal: async (value) => {
            const auth = new URL(value);
            const callback = new URL(auth.searchParams.get('redirect_uri') ?? '');
            callback.searchParams.set('state', auth.searchParams.get('state') ?? '');
            callback.searchParams.set('code', 'oauth-code');
            await fetch(callback);
          },
        },
      ),
    ).rejects.toThrow('Mailbox authorization failed (400: invalid_grant)');
  });

  it('includes an optional Gmail client secret in authorization and refresh exchanges', async () => {
    const authorization = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = new URLSearchParams(String(init?.body));
      expect(body.get('client_secret')).toBe('web-client-secret');
      return response({ access_token: 'connected', refresh_token: 'refresh', expires_in: 3600 });
    });
    const connected = await authorizeMailbox(
      'gmail',
      { clientId: 'web-client', clientSecret: 'web-client-secret' },
      {
        fetch: authorization as typeof fetch,
        openExternal: async (value) => {
          const auth = new URL(value);
          const callback = new URL(auth.searchParams.get('redirect_uri') ?? '');
          callback.searchParams.set('state', auth.searchParams.get('state') ?? '');
          callback.searchParams.set('code', 'oauth-code');
          await fetch(callback);
        },
      },
    );
    await validMailToken(
      'gmail',
      { clientId: 'web-client', clientSecret: 'web-client-secret' },
      vault({ ...connected, expiresAt: Date.now() - 1 }),
      authorization as typeof fetch,
    );
    expect(authorization).toHaveBeenCalledTimes(2);
  });

  it('retains refresh tokens when a provider rotates only the access token', async () => {
    const storage = vault({ ...token, expiresAt: Date.now() - 1 });
    const value = await validMailToken(
      'outlook',
      { clientId: 'public-client' },
      storage,
      vi.fn(async () => response({ access_token: 'new-access', expires_in: 3600 })) as typeof fetch,
    );
    expect(value).toBe('new-access');
    expect((await storage.read('outlook'))?.refreshToken).toBe('test-refresh');
  });

  it('uses a localhost redirect for Outlook public-client registration', async () => {
    const connected = await authorizeMailbox(
      'outlook',
      { clientId: 'outlook-client' },
      {
        fetch: (async () =>
          response({ access_token: 'outlook-access', expires_in: 3600 })) as typeof fetch,
        openExternal: async (value) => {
          const auth = new URL(value);
          expect(auth.hostname).toBe('login.microsoftonline.com');
          expect(auth.searchParams.get('scope')).toContain('Mail.Read');
          const callback = new URL(auth.searchParams.get('redirect_uri') ?? '');
          expect(callback.hostname).toBe('localhost');
          callback.searchParams.set('state', auth.searchParams.get('state') ?? '');
          callback.searchParams.set('code', 'outlook-code');
          expect((await fetch(callback)).status).toBe(200);
        },
      },
    );
    expect(connected.accessToken).toBe('outlook-access');
  });

  it('accepts Outlook callbacks over both loopback families with the same localhost authority', async () => {
    const hosts = await availableLoopbacks();
    let savedCallback: URL | undefined;
    const transport = vi.fn(async () => response({ access_token: 'connected', expires_in: 3600 }));
    await authorizeMailbox(
      'outlook',
      { clientId: 'outlook-client' },
      {
        fetch: transport,
        openExternal: async (value) => {
          const auth = new URL(value);
          const callback = new URL(auth.searchParams.get('redirect_uri') ?? '');
          savedCallback = callback;
          callback.searchParams.set('state', 'wrong-state');
          callback.searchParams.set('code', 'outlook-code');
          for (const host of hosts) {
            expect(await loopbackRequest(callback, host)).toBe(400);
            expect(await loopbackRequest(callback, host, `attacker.test:${callback.port}`)).toBe(
              404,
            );
          }
          callback.searchParams.set('state', auth.searchParams.get('state') ?? '');
          for (const host of hosts) {
            expect(await loopbackRequest(callback, host)).toBe(200);
          }
        },
      },
    );
    expect(transport).toHaveBeenCalledOnce();
    if (!savedCallback) throw new Error('Authorization did not open the browser');
    for (const host of hosts) {
      await expect(loopbackRequest(savedCallback, host)).rejects.toMatchObject({
        code: 'ECONNREFUSED',
      });
    }
  });

  it('closes both Outlook loopbacks when opening the browser fails', async () => {
    const hosts = await availableLoopbacks();
    let savedCallback: URL | undefined;
    await expect(
      authorizeMailbox(
        'outlook',
        { clientId: 'outlook-client' },
        {
          openExternal: async (value) => {
            savedCallback = new URL(new URL(value).searchParams.get('redirect_uri') ?? '');
            throw new Error('Browser failed');
          },
        },
      ),
    ).rejects.toThrow('Browser failed');
    if (!savedCallback) throw new Error('Authorization did not open the browser');
    for (const host of hosts) {
      await expect(loopbackRequest(savedCallback, host)).rejects.toMatchObject({
        code: 'ECONNREFUSED',
      });
    }
  });
});

describe('mailbox providers', () => {
  it('reads a Gmail multipart message without leaking it into a search request', async () => {
    const requests: string[] = [];
    const mailbox = new GmailMailbox({ clientId: 'client' }, vault(), (async (
      url: string | URL | Request,
    ) => {
      requests.push(String(url));
      return requests.length === 1
        ? response({ messages: [{ id: 'abc' }] })
        : response({
            internalDate: String(Date.now()),
            payload: {
              headers: [
                { name: 'From', value: 'Hiring <jobs@example.com>' },
                { name: 'To', value: 'candidate@example.net' },
                { name: 'Subject', value: 'Verify your email' },
              ],
              mimeType: 'multipart/alternative',
              parts: [
                {
                  mimeType: 'text/plain',
                  body: {
                    data: Buffer.from('Your verification code: 123456').toString('base64url'),
                  },
                },
              ],
            },
          });
    }) as typeof fetch);
    const messages = await mailbox.listRecent(Date.now() - 60_000);
    expect(messages[0]?.text).toContain('123456');
    expect(requests[0]).toContain('after%3A');
    expect(requests.join(' ')).not.toContain('candidate@example.net');
  });

  it('requests Outlook body as text and normalizes its recipients', async () => {
    const transport = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({ Prefer: 'outlook.body-content-type="text"' });
      return response({
        value: [
          {
            id: 'graph-id',
            receivedDateTime: new Date().toISOString(),
            subject: 'Confirm your account',
            from: { emailAddress: { address: 'jobs@example.com' } },
            toRecipients: [{ emailAddress: { address: 'candidate@example.net' } }],
            body: { content: 'Your confirmation code: 123456' },
          },
        ],
      });
    });
    const messages = await new OutlookMailbox(
      { clientId: 'client' },
      vault(),
      transport as typeof fetch,
    ).listRecent(Date.now() - 60_000);
    expect(messages[0]?.recipients).toEqual(['candidate@example.net']);
  });
});

describe('verification correlation', () => {
  const message: MailMessage = {
    id: 'one',
    provider: 'gmail',
    sender: 'Hiring <jobs@example.com>',
    recipients: ['candidate@example.net'],
    receivedAt: Date.now(),
    subject: 'Verify your email',
    text: 'Your verification code: 123456',
    links: ['https://example.com/confirm?token=private'],
  };
  const request = {
    recipient: 'candidate@example.net',
    requestedAt: Date.now() - 30_000,
    senderIdentities: ['example.com'],
    allowedOrigins: ['https://example.com'],
    usedMessageIds: new Set<string>(),
  };

  it('accepts a correlated message and returns only its code, link and ID', () => {
    expect(correlateVerification([message], request)).toEqual({
      status: 'found',
      messageId: 'one',
      code: '123456',
      link: 'https://example.com/confirm?token=private',
    });
  });

  it('rejects stale, unrelated, reused and redirect-domain messages', () => {
    expect(
      correlateVerification([{ ...message, receivedAt: request.requestedAt - 31_000 }], request),
    ).toEqual({ status: 'waiting' });
    expect(correlateVerification([{ ...message, sender: 'attacker@other.com' }], request)).toEqual({
      status: 'waiting',
    });
    expect(
      correlateVerification([message], { ...request, usedMessageIds: new Set(['one']) }),
    ).toEqual({ status: 'waiting' });
    expect(
      correlateVerification(
        [{ ...message, text: '', links: ['https://example.com.evil.test/confirm'] }],
        request,
      ),
    ).toEqual({ status: 'waiting' });
  });

  it('pauses for more than one plausible message', () => {
    expect(correlateVerification([message, { ...message, id: 'two' }], request)).toEqual({
      status: 'ambiguous',
      messageIds: ['one', 'two'],
    });
  });

  it('parses a common code-is form and rejects an unsafe verification link', () => {
    expect(
      correlateVerification(
        [{ ...message, text: 'Your code is 654321', links: ['https://evil.test/confirm'] }],
        request,
      ),
    ).toEqual({ status: 'found', messageId: 'one', code: '654321', link: undefined });
  });
});
