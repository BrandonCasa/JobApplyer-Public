import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '@playwright/test';

const data = mkdtempSync(join(tmpdir(), 'jobapplyer-package-'));
const env = { ...process.env, JOBAPPLYER_TEST: '1', JOBAPPLYER_DATA_DIR: data };
delete env.ELECTRON_RUN_AS_NODE;
for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key];
env.PATH = join(process.env.SystemRoot ?? 'C:/Windows', 'System32');
env.PYTHONHOME = 'C:/nonexistent-python';
env.PYTHONPATH = 'C:/nonexistent-site-packages';

const server = createServer();
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const port = server.address().port;
await new Promise((done) => server.close(done));
const executable = process.env.JOBAPPLYER_PACKAGED_EXECUTABLE ?? resolve('release/win-unpacked/JobApplyer.exe');
// Launch normally: portable wrappers do not forward the inspector pipe used by electron.launch.
// Debugging is loopback-only and uses this disposable test profile.
const child = spawn(executable, [`--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1'], {
  env, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
});
let startupError;
let logs = '';
child.on('error', (error) => { startupError = error; });
child.stderr.on('data', (chunk) => { logs = (logs + chunk).slice(-8000); });
child.stdout.on('data', () => {});
let browser;
try {
  const deadline = Date.now() + 120000;
  while (!browser && Date.now() < deadline) {
    if (startupError) throw startupError;
    if (child.exitCode !== null) throw new Error(`Packaged app exited (${child.exitCode}): ${logs}`);
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 1000 }); }
    catch { await delay(250); }
  }
  assert(browser, `Packaged app did not expose its test endpoint: ${logs}`);
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? await context.waitForEvent('page', { timeout: 30000 });
  await page.getByRole('heading', { name: 'Your application workspace' }).waitFor();
  const state = await page.evaluate(() => window.jobapplyer.snapshot());
  assert.equal(state.jobs.length, 0);
  assert.equal(state.settings.pythonPath, '');
  const checked = await page.evaluate(() => window.jobapplyer.command({ type: 'diagnostics' }));
  assert(checked.diagnostics.includes('Python, Jinja2 and PDF validation ready'), checked.diagnostics.join('\n'));
  assert(checked.diagnostics.includes('Tectonic renderer available'));
  mkdirSync('test-results', { recursive: true });
  await page.screenshot({ path: 'test-results/packaged.png' });
  const resources = resolve('release/win-unpacked/resources');
  const packagedPython = join(resources, 'python', 'python.exe');
  const packagedWorkerTest = join(resources, 'scripts', 'browser_worker', 'test_worker.py');
  const packagedChrome = join(resources, 'browser', 'chrome-win64', 'chrome.exe');
  const workerResult = await new Promise((done, fail) => {
    const worker = spawn(packagedPython, ['-I', '-B', packagedWorkerTest], {
      env: { ...env, JOBAPPLYER_TEST_CHROME: packagedChrome },
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    worker.stdout.on('data', (chunk) => { output = (output + chunk).slice(-8000); });
    worker.stderr.on('data', (chunk) => { output = (output + chunk).slice(-8000); });
    worker.on('error', fail);
    worker.on('close', (code) => code === 0 ? done(output) : fail(new Error(`Packaged PyDoll/Chrome smoke failed (${code}): ${output}`)));
  });
  assert.match(workerResult, /OK/);
  console.log('Packaged shell, documents, headless PyDoll, humanized Chrome interaction, and cross-origin observation passed without system Python or uv.');
} finally {
  if (browser) {
    const session = await browser.newBrowserCDPSession();
    // Electron can close the transport before replying to Browser.close.
    await Promise.race([session.send('Browser.close').catch(() => {}), delay(2000)]);
    await Promise.race([browser.close().catch(() => {}), delay(2000)]);
  }
  for (let attempts = 0; child.exitCode === null && attempts < 40; attempts++) await delay(250);
  if (child.exitCode === null && child.pid) {
    // Only this test's launcher and its children, never other app/model processes.
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, shell: false });
    await new Promise((done) => { killer.on('error', done); killer.on('close', done); });
  }
}
