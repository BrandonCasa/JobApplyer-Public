// @vitest-environment jsdom
import { act, fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BrowserSessions } from '../../src/renderer/src/views/BrowserSessions';
import { deferred, installApi, renderUi, sender, snapshot } from './helpers';

describe('browser session previews', () => {
  it('shows headless preview guidance without offering manual browser controls', async () => {
    installApi();
    const send = sender();
    renderUi(
      <BrowserSessions state={snapshot({ linkedInSession: true })} send={send} busy={false} />,
    );
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open browser' })).not.toBeInTheDocument();
    expect(screen.getByText(/browser runs headlessly/i)).toBeVisible();
    expect(send).not.toHaveBeenCalled();
  });
  it('shows loading and ignores a late preview from the previously selected session', async () => {
    const old = deferred<string | null>();
    const current = deferred<string | null>();
    const { api } = installApi(snapshot(), {
      preview: vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise),
    });
    const { user } = renderUi(<BrowserSessions state={snapshot()} send={sender()} busy={false} />);
    expect(screen.getByText('Loading session preview…')).toBeVisible();
    await user.click(screen.getByLabelText('Applications', { exact: true }));
    await act(async () => current.resolve('data:image/png;base64,Y3VycmVudA=='));
    const image = screen.getByRole('img', { name: 'Applications browser preview' });
    expect(image).toHaveAttribute('src', 'data:image/png;base64,Y3VycmVudA==');
    await act(async () => old.resolve('data:image/png;base64,b2xk'));
    expect(image).toHaveAttribute('src', 'data:image/png;base64,Y3VycmVudA==');
    expect(api.preview).toHaveBeenNthCalledWith(1, 'discovery');
    expect(api.preview).toHaveBeenNthCalledWith(2, 'application');
  });
  it('polls serially, recovers from a failure, and stops polling after unmount', async () => {
    vi.useFakeTimers();
    const slow = deferred<string | null>();
    const preview = vi
      .fn()
      .mockReturnValueOnce(slow.promise)
      .mockRejectedValueOnce(
        new Error("Error invoking remote method 'preview': Error: Session unavailable"),
      )
      .mockResolvedValue(null);
    installApi(snapshot(), { preview });
    const view = renderUi(<BrowserSessions state={snapshot()} send={sender()} busy={false} />);
    await act(async () => vi.advanceTimersByTimeAsync(12000));
    expect(preview).toHaveBeenCalledTimes(1);
    await act(async () => slow.resolve(null));
    expect(screen.getByRole('heading', { name: 'A clear view of the work' })).toBeVisible();
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(screen.getByRole('alert')).toHaveTextContent('Session unavailable');
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(preview).toHaveBeenCalledTimes(3);
    view.unmount();
    await act(async () => vi.advanceTimersByTimeAsync(12000));
    expect(preview).toHaveBeenCalledTimes(3);
  });
  it('does not reschedule a pending request that resolves after unmount', async () => {
    vi.useFakeTimers();
    const pending = deferred<string | null>();
    const preview = vi.fn(() => pending.promise);
    installApi(snapshot(), { preview });
    const view = renderUi(<BrowserSessions state={snapshot()} send={sender()} busy={false} />);
    view.unmount();
    await act(async () => pending.resolve(null));
    await act(async () => vi.advanceTimersByTimeAsync(9000));
    expect(preview).toHaveBeenCalledOnce();
  });
  it('offers the external mailbox shortcut without exposing headless sessions', async () => {
    installApi();
    const send = sender();
    const { user } = renderUi(<BrowserSessions state={snapshot()} send={send} busy={false} />);
    await user.click(screen.getByLabelText('Applications', { exact: true }));
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open browser' })).not.toBeInTheDocument();
    await user.click(screen.getByLabelText('Gmail verification', { exact: true }));
    await user.click(screen.getByRole('button', { name: 'Open Gmail in default browser' }));
    expect(send).toHaveBeenLastCalledWith({
      type: 'browser',
      session: 'mail',
      action: 'external_mail',
    });
  });
  it('disables the external mailbox shortcut while busy', async () => {
    installApi();
    const send = sender();
    const view = renderUi(
      <BrowserSessions state={snapshot({ running: true })} send={send} busy={false} />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Pause the workflow');
    fireEvent.click(screen.getByLabelText('Gmail verification', { exact: true }));
    view.rerender(<BrowserSessions state={snapshot()} send={send} busy />);
    for (const button of screen.getAllByRole('button')) expect(button).toBeDisabled();
    await act(async () => {});
    expect(send).not.toHaveBeenCalled();
  });
});
