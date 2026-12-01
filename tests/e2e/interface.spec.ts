import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { Store } from '../../src/main/store';
import { DEFAULT_MODEL, type JobStatus } from '../../src/shared/contracts';
import { launchDesktop } from './helpers';

// Hidden Electron windows can briefly lack a compositor surface on startup.
async function capture(page: Page, path: string) {
  await expect(async () => {
    await page.screenshot({ path, animations: 'disabled' });
  }).toPass({ timeout: 5000 });
}

function seededWorkspace() {
  const directory = mkdtempSync(join(tmpdir(), 'jobapplyer-interface-'));
  const store = new Store(
    join(directory, 'jobapplyer.sqlite'),
    'Verified candidate facts. Experienced software engineer.',
  );
  const examples: { title: string; company: string; status: JobStatus }[] = [
    { title: 'Senior Frontend Engineer', company: 'Northstar', status: 'review' },
    { title: 'Product Engineer', company: 'Forma', status: 'ready' },
    { title: 'Software Engineer, Platform', company: 'Arc Studio', status: 'needs_input' },
    { title: 'Full Stack Engineer', company: 'Linear Labs', status: 'uncertain' },
    { title: 'Design Engineer', company: 'Orbit', status: 'submitted' },
    { title: 'Frontend Engineer', company: 'Acme Systems', status: 'discovered' },
  ];
  for (const [index, example] of examples.entries()) {
    const job = store.add({
      ...example,
      url: `https://example.com/jobs/${index}`,
      description:
        'Build thoughtful software with a collaborative team. Develop accessible interfaces and reliable services. Responsibilities include designing reliable APIs, maintaining production services, reviewing code, and collaborating with product engineers to deliver features. Requirements include practical software engineering experience, knowledge of relational databases, automated testing, and the ability to explain technical decisions clearly to teammates.',
    });
    store.update(job.id, {
      status: example.status,
      approved: ['ready', 'uncertain', 'needs_input'].includes(example.status),
      note:
        example.status === 'uncertain'
          ? 'Confirmation was not observed. Check the employer page before continuing.'
          : '',
      pendingAnswer:
        example.status === 'needs_input'
          ? {
              question: 'Are you authorized to work in this location?',
              value: '',
              scope: 'stale-fixture-scope',
              context: 'Captured employer work authorization section.',
              evidence: '',
              reason: 'Candidate confirmation required.',
            }
          : undefined,
      revisions:
        example.status === 'review'
          ? [
              {
                id: 'summary',
                value: 'Experienced software engineer.',
                evidence: 'Experienced software engineer.',
                reason: 'Original wording preserved.',
              },
            ]
          : [],
    });
  }
  store.close();
  return directory;
}

