import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { z } from 'zod';
import type { BrowserAction, Control, PageSnapshot, SessionName } from '../shared/contracts';
import {
  payloadSchemas,
  replySchema,
  resultSchemas,
  WORKER_VERSION,
  type WorkerCommand,
  type WorkerObservation,
} from '../shared/worker-contract';
import { challenge, publicUrl, requireControl } from './policy';
import { pythonRuntime } from './python-runtime';

export class WorkerSession {
  private child: ChildProcessWithoutNullStreams;
  private pending = new Map<
    string,
    {
      command: WorkerCommand;
      actionId: unknown;
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
    }
  >();
  private tail: Promise<unknown> = Promise.resolve();
  private exited = false;
  private cancelReplies = new Set<string>();
  get available() {
    return !this.exited;
  }
  constructor(python: string, worker: string) {
    this.child = spawn(python, ['-I', '-B', worker], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
      env: { ...process.env, PYTHONPATH: '', PYTHONHOME: '' },
    });
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      try {
        const reply = replySchema.parse(JSON.parse(line));
        if (this.acceptCancel(reply)) return;
        const pending = reply.id ? this.pending.get(reply.id) : undefined;
        if (!pending) throw new Error('Unknown or duplicate browser response ID');
        if (!reply.ok) {
          this.pending.delete(reply.id ?? '');
          pending.reject(new Error(`Browser worker ${reply.error.code}: ${reply.error.message}`));
          return;
        }
        const result = resultSchemas[pending.command].parse(reply.result);
        if (
          ['act', 'key', 'navigate_effect'].includes(pending.command) &&
          (!('actionId' in result) || result.actionId !== pending.actionId)
        )
          throw new Error('Browser worker action identity mismatch');
        this.pending.delete(reply.id);
        pending.resolve(result);
      } catch {
        this.terminate();
      }
    });
    this.child.stderr.on('data', () => {
      /* Never forward untrusted browser or secret text to logs. */
    });
    this.child.on('error', (error) => this.fail(error));
    this.child.on('exit', () => this.fail(new Error('Browser worker exited')));
  }
  private acceptCancel(reply: z.infer<typeof replySchema>): boolean {
    if (!reply.id || !this.cancelReplies.delete(reply.id)) return false;
    if (!reply.ok) throw new Error('Cancellation rejected');
    resultSchemas.cancel.parse(reply.result);
    return true;
  }
  private fail(error: Error) {
    this.exited = true;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
  request<C extends WorkerCommand>(
    command: C,
    payload: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<z.infer<(typeof resultSchemas)[C]>>;
  request(
    command: WorkerCommand,
    payload: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const task = async (): Promise<unknown> => {
      payloadSchemas[command].parse(payload);
      signal?.throwIfAborted();
      if (this.exited) throw new Error('Browser worker is unavailable');
      const id = randomUUID();
      return new Promise<unknown>((resolve, reject) => {
        let cancelled = false;
        let cancelWatchdog: ReturnType<typeof setTimeout> | undefined;
        const cancel = () => {
          if (cancelled) return;
          cancelled = true;
          const cancelId = randomUUID();
          this.cancelReplies.add(cancelId);
          this.child.stdin.write(
            `${JSON.stringify({ version: WORKER_VERSION, id: cancelId, command: 'cancel', payload: { requestId: id } })}\n`,
          );
          // A stuck native interaction cannot leave later commands free to run.
          cancelWatchdog = setTimeout(() => this.terminate(), 5000);
        };
        const finish = () => {
          clearTimeout(timer);
          if (cancelWatchdog) clearTimeout(cancelWatchdog);
          signal?.removeEventListener('abort', abort);
        };
        const timer = setTimeout(() => {
          cancel();
        }, 120000);
        const abort = () => {
          cancel();
        };
        signal?.addEventListener('abort', abort, { once: true });
        this.pending.set(id, {
          command,
          actionId: payload.actionId,
          resolve: (value) => {
            finish();
            if (cancelled) {
              this.terminate();
              reject(new Error('Browser worker request cancelled; outcome may be uncertain'));
            } else resolve(value);
          },
          reject: (error) => {
            finish();
            if (cancelled) this.terminate();
            reject(
              cancelled
                ? new Error('Browser worker request cancelled; outcome may be uncertain')
                : error,
            );
          },
        });
        this.child.stdin.write(
          `${JSON.stringify({ version: WORKER_VERSION, id, command, payload })}\n`,
        );
        if (signal?.aborted) abort();
      });
    };
    const result = this.tail.then(task, task);
    this.tail = result.catch(() => undefined);
    return result;
  }
  private terminate() {
    if (this.exited) return;
    const pid = this.child.pid;
    if (process.platform === 'win32' && pid)
      spawn('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    else if (pid) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        this.child.kill('SIGKILL');
      }
    }
    this.fail(new Error('Browser worker terminated'));
  }
  async close() {
    if (this.exited) return;
    try {
      await this.request('close', {}, AbortSignal.timeout(10000));
      this.child.stdin.end();
      await Promise.race([
        new Promise<void>((resolve) => this.child.once('exit', () => resolve())),
        new Promise<void>((resolve) => setTimeout(resolve, 2000)),
      ]);
    } catch {
      /* Forced process-tree cleanup follows a failed graceful close. */
    }
    if (!this.exited) this.terminate();
  }
}

