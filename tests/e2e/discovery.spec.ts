import { createServer } from 'node:http';
import { expect, test } from '@playwright/test';
import { launchDesktop } from './helpers';

const description =
  'Responsibilities and qualifications: Design reliable Python APIs and maintain database services for customers. Collaborate with product engineers to deliver accessible features, review code, improve service observability, and troubleshoot production problems. We require professional software engineering experience, knowledge of relational databases and distributed systems, automated testing skills, and the ability to explain technical decisions clearly. Experience with cloud infrastructure and continuous delivery is preferred.';

test('PyDoll discovery skips Easy Apply and collects an external job from a local search fixture', async () => {
  test.setTimeout(240_000);
  let extracted = 0;
  let base = '';
  const paths: string[] = [];
  const server = createServer(async (request, response) => {
    paths.push(request.url ?? '');
    if (request.url === '/api/chat') {
      let body = '';
      for await (const part of request) body += String(part);
      const input = JSON.parse(body) as { messages: { content: string }[] };
      const prompt = JSON.parse(input.messages.at(-1)?.content ?? '{}') as { text?: string };
      const number = /Opportunity (\d+)/.exec(prompt.text ?? '')?.[1];
      extracted++;
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify({
          model: 'fixture:latest',
          done: true,
          message: {
            role: 'assistant',
            content: JSON.stringify({
              title: `Opportunity ${number}`,
              company: 'Discovery fixture',
            }),
          },
        }),
      );
      return;
    }
    response.setHeader('Content-Type', 'text/html');
    if (request.url?.startsWith('/jobs/search')) {
      response.end(
        `<h1>Software jobs</h1>${Array.from({ length: 3 }, (_, index) => `<a href="${base}/jobs/view/${index + 1000}">Opportunity ${index + 1000}</a>`).join('')}`,
      );
      return;
    }
    if (request.url?.startsWith('/employer/')) {
      const number = request.url.split('/').at(-1);
      response.end(
        `<h1>Opportunity ${number}</h1><section class="job-description">${description}</section>`,
      );
      return;
    }
    const number = Number(/\/jobs\/view\/(\d+)/.exec(request.url ?? '')?.[1]);
    response.end(
      `<h1>Opportunity ${number}</h1><p>Discovery fixture</p><section class="job-description">${description}</section>${number < 1002 ? '<button>Easy Apply</button>' : `<a href="${base}/employer/${number}">Apply</a>`}`,
    );
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture port');
  base = `http://127.0.0.1:${address.port}`;
  const previous = process.env.JOBAPPLYER_DISCOVERY_URL;
  process.env.JOBAPPLYER_DISCOVERY_URL = `${base}/jobs/search`;
  const app = await launchDesktop();
  try {
    const page = await app.firstWindow();
    await page.evaluate(async (host) => {
      const state = await window.jobapplyer.snapshot();
      await window.jobapplyer.command({
        type: 'settings',
        settings: {
          ...state.settings,
          model: 'fixture:latest',
          ollamaHost: host,
          batchSize: 1,
          actionDelayMs: 1000,
          navigationDelayMs: 5000,
        },
      });
      await window.jobapplyer.command({ type: 'run', mode: 'discover' });
    }, base);
    await expect
      .poll(() => page.evaluate(async () => (await window.jobapplyer.snapshot()).running), {
        timeout: 120_000,
      })
      .toBe(false);
    const state = await page.evaluate(() => window.jobapplyer.snapshot());
    expect(
      state.running,
      JSON.stringify({
        phase: state.phase,
        jobs: state.jobs.length,
        extracted,
        events: state.events.slice(-3),
      }),
    ).toBe(false);
    expect(state.jobs, JSON.stringify({ events: state.events.slice(-5), paths })).toHaveLength(1);
    expect(extracted).toBe(1);
    expect(paths.some((path) => path.startsWith('/jobs/view/1002'))).toBe(true);
    expect(
      state.jobs.every(
        (job) => job.url.includes('/employer/') && job.description.includes('distributed systems'),
      ),
    ).toBe(true);
  } finally {
    await app.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    if (previous === undefined) delete process.env.JOBAPPLYER_DISCOVERY_URL;
    else process.env.JOBAPPLYER_DISCOVERY_URL = previous;
  }
});
