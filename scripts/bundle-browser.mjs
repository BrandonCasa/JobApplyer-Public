import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

// Build-time provisioning only. The app ships a pinned Chrome for Testing binary.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tools = join(root, '.tools');
const target = join(tools, 'browser');
const version = '154.0.8037.57';
const sha256 = '676f51fb82608330db5510ffba53d9e2762d3d7a99464afce54f9e9e25ad6bf7';
const url = `https://storage.googleapis.com/chrome-for-testing-public/${version}/win64/chrome-win64.zip`;
if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('The bundled browser must be prepared on Windows x64.');
}

function run(command, args) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd: root, windowsHide: true, shell: false });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => process.stderr.write(chunk));
    child.on('error', fail);
    child.on('close', (code) => code === 0 ? done(output.trim()) : fail(new Error(`${command} exited with ${code}`)));
  });
}

async function verify(directory) {
  const executable = join(directory, 'chrome-win64', 'chrome.exe');
  const quote = (value) => `'${value.replaceAll("'", "''")}'`;
  const result = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command',
    `(Get-Item -LiteralPath ${quote(executable)}).VersionInfo.ProductVersion`]);
  if (!result.includes(version)) throw new Error(`Unexpected bundled Chrome version: ${result}`);
  return executable;
}

let current = false;
try {
  const manifest = JSON.parse(await readFile(join(target, 'bundle.json'), 'utf8'));
  if (manifest.version === version && manifest.sha256 === sha256) {
    await verify(target);
    current = true;
  }
} catch { /* Missing or damaged cache will be rebuilt. */ }

if (!current) {
  await mkdir(tools, { recursive: true });
  const archive = join(tools, `chrome-${version}.zip`);
  let validArchive = false;
  try {
    const bytes = await readFile(archive);
    validArchive = createHash('sha256').update(bytes).digest('hex') === sha256;
  } catch { /* No cached archive. */ }
  if (!validArchive) {
    const response = await fetch(url);
    if (!response.ok || !response.body) throw new Error(`Chrome download failed: HTTP ${response.status}`);
    const partial = `${archive}.${randomUUID()}.part`;
    try {
      await pipeline(Readable.fromWeb(response.body), createWriteStream(partial));
      const bytes = await readFile(partial);
      if (createHash('sha256').update(bytes).digest('hex') !== sha256) {
        throw new Error('Chrome archive SHA-256 mismatch');
      }
      await rename(partial, archive);
    } finally {
      await rm(partial, { force: true });
    }
  }
  const stage = await mkdtemp(join(tools, 'browser-stage-'));
  try {
    const quote = (value) => `'${value.replaceAll("'", "''")}'`;
    await run('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      `Expand-Archive -LiteralPath ${quote(archive)} -DestinationPath ${quote(stage)} -Force`]);
    await verify(stage);
    await writeFile(join(stage, 'bundle.json'), JSON.stringify({ version, sha256, url }, null, 2));
    const previous = join(tools, `browser-previous-${randomUUID()}`);
    let hadPrevious = false;
    try { await rename(target, previous); hadPrevious = true; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    try {
      await rename(stage, target);
      await verify(target);
      if (hadPrevious) await rm(previous, { recursive: true, force: true });
    } catch (error) {
      try { await rename(target, join(tools, `browser-failed-${randomUUID()}`)); } catch { /* Preserve original error. */ }
      if (hadPrevious) await rename(previous, target);
      throw error;
    }
  } finally {
    if (await stat(stage).catch(() => null)) await rm(stage, { recursive: true, force: true });
  }
}
console.log(`Bundled Chrome for Testing ${version} ready: ${join(target, 'chrome-win64', 'chrome.exe')}`);
