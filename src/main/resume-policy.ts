import { createHash } from 'node:crypto';
import type { ResumeField, Revision } from '../shared/contracts';

// This catalog is trusted application data, never model output or employer text.
// Bind alternatives to the exact source so an edited source cannot reuse stale claims.
export function resumeOptions(field: ResumeField) {
  return [
    { value: field.source, focus: 'Original wording' },
    ...(field.wording?.source === field.source ? field.wording.alternatives : []),
  ];
}

const scopeQualifiers = [
  'a portion of',
  'contributed',
  'supported',
  'assisted',
  'collaborating',
  'not',
  'never',
  'without',
  'planned',
  'proposed',
];
export function sourceHash(source: string): string {
  return createHash('sha256').update(source).digest('hex');
}

/** Fresh wording is an extractive shortening: original word order and wording stay intact. */
export function generatedWordingSupported(field: ResumeField, value: string): boolean {
  if (!value.trim() || value.length > field.maxChars || /[\\{}]/.test(value)) return false;
  const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const sourceWords = words(field.source);
  const candidateWords = words(value);
  if (candidateWords.length < 3) return false;
  let sourceIndex = 0;
  for (const word of candidateWords) {
    while (sourceIndex < sourceWords.length && sourceWords[sourceIndex] !== word) sourceIndex++;
    if (sourceIndex === sourceWords.length) return false;
    sourceIndex++;
  }
  return true;
}
export function validateRevisions(revisions: Revision[], fields: ResumeField[]): Revision[] {
  if (
    revisions.length !== fields.length ||
    new Set(revisions.map((r) => r.id)).size !== fields.length
  )
    throw new Error('Model omitted or duplicated resume fields');
  for (const field of fields) {
    const revision = revisions.find((r) => r.id === field.id);
    validateRevision(field, revision);
  }
  return revisions;
}

function validateRevision(field: ResumeField, revision: Revision | undefined): void {
  if (!revision?.value.trim() || revision.value.length > field.maxChars)
    throw new Error(`Invalid length for ${field.id}: maximum ${field.maxChars} characters`);
  if (revision.evidence.length < 15 || !field.source.includes(revision.evidence))
    throw new Error(`Unsupported evidence for ${field.id}`);
  if (/[\\{}]/.test(revision.value)) throw new Error(`Markup is not permitted in ${field.id}`);
  for (const phrase of scopeQualifiers.filter((p) => field.source.toLowerCase().includes(p)))
    if (!revision.value.toLowerCase().includes(phrase))
      throw new Error(`Preserve the factual scope qualifier "${phrase}" in ${field.id}`);
  const numbers = revision.value.match(/\b\d+(?:\.\d+)?%?\b/g) ?? [];
  const sourceNumbers = new Set(field.source.match(/\b\d+(?:\.\d+)?%?\b/g) ?? []);
  if (numbers.some((n) => !sourceNumbers.has(n)))
    throw new Error(`New numerical claim in ${field.id}`);
  if (
    !resumeOptions(field).some((option) => option.value === revision.value) &&
    !(
      revision.generatedFromSourceHash === sourceHash(field.source) &&
      generatedWordingSupported(field, revision.value)
    )
  )
    throw new Error(
      `Unsupported wording in ${field.id}. Regenerate this resume using source-grounded wording before approval or application.`,
    );
}
