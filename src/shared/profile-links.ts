/** Check platform-specific URL questions without guessing a candidate's profile. */
export function profileLinkIssue(question: string, value: string): string | null {
  const label = question.replace(/\((?:optional|required)\)/gi, '').trim();
  const linkedin = /\blinked\s*in\b/i.test(question);
  const github = /\bgithub\b/i.test(question);
  const asksForLink =
    /^\s*(?:(?:your|personal|public)\s+)*(?:linked\s*in|github)(?:\s+(?:profile|url|link|address))*\s*[:*]?\s*$/i.test(
      label,
    ) ||
    /^\s*(?:please\s+)?(?:provide|enter|share|paste|what is)\s+(?:your\s+)?(?:linked\s*in|github)(?:\s+(?:profile|url|link|address))+\s*[.:*?]?\s*$/i.test(
      label,
    );
  // Mixed-purpose fields may legitimately accept a personal website or another profile.
  if (!asksForLink || linkedin === github || /\b(?:website|portfolio)\b/i.test(question))
    return null;
  const platform = linkedin ? 'LinkedIn' : 'GitHub';
  const domain = linkedin ? 'linkedin.com' : 'github.com';
  try {
    const url = new URL(value.trim());
    const host = url.hostname.toLowerCase();
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      (host === domain || host.endsWith(`.${domain}`)) &&
      url.pathname.split('/').filter(Boolean).length > 0
    )
      return null;
  } catch {
    // An absent or malformed URL needs the candidate's actual profile, never a substitute.
  }
  return `Enter your ${platform} profile URL on ${domain}. A different website cannot be used for this question.`;
}
