import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { WorkerSession } from '../../src/main/pydoll-browsers';
import { pythonRuntime } from '../../src/main/python-runtime';

it.each([
  'print("not-json", flush=True)',
  'print(json.dumps({"version": 1, "id": request["id"], "ok": True, "result": {}}), flush=True)',
  'print(json.dumps({"version": 2, "id": "unknown", "ok": True, "result": {}}), flush=True)',
  'print(json.dumps({"version": 2, "id": request["id"], "ok": True, "result": {"started": True}}), flush=True)',
])(
  'rejects a hostile subprocess reply promptly without leaving requests pending: %s',
  async (reply) => {
    const directory = mkdtempSync(join(tmpdir(), 'jobapplyer-wire-negative-'));
    const script = join(directory, 'hostile.py');
    writeFileSync(
      script,
      `import json, sys, time\nrequest = json.loads(sys.stdin.readline())\n${reply}\ntime.sleep(30)\n`,
    );
    const worker = new WorkerSession(pythonRuntime(process.cwd(), false), script);
    try {
      await expect(worker.request('hello', {}, AbortSignal.timeout(2000))).rejects.toThrow();
      expect(worker.available).toBe(false);
      await expect(worker.request('hello', {})).rejects.toThrow('unavailable');
    } finally {
      await worker.close();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
