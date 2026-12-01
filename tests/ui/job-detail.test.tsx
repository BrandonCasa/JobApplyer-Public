// @vitest-environment jsdom
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { JobDetail } from '../../src/renderer/src/components/JobDetail';
import type { JobStatus } from '../../src/shared/contracts';
import { job, renderUi, sender, snapshot } from './helpers';

const actions = [
  'Approve resume',
  'Apply to this job',
  'Regenerate',
  'Skip opportunity',
  'Refresh headless preview',
  'Continue application',
  'I verified the application was submitted',
  'Verified not submitted — continue',
];
const allowed: Record<JobStatus, string[]> = {
  discovered: ['Skip opportunity'],
  generating: ['Skip opportunity'],
  review: ['Approve resume', 'Regenerate', 'Skip opportunity'],
  ready: ['Apply to this job', 'Regenerate', 'Skip opportunity', 'Refresh headless preview'],
  applying: ['Skip opportunity'],
  needs_input: [
    'Skip opportunity',
    'Refresh headless preview',
    'Continue application',
    'I verified the application was submitted',
  ],
  uncertain: [
    'Refresh headless preview',
    'I verified the application was submitted',
    'Verified not submitted — continue',
  ],
  submission_pending: [],
  submitted: [],
  failed: ['Regenerate', 'Skip opportunity'],
  skipped: [],
};

