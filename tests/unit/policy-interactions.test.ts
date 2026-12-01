import { expect, it } from 'vitest';
import { requireControl } from '../../src/main/policy';
import type { Control, PageSnapshot } from '../../src/shared/contracts';

const button: Control = {
  id: 'target',
  frame: 0,
  tag: 'button',
  type: 'button',
  label: 'Open details',
  value: '',
  required: false,
  options: [],
  href: '',
  maxLength: -1,
  visible: true,
};
const page = (controls: Control[]): PageSnapshot => ({
  url: 'https://example.com/apply',
  title: 'Apply',
  text: '',
  blocked: null,
  fingerprint: '1',
  controls,
});
const action = (kind: 'click' | 'double_click' | 'drag', value = '') => ({
  kind,
  controlId: 'target',
  value,
  reason: '',
  evidence: '',
});

it('applies click restrictions to double-click and disallows consequential double-clicks', () => {
  expect(() =>
    requireControl(action('double_click'), page([{ ...button, label: 'Submit application' }])),
  ).toThrow('Consequential');
  expect(() =>
    requireControl(action('double_click'), page([{ ...button, label: 'Register' }])),
  ).toThrow('Consequential');
  expect(() => requireControl(action('double_click'), page([button]))).toThrow('Consequential');
  expect(() =>
    requireControl(action('double_click'), page([{ ...button, label: 'Delete account' }])),
  ).toThrow('Destructive');
});

it('allows a non-form custom control to be double-clicked', () => {
  const custom = { ...button, tag: 'div', label: 'Open card' };
  expect(requireControl(action('double_click'), page([custom]))).toEqual(custom);
});

it('requires observed safe drag endpoints', () => {
  const source = { ...button, tag: 'div', draggable: true };
  const destination = { ...button, id: 'drop', tag: 'div', label: 'Drop area' };
  expect(requireControl(action('drag', 'drop'), page([source, destination]))).toEqual(source);
  expect(() => requireControl(action('drag', 'missing'), page([source, destination]))).toThrow(
    'destination',
  );
  expect(() =>
    requireControl(action('drag', 'drop'), page([source, { ...destination, frame: 1 }])),
  ).toThrow('destination');
});
