import type { Control, PageSnapshot } from '../shared/contracts';

/** Normalize only job IDs and links observed in the rendered search page. */
export function linkedInJobs(page: PageSnapshot): string[] {
  const jobs = new Map<string, { skip: boolean; url: string }>();
  const fixtureOrigin =
    process.env.JOBAPPLYER_TEST === '1' && new URL(page.url).hostname === '127.0.0.1'
      ? new URL(page.url).origin
      : null;
  for (const control of page.controls) {
    const { id, url } = observedJob(control, fixtureOrigin);
    if (!id || !/^\d+$/.test(id)) continue;
    jobs.set(id, {
      skip: Boolean(jobs.get(id)?.skip) || /\beasy apply\b|\bapplied\b/i.test(control.label),
      url: url || jobs.get(id)?.url || `https://www.linkedin.com/jobs/view/${id}`,
    });
  }
  return [...jobs].filter(([, value]) => !value.skip).map(([, value]) => value.url);
}

function observedJob(control: Control, fixtureOrigin: string | null) {
  const id = control.linkedInJobId;
  let url = id ? `https://www.linkedin.com/jobs/view/${id}` : '';
  if (id && fixtureOrigin && control.href)
    url = observedFixtureUrl(control.href, id, fixtureOrigin) ?? url;
  if (!id && control.href) return jobFromLink(control.href, fixtureOrigin);
  return { id, url };
}

function observedFixtureUrl(href: string, id: string, origin: string): string | undefined {
  try {
    const target = new URL(href);
    if (target.origin === origin && /^\/jobs\/view\/(\d+)\/?$/.exec(target.pathname)?.[1] === id)
      return target.toString();
  } catch {
    // A malformed observed link cannot override the verified job ID.
  }
  return undefined;
}

function jobFromLink(href: string, fixtureOrigin: string | null) {
  let id: string | undefined;
  let url = '';

  try {
    const target = new URL(href);
    if (
      target.hostname === 'www.linkedin.com' ||
      target.hostname === 'linkedin.com' ||
      target.origin === fixtureOrigin
    ) {
      id = /^\/jobs\/view\/(\d+)\/?$/.exec(target.pathname)?.[1];
      if (id)
        url =
          target.origin === fixtureOrigin
            ? target.toString()
            : `https://www.linkedin.com/jobs/view/${id}`;
    }
  } catch {
    /* Non-URL controls are not job links. */
  }

  return { id, url };
}
