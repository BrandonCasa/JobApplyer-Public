import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  type AccountRepository,
  AccountService,
  type AccountState,
  type CredentialVault,
  type EmployerAccount,
  generatePassword,
} from '../../src/main/accounts/service';
import type { MailboxProvider } from '../../src/main/mailbox/providers';
import { Store } from '../../src/main/store';

function harness() {
  const accounts = new Map<string, EmployerAccount>();
  const credentials = new Map<string, string>();
  const claimed = new Set<string>();
  const repository: AccountRepository = {
    find: async (origin, recipient) =>
      [...accounts.values()].find(
        (account) => account.origin === origin && account.recipient === recipient,
      ) ?? null,
    insertIfAbsent: async (account) => {
      const existing = [...accounts.values()].find(
        (candidate) =>
          candidate.origin === account.origin && candidate.recipient === account.recipient,
      );
      if (existing) return existing;
      accounts.set(account.id, account);
      return account;
    },
    transition: async (id, expected: AccountState, next) => {
      const current = accounts.get(id);
      if (!current || current.state !== expected || current.revision + 1 !== next.revision)
        throw new Error('Account state changed');
      accounts.set(id, next);
      return next;
    },
    claimMessage: async (id, messageId) => {
      const account = accounts.get(id);
      if (account?.state !== 'verification_pending' || claimed.has(messageId)) return null;
      claimed.add(messageId);
      const next = {
        ...account,
        revision: account.revision + 1,
        consumedMessageIds: [...account.consumedMessageIds, messageId],
      };
      accounts.set(id, next);
      return next;
    },
  };
  const vault: CredentialVault = {
    read: async (key) => credentials.get(key) ?? null,
    write: async (key, password) => {
      credentials.set(key, password);
    },
    remove: async (key) => {
      credentials.delete(key);
    },
  };
  return { service: new AccountService(repository, vault), accounts, credentials };
}

describe('employer accounts', () => {
  it('generates a unique password satisfying observed requirements', () => {
    const requirements = { minLength: 30, maxLength: 30, allowedSpecial: '*_', special: true };
    const first = generatePassword(requirements);
    const second = generatePassword(requirements);
    expect(first).toHaveLength(30);
    expect(first).toMatch(/[a-z]/);
    expect(first).toMatch(/[A-Z]/);
    expect(first).toMatch(/[0-9]/);
    expect(first).toMatch(/[*_]/);
    expect(first).toMatch(/^[a-zA-Z0-9*_]+$/);
    expect(first).not.toBe(second);
    expect(() => generatePassword({ minLength: 30, maxLength: 10 })).toThrow();
  });

  it('stores one account per exact origin and recipient and binds its password', async () => {
    const { service, credentials } = harness();
    const account = await service.prepareRegistration({
      pageUrl: 'https://jobs.example.com/register',
      recipient: ' Candidate@Example.net ',
    });
    expect(account.origin).toBe('https://jobs.example.com');
    expect(account.recipient).toBe('candidate@example.net');
    expect(JSON.stringify(account)).not.toContain([...credentials.values()][0]);
    expect(
      await service.prepareRegistration({
        pageUrl: 'https://jobs.example.com/other',
        recipient: 'candidate@example.net',
      }),
    ).toEqual(account);
    expect(await service.credentialFor(account, 'https://jobs.example.com/login')).toBe(
      [...credentials.values()][0],
    );
    await expect(
      service.credentialFor(account, 'https://jobs.example.com.evil.test'),
    ).rejects.toThrow('another origin');
    await expect(
      service.prepareRegistration({
        pageUrl: 'http://jobs.example.com',
        recipient: 'candidate@example.net',
      }),
    ).rejects.toThrow('HTTPS');
  });

  it('never redispatches registration after an uncertain result', async () => {
    const { service } = harness();
    const account = await service.prepareRegistration({
      pageUrl: 'https://jobs.example.com',
      recipient: 'candidate@example.net',
    });
    const dispatched = await service.markRegistrationDispatched(account, 'action-1');
    await expect(service.markRegistrationDispatched(dispatched, 'action-2')).rejects.toThrow(
      'Account state changed',
    );
    const uncertain = await service.markUncertain(dispatched, 'Worker exited after click');
    expect(uncertain.state).toBe('uncertain');
    expect(
      await service.prepareRegistration({
        pageUrl: 'https://jobs.example.com',
        recipient: 'candidate@example.net',
      }),
    ).toEqual(uncertain);
  });

  it('consumes a correlated verification message once without storing its token', async () => {
    const { service, accounts } = harness();
    const prepared = await service.prepareRegistration({
      pageUrl: 'https://jobs.example.com',
      recipient: 'candidate@example.net',
    });
    const dispatched = await service.markRegistrationDispatched(prepared, 'action-1');
    const requestedAt = Date.now() - 1000;
    const pending = await service.expectVerification(dispatched, {
      requestedAt,
      senderIdentities: ['jobs.example.com'],
      allowedOrigins: ['https://verify.example.com'],
    });
    const mailbox: MailboxProvider = {
      id: 'gmail',
      listRecent: async () => [
        {
          id: 'message-1',
          provider: 'gmail',
          sender: 'jobs@jobs.example.com',
          recipients: ['candidate@example.net'],
          receivedAt: Date.now(),
          subject: 'Verify your account',
          text: 'Your code is 123456',
          links: ['https://verify.example.com/confirm?token=secret'],
        },
      ],
    };
    const result = await service.waitForVerification(pending, mailbox);
    expect(result.status).toBe('found');
    if (result.status !== 'found') throw new Error('Expected verification');
    expect(result.code).toBe('123456');
    expect(result.link).toContain('token=secret');
    expect(result.account.consumedMessageIds).toEqual(['gmail:message-1']);
    expect(JSON.stringify(accounts.get(pending.id))).not.toMatch(/123456|token=secret/);
    await expect(service.waitForVerification(pending, mailbox)).resolves.toMatchObject({
      status: 'needs_input',
    });
    await expect(
      service.markVerified(result.account, {
        observedOrigin: 'https://evil.test',
        kind: 'confirmation',
      }),
    ).rejects.toThrow('another origin');
    expect(
      (
        await service.markVerified(result.account, {
          observedOrigin: 'https://jobs.example.com/account',
          kind: 'account_page',
        })
      ).state,
    ).toBe('verified');
  });
});

