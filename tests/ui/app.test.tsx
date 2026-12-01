// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/src/App';
import type { Api, Snapshot } from '../../src/shared/contracts';
import { deferred, installApi, job, renderUi, snapshot } from './helpers';

describe('desktop shell', () => {
  it('shows startup failure and recovers through Try again', async () => {
    const initial = deferred<Snapshot>();
    const load = vi.fn().mockReturnValueOnce(initial.promise).mockResolvedValue(snapshot());
    installApi(snapshot(), { snapshot: load });
    const { user } = renderUi(<App />);
    expect(screen.getByRole('heading', { name: 'Opening your workspace' })).toBeVisible();
    await act(async () => initial.reject(new Error('Database temporarily unavailable')));
    expect(screen.getByRole('alert')).toHaveTextContent('Database temporarily unavailable');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('heading', { name: 'Your application workspace' }),
    ).toBeVisible();
    expect(load).toHaveBeenCalledTimes(2);
  });
  it('retains knowledge/settings drafts across navigation and indicates the active section', async () => {
    installApi();
    const { user } = renderUi(<App />);
    await user.click(await screen.findByRole('button', { name: 'Knowledge base' }));
    const knowledge = await screen.findByLabelText('Personal knowledge base in Markdown');
    fireEvent.change(knowledge, {
      target: { value: 'Unsaved verified candidate details remain here.' },
    });
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    const search = await screen.findByLabelText(/Job titles \/ keywords/);
    fireEvent.change(search, { target: { value: 'Frontend Engineer' } });
    await user.click(screen.getByRole('button', { name: 'Knowledge base' }));
    expect(knowledge).toHaveValue('Unsaved verified candidate details remain here.');
    expect(knowledge).toBeVisible();
    expect(search).not.toBeVisible();
    expect(screen.getByRole('button', { name: 'Knowledge base' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    expect(search).toHaveValue('Frontend Engineer');
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'instant' });
    await user.click(screen.getByRole('button', { name: 'Browser sessions' }));
    expect(await screen.findByRole('heading', { name: 'Stay close to the process' })).toBeVisible();
  });
  it('keeps Pause available while another request is pending and updates from subscriptions', async () => {
    const pending = deferred<Snapshot>();
    const initial = snapshot();
    const command = vi.fn<Api['command']>((input) =>
      input.type === 'stop' ? Promise.resolve(initial) : pending.promise,
    );
    const { publish } = installApi(initial, { command });
    const { user } = renderUi(<App />);
    await user.click(await screen.findByRole('button', { name: 'Start batch' }));
    act(() => publish({ ...initial, running: true, phase: 'Preparing test documents' }));
    expect(screen.getByText('Workflow running')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('Preparing test documents');
    expect(screen.getByRole('button', { name: 'Start batch' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Pause workflow' }));
    expect(command).toHaveBeenLastCalledWith({ type: 'stop' });
    act(() => publish(initial));
    await act(async () => pending.resolve({ ...initial, running: true }));
    expect(screen.getByText('Workflow idle')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Pause workflow' })).not.toBeInTheDocument();
  });
  it('dismisses command errors and restores focus when overlays close', async () => {
    const initial = snapshot({ jobs: [job({ status: 'review' })] });
    const command = vi.fn<Api['command']>().mockRejectedValue(new Error('Model unavailable'));
    installApi(initial, { command });
    const { user } = renderUi(<App />);
    await user.click(await screen.findByRole('button', { name: 'Start batch' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Model unavailable');
    await user.click(screen.getByRole('button', { name: 'Dismiss error' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    const add = screen.getByRole('button', { name: 'Add a job' });
    await user.click(add);
    expect(await screen.findByRole('dialog', { name: 'Add an opportunity' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(add).toHaveFocus());
    const row = screen.getByRole('button', { name: /Frontend Engineer, Example Studio/ });
    await user.click(row);
    expect(await screen.findByRole('dialog', { name: 'Opportunity details' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Close job details' }));
    await waitFor(() => expect(row).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Review preferences' }));
    expect(await screen.findByRole('heading', { name: 'Set your preferences' })).toBeVisible();
  });
});
