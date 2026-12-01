// @vitest-environment jsdom
import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Applications } from '../../src/renderer/src/views/Applications';
import { job, renderUi, sender, snapshot } from './helpers';

describe('application overview', () => {
  it('offers the saved LinkedIn session instead of asking a signed-in user to sign in', async () => {
    const send = sender();
    const view = renderUi(
      <Applications
        state={snapshot({ linkedInSession: true })}
        send={send}
        busy={false}
        select={vi.fn()}
        settings={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Sign in to LinkedIn' })).not.toBeInTheDocument();
    await view.user.click(screen.getByRole('button', { name: 'Open LinkedIn' }));
    expect(send).toHaveBeenCalledWith({ type: 'browser', session: 'discovery', action: 'login' });
  });
  it('filters, searches and orders jobs without modifying the saved list', async () => {
    const jobs = [
      job({ id: 'first', status: 'review', company: 'Zulu', createdAt: '2026-09-01T00:00:00Z' }),
      job({ id: 'second', status: 'failed', company: 'Alpha', createdAt: '2026-09-02T00:00:00Z' }),
      job({ id: 'third', status: 'submitted', company: 'Beta', createdAt: '2026-09-03T00:00:00Z' }),
    ];
    const select = vi.fn();
    const { user } = renderUi(
      <Applications
        state={snapshot({ jobs })}
        send={sender()}
        busy={false}
        select={select}
        settings={vi.fn()}
      />,
    );
    const rows = () =>
      within(screen.getByRole('list', { name: 'Opportunities' })).getAllByRole('button');
    expect(rows()[0]).toHaveAccessibleName(/Beta/);
    await user.click(screen.getByRole('combobox', { name: 'Sort opportunities' }));
    await user.click(screen.getByRole('option', { name: 'Oldest first' }));
    expect(rows()[0]).toHaveAccessibleName(/Zulu/);
    await user.click(screen.getByRole('combobox', { name: 'Sort opportunities' }));
    await user.click(screen.getByRole('option', { name: 'Company A–Z' }));
    expect(rows()[0]).toHaveAccessibleName(/Alpha/);
    await user.click(screen.getByLabelText('Needs input', { exact: true }));
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveAccessibleName(/Alpha/);
    fireEvent.change(screen.getByRole('textbox', { name: 'Search jobs' }), {
      target: { value: 'NO MATCH' },
    });
    expect(screen.getByRole('heading', { name: 'No matching opportunities' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(rows()).toHaveLength(3);
    await user.click(screen.getByLabelText('Submitted', { exact: true }));
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveAccessibleName(/Beta/);
    await user.click(screen.getByLabelText('All jobs', { exact: true }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Search jobs' }), {
      target: { value: '  zUlU  ' },
    });
    await user.click(screen.getByRole('button', { name: /Frontend Engineer, Zulu/ }));
    expect(select).toHaveBeenCalledWith('first');
    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(rows()).toHaveLength(3);
    expect(jobs.map((item) => item.id)).toEqual(['first', 'second', 'third']);
  });
  it('gates queue actions by available jobs, busy state and active workflows', async () => {
    const send = sender();
    const settings = vi.fn();
    const props = { send, settings, select: vi.fn(), busy: false };
    const view = renderUi(<Applications {...props} state={snapshot()} />);
    expect(screen.getByRole('button', { name: 'Prepare resumes' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Apply to approved jobs' })).toBeDisabled();
    await view.user.click(screen.getByRole('button', { name: 'Check setup' }));
    expect(settings).toHaveBeenCalledOnce();
    await view.user.click(screen.getByRole('button', { name: 'Sign in to LinkedIn' }));
    expect(send).toHaveBeenLastCalledWith({
      type: 'browser',
      session: 'discovery',
      action: 'login',
    });
    const state = snapshot({
      jobs: [job(), job({ id: 'ready', status: 'ready', approved: true })],
    });
    view.rerender(<Applications {...props} state={state} />);
    for (const [label, mode] of [
      ['Start batch', 'batch'],
      ['Discover jobs', 'discover'],
      ['Prepare resumes', 'prepare'],
      ['Apply to approved jobs', 'apply'],
    ]) {
      await view.user.click(screen.getByRole('button', { name: label }));
      expect(send).toHaveBeenLastCalledWith({ type: 'run', mode });
    }
    for (const blocked of [{ ...state, running: true }, state]) {
      view.rerender(<Applications {...props} state={blocked} busy={!blocked.running} />);
      for (const name of [
        'Start batch',
        'Discover jobs',
        'Prepare resumes',
        'Apply to approved jobs',
      ]) {
        expect(screen.getByRole('button', { name })).toBeDisabled();
      }
    }
  });
  it('counts reservations separately, caps the progress meter and displays recent events as text', () => {
    const state = snapshot({
      submissionUsage: { confirmed: 19, reserved: 3 },
      events: Array.from({ length: 8 }, (_, index) => ({
        id: index,
        at: '2026-09-20T12:00:00Z',
        jobId: null,
        level: 'info',
        message: index === 0 ? '<script>untrusted text</script>' : `Activity ${index}`,
      })),
    });
    renderUi(
      <Applications
        state={state}
        send={sender()}
        busy={false}
        select={vi.fn()}
        settings={vi.fn()}
      />,
    );
    expect(screen.getByRole('progressbar', { name: 'Daily submission usage' })).toHaveAttribute(
      'aria-valuenow',
      '100',
    );
    expect(screen.getByText('19 confirmed · 3 reserved')).toBeVisible();
    expect(screen.getByText('<script>untrusted text</script>')).toBeVisible();
    expect(screen.getByText('Activity 5')).toBeVisible();
    expect(screen.queryByText('Activity 6')).not.toBeInTheDocument();
    expect(document.querySelector('script')).toBeNull();
  });
});
