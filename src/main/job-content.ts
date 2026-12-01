import type { JobContent } from '../shared/contracts';

/** Runs in the isolated browser world. Reads public posting content; performs no actions. */
export function inspectJobContent(): JobContent {
  const candidates: JobContent['candidates'] = [];
  const readText = (element: Element) => {
    const copy = element.cloneNode(true) as HTMLElement;
    for (const node of copy.querySelectorAll(
      'script,style,noscript,iframe,svg,template,nav,[role="navigation"],header,footer,form,button,input,select,textarea,[aria-hidden="true"]',
    ))
      node.remove();
    for (const node of copy.querySelectorAll('br,p,div,li,h1,h2,h3,h4,section')) node.append('\n');
    return (copy.textContent ?? '')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n\s*\n/g, '\n\n')
      .trim();
  };
  const add = (text: string, method: string) => {
    if (text.trim() && text.length <= 80000 && candidates.length < 20)
      candidates.push({ text: text.trim(), method });
  };
  const postings: Record<string, unknown>[] = [];
  const walk = (value: unknown, depth = 0) => {
    if (depth > 8 || !value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 100)) walk(item, depth + 1);
      return;
    }
    const object = value as Record<string, unknown>;
    const type = object['@type'];
    if (type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting')))
      postings.push(object);
    for (const key of ['@graph', 'mainEntity']) walk(object[key], depth + 1);
  };
  const readPostings = () => {
    for (const script of Array.from(
      document.querySelectorAll('script[type="application/ld+json"]'),
    ).slice(0, 20)) {
      if ((script.textContent?.length ?? 0) > 250000) continue;
      try {
        walk(JSON.parse(script.textContent ?? ''));
      } catch {
        /* Malformed site metadata. */
      }
    }
  };
  readPostings();
  let title = document.querySelector('h1')?.textContent?.trim() ?? '';
  let company = '';
  if (postings.length > 1) return { title: title.slice(0, 300), company, candidates: [] };
  // A listing with several JobPostings must not be mistaken for one employer role.
  const posting = postings.length === 1 ? postings[0] : undefined;
  const readPosting = () => {
    if (!posting) return;
    if (typeof posting.title === 'string') title = posting.title;
    const organization = posting.hiringOrganization as { name?: unknown } | undefined;
    if (typeof organization?.name === 'string') company = organization.name;
    const sections = [
      'description',
      'responsibilities',
      'qualifications',
      'skills',
      'experienceRequirements',
      'educationRequirements',
    ].flatMap((key) => {
      const value = posting[key];
      if (typeof value !== 'string' || !value.trim()) return [];
      const html = new DOMParser().parseFromString(value, 'text/html');
      return [`${key === 'description' ? '' : `${key}\n`}${readText(html.body)}`];
    });
    if (sections.length) add(sections.join('\n\n'), 'JobPosting metadata');
  };
  readPosting();
  for (const selector of [
    '.jobs-description__content',
    '.jobs-box__html-content',
    '.show-more-less-html__markup',
    '[itemprop="description"]',
    '[data-testid="job-description"]',
    '[data-test="job-description"]',
    '.job-description',
    '.jobDescription',
    '.jobdescription',
    '.jobdescription-content',
    '#jobDescriptionText',
    '#job-description',
    '[class*="ashby-job-posting-description"]',
    '[class*="jobPostingDescription"]',
    '.job-details__description-content',
    '.job-preview__description',
    '#content .content',
  ]) {
    const elements = Array.from(document.querySelectorAll(selector)).slice(0, 8);
    const sections = elements
      .filter((element) => !elements.some((other) => other !== element && other.contains(element)))
      .map(readText)
      .filter(Boolean);
    if (sections.length) add([...new Set(sections)].join('\n\n'), 'Description section');
  }
  const readFallback = () => {
    const main = document.querySelector('main,[role="main"],article');
    if (main) add(readText(main), 'Main posting content');
    else if (!/(^|\.)linkedin\.com$/.test(location.hostname) && document.body) {
      let text = readText(document.body);
      const start = title ? text.indexOf(title) : -1;
      if (start >= 0) text = text.slice(start);
      add(text, 'Posting page content');
    }
  };
  readFallback();
  // Ashby application URLs expose an observed Overview link alongside the form.
  const overview = Array.from(document.querySelectorAll('a[href]')).find((link) =>
    /^(?:overview|job description|job details)$/i.test(link.textContent?.trim() ?? ''),
  ) as HTMLAnchorElement | undefined;
  return {
    title: title.slice(0, 300),
    company: company.slice(0, 300),
    candidates,
    overviewUrl: overview?.href,
  };
}
