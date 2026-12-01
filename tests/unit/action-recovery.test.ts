import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import type { EmployerAccount } from '../../src/main/accounts/service';
import { type JournalRecord, reconcileAction } from '../../src/main/action-recovery';
import { Store } from '../../src/main/store';

const recorded: JournalRecord = {
  id: 'action',
  jobId: 'job',
  observationRevision: '7',
  targetId: 'submit',
  operation: 'click',
  commitment: 1,
  state: 'recorded',
};
const binding = {
  jobId: 'job',
  session: 'application',
  revision: 7,
  targetId: 'submit',
  operation: 'click',
};
it('cancels a provably undispatched registration without forgetting the action', async () => {
  const store = new Store(':memory:', 'Candidate');
  const job = store.add({
    title: 'Engineer',
    company: 'Employer',
    url: 'https://example.com/job',
    description: 'Build reliable software with the engineering team.',
  });
  const origin = 'https://example.com';
  const recipient = 'candidate@example.net';
  const account: EmployerAccount = {
    id: 'account',
    origin,
    recipient,
    state: 'registration_dispatched',
    credentialKey: `employer:${createHash('sha256').update(`${origin}\0${recipient}`).digest('hex')}`,
    revision: 1,
    createdAt: 1,
    updatedAt: 2,
    registrationActionId: 'action',
    senderIdentities: [],
    verificationOrigins: [origin],
    consumedMessageIds: [],
  };
  try {
    await store.insertIfAbsent(account);
    store.recordBrowserAction({ ...recorded, jobId: job.id, commitment: true });
    expect(store.reconcileBrowserAction(job.id, { actionId: 'action', state: 'absent' }).kind).toBe(
      'cancelled-before-dispatch',
    );
    expect(await store.find(origin, recipient)).toMatchObject({ state: 'prepared', revision: 2 });
    expect(store.browserActions(job.id)).toMatchObject([{ id: 'action', state: 'cancelled' }]);
  } finally {
    store.close();
  }
});
it('blocks discovery navigation until the unresolved effect is explicitly resolved', () => {
  const store = new Store(':memory:', 'Candidate');
  try {
    const effect = store.reserveDiscoveryEffect('https://example.com/job', '7', 'apply');
    store.discoveryEffectState(effect.id, 'dispatched');
    expect(() => store.requireResolvedDiscovery()).toThrow('outstanding discovery');
    store.discoveryEffectState(effect.id, 'resolved');
    expect(() => store.requireResolvedDiscovery()).not.toThrow();
    expect(store.discoveryEffects()).toHaveLength(1);
  } finally {
    store.close();
  }
});
it('reconciles each durable boundary without authorizing replay or claiming employer acceptance', () => {
  expect(reconcileAction(recorded, { actionId: 'action', state: 'absent' }).kind).toBe(
    'cancelled-before-dispatch',
  );
  for (const state of ['dispatched', 'uncertain', 'completed'] as const)
    expect(
      reconcileAction({ ...recorded, state }, { actionId: 'action', state: 'absent' }).kind,
    ).toBe('uncertain-after-possible-dispatch');
  expect(reconcileAction(recorded, { actionId: 'action', state: 'claimed', binding }).kind).toBe(
    'uncertain-after-possible-dispatch',
  );
  expect(reconcileAction(recorded, { actionId: 'action', state: 'completed', binding }).kind).toBe(
    'completed',
  );
  expect(reconcileAction(recorded, { actionId: 'other', state: 'completed', binding }).kind).toBe(
    'uncertain-after-possible-dispatch',
  );
  for (const changed of [
    { ...binding, jobId: 'other' },
    { ...binding, session: 'discovery' },
    { ...binding, revision: 8 },
    { ...binding, targetId: 'other' },
    { ...binding, operation: 'type' },
  ])
    expect(
      reconcileAction(recorded, { actionId: 'action', state: 'completed', binding: changed }).kind,
    ).toBe('uncertain-after-possible-dispatch');
  expect(reconcileAction(recorded, { actionId: 'action', state: 'legacy' }).kind).toBe(
    'uncertain-after-possible-dispatch',
  );
});

it('rolls back submission intent when reserving the action fails', () => {
  const store = new Store(':memory:', 'Candidate');
  try {
    const job = store.add({
      title: 'Engineer',
      company: 'Employer',
      url: 'https://example.com/job',
      description: 'Build reliable software with the engineering team.',
    });
    store.update(job.id, { status: 'applying', approved: true });
    const action = { ...recorded, jobId: job.id, commitment: true };
    store.recordBrowserAction(action);
    expect(() => store.reserveBrowserAction(action, 20)).toThrow();
    expect(store.job(job.id).status).toBe('applying');
    expect(store.submissionCount()).toBe(0);
    store.reserveBrowserAction({ ...action, id: 'second' }, 20);
    expect(store.job(job.id).status).toBe('submission_pending');
    expect(store.submissionCount()).toBe(1);
    expect(store.browserActions(job.id)).toHaveLength(2);
  } finally {
    store.close();
  }
});
