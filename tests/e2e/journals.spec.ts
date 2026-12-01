import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { WorkerSession } from '../../src/main/pydoll-browsers';
import { pythonRuntime } from '../../src/main/python-runtime';
import { Store } from '../../src/main/store';

test('real worker and main journals recover reservation, lost acknowledgement, and cancelled effect', async () => {
  test.setTimeout(90000);
  const directory = mkdtempSync(join(tmpdir(), 'jobapplyer-durable-'));
  const controller = new AbortController();
  let effects = 0;
  const server = createServer((request, response) => {
    if (request.url === '/effect') {
      effects++;
      controller.abort();
      return;
    }
    if (request.url === '/focus') {
      response.end(
        '<!doctype html><button role="menuitem" id="choice">Choice</button><button id="other">Other</button><script>document.querySelector("#choice").focus(); setTimeout(() => document.querySelector("#other").focus(), 5000)</script>',
      );
      return;
    }
    response.end(
      '<!doctype html><title>Journal fixture</title><button id="next" onclick="this.textContent=\'Completed\'">Next</button>',
    );
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture port');
  const base = `http://127.0.0.1:${address.port}`;
  const database = join(directory, 'jobs.sqlite');
  let store = new Store(database, 'Candidate');
  const job = store.add({
    title: 'Engineer',
    company: 'Fixture',
    url: 'https://example.com/job',
    description: 'Build reliable software with an engineering team.',
  });
  const packaged = process.env.JOBAPPLYER_PACKAGED_EXECUTABLE;
  const runtimeRoot = packaged ? join(dirname(packaged), 'resources') : process.cwd();
  const createWorker = () =>
    new WorkerSession(
      pythonRuntime(runtimeRoot, Boolean(packaged)),
      join(runtimeRoot, 'scripts/browser_worker/worker.py'),
    );
  let worker = createWorker();
  const start = async () => {
    await worker.request('hello', {});
    await worker.request('start', {
      profileDir: join(directory, 'profile'),
      browserPath:
        (packaged
          ? join(runtimeRoot, 'browser/chrome-win64/chrome.exe')
          : process.env.JOBAPPLYER_TEST_CHROME) ??
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
      headless: true,
      session: 'application',
    });
  };
  const restart = async () => {
    await worker.close();
    store.close();
    store = new Store(database, 'Candidate');
    worker = createWorker();
    await start();
  };
  try {
    await start();
    let page = await worker.request('navigate', { url: base });
    const target = page.elements.find((entry) => entry.label === 'Next');
    if (!target) throw new Error('Missing observed control');
    const reserve = (id: string, operation: string, targetId: string) =>
      store.recordBrowserAction({
        id,
        jobId: job.id,
        observationRevision: String(page.revision),
        targetId,
        operation,
        commitment: false,
      });
    reserve('before-dispatch', 'click', target.id);
    expect(
      store.reconcileBrowserAction(
        job.id,
        await worker.request('reconcile', { actionId: 'before-dispatch' }),
      ).kind,
    ).toBe('cancelled-before-dispatch');
    reserve('lost-main-ack', 'click', target.id);
    store.setBrowserActionState('lost-main-ack', 'dispatched');
    const completed = await worker.request('act', {
      actionId: 'lost-main-ack',
      jobId: job.id,
      revision: page.revision,
      targetId: target.id,
      operation: 'click',
    });
    expect(completed.observation.pageText).toContain('Completed');
    // Deliberately crash the main completion path after receiving durable worker ACK.
    await restart();
    expect(
      store.reconcileBrowserAction(
        job.id,
        await worker.request('reconcile', { actionId: 'lost-main-ack' }),
      ).kind,
    ).toBe('completed');
    page = await worker.request('navigate', { url: base });
    await expect(
      worker.request('act', {
        actionId: 'lost-main-ack',
        jobId: job.id,
        revision: page.revision,
        targetId: target.id,
        operation: 'click',
      }),
    ).rejects.toThrow('duplicate_action');
    const focusedPage = await worker.request('navigate', { url: `${base}/focus` });
    const choice = focusedPage.elements.find((entry) => entry.label === 'Choice');
    if (!choice) throw new Error('Missing focused menu choice');
    expect(choice.focused).toBe(true);
    await new Promise((done) => setTimeout(done, 5200));
    await expect(
      worker.request('key', {
        actionId: 'focus-drift',
        jobId: job.id,
        revision: focusedPage.revision,
        targetId: choice.id,
        key: 'Enter',
      }),
    ).rejects.toThrow('stale_target');
    expect((await worker.request('reconcile', { actionId: 'focus-drift' })).state).toBe('absent');
    page = await worker.request('navigate', { url: base });
    reserve('effect-before-completion', 'navigate', 'verification-link');
    store.setBrowserActionState('effect-before-completion', 'dispatched');
    const began = performance.now();
    await expect(
      worker.request(
        'navigate_effect',
        {
          actionId: 'effect-before-completion',
          jobId: job.id,
          revision: page.revision,
          targetId: 'verification-link',
          url: `${base}/effect`,
        },
        controller.signal,
      ),
    ).rejects.toThrow();
    expect(effects).toBe(1);
    console.log(
      JSON.stringify({
        scenario: 'cancelled-real-navigation',
        cancellationMs: Math.round(performance.now() - began),
        effects,
      }),
    );
    await restart();
    const claim = await worker.request('reconcile', { actionId: 'effect-before-completion' });
    expect(claim.state).toBe('claimed');
    expect(store.reconcileBrowserAction(job.id, claim).kind).toBe(
      'uncertain-after-possible-dispatch',
    );
    expect(store.job(job.id).status).toBe('uncertain');
    expect(store.unresolvedBrowserActions(job.id).map((entry) => entry.id)).toEqual([
      'effect-before-completion',
    ]);
    expect(effects).toBe(1);
  } finally {
    await worker.close();
    store.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    rmSync(directory, { recursive: true, force: true });
  }
});