test('application overview supports search, filtering, review, keyboard access and minimum window size', async () => {
  const app = await launchDesktop(seededWorkspace());
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await expect(
      page.getByRole('list', { name: 'Opportunities', exact: true }).getByRole('button'),
    ).toHaveCount(6);
    await capture(page, 'test-results/interface-overview.png');
    const accessibility = await new AxeBuilder({ page })
      .setLegacyMode(true)
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
      .analyze();
    expect(accessibility.violations).toEqual([]);
    await page.getByRole('radio', { name: 'All jobs', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('radio', { name: 'To review', exact: true })).toBeChecked();
    await expect(
      page.getByRole('list', { name: 'Opportunities', exact: true }).getByRole('button'),
    ).toHaveCount(1);
    await page.locator('.list-controls').getByText('Needs input', { exact: true }).click();
    await expect(
      page.getByRole('list', { name: 'Opportunities', exact: true }).getByRole('button'),
    ).toHaveCount(2);
    await page.getByLabel('Search jobs').fill('no such company');
    await expect(page.getByRole('heading', { name: 'No matching opportunities' })).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(page.getByLabel('Search jobs')).toHaveValue('');
    await page.getByLabel('Search jobs').fill('  NORTHSTAR  ');
    await page.getByRole('button', { name: /Senior Frontend Engineer, Northstar/ }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('button', { name: 'Professional summary' }).click();
    await expect(page.getByText('Original wording preserved.')).toBeVisible();
    await capture(page, 'test-results/interface-review.png');
    expect(
      (
        await new AxeBuilder({ page })
          .setLegacyMode(true)
          .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
          .analyze()
      ).violations,
    ).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(
      page.getByRole('button', { name: /Senior Frontend Engineer, Northstar/ }),
    ).toBeFocused();
    await page.getByRole('button', { name: 'Clear search' }).click();
    await page.getByRole('combobox', { name: 'Sort opportunities' }).click();
    await page.getByRole('option', { name: 'Company A–Z' }).click();
    await expect(
      page.getByRole('list', { name: 'Opportunities', exact: true }).getByRole('button').first(),
    ).toHaveAccessibleName(/Acme Systems/);
    await page.getByRole('button', { name: /Full Stack Engineer, Linear Labs/ }).click();
    await expect(page.getByRole('button', { name: 'Regenerate', exact: true })).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Resume job in next run', exact: true }),
    ).toHaveCount(0);
    expect(
      (
        await new AxeBuilder({ page })
          .setLegacyMode(true)
          .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
          .analyze()
      ).violations,
    ).toEqual([]);
    await page.keyboard.press('Escape');
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window?.setSize(1060, 720);
    });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);
    await capture(page, 'test-results/interface-compact.png');
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test('add dialog enforces native validation, accepts keyboard entry and deduplicates persisted jobs', async () => {
  const data = mkdtempSync(join(tmpdir(), 'jobapplyer-add-ui-'));
  let app = await launchDesktop(data);
  try {
    const page = await app.firstWindow();
    const add = page.getByRole('button', { name: 'Add a job', exact: true });
    await add.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Add an opportunity' });
    const title = page.getByLabel('Job title', { exact: true });
    await expect(title).toBeFocused();
    await page.getByRole('button', { name: 'Add to workspace' }).click();
    expect(await title.evaluate((element: HTMLInputElement) => element.validity.valueMissing)).toBe(
      true,
    );
    expect((await page.evaluate(() => window.jobapplyer.snapshot())).jobs).toHaveLength(0);
    const fill = async () => {
      await title.fill('  UI Engineer  ');
      await page.getByLabel('Company', { exact: true }).fill('Fixture Studio');
      await page
        .getByLabel('Employer application URL')
        .fill('https://example.com/jobs/ui-validation');
      await page
        .getByLabel('Job description', { exact: true })
        .fill('Build accessible and well tested interfaces with React and TypeScript.');
    };
    await fill();
    await page.getByLabel('Employer application URL').fill('not-a-url');
    await page.getByRole('button', { name: 'Add to workspace' }).click();
    expect(
      await page
        .getByLabel('Employer application URL')
        .evaluate((element: HTMLInputElement) => element.validity.typeMismatch),
    ).toBe(true);
    await page
      .getByLabel('Employer application URL')
      .fill('https://example.com/jobs/ui-validation');
    expect(
      (
        await new AxeBuilder({ page })
          .setLegacyMode(true)
          .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
          .analyze()
      ).violations,
    ).toEqual([]);
    await page.getByRole('button', { name: 'Add to workspace' }).focus();
    await page.keyboard.press('Enter');
    await expect(dialog).not.toBeVisible();
    await expect(add).toBeFocused();
    await expect(
      page.getByRole('button', { name: /UI Engineer, Fixture Studio, Collected/ }),
    ).toBeVisible();
    await add.click();
    await fill();
    await page.getByRole('button', { name: 'Add to workspace' }).click();
    await expect(dialog).not.toBeVisible();
    expect((await page.evaluate(() => window.jobapplyer.snapshot())).jobs).toHaveLength(1);
    await app.close();
    app = await launchDesktop(data);
    const restarted = await app.firstWindow();
    await expect(
      restarted.getByRole('button', { name: /UI Engineer, Fixture Studio, Collected/ }),
    ).toBeVisible();
    expect((await restarted.evaluate(() => window.jobapplyer.snapshot())).jobs[0]?.title).toBe(
      'UI Engineer',
    );
  } finally {
    await app.close();
  }
});

