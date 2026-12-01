import type { Job } from './contracts';

/** A minimum-content gate, not a claim that every employer requirement was captured. */
export function descriptionIssue(description: string): string | null {
  const text = description.replace(/\s+/g, ' ').trim();
  if (
    /\bno (?:detailed |full |complete )?(?:job description|requirements)(?: or requirements)? (?:found|provided|available)|\b(?:provided text|job page provided|job posting snippet).{0,100}\b(?:does not|doesn't|not include|not contain)|\b(?:job description|requirements) (?:was |were |is |are )?(?:not (?:found|provided|available)|missing)/i.test(
      text,
    )
  )
    return 'The saved text reports a missing description instead of describing the role.';
  if (text.length < 300 || text.split(' ').length < 45)
    return 'The saved text is too short to establish the role responsibilities and requirements.';
  if (
    !/responsibilit|qualifications?|requirements?|experience|you(?:’|')ll|you will|your role|what you|must have|skills|develop|design|build|maintain/i.test(
      text,
    )
  )
    return 'The saved text does not identify responsibilities or qualifications.';
  return null;
}

export function cleanDescription(text: string): string {
  return (
    text.split(
      /\n\s*(?:This job alert is on|See how you compare|Candidates who clicked apply|About the company|Looking for talent\?|Similar jobs|Recommended jobs|JOIN US ON)\s*\n/i,
    )[0] ?? ''
  )
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function canRefreshDescription(job: Job) {
  return (
    ['discovered', 'failed', 'review', 'ready'].includes(job.status) && !job.countedSubmissionDay
  );
}
