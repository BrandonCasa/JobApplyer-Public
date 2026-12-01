import { expect, it } from 'vitest';
import { questionScope } from '../../src/main/answers';
import {
  actionableControls,
  applicationEntryAction,
  approvedFieldAction,
  fieldResolutionControls,
  observedActionSchema,
  unfinishedModelControls,
} from '../../src/main/model-actions';
import { requireControl } from '../../src/main/policy';
import type { Control, PageSnapshot } from '../../src/shared/contracts';

const button: Control = {
  id: 'confirm',
  tag: 'button',
  type: 'button',
  label: 'Confirm',
  value: '',
  required: false,
  frame: 0,
  options: [],
  href: '',
  maxLength: -1,
};
const action = { kind: 'click', controlId: 'confirm', value: '', reason: '', evidence: '' };
const page: PageSnapshot = {
  url: 'https://employer.example/apply',
  title: 'Application',
  text: 'Your name',
  controls: [],
  blocked: null,
  fingerprint: '',
};

it('keeps every observed question available for grounded resolution', () => {
  const controls = Array.from({ length: 90 }, (_, index) => ({
    ...button,
    id: `field-${index}`,
    name: `field-${index}`,
    tag: 'input',
    type: 'text',
    label: `Question ${index}`,
  }));
  expect(fieldResolutionControls({ ...page, controls }, {}, [])).toHaveLength(90);
});
it('prevents the real-model checkbox-on-button failure during structured decoding', () => {
  const schema = observedActionSchema([button]);
  expect(schema.safeParse(action).success).toBe(true);
  expect(schema.safeParse({ ...action, kind: 'check', value: 'true' }).success).toBe(false);
  expect(schema.safeParse({ ...action, controlId: 'unobserved' }).success).toBe(false);
});

it('opens a unique observed application URL, including duplicate Ashby tab/button links', () => {
  const link = { ...button, tag: 'a', label: 'Application', href: `${page.url}/application` };
  const snapshot = {
    ...page,
    controls: [link, { ...link, id: 'apply', label: 'Apply for this Job' }],
  };
  const action = applicationEntryAction(snapshot);
  expect(action).toMatchObject({ kind: 'navigate', controlId: 'confirm' });
  expect(action && requireControl(action, snapshot)).toEqual(link);
  expect(
    applicationEntryAction({
      ...snapshot,
      controls: [...snapshot.controls, { ...button, tag: 'input', type: 'text' }],
    }),
  ).toBeUndefined();
  expect(
    applicationEntryAction({
      ...snapshot,
      controls: [link, { ...link, id: 'other', href: 'https://other.example/apply' }],
    }),
  ).toBeUndefined();
  for (const href of [
    'javascript:alert(1)',
    'file:///test',
    'https://example.com/submit',
    'https://example.com/application?action=submit',
    'https://example.com/application#confirm',
    'https://example.com/application?action=%64elete',
    page.url,
  ]) {
    expect(applicationEntryAction({ ...page, controls: [{ ...link, href }] })).toBeUndefined();
  }
  expect(
    applicationEntryAction({
      ...page,
      controls: [link, { ...button, label: 'Submit application' }],
    }),
  ).toBeUndefined();
});

it('allows native and observed custom choices with redundant ARIA roles', () => {
  const native = { ...button, tag: 'input', type: 'radio', role: 'radio' };
  expect(
    observedActionSchema([native]).safeParse({ ...action, kind: 'check', value: 'true' }).success,
  ).toBe(true);
  expect(
    observedActionSchema([{ ...native, tag: 'div' }]).safeParse({
      ...action,
      kind: 'check',
      value: 'true',
    }).success,
  ).toBe(true);
  const select = {
    ...button,
    tag: 'select',
    type: 'select-one',
    role: 'combobox',
    options: ['Remote'],
  };
  expect(
    observedActionSchema([select]).safeParse({ ...action, kind: 'select', value: 'Remote' })
      .success,
  ).toBe(true);
});
it('enters approved values before asking the model and skips values already present', () => {
  const name = { ...button, id: 'name', tag: 'input', type: 'text', label: 'Name' };
  const snapshot = { ...page, controls: [name, button] };
  const answers = { [questionScope(snapshot, name) ?? '']: 'Example Candidate' };
  expect(approvedFieldAction(snapshot, answers)).toMatchObject({
    kind: 'fill',
    controlId: 'name',
    value: 'Example Candidate',
  });
  expect(
    approvedFieldAction(
      { ...snapshot, controls: [{ ...name, value: 'Example Candidate' }, button] },
      answers,
    ),
  ).toBeUndefined();
  expect(approvedFieldAction({ ...snapshot, text: 'Reference name' }, answers)).toBeUndefined();
  expect(approvedFieldAction(snapshot, { Name: 'Example Candidate' })).toBeUndefined();
});
it('compares approved selections using option text and respects checkbox state', () => {
  const select = {
    ...button,
    id: 'location',
    tag: 'select',
    type: 'select-one',
    label: 'Location',
    options: ['Seattle', 'Boston'],
    value: 'sea',
    selectedText: 'Seattle',
  };
  const snapshot = { ...page, controls: [select] };
  const scope = questionScope(snapshot, select) ?? '';
  expect(approvedFieldAction(snapshot, { [scope]: 'Seattle' })).toBeUndefined();
  expect(approvedFieldAction(snapshot, { [scope]: 'Boston' })).toMatchObject({
    kind: 'select',
    value: 'Boston',
  });
  const check = {
    ...button,
    id: 'remote',
    tag: 'input',
    type: 'checkbox',
    label: 'Open to remote work',
    checked: false,
  };
  const checkPage = { ...page, controls: [check] };
  const checked = { [questionScope(checkPage, check) ?? '']: 'true' };
  expect(approvedFieldAction(checkPage, checked)).toMatchObject({ kind: 'check', value: 'true' });
  expect(
    approvedFieldAction({ ...checkPage, controls: [{ ...check, checked: true }] }, checked),
  ).toBeUndefined();
});
it('blocks form buttons with invalid observed fields, including fields outside the model subset', () => {
  const submit = { ...button, formAction: page.url, formIndex: 0 };
  const invalid = { ...submit, id: 'email', tag: 'input', type: 'email', invalid: true };
  const controls = [submit, invalid];
  expect(observedActionSchema([submit], controls).safeParse(action).success).toBe(false);
  expect(() => requireControl({ ...action, kind: 'click' }, { ...page, controls })).toThrow(
    'invalid fields',
  );
  expect(
    observedActionSchema([submit], [submit, { ...invalid, invalid: false }]).safeParse(action)
      .success,
  ).toBe(true);
  expect(
    observedActionSchema([submit], [submit, { ...invalid, formIndex: 1 }]).safeParse(action)
      .success,
  ).toBe(true);
  expect(
    observedActionSchema([submit], [submit, { ...invalid, frame: 1 }]).safeParse(action).success,
  ).toBe(true);
});
it('excludes occupied uploads and destructive controls from generated action choices', () => {
  const controls = actionableControls([
    { ...button, label: 'Delete account' },
    { ...button, id: 'resume', tag: 'input', type: 'file', label: 'Resume', files: ['resume.pdf'] },
  ]);
  expect(controls).toHaveLength(1);
  const schema = observedActionSchema(controls);
  expect(schema.safeParse(action).success).toBe(false);
  expect(
    schema.safeParse({ ...action, kind: 'ask', controlId: '', reason: 'Manual action required' })
      .success,
  ).toBe(true);
});

