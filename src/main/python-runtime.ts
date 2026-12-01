import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Both privileged subprocess owners must resolve the same installed interpreter. */
export function pythonRuntime(root: string, packaged: boolean, override = ''): string {
  if (override) return override;
  if (packaged) {
    const bundled = join(root, 'python', 'python.exe');
    if (!existsSync(bundled))
      throw new Error('Bundled document runtime is missing. Reinstall the latest release.');
    return bundled;
  }
  const executable = process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python';
  const venv = join(root, '.venv', executable);
  return existsSync(venv) ? venv : 'python';
}