export class PydollBrowsers {
  linkedInSession = false;
  private sessions = new Map<SessionName, WorkerSession>();
  private starting = new Map<SessionName, Promise<WorkerSession>>();
  private latest = new Map<SessionName, PageSnapshot>();
  private python: string;
  private worker: string;
  constructor(
    private root: string,
    private data: string,
    private packaged: boolean,
    pythonOverride = '',
  ) {
    this.python = pythonRuntime(root, packaged, pythonOverride);
    this.worker = join(root, 'scripts', 'browser_worker', 'worker.py');
  }
  async trackSessions(_changed: () => void) {
    /* Profile authentication is checked from page observations. */
  }
  private async session(name: SessionName, signal?: AbortSignal): Promise<WorkerSession> {
    const pending = this.starting.get(name);
    if (pending) return pending;
    const current = this.sessions.get(name);
    if (current?.available) return current;
    const startup = this.startSession(name, signal);
    this.starting.set(name, startup);
    try {
      return await startup;
    } finally {
      this.starting.delete(name);
    }
  }
  private async startSession(name: SessionName, signal?: AbortSignal) {
    let session = this.sessions.get(name);
    if (session?.available) return session;
    if (session) this.sessions.delete(name);
    const profileDir = join(this.data, 'browser-profiles', name);
    mkdirSync(profileDir, { recursive: true });
    const browserPath =
      !this.packaged && process.env.JOBAPPLYER_TEST_CHROME
        ? process.env.JOBAPPLYER_TEST_CHROME
        : this.packaged
          ? join(this.root, 'browser', 'chrome-win64', 'chrome.exe')
          : join(this.root, '.tools', 'browser', 'chrome-win64', 'chrome.exe');
    if (this.packaged && !existsSync(browserPath))
      throw new Error('The bundled Chromium runtime is missing. Reinstall JobApplyer.');
    session = new WorkerSession(this.python, this.worker);
    try {
      await session.request('hello', {}, signal);
      await session.request(
        'start',
        {
          profileDir,
          session: name,
          ...(existsSync(browserPath) ? { browserPath } : {}),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          headless: true,
        },
        signal,
      );
    } catch (error) {
      await session.close();
      this.sessions.delete(name);
      throw error;
    }
    this.sessions.set(name, session);
    return session;
  }
  private convert(raw: WorkerObservation): PageSnapshot {
    const frameKeys = [
      ...new Set(
        raw.elements.map(
          (element) =>
            element.frameId ?? (element.id.includes('::') ? element.id.split('::')[0] : 'top'),
        ),
      ),
    ];
    const controls: Control[] = raw.elements.map((element) => ({
      id: element.id,
      frame: frameKeys.indexOf(
        element.frameId ?? (element.id.includes('::') ? element.id.split('::')[0] : 'top'),
      ),
      tag: element.tag,
      type: element.type ?? '',
      role: element.role ?? undefined,
      label: observedControlLabel(element),
      question: element.question,
      contentEditable: element.contentEditable,
      name: element.name ?? undefined,
      value: element.value ?? '',
      checked: element.checked ?? undefined,
      required: Boolean(element.required),
      disabled: Boolean(element.disabled),
      href: element.href ? new URL(element.href, raw.url).toString() : '',
      options: (element.options ?? []).map((option) => option.value),
      optionDetails: (element.options ?? []).map((option) => ({
        value: option.value,
        text: option.text,
      })),
      maxLength: element.maxLength ?? -1,
      minLength: element.minLength,
      pattern: element.pattern,
      invalid: element.invalid,
      selectedText: element.selectedText,
      formIndex: element.formIndex,
      formAction: element.formAction,
      formMethod: element.formMethod,
      files: element.files,
      linkedInJobId: element.linkedInJobId,
      rect: element.rect,
      documentRect: element.documentRect,
      visible: element.visible,
      occluded: element.occluded,
      focused: element.focused,
      draggable: element.draggable,
    }));
    const text = raw.pageText ?? '';
    const completeness = raw.completeness;
    return {
      url: raw.url,
      title: raw.title,
      text,
      controls,
      blocked: challenge(text, raw.url),
      fingerprint: raw.fingerprint ?? String(raw.revision),
      revision: String(raw.revision),
      tabs: raw.tabs,
      viewport: raw.viewport,
      scrollBounds: raw.scrollBounds,
      completeness: {
        complete: Boolean(
          completeness?.topDocument && completeness.nestedFrames && completeness.shadowRoots,
        ),
        reason: completeness?.note,
      },
      jobContent: raw.jobContent
        ? { ...raw.jobContent, overviewUrl: raw.jobContent.overviewUrl ?? undefined }
        : {
            title: raw.title,
            company: '',
            candidates: [{ text, method: 'Rendered page text' }],
          },
    };
  }
  async navigate(
    name: SessionName,
    url: string,
    signal?: AbortSignal,
    effect?: { actionId: string; jobId: string; revision: number; targetId: string },
  ) {
    if (effect) {
      const result = await (await this.session(name, signal)).request(
        'navigate_effect',
        { ...effect, url: publicUrl(url) },
        signal,
      );
      this.latest.set(name, this.convert(result.observation));
      return;
    }
    const result = await (await this.session(name, signal)).request(
      'navigate',
      { url: publicUrl(url) },
      signal,
    );
    this.latest.set(name, this.convert(result));
  }
  async snapshot(name: SessionName, signal?: AbortSignal): Promise<PageSnapshot> {
    const result = await (await this.session(name, signal)).request('snapshot', {}, signal);
    const page = this.convert(result);
    this.latest.set(name, page);
    return page;
  }
  async scroll(
    name: SessionName,
    direction: 'up' | 'down',
    distance: number,
    signal?: AbortSignal,
  ) {
    const result = await (await this.session(name, signal)).request(
      'scroll',
      { direction, distance },
      signal,
    );
    this.latest.set(name, this.convert(result));
  }
  async history(name: SessionName, direction: 'back' | 'forward', signal?: AbortSignal) {
    const result = await (await this.session(name, signal)).request(
      'history',
      { direction },
      signal,
    );
    this.latest.set(name, this.convert(result));
  }
  async switchTab(name: SessionName, tabId: string, signal?: AbortSignal) {
    const page = this.latest.get(name) ?? (await this.snapshot(name, signal));
    const target = page.tabs?.find((tab) => tab.id === tabId && !tab.active);
    if (!target) throw new Error('Selected tab was not observed');
    publicUrl(target.url);
    const result = await (await this.session(name, signal)).request(
      'switch_tab',
      { tabId },
      signal,
    );
    this.latest.set(name, this.convert(result));
  }
  async key(
    name: SessionName,
    key: 'Tab' | 'Escape' | 'Enter',
    signal?: AbortSignal,
    actionId?: string,
    jobId?: string,
  ) {
    if (!actionId || !jobId) throw new Error('A durable action identity is required');
    const page = this.latest.get(name) ?? (await this.snapshot(name, signal));
    const result = await (await this.session(name, signal)).request(
      'key',
      {
        actionId,
        jobId,
        revision: Number(page.revision),
        key,
        targetId: page.controls.find((control) => control.focused)?.id ?? '',
      },
      signal,
    );
    this.latest.set(name, this.convert(result.observation));
  }
  async act(
    name: SessionName,
    action: BrowserAction,
    page: PageSnapshot,
    file?: string,
    signal?: AbortSignal,
    actionId?: string,
    jobId?: string,
  ) {
    signal?.throwIfAborted();
    if (this.latest.get(name) !== page) throw new Error('Stale page observation');
    const control = requireControl(action, page);
    if (!actionId || !jobId) throw new Error('A durable action identity is required');
    const operation = ['fill', 'fill_credential'].includes(action.kind)
      ? 'type'
      : action.kind.startsWith('upload_')
        ? 'upload'
        : action.kind;
    const value = file ?? (action.kind === 'check' ? action.value === 'true' : action.value);
    const result = await (await this.session(name, signal)).request(
      'act',
      {
        actionId,
        jobId,
        revision: Number(page.revision),
        targetId: control.id,
        operation,
        value,
        ...(action.kind === 'drag' ? { destinationId: action.value } : {}),
        exact: control.type === 'password' || /verification|one.time code|otp/i.test(control.label),
      },
      signal,
    );
    this.latest.set(name, this.convert(result.observation));
  }
  async reconcile(name: SessionName, actionId: string) {
    return (await this.session(name)).request('reconcile', { actionId });
  }
  show(name: SessionName) {
    void this.session(name)
      .then((session) => session.request('show', { visible: true }))
      .catch(() => {});
  }
  hide(_name: SessionName) {
    /* PyDoll does not support hiding an active Chrome window. */
  }
  async login(name: SessionName) {
    this.show(name);
    await this.navigate(
      name,
      name === 'mail' ? 'https://mail.google.com/' : 'https://www.linkedin.com/login',
    );
  }
  async preview(name: SessionName): Promise<string | null> {
    const session = this.sessions.get(name);
    if (!session) return null;
    const result = await session.request('screenshot', {});
    return `data:image/png;base64,${result.base64}`;
  }
  async close() {
    await Promise.allSettled([...this.starting.values()]);
    await Promise.allSettled([...this.sessions.values()].map((session) => session.close()));
    this.sessions.clear();
  }
}

function observedControlLabel(element: WorkerObservation['elements'][number]): string {
  const label = element.label ?? '';
  if (
    element.question &&
    ['radio', 'checkbox'].includes(element.type ?? '') &&
    !label.toLowerCase().includes(element.question.toLowerCase())
  )
    return `${element.question}: ${label}`.trim();
  return label;
}
