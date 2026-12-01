import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launchDesktop } from './helpers';

test('provider keys are encrypted, status-only, and survive restart without entering snapshots', async () => {
  const data = mkdtempSync(join(tmpdir(), 'jobapplyer-secrets-e2e-'));
  let app = await launchDesktop(data);
  const marker = 'fixture-jev-key-never-in-snapshot';
  try {
    const page = await app.firstWindow();
    await page.evaluate(
      (value) => window.jobapplyer.command({ type: 'secret', name: 'jev', value }),
      marker,
    );
    let state = await page.evaluate(() => window.jobapplyer.snapshot());
    expect(state.configuredSecrets).toContain('jev');
    expect(JSON.stringify(state)).not.toContain(marker);
    const encrypted = readFileSync(join(data, 'secrets.json'), 'utf8');
    expect(encrypted).not.toContain(marker);
    await app.close();
    app = await launchDesktop(data);
    const reopened = await app.firstWindow();
    state = await reopened.evaluate(() => window.jobapplyer.snapshot());
    expect(state.configuredSecrets).toContain('jev');
    expect(JSON.stringify(state)).not.toContain(marker);
    await reopened.evaluate(() =>
      window.jobapplyer.command({ type: 'secret', name: 'jev', value: '' }),
    );
    expect(
      (await reopened.evaluate(() => window.jobapplyer.snapshot())).configuredSecrets,
    ).not.toContain('jev');
  } finally {
    await app.close();
  }
});