test('missing-document recovery, skip and explicit submission verification survive restart', async () => {
  const data = seededWorkspace();
  let app = await launchDesktop(data);
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: /Senior Frontend Engineer, Northstar/ }).click();
    await page.getByRole('button', { name: 'Approve resume', exact: true }).click();
    await expect(
      page.getByRole('dialog').getByRole('alert').filter({
        hasText: 'A rendered resume must be reviewed first',
      }),
    ).toBeVisible();
    expect(
      (await page.evaluate(() => window.jobapplyer.snapshot())).jobs.find(
        (job) => job.company === 'Northstar',
      )?.approved,
    ).toBe(false);
    await page.getByRole('button', { name: 'Regenerate', exact: true }).click();
    await expect(page.getByRole('dialog').getByText('Collected', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(
      page.getByRole('button', { name: /Senior Frontend Engineer, Northstar, Collected/ }),
    ).toBeVisible();
    await page.getByRole('button', { name: /Frontend Engineer, Acme Systems/ }).click();
    await page.getByRole('button', { name: 'Skip opportunity' }).click();
    await expect(page.getByRole('dialog').getByText('Skipped', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /Full Stack Engineer, Linear Labs/ }).click();
    await page.getByRole('button', { name: 'Verified not submitted — continue' }).click();
    await expect(
      page
        .getByRole('dialog')
        .getByRole('alert')
        .filter({ hasText: 'Open and inspect this application browser before continuing' }),
    ).toBeVisible();
    expect(
      (await page.evaluate(() => window.jobapplyer.snapshot())).jobs.find(
        (job) => job.company === 'Linear Labs',
      )?.status,
    ).toBe('uncertain');
    await page.getByRole('button', { name: 'I verified the application was submitted' }).click();
    await expect(page.getByRole('dialog').getByText('Submitted', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByText('1 confirmed · 0 reserved')).toBeVisible();
    await app.close();
    app = await launchDesktop(data);
    const restarted = await app.firstWindow();
    await expect(
      restarted.getByRole('button', { name: /Full Stack Engineer, Linear Labs, Submitted/ }),
    ).toBeVisible();
    await expect(
      restarted.getByRole('button', { name: /Frontend Engineer, Acme Systems, Skipped/ }),
    ).toBeVisible();
    await expect(
      restarted.getByRole('button', {
        name: /Senior Frontend Engineer, Northstar, Collected/,
      }),
    ).toBeVisible();
  } finally {
    await app.close();
  }
});

test('stale answer approval preserves input, displays captured context and never starts automation', async () => {
  const app = await launchDesktop(seededWorkspace());
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: /Software Engineer, Platform, Arc Studio/ }).click();
    const question = page.getByLabel('Observed question');
    await expect(question).toHaveAttribute('readonly', '');
    await expect(question).toHaveValue('Are you authorized to work in this location?');
    const approve = page.getByRole('button', { name: 'Approve answer and continue' });
    await expect(approve).toBeDisabled();
    await page.getByRole('button', { name: 'Captured question context' }).click();
    await expect(page.getByText('Captured employer work authorization section.')).toBeVisible();
    await page
      .getByLabel('Your answer (use true / false for checkboxes)')
      .fill('Candidate-provided fixture answer');
    await approve.click();
    await expect(
      page.getByRole('alert').filter({
        hasText:
          'Resume the application to observe the current question before approving an answer',
      }),
    ).toBeVisible();
    await expect(page.getByLabel('Your answer (use true / false for checkboxes)')).toHaveValue(
      'Candidate-provided fixture answer',
    );
    const state = await page.evaluate(() => window.jobapplyer.snapshot());
    expect(state.running).toBe(false);
    expect(state.jobs.find((job) => job.company === 'Arc Studio')?.answers).toEqual({});
    expect(
      (
        await new AxeBuilder({ page })
          .setLegacyMode(true)
          .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
          .analyze()
      ).violations,
    ).toEqual([]);
  } finally {
    await app.close();
  }
});

test('all main sections stay accessible and fit the minimum window with reduced motion', async () => {
  const app = await launchDesktop(seededWorkspace());
  try {
    const page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1060, 720));
    await expect(page.getByRole('heading', { name: 'Your application workspace' })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('main')).toBeFocused();
    for (const [section, heading] of [
      ['Applications', 'Your application workspace'],
      ['Knowledge base', 'Your experience. Your words.'],
      ['Settings', 'Set your preferences'],
      ['Browser sessions', 'Stay close to the process'],
    ]) {
      await page
        .getByRole('navigation', { name: 'Main navigation' })
        .getByRole('button', { name: new RegExp(`^${section}`) })
        .click();
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
      // Ensure lazy content has loaded before auditing it.
      if (section === 'Knowledge base')
        await expect(page.getByLabel('Personal knowledge base in Markdown')).toBeVisible();
      if (section === 'Settings')
        await expect(page.getByLabel('Job titles / keywords')).toBeVisible();
      if (section === 'Browser sessions')
        await expect(page.getByText('The preview is read-only', { exact: false })).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      expect(
        (
          await new AxeBuilder({ page })
            .setLegacyMode(true)
            .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
            .analyze()
        ).violations,
      ).toEqual([]);
    }
  } finally {
    await app.close();
  }
});

