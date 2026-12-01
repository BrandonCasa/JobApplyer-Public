import { describe, expect, it, vi } from 'vitest';
import type { Documents } from '../../src/main/documents';
import type { Engine } from '../../src/main/engine';
import type { PydollBrowsers } from '../../src/main/pydoll-browsers';
import { Store } from '../../src/main/store';
import { TransitionService } from '../../src/main/transition-service';

function setup() {
  const store = new Store(':memory:', 'Source-backed candidate facts');
  const add = (company: string) => {
    const job = store.add({
      title: 'Software Engineer',
      company,
      url: `https://${company.toLowerCase()}.example/jobs/engineer`,
      description: 'Build reliable backend software and collaborate with the engineering team.',
    });
    store.update(job.id, { status: 'ready', approved: true });
    return job;
  };
  const first = add('First');
  const second = add('Second');
  const start = vi.fn();
  const service = new TransitionService(
    store,
    {} as PydollBrowsers,
    {} as Documents,
    { start } as unknown as Engine,
  );
  return { store, first, second, start, service };
}

describe('job-specific application start', () => {
  it('refuses all resume entry points while an action is unresolved', async () => {
    const { store, first, service, start } = setup();
    try {
      store.update(first.id, { status: 'needs_input' });
      store.recordBrowserAction({
        id: 'outstanding',
        jobId: first.id,
        observationRevision: '1',
        targetId: 'next',
        operation: 'click',
        commitment: false,
      });
      for (const action of ['resume', 'resume_and_apply', 'apply', 'retry'] as const)
        await expect(service.job({ type: 'job', id: first.id, action })).rejects.toThrow();
      expect(start).not.toHaveBeenCalled();
      expect(store.browserActions(first.id)[0]?.state).toBe('recorded');
    } finally {
      store.close();
    }
  });
  it('starts only the selected approved job', async () => {
    const { store, first, second, start, service } = setup();
    try {
      await service.job({ type: 'job', id: second.id, action: 'apply' });
      expect(start).toHaveBeenCalledExactlyOnceWith('apply', second.id);
      expect(store.job(first.id).status).toBe('ready');
    } finally {
      store.close();
    }
  });

  it('refuses an unapproved job or a different paused application', async () => {
    const { store, first, second, start, service } = setup();
    try {
      store.update(second.id, { approved: false });
      await expect(service.job({ type: 'job', id: second.id, action: 'apply' })).rejects.toThrow(
        'approved',
      );
      store.update(second.id, { approved: true });
      store.update(first.id, { status: 'uncertain' });
      await expect(service.job({ type: 'job', id: second.id, action: 'apply' })).rejects.toThrow(
        'paused',
      );
      expect(start).not.toHaveBeenCalled();
    } finally {
      store.close();
    }
  });
});
