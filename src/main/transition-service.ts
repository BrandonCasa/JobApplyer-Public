import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Command, Control, Job, PageSnapshot } from '../shared/contracts';
import { assertNever, jobDecision } from '../shared/job-policy';
import { profileLinkIssue } from '../shared/profile-links';
import { canSkipQuestion, questionScope, skipQuestionScope } from './answers';
import type { Documents } from './documents';
import type { Engine } from './engine';
import type { PydollBrowsers } from './pydoll-browsers';
import { validateRevisions } from './resume-policy';
import type { Store } from './store';

type JobCommand = Extract<Command, { type: 'job' }>;
type AnswerCommand = Extract<Command, { type: 'answer' | 'skip_answer' }>;

export class TransitionService {
  constructor(
    private readonly store: Store,
    private readonly browsers: PydollBrowsers,
    private readonly documents: Documents,
    private readonly engine: Engine,
  ) {}

  private tail: Promise<void> = Promise.resolve();
  serialize(work: () => Promise<void>): Promise<void> {
    const next = this.tail.then(() => {
      if (this.engine.running) throw new Error('Pause the workflow before changing its inputs');
      return work();
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
  answer(command: AnswerCommand): Promise<void> {
    return this.serialize(() => this.answerNow(command));
  }
  job(command: JobCommand): Promise<void> {
    return this.serialize(() => this.jobNow(command));
  }
  private requireFresh(job: Job, owner: string | undefined): void {
    if (
      JSON.stringify(this.store.job(job.id)) !== JSON.stringify(job) ||
      this.store.config('activeApplication') !== owner ||
      this.engine.running
    )
      throw new Error(
        'Application changed during the command. Inspect its current state before continuing.',
      );
  }
  private async answerNow(command: AnswerCommand): Promise<void> {
    const job = this.store.job(command.id);
    const initialOwner = this.store.config('activeApplication');
    this.store.requireResolvedActions(job.id);
    const pending = job.pendingAnswer;
    if (
      job.status !== 'needs_input' ||
      !pending?.scope ||
      pending.question !== command.question ||
      this.store.config('activeApplication') !== job.id
    )
      throw new Error(
        'Resume the application to observe the current question before approving an answer',
      );
    const page = await this.browsers.snapshot('application');
    this.requireFresh(job, initialOwner);
    const observed = page.controls.find(
      (control) => questionScope(page, control) === pending.scope,
    );
    if (!observed)
      throw new Error(
        'The question or page changed. Resume to capture a fresh proposal before approving',
      );
    if (command.type === 'skip_answer') {
      this.skipObservedQuestion(job, page, observed, pending.scope);
      return;
    }
    const profileIssue =
      observed.tag === 'textarea' ||
      (observed.tag === 'input' &&
        ['text', 'url', 'email', 'tel', 'search', ''].includes(observed.type))
        ? profileLinkIssue(observed.label, command.answer)
        : null;
    if (profileIssue) throw new Error(profileIssue);
    this.store.update(job.id, {
      answers: { ...job.answers, [pending.scope]: command.answer },
      skippedQuestions: (job.skippedQuestions ?? []).filter(
        (scope) => scope !== pending.scope && scope !== skipQuestionScope(page, observed),
      ),
      pendingAnswer: undefined,
      ...(command.resume && job.approved ? { status: 'ready' as const, note: '' } : {}),
    });
    if (command.resume && job.approved) this.engine.start('apply', job.id);
  }

  private skipObservedQuestion(
    job: Job,
    page: PageSnapshot,
    observed: Control,
    scope: string,
  ): void {
    if (!canSkipQuestion(observed) || !job.approved)
      throw new Error(
        'Only a blank optional text question can be skipped. Inspect the current employer form.',
      );
    const answers = { ...job.answers };
    delete answers[scope];
    this.store.update(job.id, {
      answers,
      skippedQuestions: [
        ...new Set([...(job.skippedQuestions ?? []), skipQuestionScope(page, observed) ?? scope]),
      ],
      pendingAnswer: undefined,
      status: 'ready',
      note: '',
    });
    this.store.event(job.id, 'info', `Left optional question blank: ${observed.label}`);
    this.engine.start('apply', job.id);
  }

  private async inspectApplication(job: Job, initialOwner: string | undefined): Promise<void> {
    const owner = this.store.config('activeApplication');
    if (!owner) {
      await this.browsers.navigate('application', job.lastUrl || job.url);
      this.requireFresh(job, initialOwner);
      this.store.setConfig('activeApplication', job.id);
      this.store.event(
        job.id,
        'info',
        'Reopened employer page in the headless browser for preview; unsaved form data may be lost. Submission status was not changed.',
      );
    }
    await this.browsers.snapshot('application');
    for (const action of this.store
      .browserActions(job.id)
      .filter((entry) => ['recorded', 'dispatched', 'uncertain'].includes(entry.state))) {
      const evidence = await this.browsers.reconcile('application', action.id);
      if (this.engine.running || this.store.config('activeApplication') !== job.id)
        throw new Error('Application ownership changed during reconciliation');
      this.store.reconcileBrowserAction(job.id, evidence);
    }
  }

  private async jobNow(command: JobCommand): Promise<void> {
    const job = this.store.job(command.id);
    const initialOwner = this.store.config('activeApplication');
    const decision = jobDecision(job, command.action, {
      owner: this.store.config('activeApplication') ?? '',
      jobs: this.store.jobs(),
    });
    if (!decision.allowed) throw new Error(decision.reason);
    if (
      ['apply', 'resume', 'resume_and_apply', 'approve', 'retry', 'refresh_description'].includes(
        command.action,
      ) &&
      this.store.unresolvedBrowserActions(job.id).length
    )
      throw new Error('Inspect and reconcile outstanding browser actions before continuing');
    switch (command.action) {
      case 'refresh_description':
        this.engine.start('refresh', job.id);
        break;
      case 'inspect':
        await this.inspectApplication(job, initialOwner);
        break;
      case 'approve':
        if (!existsSync(join(job.artifactDir, 'resume.pdf')))
          throw new Error('A rendered resume must be reviewed first');
        validateRevisions(job.revisions, await this.documents.fields());
        this.requireFresh(job, initialOwner);
        this.store.update(job.id, {
          approved: true,
          status: 'ready',
          note: 'Resume approved. Ready to apply.',
        });
        break;
      case 'apply': {
        this.engine.start('apply', job.id);
        break;
      }
      case 'retry':
        this.store.update(job.id, { status: 'discovered', approved: false, note: '' });
        break;
      case 'skip':
        this.store.update(job.id, { status: 'skipped', note: 'Skipped by user' });
        if (this.store.config('activeApplication') === job.id)
          this.store.setConfig('activeApplication', '');
        break;
      case 'resume':
      case 'resume_and_apply':
        this.store.update(job.id, { status: 'ready', note: '' });
        if (command.action === 'resume_and_apply') this.engine.start('apply', job.id);
        break;
      case 'confirm_submitted':
        this.store.confirmSubmission(job.id, true);
        break;
      case 'confirm_not_submitted':
      case 'confirm_not_submitted_and_resume':
        this.store.resolveNotSubmitted(job.id);
        if (command.action === 'confirm_not_submitted_and_resume') {
          this.store.update(job.id, { status: 'ready', note: '' });
          this.engine.start('apply', job.id);
        }
        break;
      default:
        assertNever(command.action);
    }
  }
}
