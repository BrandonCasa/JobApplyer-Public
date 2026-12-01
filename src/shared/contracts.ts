import { z } from 'zod';
import { settingLimits } from './setting-limits';

export const sessionSchema = z.enum(['discovery', 'application', 'mail']);
export type SessionName = z.infer<typeof sessionSchema>;
export const DEFAULT_MODEL = 'qwen3:14b-q4_K_M';
export const providerSchema = z.enum([
  'ollama',
  'openai',
  'anthropic',
  'gemini',
  'openrouter',
  'compatible',
]);
export const secretNameSchema = z.enum([
  'jev',
  'openai',
  'anthropic',
  'gemini',
  'openrouter',
  'compatible',
  'gmail_client_secret',
  'gmail_oauth',
  'outlook_oauth',
]);
export type SecretName = z.infer<typeof secretNameSchema>;
export const settingsSchema = z.object({
  generationProvider: providerSchema.default('ollama'),
  model: z.string().min(1).max(120).default(DEFAULT_MODEL),
  inferenceEndpoint: z.string().url().max(500).default('https://api.openai.com/v1'),
  jevModel: z.string().min(1).max(120).default('jev-latest'),
  gmailClientId: z.string().max(300).default(''),
  outlookClientId: z.string().max(300).default(''),
  verificationMailbox: z.enum(['none', 'gmail', 'outlook']).default('none'),
  applicationPreferences: z
    .record(z.string().min(1).max(500), z.string().min(1).max(1000))
    .default({}),
  ollamaHost: z
    .string()
    .url()
    .refine((s) => {
      const u = new URL(s);
      return ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) && u.protocol === 'http:';
    }, 'Ollama must use local HTTP')
    .default('http://127.0.0.1:11434'),
  search: z.string().max(200).default(''),
  location: z.string().max(200).default(''),
  batchSize: z
    .number()
    .int()
    .min(settingLimits.batchSize.min)
    .max(settingLimits.batchSize.max)
    .default(settingLimits.batchSize.default),
  dailyLimit: z
    .number()
    .int()
    .min(settingLimits.dailyLimit.min)
    .max(settingLimits.dailyLimit.max)
    .default(settingLimits.dailyLimit.default),
  navigationDelayMs: z
    .number()
    .int()
    .min(settingLimits.navigationDelayMs.min)
    .max(settingLimits.navigationDelayMs.max)
    .default(settingLimits.navigationDelayMs.default),
  actionDelayMs: z
    .number()
    .int()
    .min(settingLimits.actionDelayMs.min)
    .max(settingLimits.actionDelayMs.max)
    .default(settingLimits.actionDelayMs.default),
  autoSubmit: z.boolean().default(true),
  pythonPath: z.string().max(1000).default(''),
  tectonicPath: z.string().max(1000).default(''),
});
export type Settings = z.infer<typeof settingsSchema>;
export const statusSchema = z.enum([
  'discovered',
  'generating',
  'review',
  'ready',
  'applying',
  'needs_input',
  'submission_pending',
  'submitted',
  'uncertain',
  'failed',
  'skipped',
]);
export type JobStatus = z.infer<typeof statusSchema>;
export const jobInputSchema = z.object({
  title: z.string().min(1).max(300),
  company: z.string().min(1).max(300),
  url: z.string().url().max(2000),
  description: z.string().min(40).max(40000),
});
export type JobInput = z.infer<typeof jobInputSchema>;
export interface ResumeField {
  id: string;
  label: string;
  source: string;
  maxChars: number;
  wording?: {
    source: string;
    alternatives: { value: string; focus: string }[];
  };
}
export interface Revision {
  id: string;
  value: string;
  evidence: string;
  reason: string;
  generatedFromSourceHash?: string;
}
export interface Job extends JobInput {
  descriptionSource?: { url: string; method: string; capturedAt: string };
  countedSubmissionDay?: string;
  pendingAnswer?: {
    skippable?: boolean;
    kind?: 'fill' | 'select' | 'check';
    question: string;
    value: string;
    evidence: string;
    reason: string;
    scope?: string;
    context?: string;
  };
  id: string;
  status: JobStatus;
  createdAt: string;
  updatedAt: string;
  note: string;
  revisions: Revision[];
  artifactDir: string;
  approved: boolean;
  submittedAt: string | null;
  actionCount: number;
  lastUrl: string;
  answers: Record<string, string>;
  skippedQuestions?: string[];
}
export interface EventRecord {
  id: number;
  at: string;
  jobId: string | null;
  level: string;
  message: string;
}
export interface Snapshot {
  pendingDiscoveryEffects?: { id: string; url: string }[];
  linkedInSession: boolean;
  jobs: Job[];
  events: EventRecord[];
  settings: Settings;
  configuredSecrets?: SecretName[];
  availableModels?: string[];
  knowledge: string;
  running: boolean;
  phase: string;
  diagnostics: string[];
  submissionUsage: { confirmed: number; reserved: number };
}
export interface Control {
  rect?: { x: number; y: number; width: number; height: number };
  documentRect?: { x: number; y: number; width: number; height: number };
  visible?: boolean;
  occluded?: boolean;
  focused?: boolean;
  draggable?: boolean;
  invalid?: boolean;
  selectedText?: string;
  formIndex?: number;
  files?: string[];
  linkedInJobId?: string;
  role?: string;
  formAction?: string;
  formMethod?: string;
  name?: string;
  checked?: boolean;
  disabled?: boolean;
  id: string;
  frame: number;
  tag: string;
  type: string;
  label: string;
  question?: string;
  contentEditable?: boolean;
  value: string;
  required: boolean;
  options: string[];
  optionDetails?: { value: string; text: string }[];
  href: string;
  maxLength: number;
  minLength?: number;
  pattern?: string;
}
export interface PageSnapshot {
  revision?: string | number;
  tabs?: { id: string; url: string; title: string; active: boolean }[];
  viewport?: { width: number; height: number; scrollX: number; scrollY: number };
  scrollBounds?: { canUp: boolean; canDown: boolean };
  completeness?: { complete: boolean; reason?: string };
  loading?: boolean;
  jobContent?: JobContent;
  questionContextFingerprint?: string;
  url: string;
  title: string;
  text: string;
  controls: Control[];
  blocked: string | null;
  fingerprint: string;
}
export interface JobContent {
  title: string;
  company: string;
  candidates: { text: string; method: string }[];
  overviewUrl?: string;
}
export const actionSchema = z.object({
  kind: z.enum([
    'fill',
    'fill_credential',
    'select',
    'check',
    'click',
    'double_click',
    'hover',
    'focus',
    'drag',
    'navigate',
    'upload_resume',
    'upload_cover',
    'scroll',
    'history_back',
    'history_forward',
    'key',
    'switch_tab',
    'wait',
    'ask',
    'done',
  ]),
  controlId: z.string().max(1000),
  value: z.string().max(3000),
  reason: z.string().max(600),
  evidence: z.string().max(1500),
});
export type BrowserAction = z.infer<typeof actionSchema>;
export const commandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('resolve_discovery'), id: z.string().uuid() }),
  z.object({ type: z.literal('settings'), settings: settingsSchema }),
  z.object({ type: z.literal('secret'), name: secretNameSchema, value: z.string().max(1000) }),
  z.object({ type: z.literal('models') }),
  z.object({
    type: z.literal('mailbox'),
    provider: z.enum(['gmail', 'outlook']),
    action: z.enum(['connect', 'disconnect']),
  }),
  z.object({ type: z.literal('knowledge'), text: z.string().min(20).max(40000) }),
  z.object({ type: z.literal('add'), job: jobInputSchema }),
  z.object({
    type: z.literal('run'),
    mode: z.enum(['discover', 'prepare', 'apply', 'batch', 'refresh']),
  }),
  z.object({ type: z.literal('stop') }),
  z.object({
    type: z.literal('job'),
    id: z.string().uuid(),
    action: z.enum([
      'approve',
      'apply',
      'retry',
      'skip',
      'resume',
      'resume_and_apply',
      'confirm_submitted',
      'confirm_not_submitted',
      'confirm_not_submitted_and_resume',
      'inspect',
      'refresh_description',
    ]),
  }),
  z.object({
    type: z.literal('skip_answer'),
    id: z.string().uuid(),
    question: z.string().min(1).max(1000),
  }),
  z.object({
    type: z.literal('answer'),
    id: z.string().uuid(),
    question: z.string().min(1).max(1000),
    answer: z.string().min(1).max(3000),
    resume: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('browser'),
    session: sessionSchema,
    action: z.enum(['show', 'hide', 'login', 'external_mail']),
  }),
  z.object({
    type: z.literal('artifact'),
    id: z.string().uuid(),
    kind: z.enum(['resume', 'cover', 'folder', 'tex']),
  }),
  z.object({ type: z.literal('diagnostics') }),
]);
export type Command = z.infer<typeof commandSchema>;
export interface Api {
  snapshot(): Promise<Snapshot>;
  command(command: Command): Promise<Snapshot>;
  preview(session: SessionName): Promise<string | null>;
  subscribe(callback: (state: Snapshot) => void): () => void;
}
