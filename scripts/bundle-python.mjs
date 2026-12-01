import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Build-time only: users receive a complete private runtime, with no uv/Python prerequisite.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tools = join(root, '.tools');
const target = join(tools, 'document-python');
const pythonVersion = '3.12.13';
if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('The portable document runtime must be prepared on Windows x64.');
}
const env = { ...process.env, UV_PYTHON_INSTALL_DIR: join(tools, 'python-build') };
delete env.PYTHONHOME;
delete env.PYTHONPATH;
function run(command, args) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd: root, env, windowsHide: true, shell: false });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => process.stderr.write(chunk));
    child.on('error', fail);
    child.on('close', (code) => code === 0 ? done(output.trim()) : fail(new Error(`${command} exited with ${code}`)));
  });
}
const fingerprint = createHash('sha256')
  .update(pythonVersion).update(await readFile(join(root, 'uv.lock'))).digest('hex');
const verify = (directory) => run(join(directory, 'python.exe'), ['-I', '-B', '-c',
  'import sys, jinja2, pymupdf, pydoll, jsonschema, pydantic; assert sys.version_info[:3] == (3, 12, 13); print("Python runtime ready")']);
let current = false;
try {
  const manifest = JSON.parse(await readFile(join(target, 'bundle.json'), 'utf8'));
  if (manifest.fingerprint === fingerprint) { await verify(target); current = true; }
} catch { /* Missing or damaged build cache is recreated in a separate staging directory. */ }
if (!current) {
  await mkdir(tools, { recursive: true });
  await run('uv', ['python', 'install', pythonVersion, '--no-bin', '--no-registry']);
  const installed = await run('uv', ['python', 'find', pythonVersion, '--managed-python']);
  const stage = await mkdtemp(join(tools, 'document-python-stage-'));
  // The standalone distribution retains its Python and dependency license files.
  await cp(dirname(installed), stage, { recursive: true, dereference: true });
  const requirements = join(stage, 'requirements.txt');
  await run('uv', ['export', '--locked', '--no-dev', '--no-emit-project', '--output-file', requirements]);
  await run('uv', ['pip', 'sync', '--python', join(stage, 'python.exe'), '--target', join(stage, 'Lib', 'site-packages'), '--require-hashes', requirements]);
  await verify(stage);
  await writeFile(join(stage, 'bundle.json'), JSON.stringify({ pythonVersion, fingerprint }, null, 2));
  const previous = join(tools, `document-python-previous-${randomUUID()}`);
  let hadPrevious = false;
  try { await rename(target, previous); hadPrevious = true; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  let published = false;
  try {
    await rename(stage, target);
    published = true;
    // Verify again after moving it: venvs with absolute developer paths cannot pass this check.
    await verify(target);
  } catch (error) {
    if (published) await rename(target, join(tools, `document-python-failed-${randomUUID()}`));
    if (hadPrevious) await rename(previous, target);
    throw error;
  }
}
console.log(`Bundled Python ${pythonVersion}, Jinja2, PyMuPDF, and PyDoll ready: ${target}`);
