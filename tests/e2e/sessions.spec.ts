import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { PydollBrowsers } from '../../src/main/pydoll-browsers';

test('PyDoll discovery and application sessions keep separate browser storage', async () => {
  test.setTimeout(120_000);
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html');
    if (request.url === '/set') {
      response.end(
        '<script>localStorage.setItem("private-session", "application-only")</script><h1>Stored</h1>',
      );
    } else {
      response.end(
        `<h1>Session state</h1><output id="state"></output><script>document.querySelector('#state').textContent = localStorage.getItem('private-session') || 'empty';</script>`,
      );
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture port');
  const previous = process.env.JOBAPPLYER_TEST;
  process.env.JOBAPPLYER_TEST = '1';
  const driver = new PydollBrowsers(
    process.cwd(),
    mkdtempSync(join(tmpdir(), 'jobapplyer-session-e2e-')),
    false,
  );
  const base = `http://127.0.0.1:${address.port}`;
  try {
    await driver.navigate('application', `${base}/set`);
    await driver.navigate('application', base);
    expect((await driver.snapshot('application')).text).toContain('application-only');
    await driver.navigate('discovery', base);
    expect((await driver.snapshot('discovery')).text).toContain('empty');
  } finally {
    await driver.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    if (previous === undefined) delete process.env.JOBAPPLYER_TEST;
    else process.env.JOBAPPLYER_TEST = previous;
  }
});
