import { journalRecord, reconcileAction, type WorkerEvidence } from './action-recovery';
export interface BrowserActionRecord {
  id: string;
  jobId: string;
  observationRevision: string;
  targetId: string;
  operation: string;
  commitment: boolean;
}

import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { EventRecord, Job, JobInput, Settings } from '../shared/contracts';
import { DEFAULT_MODEL, jobInputSchema, settingsSchema, statusSchema } from '../shared/contracts';
import type { AccountRepository, AccountState, EmployerAccount } from './accounts/service';

const jobSchema = jobInputSchema
  .extend({
    id: z.string().min(1),
    status: statusSchema,
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    note: z.string(),
    revisions: z.array(
      z.object({
        id: z.string(),
        value: z.string(),
        evidence: z.string(),
        reason: z.string(),
        generatedFromSourceHash: z.string().optional(),
      }),
    ),
    artifactDir: z.string(),
    approved: z.boolean(),
    submittedAt: z.string().datetime().nullable(),
    actionCount: z.number().int().nonnegative(),
    lastUrl: z.string(),
    answers: z.record(z.string(), z.string()),
    countedSubmissionDay: z.string().optional(),
    pendingAnswer: z
      .object({
        skippable: z.boolean().optional(),
        kind: z.enum(['fill', 'select', 'check']).optional(),
        question: z.string(),
        value: z.string(),
        evidence: z.string(),
        reason: z.string(),
        scope: z.string().optional(),
        context: z.string().optional(),
      })
      .optional(),
    skippedQuestions: z.array(z.string()).optional(),
    descriptionSource: z
      .object({ url: z.string(), method: z.string(), capturedAt: z.string() })
      .optional(),
  })
  .passthrough();

const accountSchema = z
  .object({
    id: z.string().min(1),
    origin: z.string().url(),
    recipient: z.string().email(),
    state: z.enum([
      'prepared',
      'registration_dispatched',
      'verification_pending',
      'verified',
      'needs_input',
      'uncertain',
    ]),
    credentialKey: z.string().regex(/^employer:[0-9a-f]{64}$/),
    revision: z.number().int().nonnegative(),
    createdAt: z.number().finite(),
    updatedAt: z.number().finite(),
    registrationActionId: z.string().optional(),
    verificationRequestedAt: z.number().optional(),
    senderIdentities: z.array(z.string()),
    verificationOrigins: z.array(z.string()),
    consumedMessageIds: z.array(z.string()),
    note: z.string().optional(),
  })
  .passthrough();

function parseJob(data: string, id: string, url: string): Job {
  const job = jobSchema.parse(JSON.parse(data));
  if (job.id !== id || job.url !== url) throw new Error(`Stored job ${id} has mismatched identity`);
  return job;
}

