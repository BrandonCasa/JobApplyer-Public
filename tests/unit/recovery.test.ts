import { createServer } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Documents } from '../../src/main/documents';
import { LocalModel } from '../../src/main/model';
import { answerIsGrounded, isSubmission, requireControl } from '../../src/main/policy';
import type { PydollBrowsers } from '../../src/main/pydoll-browsers';
import { Store } from '../../src/main/store';
import {
  type BrowserAction,
  type Control,
  type PageSnapshot,
  settingsSchema,
} from '../../src/shared/contracts';

vi.mock('electron', () => ({ powerSaveBlocker: { start: vi.fn(() => 1), stop: vi.fn() } }));
const { Engine } = await import('../../src/main/engine');
const control: Control = {
  id: '1',
  frame: 1,
  tag: 'input',
  type: 'text',
  label: 'Name',
  value: '',
  required: true,
  options: [],
  href: '',
  maxLength: 300,
};
const action: BrowserAction = {
  kind: 'fill',
  controlId: '1',
  value: 'Example Candidate',
  reason: '',
  evidence: 'Example Candidate',
};
describe('review round 1 regressions', () => {
  it.each(['Continue and submit application', 'Review and submit', 'Finish and send application'])(
    'treats compound final label as submission: %s',
    (label) => expect(isSubmission({ ...control, label })).toBe(true),
  );
  it('binds approved answers and rejects unrelated quotations', () => {
    expect(
      answerIsGrounded(
        { ...action, value: 'Male' },
        { ...control, label: 'Gender' },
        'Example Candidate',
        { Gender: 'Prefer not to say' },
      ),
    ).toBe(false);
    expect(
      answerIsGrounded(
        { ...action, value: '10 years of Rust experience' },
        control,
        'Example Candidate',
        {},
      ),
    ).toBe(false);
    expect(answerIsGrounded(action, control, 'Name: Example Candidate', {})).toBe(false);
    expect(
      answerIsGrounded(
        { ...action, evidence: 'An inexact model quotation' },
        control,
        'Name: Example Candidate',
        {},
      ),
    ).toBe(false);
    expect(
      answerIsGrounded(
        { ...action, value: '10', evidence: 'Started in 2010' },
        control,
        'Started in 2010',
        {},
      ),
    ).toBe(false);
  });
  it('rejects semantically unrelated numbers even when quoted verbatim', () => {
    expect(
      answerIsGrounded(
        { ...action, value: '10', evidence: 'Managed 10 servers' },
        { ...control, label: 'Years of Rust experience' },
        'Managed 10 servers',
        {},
      ),
    ).toBe(false);
  });
  it('does not let a saved refusal authorize a consent button', () => {
    const page: PageSnapshot = {
      url: '',
      title: '',
      text: '',
      controls: [{ ...control, tag: 'button', type: 'button', label: 'I agree' }],
      blocked: null,
      fingerprint: '',
    };
    expect(() => requireControl({ ...action, kind: 'click', value: 'false' }, page)).toThrow(
      'manual interaction',
    );
  });
  it('prevents click from bypassing choice validation', () => {
    const page: PageSnapshot = {
      url: '',
      title: '',
      text: '',
      controls: [{ ...control, type: 'radio' }],
      blocked: null,
      fingerprint: '',
    };
    expect(() => requireControl({ ...action, kind: 'click' }, page)).toThrow('typed');
    expect(() => requireControl({ ...action, kind: 'check', value: 'false' }, page)).toThrow(
      'radio',
    );
  });
  it('cancels a stalled nonstreaming Ollama response', async () => {
    const server = createServer(() => {});
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing port');
    const model = new LocalModel();
    const settings = settingsSchema.parse({ ollamaHost: `http://127.0.0.1:${address.port}` });
    const pending = model.generate(
      z.object({ value: z.string() }),
      'Return a value',
      settings,
      new AbortController().signal,
    );
    const timer = setTimeout(() => model.abort(), 50);
    try {
      await expect(pending).rejects.toThrow();
    } finally {
      clearTimeout(timer);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 3000);
  it('keeps the active resumed job first and stops on unrecorded confirmation', async () => {
    const store = new Store(':memory:', 'Known candidate facts');
    const first = store.add({
      title: 'Engineer A',
      company: 'A',
      url: 'https://a.example/job',
      description:
        'Build reliable backend services for this company. Responsibilities include designing reliable APIs, maintaining production services, reviewing code, and collaborating with product engineers to deliver features. Requirements include practical software engineering experience, knowledge of relational databases, automated testing, and the ability to explain technical decisions clearly to teammates.',
    });
    const second = store.add({
      title: 'Engineer B',
      company: 'B',
      url: 'https://b.example/job',
      description:
        'Build reliable backend services for this company. Responsibilities include designing reliable APIs, maintaining production services, reviewing code, and collaborating with product engineers to deliver features. Requirements include practical software engineering experience, knowledge of relational databases, automated testing, and the ability to explain technical decisions clearly to teammates.',
    });
    for (const job of [first, second]) store.update(job.id, { status: 'ready', approved: true });
    store.setConfig('activeApplication', first.id);
    vi.spyOn(store, 'settings').mockReturnValue({
      ...settingsSchema.parse({}),
      actionDelayMs: 1,
      navigationDelayMs: 0,
    });
    const navigate = vi.fn();
    const browsers = {
      navigate,
      snapshot: async () => ({
        url: first.url,
        text: 'Thank you for applying',
        controls: [],
        fingerprint: 'done',
        blocked: null,
      }),
    } as unknown as PydollBrowsers;
    const model = { health: async () => 'OK', abort() {} } as unknown as LocalModel;
    const engine = new Engine(
      store,
      browsers,
      model,
      { fields: async () => [] } as unknown as Documents,
      () => {},
    );
    engine.start('apply');
    for (let i = 0; i < 50 && engine.running; i++)
      await new Promise((resolve) => setTimeout(resolve, 5));
    expect(engine.running).toBe(false);
    expect(store.job(first.id).status).toBe('uncertain');
    expect(store.job(second.id).status).toBe('ready');
    expect(navigate).not.toHaveBeenCalled();
    store.close();
  });
});
