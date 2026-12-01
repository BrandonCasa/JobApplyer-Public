import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export type MailProviderId = 'gmail' | 'outlook';

export interface MailToken {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  scopes: string[];
}

export interface MailTokenVault {
  read(provider: MailProviderId): Promise<MailToken | null>;
  write(provider: MailProviderId, token: MailToken): Promise<void>;
  remove(provider: MailProviderId): Promise<void>;
}

export interface OAuthClientConfig {
  clientId: string;
  /** Optional for public desktop clients; required by some confidential web clients. */
  clientSecret?: string;
  /** Outlook tenant; `common` accepts personal and organizational accounts. */
  tenant?: string;
}

export interface OAuthEnvironment {
  openExternal(url: string): Promise<void>;
  fetch?: typeof fetch;
}

const endpoints = {
  gmail: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
  },
  outlook: {
    authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scopes: ['offline_access', 'openid', 'profile', 'Mail.Read'],
  },
} as const;

function base64url(bytes: Buffer): string {
  return bytes.toString('base64url');
}

function sameSecret(actual: string | null, expected: string): boolean {
  if (!actual) return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function providerUrls(provider: MailProviderId, tenant = 'common') {
  if (provider === 'gmail') return endpoints.gmail;
  if (!/^(common|consumers|organizations|[0-9a-f-]{36})$/i.test(tenant))
    throw new Error('Invalid Outlook tenant');
  return {
    ...endpoints.outlook,
    authorize: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
    token: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
  };
}

async function listenLoopback(server: Server, host: string, port: number): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host, port, ipv6Only: host === '::1' }, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  return (server.address() as AddressInfo).port;
}

async function callbackListeners(handler: RequestListener, localhost: boolean) {
  const ipv4 = createServer(handler);
  const servers = [ipv4];
  const close = () => {
    for (const server of servers) server.close();
  };
  try {
    const port = await listenLoopback(ipv4, '127.0.0.1', 0);
    if (localhost) {
      // Browsers and Node can resolve localhost to different address families.
      // Bind both explicit loopbacks, never a wildcard network interface.
      const ipv6 = createServer(handler);
      servers.push(ipv6);
      try {
        await listenLoopback(ipv6, '::1', port);
      } catch (error) {
        const code = error instanceof Error && 'code' in error ? error.code : undefined;
        if (
          typeof code !== 'string' ||
          !['EAFNOSUPPORT', 'EADDRNOTAVAIL', 'EPROTONOSUPPORT'].includes(code)
        )
          throw error;
        // IPv4-only hosts do not have an IPv6 loopback to receive callbacks.
      }
    }
    return { port, close };
  } catch (error) {
    close();
    throw error;
  }
}

async function tokenResponse(
  provider: MailProviderId,
  config: OAuthClientConfig,
  body: URLSearchParams,
  transport: typeof fetch,
  signal?: AbortSignal,
): Promise<MailToken> {
  const urls = providerUrls(provider, config.tenant);
  const response = await transport(urls.token, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
    redirect: 'error',
    signal,
  });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const error = body && typeof body === 'object' && 'error' in body ? body.error : undefined;
    const knownError =
      typeof error === 'string' &&
      [
        'invalid_grant',
        'invalid_client',
        'invalid_request',
        'unauthorized_client',
        'redirect_uri_mismatch',
      ].includes(error)
        ? `: ${error}`
        : '';
    throw new Error(`Mailbox authorization failed (${response.status}${knownError})`);
  }
  const value: unknown = await response.json();
  if (!value || typeof value !== 'object') throw new Error('Invalid mailbox token response');
  const record = value as Record<string, unknown>;
  if (typeof record.access_token !== 'string' || !record.access_token)
    throw new Error('Mailbox provider did not return an access token');
  const expiresIn = Number(record.expires_in);
  return {
    accessToken: record.access_token,
    refreshToken: typeof record.refresh_token === 'string' ? record.refresh_token : undefined,
    expiresAt: Date.now() + (Number.isFinite(expiresIn) ? Math.max(0, expiresIn) : 3600) * 1000,
    scopes: typeof record.scope === 'string' ? record.scope.split(' ') : [...urls.scopes],
  };
}

