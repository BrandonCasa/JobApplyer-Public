// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useWorkspace } from '../../src/renderer/src/workspace';
import { type Api, type Snapshot, settingsSchema } from '../../src/shared/contracts';

const snapshot: Snapshot = {
  linkedInSession: false,
  jobs: [],
  events: [],
  settings: settingsSchema.parse({}),
  knowledge: 'Known candidate facts for testing.',
  running: false,
  phase: 'Idle',
  diagnostics: [],
  submissionUsage: { confirmed: 0, reserved: 0 },
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}
function installApi(overrides: Partial<Api> = {}) {
  const api: Api = {
    snapshot: vi.fn(async () => snapshot),
    command: vi.fn(async () => snapshot),
    preview: vi.fn(async () => null),
    subscribe: vi.fn(() => () => {}),
    ...overrides,
  };
  window.jobapplyer = api;
  return api;
}
afterEach(cleanup);
describe('renderer workspace coordination', () => {
  it('does not replace a subscribed update with an older initial snapshot', async () => {
    const initial = deferred<Snapshot>();
    let publish: ((state: Snapshot) => void) | undefined;
    const unsubscribe = vi.fn();
    installApi({
      snapshot: () => initial.promise,
      subscribe: (callback) => {
        publish = callback;
        return unsubscribe;
      },
    });
    const { result, unmount } = renderHook(useWorkspace);
    act(() => publish?.({ ...snapshot, running: true, phase: 'Preparing resumes' }));
    await act(async () => initial.resolve(snapshot));
    expect(result.current.state?.phase).toBe('Preparing resumes');
    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
  it('prevents duplicate commands while allowing the user to stop immediately', async () => {
    const pending = deferred<Snapshot>();
    const command = vi.fn<Api['command']>((input) =>
      input.type === 'stop' ? Promise.resolve(snapshot) : pending.promise,
    );
    installApi({ command });
    const { result } = renderHook(useWorkspace);
    await waitFor(() => expect(result.current.state).toBeDefined());
    let first: Promise<boolean> | undefined;
    act(() => {
      first = result.current.send({ type: 'diagnostics' });
    });
    expect(result.current.busy).toBe(true);
    await act(async () => {
      expect(await result.current.send({ type: 'diagnostics' })).toBe(false);
    });
    await act(async () => {
      expect(await result.current.send({ type: 'stop' })).toBe(true);
    });
    expect(command.mock.calls.map(([input]) => input.type)).toEqual(['diagnostics', 'stop']);
    expect(result.current.busy).toBe(true);
    await act(async () => {
      pending.resolve(snapshot);
      await first;
    });
    expect(result.current.busy).toBe(false);
  });
  it('surfaces failed commands and permits a retry without optimistic state changes', async () => {
    const command = vi
      .fn<Api['command']>()
      .mockRejectedValueOnce(
        new Error("Error invoking remote method 'command': Error: Model unavailable"),
      )
      .mockResolvedValue(snapshot);
    installApi({ command });
    const { result } = renderHook(useWorkspace);
    await waitFor(() => expect(result.current.state).toBeDefined());
    await act(async () => {
      expect(await result.current.send({ type: 'run', mode: 'batch' })).toBe(false);
    });
    expect(result.current.error).toBe('Model unavailable');
    expect(result.current.state?.running).toBe(false);
    expect(result.current.busy).toBe(false);
    await act(async () => {
      expect(await result.current.send({ type: 'diagnostics' })).toBe(true);
    });
    expect(result.current.error).toBe('');
  });
  it('does not roll back a newer subscription when a command finishes', async () => {
    const pending = deferred<Snapshot>();
    let publish: ((state: Snapshot) => void) | undefined;
    installApi({
      command: () => pending.promise,
      subscribe: (callback) => {
        publish = callback;
        return () => {};
      },
    });
    const { result } = renderHook(useWorkspace);
    await waitFor(() => expect(result.current.state).toBeDefined());
    let command: Promise<boolean> | undefined;
    act(() => {
      command = result.current.send({ type: 'diagnostics' });
    });
    act(() => publish?.({ ...snapshot, diagnostics: ['Latest diagnostics'] }));
    await act(async () => {
      pending.resolve(snapshot);
      await command;
    });
    expect(result.current.state?.diagnostics).toEqual(['Latest diagnostics']);
    expect(result.current.busy).toBe(false);
  });
  it('shows a failed initial load and can refresh successfully', async () => {
    installApi({
      snapshot: vi.fn().mockRejectedValueOnce('Storage unavailable').mockResolvedValue(snapshot),
    });
    const { result } = renderHook(useWorkspace);
    await waitFor(() => expect(result.current.error).toBe('Storage unavailable'));
    expect(result.current.state).toBeUndefined();
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.state).toEqual(snapshot);
    expect(result.current.error).toBe('');
  });
  it('ignores pending snapshot and command completions after unmount', async () => {
    const initial = deferred<Snapshot>();
    const pending = deferred<Snapshot>();
    const unsubscribe = vi.fn();
    installApi({
      snapshot: () => initial.promise,
      command: () => pending.promise,
      subscribe: () => unsubscribe,
    });
    const { result, unmount } = renderHook(useWorkspace);
    let command: Promise<boolean> | undefined;
    act(() => {
      command = result.current.send({ type: 'diagnostics' });
    });
    unmount();
    await act(async () => {
      initial.resolve(snapshot);
      pending.resolve(snapshot);
      await command;
    });
    expect(result.current.state).toBeUndefined();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});
