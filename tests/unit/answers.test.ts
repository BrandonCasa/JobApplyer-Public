import { expect, it } from 'vitest';
import {
  canSkipQuestion,
  isSkippedQuestion,
  questionScope,
  skipQuestionScope,
} from '../../src/main/answers';
import { answerIsGrounded } from '../../src/main/policy';
import type { Control, PageSnapshot } from '../../src/shared/contracts';

const home: Control = {
  id: 'home-city',
  frame: 0,
  tag: 'input',
  type: 'text',
  name: 'home_city',
  label: 'City',
  value: '',
  options: [],
  href: '',
  required: true,
  maxLength: -1,
};
const employer: Control = { ...home, id: 'employer-city', name: 'previous_employer_city' };
const page: PageSnapshot = {
  url: 'https://employer.example/apply',
  title: 'Your application',
  text: 'Home address\nCity\nPrevious employer address\nCity',
  controls: [home, employer],
  blocked: null,
  fingerprint: '',
};
const action = {
  kind: 'fill' as const,
  controlId: home.id,
  value: 'Seattle',
  reason: '',
  evidence: '',
};
it('keeps a named optional field skipped through unrelated text updates', () => {
  const optional = { ...home, required: false };
  const observed = { ...page, controls: [optional] };
  const skipped = [questionScope(observed, optional) ?? ''];
  expect(isSkippedQuestion(observed, optional, skipped)).toBe(true);
  expect(isSkippedQuestion({ ...observed, text: 'New step' }, optional, skipped)).toBe(true);
  for (const field of [
    { ...optional, required: true },
    { ...optional, value: 'Existing answer' },
    { ...optional, disabled: true },
    { ...optional, type: 'checkbox' },
    { ...optional, type: 'file' },
    { ...optional, type: 'password' },
  ]) {
    expect(canSkipQuestion(field)).toBe(false);
    expect(isSkippedQuestion({ ...observed, controls: [field] }, field, skipped)).toBe(false);
  }
});
it('retains a named optional-field skip through unrelated page updates without reusing answer approval', () => {
  const optional = { ...home, name: 'pronunciation', label: 'Name Pronunciation', required: false };
  const observed = { ...page, controls: [optional] };
  const skip = skipQuestionScope(observed, optional);
  expect(skip).toMatch(/^skip:/);
  const changed = {
    ...observed,
    text: 'Uploaded resume.pdf. Selected Seattle.',
    questionContextFingerprint: 'updated',
  };
  expect(isSkippedQuestion(changed, optional, [skip ?? ''])).toBe(true);
  expect(questionScope(changed, optional)).toBe(questionScope(observed, optional));
  for (const field of [
    { ...optional, name: 'other' },
    { ...optional, label: 'Reference pronunciation' },
    { ...optional, required: true },
    { ...optional, value: 'User entered answer' },
    { ...optional, disabled: true },
  ])
    expect(isSkippedQuestion({ ...changed, controls: [field] }, field, [skip ?? ''])).toBe(false);
  expect(isSkippedQuestion({ ...changed, url: `${page.url}/next` }, optional, [skip ?? ''])).toBe(
    false,
  );
  expect(
    isSkippedQuestion(
      { ...changed, controls: [optional, { ...optional, id: 'duplicate' }] },
      optional,
      [skip ?? ''],
    ),
  ).toBe(false);
  expect(skipQuestionScope(observed, { ...optional, name: '' })).toBeNull();
});
it('binds approval to the specific field and invalidates it on a different page or step', () => {
  const scope = questionScope(page, home);
  expect(scope).toBeTruthy();
  const answers = { [scope ?? '']: 'Seattle', City: 'Seattle' };
  expect(answerIsGrounded(action, home, '', answers, scope ?? undefined)).toBe(true);
  expect(
    answerIsGrounded(action, employer, '', answers, questionScope(page, employer) ?? undefined),
  ).toBe(false);
  expect(answerIsGrounded(action, employer, '', { City: 'Seattle' })).toBe(false);
  expect(questionScope({ ...page, url: `${page.url}/employment` }, home)).not.toBe(scope);
  expect(questionScope({ ...page, text: 'Employment history\nCity' }, home)).toBe(scope);
  expect(questionScope({ ...page, questionContextFingerprint: 'full-context-v1' }, home)).toBe(
    questionScope({ ...page, questionContextFingerprint: 'full-context-v2' }, home),
  );
  expect(
    questionScope(
      { ...page, controls: [{ ...home, label: 'Previous employer city' }, employer] },
      { ...home, label: 'Previous employer city' },
    ),
  ).not.toBe(scope);
  expect(
    questionScope(
      { ...page, controls: [{ ...home, id: 'fresh-observation' }, employer] },
      { ...home, id: 'fresh-observation' },
    ),
  ).toBe(scope);
});
it('requires manual input for indistinguishable repeated fields and unlabelled radio groups', () => {
  expect(
    questionScope({ ...page, controls: [home, { ...home, id: 'duplicate' }] }, home),
  ).toBeNull();
  const radio = { ...home, type: 'radio', label: 'Yes', name: 'answer' };
  expect(questionScope({ ...page, controls: [radio] }, radio)).toBeNull();
});
it.each([
  ['Name', 'referenceName', 'Example Candidate', 'Name: Example Candidate'],
  ['Email', 'referenceEmail', 'candidate@example.com', 'Email: candidate@example.com'],
  ['Phone', 'employerPhone', '555-0100', 'Phone: 555-0100'],
])(
  'never assumes candidate ownership of a stable third-party %s question',
  (label, name, value, source) => {
    const field = { ...home, label, name };
    const context = {
      ...page,
      text: `Professional reference contact\n${label}`,
      controls: [field],
    };
    const scope = questionScope(context, field);
    expect(answerIsGrounded({ ...action, value }, field, source, {}, scope ?? undefined)).toBe(
      false,
    );
  },
);
