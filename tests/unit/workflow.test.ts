import { afterEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import { questionScope } from '../../src/main/answers';
import { Engine } from '../../src/main/engine';
import { JevDecision } from '../../src/main/jev';
import { requireControl, submissionConfirmed } from '../../src/main/policy';
import { Store } from '../../src/main/store';
import {
  type BrowserAction,
  type Control,
  type PageSnapshot,
  settingsSchema,
} from '../../src/shared/contracts';
import { applicationForm } from '../fixtures/application-form';

vi.mock('electron', () => ({ powerSaveBlocker: { start: vi.fn(() => 1), stop: vi.fn() } }));
vi.mock('node:timers/promises', () => ({
  setTimeout: async (_ms: number, _value: unknown, options: { signal: AbortSignal }) =>
    options.signal.throwIfAborted(),
}));

const control: Control = {
  id: 'send',
  frame: 0,
  tag: 'button',
  type: 'button',
  label: 'Confirm',
  value: '',
  required: false,
  options: [],
  href: '',
  maxLength: -1,
};
const page: PageSnapshot = {
  url: 'https://employer.example/apply',
  title: 'Application',
  text: 'Apply for Engineer',
  controls: [control],
  blocked: null,
  fingerprint: 'before',
};
const stores: Store[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const store of stores.splice(0)) store.close();
});

function workflow(
  autoSubmit: boolean,
  response: string,
  checkbox = false,
  receiptDelay = 0,
  databasePath = ':memory:',
) {
  const observed = checkbox
    ? {
        ...page,
        controls: [
          { ...control, tag: 'input', type: 'checkbox', label: 'Monday available', checked: false },
        ],
      }
    : page;
  const store = new Store(databasePath, 'Name: Example Candidate');
  stores.push(store);
  store.setConfig('settings', JSON.stringify(settingsSchema.parse({ autoSubmit })));
  const job = store.add({
    title: 'Engineer',
    company: 'Fixture',
    url: page.url,
    description:
      'Build reliable software and maintain production infrastructure. Responsibilities include designing reliable APIs, maintaining production services, reviewing code, and collaborating with product engineers to deliver features. Requirements include practical software engineering experience, knowledge of relational databases, automated testing, and the ability to explain technical decisions clearly to teammates.',
  });
  store.update(job.id, {
    status: 'ready',
    approved: true,
    answers: { [questionScope(observed, observed.controls[0] ?? control) ?? '']: 'true' },
  });
  let clicked = false;
  let observations = 0;
  const act = vi.fn(async (_session: string, _action: BrowserAction) => {
    expect(store.job(job.id).status).toBe(checkbox ? 'applying' : 'submission_pending');
    expect(store.submissionCount()).toBe(checkbox ? 0 : 1);
    clicked = true;
  });
  const engine = new Engine(
    store,
    {
      navigate: vi.fn(async () => {}),
      show: vi.fn(),
      act,
      snapshot: vi.fn(async () =>
        clicked && observations++ >= receiptDelay
          ? { ...observed, text: response, fingerprint: 'after' }
          : observed,
      ),
    },
    {
      health: async () => 'ready',
      abort: vi.fn(),
      tailor: async () => [],
      generate: async <T>(schema: z.ZodType<T>) =>
        schema.parse({
          kind: checkbox ? 'check' : 'click',
          controlId: 'send',
          value: checkbox ? 'true' : '',
          reason: '',
          evidence: '',
        }),
    },
    { fields: async () => [], render: async () => '' },
    vi.fn(),
  );
  return { engine, store, job, act };
}
async function run(engine: Engine) {
  engine.start('apply');
  await vi.waitFor(() => expect(engine.running).toBe(false));
}

