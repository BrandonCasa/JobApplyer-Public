import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, test } from '@playwright/test';
import { Store } from '../../src/main/store';
import type { ResumeField } from '../../src/shared/contracts';
import { documentProvider } from '../fixtures/document-provider';
import { launchDesktop } from './helpers';

let app: ElectronApplication | undefined;
let provider: Awaited<ReturnType<typeof documentProvider>> | undefined;
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await provider?.close();
  provider = undefined;
});

test('real Electron prepares grounded documents autonomously and preserves them after restart', async () => {
  test.setTimeout(180_000);
  const data = mkdtempSync(join(tmpdir(), 'jobapplyer-preparation-e2e-'));
  app = await launchDesktop(data);
  const page = await app.firstWindow();
  provider = await documentProvider(page);
  await expect(page.getByRole('heading', { name: 'Your application workspace' })).toBeVisible();
  await page.evaluate(async () => {
    await window.jobapplyer.command({
      type: 'add',
      job: {
        title: 'Software Engineer',
        company: 'Fixture employer',
        url: 'https://employer.example/jobs/engineer',
        description:
          'Build reliable Python APIs and PostgreSQL services with automated tests. Collaborate with engineers and explain technical decisions. '.repeat(
            4,
          ),
      },
    });
    await window.jobapplyer.command({ type: 'run', mode: 'prepare' });
  });
  await expect
    .poll(() => page.evaluate(async () => (await window.jobapplyer.snapshot()).jobs[0]?.status), {
      timeout: 120_000,
    })
    .toMatch(/^(ready|failed)$/);
  const prepared = await page.evaluate(() => window.jobapplyer.snapshot());
  expect(prepared.jobs[0]?.status, prepared.jobs[0]?.note).toBe('ready');
  const artifactDir = prepared.jobs[0]?.artifactDir ?? '';
  expect(existsSync(join(artifactDir, 'resume.pdf'))).toBe(true);
  expect(readFileSync(join(artifactDir, 'resume.tex'), 'utf8')).toContain('Example Candidate');
  expect(prepared.jobs[0]?.approved).toBe(true);
  await app.close();
  app = await launchDesktop(data);
  await expect
    .poll(() =>
      app
        ?.firstWindow()
        .then((reopened) =>
          reopened.evaluate(async () => (await window.jobapplyer.snapshot()).jobs[0]?.status),
        ),
    )
    .toBe('ready');
});

test('ten prepared jobs retain isolated documents with source-grounded revisions', async () => {
  test.setTimeout(180_000);
  app = await launchDesktop();
  const page = await app.firstWindow();
  provider = await documentProvider(page);
  await page.evaluate(async () => {
    for (let index = 0; index < 10; index++)
      await window.jobapplyer.command({
        type: 'add',
        job: {
          title: `Software Engineer ${index}`,
          company: `Fixture employer ${index}`,
          url: `https://employer.example/jobs/${index}`,
          description:
            'Build reliable Python APIs and PostgreSQL services with automated tests. Collaborate with engineers and explain technical decisions. '.repeat(
              4,
            ),
        },
      });
    await window.jobapplyer.command({ type: 'run', mode: 'prepare' });
  });
  await expect
    .poll(
      () =>
        page.evaluate(
          async () =>
            (await window.jobapplyer.snapshot()).jobs.filter((job) => job.status === 'ready')
              .length,
        ),
      { timeout: 120_000 },
    )
    .toBe(10);
  const state = await page.evaluate(() => window.jobapplyer.snapshot());
  expect(provider.metrics()).toEqual({ requests: 10, peak: 1 });
  console.log(JSON.stringify({ scenario: 'ten-job-preparation', ...provider.metrics() }));
  expect(new Set(state.jobs.map((job) => job.artifactDir)).size).toBe(10);
  for (const job of state.jobs) {
    expect(existsSync(join(job.artifactDir, 'resume.pdf'))).toBe(true);
    expect(job.revisions).toHaveLength(13);
    expect(job.revisions.every((revision) => revision.evidence.length > 0)).toBe(true);
  }
});

test('rejects approval of a legacy fabricated resume and allows regeneration', async () => {
  const data = mkdtempSync(join(tmpdir(), 'jobapplyer-legacy-resume-'));
  const store = new Store(join(data, 'jobapplyer.sqlite'), 'Verified candidate facts');
  const fields = JSON.parse(readFileSync('templates/fields.json', 'utf8')) as ResumeField[];
  const job = store.add({
    title: 'Engineer',
    company: 'Example Media',
    url: 'https://employer.example/job/legacy',
    description: 'Responsibilities: Build reliable backend services and APIs. '.repeat(12),
  });
  const revisions = fields.map((field) => ({
    id: field.id,
    value:
      field.id === 'bullet_01'
        ? "Designed a search engine for Example Media's audio archives without any human review."
        : field.source,
    evidence: field.source,
    reason: 'Legacy model rewrite',
  }));
  writeFileSync(join(data, 'resume.pdf'), 'legacy artifact existence fixture');
  store.update(job.id, { status: 'review', artifactDir: data, revisions });
  store.close();
  app = await launchDesktop(data);
  const page = await app.firstWindow();
  await expect(
    page.evaluate(
      (id) => window.jobapplyer.command({ type: 'job', id, action: 'approve' }),
      job.id,
    ),
  ).rejects.toThrow('Unsupported wording');
  expect((await page.evaluate(() => window.jobapplyer.snapshot())).jobs[0]?.approved).toBe(false);
  await page.evaluate(
    (id) => window.jobapplyer.command({ type: 'job', id, action: 'retry' }),
    job.id,
  );
  expect((await page.evaluate(() => window.jobapplyer.snapshot())).jobs[0]?.status).toBe(
    'discovered',
  );
  expect(readFileSync(join(data, 'resume.pdf'), 'utf8')).toBe('legacy artifact existence fixture');
});
