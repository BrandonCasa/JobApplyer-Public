import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { acquireDataWriter } from '../../src/main/data-writer';
import { Store } from '../../src/main/store';

const directories: string[] = [];
afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'jobapplyer-restore-'));
  directories.push(directory);
  const database = join(directory, 'jobapplyer.sqlite');
  const legacy = new DatabaseSync(database);
  legacy.exec('PRAGMA user_version=1');
  legacy.close();
  const profile = join(directory, 'browser-profiles', 'application');
  mkdirSync(profile, { recursive: true });
  const ledgerPath = join(profile, 'action-ledger.sqlite');
  const ledger = new DatabaseSync(ledgerPath);
  ledger.exec('CREATE TABLE actions(id TEXT PRIMARY KEY, created_at REAL, state TEXT)');
  ledger.close();
  writeFileSync(join(directory, 'knowledge.md'), 'Original candidate facts');
  const store = new Store(database, 'Original candidate facts');
  store.close();
  return { directory, database, ledgerPath };
}
function rollback(database: string, flag = '--confirm') {
  return spawnSync(process.execPath, [resolve('scripts/rollback-data.mjs'), database, flag], {
    encoding: 'utf8',
    timeout: 10000,
  });
}
it('restores a consistent snapshot including worker ledgers and retains original files', () => {
  const { database, directory, ledgerPath } = fixture();
  expect(existsSync(`${database}.pre-v2.application.ledger.sqlite`)).toBe(true);
  writeFileSync(join(directory, 'knowledge.md'), 'New source');
  const restored = rollback(database);
  expect(restored.status, restored.stderr).toBe(0);
  expect(readFileSync(join(directory, 'knowledge.md'), 'utf8')).toBe('Original candidate facts');
  expect(existsSync(ledgerPath)).toBe(true);
  const db = new DatabaseSync(database);
  expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(1);
  db.close();
});
it('refuses live application and orphaned worker writers', () => {
  const { database, directory, ledgerPath } = fixture();
  const writer = acquireDataWriter(directory);
  expect(rollback(database).status).not.toBe(0);
  writer.close();
  const worker = new DatabaseSync(ledgerPath);
  worker.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT');
  expect(rollback(database).status).not.toBe(0);
  worker.close();
  expect(rollback(database).status).toBe(0);
}, 15_000);
it('refuses restoration after browser activity even when the caller claims reconciliation', () => {
  const { database, ledgerPath } = fixture();
  const worker = new DatabaseSync(ledgerPath);
  worker.prepare('INSERT INTO actions VALUES (?, ?, ?)').run('stable-action', 1, 'completed');
  worker.close();
  expect(rollback(database).stderr).toContain('action evidence');
  expect(rollback(database, '--reconciled').status).not.toBe(0);
  const retained = new DatabaseSync(ledgerPath);
  expect(retained.prepare('SELECT id FROM actions').get()?.id).toBe('stable-action');
  retained.close();
});
it('blocks partial restoration and recovers verified originals after interruption', () => {
  const { database, directory } = fixture();
  const destination = join(directory, 'knowledge.md');
  const suffix = '.rollback-interrupted';
  const original = `${destination}${suffix}.original`;
  const originalHash = createHash('sha256').update(readFileSync(destination)).digest('hex');
  renameSync(destination, original);
  writeFileSync(destination, 'Partially restored data');
  writeFileSync(
    join(directory, 'restore-in-progress.json'),
    JSON.stringify({
      format: 2,
      database,
      suffix,
      entries: [{ destination, original, staged: `${destination}${suffix}.staged`, originalHash }],
    }),
  );
  expect(() => new Store(database, 'Candidate')).toThrow('Interrupted data restoration');
  expect(rollback(database).status).not.toBe(0);
  const recovered = rollback(database, '--recover-originals');
  expect(recovered.status, recovered.stderr).toBe(0);
  expect(readFileSync(destination, 'utf8')).toBe('Original candidate facts');
  expect(existsSync(original)).toBe(true);
  const store = new Store(database, 'Candidate');
  store.close();
});

it('refuses empty and wrong-version migration manifests before changing schema', () => {
  const { database } = fixture();
  const db = new DatabaseSync(database);
  db.exec('PRAGMA user_version=1');
  db.close();
  writeFileSync(
    `${database}.pre-v2.manifest.json`,
    JSON.stringify({ format: 1, schemaVersion: 1, files: {} }),
  );
  expect(() => new Store(database, 'Candidate')).toThrow('incomplete');
  writeFileSync(
    `${database}.pre-v2.manifest.json`,
    JSON.stringify({ format: 999, schemaVersion: 1, files: {} }),
  );
  expect(() => new Store(database, 'Candidate')).toThrow();
  const unchanged = new DatabaseSync(database);
  expect(unchanged.prepare('PRAGMA user_version').get()?.user_version).toBe(1);
  unchanged.close();
});
