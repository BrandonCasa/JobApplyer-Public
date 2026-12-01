import { afterEach, expect, it, vi } from 'vitest';
import { questionScope, skipQuestionScope } from '../../src/main/answers';
import { JevClient, JevDecision } from '../../src/main/jev';
import type { PageSnapshot } from '../../src/shared/contracts';
import { applicationForm } from '../fixtures/application-form';

afterEach(() => vi.restoreAllMocks());

it('treats radio options as a question and routes uncertain selection to answer resolution', async () => {
  const base = applicationForm.controls[2];
  if (!base) throw new Error('Missing radio fixture');
  const choices = ['San Francisco', 'Seattle'].map((text, index) => ({
    ...base,
    id: `office-${index}`,
    name: 'office',
    question: 'Which office can you commute to?',
    label: `Which office can you commute to?: ${text}`,
    value: String(index),
    checked: false,
  }));
  const page = { ...applicationForm, controls: choices };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    const criteria = request.questions.selection.criteria;
    expect(criteria['office-0'].label).toBe('Which office can you commute to?');
    expect(criteria['office-0'].answerOptions).toHaveLength(2);
    expect(criteria['office-1']).toBeUndefined();
    expect(request.state.controls).toHaveLength(2);
    return new Response(
      JSON.stringify({
        answers: {
          selection: {
            type: 'choice',
            choice: 'office-0',
            confidence: 0.27,
            probabilities: Object.fromEntries(
              Object.keys(criteria).map((id) => [id, id === 'office-0' ? 0.3 : 0.01]),
            ),
          },
        },
      }),
    );
  });
  const action = await new JevDecision(() => 'key').chooseAction(
    page,
    'Apply',
    new AbortController().signal,
  );
  expect(action).toMatchObject({ kind: 'ask', controlId: 'office-0', value: '' });
});

it('does not revisit an approved populated radio group', async () => {
  const base = applicationForm.controls[2];
  if (!base) throw new Error('Missing radio fixture');
  const radio = { ...base, question: 'Preferred Pronouns', name: 'pronouns', checked: true };
  const page = {
    ...applicationForm,
    controls: [
      radio,
      { ...radio, id: 'other', label: 'Preferred Pronouns: She/Her', checked: false },
    ],
  };
  vi.spyOn(JevClient.prototype, 'choose').mockResolvedValue({
    type: 'choice',
    choice: radio.id,
    confidence: 0.99,
    probabilities: { [radio.id]: 0.99 },
  });
  const action = await new JevDecision(() => 'key').chooseAction(
    page,
    'Apply',
    new AbortController().signal,
    { answers: { [questionScope(page, radio) ?? '']: 'true' } },
  );
  expect(action).toMatchObject({
    kind: 'ask',
    controlId: '',
    reason: 'Jev control selection: no_suitable_choice',
  });
});

it.each([
  [0.9, 0.9, 'selected'],
  [0.84, 0.68, 'value_resolution'],
  [0.89, 0.78, 'value_resolution'],
] as const)(
  'reports selection scores without candidate values (%s, %s)',
  async (probability, confidence, outcome) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const request = JSON.parse(String(init?.body));
      expect(request.questions.selection.instructions).toContain(
        'requests grounded answer resolution',
      );
      const ids = Object.keys(request.questions.selection.criteria);
      return new Response(
        JSON.stringify({
          answers: {
            selection: {
              type: 'choice',
              choice: 'name',
              confidence,
              probabilities: Object.fromEntries(
                ids.map((id) => [id, id === 'name' ? probability : 0.01]),
              ),
            },
          },
        }),
      );
    });
    const report = vi.fn();
    const action = await new JevDecision(() => 'key').chooseAction(
      applicationForm,
      'Complete application',
      new AbortController().signal,
      { report },
    );
    expect(report).toHaveBeenCalledWith({
      stage: 'control_selection',
      outcome,
      controlCount: 5,
      probability,
      confidence,
    });
    expect(action).toMatchObject({ kind: 'ask', controlId: 'name', value: '' });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  },
);

it.each(['submit', 'file', 'checkbox', 'password', 'sensitive'])(
  'does not relax confidence for %s controls',
  async (type) => {
    const first = applicationForm.controls[0];
    if (!first) throw new Error('Invalid fixture');
    const control = {
      ...first,
      type: type === 'sensitive' ? 'text' : type,
      label: type === 'sensitive' ? 'Social security number' : type,
    };
    vi.spyOn(JevClient.prototype, 'choose').mockResolvedValue({
      type: 'choice',
      choice: control.id,
      probabilities: { [control.id]: 0.89, __none__: 0.11 },
      confidence: 0.78,
    });
    const result = await new JevDecision(() => 'key').chooseAction(
      { ...applicationForm, controls: [control] },
      'Apply',
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      kind: 'ask',
      controlId: '',
      reason: 'Jev control selection: low_confidence',
    });
  },
);

