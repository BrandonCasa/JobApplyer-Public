import type { PageSnapshot } from '../shared/contracts';
import { cleanDescription, descriptionIssue } from '../shared/descriptions';

export function selectDescription(page: PageSnapshot, expectedTitle?: string) {
  if (page.blocked) return null;
  const content = page.jobContent;
  if (
    !content ||
    /job (?:is )?no longer available|position (?:has been |is )?closed/i.test(page.text)
  )
    return null;
  if (expectedTitle && content.title) {
    const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    const expected = words(expectedTitle);
    const actual = new Set(words(content.title));
    if (expected.filter((word) => actual.has(word)).length < Math.ceil(expected.length / 2))
      return null;
  }
  const score = (candidate: { text: string; method: string }) =>
    Number(
      /qualifications?|requirements|must haves|what you bring|what we(?:’|')re looking for|what you need|who you are|you have/i.test(
        candidate.text,
      ),
    ) *
      100 +
    Number(
      /responsibilit|what you(?:’|'| wi)ll (?:do|build)|what you(?:’|')ll be doing|your role/i.test(
        candidate.text,
      ),
    ) *
      100 +
    (candidate.method === 'JobPosting metadata'
      ? 20
      : candidate.method === 'Description section'
        ? 10
        : 0);
  for (const candidate of [...content.candidates].sort((a, b) => score(b) - score(a))) {
    const description = cleanDescription(candidate.text);
    if (description.length <= 40000 && !descriptionIssue(description)) {
      return {
        description,
        descriptionSource: {
          url: page.url,
          method: candidate.method,
          capturedAt: new Date().toISOString(),
        },
      };
    }
  }
  return null;
}

/** Only a rendered, same-posting overview link can replace an application-form URL. */
export function descriptionOverview(page: PageSnapshot): string | null {
  if (!page.jobContent?.overviewUrl) return null;
  try {
    const current = new URL(page.url);
    const overview = new URL(page.jobContent.overviewUrl);
    const basePath = current.pathname.replace(/\/application\/?$/, '').replace(/\/$/, '');
    if (
      overview.origin === current.origin &&
      overview.pathname.replace(/\/$/, '') === basePath &&
      overview.href !== current.href
    )
      return overview.href;
  } catch {
    /* Ignore malformed page data. */
  }
  return null;
}
