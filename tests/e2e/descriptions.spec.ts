import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { Store } from '../../src/main/store';
import { launchDesktop } from './helpers';

test('repairs an existing description through the UI and invalidates stale documents', async () => {
  const description =
    'Responsibilities and qualifications: Design reliable Python APIs and maintain database services for customers. Collaborate with product engineers to deliver accessible features, review code, improve service observability, and troubleshoot production problems. We require professional software engineering experience, knowledge of relational databases and distributed systems, automated testing skills, and the ability to explain technical decisions clearly. Experience with cloud infrastructure and continuous delivery is preferred.';
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    if (req.url?.endsWith('/application'))
      res.end(
        '<h1>Engineer</h1><a href="/job/42">Overview</a><form><label>Name<input></label><button>Submit</button></form>',
      );
    else res.end(`<h1>Engineer</h1><section class="job-description">${description}</section>`);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing port');
  const url = `http://127.0.0.1:${address.port}/job/42/application`;
  const directory = mkdtempSync(join(tmpdir(), 'jobapplyer-description-'));
  const store = new Store(join(directory, 'jobapplyer.sqlite'), 'Verified candidate facts');
  // Store's URL policy permits loopback fixtures only inside a test process.
  const previous = process.env.JOBAPPLYER_TEST;
  process.env.JOBAPPLYER_TEST = '1';
  const job = store.add({
    title: 'Engineer',
    company: 'Fixture Employer',
    url,
    description: 'No job description found in the provided text.',
  });
  if (previous === undefined) delete process.env.JOBAPPLYER_TEST;
  else process.env.JOBAPPLYER_TEST = previous;
  store.setConfig('settings', JSON.stringify({ ...store.settings(), navigationDelayMs: 5000 }));
  store.update(job.id, { status: 'review', approved: true, artifactDir: 'old-documents' });
  store.close();
  const app = await launchDesktop(directory);
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: /Engineer, Fixture Employer/ }).click();
    await expect(page.getByRole('button', { name: 'Approve resume' })).toBeDisabled();
    const rejection = await page.evaluate(async (id) => {
      try {
        await window.jobapplyer.command({ type: 'job', id, action: 'approve' });
        return '';
      } catch (error) {
        return String(error);
      }
    }, job.id);
    expect(rejection).toContain('incomplete job description');
    await page.getByRole('button', { name: 'Refresh employer description' }).click();
    await expect
      .poll(() => page.evaluate(async () => (await window.jobapplyer.snapshot()).jobs[0]?.status), {
        timeout: 20000,
      })
      .toBe('discovered');
    const refreshed = await page.evaluate(async () => (await window.jobapplyer.snapshot()).jobs[0]);
    expect(refreshed).toMatchObject({
      description,
      approved: false,
      artifactDir: '',
      revisions: [],
      descriptionSource: {
        url: url.replace('/application', ''),
        method: 'Observed job description',
      },
    });
    expect(refreshed?.url).toBe(url);
    await expect(page.getByText(/Captured from/)).toBeVisible();
  } finally {
    await app.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
