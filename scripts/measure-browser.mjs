import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
const root = resolve(process.argv[2] ?? '.');
const version = Number(process.argv[3] ?? 2);
const directory = mkdtempSync(join(tmpdir(), 'jobapplyer-measure-'));
const python = resolve(process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
const chrome = process.env.JOBAPPLYER_TEST_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const child = spawn(python, ['-I', '-B', join(root, 'scripts/browser_worker/worker.py')], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
child.stderr.on('data', () => {});
let sequence = 0;
const pending = new Map();
const lines = createInterface({ input: child.stdout });
lines.on('line', (line) => { const response = JSON.parse(line); const resolve = pending.get(response.id); pending.delete(response.id); if (resolve) resolve(response); });
const request = (command, payload, id = String(++sequence)) => new Promise((resolve) => { pending.set(id, resolve); child.stdin.write(JSON.stringify({ version, id, command, payload, timeoutMs: 15000 }) + '\n'); });
const checked = async (command, payload) => { const response = await request(command, payload); if (!response.ok) throw new Error(JSON.stringify(response.error)); return response.result; };
let cancellationStart;
let cancelAck;
let effects = 0;
const server = createServer((req, res) => {
  if (req.url === '/slow') { effects++; cancellationStart = performance.now(); cancelAck = request('cancel', { requestId: 'slow' }); return; }
  res.end('<!doctype html><label>Answer<input id="answer"></label>');
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;
const watchdog = setTimeout(() => child.kill(), 60000);
try {
  await checked('start', { profileDir: directory, browserPath: chrome, headless: true });
  const page = await checked('navigate', { url: base });
  const target = page.elements.find((entry) => entry.label === 'Answer');
  if (!target) throw new Error('Missing benchmark input');
  const began = performance.now();
  await checked('act', { actionId: 'measure-action', ...(version === 2 ? { jobId: 'fixture-job' } : {}), revision: page.revision, targetId: target.id, operation: 'type', value: 'Fixture answer' });
  const actionMs = Math.round(performance.now() - began);
  const result = await request('navigate', { url: `${base}/slow` }, 'slow');
  await cancelAck;
  if (result.ok || result.error.code !== 'cancelled' || effects !== 1) throw new Error('Cancellation did not settle safely');
  const cancellationMs = Math.round(performance.now() - cancellationStart);
  const cleanupStart = performance.now();
  await checked('close', {});
  child.stdin.end();
  await new Promise((done) => child.once('close', done));
  rmSync(directory, { recursive: true });
  console.log(JSON.stringify({ root, version, actionMs, cancellationMs, cleanupMs: Math.round(performance.now() - cleanupStart), effects, profileRemoved: true }));
} finally {
  clearTimeout(watchdog); lines.close();
  if (child.exitCode === null) child.kill();
  server.closeAllConnections(); await new Promise((done) => server.close(done));
  rmSync(directory, { recursive: true, force: true });
}
