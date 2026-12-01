import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const [, , databaseArgument, ...flags] = process.argv;
if (!databaseArgument || flags.some((flag) => !['--confirm', '--recover-originals'].includes(flag)))
  throw new Error('Usage: node scripts/rollback-data.mjs <database path> [--confirm | --recover-originals]');
const database = resolve(databaseArgument);
const directory = dirname(database);
const marker = join(directory, 'restore-in-progress.json');
const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const lock = new DatabaseSync(join(directory, 'data-writer-lock.sqlite'));
const ledgers = [];
const sessions = ['application', 'discovery', 'mail'];
const ledgerPaths = sessions.map((session) => join(directory, 'browser-profiles', session, 'action-ledger.sqlite'));
const destinations = new Set([database, join(directory, 'knowledge.md'), join(directory, 'secrets.json'), ...ledgerPaths]);
function openExclusive(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=1000; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT; PRAGMA wal_checkpoint(TRUNCATE)');
    return db;
  } catch (error) { db.close(); throw error; }
}
function hasTable(db, name) { return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)); }
function assertNoEffects(db, table) {
  if (hasTable(db, table) && db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count > 0)
    throw new Error('Post-backup action evidence prevents snapshot restoration; retain and reconcile the current data');
}
function recoverOriginals() {
  const state = JSON.parse(readFileSync(marker, 'utf8'));
  if (state.format !== 2 || state.database !== database || !/^\.rollback-[a-zA-Z0-9-]+$/.test(state.suffix) || !Array.isArray(state.entries)) throw new Error('Invalid restoration marker');
  for (const entry of state.entries) {
    if (!destinations.has(entry.destination) || entry.original !== `${entry.destination}${state.suffix}.original` || entry.staged !== `${entry.destination}${state.suffix}.staged`)
      throw new Error('Invalid restoration path');
    if (entry.originalHash && hash(existsSync(entry.original) ? entry.original : entry.destination) !== entry.originalHash)
      throw new Error('Preserved original integrity check failed; retain all files for recovery');
  }
  for (const entry of state.entries) {
    if (existsSync(entry.original)) {
      copyFileSync(entry.original, entry.destination);
    } else if (!entry.originalHash && existsSync(entry.destination)) rmSync(entry.destination);
    if (existsSync(entry.staged)) rmSync(entry.staged);
  }
  rmSync(marker);
  console.log('Recovered original data; preserved copies retained. Restart with the current application version.');
}
try {
  lock.exec('PRAGMA busy_timeout=1000; BEGIN EXCLUSIVE');
  // Workers retain exclusive ledger locks for their lifetime. Refuse live workers,
  // including orphaned workers whose parent application has crashed.
  for (const path of ledgerPaths) if (existsSync(path)) ledgers.push(openExclusive(path));
  if (flags.includes('--recover-originals')) {
    for (const ledger of ledgers.splice(0)) ledger.close();
    recoverOriginals();
  } else {
    if (existsSync(marker)) throw new Error('Interrupted restoration: run with --recover-originals first');
    const prefix = `${database}.pre-v2`;
    const manifest = JSON.parse(readFileSync(`${prefix}.manifest.json`, 'utf8'));
    if (manifest.format !== 1 || !Number.isInteger(manifest.schemaVersion) || !manifest.files) throw new Error('Invalid migration backup manifest');
    const expected = new Map([[`${prefix}.sqlite`, database], [`${prefix}.secrets.json`, join(directory, 'secrets.json')], [`${prefix}.knowledge.md`, join(directory, 'knowledge.md')], ...sessions.map((session, index) => [`${prefix}.${session}.ledger.sqlite`, ledgerPaths[index]])]);
    const suffix = `.rollback-${randomUUID()}`;
    const entries = Object.entries(manifest.files).map(([source, digest]) => {
      const destination = expected.get(source);
      if (!destination || !existsSync(source) || hash(source) !== digest) throw new Error('Migration backup is incomplete or changed');
      return { source, destination, staged: `${destination}${suffix}.staged`, original: `${destination}${suffix}.original`, originalHash: existsSync(destination) ? hash(destination) : null };
    });
    if (!entries.some((entry) => entry.destination === database)) throw new Error('Missing database backup');
    const prior = new DatabaseSync(`${prefix}.sqlite`, { readOnly: true });
    const priorVersion = prior.prepare('PRAGMA user_version').get().user_version;
    prior.close();
    if (priorVersion !== manifest.schemaVersion) throw new Error('Backup database version does not match manifest');
    if (existsSync(database)) {
      const current = openExclusive(database);
      try {
        assertNoEffects(current, 'browser_actions');
        if (hasTable(current, 'config') && current.prepare("SELECT COUNT(*) AS count FROM config WHERE key LIKE 'discoveryEffect:%'").get().count > 0) throw new Error('Discovery effects prevent snapshot restoration');
      } finally { current.close(); }
    }
    for (const ledger of ledgers) assertNoEffects(ledger, 'actions');
    // Refresh hashes after checkpointing SQLite WAL data.
    for (const entry of entries) entry.originalHash = existsSync(entry.destination) ? hash(entry.destination) : null;
    console.log(`Verified schema-v${manifest.schemaVersion} backup with ${entries.length} files.`);
    if (flags.includes('--confirm')) {
      writeFileSync(marker, JSON.stringify({ format: 2, database, suffix, entries }), { flag: 'wx' });
      for (const entry of entries) copyFileSync(entry.source, entry.staged);
      for (const ledger of ledgers.splice(0)) ledger.close();
      for (const entry of entries) {
        if (existsSync(entry.destination)) renameSync(entry.destination, entry.original);
        renameSync(entry.staged, entry.destination);
        if (hash(entry.destination) !== hash(entry.source)) throw new Error('Restored file integrity check failed');
      }
      rmSync(marker);
      console.log('Restored snapshot; originals retained beside each restored file. Install the matching pre-upgrade application before restarting.');
    } else console.log('Dry run complete. Close JobApplyer and rerun with --confirm to restore.');
  }
} finally {
  for (const ledger of ledgers) ledger.close();
  lock.close();
}
