import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const mode = process.argv[2] ?? 'full-source';
if (!['fast', 'quality', 'browser', 'full-source', 'packaged-acceptance'].includes(mode)) throw new Error(`Unknown verification mode: ${mode}`);
const git = (...args) => { const result = spawnSync('git', args, { encoding: 'utf8' }); if (result.status !== 0) throw new Error('Cannot verify Git provenance'); return result.stdout.trim(); };
const sourceAtEntry = mode === 'packaged-acceptance' ? git('rev-parse', 'HEAD') : undefined;
const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const locks = ['package-lock.json', 'uv.lock'].map((path) => [path, hash(path)]);
const run = (command, args, env = process.env) => {
  const result = spawnSync(command, args, { stdio: 'inherit', env, shell: process.platform === 'win32' && command === 'npm', timeout: 20 * 60 * 1000, windowsHide: true });
  if (result.error || result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (${result.status}): ${result.error?.message ?? ''}`);
};
try {
  if (mode === 'packaged-acceptance' && git('status', '--porcelain')) throw new Error('Commit the verified final implementation before packaged acceptance; tracked and untracked files must be clean');
  if (mode !== 'browser') {
    run('npm', ['run', mode === 'fast' ? 'typecheck' : 'check']);
    run('uv', ['run', '--frozen', 'ruff', 'check', 'scripts']);
    run('uv', ['run', '--frozen', 'pyright']);
    run('node', ['scripts/worker-contract.mjs']);
    run('node', ['scripts/check-architecture.mjs']);
    run('node', ['scripts/check-complexity.mjs']);
    run('node', ['scripts/check-exhaustiveness.mjs']);
    run('uv', ['run', '--frozen', 'python', 'scripts/browser_worker/test_protocol.py']);
  }
  if (!['fast', 'quality'].includes(mode)) {
    run('node', ['scripts/preflight.mjs']);
    run('npm', ['run', 'test:e2e']);
    run('uv', ['run', '--frozen', 'python', 'scripts/browser_worker/test_worker.py']);
  }
  if (mode === 'packaged-acceptance') {
    if (process.platform !== 'win32') throw new Error('Packaged acceptance requires Windows');
    run('npm', ['run', 'package']);
    run('node', ['scripts/smoke-package.mjs']);
    run('npm', ['run', 'test:e2e'], { ...process.env, JOBAPPLYER_PACKAGED_EXECUTABLE: resolve('release/win-unpacked/JobApplyer.exe') });
    mkdirSync('output', { recursive: true });
    if (git('rev-parse', 'HEAD') !== sourceAtEntry || git('status', '--porcelain')) throw new Error('Source changed during packaged acceptance; rebuild and revalidate the final revision');
    const artifacts = ['release/win-unpacked/JobApplyer.exe', 'release/win-unpacked/resources/app.asar', ...readdirSync('release').filter((name) => name.endsWith('.exe')).map((name) => `release/${name}`)];
    writeFileSync('output/package-provenance.json', JSON.stringify({ source: sourceAtEntry, dirty: false,
      artifacts: Object.fromEntries(artifacts.map((path) => [path, hash(path)])),
      locks: Object.fromEntries(locks), node: process.version, bundledPython: '3.12.13', bundledChrome: '154.0.8037.57', protocol: 2, ledger: 2,
      verifiedAt: new Date().toISOString() }, null, 2));
  }
} finally {
  for (const [path, original] of locks) if (!existsSync(path) || hash(path) !== original) throw new Error(`Verification changed frozen lockfile ${path}`);
}
