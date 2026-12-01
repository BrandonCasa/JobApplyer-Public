import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Documents } from '../../src/main/documents';
import { LocalModel } from '../../src/main/model';
import { resumeOptions, validateRevisions } from '../../src/main/resume-policy';
import { type Job, type ResumeField, settingsSchema } from '../../src/shared/contracts';

const fields = JSON.parse(readFileSync('templates/fields.json', 'utf8')) as ResumeField[];
const job = {
  id: 'test-job',
  title: 'Media Search Engineer',
  company: 'Example Media',
  description:
    'Build tools that organize a collection of media assets. Work with the design team to improve search.',
} as Job;
const settings = settingsSchema.parse({});
const originals = () =>
  fields.map((f) => ({ id: f.id, value: f.source, evidence: f.source, reason: '' }));
afterEach(() => vi.restoreAllMocks());

describe('source-grounded resume selection', () => {
  it('uses Jev to rank only trusted resume options and preserves the original on uncertainty', async () => {
    const field = fields.find((item) => resumeOptions(item).length > 1);
    if (!field) throw new Error('Missing trusted wording options');
    const chooseConfident = vi.fn().mockResolvedValueOnce('option-1').mockResolvedValueOnce(null);
    const model = new LocalModel(undefined, { chooseConfident });
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const first = await model.tailor(job, [field], settings, new AbortController().signal);
    const uncertain = await model.tailor(job, [field], settings, new AbortController().signal);
    expect(first[0]?.value).toBe(resumeOptions(field)[1]?.value);
    expect(uncertain[0]?.value).toBe(field.source);
    expect(chooseConfident.mock.calls[0]?.[2]).toEqual(
      resumeOptions(field).map((option, index) => ({
        id: `option-${index}`,
        description: { ...option, generated: false },
      })),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts only source-bound fresh variants before Jev ranking', async () => {
    const field: ResumeField = {
      id: 'fresh',
      label: 'Experience',
      source: 'Built Python APIs for data processing.',
      maxChars: 100,
    };
    const chooseConfident = vi.fn().mockResolvedValue('option-1');
    const model = new LocalModel({ get: () => null }, { chooseConfident });
    vi.spyOn(model, 'generate').mockResolvedValue({
      variants: [
        {
          id: 'fresh',
          values: ['Built Example Media APIs for data processing.', 'Built Python APIs'],
        },
      ],
    } as never);
    const result = await model.tailor(job, [field], settings, new AbortController().signal);
    expect(result[0]?.value).toBe('Built Python APIs');
    expect(chooseConfident.mock.calls[0]?.[2]).toHaveLength(2);
    expect(validateRevisions(result, [field])).toEqual(result);
    expect(() =>
      validateRevisions(result, [{ ...field, source: `${field.source} Updated.` }]),
    ).toThrow('Unsupported');
  });

  it('rejects the reported Example Media fabrication despite authentic evidence', () => {
    const revisions = originals();
    const bullet = revisions.find((r) => r.id === 'bullet_01');
    if (!bullet) throw new Error('Missing test bullet');
    bullet.value =
      "Designed a search engine for Example Media's audio archives without any human review.";
    expect(() => validateRevisions(revisions, fields)).toThrow('Unsupported wording');
  });

  it('validates every catalog option and discards alternatives when their source changes', () => {
    for (const field of fields) {
      for (const option of resumeOptions(field)) {
        expect(
          validateRevisions(
            [{ id: field.id, value: option.value, evidence: field.source, reason: '' }],
            [field],
          ),
        ).toHaveLength(1);
      }
      expect(resumeOptions({ ...field, source: `${field.source} Updated.` })).toHaveLength(1);
    }
  });

  it('uses exactly one non-thinking, bounded request for all thirteen fields', async () => {
    const choices = Object.fromEntries(fields.map((f) => [f.id, 1]));
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          message: { content: JSON.stringify({ choices }) },
          done: true,
        }),
      ),
    );
    const result = await new LocalModel().tailor(
      job,
      fields,
      settings,
      new AbortController().signal,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(request).toMatchObject({ think: false, options: { num_predict: 512, num_ctx: 16384 } });
    expect(result).toHaveLength(13);
    expect(result.every((r) => r.reason.startsWith('Selected source-grounded'))).toBe(true);
    for (const [index, field] of fields.entries()) {
      expect(result[index]?.value).toBe(resumeOptions(field)[1]?.value);
      expect(result[index]?.evidence).toBe(field.source);
    }
  });

  it.each([
    { choices: { summary: 999 } },
    { choices: Object.fromEntries(fields.map((f) => [f.id, '0'])) },
    {
      choices: Object.fromEntries(fields.map((f) => [f.id, 0])),
      value: 'Invented candidate claim',
    },
    { fields: originals() },
  ])('falls back once, without a repair request, for malformed selection %#', async (output) => {
    const model = new LocalModel();
    const generate = vi.spyOn(model, 'generate').mockResolvedValue(output);
    const result = await model.tailor(job, fields, settings, new AbortController().signal);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(result.map((r) => r.value)).toEqual(fields.map((f) => f.source));
    expect(result.every((r) => r.reason.startsWith('Original wording preserved'))).toBe(true);
  });

  it('does not convert cancellation into a fallback document or start queued inference', async () => {
    const model = new LocalModel();
    const controller = new AbortController();
    vi.spyOn(model, 'generate').mockImplementation(async () => {
      controller.abort();
      throw new Error('aborted');
    });
    await expect(model.tailor(job, fields, settings, controller.signal)).rejects.toThrow();
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    await expect(model.tailor(job, fields, settings, controller.signal)).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does no inference when only original wording is available', async () => {
    const model = new LocalModel();
    const generate = vi.spyOn(model, 'generate');
    const result = await model.tailor(
      job,
      fields.map((f) => ({ ...f, wording: undefined })),
      settings,
      new AbortController().signal,
    );
    expect(generate).not.toHaveBeenCalled();
    expect(result.map((r) => r.value)).toEqual(fields.map((f) => f.source));
  });

  it('rejects unsupported prose before creating files or spawning the PDF renderer', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'jobapplyer-policy-'));
    const revisions = originals();
    const summary = revisions[0];
    if (!summary) throw new Error('Missing summary');
    revisions[0] = {
      ...summary,
      value: 'Experienced in content enrichment across the Example Media catalog.',
    };
    await expect(
      new Documents(resolve('.'), directory).render(
        job,
        revisions,
        settings,
        new AbortController().signal,
      ),
    ).rejects.toThrow('Unsupported wording');
    expect(readdirSync(directory)).toEqual([]);
  });
});
