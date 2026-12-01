// @vitest-environment jsdom
import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SettingsView } from '../../src/renderer/src/views/SettingsView';
import { renderUi, sender, snapshot } from './helpers';

describe('mailbox and declaration settings', () => {
  it('saves OAuth client IDs before connecting and exposes only status', async () => {
    const send = sender();
    const state = snapshot();
    const view = renderUi(<SettingsView state={state} send={send} busy={false} />);
    const connect = screen.getByRole('button', { name: 'Connect Gmail' });
    expect(connect).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Gmail OAuth client ID'), {
      target: { value: 'public-client-id' },
    });
    expect(connect).toBeDisabled();
    await view.user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(send).toHaveBeenCalledWith({
      type: 'settings',
      settings: expect.objectContaining({ gmailClientId: 'public-client-id' }),
    });
    view.rerender(
      <SettingsView
        state={{ ...state, settings: { ...state.settings, gmailClientId: 'public-client-id' } }}
        send={send}
        busy={false}
      />,
    );
    await view.user.click(connect);
    expect(send).toHaveBeenLastCalledWith({
      type: 'mailbox',
      provider: 'gmail',
      action: 'connect',
    });
    view.rerender(
      <SettingsView
        state={{
          ...state,
          settings: { ...state.settings, gmailClientId: 'public-client-id' },
          configuredSecrets: ['gmail_oauth'],
        }}
        send={send}
        busy={false}
      />,
    );
    await view.user.click(screen.getByRole('button', { name: 'Disconnect Gmail' }));
    expect(send).toHaveBeenLastCalledWith({
      type: 'mailbox',
      provider: 'gmail',
      action: 'disconnect',
    });
  });

  it('stores a Gmail web-client secret without returning it in settings', async () => {
    const send = sender();
    const view = renderUi(<SettingsView state={snapshot()} send={send} busy={false} />);
    await view.user.type(screen.getByLabelText('Gmail OAuth client secret'), 'web-client-secret');
    await view.user.click(screen.getByRole('button', { name: 'Save Gmail client secret' }));
    expect(send).toHaveBeenCalledWith({
      type: 'secret',
      name: 'gmail_client_secret',
      value: 'web-client-secret',
    });
    expect(screen.getByLabelText('Gmail OAuth client secret')).toHaveValue('');
  });

  it('saves exact consent choices and rejects incomplete entries', async () => {
    const send = sender();
    const { user } = renderUi(<SettingsView state={snapshot()} send={send} busy={false} />);
    const input = screen.getByLabelText('Saved declarations and consent choices');
    fireEvent.change(input, { target: { value: 'I agree to receive SMS' } });
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(screen.getByText(/Each preference needs an exact question/)).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'I agree to receive SMS | No' } });
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(send).toHaveBeenCalledWith({
      type: 'settings',
      settings: expect.objectContaining({
        applicationPreferences: { 'I agree to receive SMS': 'No' },
      }),
    });
  });
});
