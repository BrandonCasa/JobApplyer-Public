import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Job, ResumeField, Revision, Settings } from '../shared/contracts';
import { pythonRuntime } from './python-runtime';
import { validateRevisions } from './resume-policy';

export class Documents {
  constructor(
    readonly root: string,
    readonly data: string,
    readonly packaged = false,
  ) {}
  async fields(): Promise<ResumeField[]> {
    return JSON.parse(
      await readFile(join(this.root, 'templates/fields.json'), 'utf8'),
    ) as ResumeField[];
  }
  python(settings: Settings) {
    return pythonRuntime(this.root, this.packaged, settings.pythonPath);
  }

  async render(
    job: Job,
    revisions: Revision[],
    settings: Settings,
    signal: AbortSignal,
  ): Promise<string> {
    signal.throwIfAborted();
    validateRevisions(revisions, await this.fields());
    const revisionId = randomUUID();
    const directory = join(this.data, 'applications', job.id, `.pending-${revisionId}`);
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, 'fields.json'),
      JSON.stringify(Object.fromEntries(revisions.map((r) => [r.id, r.value])), null, 2),
    );
    await writeFile(
      join(directory, 'provenance.json'),
      JSON.stringify(
        {
          job: { title: job.title, company: job.company, url: job.url },
          revisions,
          model: settings.model,
          generatedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
    );
    await runProcess(
      this.python(settings),
      [
        '-I',
        '-B',
        join(this.root, 'scripts/render.py'),
        '--output',
        directory,
        '--values',
        join(directory, 'fields.json'),
        ...(settings.tectonicPath ? ['--tectonic', settings.tectonicPath] : []),
      ],
      signal,
    );
    if (!existsSync(join(directory, 'resume.pdf')))
      throw new Error('PDF renderer returned without producing the resume');
    signal.throwIfAborted();
    const published = join(this.data, 'applications', job.id, revisionId);
    await rename(directory, published);
    return published;
  }
}
export function runProcess(command: string, args: string[], signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      windowsHide: true,
      shell: false,
      detached: process.platform !== 'win32',
    });
    let stopError: Error | undefined;
    let cleanup = Promise.resolve();
    const stop = () => {
      if (stopError) return;
      stopError = new Error(
        signal.aborted ? 'Document work cancelled' : 'Document renderer timed out',
      );
      cleanup = terminateDocumentProcess(child);
    };
    const timer = setTimeout(stop, 240000);
    signal.addEventListener('abort', stop, { once: true });
    let output = '';
    let errors = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-16000);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      errors = (errors + chunk.toString()).slice(-16000);
    });
    child.on('error', (error) => {
      stopError = error;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      void cleanup.then(() => {
        if (stopError) reject(stopError);
        else if (code === 0) resolve(output);
        else reject(new Error(`Document renderer failed (${code}): ${errors || output}`));
      });
    });
  });
}

function terminateDocumentProcess(child: ChildProcess): Promise<void> {
  if (!child.pid) return Promise.resolve();
  if (process.platform === 'win32') {
    return new Promise<void>((done) => {
      const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        shell: false,
      });
      killer.on('error', () => {
        child.kill();
        done();
      });
      killer.on('close', () => done());
    });
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }
  return Promise.resolve();
}
