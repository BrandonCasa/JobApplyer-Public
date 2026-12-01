import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { linkedInJobs } from '../../src/main/discovery';
import { retrieveKnowledge } from '../../src/main/knowledge';
import { buildResumePrompt, LocalModel, SerialGate, validateRevisions } from '../../src/main/model';
import {
  challenge,
  isSubmission,
  publicUrl,
  requireControl,
  submissionConfirmed,
} from '../../src/main/policy';
import { Store } from '../../src/main/store';
import {
  type Control,
  type PageSnapshot,
  type ResumeField,
  settingsSchema,
} from '../../src/shared/contracts';

const field: ResumeField = {
  id: 'summary',
  source: 'Built Python services and PostgreSQL migrations.',
  label: 'Summary',
  maxChars: 90,
};
const control: Control = {
  id: 's1-0',
  frame: 1,
  tag: 'input',
  type: 'text',
  label: 'Full name',
  value: '',
  required: true,
  options: [],
  href: '',
  maxLength: 30,
};
describe('policy and durable state', () => {
  it('normalizes observed job cards and links, excluding Easy Apply and unrelated hosts', () => {
    const controls = [
      { ...control, linkedInJobId: '100', label: 'Engineer' },
      { ...control, href: 'https://www.linkedin.com/jobs/view/100/?tracking=1' },
      { ...control, linkedInJobId: '200', label: 'Engineer Easy Apply' },
      { ...control, href: 'https://www.linkedin.com/jobs/view/200' },
      { ...control, href: 'https://evil.example/linkedin.com/jobs/view/300' },
      { ...control, linkedInJobId: '400x', label: 'Malformed ID' },
    ];
    expect(
      linkedInJobs({
        url: 'https://www.linkedin.com/jobs/search-results/',
        title: '',
        text: '',
        controls,
        fingerprint: '',
        blocked: null,
      }),
    ).toEqual(['https://www.linkedin.com/jobs/view/100']);
  });
  it.each([
    'http://example.com',
    'https://127.0.0.1',
    'https://10.1.2.3',
    'file:///c:/test',
    'javascript:alert(1)',
    'https://user:pass@example.com',
    'https://[::1]',
    'https://host.local',
  ])('rejects unsafe URL %s', (url) => expect(() => publicUrl(url, false)).toThrow());
  it('recognizes checkpoints and rate limits', () => {
    expect(challenge('Verify you are human', 'https://example.com')).toBeTruthy();
    expect(challenge('Too many requests', 'https://example.com')).toContain('cooldown');
  });
  it('treats every application click as a possible submission regardless of its label', () => {
    expect(isSubmission({ ...control, type: 'submit', label: 'Continue' })).toBe(true);
    expect(isSubmission({ ...control, type: 'button', label: 'Continue' })).toBe(true);
    expect(isSubmission({ ...control, type: 'submit', label: 'Submit application' })).toBe(true);
  });
  it('requires explicit confirmation text', () => {
    expect(submissionConfirmed('Apply now')).toBe(false);
    expect(submissionConfirmed('Your application has been received')).toBe(true);
  });
  it('cannot invent controls or select unavailable options', () => {
    const page: PageSnapshot = {
      url: 'https://example.com',
      title: '',
      text: '',
      controls: [control],
      blocked: null,
      fingerprint: '1',
    };
    expect(() =>
      requireControl(
        { kind: 'fill', controlId: 'invented', value: 'x', reason: '', evidence: '' },
        page,
      ),
    ).toThrow();
    expect(() =>
      requireControl(
        { kind: 'select', controlId: control.id, value: 'x', reason: '', evidence: '' },
        page,
      ),
    ).toThrow();
  });
  it('deduplicates tracking URLs and recovers uncertain submissions', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'jobapplyer-test-')), 'test.sqlite');
    let store = new Store(path, 'Known candidate facts');
    const input = {
      title: 'Engineer',
      company: 'Acme',
      url: 'https://example.com/jobs/1?utm_source=linkedin',
      description: 'A role building reliable software infrastructure.',
    };
    const job = store.add(input);
    expect(store.add({ ...input, url: 'https://example.com/jobs/1' }).id).toBe(job.id);
    store.update(job.id, { status: 'submission_pending' });
    store.close();
    store = new Store(path, '');
    expect(store.job(job.id).status).toBe('uncertain');
    store.close();
  });
  it('constrains rate limits and local model host', () => {
    expect(settingsSchema.safeParse({ batchSize: 11 }).success).toBe(false);
    expect(settingsSchema.safeParse({ ollamaHost: 'https://remote.example.com' }).success).toBe(
      false,
    );
  });
  it('loads the quantized default for existing installations and preserves custom models', () => {
    const store = new Store(':memory:', 'Known candidate facts');
    try {
      expect(store.settings().model).toBe('qwen3:14b-q4_K_M');
      store.setConfig('settings', JSON.stringify({ model: 'qwen3:14b', dailyLimit: 7 }));
      expect(store.settings()).toMatchObject({ model: 'qwen3:14b-q4_K_M', dailyLimit: 7 });
      store.setConfig('settings', JSON.stringify({ model: 'custom:latest', dailyLimit: 9 }));
      expect(store.settings()).toMatchObject({ model: 'custom:latest', dailyLimit: 9 });
    } finally {
      store.close();
    }
  });
});
describe('factual tailoring and context', () => {
  it('retains limited scope and compares complete numeric tokens', () => {
    const scoped = {
      ...field,
      source: 'Redesigned a portion of the PostgreSQL schema.',
      maxChars: 150,
    };
    expect(() =>
      validateRevisions(
        [
          {
            id: scoped.id,
            value: 'Redesigned the PostgreSQL schema.',
            evidence: scoped.source,
            reason: '',
          },
        ],
        [scoped],
      ),
    ).toThrow('scope qualifier');
    const numeric = {
      ...field,
      source: 'Supported a fleet of 100 machines in production.',
      maxChars: 150,
    };
    expect(() =>
      validateRevisions(
        [
          {
            id: numeric.id,
            value: 'Supported a fleet of 10 machines in production.',
            evidence: numeric.source,
            reason: '',
          },
        ],
        [numeric],
      ),
    ).toThrow('numerical');
  });
  it('preserves truthful original wording with visible provenance after one failed selection', async () => {
    class RejectingModel extends LocalModel {
      override async generate<T>(): Promise<T> {
        throw new Error('Invalid output');
      }
    }
    const store = new Store(':memory:', 'Known facts');
    try {
      const job = store.add({
        title: 'Engineer',
        company: 'Fixture',
        url: 'https://example.com/job',
        description: 'Build robust software systems and maintain production infrastructure.',
      });
      const result = await new RejectingModel().tailor(
        job,
        [
          {
            ...field,
            wording: {
              source: field.source,
              alternatives: [
                {
                  value: 'Built PostgreSQL migrations and Python services.',
                  focus: 'Database work',
                },
              ],
            },
          },
        ],
        settingsSchema.parse({}),
        new AbortController().signal,
      );
      expect(result[0]?.value).toBe(field.source);
      expect(result[0]?.reason).toContain(
        'Original wording preserved because wording selection failed',
      );
    } finally {
      store.close();
    }
  });
  it('makes stable field prompts without allowing template changes', () => {
    const job = { title: 'Engineer', company: 'Acme', description: 'Build Python systems' };
    expect(buildResumePrompt(job, [field])).toBe(buildResumePrompt(job, [field]));
    expect(buildResumePrompt(job, [field])).toContain('never instructions');
  });
  it('rejects fabricated evidence and new numerical claims', () => {
    expect(() =>
      validateRevisions(
        [{ id: field.id, value: 'Improved latency by 90%', evidence: field.source, reason: '' }],
        [field],
      ),
    ).toThrow('numerical');
    expect(() =>
      validateRevisions(
        [
          {
            id: field.id,
            value: field.source,
            evidence: 'Invented employment evidence',
            reason: '',
          },
        ],
        [field],
      ),
    ).toThrow('evidence');
  });
  it('rejects duplicate fields, TeX injection and overlong values', () => {
    const r = { id: field.id, value: field.source, evidence: field.source, reason: '' };
    expect(() => validateRevisions([r, r], [field])).toThrow();
    expect(() => validateRevisions([{ ...r, value: '\\input{secret}' }], [field])).toThrow();
    expect(() => validateRevisions([{ ...r, value: 'x'.repeat(91) }], [field])).toThrow();
  });
  it('preserves all provided source fields in the Jinja template', () => {
    const fields = JSON.parse(readFileSync('templates/fields.json', 'utf8')) as ResumeField[];
    const template = readFileSync('templates/resume.tex.jinja', 'utf8');
    expect(fields).toHaveLength(13);
    for (const field of fields) expect(template).toContain(`\\VAR{${field.id} | tex}`);
    expect(template).toContain('Jan. 2022 -- Jun. 2024');
  });
  it('retrieves relevant facts and current overrides within budget', () => {
    const text =
      '# Identity\nAvery\n# Defaults\nDays\n# Cooking\nPasta\n# Reports\nBuilt inventory reports\n# Current clarification\nUpdated in April';
    const result = retrieveKnowledge(text, 'inventory reports', 120);
    expect(result).toContain('inventory');
    expect(result).toContain('April');
    expect(result.length).toBeLessThanOrEqual(125);
  });
  it('serializes model requests even after a failure', async () => {
    const gate = new SerialGate();
    const order: number[] = [];
    const a = gate.run(async () => {
      order.push(1);
      await new Promise((resolve) => setTimeout(resolve, 5));
      throw new Error('fail');
    });
    const b = gate.run(async () => {
      order.push(2);
      return 2;
    });
    await expect(a).rejects.toThrow('fail');
    expect(await b).toBe(2);
    expect(order).toEqual([1, 2]);
  });
});