/** Desktop OAuth uses the system browser and a loopback-only PKCE callback. */
export async function authorizeMailbox(
  provider: MailProviderId,
  config: OAuthClientConfig,
  environment: OAuthEnvironment,
  signal?: AbortSignal,
): Promise<MailToken> {
  if (!config.clientId.trim()) throw new Error('Mailbox OAuth client ID is required');
  signal?.throwIfAborted();
  const urls = providerUrls(provider, config.tenant);
  const state = base64url(randomBytes(32));
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  const path = `/mailbox/${provider}/callback`;
  // Microsoft ignores the random port for registered localhost redirects.
  // The same exception does not apply to a 127.0.0.1 registration.
  const loopbackHost = provider === 'outlook' ? 'localhost' : '127.0.0.1';
  let settle: (value: string) => void = () => {};
  let fail: (reason: Error) => void = () => {};
  const codePromise = new Promise<string>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  // The browser opener can fail before we begin awaiting the callback.
  void codePromise.catch(() => {});
  let expectedHost = '';
  const listeners = await callbackListeners((request, response) => {
    if (request.method !== 'GET' || request.headers.host !== expectedHost) {
      response.writeHead(404).end();
      return;
    }
    const callback = new URL(request.url ?? '/', `http://${expectedHost}`);
    if (callback.pathname !== path) {
      response.writeHead(404).end();
      return;
    }
    if (!sameSecret(callback.searchParams.get('state'), state)) {
      response.writeHead(400).end('Invalid authorization state');
      return;
    }
    const error = callback.searchParams.get('error');
    const code = callback.searchParams.get('code');
    if (error || !code) {
      response.writeHead(400).end('Authorization was not completed');
      fail(new Error('Mailbox authorization was not completed'));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Authorization code received. Return to JobApplyer to check the connection.');
    settle(code);
  }, provider === 'outlook');
  expectedHost = `${loopbackHost}:${listeners.port}`;
  const redirectUri = `http://${expectedHost}${path}`;
  const authUrl = new URL(urls.authorize);
  authUrl.searchParams.set('client_id', config.clientId);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('scope', urls.scopes.join(' '));
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  if (provider === 'gmail') authUrl.searchParams.set('access_type', 'offline');
  const timeout = setTimeout(() => fail(new Error('Mailbox authorization timed out')), 180_000);
  const abort = () => fail(new Error('Mailbox authorization cancelled'));
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    await environment.openExternal(authUrl.toString());
    const code = await codePromise;
    const body = new URLSearchParams({
      client_id: config.clientId,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    });
    if (config.clientSecret) body.set('client_secret', config.clientSecret);
    return await tokenResponse(provider, config, body, environment.fetch ?? fetch, signal);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
    listeners.close();
  }
}

export async function validMailToken(
  provider: MailProviderId,
  config: OAuthClientConfig,
  vault: MailTokenVault,
  transport: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<string> {
  const current = await vault.read(provider);
  if (!current) throw new Error('Mailbox is not connected');
  if (current.expiresAt > Date.now() + 60_000) return current.accessToken;
  if (!current.refreshToken)
    throw new Error('Mailbox authorization expired; reconnect the mailbox');
  const refreshBody = new URLSearchParams({
    client_id: config.clientId,
    refresh_token: current.refreshToken,
    grant_type: 'refresh_token',
  });
  if (config.clientSecret) refreshBody.set('client_secret', config.clientSecret);
  const refreshed = await tokenResponse(provider, config, refreshBody, transport, signal);
  await vault.write(provider, {
    ...refreshed,
    refreshToken: refreshed.refreshToken ?? current.refreshToken,
  });
  return refreshed.accessToken;
}
