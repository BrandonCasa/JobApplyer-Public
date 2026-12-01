import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
const python = resolve(process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
if (!existsSync(python)) throw new Error('Missing locked interpreter. Run uv sync --frozen');
const run = (args) => {
  const result = spawnSync(python, args, { encoding: 'utf8', timeout: 240000, windowsHide: true });
  if (result.status !== 0 || result.error) throw new Error(`Preflight failed: ${result.error?.message ?? result.stderr.slice(-2000)}`);
};
run(['-I', '-B', '-c', 'import sys, jinja2, pymupdf, pydoll, jsonschema, pydantic; print(sys.version)']);
const output = mkdtempSync(join(tmpdir(), 'jobapplyer-preflight-'));
try { run(['-I', '-B', resolve('scripts/render.py'), '--defaults', '--output', output]); }
finally { rmSync(output, { recursive: true, force: true }); }
const chrome = process.env.JOBAPPLYER_TEST_CHROME ?? (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : resolve('.tools/browser/chrome-linux64/chrome'));
if (!existsSync(chrome)) throw new Error('Required Chrome is missing; set JOBAPPLYER_TEST_CHROME to the provisioned executable');
run(['-I', '-B', '-c', `import asyncio, sys, tempfile
sys.path.insert(0, sys.argv[1])
from worker import BrowserWorker
async def preflight():
    with tempfile.TemporaryDirectory(prefix='jobapplyer-preflight-browser-') as profile:
        worker = BrowserWorker()
        try:
            await worker.start({'profileDir': profile, 'browserPath': sys.argv[2], 'headless': True})
            assert (await worker.hello())['protocolVersion'] == 2
        finally:
            await worker.close()
asyncio.run(preflight())`, resolve('scripts/browser_worker'), chrome]);
console.log('Locked interpreter imports, browser startup/cleanup and real document render passed');
