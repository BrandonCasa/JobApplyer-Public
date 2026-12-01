// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AddJob } from '../../src/renderer/src/components/AddJob';
import { Knowledge } from '../../src/renderer/src/views/Knowledge';
import { SettingsView } from '../../src/renderer/src/views/SettingsView';
import { deferred, job, renderUi, sender, snapshot } from './helpers';

describe('add opportunity', () => {
  it('rejects invalid input, preserves a failed submission, and closes only after success', async () => {
    const send = sender().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const close = vi.fn();
    const view = renderUi(<AddJob send={send} close={close} busy={false} error="" />);
    const form = screen.getByRole('button', { name: 'Add to workspace' }).closest('form');
    if (!form) throw new Error('Add opportunity form missing');
    fireEvent.submit(form);
    expect(screen.getByRole('alert')).toHaveTextContent('title:');
    expect(send).not.toHaveBeenCalled();
    const input = job();
    await view.user.type(screen.getByLabelText('Job title'), `  ${input.title}  `);
    await view.user.type(screen.getByLabelText('Company'), input.company);
    await view.user.type(screen.getByLabelText(/Employer application URL/), input.url);
    await view.user.click(screen.getByLabelText('Job description'));
    await view.user.paste(input.description);
    await view.user.click(screen.getByRole('button', { name: 'Add to workspace' }));
    expect(send).toHaveBeenLastCalledWith({
      type: 'add',
      job: {
        title: input.title,
        company: input.company,
        url: input.url,
        description: input.description,
      },
    });
    expect(close).not.toHaveBeenCalled();
    view.rerender(<AddJob send={send} close={close} busy={false} error="Database unavailable" />);
    expect(screen.getByRole('alert')).toHaveTextContent('Database unavailable');
    expect(screen.getByLabelText('Job title')).toHaveValue(`  ${input.title}  `);
    await view.user.click(screen.getByRole('button', { name: 'Add to workspace' }));
    expect(close).toHaveBeenCalledOnce();
  });
  it('disables editing during a request and allows cancelling without dispatch', async () => {
    const send = sender();
    const close = vi.fn();
    const { user } = renderUi(<AddJob send={send} close={close} busy error="" />);
    for (const input of screen.getAllByRole('textbox')) expect(input).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add to workspace' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(close).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });
});

describe('candidate knowledge', () => {
  it('validates length, preserves failed edits, and discards to the latest saved facts', async () => {
    const send = sender().mockResolvedValue(false);
    const state = snapshot();
    const view = renderUi(<Knowledge state={state} send={send} busy={false} />);
    const input = screen.getByLabelText('Personal knowledge base in Markdown');
    const save = screen.getByRole('button', { name: 'Save knowledge' });
    expect(save).toBeDisabled();
    fireEvent.change(input, { target: { value: 'short' } });
    expect(save).toBeDisabled();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    const edited = 'Verified new experience with accessible interfaces.';
    fireEvent.change(input, { target: { value: edited } });
    await view.user.click(save);
    expect(send).toHaveBeenCalledWith({ type: 'knowledge', text: edited });
    expect(input).toHaveValue(edited);
    expect(screen.getByRole('status')).toHaveTextContent('Unsaved changes');
    view.rerender(
      <Knowledge
        state={{ ...state, knowledge: 'Externally saved candidate facts remain authoritative.' }}
        send={send}
        busy={false}
      />,
    );
    expect(input).toHaveValue(edited);
    await view.user.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(input).toHaveValue('Externally saved candidate facts remain authoritative.');
    expect(save).toBeDisabled();
  });
  it('does not discard newer typing when an earlier save completes', async () => {
    const pending = deferred<boolean>();
    const send = sender().mockReturnValue(pending.promise);
    const state = snapshot();
    const view = renderUi(<Knowledge state={state} send={send} busy={false} />);
    const input = screen.getByLabelText('Personal knowledge base in Markdown');
    const submitted = 'Candidate facts submitted before the next edit.';
    fireEvent.change(input, { target: { value: submitted } });
    await view.user.click(screen.getByRole('button', { name: 'Save knowledge' }));
    fireEvent.change(input, { target: { value: 'A newer draft that must remain in the editor.' } });
    view.rerender(
      <Knowledge state={{ ...state, knowledge: submitted }} send={send} busy={false} />,
    );
    await act(async () => pending.resolve(true));
    expect(input).toHaveValue('A newer draft that must remain in the editor.');
    expect(screen.getByRole('status')).toHaveTextContent('Unsaved changes');
  });
  it('shows saved confirmation only after successful persistence and respects running and busy states', async () => {
    const state = snapshot();
    const send = sender();
    const view = renderUi(<Knowledge state={state} send={send} busy={false} />);
    const text = 'Verified edited candidate profile facts for testing.';
    fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
    view.rerender(<Knowledge state={{ ...state, running: true }} send={send} busy={false} />);
    expect(screen.getByRole('button', { name: 'Save knowledge' })).toBeDisabled();
    view.rerender(<Knowledge state={state} send={send} busy />);
    expect(screen.getByRole('textbox')).toBeDisabled();
    view.rerender(<Knowledge state={state} send={send} busy={false} />);
    await view.user.click(screen.getByRole('button', { name: 'Save knowledge' }));
    view.rerender(<Knowledge state={{ ...state, knowledge: text }} send={send} busy={false} />);
    expect(screen.getByRole('status')).toHaveTextContent('Knowledge saved.');
  });
});

describe('settings', () => {
  it('retains edited fields while incorporating live updates to untouched settings', async () => {
    const state = snapshot();
    const send = sender();
    const view = renderUi(<SettingsView state={state} send={send} busy={false} />);
    fireEvent.change(screen.getByLabelText(/Job titles \/ keywords/), {
      target: { value: 'UI Engineer' },
    });
    const live = { ...state, settings: { ...state.settings, location: 'Boston', dailyLimit: 12 } };
    view.rerender(<SettingsView state={live} send={send} busy={false} />);
    expect(screen.getByLabelText(/Job titles \/ keywords/)).toHaveValue('UI Engineer');
    expect(screen.getByLabelText(/Preferred location/)).toHaveValue('Boston');
    expect(screen.getByRole('button', { name: 'Run diagnostics' })).toBeDisabled();
    await view.user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(send).toHaveBeenCalledWith({
      type: 'settings',
      settings: { ...live.settings, search: 'UI Engineer' },
    });
    view.rerender(
      <SettingsView
        state={{ ...live, settings: { ...live.settings, search: 'UI Engineer' } }}
        send={send}
        busy={false}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Settings saved.');
  });
  it.each([
    ['Jobs per batch', '0'],
    ['Jobs per batch', '11'],
    ['Jobs per batch', '1.5'],
    ['Daily submission limit', '51'],
    ['Navigation delay (seconds)', '4'],
    ['Action delay (seconds)', '31'],
    ['Model name', ''],
    ['Ollama address', 'https://remote.example.com'],
  ])('rejects invalid %s (%s) before IPC', (label, value) => {
    const send = sender();
    renderUi(<SettingsView state={snapshot()} send={send} busy={false} />);
    fireEvent.change(screen.getByLabelText(new RegExp(`^${label.replace(/[()]/g, '\\$&')}`)), {
      target: { value },
    });
    // Exercise the schema too, independently of native browser form validation.
    const form = screen.getByRole('button', { name: 'Save settings' }).closest('form');
    if (!form) throw new Error('Settings form missing');
    fireEvent.submit(form);
    expect(
      screen.getByRole('alert', { name: 'We couldn’t complete that action' }),
    ).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });
  it('converts seconds to milliseconds, exposes automatic submission, and retains failed saves', async () => {
    const send = sender().mockResolvedValue(false);
    const state = snapshot();
    const { user } = renderUi(<SettingsView state={state} send={send} busy={false} />);
    fireEvent.change(screen.getByLabelText(/Navigation delay/), { target: { value: '25' } });
    fireEvent.change(screen.getByLabelText(/Action delay \(seconds\)/), {
      target: { value: '1.5' },
    });
    await user.click(screen.getByRole('switch'));
    expect(screen.getByText('Manual submission review')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Document runtime paths' }));
    fireEvent.change(screen.getByLabelText(/Python executable/), {
      target: { value: 'C:/Python/python.exe' },
    });
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(send).toHaveBeenCalledWith({
      type: 'settings',
      settings: {
        ...state.settings,
        navigationDelayMs: 25000,
        actionDelayMs: 1500,
        autoSubmit: false,
        pythonPath: 'C:/Python/python.exe',
      },
    });
    expect(screen.getByRole('status')).toHaveTextContent('Unsaved changes');
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(screen.getByLabelText(/Navigation delay/)).toHaveValue(15);
    expect(screen.getByRole('switch')).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Run diagnostics' }));
    expect(send).toHaveBeenLastCalledWith({ type: 'diagnostics' });
  });
  it('keeps newer edits when an in-flight save succeeds', async () => {
    const pending = deferred<boolean>();
    const send = sender().mockReturnValue(pending.promise);
    const state = snapshot();
    const view = renderUi(<SettingsView state={state} send={send} busy={false} />);
    const field = screen.getByLabelText(/Job titles \/ keywords/);
    fireEvent.change(field, { target: { value: 'First draft' } });
    await view.user.click(screen.getByRole('button', { name: 'Save settings' }));
    fireEvent.change(field, { target: { value: 'Newer draft' } });
    view.rerender(
      <SettingsView
        state={{ ...state, settings: { ...state.settings, search: 'First draft' } }}
        send={send}
        busy={false}
      />,
    );
    await act(async () => pending.resolve(true));
    expect(field).toHaveValue('Newer draft');
    expect(screen.getByRole('status')).toHaveTextContent('Unsaved changes');
  });
  it('blocks saving during a workflow and editing during commands; renders diagnostics once', async () => {
    const send = sender();
    const state = snapshot({
      running: true,
      diagnostics: ['Model available', 'Model available', 'PDF tool missing'],
    });
    const view = renderUi(<SettingsView state={state} send={send} busy={false} />);
    fireEvent.change(screen.getByLabelText(/Model name/), {
      target: { value: 'local-test-model' },
    });
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled();
    expect(screen.getAllByText('Model available')).toHaveLength(1);
    expect(screen.getByText('PDF tool missing')).toBeInTheDocument();
    view.rerender(<SettingsView state={state} send={send} busy />);
    expect(screen.getByLabelText(/Model name/)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Discard changes' })).toBeDisabled();
    await waitFor(() => expect(send).not.toHaveBeenCalled());
  });
});
