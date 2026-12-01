import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** Separate lock database: held for the complete app lifetime, released by the OS on crash. */
export function acquireDataWriter(directory: string): DatabaseSync {
  const lock = new DatabaseSync(join(directory, 'data-writer-lock.sqlite'));
  try {
    lock.exec('PRAGMA busy_timeout=1000; BEGIN EXCLUSIVE');
    return lock;
  } catch {
    lock.close();
    throw new Error('Another application or data restoration owns this data directory');
  }
}
