import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
const root = resolve('tmp/exhaustiveness');
mkdirSync(root, { recursive: true });
try {
  writeFileSync(`${root}/unhandled.ts`, "function exhaustive(value: never): never { throw Error(String(value)); }\nfunction transition(state: 'ready' | 'late') { switch(state) { case 'ready': return 1; default: return exhaustive(state); } }\n");
  const ts = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '--ignoreConfig', '--noEmit', '--strict', '--skipLibCheck', `${root}/unhandled.ts`], { encoding: 'utf8' });
  if (ts.status === 0 || !/never/.test(ts.stdout + ts.stderr)) throw new Error('Unhandled TS workflow variant did not fail type checking');
  writeFileSync(`${root}/unhandled.py`, "from typing import Literal\ndef transition(state: Literal['ready', 'late']) -> None:\n    match state:\n        case 'ready':\n            return\n");
  writeFileSync(`${root}/pyrightconfig.json`, JSON.stringify({ include: ['unhandled.py'], typeCheckingMode: 'strict', reportMatchNotExhaustive: true }));
  const py = spawnSync('uv', ['run', '--frozen', 'pyright', '--project', `${root}/pyrightconfig.json`, '--outputjson'], { encoding: 'utf8' });
  if (py.status === 0 || !/reportMatchNotExhaustive/.test(py.stdout)) throw new Error('Unhandled Python workflow variant did not fail type checking');
  console.log('Unhandled TypeScript and Python workflow variants correctly fail verification');
} finally { rmSync(root, { recursive: true, force: true }); }
