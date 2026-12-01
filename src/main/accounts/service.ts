import { createHash, randomInt, randomUUID } from 'node:crypto';
import type { MailboxProvider } from '../mailbox/providers';
import { waitForVerification } from '../mailbox/verification';

export type AccountState =
  | 'prepared'
  | 'registration_dispatched'
  | 'verification_pending'
  | 'verified'
  | 'needs_input'
  | 'uncertain';

/** Contains no password, verification code, link, or mailbox body. */
export interface EmployerAccount {
  id: string;
  origin: string;
  recipient: string;
  state: AccountState;
  credentialKey: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
  registrationActionId?: string;
  verificationRequestedAt?: number;
  senderIdentities: string[];
  verificationOrigins: string[];
  consumedMessageIds: string[];
  note?: string;
}

/** Implement with transactional revision compare-and-swap and a unique (origin, recipient) key. */
export interface AccountRepository {
  find(origin: string, recipient: string): Promise<EmployerAccount | null>;
  insertIfAbsent(account: EmployerAccount): Promise<EmployerAccount>;
  transition(id: string, expected: AccountState, next: EmployerAccount): Promise<EmployerAccount>;
  /** Atomically rejects a message ID claimed by any account and appends it to this account. */
  claimMessage(id: string, messageId: string): Promise<EmployerAccount | null>;
}

/** Main-process encrypted storage. Values and dynamic keys stay outside IPC. */
export interface CredentialVault {
  read(key: string): Promise<string | null>;
  write(key: string, password: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface PasswordRequirements {
  minLength?: number;
  maxLength?: number;
  lower?: boolean;
  upper?: boolean;
  digit?: boolean;
  special?: boolean;
  allowedSpecial?: string;
}

const lower = 'abcdefghijkmnopqrstuvwxyz';
const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const digits = '23456789';
const defaultSpecial = '!@#$%*-_';

/** Uses cryptographic sampling and verifies every observed requirement. */
export function generatePassword(requirements: PasswordRequirements = {}): string {
  const min = requirements.minLength ?? 16;
  const max = requirements.maxLength ?? 128;
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 8 || max < min || max > 256)
    throw new Error('Unsupported password length requirements');
  const special = requirements.allowedSpecial ?? defaultSpecial;
  if (!special || /\s/.test(special) || /[^\x21-\x7e]/.test(special))
    throw new Error('Unsupported password character requirements');
  const required = [
    ...(requirements.lower === false ? [] : [lower]),
    ...(requirements.upper === false ? [] : [upper]),
    ...(requirements.digit === false ? [] : [digits]),
    ...(requirements.special === false ? [] : [special]),
  ];
  const alphabet = required.join('');
  if (!alphabet) throw new Error('Password needs at least one permitted character class');
  const length = Math.min(max, Math.max(min, 24, required.length));
  const characters = required.map((set) => set[randomInt(set.length)] as string);
  while (characters.length < length)
    characters.push(alphabet[randomInt(alphabet.length)] as string);
  for (let i = characters.length - 1; i > 0; i--) {
    const other = randomInt(i + 1);
    [characters[i], characters[other]] = [characters[other] as string, characters[i] as string];
  }
  return characters.join('');
}

export function accountOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password)
    throw new Error('Employer account origin must use HTTPS');
  return url.origin;
}

function recipientAddress(value: string): string {
  const email = value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw new Error('A valid account email address is required');
  return email;
}

function credentialKey(origin: string, recipient: string): string {
  return `employer:${createHash('sha256').update(`${origin}\0${recipient}`).digest('hex')}`;
}

function uniqueNonempty(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim().toLowerCase()).filter(Boolean))];
}

export interface RegistrationInput {
  pageUrl: string;
  recipient: string;
  passwordRequirements?: PasswordRequirements;
  senderIdentities?: string[];
  verificationOrigins?: string[];
}

export type VerificationOutcome =
  | { status: 'waiting' | 'ambiguous' | 'needs_input'; account: EmployerAccount }
  | { status: 'found'; account: EmployerAccount; code?: string; link?: string };

export class AccountService {
  constructor(
    private readonly repository: AccountRepository,
    private readonly vault: CredentialVault,
  ) {}