function parseAccount(
  data: string,
  id: string,
  origin: string,
  recipient: string,
): EmployerAccount {
  const account = accountSchema.parse(JSON.parse(data));
  if (account.id !== id || account.origin !== origin || account.recipient !== recipient)
    throw new Error(`Stored employer account ${id} has mismatched identity`);
  if (
    new URL(account.origin).protocol !== 'https:' ||
    new URL(account.origin).origin !== account.origin
  )
    throw new Error(`Stored employer account ${id} has an invalid origin`);
  const expectedKey = `employer:${createHash('sha256').update(`${account.origin}\0${account.recipient}`).digest('hex')}`;
  if (account.credentialKey !== expectedKey)
    throw new Error(`Stored employer account ${id} has a mismatched credential reference`);
  return account;
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

type BackupEntry = { source: string; destination: string; staged: string };

function backupWorkerLedgers(path: string, prefix: string, suffix: string): BackupEntry[] {
  const entries: BackupEntry[] = [];
  for (const session of ['application', 'discovery', 'mail']) {
    const source = join(dirname(path), 'browser-profiles', session, 'action-ledger.sqlite');
    if (!existsSync(source)) continue;
    const destination = `${prefix}.${session}.ledger.sqlite`;
    const staged = `${destination}${suffix}`;
    const ledger = new DatabaseSync(source);
    try {
      ledger.exec(
        'PRAGMA busy_timeout=1000; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;',
      );
      ledger.exec(`VACUUM INTO '${staged.replaceAll("'", "''")}'`);
    } finally {
      ledger.close();
    }
    entries.push({ source, destination, staged });
  }
  return entries;
}

function assertRestorationComplete(path: string): void {
  if (path !== ':memory:' && existsSync(join(dirname(path), 'restore-in-progress.json')))
    throw new Error(
      'Interrupted data restoration: run rollback-data.mjs --recover-originals before starting automation',
    );
}

function backupBeforeMigration(db: DatabaseSync, path: string, version: number): void {
  const prefix = `${path}.pre-v2`;
  const manifestPath = `${prefix}.manifest.json`;
  if (existsSync(manifestPath)) {
    const manifest = z
      .object({
        format: z.literal(1),
        schemaVersion: z.literal(version),
        files: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)),
      })
      .parse(JSON.parse(readFileSync(manifestPath, 'utf8')));
    const allowed = new Set([
      `${prefix}.sqlite`,
      `${prefix}.secrets.json`,
      `${prefix}.knowledge.md`,
      ...['application', 'discovery', 'mail'].map(
        (session) => `${prefix}.${session}.ledger.sqlite`,
      ),
    ]);
    if (
      !manifest.files[`${prefix}.sqlite`] ||
      Object.entries(manifest.files).some(
        ([file, hash]) => !allowed.has(file) || !existsSync(file) || sha256(file) !== hash,
      )
    )
      throw new Error('Pre-migration backup is incomplete or changed; restore it before upgrading');
    return;
  }
  if (existsSync(`${prefix}.sqlite`))
    throw new Error('Pre-migration database backup exists without a complete manifest');
  const suffix = `.staging-${randomUUID()}`;
  const stagedDatabase = `${prefix}.sqlite${suffix}`;
  const entries = [{ source: path, destination: `${prefix}.sqlite`, staged: stagedDatabase }];
  for (const name of ['secrets.json', 'knowledge.md']) {
    const source = join(dirname(path), name);
    if (existsSync(source))
      entries.push({
        source,
        destination: `${prefix}.${name}`,
        staged: `${prefix}.${name}${suffix}`,
      });
  }
  try {
    db.exec(`VACUUM INTO '${stagedDatabase.replaceAll("'", "''")}'`);
    for (const entry of entries.slice(1)) copyFileSync(entry.source, entry.staged);
    entries.push(...backupWorkerLedgers(path, prefix, suffix));
    const hashes = Object.fromEntries(
      entries.map((entry) => [entry.destination, sha256(entry.staged)]),
    );
    for (const entry of entries) renameSync(entry.staged, entry.destination);
    writeFileSync(
      `${manifestPath}${suffix}`,
      JSON.stringify({
        format: 1,
        schemaVersion: version,
        createdAt: new Date().toISOString(),
        files: hashes,
      }),
      'utf8',
    );
    renameSync(`${manifestPath}${suffix}`, manifestPath);
  } finally {
    for (const entry of entries) if (existsSync(entry.staged)) rmSync(entry.staged);
    if (existsSync(`${manifestPath}${suffix}`)) rmSync(`${manifestPath}${suffix}`);
  }
}

function validatePersistedData(db: DatabaseSync): void {
  const hasTable = (name: string) =>
    Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
  if (hasTable('jobs')) {
    for (const row of db.prepare('SELECT id,url,data FROM jobs').all() as {
      id: string;
      url: string;
      data: string;
    }[])
      parseJob(row.data, row.id, row.url);
  }
  if (hasTable('config')) {
    const row = db.prepare("SELECT value FROM config WHERE key='settings'").get() as
      | { value: string }
      | undefined;
    if (row) settingsSchema.parse(JSON.parse(row.value));
  }
  if (hasTable('employer_accounts')) {
    for (const row of db
      .prepare('SELECT id,origin,recipient,data FROM employer_accounts')
      .all() as { id: string; origin: string; recipient: string; data: string }[])
      parseAccount(row.data, row.id, row.origin, row.recipient);
  }
}

export function canonicalUrl(input: string): string {
  const url = new URL(input);
  if (
    url.protocol !== 'https:' &&
    !(process.env.JOBAPPLYER_TEST === '1' && url.hostname === '127.0.0.1')
  )
    throw new Error('Job URLs must use HTTPS');
  if (url.username || url.password) throw new Error('Credentials are not allowed in job URLs');
  for (const key of [...url.searchParams.keys()])
    if (/^(utm_|trk$|trackingId$|refId$)/i.test(key)) url.searchParams.delete(key);
  url.hash = '';
  return url.toString().replace(/\/$/, '');
}