describe('opportunity detail actions', () => {
  it('offers a distinct leave-blank action for observed skippable questions', async () => {
    const send = sender();
    const current = job({
      status: 'needs_input',
      approved: true,
      pendingAnswer: {
        kind: 'fill',
        skippable: true,
        question: 'Name Pronunciation',
        value: '',
        evidence: '',
        reason: '',
        scope: 'optional',
      },
    });
    const { user } = renderUi(
      <JobDetail
        job={current}
        state={snapshot()}
        send={send}
        busy={false}
        close={vi.fn()}
        error=""
      />,
    );
    expect(screen.getByRole('button', { name: 'Approve answer and continue' })).toBeDisabled();
    await user.click(
      screen.getByRole('button', { name: 'Leave optional question blank and continue' }),
    );
    expect(send).toHaveBeenCalledWith({
      type: 'skip_answer',
      id: current.id,
      question: 'Name Pronunciation',
    });
  });
  it('does not apply URL-entry validation to a choice answer', () => {
    renderUi(
      <JobDetail
        job={job({
          status: 'needs_input',
          approved: true,
          pendingAnswer: {
            kind: 'check',
            question: 'LinkedIn URL',
            value: 'true',
            scope: 'choice',
            evidence: '',
            reason: '',
          },
        })}
        state={snapshot()}
        send={sender()}
        busy={false}
        close={vi.fn()}
        error=""
      />,
    );
    expect(screen.getByRole('button', { name: 'Approve answer and continue' })).toBeEnabled();
  });
  it('flags a substituted saved profile proposal and permits correcting it', async () => {
    const send = sender();
    const current = job({
      status: 'needs_input',
      approved: true,
      pendingAnswer: {
        question: 'LinkedIn',
        value: 'https://github.com/candidate',
        evidence: '',
        reason: '',
        scope: 'profile-scope',
        context: 'LinkedIn URL',
      },
    });
    const { user } = renderUi(
      <JobDetail
        job={current}
        state={snapshot()}
        send={send}
        busy={false}
        close={vi.fn()}
        error=""
      />,
    );
    const approve = screen.getByRole('button', { name: 'Approve answer and continue' });
    expect(approve).toBeDisabled();
    expect(screen.getByText(/Enter your LinkedIn profile URL/)).toBeVisible();
    const answer = screen.getByRole('textbox', { name: /Your answer/ });
    await user.clear(answer);
    await user.type(answer, 'https://linkedin.com/in/candidate');
    await user.click(approve);
    expect(send).toHaveBeenCalledWith({
      type: 'answer',
      id: current.id,
      question: 'LinkedIn',
      answer: 'https://linkedin.com/in/candidate',
      resume: true,
    });
  });
  it('places paused recovery before documents and resume evidence', () => {
    renderUi(
      <JobDetail
        job={job({
          status: 'needs_input',
          approved: true,
          artifactDir: 'documents',
          revisions: [{ id: 'summary', value: 'Verified wording', evidence: 'Source', reason: '' }],
        })}
        state={snapshot()}
        send={sender()}
        busy={false}
        close={vi.fn()}
        error=""
      />,
    );
    const continuation = screen.getByRole('button', { name: 'Continue application' });
    const documents = screen.getByRole('heading', { name: 'Application documents' });
    expect(
      continuation.compareDocumentPosition(documents) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText('Application paused')).toBeVisible();
    expect(screen.queryByText('Open details to continue')).not.toBeInTheDocument();
  });
  it('does not offer regeneration for a recorded submission attempt', () => {
    renderUi(
      <JobDetail
        job={job({ status: 'ready', approved: true, countedSubmissionDay: '2026-09-27' })}
        state={snapshot()}
        send={sender()}
        busy={false}
        close={vi.fn()}
        error=""
      />,
    );
    expect(screen.queryByRole('button', { name: 'Regenerate' })).not.toBeInTheDocument();
  });
  it('blocks approval of placeholder descriptions and offers a refresh', async () => {
    const send = sender();
    const current = job({
      status: 'review',
      description: 'No job description found in the provided text.',
    });
    const { user } = renderUi(
      <JobDetail
        job={current}
        state={snapshot()}
        send={send}
        busy={false}
        close={vi.fn()}
        error=""
      />,
    );
    expect(screen.getByRole('button', { name: 'Approve resume' })).toBeDisabled();
    expect(screen.getByText('Job description needs attention')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Refresh employer description' }));
    expect(send).toHaveBeenCalledWith({
      type: 'job',
      id: current.id,
      action: 'refresh_description',
    });
  });
  it.each(Object.keys(allowed) as JobStatus[])(
    'exposes only appropriate actions for %s',
    (status) => {
      renderUi(
        <JobDetail
          job={job({ status, approved: true })}
          state={snapshot()}
          send={sender()}
          busy={false}
          close={vi.fn()}
          error=""
        />,
      );
      for (const name of actions) {
        if (allowed[status].includes(name))
          expect(screen.getByRole('button', { name })).toBeEnabled();
        else expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
      }
    },
  );
  it.each([
    ['review', 'Approve resume', 'approve'],
    ['review', 'Regenerate', 'retry'],
    ['ready', 'Regenerate', 'retry'],
    ['ready', 'Apply to this job', 'apply'],
    ['discovered', 'Skip opportunity', 'skip'],
    ['ready', 'Refresh headless preview', 'inspect'],
    ['needs_input', 'Continue application', 'resume_and_apply'],
    ['uncertain', 'I verified the application was submitted', 'confirm_submitted'],
    ['uncertain', 'Verified not submitted — continue', 'confirm_not_submitted_and_resume'],
  ] as const)('dispatches %s / %s with the exact job identity', async (status, label, action) => {
    const send = sender();
    const current = job({ status, approved: true });
    const { user } = renderUi(
      <JobDetail
        job={current}
        state={snapshot()}
        send={send}
        busy={false}
        close={vi.fn()}
        error=""
      />,
    );
    await user.click(screen.getByRole('button', { name: label }));
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'job', id: current.id, action });
  });
  it.each(['running', 'busy'] as const)('blocks application mutations while %s', (flag) => {
    const state = snapshot({ running: flag === 'running' });
    renderUi(
      <JobDetail
        job={job({ status: 'uncertain' })}
        state={state}
        send={sender()}
        busy={flag === 'busy'}
        close={vi.fn()}
        error=""
      />,
    );
    for (const name of allowed.uncertain)
      expect(screen.getByRole('button', { name })).toBeDisabled();
  });
  it('cannot resume an unapproved resume and never fabricates an unscoped answer form', () => {
    renderUi(
      <JobDetail
        job={job({
          status: 'needs_input',
          pendingAnswer: {
            question: 'Unknown fact?',
            value: '',
            evidence: '',
            reason: '',
          },
        })}
        state={snapshot()}
        send={sender()}
        busy={false}
        close={vi.fn()}
        error=""
      />,
    );
    expect(screen.getByRole('button', { name: 'Continue application' })).toBeDisabled();
    expect(screen.queryByRole('textbox', { name: /Your answer/ })).not.toBeInTheDocument();
  });
  it('opens each document type and exposes evidence and the original description', async () => {
    const current = job({
      status: 'review',
      artifactDir: 'test-artifacts',
      revisions: [
        {
          id: 'summary',
          value: 'Rewritten summary.',
          evidence: 'Original verified summary.',
          reason: 'Preserved meaning.',
        },
        {
          id: 'experience_one',
          value: 'Rewritten experience.',
          evidence: 'Original experience.',
          reason: 'Clarified wording.',
        },
      ],
    });
    const send = sender();
    const { user } = renderUi(
      <JobDetail
        job={current}
        state={snapshot()}
        send={send}
        busy={false}
        close={vi.fn()}
        error=""
      />,
    );
    for (const [label, kind] of [
      ['Open PDF', 'resume'],
      ['Cover letter', 'cover'],
      ['TeX source', 'tex'],
      ['All files', 'folder'],
    ]) {
      await user.click(screen.getByRole('button', { name: label }));
      expect(send).toHaveBeenLastCalledWith({ type: 'artifact', id: current.id, kind });
    }
    await user.click(screen.getByRole('button', { name: 'Professional summary' }));
    await waitFor(() => expect(screen.getByText('Original verified summary.')).toBeVisible());
    expect(screen.getByText('Preserved meaning.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'experience one' }));
    await waitFor(() => expect(screen.getByText('Original experience.')).toBeVisible());
    await user.click(screen.getByRole('button', { name: 'Full job description' }));
    await waitFor(() => expect(screen.getByText(current.description)).toBeVisible());
  });
});

describe('observed answer approval', () => {
  const pendingAnswer = {
    question: 'Are you authorized to work here?',
    value: '',
    scope: 'captured-control-scope',
    context: 'Employer form, work authorization section',
    evidence: '',
    reason: 'Candidate must confirm.',
  };
  it('keeps the observed question read-only, requires an answer and preserves failed edits', async () => {
    const current = job({ status: 'needs_input', approved: true, pendingAnswer });
    const send = sender().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const view = renderUi(
      <JobDetail
        job={current}
        state={snapshot()}
        send={send}
        busy={false}
        close={vi.fn()}
        error=""
      />,
    );
    expect(screen.getByLabelText(/Observed question/)).toHaveAttribute('readonly');
    const approve = screen.getByRole('button', { name: 'Approve answer and continue' });
    expect(approve).toBeDisabled();
    const answer = screen.getByLabelText(/Your answer/);
    fireEvent.change(answer, { target: { value: '   ' } });
    expect(approve).toBeDisabled();
    fireEvent.change(answer, { target: { value: '  Yes, verified by the candidate.  ' } });
    await view.user.click(screen.getByRole('button', { name: 'Captured question context' }));
    await waitFor(() => expect(screen.getByText(pendingAnswer.context)).toBeVisible());
    await view.user.click(approve);
    expect(send).toHaveBeenLastCalledWith({
      type: 'answer',
      id: current.id,
      question: pendingAnswer.question,
      answer: 'Yes, verified by the candidate.',
      resume: true,
    });
    expect(screen.queryByText('Answer saved for this job.')).not.toBeInTheDocument();
    view.rerender(
      <JobDetail
        job={current}
        state={snapshot()}
        send={send}
        busy={false}
        close={vi.fn()}
        error="Employer page changed. Inspect again."
      />,
    );
    expect(
      screen.getByRole('alert', { name: 'We couldn’t complete that action' }),
    ).toHaveTextContent('Employer page changed. Inspect again.');
    expect(answer).toHaveValue('  Yes, verified by the candidate.  ');
    await view.user.click(approve);
    expect(screen.getByRole('status')).toHaveTextContent('Answer saved for this job.');
  });
  it('replaces an old draft when a different observed question arrives and disables approval during work', () => {
    const props = { state: snapshot(), send: sender(), busy: false, close: vi.fn(), error: '' };
    const view = renderUi(
      <JobDetail {...props} job={job({ status: 'needs_input', pendingAnswer })} />,
    );
    fireEvent.change(screen.getByLabelText(/Your answer/), { target: { value: 'Old answer' } });
    view.rerender(
      <JobDetail
        {...props}
        state={snapshot({ running: true })}
        job={job({
          status: 'needs_input',
          pendingAnswer: {
            ...pendingAnswer,
            scope: 'new-control',
            question: 'Preferred location?',
            value: 'Boston',
          },
        })}
      />,
    );
    expect(screen.getByLabelText(/Observed question/)).toHaveValue('Preferred location?');
    expect(screen.getByLabelText(/Your answer/)).toHaveValue('Boston');
    expect(screen.getByLabelText(/Your answer/)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Approve answer and continue' })).toBeDisabled();
  });
});
