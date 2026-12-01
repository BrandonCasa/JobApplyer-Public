import { z } from 'zod';
import type { PageSnapshot } from '../shared/contracts';
import { assertNever } from '../shared/job-policy';
import type { resultSchemas } from '../shared/worker-contract';

export const journalState = z.enum([
  'recorded',
  'dispatched',
  'completed',
  'uncertain',
  'cancelled',
  'resolved',
]);
export const journalRecord = z.object({
  id: z.string(),
  jobId: z.string(),
  observationRevision: z.string(),
  targetId: z.string(),
  operation: z.string(),
  commitment: z.number().int().min(0).max(1),
  state: journalState,
});
export type JournalRecord = z.infer<typeof journalRecord>;
export type WorkerEvidence = z.infer<typeof resultSchemas.reconcile>;
export type Recovery =
  | { kind: 'rejected-before-dispatch'; reason: string }
  | { kind: 'cancelled-before-dispatch'; reason: string }
  | { kind: 'completed'; reason: string }
  | { kind: 'uncertain-after-possible-dispatch'; reason: string };

export function workerOperation(operation: string): string {
  if (operation === 'fill' || operation === 'fill_credential') return 'type';
  if (operation === 'upload_resume' || operation === 'upload_cover') return 'upload';
  return operation;
}

/** Completion proves browser input completion, never employer acceptance. */
export function reconcileAction(main: JournalRecord, worker: WorkerEvidence): Recovery {
  const uncertain = (reason: string): Recovery => ({
    kind: 'uncertain-after-possible-dispatch',
    reason,
  });
  if (worker.actionId !== main.id) return uncertain('Action identity mismatch');
  if (worker.state === 'legacy') return uncertain('Legacy worker evidence has no binding');
  if (worker.state === 'absent')
    return main.state === 'recorded'
      ? {
          kind: 'cancelled-before-dispatch',
          reason: 'Main reservation never reached dispatch; worker has no claim',
        }
      : uncertain('Missing worker evidence cannot disprove dispatch');
  const binding = worker.binding;
  if (
    !binding ||
    binding.jobId !== main.jobId ||
    binding.session !== 'application' ||
    String(binding.revision) !== main.observationRevision ||
    binding.targetId !== main.targetId ||
    binding.operation !== workerOperation(main.operation)
  )
    return uncertain('Journal binding mismatch');
  switch (worker.state) {
    case 'claimed':
      return uncertain('Worker claimed action without durable completion');
    case 'completed':
      return { kind: 'completed', reason: 'Worker durably completed browser interaction' };
    default:
      return assertNever(worker.state);
  }
}

export function journalRevision(page: Pick<PageSnapshot, 'revision' | 'fingerprint'>): string {
  return String(page.revision ?? page.fingerprint);
}