export class Store implements AccountRepository {
  private db: DatabaseSync;
  constructor(path: string, knowledge: string) {
    const upgrading = path !== ':memory:' && existsSync(path);
    assertRestorationComplete(path);
    this.db = new DatabaseSync(path);
    try {
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
      const version = (this.db.prepare('PRAGMA user_version').get() as { user_version: number })
        .user_version;
      if (version > 2) throw new Error('This database was created by a newer JobApplyer version');
      if (version < 2 && upgrading) backupBeforeMigration(this.db, path, version);
      validatePersistedData(this.db);
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.exec(`
      CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, url TEXT UNIQUE NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, at TEXT NOT NULL, job_id TEXT, level TEXT NOT NULL, message TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS browser_actions (
        id TEXT PRIMARY KEY, job_id TEXT NOT NULL, observation_revision TEXT NOT NULL,
        target_id TEXT NOT NULL, operation TEXT NOT NULL, commitment INTEGER NOT NULL,
        state TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        FOREIGN KEY(job_id) REFERENCES jobs(id)
      );
      CREATE INDEX IF NOT EXISTS browser_actions_job ON browser_actions(job_id, created_at);
      CREATE TABLE IF NOT EXISTS employer_accounts (
        id TEXT PRIMARY KEY, origin TEXT NOT NULL, recipient TEXT NOT NULL, data TEXT NOT NULL,
        UNIQUE(origin, recipient)
      );
      CREATE TABLE IF NOT EXISTS claimed_messages (
        message_id TEXT PRIMARY KEY, account_id TEXT NOT NULL,
        FOREIGN KEY(account_id) REFERENCES employer_accounts(id)
      );
      PRAGMA user_version=2;`);
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
      if (!this.config('knowledge')) this.setConfig('knowledge', knowledge);
      this.recoverInterruptedJobs();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  private recoverInterruptedJobs(): void {
    for (const job of this.jobs()) {
      switch (job.status) {
        case 'submission_pending':
          this.update(job.id, {
            status: 'uncertain',
            note: 'App closed during submission. Inspect the employer site before resolving.',
          });
          break;
        case 'generating':
          this.update(job.id, {
            status: 'discovered',
            note: 'Interrupted work recovered. Resume explicitly.',
          });
          break;
        case 'applying': {
          const possibleSubmission = this.unresolvedBrowserActions(job.id).some(
            (action) => action.state === 'dispatched' && action.commitment,
          );
          this.update(job.id, {
            status: possibleSubmission ? 'uncertain' : 'needs_input',
            note: possibleSubmission
              ? 'A consequential browser action was interrupted. Verify its outcome before resuming.'
              : 'Interrupted work recovered. Resume explicitly.',
          });
          break;
        }
        default:
          break;
      }
    }
  }
  config(key: string): string | undefined {
    return (
      this.db.prepare('SELECT value FROM config WHERE key=?').get(key) as
        | { value: string }
        | undefined
    )?.value;
  }
  setConfig(key: string, value: string) {
    this.db.prepare('INSERT OR REPLACE INTO config(key,value) VALUES(?,?)').run(key, value);
  }
  settings(): Settings {
    const settings = settingsSchema.parse(JSON.parse(this.config('settings') ?? '{}'));
    // Pin the original default's quantization when loading older saved settings.
    if (settings.model === 'qwen3:14b') settings.model = DEFAULT_MODEL;
    return settings;
  }
  knowledge(): string {
    return this.config('knowledge') ?? '';
  }
  jobs(): Job[] {
    return (
      this.db.prepare('SELECT id,url,data FROM jobs ORDER BY rowid DESC').all() as {
        id: string;
        url: string;
        data: string;
      }[]
    ).map((r) => parseJob(r.data, r.id, r.url));
  }
  job(id: string): Job {
    const row = this.db.prepare('SELECT id,url,data FROM jobs WHERE id=?').get(id) as
      | { id: string; url: string; data: string }
      | undefined;
    if (!row) throw new Error('Job not found');
    return parseJob(row.data, row.id, row.url);
  }
  add(input: JobInput): Job {
    const url = canonicalUrl(input.url);
    const existing = this.jobs().find((j) => j.url === url);
    if (existing) return existing;
    const now = new Date().toISOString();
    const job: Job = {
      ...input,
      url,
      id: randomUUID(),
      status: 'discovered',
      createdAt: now,
      updatedAt: now,
      note: '',
      revisions: [],
      artifactDir: '',
      approved: false,
      submittedAt: null,
      actionCount: 0,
      lastUrl: '',
      answers: {},
    };
    this.db
      .prepare('INSERT INTO jobs(id,url,data) VALUES(?,?,?)')
      .run(job.id, url, JSON.stringify(job));
    this.event(job.id, 'info', `Collected ${job.title} at ${job.company}`);
    return job;
  }
  update(id: string, patch: Partial<Omit<Job, 'id' | 'url' | 'createdAt'>>) {
    const job = jobSchema.parse({
      ...this.job(id),
      ...patch,
      updatedAt: new Date().toISOString(),
    }) as Job;
    this.db.prepare('UPDATE jobs SET data=? WHERE id=?').run(JSON.stringify(job), id);
    return job;
  }
  event(jobId: string | null, level: string, message: string) {
    this.db
      .prepare('INSERT INTO events(at,job_id,level,message) VALUES(?,?,?,?)')
      .run(new Date().toISOString(), jobId, level, message.slice(0, 2000));
  }
  dayKey(): string {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }
  submissionCount(): number {
    return Number(this.config(`submissions:${this.dayKey()}`) ?? 0);
  }
  submissionUsage() {
    const today = this.jobs().filter((job) => job.countedSubmissionDay === this.dayKey());
    return {
      confirmed: today.filter((job) => job.status === 'submitted').length,
      reserved: today.filter((job) => job.status !== 'submitted').length,
    };
  }
  beginSubmission(id: string, limit: number, action?: BrowserActionRecord) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (this.submissionCount() >= limit) throw new Error('Daily submission limit reached');
      if (this.job(id).status !== 'applying') throw new Error('Job is not in an applicable state');
      this.setConfig(`submissions:${this.dayKey()}`, String(this.submissionCount() + 1));
      this.update(id, {
        status: 'submission_pending',
        countedSubmissionDay: this.dayKey(),
        note: 'Submission intent recorded. Never retry without verification.',
      });
      if (action) {
        if (action.jobId !== id || !action.commitment)
          throw new Error('Submission action binding mismatch');
        this.recordBrowserAction(action);
      }
      this.event(id, 'info', 'Submission intent persisted before browser click');
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  releaseNavigationReservation(id: string) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const job = this.job(id);
      if (job.status !== 'submission_pending' || !job.countedSubmissionDay)
        throw new Error('No pending action reservation to release');
      const key = `submissions:${job.countedSubmissionDay}`;
      this.setConfig(key, String(Math.max(0, Number(this.config(key) ?? 0) - 1)));
      this.update(id, {
        status: 'applying',
        countedSubmissionDay: undefined,
        note: 'Navigation was observed; daily submission capacity released.',
      });
      this.event(
        id,
        'info',
        'Browser action advanced to another form step without a submission receipt',
      );
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  reserveBrowserAction(input: BrowserActionRecord, limit: number) {
    if (input.commitment) this.beginSubmission(input.jobId, limit, input);
    else this.recordBrowserAction(input);
  }
  recordBrowserAction(input: BrowserActionRecord) {
    const now = new Date().toISOString();
    this.db
      .prepare(`INSERT INTO browser_actions
      (id,job_id,observation_revision,target_id,operation,commitment,state,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(
        input.id,
        input.jobId,
        input.observationRevision,
        input.targetId,
        input.operation,
        Number(input.commitment),
        'recorded',
        now,
        now,
      );
  }
  setBrowserActionState(id: string, state: 'dispatched' | 'completed' | 'uncertain') {
    const row = this.db.prepare('SELECT state FROM browser_actions WHERE id=?').get(id) as
      | { state: string }
      | undefined;
    if (!row) throw new Error('Browser action was not recorded');
    if (row.state === 'completed' || row.state === 'uncertain')
      throw new Error('Browser action has a terminal outcome');
    if (state === 'dispatched' && row.state !== 'recorded')
      throw new Error('Browser action was already dispatched');
    this.db
      .prepare('UPDATE browser_actions SET state=?,updated_at=? WHERE id=?')
      .run(state, new Date().toISOString(), id);
  }
  requireResolvedActions(jobId: string) {
    if (this.unresolvedBrowserActions(jobId).length)
      throw new Error('Inspect and reconcile outstanding browser actions before continuing');
  }
  unresolvedBrowserActions(jobId: string) {
    return this.browserActions(jobId).filter((action) =>
      ['recorded', 'dispatched', 'uncertain'].includes(action.state),
    );
  }
  browserActions(jobId: string) {
    return this.db
      .prepare(`SELECT id,job_id AS jobId,observation_revision AS observationRevision,
      target_id AS targetId,operation,commitment,state FROM browser_actions WHERE job_id=? ORDER BY created_at`)
      .all(jobId)
      .map((row) => journalRecord.parse(row));
  }
  requireResolvedDiscovery(): void {
    if (this.discoveryEffects().some((effect) => !['completed', 'resolved'].includes(effect.state)))
      throw new Error('Inspect and resolve the outstanding discovery action before navigating');
  }
  private cancelRegistrationIntent(actionId: string): void {
    for (const row of this.db.prepare('SELECT data FROM employer_accounts').all()) {
      const account = accountSchema.parse(JSON.parse(String(row.data)));
      if (account.state !== 'registration_dispatched' || account.registrationActionId !== actionId)
        continue;
      const next = {
        ...account,
        state: 'prepared',
        registrationActionId: undefined,
        revision: account.revision + 1,
        updatedAt: Date.now(),
      };
      this.db
        .prepare('UPDATE employer_accounts SET data=? WHERE id=? AND data=?')
        .run(JSON.stringify(next), account.id, String(row.data));
    }
  }
  reconcileBrowserAction(jobId: string, evidence: WorkerEvidence) {
    const action = this.browserActions(jobId).find((entry) => entry.id === evidence.actionId);
    if (!action) throw new Error('Unrecorded browser action evidence');
    const outcome = reconcileAction(action, evidence);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (outcome.kind === 'cancelled-before-dispatch') {
        this.db
          .prepare('UPDATE browser_actions SET state=?,updated_at=? WHERE id=?')
          .run('cancelled', new Date().toISOString(), action.id);
        this.cancelRegistrationIntent(action.id);
      } else if (outcome.kind === 'completed') {
        this.db
          .prepare('UPDATE browser_actions SET state=?,updated_at=? WHERE id=?')
          .run('completed', new Date().toISOString(), action.id);
      } else if (outcome.kind === 'uncertain-after-possible-dispatch') {
        this.db
          .prepare('UPDATE browser_actions SET state=?,updated_at=? WHERE id=?')
          .run('uncertain', new Date().toISOString(), action.id);
        this.update(jobId, {
          status: 'uncertain',
          note: `${outcome.reason}. Inspect the employer site before resolving.`,
        });
      }
      this.event(jobId, 'info', `Action ${action.id}: ${outcome.kind}`);
      this.db.exec('COMMIT');
      return outcome;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  async find(origin: string, recipient: string): Promise<EmployerAccount | null> {
    const row = this.db
      .prepare(
        'SELECT id,origin,recipient,data FROM employer_accounts WHERE origin=? AND recipient=?',
      )
      .get(origin, recipient) as
      | { id: string; origin: string; recipient: string; data: string }
      | undefined;
    return row ? parseAccount(row.data, row.id, row.origin, row.recipient) : null;
  }
  async insertIfAbsent(account: EmployerAccount): Promise<EmployerAccount> {
    accountSchema.parse(account);
    this.db
      .prepare('INSERT OR IGNORE INTO employer_accounts(id,origin,recipient,data) VALUES(?,?,?,?)')
      .run(account.id, account.origin, account.recipient, JSON.stringify(account));
    const stored = await this.find(account.origin, account.recipient);
    if (!stored) throw new Error('Employer account could not be stored');
    return stored;
  }
  async transition(
    id: string,
    expected: AccountState,
    next: EmployerAccount,
  ): Promise<EmployerAccount> {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db
        .prepare('SELECT id,origin,recipient,data FROM employer_accounts WHERE id=?')
        .get(id) as { id: string; origin: string; recipient: string; data: string } | undefined;
      if (!row) throw new Error('Employer account was not found');
      const current = parseAccount(row.data, row.id, row.origin, row.recipient);
      accountSchema.parse(next);
      if (
        current.state !== expected ||
        next.revision !== current.revision + 1 ||
        next.id !== id ||
        next.origin !== current.origin ||
        next.recipient !== current.recipient ||
        next.credentialKey !== current.credentialKey
      )
        throw new Error('Employer account changed during transition');
      this.db
        .prepare('UPDATE employer_accounts SET data=? WHERE id=?')
        .run(JSON.stringify(next), id);
      this.db.exec('COMMIT');
      return next;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  async claimMessage(id: string, messageId: string): Promise<EmployerAccount | null> {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db
        .prepare('SELECT id,origin,recipient,data FROM employer_accounts WHERE id=?')
        .get(id) as { id: string; origin: string; recipient: string; data: string } | undefined;
      if (!row) throw new Error('Employer account was not found');
      const existing = this.db
        .prepare('SELECT account_id FROM claimed_messages WHERE message_id=?')
        .get(messageId);
      if (existing) {
        this.db.exec('COMMIT');
        return null;
      }
      const current = parseAccount(row.data, row.id, row.origin, row.recipient);
      if (current.state !== 'verification_pending')
        throw new Error('Account is not awaiting verification');
      const next = {
        ...current,
        consumedMessageIds: [...current.consumedMessageIds, messageId],
        revision: current.revision + 1,
        updatedAt: Date.now(),
      };
      this.db
        .prepare('INSERT INTO claimed_messages(message_id,account_id) VALUES(?,?)')
        .run(messageId, id);
      this.db
        .prepare('UPDATE employer_accounts SET data=? WHERE id=?')
        .run(JSON.stringify(next), id);
      this.db.exec('COMMIT');
      return next;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  confirmSubmission(id: string, manual: boolean) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const job = this.job(id);
      if (job.status === 'submitted') {
        this.db.exec('COMMIT');
        return;
      }
      if (!job.countedSubmissionDay)
        this.setConfig(`submissions:${this.dayKey()}`, String(this.submissionCount() + 1));
      this.update(id, {
        status: 'submitted',
        countedSubmissionDay: job.countedSubmissionDay ?? this.dayKey(),
        submittedAt: new Date().toISOString(),
        note: manual
          ? 'Submission explicitly confirmed by user'
          : 'Employer confirmation detected after submission.',
      });
      this.resolveActionEvidence(id);
      if (this.config('activeApplication') === id) this.setConfig('activeApplication', '');
      this.event(
        id,
        'info',
        manual ? 'User confirmed submission' : 'Application submission confirmed',
      );
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  resolveNotSubmitted(id: string) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const job = this.job(id);
      if (job.status !== 'uncertain')
        throw new Error('Only uncertain submissions require this resolution');
      if (job.countedSubmissionDay) {
        const key = `submissions:${job.countedSubmissionDay}`;
        this.setConfig(key, String(Math.max(0, Number(this.config(key) ?? 0) - 1)));
      }
      this.update(id, {
        status: 'needs_input',
        countedSubmissionDay: undefined,
        note: 'User verified no submission. Reservation released; resume explicitly when ready.',
      });
      this.resolveActionEvidence(id);
      this.event(
        id,
        'info',
        'User verified no submission and released its daily-limit reservation',
      );
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  private resolveActionEvidence(jobId: string) {
    this.db
      .prepare(
        "UPDATE browser_actions SET state='resolved',updated_at=? WHERE job_id=? AND state IN ('recorded','dispatched','uncertain')",
      )
      .run(new Date().toISOString(), jobId);
  }
  discoveryEffects() {
    return this.db
      .prepare("SELECT value FROM config WHERE key LIKE 'discoveryEffect:%'")
      .all()
      .map((row) => {
        const text = z.object({ value: z.string() }).parse(row).value;
        return journalRecord.extend({ url: z.string().url() }).parse(JSON.parse(text));
      });
  }
  reserveDiscoveryEffect(url: string, revision: string, targetId: string) {
    if (
      this.discoveryEffects().some((entry) =>
        ['recorded', 'dispatched', 'uncertain'].includes(entry.state),
      )
    )
      throw new Error(
        'Inspect and resolve the interrupted discovery action in Browser sessions before continuing',
      );
    const id = randomUUID();
    const record = {
      id,
      jobId: `discovery:${createHash('sha256').update(url).digest('hex')}`,
      url,
      observationRevision: revision,
      targetId,
      operation: 'click',
      commitment: 0,
      state: 'recorded',
    };
    this.setConfig(`discoveryEffect:${id}`, JSON.stringify(record));
    return record;
  }
  discoveryEffectState(id: string, state: 'dispatched' | 'completed' | 'resolved') {
    const record = this.discoveryEffects().find((entry) => entry.id === id);
    if (!record || ['completed', 'resolved'].includes(record.state))
      throw new Error('No unresolved discovery effect');
    this.setConfig(`discoveryEffect:${id}`, JSON.stringify({ ...record, state }));
  }
  events(): EventRecord[] {
    return this.db
      .prepare('SELECT id,at,job_id AS jobId,level,message FROM events ORDER BY id DESC LIMIT 200')
      .all() as unknown as EventRecord[];
  }
  close() {
    this.db.close();
  }
}