it('prioritizes unanswered required choices despite their default on value', () => {
  const radio = {
    ...button,
    id: 'radio',
    tag: 'input',
    type: 'radio',
    name: 'office',
    value: 'on',
    checked: false,
    required: true,
  };
  const optional = { ...radio, id: 'optional', name: 'preference', required: false };
  expect(actionableControls([optional, button, radio])[0]?.id).toBe('radio');
  const selected = { ...radio, id: 'selected', checked: true };
  expect(actionableControls([optional, radio, selected])[0]?.id).toBe('optional');
});

it('blocks formless buttons while observed fields are invalid', () => {
  const radio = {
    ...button,
    id: 'radio',
    tag: 'input',
    type: 'radio',
    invalid: true,
    required: true,
    value: 'on',
  };
  expect(observedActionSchema([button], [button, radio]).safeParse(action).success).toBe(false);
  expect(
    observedActionSchema([button], [button, { ...radio, invalid: false }]).safeParse(action)
      .success,
  ).toBe(true);
  expect(
    observedActionSchema(
      [button],
      [button, { ...radio, formAction: page.url, formIndex: 0 }],
    ).safeParse(action).success,
  ).toBe(true);
});

it('excludes completed fields from model choices while preserving invalid fields and unfinished uploads', () => {
  const filled = {
    ...button,
    id: 'name',
    tag: 'input',
    type: 'text',
    label: 'Name',
    value: 'Candidate',
  };
  const invalid = { ...filled, id: 'email', type: 'email', invalid: true };
  const upload = {
    ...filled,
    id: 'resume',
    label: 'Resume',
    type: 'file',
    value: '',
    required: true,
  };
  const radio = {
    ...filled,
    id: 'radio',
    type: 'radio',
    name: 'office',
    value: 'on',
    checked: true,
  };
  const other = { ...radio, id: 'other', checked: false };
  const select = {
    ...filled,
    id: 'select',
    tag: 'select',
    type: 'select-one',
    value: 'choose',
    options: ['Select an option', 'United States'],
  };
  const check = { ...radio, id: 'check', type: 'checkbox' };
  const numeric = { ...filled, id: 'years', type: 'number', value: '0' };
  const date = { ...filled, id: 'date', type: 'date', value: '2026-01-01' };
  const defaultText = { ...filled, id: 'default', label: 'Company', value: 'Employer default' };
  const controls = [
    filled,
    invalid,
    upload,
    radio,
    other,
    select,
    check,
    numeric,
    date,
    defaultText,
    button,
  ];
  const observed = { ...page, controls };
  const approval = { [questionScope(observed, filled) ?? '']: 'Candidate' };
  const unfinished = unfinishedModelControls(observed, approval);
  expect(unfinished.map((c) => c.id)).toEqual([
    'email',
    'resume',
    'radio',
    'other',
    'select',
    'check',
    'years',
    'date',
    'default',
    'confirm',
  ]);
  const schema = observedActionSchema(unfinished, controls);
  expect(
    schema.safeParse({ ...action, kind: 'fill', controlId: 'name', value: 'Candidate' }).success,
  ).toBe(false);
  expect(schema.safeParse({ ...action, kind: 'upload_resume', controlId: 'resume' }).success).toBe(
    true,
  );
  // Approval replay still sees all controls and can restore an explicitly approved value.
  expect(unfinishedModelControls(observed, {})).toContain(filled);
  expect(
    unfinishedModelControls({ ...observed, text: 'New question context' }, approval),
  ).toContain(filled);
  expect(
    approvedFieldAction(observed, { [questionScope(observed, filled) ?? '']: 'Corrected name' }),
  ).toMatchObject({ kind: 'fill', controlId: 'name', value: 'Corrected name' });
});
