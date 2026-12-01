import '@testing-library/jest-dom/vitest';
import { MantineProvider } from '@mantine/core';
import { cleanup, render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, vi } from 'vitest';
import type { Send } from '../../src/renderer/src/workspace';
import { type Api, type Job, type Snapshot, settingsSchema } from '../../src/shared/contracts';

// Only browser layout APIs absent in jsdom are shimmed; Mantine and the preload consumer
// are real. Focus containment, native validation and layout also run in Electron.
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
window.scrollTo = vi.fn();
HTMLElement.prototype.scrollIntoView = vi.fn();

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

export function snapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    linkedInSession: false,
    jobs: [],
    events: [],
    settings: settingsSchema.parse({}),
    knowledge: 'Verified candidate facts for interface testing.',
    running: false,
    phase: 'Idle',
    diagnostics: [],
    submissionUsage: { confirmed: 0, reserved: 0 },
    ...overrides,
  };
}
export function job(overrides: Partial<Job> = {}): Job {
  return {
    id: 'e4548cf0-50b0-4ee4-8a2a-1675aa82cc49',
    title: 'Frontend Engineer',
    company: 'Example Studio',
    url: 'https://example.com/jobs/1',
    description:
      'Build accessible interfaces with TypeScript and React in a collaborative team. Responsibilities include designing reliable APIs, maintaining production services, reviewing code, and collaborating with product engineers to deliver features. Requirements include practical software engineering experience, knowledge of relational databases, automated testing, and the ability to explain technical decisions clearly to teammates.',
    status: 'discovered',
    createdAt: '2026-09-20T12:00:00Z',
    updatedAt: '2026-09-20T12:00:00Z',
    note: '',
    revisions: [],
    artifactDir: '',
    approved: false,
    submittedAt: null,
    actionCount: 0,
    lastUrl: '',
    answers: {},
    ...overrides,
  };
}
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
export function sender() {
  return vi.fn<Send>().mockResolvedValue(true);
}
export function installApi(initial = snapshot(), overrides: Partial<Api> = {}) {
  let publish = (_state: Snapshot) => {};
  const unsubscribe = vi.fn();
  const api: Api = {
    snapshot: vi.fn(async () => initial),
    command: vi.fn(async () => initial),
    preview: vi.fn(async () => null),
    subscribe: vi.fn((callback) => {
      publish = callback;
      return unsubscribe;
    }),
    ...overrides,
  };
  window.jobapplyer = api;
  return { api, publish: (state: Snapshot) => publish(state), unsubscribe };
}
function Wrapper({ children }: { children: ReactNode }) {
  return (
    <MantineProvider env="test" forceColorScheme="light">
      {children}
    </MantineProvider>
  );
}
export function renderUi(element: ReactNode) {
  return { user: userEvent.setup(), ...render(element, { wrapper: Wrapper }) };
}
