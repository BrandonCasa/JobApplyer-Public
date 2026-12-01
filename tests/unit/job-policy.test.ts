import { expect, it } from 'vitest';
import { Store } from '../../src/main/store';
import { settingsSchema, statusSchema } from '../../src/shared/contracts';
import { type JobAction, jobDecision } from '../../src/shared/job-policy';
import { settingLimits } from '../../src/shared/setting-limits';

it('characterizes apply, resume, regenerate, skip and inspect across persisted statuses', () => {
  const store = new Store(':memory:', 'Candidate');
  try {
    const base = store.add({
      title: 'Engineer',
      company: 'Employer',
      url: 'https://example.com/job',
      description: 'Build reliable software with the engineering team.'.repeat(12),
    });
    const cases: {
      action: JobAction;
      statuses: string[];
      approval?: boolean;
      uncounted?: boolean;
    }[] = [
      { action: 'apply', statuses: ['ready'], approval: true, uncounted: true },
      { action: 'resume', statuses: ['needs_input'], approval: true },
      { action: 'resume_and_apply', statuses: ['needs_input'], approval: true },
      { action: 'retry', statuses: ['failed', 'discovered', 'review', 'ready'], uncounted: true },
      { action: 'inspect', statuses: ['ready', 'needs_input', 'uncertain'] },
      {
        action: 'skip',
        statuses: [
          'discovered',
          'generating',
          'review',
          'ready',
          'applying',
          'needs_input',
          'failed',
          'skipped',
        ],
      },
      { action: 'confirm_submitted', statuses: ['needs_input', 'uncertain'] },
      { action: 'confirm_not_submitted', statuses: ['uncertain'] },
    ];
    const combinations = statusSchema.options.flatMap((status) =>
      [true, false].flatMap((approved) =>
        [undefined, '2026-09-27'].flatMap((countedSubmissionDay) =>
          cases.map((entry) => ({ status, approved, countedSubmissionDay, entry })),
        ),
      ),
    );
    for (const { status, approved, countedSubmissionDay, entry } of combinations) {
      const decision = jobDecision(
        { ...base, status, approved, countedSubmissionDay },
        entry.action,
      );
      expect(
        decision.allowed,
        `${status}/${entry.action}/${approved}/${countedSubmissionDay}`,
      ).toBe(
        entry.statuses.includes(status) &&
          (!entry.approval || approved) &&
          (!entry.uncounted || !countedSubmissionDay),
      );
      if (!decision.allowed) expect(decision.reason.length).toBeGreaterThan(10);
    }
    const ready = { ...base, status: 'ready' as const, approved: true };
    expect(jobDecision(ready, 'apply', { owner: 'other', jobs: [ready] })).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('other open'),
    });
    expect(
      jobDecision(ready, 'apply', {
        owner: '',
        jobs: [ready, { ...base, id: 'other', status: 'uncertain' }],
      }),
    ).toMatchObject({ allowed: false, reason: expect.stringContaining('paused') });
    expect(
      jobDecision({ ...ready, status: 'needs_input' }, 'resume', { owner: '', jobs: [] }),
    ).toMatchObject({ allowed: false });
  } finally {
    store.close();
  }
});

it('keeps numeric settings boundaries and defaults authoritative', () => {
  for (const key of ['batchSize', 'dailyLimit', 'navigationDelayMs', 'actionDelayMs'] as const) {
    const limits = settingLimits[key];
    expect(settingsSchema.parse({})[key]).toBe(limits.default);
    for (const value of [limits.min, limits.max])
      expect(settingsSchema.safeParse({ [key]: value }).success).toBe(true);
    for (const value of [limits.min - 1, limits.max + 1, Number.NaN])
      expect(settingsSchema.safeParse({ [key]: value }).success).toBe(false);
  }
});
