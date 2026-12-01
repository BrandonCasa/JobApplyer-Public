import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron } from '@playwright/test';
export async function captureWorkspace(app: ElectronApplication, path: string) {
  await (await app.firstWindow()).screenshot({ path, fullPage: true });
}
export function launchDesktop(data = mkdtempSync(join(tmpdir(), 'jobapplyer-e2e-'))) {
  const executablePath = process.env.JOBAPPLYER_PACKAGED_EXECUTABLE;
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key !== 'ELECTRON_RUN_AS_NODE'),
  );
  if (executablePath) {
    for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key];
    env.PATH = join(process.env.SystemRoot ?? 'C:/Windows', 'System32');
    env.PYTHONHOME = 'C:/nonexistent-python';
    env.PYTHONPATH = 'C:/nonexistent-site-packages';
  }
  return electron.launch({
    executablePath,
    args: executablePath
      ? []
      : [
          ...(process.platform === 'linux' ? ['--password-store=gnome-libsecret'] : []),
          process.platform === 'linux' ? 'tests/fixtures/electron-launch.cjs' : 'out/main/index.js',
        ],
    env: {
      ...env,
      JOBAPPLYER_TEST: '1',
      JOBAPPLYER_DATA_DIR: data,
    },
  });
}
