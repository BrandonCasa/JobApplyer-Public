// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { descriptionOverview, selectDescription } from '../../src/main/descriptions';
import { inspectJobContent } from '../../src/main/job-content';
import type { PageSnapshot } from '../../src/shared/contracts';
import { cleanDescription, descriptionIssue } from '../../src/shared/descriptions';

const description =
  'Responsibilities and qualifications\nDesign reliable Python APIs and maintain database services for customers. Collaborate with product engineers to deliver accessible features, review code, improve service observability, and troubleshoot production problems. We require professional software engineering experience, knowledge of relational databases and distributed systems, automated testing skills, and the ability to explain technical decisions clearly. Experience with cloud infrastructure and continuous delivery is preferred.';
const page = (): PageSnapshot => ({
  url: 'https://employer.example/jobs/42',
  title: 'Engineer',
  text: description,
  controls: [],
  blocked: null,
  fingerprint: 'fixture',
  jobContent: inspectJobContent(),
});
afterEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
});

describe('source description extraction', () => {
  it.each([
    'No job description or requirements found in the provided text.',
    'No job description found in the provided text.',
    'Location: Seattle, WA · Remote · Full-time',
    'Seattle, WA · Reposted 2 weeks ago · Over 100 people clicked apply. Promoted by hirer · Responses managed off LinkedIn. $45K/yr - $62K/yr. On-site. Full-time. Apply. Saved. Use AI to assess how you fit.',
    'The job page provided does not contain detailed requirements or a full job description. It includes location, salary, work type and application statistics.',
    'The job posting snippet provided does not include specific requirements or a detailed description beyond the title and company.',
  ])('rejects the observed failure pattern: %s', (text) =>
    expect(descriptionIssue(text)).toBeTruthy(),
  );
  it('reads a single JobPosting, preserving source prose and stripping HTML', () => {
    document.head.innerHTML = `<script type="application/ld+json">${JSON.stringify({ '@graph': [{ '@type': 'JobPosting', title: 'Engineer', hiringOrganization: { name: 'Employer' }, description: `<h2>Engineer</h2><p>${description}</p>` }] })}</script>`;
    const result = selectDescription(page(), 'Engineer');
    expect(result?.description).toContain(description);
    expect(result?.description).not.toContain('<p>');
    expect(result?.descriptionSource.method).toBe('JobPosting metadata');
  });
  it('selects the description section beyond the generic snapshot text budget', () => {
    document.body.innerHTML = `<nav>${'Navigation noise '.repeat(2000)}</nav><h1>Engineer</h1><section class="job-description">${description}<footer>Footer noise</footer></section>`;
    const result = selectDescription(page(), 'Engineer');
    expect(result?.description).toBe(description);
    expect(result?.description).not.toContain('noise');
  });
  it('ignores broken metadata, multiple postings and mismatched or blocked pages', () => {
    document.body.innerHTML = `<h1>Engineer</h1><main>${description}</main><script type="application/ld+json">invalid</script>`;
    expect(selectDescription(page(), 'Engineer')).not.toBeNull();
    expect(selectDescription(page(), 'Marketing director')).toBeNull();
    expect(selectDescription({ ...page(), blocked: 'Verification challenge' })).toBeNull();
    document.head.innerHTML = `<script type="application/ld+json">${JSON.stringify([
      { '@type': 'JobPosting', description },
      { '@type': 'JobPosting', description },
    ])}</script>`;
    expect(selectDescription(page())).toBeNull();
  });
  it('follows only an observed overview link for the same posting', () => {
    const current = {
      ...page(),
      url: 'https://employer.example/jobs/42/application',
      jobContent: {
        title: 'Engineer',
        company: 'Employer',
        candidates: [],
        overviewUrl: 'https://employer.example/jobs/42',
      },
    };
    expect(descriptionOverview(current)).toBe('https://employer.example/jobs/42');
    for (const overviewUrl of [
      'https://elsewhere.example/jobs/42',
      'https://employer.example/jobs/99',
      'javascript:alert(1)',
    ]) {
      expect(
        descriptionOverview({ ...current, jobContent: { ...current.jobContent, overviewUrl } }),
      ).toBeNull();
    }
  });
  it('removes LinkedIn recommendations without discarding the actual requirements', () => {
    expect(
      cleanDescription(`${description}\nThis job alert is on\nSoftware Engineer\nFooter`),
    ).toBe(description);
    expect(descriptionIssue(description)).toBeNull();
    expect(
      descriptionIssue(
        `${description} Innovation is at the core of our requirements. We do not discriminate.`,
      ),
    ).toBeNull();
  });
  it('includes qualifications stored separately from an employer introduction', () => {
    document.head.innerHTML = `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'Engineer', description, qualifications: 'Experience with Python and distributed computing.', responsibilities: 'Build and maintain production services.' })}</script>`;
    const result = selectDescription(page(), 'Engineer');
    expect(result?.description).toContain('Experience with Python and distributed computing.');
    expect(result?.description).toContain('Build and maintain production services.');
  });
  it('prefers rendered requirements over introduction-only metadata', () => {
    document.head.innerHTML = `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'Engineer', description: 'Our engineers design systems. '.repeat(20) })}</script>`;
    document.body.innerHTML = `<h1>Engineer</h1><main>${description}</main>`;
    expect(selectDescription(page(), 'Engineer')?.description).toContain('distributed systems');
  });
  it('joins employer description, duties, and qualifications split across separate sections', () => {
    document.head.innerHTML = `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'Engineer', description: 'Our engineers design systems. '.repeat(20), educationRequirements: 'Bachelor degree' })}</script>`;
    document.body.innerHTML = `<h1>Engineer</h1><div class="job-details__description-content">${'Our engineers design systems. '.repeat(20)}</div><div class="job-details__description-content">What You’ll Do\nBuild reliable services.</div><div class="job-details__description-content">What We’re Looking For\nExperience with Python and distributed computing.</div>`;
    const result = selectDescription(page(), 'Engineer');
    expect(result?.description).toContain('Build reliable services.');
    expect(result?.description).toContain('Experience with Python and distributed computing.');
    expect(result?.descriptionSource.method).toBe('Description section');
  });
});
