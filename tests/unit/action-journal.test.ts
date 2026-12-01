import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { submissionRisk } from '../../src/main/policy';
import { Store } from '../../src/main/store';
import type { Control } from '../../src/shared/contracts';

const button: Control = {
  id: 'button',
  frame: 0,
  tag: 'button',
  type: 'button',
  label: 'Next',
  value: '',
  required: false,
  options: [],
  href: '',
  maxLength: -1,
};

it('distinguishes ordinary progress from commitment and journals dispatch once', () => {
  expect(submissionRisk(button)).toBe('ambiguous');
  expect(submissionRisk({ ...button, label: 'Submit application' })).toBe('commitment');
  expect(submissionRisk({ ...button, label: 'Confirm' })).toBe('ambiguous');
  expect(
    submissionRisk({ ...button, tag: 'input', type: 'checkbox', label: 'Available Monday' }),
  ).toBe('routine');
  const store = new Store(':memory:', 'Candidate');
  const job = store.add({
    title: 'Engineer',
    company: 'Example',
    url: 'https://example.com/job',
    description: 'Build and maintain production software services.',
  });
  store.recordBrowserAction({
    id: 'action-1',
    jobId: job.id,
    observationRevision: 'v1',
    targetId: 'next',
    operation: 'click',
    commitment: false,
  });
  expect(store.unresolvedBrowserActions(job.id)).toMatchObject([
    { id: 'action-1', state: 'recorded', commitment: 0 },
  ]);
  store.setBrowserActionState('action-1', 'dispatched');
  expect(() => store.setBrowserActionState('action-1', 'dispatched')).toThrow('already dispatched');
  store.setBrowserActionState('action-1', 'completed');
  expect(store.unresolvedBrowserActions(job.id)).toEqual([]);
  expect(() => store.setBrowserActionState('action-1', 'dispatched')).toThrow('terminal');
  store.close();
});

it('backs up the legacy database and companion user data before upgrading', () => {
  const directory = mkdtempSync(join(tmpdir(), 'jobapplyer-migration-'));
  const databasePath = join(directory, 'jobapplyer.sqlite');
  const legacy = new DatabaseSync(databasePath);
  legacy.exec(
    "PRAGMA user_version=1; CREATE TABLE legacy_marker (value TEXT); INSERT INTO legacy_marker VALUES ('preserve');",
  );
  legacy.close();
  writeFileSync(join(directory, 'knowledge.md'), 'Candidate source');
  writeFileSync(join(directory, 'secrets.json'), '{"encrypted":"fixture"}');
  const store = new Store(databasePath, 'Candidate source');
  store.close();
  expect(existsSync(`${databasePath}.pre-v2.sqlite`)).toBe(true);
  const manifest = JSON.parse(readFileSync(`${databasePath}.pre-v2.manifest.json`, 'utf8')) as {
    files: Record<string, string>;
  };
  expect(Object.keys(manifest.files)).toHaveLength(3);
  expect(readFileSync(`${databasePath}.pre-v2.knowledge.md`, 'utf8')).toBe('Candidate source');
  expect(readFileSync(`${databasePath}.pre-v2.secrets.json`, 'utf8')).toContain('encrypted');
  const backup = new DatabaseSync(`${databasePath}.pre-v2.sqlite`);
  expect((backup.prepare('SELECT value FROM legacy_marker').get() as { value: string }).value).toBe(
    'preserve',
  );
  backup.close();
});

it('preserves uncertain job identity and refuses changed migration backups', () => {
  const directory = mkdtempSync(join(tmpdir(), 'jobapplyer-recovery-'));
  const databasePath = join(directory, 'jobapplyer.sqlite');
  writeFileSync(join(directory, 'knowledge.md'), 'Candidate');
  const first = new Store(databasePath, 'Candidate');
  const job = first.add({
    title: 'Engineer',
    company: 'Example',
    url: 'https://example.com/job',
    description: 'Build and maintain production software services.',
  });
  first.update(job.id, { status: 'uncertain', countedSubmissionDay: '2026-09-27' });
  first.close();
  const old = new DatabaseSync(databasePath);
  old.exec('PRAGMA user_version=1');
  old.close();
  const migrated = new Store(databasePath, 'Candidate');
  expect(migrated.job(job.id)).toMatchObject({
    id: job.id,
    status: 'uncertain',
    countedSubmissionDay: '2026-09-27',
  });
  migrated.close();
  const changed = new DatabaseSync(databasePath);
  changed.exec('PRAGMA user_version=1');
  changed.close();
  writeFileSync(`${databasePath}.pre-v2.knowledge.md`, 'Changed backup');
  expect(() => new Store(databasePath, 'Candidate')).toThrow('backup is incomplete or changed');
});

it('rejects a stored job whose JSON identity differs from its database key', () => {
  const directory = mkdtempSync(join(tmpdir(), 'jobapplyer-corrupt-'));
  const databasePath = join(directory, 'jobapplyer.sqlite');
  const store = new Store(databasePath, 'Candidate');
  const job = store.add({
    title: 'Engineer',
    company: 'Example',
    url: 'https://example.com/job',
    description: 'Build and maintain production software services.',
  });
  store.close();
  const database = new DatabaseSync(databasePath);
  database
    .prepare('UPDATE jobs SET data=? WHERE id=?')
    .run(JSON.stringify({ ...job, id: 'wrong' }), job.id);
  database.close();
  expect(() => new Store(databasePath, 'Candidate')).toThrow('mismatched identity');
});