  async prepareRegistration(input: RegistrationInput): Promise<EmployerAccount> {
    const origin = accountOrigin(input.pageUrl);
    const recipient = recipientAddress(input.recipient);
    const existing = await this.repository.find(origin, recipient);
    if (existing) return existing;
    const key = credentialKey(origin, recipient);
    // A failed insert may leave an encrypted unused credential, never a duplicate account.
    if (!(await this.vault.read(key)))
      await this.vault.write(key, generatePassword(input.passwordRequirements));
    const now = Date.now();
    const account: EmployerAccount = {
      id: randomUUID(),
      origin,
      recipient,
      state: 'prepared',
      revision: 0,
      credentialKey: key,
      createdAt: now,
      updatedAt: now,
      senderIdentities: uniqueNonempty(input.senderIdentities ?? []),
      verificationOrigins: [
        ...new Set([origin, ...(input.verificationOrigins ?? []).map(accountOrigin)]),
      ],
      consumedMessageIds: [],
    };
    return this.repository.insertIfAbsent(account);
  }

  /** Never expose this result through IPC, logging, events, or model context. */
  async credentialFor(account: EmployerAccount, pageUrl: string): Promise<string> {
    if (accountOrigin(pageUrl) !== account.origin)
      throw new Error('Account credential cannot be used on another origin');
    if (account.credentialKey !== credentialKey(account.origin, account.recipient))
      throw new Error('Account credential binding is invalid');
    const password = await this.vault.read(account.credentialKey);
    if (!password) throw new Error('Account credential is unavailable');
    return password;
  }

  async markRegistrationDispatched(
    account: EmployerAccount,
    actionId: string,
  ): Promise<EmployerAccount> {
    if (!actionId.trim()) throw new Error('Registration action ID is required');
    return this.repository.transition(account.id, 'prepared', {
      ...account,
      state: 'registration_dispatched',
      revision: account.revision + 1,
      registrationActionId: actionId,
      updatedAt: Date.now(),
    });
  }

  async expectVerification(
    account: EmployerAccount,
    input: { requestedAt: number; senderIdentities: string[]; allowedOrigins?: string[] },
  ): Promise<EmployerAccount> {
    if (!Number.isFinite(input.requestedAt) || input.requestedAt < account.createdAt - 30_000)
      throw new Error('Invalid verification request time');
    const senders = uniqueNonempty(input.senderIdentities);
    if (!senders.length) throw new Error('Verification sender identity is required');
    return this.repository.transition(account.id, 'registration_dispatched', {
      ...account,
      state: 'verification_pending',
      revision: account.revision + 1,
      verificationRequestedAt: input.requestedAt,
      senderIdentities: senders,
      verificationOrigins: [
        ...new Set([account.origin, ...(input.allowedOrigins ?? []).map(accountOrigin)]),
      ],
      updatedAt: Date.now(),
    });
  }

  async waitForVerification(
    account: EmployerAccount,
    mailbox: MailboxProvider,
    signal?: AbortSignal,
  ): Promise<VerificationOutcome> {
    if (account.state !== 'verification_pending' || !account.verificationRequestedAt)
      throw new Error('Account is not awaiting verification');
    if (!account.senderIdentities.length)
      throw new Error('Verification sender identity is missing');
    const result = await waitForVerification(
      mailbox,
      {
        recipient: account.recipient,
        requestedAt: account.verificationRequestedAt,
        senderIdentities: account.senderIdentities,
        allowedOrigins: account.verificationOrigins,
        usedMessageIds: new Set(
          account.consumedMessageIds
            .filter((id) => id.startsWith(`${mailbox.id}:`))
            .map((id) => id.slice(mailbox.id.length + 1)),
        ),
      },
      { signal, timeoutMs: 300_000 },
    );
    if (result.status === 'waiting') return { status: 'waiting', account };
    if (result.status === 'ambiguous') return { status: 'ambiguous', account };
    const updated = await this.repository.claimMessage(
      account.id,
      `${mailbox.id}:${result.messageId}`,
    );
    if (!updated) return { status: 'needs_input', account };
    return { status: 'found', account: updated, code: result.code, link: result.link };
  }

  async markVerified(
    account: EmployerAccount,
    evidence: { observedOrigin: string; kind: 'account_page' | 'confirmation' },
  ): Promise<EmployerAccount> {
    if (accountOrigin(evidence.observedOrigin) !== account.origin)
      throw new Error('Verification evidence belongs to another origin');
    if (evidence.kind !== 'account_page' && evidence.kind !== 'confirmation')
      throw new Error('Observed account evidence is required');
    return this.repository.transition(account.id, 'verification_pending', {
      ...account,
      state: 'verified',
      revision: account.revision + 1,
      updatedAt: Date.now(),
    });
  }

  async markUncertain(account: EmployerAccount, note: string): Promise<EmployerAccount> {
    if (!['registration_dispatched', 'verification_pending'].includes(account.state))
      throw new Error('Only dispatched registration can become uncertain');
    return this.repository.transition(account.id, account.state, {
      ...account,
      state: 'uncertain',
      revision: account.revision + 1,
      note: note.slice(0, 300),
      updatedAt: Date.now(),
    });
  }
}
