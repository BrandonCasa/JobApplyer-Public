import { afterEach, describe, expect, it, vi } from 'vitest';
import { Engine } from '../../src/main/engine';
import { Store } from '../../src/main/store';
import type { PageSnapshot } from '../../src/shared/contracts';

vi.mock('electron', () => ({ powerSaveBlocker: { start: vi.fn(() => 1), stop: vi.fn() } }));
vi.mock('node:timers/promises', () => ({
  setTimeout: async (_ms: number, _value: unknown, options: { signal: AbortSignal }) =>
    options.signal.throwIfAborted(),
}));
const stores: Store[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});
const description =
  'Responsibilities and qualifications: Design reliable Python APIs and maintain database services for customers. Collaborate with product engineers to deliver accessible features, review code, improve service observability, and troubleshoot production problems. We require professional software engineering experience, knowledge of relational databases and distributed systems, automated testing skills, and the ability to explain technical decisions clearly. Experience with cloud infrastructure and continuous delivery is preferred.';
function setup() {
  const store = new Store(':memory:', 'Verified candidate facts');
  stores.push(store);
  const job = store.add({
    title: 'Engineer',
    company: 'Employer',
    url: 'https://employer.example/jobs/42',
    description: 'No job description or requirements found in the provided text.',
  });
  const page: PageSnapshot = {
    url: job.url,
    title: job.title,
    text: description,
    controls: [],
    blocked: null,
    fingerprint: 'fixture',
    jobContent: {
      title: job.title,
      company: job.company,
      candidates: [{ text: description, method: 'Description section' }],
    },
  };
  const browsers = {
    navigate: vi.fn(async () => {}),
    snapshot: vi.fn(async () => page),
    act: vi.fn(),
    show: vi.fn(),
  };
  const model = {
    health: vi.fn(async () => 'ready'),
    generate: vi.fn(),
    tailor: vi.fn(async () => []),
    abort: vi.fn(),
  };
  const documents = {
    fields: vi.fn(async () => []),
    render: vi.fn(async () => 'fixture-documents'),
  };
  const engine = new Engine(store, browsers, model, documents, vi.fn());
  return { store, job, page, browsers, model, documents, engine };
}
async function finish(engine: Engine) {
  await vi.waitFor(() => expect(engine.running).toBe(false));
}
describe('description workflow gates and repair', () => {
  it.each([false, true])(
    'blocks unsupported approved wording before application, active=%s',
    async (active) => {
      const { store, job, browsers, engine } = setup();
      store.update(job.id, {
        status: 'ready',
        approved: true,
        description,
        revisions: [
          { id: 'invented', value: 'Invented experience', evidence: 'A source quote', reason: '' },
        ],
        ...(active ? { countedSubmissionDay: store.dayKey() } : {}),
      });
      if (active) store.setConfig('activeApplication', job.id);
      engine.start('apply');
      await finish(engine);
      expect(store.job(job.id).status).toBe(active ? 'needs_input' : 'failed');
      expect(store.job(job.id).approved).toBe(false);
      expect(store.job(job.id).note).toContain(
        active ? 'Inspect this active application manually' : 'Regenerate',
      );
      expect(browsers.navigate).not.toHaveBeenCalled();
      expect(browsers.act).not.toHaveBeenCalled();
      if (active) expect(store.config('activeApplication')).toBe(job.id);
    },
  );
  it('waits for a description to settle while employer content hydrates', async () => {
    const { store, job, browsers, page, engine } = setup();
    const introduction = 'Our engineers design and maintain systems for customers. '.repeat(12);
    browsers.snapshot.mockResolvedValueOnce({
      ...page,
      jobContent: {
        title: job.title,
        company: job.company,
        candidates: [{ text: introduction, method: 'JobPosting metadata' }],
      },
    });
    engine.start('refresh');
    await finish(engine);
    expect(browsers.snapshot.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(store.job(job.id).description).toBe(description);
  });
  it('rejects missing descriptions before generating any documents', async () => {
    const { store, job, model, documents, engine } = setup();
    engine.start('prepare');
    await finish(engine);
    expect(store.job(job.id).status).toBe('failed');
    expect(store.job(job.id).note).toContain('description');
    expect(model.tailor).not.toHaveBeenCalled();
    expect(documents.render).not.toHaveBeenCalled();
  });
  it('rejects old approved documents with missing descriptions before browser actions', async () => {
    const { store, job, browsers, engine } = setup();
    store.update(job.id, { status: 'ready', approved: true });
    engine.start('apply');
    await finish(engine);
    expect(store.job(job.id).status).toBe('failed');
    expect(store.job(job.id).approved).toBe(false);
    expect(browsers.navigate).not.toHaveBeenCalled();
    expect(browsers.act).not.toHaveBeenCalled();
    expect(store.submissionCount()).toBe(0);
  });
  it('refreshes existing jobs without a model and invalidates old document approval', async () => {
    const { store, job, model, engine } = setup();
    store.update(job.id, { status: 'review', artifactDir: 'old-documents', approved: true });
    engine.start('refresh');
    await finish(engine);
    expect(store.job(job.id)).toMatchObject({
      description,
      status: 'discovered',
      approved: false,
      artifactDir: '',
      revisions: [],
      descriptionSource: { url: job.url, method: 'Description section' },
    });
    expect(model.health).not.toHaveBeenCalled();
    expect(model.generate).not.toHaveBeenCalled();
    expect(model.tailor).not.toHaveBeenCalled();
    expect(store.jobs()).toHaveLength(1);
  });
  it('does not replace an active application or retry an uncertain submission', async () => {
    const { store, job, browsers, engine } = setup();
    store.update(job.id, { status: 'ready', approved: true });
    store.setConfig('activeApplication', job.id);
    engine.start('refresh', job.id);
    await finish(engine);
    expect(browsers.navigate).not.toHaveBeenCalled();
    expect(store.job(job.id).approved).toBe(true);
    store.setConfig('activeApplication', '');
    store.update(job.id, { status: 'uncertain', countedSubmissionDay: store.dayKey() });
    engine.start('refresh');
    await finish(engine);
    expect(browsers.navigate).not.toHaveBeenCalled();
    expect(store.job(job.id).status).toBe('uncertain');
  });
  it('continues the refresh queue when an employer has no usable description', async () => {
    const { store, job, browsers, page, engine } = setup();
    const second = store.add({
      title: 'Engineer',
      company: 'Other',
      url: 'https://employer.example/jobs/99',
      description: job.description,
    });
    browsers.snapshot.mockImplementation(async () =>
      store.job(second.id).note ? page : { ...page, jobContent: undefined },
    );
    engine.start('refresh');
    await finish(engine);
    expect(store.job(second.id).note).toContain('could not be captured');
    expect(store.job(job.id).description).toBe(description);
  });
});
