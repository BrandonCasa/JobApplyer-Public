import { describe, expect, it } from 'vitest';
import { profileLinkIssue } from '../../src/shared/profile-links';

describe('platform-specific profile answers', () => {
  it.each([
    'https://github.com/candidate',
    'https://linkedin.com.evil.example/in/candidate',
    'https://linkedin.com@evil.example/in/candidate',
    'http://linkedin.com/in/candidate',
    'https://linkedin.com',
    'not a URL',
    '',
  ])('rejects a missing, substituted, or misleading LinkedIn URL: %s', (value) => {
    expect(profileLinkIssue('LinkedIn', value)).toContain('LinkedIn profile URL');
  });
  it.each(['https://www.linkedin.com/in/candidate', 'https://uk.linkedin.com/in/candidate'])(
    'accepts an actual LinkedIn domain: %s',
    (value) => {
      expect(profileLinkIssue('LinkedIn profile URL', value)).toBeNull();
    },
  );
  it('does not impose a platform on mixed or non-URL questions', () => {
    for (const question of [
      'Github / Personal Website',
      'LinkedIn or portfolio URL',
      'LinkedIn / GitHub URL',
      'Describe your experience with GitHub',
      'Do you have a LinkedIn profile?',
      'Do you have a LinkedIn URL?',
      'My LinkedIn profile link is up to date',
      'Please provide your GitHub profile username',
      'Please share your LinkedIn profile headline',
    ])
      expect(profileLinkIssue(question, 'Candidate answer')).toBeNull();
    expect(profileLinkIssue('GitHub URL', 'https://linkedin.com/in/candidate')).toContain('GitHub');
    expect(profileLinkIssue('GitHub', 'https://github.com/candidate')).toBeNull();
  });
  it.each(['LinkedIn (optional)', 'LinkedIn (required)*', 'Please provide your LinkedIn profile'])(
    'validates annotated and directed profile requests: %s',
    (question) => {
      expect(profileLinkIssue(question, 'https://github.com/candidate')).toContain('LinkedIn');
    },
  );
});