it('keeps the full annotated inventory and refuses to refill completed or skipped fields', async () => {
  const first = applicationForm.controls[0];
  const pronunciation = applicationForm.controls[1];
  if (!first || !pronunciation) throw new Error('Invalid fixture');
  const name = { ...first, value: 'Fixture Person' };
  const page = { ...applicationForm, controls: [name, ...applicationForm.controls.slice(1)] };
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    const criteria = request.questions.selection.criteria;
    if (Object.keys(criteria).length > 2) {
      expect(
        request.state.controls.find((c: { id: string }) => c.id === 'name').completedApproved,
      ).toBe(true);
      expect(
        request.state.controls.find((c: { id: string }) => c.id === 'pronunciation').skipped,
      ).toBe(true);
      expect(request.state.controls).toHaveLength(page.controls.length);
      expect(criteria.name).toBeUndefined();
      expect(criteria.pronunciation).toBeUndefined();
      expect(request.state.documents.resume).toBe(false);
    }
    return new Response(
      JSON.stringify({
        answers: {
          selection: {
            type: 'choice',
            choice: '__none__',
            confidence: 0.99,
            probabilities: Object.fromEntries(
              Object.keys(criteria).map((id) => [id, id === '__none__' ? 0.99 : 0.01]),
            ),
          },
        },
      }),
    );
  });
  const result = await new JevDecision(() => 'key').chooseAction(
    page,
    'Apply',
    new AbortController().signal,
    {
      answers: { [questionScope(page, name) ?? '']: name.value },
      skippedQuestions: [skipQuestionScope(page, pronunciation) ?? ''],
      documents: { resume: false, cover: false },
    },
  );
  expect(fetch).toHaveBeenCalled();
  expect(result).toMatchObject({
    kind: 'ask',
    controlId: '',
    reason: 'Jev control selection: no_suitable_choice',
  });
});

it.each([
  [0.95, 0.95, 'upload_resume'],
  [0.25, 0.22, 'ask'],
] as const)(
  'ranks prepared required uploads separately without relaxing thresholds (%s, %s)',
  async (probability, confidence, kind) => {
    const resume = applicationForm.controls.find((c) => c.type === 'file');
    if (!resume) throw new Error('Missing resume fixture');
    const page = {
      ...applicationForm,
      controls: [
        ...applicationForm.controls.map((c) =>
          c.id === resume.id ? { ...c, visible: false, occluded: true } : c,
        ),
        { ...resume, id: 'autofill', label: '', required: false },
      ],
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const request = JSON.parse(String(init?.body));
      expect(Object.keys(request.questions.selection.criteria)).toEqual([resume.id, '__none__']);
      expect(request.state.controls).toHaveLength(page.controls.length);
      expect(request.state.documents.resume).toBe(true);
      return new Response(
        JSON.stringify({
          answers: {
            selection: {
              type: 'choice',
              choice: resume.id,
              confidence,
              probabilities: { [resume.id]: probability, __none__: 1 - probability },
            },
          },
        }),
      );
    });
    const action = await new JevDecision(() => 'key').chooseAction(
      page,
      'Apply',
      new AbortController().signal,
      { documents: { resume: true, cover: false } },
    );
    expect(action.kind).toBe(kind);
    expect(action.controlId).toBe(kind === 'ask' ? '' : resume.id);
  },
);

it('reports an empty inventory when navigation cannot advance the goal', async () => {
  vi.spyOn(JevClient.prototype, 'choose').mockResolvedValue(null);
  const result = await new JevDecision(() => 'key').chooseAction(
    { ...applicationForm, controls: [] },
    'Apply',
    new AbortController().signal,
  );
  expect(result.reason).toContain('no_controls');
});

it('keeps options beyond the first 200 available through hierarchical choice', async () => {
  const seen: string[][] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const ids = Object.keys(body.questions.selection.criteria) as string[];
    seen.push(ids);
    const choice = ids.includes('target-204')
      ? 'target-204'
      : ids.includes('target-199')
        ? 'target-199'
        : '__none__';
    return new Response(
      JSON.stringify({
        answers: {
          selection: {
            type: 'choice',
            choice,
            confidence: 0.9,
            probabilities: Object.fromEntries(
              ids.map((id) => [id, id === choice ? 0.9 : 0.1 / (ids.length - 1)]),
            ),
          },
        },
      }),
    );
  });
  const choice = await new JevClient(() => 'test-key').chooseConfident(
    { goal: 'Find the target' },
    'Choose target',
    Array.from({ length: 205 }, (_, i) => ({ id: `target-${i}`, description: `Control ${i}` })),
    new AbortController().signal,
  );
  expect(choice).toBe('target-204');
  expect(seen.some((ids) => ids.includes('target-204'))).toBe(true);
  expect(seen.every((ids) => ids.length <= 201)).toBe(true);
});

it('rejects an invented Jev choice', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          answers: {
            selection: {
              type: 'choice',
              choice: 'invented',
              confidence: 1,
              probabilities: { actual: 1, __none__: 0 },
            },
          },
        }),
      ),
  );
  await expect(
    new JevClient(() => 'test-key').choose(
      'state',
      'Choose',
      [{ id: 'actual', description: 'Observed control' }],
      new AbortController().signal,
    ),
  ).rejects.toThrow('outside the observed choices');
});

