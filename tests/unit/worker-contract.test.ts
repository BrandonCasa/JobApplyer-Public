import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { z } from 'zod';
import {
  payloadSchemas,
  replySchema,
  requestSchema,
  resultSchemas,
} from '../../src/shared/worker-contract';

it('enforces the shared positive and negative wire fixtures', () => {
  const fixtures = z
    .array(z.object({ name: z.string(), request: z.unknown(), valid: z.boolean() }))
    .parse(JSON.parse(readFileSync('tests/fixtures/worker-contract.json', 'utf8')));
  for (const fixture of fixtures) {
    const envelope = requestSchema.safeParse(fixture.request);
    const valid =
      envelope.success &&
      payloadSchemas[envelope.data.command].safeParse(envelope.data.payload).success;
    expect(valid, fixture.name).toBe(fixture.valid);
  }
});
it('rejects malformed replies and command/result mismatches', () => {
  for (const value of [
    null,
    {},
    { version: 1, id: 'id', ok: true, result: {} },
    { version: 2, id: 'id', ok: false },
    { version: 2, id: 'id', ok: false, error: { code: 'bad' } },
  ])
    expect(replySchema.safeParse(value).success).toBe(false);
  expect(resultSchemas.hello.safeParse({ started: true, humanized: true }).success).toBe(false);
  expect(resultSchemas.snapshot.safeParse({ revision: 1, elements: [] }).success).toBe(false);
  expect(resultSchemas.cancel.safeParse({ cancelled: 'yes' }).success).toBe(false);
});

it('shares successful-result and observation conformance fixtures with Python', () => {
  const fixtures = z
    .array(
      z.object({
        name: z.string(),
        command: z.enum(['hello', 'snapshot', 'cancel']),
        result: z.unknown(),
        valid: z.boolean(),
      }),
    )
    .parse(JSON.parse(readFileSync('tests/fixtures/worker-results.json', 'utf8')));
  for (const fixture of fixtures)
    expect(resultSchemas[fixture.command].safeParse(fixture.result).success, fixture.name).toBe(
      fixture.valid,
    );
});
