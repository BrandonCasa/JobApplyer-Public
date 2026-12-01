import type { Command, Job } from './contracts';
import { canRefreshDescription, descriptionIssue } from './descriptions';

export type JobAction = Extract<Command, { type: 'job' }>['action'];
export type Decision = { allowed: true } | { allowed: false; reason: string };
export type JobContext = { owner: string; jobs: readonly Job[] };
const allow: Decision = { allowed: true };
const deny = (reason: string): Decision => ({ allowed: false, reason });
const eligibility = (allowed: boolean, reason: string): Decision =>
  allowed ? allow : deny(reason);

export function pausedApplication(job: Pick<Job, 'status'>): boolean {
  return ['needs_input', 'uncertain', 'submission_pending'].includes(job.status);
}

export function readyForDocumentValidation(job: Job): boolean {
  return job.status === 'ready' && job.approved;
}

/** Domain eligibility only. Privileged evidence is checked by the effect owner. */
export function jobDecision(job: Job, action: JobAction, context?: JobContext): Decision {
  const local = localDecision(job, action);
  if (!local.allowed || !context) return local;
  const { owner, jobs } = context;
  switch (action) {
    case 'refresh_description':
    case 'retry':
      return owner === job.id ? deny('This job has an active application browser') : allow;
    case 'inspect':
    case 'apply':
      if (owner && owner !== job.id)
        return deny('Resolve the other open application before starting this job');
      return action === 'apply' && jobs.some(pausedApplication)
        ? deny('Resolve the paused application before starting another job')
        : allow;
    case 'resume':
    case 'resume_and_apply':
    case 'confirm_not_submitted_and_resume':
      return resumeOwnershipDecision(job, action, context);
    case 'approve':
    case 'skip':
    case 'confirm_submitted':
    case 'confirm_not_submitted':
      return allow;
    default:
      return assertNever(action);
  }
}

function resumeOwnershipDecision(
  job: Job,
  action: JobAction,
  { owner, jobs }: JobContext,
): Decision {
  if (owner !== job.id)
    return deny(
      action === 'confirm_not_submitted_and_resume'
        ? 'Open and inspect this application browser before continuing'
        : 'Open the application browser and inspect the restored employer page before resuming',
    );
  return action === 'resume_and_apply' &&
    jobs.some((other) => other.id !== job.id && pausedApplication(other))
    ? deny('Resolve the other paused application before continuing this job')
    : allow;
}

function localDecision(job: Job, action: JobAction): Decision {
  switch (action) {
    case 'refresh_description':
      return eligibility(
        canRefreshDescription(job),
        'This job cannot refresh its description while an application or submission is active.',
      );
    case 'inspect':
      return eligibility(
        ['needs_input', 'uncertain', 'ready'].includes(job.status),
        'Only paused or ready applications can be inspected',
      );
    case 'approve':
      if (descriptionIssue(job.description))
        return deny(
          'Refresh the incomplete job description and regenerate documents before approving.',
        );
      return eligibility(job.status === 'review', 'A rendered resume must be reviewed first');
    case 'apply':
      return eligibility(
        readyForDocumentValidation(job) && !job.countedSubmissionDay,
        'Only an approved, unsubmitted application can start',
      );
    case 'retry':
      return eligibility(
        ['failed', 'discovered', 'review', 'ready'].includes(job.status) &&
          !job.countedSubmissionDay,
        'This job cannot be regenerated in its current state',
      );
    case 'skip':
      return eligibility(
        !['submitted', 'submission_pending', 'uncertain'].includes(job.status),
        'Resolve the submission before skipping',
      );
    case 'resume':
    case 'resume_and_apply':
      return eligibility(
        job.status === 'needs_input' && job.approved,
        'This job cannot resume yet',
      );
    case 'confirm_submitted':
      return eligibility(
        ['needs_input', 'uncertain'].includes(job.status),
        'No paused submission to confirm',
      );
    case 'confirm_not_submitted_and_resume':
      if (!job.approved) return deny('Open and inspect this application browser before continuing');
      return eligibility(
        job.status === 'uncertain',
        'Only uncertain submissions require this resolution',
      );
    case 'confirm_not_submitted':
      return eligibility(
        job.status === 'uncertain',
        'Only uncertain submissions require this resolution',
      );
    default:
      return assertNever(action);
  }
}

export function assertNever(value: never): never {
  throw new Error(`Unsupported workflow variant: ${String(value)}`);
}

export function requireJobAction(job: Job, action: JobAction, context?: JobContext): void {
  const decision = jobDecision(job, action, context);
  if (!decision.allowed) throw new Error(decision.reason);
}