describe('application workflow failure boundaries', () => {
  it('resolves unanswered fields before navigation ranking, then reobserves after scrolling', async () => {
    const fixture = workflow(true, '');
    fixture.store.setConfig('knowledge', 'Pronouns: he/him');
    const radio = {
      ...control,
      id: 'he',
      name: 'pronouns',
      tag: 'input',
      type: 'radio',
      question: 'Preferred Pronouns',
      label: 'Preferred Pronouns: He/Him',
      value: 'he',
      checked: false,
      rect: { x: 10, y: -100, width: 100, height: 30 },
    };
    const missing = {
      ...control,
      id: 'missing',
      name: 'missing',
      tag: 'input',
      type: 'text',
      label: 'Name Pronunciation',
    };
    let observed: PageSnapshot = {
      ...page,
      viewport: { width: 1000, height: 800, scrollX: 0, scrollY: 500 },
      scrollBounds: { canUp: true, canDown: true },
      controls: [radio, missing],
    };
    vi.mocked(fixture.engine.browsers.snapshot).mockImplementation(async () => observed);
    const scroll = vi.fn(async () => {
      observed = {
        ...observed,
        fingerprint: 'scrolled',
        controls: observed.controls.map((c) => ({
          ...c,
          rect: { x: 10, y: 50, width: 100, height: 30 },
        })),
      };
    });
    fixture.act.mockImplementation(async (_session, action) => {
      expect(action).toMatchObject({ kind: 'check', controlId: 'he', value: 'true' });
      expect(scroll).toHaveBeenCalledOnce();
      observed = {
        ...observed,
        fingerprint: 'checked',
        controls: observed.controls.map((c) => (c.id === 'he' ? { ...c, checked: true } : c)),
      };
    });
    vi.spyOn(fixture.engine.model, 'generate').mockImplementation(
      async <T>(schema: z.ZodType<T>, prompt: string) =>
        schema.parse({
          candidates:
            JSON.parse(prompt).question === 'Preferred Pronouns'
              ? [{ value: 'He/Him', sourceId: 0 }]
              : [],
        }),
    );
    const jev = new JevDecision(() => 'fixture');
    const navigation = vi
      .spyOn(jev, 'chooseAction')
      .mockRejectedValue(new Error('Navigation must not run with unresolved questions'));
    vi.spyOn(jev, 'chooseConfident').mockImplementation(async (_state, instruction) =>
      instruction.startsWith('Does') ? 'supported' : '0',
    );
    const engine = new Engine(
      fixture.store,
      { ...fixture.engine.browsers, scroll },
      fixture.engine.model,
      fixture.engine.documents,
      vi.fn(),
      jev,
    );
    await run(engine);
    expect(fixture.act).toHaveBeenCalledOnce();
    expect(navigation).not.toHaveBeenCalled();
    expect(fixture.store.job(fixture.job.id).note).toBe(
      'A grounded answer is required for: Name Pronunciation',
    );
    expect(fixture.store.job(fixture.job.id).pendingAnswer?.question).toBe('Name Pronunciation');
    expect(fixture.store.submissionCount()).toBe(0);
  });

  it('does not split answer probability across duplicate evidence citations', async () => {
    const fixture = workflow(true, '');
    fixture.store.setConfig('knowledge', 'Work authorization: authorized to work in Canada.');
    const field = {
      ...control,
      tag: 'select',
      type: 'select-one',
      label: 'Are you authorized to work in Canada?',
      options: ['yes', 'no'],
      optionDetails: [
        { value: 'yes', text: 'Yes' },
        { value: 'no', text: 'No' },
      ],
    };
    vi.spyOn(fixture.engine.model, 'generate').mockImplementation(async <T>(schema: z.ZodType<T>) =>
      schema.parse({
        candidates: [
          { value: 'Yes', sourceId: 0 },
          { value: 'Yes', evidence: 'authorized to work in Canada' },
        ],
      }),
    );
    const jev = new JevDecision(() => 'fixture');
    const choose = vi
      .spyOn(jev, 'chooseConfident')
      .mockResolvedValueOnce('supported')
      .mockResolvedValueOnce('0');
    const engine = new Engine(
      fixture.store,
      fixture.engine.browsers,
      fixture.engine.model,
      fixture.engine.documents,
      vi.fn(),
      jev,
    );
    // biome-ignore lint/complexity/useLiteralKeys: Exercise resolver without browser input.
    const result = await engine['resolveJevField'](
      fixture.job,
      { ...page, controls: [field] },
      field,
      new AbortController().signal,
    );
    expect(result).toMatchObject({ kind: 'select', value: 'yes' });
    expect(choose).toHaveBeenCalledTimes(2);
    expect(choose.mock.calls[1]?.[2]).toEqual([{ id: '0', description: 'Yes' }]);
  });

  it.each(['LinkedIn', 'Github / Personal Website'])(
    'generates and ranks an exact KB profile URL without a redundant entailment vote: %s',
    async (label) => {
      const fixture = workflow(true, '');
      const platform = label === 'LinkedIn' ? 'LinkedIn' : 'GitHub';
      const value =
        label === 'LinkedIn'
          ? 'https://www.linkedin.com/in/fixture/'
          : 'https://github.com/fixture';
      const evidence = `${platform}: ${value}`;
      fixture.store.setConfig('knowledge', evidence);
      const field = {
        ...control,
        id: 'profile',
        name: 'profile',
        tag: 'input',
        type: 'url',
        label,
      };
      const observed = { ...page, controls: [field] };
      const generate = vi
        .spyOn(fixture.engine.model, 'generate')
        .mockImplementation(async <T>(schema: z.ZodType<T>, prompt: string) => {
          expect(JSON.parse(prompt).sources).toContain(evidence);
          return schema.parse({ candidates: [{ value, evidence }] });
        });
      const jev = new JevDecision(() => 'fixture');
      const choose = vi.spyOn(jev, 'chooseConfident').mockResolvedValue('0');
      const engine = new Engine(
        fixture.store,
        fixture.engine.browsers,
        fixture.engine.model,
        fixture.engine.documents,
        vi.fn(),
        jev,
      );
      // biome-ignore lint/complexity/useLiteralKeys: Exercise the private resolver without dispatching browser input.
      const action = await engine['resolveJevField'](
        fixture.job,
        observed,
        field,
        new AbortController().signal,
      );
      expect(action).toMatchObject({ kind: 'fill', controlId: field.id, value });
      expect(generate).toHaveBeenCalledOnce();
      expect(choose).toHaveBeenCalledOnce();
      expect(choose.mock.calls[0]?.[0]).toMatchObject({ candidateFacts: [evidence] });
      expect(choose.mock.calls[0]?.[2]).toEqual([{ id: '0', description: value }]);
    },
  );

  it.each(['supported', 'unsupported', null] as const)(
    'resolves a radio question from KB candidates only when Jev supports it: %s',
    async (verdict) => {
      const fixture = workflow(true, '');
      const evidence = 'Preferred Pronouns: he/him';
      fixture.store.setConfig('knowledge', evidence);
      const radio = {
        ...control,
        id: 'she',
        name: 'pronouns',
        tag: 'input',
        type: 'radio',
        question: 'Preferred Pronouns',
        label: 'Preferred Pronouns: She/Her',
        value: 'she',
        checked: false,
      };
      const other = { ...radio, id: 'he', label: 'Preferred Pronouns: He/Him', value: 'he' };
      const observed = { ...page, controls: [radio, other] };
      vi.spyOn(fixture.engine.model, 'generate').mockImplementation(
        async <T>(schema: z.ZodType<T>, prompt: string) => {
          expect(JSON.parse(prompt).question).toBe('Preferred Pronouns');
          expect(JSON.parse(prompt).options).toEqual(['She/Her', 'He/Him']);
          return schema.parse({ candidates: [{ value: 'He/Him', evidence }] });
        },
      );
      const jev = new JevDecision(() => 'fixture');
      vi.spyOn(jev, 'chooseConfident').mockResolvedValueOnce(verdict).mockResolvedValueOnce('0');
      const engine = new Engine(
        fixture.store,
        fixture.engine.browsers,
        fixture.engine.model,
        fixture.engine.documents,
        vi.fn(),
        jev,
      );
      // biome-ignore lint/complexity/useLiteralKeys: Exercise the private resolver without dispatching browser input.
      const action = await engine['resolveJevField'](
        fixture.job,
        observed,
        radio,
        new AbortController().signal,
      );
      if (verdict === 'supported')
        expect(action).toMatchObject({ kind: 'check', controlId: 'he', value: 'true' });
      else expect(action).toBeNull();
    },
  );

  it.each([
    'invented-option',
    'invented-evidence',
    'invalid-source',
    'missing-fact',
    'consent',
    'low-rank',
  ])('does not enter an unsupported generated choice: %s', async (failure) => {
    const fixture = workflow(true, '');
    const evidence = 'I can commute to Seattle one day per week.';
    fixture.store.setConfig('knowledge', evidence);
    const field = {
      ...control,
      tag: 'select',
      type: 'select-one',
      label:
        failure === 'consent' ? 'I consent to sharing my data' : 'Which office can you commute to?',
      options: ['sea', 'sf'],
      optionDetails: [
        { value: 'sea', text: 'Seattle' },
        { value: 'sf', text: 'San Francisco' },
      ],
    };
    const observed = { ...page, controls: [field] };
    const generate = vi
      .spyOn(fixture.engine.model, 'generate')
      .mockImplementation(async <T>(schema: z.ZodType<T>) =>
        schema.parse({
          candidates:
            failure === 'missing-fact'
              ? []
              : [
                  {
                    value: failure === 'invented-option' ? 'Boston' : 'Seattle',
                    evidence: failure === 'invented-evidence' ? 'Invented source quote' : evidence,
                    ...(failure === 'invalid-source' ? { sourceId: 999 } : {}),
                  },
                ],
        }),
      );
    const jev = new JevDecision(() => 'fixture');
    vi.spyOn(jev, 'chooseConfident').mockResolvedValueOnce('supported').mockResolvedValueOnce(null);
    const engine = new Engine(
      fixture.store,
      fixture.engine.browsers,
      fixture.engine.model,
      fixture.engine.documents,
      vi.fn(),
      jev,
    );
    expect(
      // biome-ignore lint/complexity/useLiteralKeys: Exercise the private resolver without dispatching browser input.
      await engine['resolveJevField'](fixture.job, observed, field, new AbortController().signal),
    ).toBeNull();
    if (failure === 'consent') expect(generate).not.toHaveBeenCalled();
  });

  it('fills the employer fixture name and email before pausing on an unknown specific question', async () => {
    const fixture = workflow(true, '', false, 0, process.env.JOBAPPLYER_FIXTURE_DATABASE);
    fixture.store.setConfig('knowledge', 'Name: Fixture Person\nEmail: fixture@example.com');
    let observed = structuredClone(applicationForm);
    vi.mocked(fixture.engine.browsers.snapshot).mockImplementation(async () => observed);
    fixture.act.mockImplementation(async (_session, action) => {
      observed = {
        ...observed,
        fingerprint: action.controlId,
        controls: observed.controls.map((c) =>
          c.id === action.controlId ? { ...c, value: action.value } : c,
        ),
      };
    });
    vi.spyOn(fixture.engine.model, 'generate').mockImplementation(async <T>(schema: z.ZodType<T>) =>
      schema.parse({ candidates: [] }),
    );
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const request = JSON.parse(String(init?.body));
      const ids = Object.keys(request.questions.selection.criteria);
      const choice = !observed.controls[0]?.value
        ? 'name'
        : !observed.controls[3]?.value
          ? 'email'
          : 'pronunciation';
      return new Response(
        JSON.stringify({
          answers: {
            selection: {
              type: 'choice',
              choice,
              confidence: 0.78,
              probabilities: Object.fromEntries(ids.map((id) => [id, id === choice ? 0.89 : 0.01])),
            },
          },
        }),
      );
    });
    const engine = new Engine(
      fixture.store,
      fixture.engine.browsers,
      fixture.engine.model,
      fixture.engine.documents,
      vi.fn(),
      new JevDecision(() => 'fixture-key'),
    );
    await run(engine);
    expect(fixture.act.mock.calls.map((call) => call[1].controlId)).toEqual(['name', 'email']);
    expect(fixture.store.job(fixture.job.id).note).toBe(
      'A grounded answer is required for: Name Pronunciation',
    );
    expect(fixture.store.submissionCount()).toBe(0);
  });

  it.each(['blocked', 'incomplete'] as const)(
    'validates a fresh %s observation before retrying Jev',
    async (failure) => {
      const fixture = workflow(true, '');
      vi.mocked(fixture.engine.browsers.snapshot)
        .mockResolvedValueOnce(page)
        .mockResolvedValue({
          ...page,
          blocked: failure === 'blocked' ? 'Verification challenge' : null,
          completeness: { complete: failure !== 'incomplete', reason: 'Unobserved frame' },
        });
      const chooseAction = vi.fn(async () => ({
        kind: 'ask' as const,
        controlId: '',
        value: '',
        evidence: '',
        reason: 'Jev control selection: low_confidence',
      }));
      const engine = new Engine(
        fixture.store,
        fixture.engine.browsers,
        fixture.engine.model,
        fixture.engine.documents,
        vi.fn(),
        { chooseAction, chooseConfident: vi.fn() },
      );
      await run(engine);
      expect(chooseAction).toHaveBeenCalledTimes(1);
      expect(fixture.act).not.toHaveBeenCalled();
      expect(fixture.store.job(fixture.job.id).note).toContain(
        failure === 'blocked' ? 'Verification challenge' : 'inventory every interactive region',
      );
    },
  );

  it('advances past populated fields to an unfinished upload instead of re-entering their values', async () => {
    const { engine, store, job, act } = workflow(false, '');
    const name = {
      ...control,
      id: 'name',
      tag: 'input',
      type: 'text',
      label: 'Full Name',
      value: 'Candidate',
    };
    const upload = {
      ...control,
      id: 'resume',
      tag: 'input',
      type: 'file',
      label: 'Resume',
      required: true,
    };
    const observed = { ...page, controls: [name, upload] };
    store.update(job.id, { answers: { [questionScope(observed, name) ?? '']: name.value } });
    vi.mocked(engine.browsers.snapshot).mockResolvedValue(observed);
    act.mockImplementation(async () => {
      vi.mocked(engine.browsers.snapshot).mockResolvedValue({
        ...observed,
        fingerprint: 'uploaded',
        controls: [name, { ...upload, files: ['resume.pdf'] }],
      });
    });
    vi.spyOn(engine.model, 'generate').mockImplementation(
      async <T>(schema: z.ZodType<T>, prompt: string) => {
        const context = JSON.parse(prompt);
        expect(context.completedFields).toContain('Full Name');
        expect(
          schema.safeParse({
            kind: 'fill',
            controlId: name.id,
            value: name.value,
            reason: '',
            evidence: '',
          }).success,
        ).toBe(false);
        return schema.parse(
          context.page.controls.length
            ? { kind: 'upload_resume', controlId: upload.id, value: '', reason: '', evidence: '' }
            : {
                kind: 'ask',
                controlId: '',
                value: '',
                reason: 'Review complete form',
                evidence: '',
              },
        );
      },
    );
    await run(engine);
    expect(act).toHaveBeenCalledTimes(1);
    expect(act.mock.calls[0]?.slice(0, 2)).toMatchObject([
      'application',
      { kind: 'upload_resume', controlId: 'resume' },
    ]);
    expect(store.job(job.id).note).toBe('Review complete form');
  });
  it('excludes a skipped optional field from approval replay and model decoding', async () => {
    const { engine, store, job, act } = workflow(false, '');
    const optional = { ...control, tag: 'input', type: 'text', label: 'Name Pronunciation' };
    const observed = { ...page, controls: [optional] };
    const scope = questionScope(observed, optional);
    if (!scope) throw new Error('Missing scope');
    store.update(job.id, { skippedQuestions: [scope], answers: { [scope]: 'Old pronunciation' } });
    vi.mocked(engine.browsers.snapshot).mockResolvedValue(observed);
    vi.spyOn(engine.model, 'generate').mockImplementation(
      async <T>(schema: z.ZodType<T>, prompt: string) => {
        expect(JSON.parse(prompt).skippedOptionalQuestions).toEqual(['Name Pronunciation']);
        expect(JSON.parse(prompt).page.controls).toEqual([]);
        expect(
          schema.safeParse({
            kind: 'fill',
            controlId: optional.id,
            value: 'Wrong',
            reason: '',
            evidence: '',
          }).success,
        ).toBe(false);
        return schema.parse({
          kind: 'ask',
          controlId: '',
          value: '',
          reason: 'Next real question',
          evidence: '',
        });
      },
    );
    await run(engine);
    expect(act).not.toHaveBeenCalled();
    expect(store.job(job.id).note).toBe('Next real question');
  });
  it.each([false, true])(
    'pauses with an empty answer instead of a substituted profile URL (previously approved: %s)',
    async (approved) => {
      const { engine, store, job, act } = workflow(false, '');
      const field = { ...control, tag: 'input', type: 'url', label: 'LinkedIn' };
      const observed = { ...page, controls: [field] };
      vi.mocked(engine.browsers.snapshot).mockResolvedValue(observed);
      const scope = questionScope(observed, field);
      if (!scope) throw new Error('Missing fixture scope');
      const value = 'https://github.com/candidate';
      store.update(job.id, { answers: approved ? { [scope]: value } : {} });
      vi.spyOn(engine.model, 'generate').mockImplementation(async <T>(schema: z.ZodType<T>) =>
        schema.parse({
          kind: 'fill',
          controlId: field.id,
          value,
          evidence: value,
          reason: 'Use available profile',
        }),
      );
      await run(engine);
      expect(store.job(job.id)).toMatchObject({
        status: 'needs_input',
        pendingAnswer: { question: 'LinkedIn', value: '', evidence: '', scope },
      });
      expect(store.job(job.id).note).toContain('LinkedIn profile URL');
      expect(act).not.toHaveBeenCalled();
      expect(store.submissionCount()).toBe(0);
    },
  );
  it('continues only the requested application even after a successful submission', async () => {
    const { engine, store, job, act } = workflow(true, 'Your application has been received.');
    const other = store.add({
      title: 'Other role',
      company: 'Other employer',
      url: 'https://other.example/apply',
      description: job.description,
    });
    store.update(other.id, { status: 'ready', approved: true });
    engine.start('apply', job.id);
    await vi.waitFor(() => expect(engine.running).toBe(false));
    expect(store.job(job.id).status).toBe('submitted');
    expect(store.job(other.id)).toMatchObject({ status: 'ready', actionCount: 0 });
    expect(act).toHaveBeenCalledTimes(1);
  });
  it('keeps exact long option text and constrains the schema to controls retained in the prompt', async () => {
    const { engine } = workflow(false, '');
    const option = 'A'.repeat(160);
    const options = Array.from({ length: 45 }, (_, i) => `${option}${i}`);
    const field = { ...control, tag: 'select', type: 'select-one', label: 'Location', options };
    vi.mocked(engine.browsers.snapshot).mockResolvedValue({ ...page, controls: [field] });
    const generate = vi
      .spyOn(engine.model, 'generate')
      .mockImplementation(async <T>(schema: z.ZodType<T>, prompt: string) => {
        expect(
          schema.safeParse({
            kind: 'select',
            controlId: field.id,
            value: options[0],
            reason: '',
            evidence: '',
          }).success,
        ).toBe(true);
        const context = JSON.parse(prompt);
        expect(context.page.controls[0].options[0]).toBe(options[0]);
        return schema.parse({
          kind: 'ask',
          controlId: '',
          value: '',
          reason: 'Review location.',
          evidence: '',
        });
      });
    await run(engine);
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it('waits for a delayed receipt without repeating the submitting click', async () => {
    const { engine, store, job, act } = workflow(
      true,
      'Your application has been received.',
      false,
      3,
    );
    await run(engine);
    expect(store.job(job.id).status).toBe('submitted');
    expect(act).toHaveBeenCalledTimes(1);
  });
  it('navigates an Ashby-style landing page before proposing form answers, with manual submission mode', async () => {
    const { engine, store, job, act } = workflow(false, '');
    const link = { ...control, tag: 'a', label: 'Application', href: `${page.url}/application` };
    const form = {
      ...page,
      url: link.href,
      controls: [{ ...control, tag: 'input', type: 'text', label: 'Name' }],
    };
    vi.mocked(engine.browsers.snapshot)
      .mockResolvedValueOnce({ ...page, loading: true, controls: [] })
      .mockResolvedValueOnce({ ...page, controls: [link] })
      .mockResolvedValue(form);
    act.mockImplementation(async () => {
      expect(store.job(job.id).status).toBe('applying');
      expect(store.submissionCount()).toBe(0);
    });
    const generate = vi.spyOn(engine.model, 'generate').mockResolvedValue({
      kind: 'ask',
      controlId: '',
      value: '',
      reason: 'Missing name',
      evidence: '',
    });
    await run(engine);
    expect(act).toHaveBeenCalledTimes(1);
    expect(act.mock.calls[0]?.slice(0, 2)).toMatchObject(['application', { kind: 'navigate' }]);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(store.job(job.id)).toMatchObject({
      status: 'needs_input',
      lastUrl: link.href,
      note: 'Missing name',
    });
  });
  it('allows ordinary checkbox interaction without reserving a submission', async () => {
    const { engine, store, job, act } = workflow(false, 'Thank you for applying', true);
    await run(engine);
    expect(act).toHaveBeenCalled();
    expect(store.job(job.id).status).toBe('uncertain');
    expect(store.submissionCount()).toBe(0);
  });
  it('does not treat a checkbox callback as an attempted submission', async () => {
    const { engine, store, job, act } = workflow(true, 'Unexpected response', true);
    await run(engine);
    expect(store.job(job.id).status).toBe('needs_input');
    expect(act).toHaveBeenCalled();
    expect(store.submissionCount()).toBe(0);
  });
  it('rejects a repeated upload to an occupied file control', () => {
    expect(() =>
      requireControl(
        { kind: 'upload_resume', controlId: 'send', value: '', reason: '', evidence: '' },
        {
          ...page,
          controls: [
            { ...control, tag: 'input', type: 'file', label: 'Resume', files: ['resume.pdf'] },
          ],
        },
      ),
    ).toThrow('already attached');
  });
  it('never clicks a JavaScript-backed Confirm button when auto-submit is off', async () => {
    const { engine, store, job, act } = workflow(false, 'Thank you for applying');
    await run(engine);
    expect(act).not.toHaveBeenCalled();
    expect(store.job(job.id).status).toBe('needs_input');
    expect(store.submissionCount()).toBe(0);
  });
  it.each([
    'No application received. Please try again.',
    'Once your application has been submitted, you will receive an email.',
    'Click submit to send your application.',
    'Your application was not submitted.',
    'Thank you for applying\nAn error occurred. Try again.',
  ])('keeps ambiguous or failed results uncertain and never retries: %s', async (message) => {
    const { engine, store, job, act } = workflow(true, message);
    await run(engine);
    expect(store.job(job.id).status).toBe('uncertain');
    await run(engine);
    expect(act).toHaveBeenCalledTimes(1);
  });
  it('confirms an affirmative transition after durable intent', async () => {
    const { engine, store, job } = workflow(true, 'Your application has been received.');
    await run(engine);
    expect(store.job(job.id).status).toBe('submitted');
    expect(store.config('activeApplication')).toBe('');
  });
  it.each(['Withdraw application', 'Delete account', 'Pay now'])(
    'rejects unrelated or destructive button %s',
    (label) => {
      expect(() =>
        requireControl(
          { kind: 'click', controlId: 'send', value: '', reason: '', evidence: '' },
          { ...page, controls: [{ ...control, label }] },
        ),
      ).toThrow('manual');
    },
  );
  it.each([
    ['upload_resume', 'Government-issued ID'],
    ['upload_resume', 'Cover letter'],
    ['upload_cover', 'Resume'],
    ['upload_cover', 'Photo'],
    ['upload_resume', 'Attachment'],
  ] as const)('rejects mismatched %s field %s', (kind, label) => {
    const action: BrowserAction = { kind, controlId: 'send', value: '', reason: '', evidence: '' };
    expect(() =>
      requireControl(action, {
        ...page,
        controls: [{ ...control, tag: 'input', type: 'file', label }],
      }),
    ).toThrow('purpose');
  });
  it('accepts precise resume and cover-letter upload purposes', () => {
    for (const [kind, label] of [
      ['upload_resume', 'Resume / CV'],
      ['upload_cover', 'Cover letter'],
    ] as const)
      expect(
        requireControl(
          { kind, controlId: 'send', value: '', reason: '', evidence: '' },
          { ...page, controls: [{ ...control, tag: 'input', type: 'file', label }] },
        ).label,
      ).toBe(label);
    expect(submissionConfirmed('Your application has been received.')).toBe(true);
  });
});