test('settings and knowledge drafts survive navigation, validate locally and persist after restart', async () => {
  const data = mkdtempSync(join(tmpdir(), 'jobapplyer-preferences-'));
  const store = new Store(join(data, 'jobapplyer.sqlite'), 'Verified candidate facts for testing.');
  store.setConfig('settings', JSON.stringify({ model: 'qwen3:14b', dailyLimit: 7 }));
  store.close();
  let app = await launchDesktop(data);
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByLabel('Model name')).toHaveValue(DEFAULT_MODEL);
    await expect(page.getByLabel('Daily submission limit')).toHaveValue('7');
    await page.getByLabel('Job titles / keywords').fill('Frontend Engineer');
    await page.getByRole('button', { name: 'Knowledge base', exact: true }).click();
    const knowledge = page.getByLabel('Personal knowledge base in Markdown');
    await knowledge.fill('Verified experience: TypeScript, React, and accessible user interfaces.');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByLabel('Job titles / keywords')).toHaveValue('Frontend Engineer');
    await expect(page.getByRole('button', { name: 'Run diagnostics' })).toBeDisabled();
    await page.getByLabel('Ollama address').fill('https://remote.example.com');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'Ollama must use local HTTP' }),
    ).toBeVisible();
    await page.getByLabel('Ollama address').fill('http://127.0.0.1:11434');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByText('Settings saved.', { exact: true })).toBeVisible();
    await capture(page, 'test-results/interface-settings.png');
    expect(
      (
        await new AxeBuilder({ page })
          .setLegacyMode(true)
          .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
          .analyze()
      ).violations,
    ).toEqual([]);
    await page.getByRole('button', { name: 'Knowledge base', exact: true }).click();
    await expect(knowledge).toHaveValue(
      'Verified experience: TypeScript, React, and accessible user interfaces.',
    );
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await page.getByRole('button', { name: 'Save knowledge' }).click();
    await expect(page.getByText(/Knowledge saved\./)).toBeVisible();
    await capture(page, 'test-results/interface-knowledge.png');
    await app.close();
    app = await launchDesktop(data);
    const reopened = await app.firstWindow();
    await reopened.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(reopened.getByLabel('Model name')).toHaveValue(DEFAULT_MODEL);
    await expect(reopened.getByLabel('Daily submission limit')).toHaveValue('7');
    await expect(reopened.getByLabel('Job titles / keywords')).toHaveValue('Frontend Engineer');
    await reopened.getByRole('button', { name: 'Knowledge base', exact: true }).click();
    await expect(reopened.getByLabel('Personal knowledge base in Markdown')).toHaveValue(
      'Verified experience: TypeScript, React, and accessible user interfaces.',
    );
  } finally {
    await app.close();
  }
});

test('empty workspace and session previews expose useful next steps without live model requests', async () => {
  const app = await launchDesktop();
  try {
    const page = await app.firstWindow();
    await expect(
      page.getByRole('heading', { name: 'Make room for your next opportunity' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Prepare resumes', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Apply to approved jobs' })).toBeDisabled();
    await capture(page, 'test-results/interface-empty.png');
    await page.getByRole('button', { name: 'Browser sessions', exact: true }).click();
    await page.locator('.browser-header').getByText('Applications', { exact: true }).click();
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toHaveCount(0);
    await expect(
      page.getByText(
        'Open an application from its opportunity details to inspect the correct employer page.',
      ),
    ).toBeVisible();
    await page.locator('.browser-header').getByText('Gmail verification', { exact: true }).click();
    await expect(page.getByRole('button', { name: 'Open Gmail in default browser' })).toBeVisible();
    await capture(page, 'test-results/interface-browsers.png');
    expect(
      (
        await new AxeBuilder({ page })
          .setLegacyMode(true)
          .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
          .analyze()
      ).violations,
    ).toEqual([]);
  } finally {
    await app.close();
  }
});
