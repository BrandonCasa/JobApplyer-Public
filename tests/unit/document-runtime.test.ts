import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { Documents } from '../../src/main/documents';
import { settingsSchema } from '../../src/shared/contracts';

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'jobapplyer-runtime-'));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it('uses the packaged interpreter without developer virtualenvs or PATH', () => {
  const root = fixture();
  mkdirSync(join(root, 'python'));
  writeFileSync(join(root, 'python/python.exe'), 'fixture');
  mkdirSync(join(root, process.platform === 'win32' ? '.venv/Scripts' : '.venv/bin'), {
    recursive: true,
  });
  writeFileSync(
    join(root, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python'),
    'not the packaged runtime',
  );
  expect(new Documents(root, root, true).python(settingsSchema.parse({}))).toBe(
    join(root, 'python/python.exe'),
  );
});
it('fails clearly for an incomplete release instead of using unrelated system Python', () => {
  const root = fixture();
  expect(() => new Documents(root, root, true).python(settingsSchema.parse({}))).toThrow(
    'Reinstall the latest release',
  );
});
it('preserves explicit custom Python configuration in packaged apps', () => {
  const root = fixture();
  expect(
    new Documents(root, root, true).python(
      settingsSchema.parse({ pythonPath: 'C:/custom/python.exe' }),
    ),
  ).toBe('C:/custom/python.exe');
});
it('keeps developer virtualenv detection and system fallback for source checkouts', () => {
  const root = fixture();
  const documents = new Documents(root, root);
  expect(documents.python(settingsSchema.parse({}))).toBe('python');
  mkdirSync(join(root, process.platform === 'win32' ? '.venv/Scripts' : '.venv/bin'), {
    recursive: true,
  });
  writeFileSync(
    join(root, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python'),
    'fixture',
  );
  expect(documents.python(settingsSchema.parse({}))).toBe(
    join(root, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python'),
  );
});