describe('account persistence', () => {
  it('enforces unique identity, revision checks, global claims, and restart recovery', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'jobapplyer-accounts-'));
    const path = join(directory, 'accounts.sqlite');
    let store = new Store(path, 'Source knowledge for test');
    const credentials = new Map<string, string>();
    const vault: CredentialVault = {
      read: async (key) => credentials.get(key) ?? null,
      write: async (key, password) => {
        credentials.set(key, password);
      },
      remove: async (key) => {
        credentials.delete(key);
      },
    };
    try {
      let service = new AccountService(store, vault);
      const first = await service.prepareRegistration({
        pageUrl: 'https://jobs.example.com/signup',
        recipient: 'one@example.net',
      });
      const duplicate = await service.prepareRegistration({
        pageUrl: 'https://jobs.example.com/login',
        recipient: 'one@example.net',
      });
      expect(duplicate.id).toBe(first.id);
      const other = await service.prepareRegistration({
        pageUrl: 'https://jobs.example.com/signup',
        recipient: 'two@example.net',
      });
      const dispatched = await service.markRegistrationDispatched(first, 'action-1');
      await expect(
        store.transition(first.id, 'prepared', {
          ...first,
          state: 'registration_dispatched',
          revision: 1,
        }),
      ).rejects.toThrow('changed');
      const pending = await service.expectVerification(dispatched, {
        requestedAt: Date.now(),
        senderIdentities: ['jobs.example.com'],
      });
      const claimed = await store.claimMessage(first.id, 'gmail:message-1');
      expect(claimed?.revision).toBe(pending.revision + 1);
      expect(await store.claimMessage(first.id, 'gmail:message-1')).toBeNull();
      const otherPending = await service.expectVerification(
        await service.markRegistrationDispatched(other, 'action-2'),
        { requestedAt: Date.now(), senderIdentities: ['jobs.example.com'] },
      );
      expect(await store.claimMessage(otherPending.id, 'gmail:message-1')).toBeNull();
      store.close();
      store = new Store(path, 'Source knowledge for test');
      service = new AccountService(store, vault);
      const restored = await service.prepareRegistration({
        pageUrl: 'https://jobs.example.com',
        recipient: 'one@example.net',
      });
      expect(restored.state).toBe('verification_pending');
      expect(restored.consumedMessageIds).toEqual(['gmail:message-1']);
      expect(await store.claimMessage(otherPending.id, 'gmail:message-1')).toBeNull();
      await expect(
        store.transition(restored.id, 'verification_pending', {
          ...pending,
          state: 'verified',
          revision: pending.revision + 1,
        }),
      ).rejects.toThrow('changed');
    } finally {
      store.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
