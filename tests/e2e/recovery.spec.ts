import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { Store } from '../../src/main/store';
import { launchDesktop } from './helpers';

test('restart preserves uncertain submission and restores its employer page through PyDoll', async () => {
  test.setTimeout(90_000);
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html');
    response.end('<h1>Saved employer application</h1><p>Inspect before retrying.</p>');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing local fixture port');
  const data = mkdtempSync(join(tmpdir(), 'jobapplyer-recovery-'));
  const previous = process.env.JOBAPPLYER_TEST;
  process.env.JOBAPPLYER_TEST = '1';
  const store = new Store(join(data, 'jobapplyer.sqlite'), 'Verified candidate facts');
  const url = `http://127.0.0.1:${address.port}/saved-step`;
  const job = store.add({
    title: 'Engineer',
    company: 'Recovery employer',
    url,
    description: 'Design reliable services and maintain production systems. '.repeat(10),
  });
  store.update(job.id, { status: 'submission_pending', approved: true, lastUrl: url });
  store.recordBrowserAction({
    id: 'interrupted-submission',
    jobId: job.id,
    observationRevision: '1',
    targetId: 'submit',
    operation: 'click',
    commitment: true,
  });
  store.setBrowserActionState('interrupted-submission', 'dispatched');
  store.close();
  if (previous === undefined) delete process.env.JOBAPPLYER_TEST;
  else process.env.JOBAPPLYER_TEST = previous;
  const app = await launchDesktop(data);
  try {
    const page = await app.firstWindow();
    await expect
      .poll(() => page.evaluate(async () => (await window.jobapplyer.snapshot()).jobs[0]?.status))
      .toBe('uncertain');
    await expect(
      page.evaluate(async () =>
        window.jobapplyer.command({
          type: 'job',
          id: (await window.jobapplyer.snapshot()).jobs[0]?.id ?? '',
          action: 'resume_and_apply',
        }),
      ),
    ).rejects.toThrow('cannot resume');
    await page.evaluate(async () =>
      window.jobapplyer.command({
        type: 'job',
        id: (await window.jobapplyer.snapshot()).jobs[0]?.id ?? '',
        action: 'inspect',
      }),
    );
    await expect
      .poll(() => page.evaluate(() => window.jobapplyer.preview('application')))
      .toMatch(/^data:image\/png;base64,/);
    expect((await page.evaluate(() => window.jobapplyer.snapshot())).jobs[0]?.status).toBe(
      'uncertain',
    );
  } finally {
    await app.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test('dialogs contain keyboard focus, preserve failed input and restore focus on Escape', async () => {
  const app = await launchDesktop();
  try {
    const page = await app.firstWindow();
    const opener = page.getByRole('button', { name: 'Add a job', exact: true });
    await opener.click();
    const dialog = page.getByRole('dialog', { name: 'Add an opportunity' });
    await expect(dialog).toBeVisible();
    for (let index = 0; index < 12; index++) await page.keyboard.press('Tab');
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await page.getByLabel('Job title', { exact: true }).fill('Engineer');
    await page.getByLabel('Company', { exact: true }).fill('Fixture');
    await page.getByLabel('Employer application URL').fill('http://example.com');
    await page
      .getByLabel('Job description', { exact: true })
      .fill('Build reliable production software and maintain infrastructure.');
    await page.getByRole('button', { name: 'Add to workspace' }).click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(page.getByLabel('Job title', { exact: true })).toHaveValue('Engineer');
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(opener).toBeFocused();
  } finally {
    await app.close();
  }
});