it('uses a grounded check action value for an observed checkbox', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const ids = Object.keys(
      JSON.parse(String(init?.body)).questions.selection.criteria,
    ) as string[];
    return new Response(
      JSON.stringify({
        answers: {
          selection: {
            type: 'choice',
            choice: 'agree',
            confidence: 0.95,
            probabilities: Object.fromEntries(
              ids.map((id) => [id, id === 'agree' ? 0.95 : 0.05 / (ids.length - 1)]),
            ),
          },
        },
      }),
    );
  });
  const page: PageSnapshot = {
    url: 'https://example.com/apply',
    title: 'Apply',
    text: 'Agree',
    blocked: null,
    fingerprint: '1',
    controls: [
      {
        id: 'agree',
        frame: 0,
        tag: 'input',
        type: 'checkbox',
        label: 'Agree',
        value: '',
        required: false,
        options: [],
        href: '',
        maxLength: -1,
      },
    ],
  };
  const action = await new JevDecision(() => 'test-key').chooseAction(
    page,
    'Agree to a configured consent preference',
    new AbortController().signal,
  );
  expect(action).toMatchObject({ kind: 'check', controlId: 'agree', value: 'true' });
});

it('lets Jev choose an observed interaction and a safe drag destination', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const ids = Object.keys(
      JSON.parse(String(init?.body)).questions.selection.criteria,
    ) as string[];
    const choice = ids.includes('drag')
      ? 'drag'
      : ids.includes('destination') && !ids.includes('source')
        ? 'destination'
        : 'source';
    return new Response(
      JSON.stringify({
        answers: {
          selection: {
            type: 'choice',
            choice,
            confidence: 0.95,
            probabilities: Object.fromEntries(ids.map((id) => [id, id === choice ? 0.95 : 0.01])),
          },
        },
      }),
    );
  });
  const control = {
    id: 'source',
    frame: 0,
    tag: 'div',
    type: '',
    label: 'Move card',
    value: '',
    required: false,
    options: [],
    href: '',
    maxLength: -1,
    visible: true,
    draggable: true,
  };
  const page: PageSnapshot = {
    url: 'https://example.com/board',
    title: 'Board',
    text: '',
    blocked: null,
    fingerprint: '1',
    controls: [control, { ...control, id: 'destination', label: 'Column', draggable: false }],
  };
  const action = await new JevDecision(() => 'test-key').chooseAction(
    page,
    'Move card into column',
    new AbortController().signal,
  );
  expect(action).toMatchObject({ kind: 'drag', controlId: 'source', value: 'destination' });
});

it('offers forward history and upward scrolling as Jev choices', async () => {
  for (const [selected, kind, value] of [
    ['__history_forward__', 'history_forward', ''],
    ['__scroll_up__', 'scroll', 'up:600'],
  ]) {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const ids = Object.keys(
        JSON.parse(String(init?.body)).questions.selection.criteria,
      ) as string[];
      return new Response(
        JSON.stringify({
          answers: {
            selection: {
              type: 'choice',
              choice: selected,
              confidence: 0.95,
              probabilities: Object.fromEntries(
                ids.map((id) => [id, id === selected ? 0.95 : 0.01]),
              ),
            },
          },
        }),
      );
    });
    const page: PageSnapshot = {
      url: 'https://example.com/',
      title: 'Page',
      text: '',
      blocked: null,
      fingerprint: '1',
      controls: [],
    };
    expect(
      await new JevDecision(() => 'test-key').chooseAction(
        page,
        'Navigate',
        new AbortController().signal,
      ),
    ).toMatchObject({ kind, value });
    vi.restoreAllMocks();
  }
});

it('offers only scroll directions that the observed page can use', async () => {
  for (const [bounds, selected, unavailable, value] of [
    [{ canUp: false, canDown: true }, '__scroll_down__', '__scroll_up__', 'down:600'],
    [{ canUp: true, canDown: false }, '__scroll_up__', '__scroll_down__', 'up:600'],
  ] as const) {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const ids = Object.keys(
        JSON.parse(String(init?.body)).questions.selection.criteria,
      ) as string[];
      expect(ids).toContain(selected);
      expect(ids).not.toContain(unavailable);
      return new Response(
        JSON.stringify({
          answers: {
            selection: {
              type: 'choice',
              choice: selected,
              confidence: 0.95,
              probabilities: Object.fromEntries(
                ids.map((id) => [id, id === selected ? 0.95 : 0.01]),
              ),
            },
          },
        }),
      );
    });
    const page: PageSnapshot = {
      url: 'https://example.com/',
      title: 'Page',
      text: '',
      blocked: null,
      fingerprint: '1',
      controls: [],
      scrollBounds: bounds,
    };
    await expect(
      new JevDecision(() => 'test-key').chooseAction(
        page,
        'Find more controls',
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ kind: 'scroll', value });
    vi.restoreAllMocks();
  }
});
