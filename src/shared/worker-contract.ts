import { z } from 'zod';

export const WORKER_VERSION = 2;
const id = z.string().min(1).max(1000);
const optionalText = z
  .string()
  .nullish()
  .transform((value) => value ?? undefined);
const rect = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });
const tab = z.object({ id, url: z.string(), title: z.string(), active: z.boolean() });
// Observation extension fields are ignored; all fields used for authorization are validated.
const element = z.object({
  id,
  tag: z.string(),
  label: z.string(),
  frameId: z.string().optional(),
  type: z.string().optional(),
  role: z.string().nullable().optional(),
  question: z.string().optional(),
  contentEditable: z.boolean().optional(),
  name: z.string().nullable().optional(),
  value: z.string().nullable().optional(),
  checked: z.boolean().nullable().optional(),
  required: z.boolean(),
  disabled: z.boolean(),
  href: z.string().nullable().optional(),
  options: z
    .array(z.object({ value: z.string(), text: z.string() }))
    .nullable()
    .optional(),
  rect,
  documentRect: rect,
  visible: z.boolean(),
  inViewport: z.boolean(),
  occluded: z.boolean(),
  focused: z.boolean().optional(),
  draggable: z.boolean().optional(),
  maxLength: z.number().optional(),
  minLength: z.number().optional(),
  pattern: z.string().optional(),
  invalid: z.boolean().optional(),
  selectedText: optionalText,
  formIndex: z.number().optional(),
  formAction: optionalText,
  formMethod: optionalText,
  files: z
    .array(z.string())
    .nullish()
    .transform((value) => value ?? undefined),
  linkedInJobId: optionalText,
});
export const observationIdentityFields = ['elements', 'tabs'] as const;
const observationShape = z.object({
  revision: z.number().int().positive(),
  fingerprint: id,
  url: z.string(),
  title: z.string(),
  pageText: z.string(),
  elements: z.array(element),
  viewport: z.object({
    width: z.number(),
    height: z.number(),
    scrollX: z.number(),
    scrollY: z.number(),
  }),
  scrollBounds: z.object({ canUp: z.boolean(), canDown: z.boolean() }),
  frames: z.array(z.object({ id: z.string(), accessible: z.boolean() })),
  completeness: z.object({
    topDocument: z.boolean(),
    nestedFrames: z.boolean(),
    shadowRoots: z.boolean(),
    note: z.string().optional(),
  }),
  jobContent: z
    .object({
      title: z.string(),
      company: z.string(),
      candidates: z.array(z.object({ text: z.string(), method: z.string() })),
      overviewUrl: z.string().nullable().optional(),
    })
    .optional(),
  tabs: z.array(tab),
});
export const observationSchema = observationShape.superRefine((value, context) => {
  for (const field of observationIdentityFields) {
    const ids = value[field].map((entry) => entry.id);
    if (new Set(ids).size !== ids.length)
      context.addIssue({
        code: 'custom',
        path: [field],
        message: 'Duplicate observation identity',
      });
  }
});
export type WorkerObservation = z.infer<typeof observationSchema>;
const empty = z.strictObject({});
const actionResult = z.strictObject({ actionId: id, observation: observationSchema });
const actionBinding = {
  jobId: id,
  actionId: id,
  revision: z.number().int().positive(),
};
export const payloadSchemas = {
  hello: empty,
  reconcile: z.strictObject({ actionId: id }),
  start: z.strictObject({
    profileDir: id,
    browserPath: id.optional(),
    timezone: z.string().optional(),
    headless: z.boolean(),
    session: z.enum(['application', 'discovery', 'mail']).optional(),
  }),
  navigate: z.strictObject({ url: id }),
  navigate_effect: z.strictObject({ ...actionBinding, url: id, targetId: id }),
  snapshot: empty,
  act: z.strictObject({
    ...actionBinding,
    targetId: id,
    operation: z.enum([
      'type',
      'click',
      'double_click',
      'select',
      'check',
      'upload',
      'hover',
      'drag',
      'navigate',
    ]),
    value: z.union([z.string(), z.boolean()]).optional(),
    destinationId: id.optional(),
    exact: z.boolean().optional(),
  }),
  key: z.strictObject({
    ...actionBinding,
    targetId: z.string().optional(),
    key: z.enum(['Tab', 'Escape', 'Enter']),
  }),
  scroll: z.strictObject({
    direction: z.enum(['up', 'down']),
    distance: z.number().int().min(1).max(5000),
  }),
  screenshot: empty,
  show: z.strictObject({ visible: z.boolean() }),
  tabs: empty,
  switch_tab: z.strictObject({ tabId: id }),
  open_tab: z.strictObject({ url: id }),
  history: z.strictObject({ direction: z.enum(['back', 'forward']) }),
  close: empty,
  cancel: z.strictObject({ requestId: id }),
} as const;
export const resultSchemas = {
  hello: z.strictObject({
    protocolVersion: z.literal(WORKER_VERSION),
    ledgerVersion: z.literal(2),
  }),
  reconcile: z.object({
    actionId: id,
    state: z.enum(['absent', 'legacy', 'claimed', 'completed']),
    binding: z
      .object({
        jobId: id,
        session: id,
        revision: z.number().int(),
        targetId: z.string(),
        operation: id,
      })
      .optional(),
  }),
  start: z.strictObject({ started: z.literal(true), humanized: z.literal(true) }),
  navigate: observationSchema,
  navigate_effect: actionResult,
  snapshot: observationSchema,
  act: actionResult,
  key: actionResult,
  scroll: observationSchema,
  screenshot: z.strictObject({ base64: z.string().min(1) }),
  show: z.strictObject({ visible: z.boolean() }),
  tabs: z.array(tab),
  switch_tab: observationSchema,
  open_tab: observationSchema,
  history: observationSchema,
  close: z.strictObject({ closed: z.literal(true) }),
  cancel: z.strictObject({ cancelled: z.boolean() }),
} as const;
export type WorkerCommand = keyof typeof payloadSchemas;
export const replySchema = z.discriminatedUnion('ok', [
  z.strictObject({
    version: z.literal(WORKER_VERSION),
    id: id,
    ok: z.literal(true),
    result: z.unknown(),
  }),
  z.strictObject({
    version: z.literal(WORKER_VERSION),
    id: id.nullable(),
    ok: z.literal(false),
    error: z.strictObject({ code: id, message: z.string() }),
  }),
]);
export const requestSchema = z.strictObject({
  version: z.literal(WORKER_VERSION),
  id,
  command: z.keyof(z.object(payloadSchemas)),
  payload: z.record(z.string(), z.unknown()),
  timeoutMs: z.number().int().min(100).max(300000).optional(),
});
