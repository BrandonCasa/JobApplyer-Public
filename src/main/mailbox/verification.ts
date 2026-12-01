import type { MailboxProvider, MailMessage } from './providers';

export interface VerificationRequest {
  recipient: string;
  requestedAt: number;
  /** Exact sender addresses or their domains, derived from the active registration. */
  senderIdentities: string[];
  /** Exact HTTPS origins authorized for opening a verification link. */
  allowedOrigins: string[];
  usedMessageIds: ReadonlySet<string>;
}

export type VerificationResult =
  | { status: 'waiting' }
  | { status: 'ambiguous'; messageIds: string[] }
  | { status: 'found'; messageId: string; code?: string; link?: string };

function address(value: string): string {
  const angle = /<([^<>]+)>/.exec(value);
  return (angle?.[1] ?? value).trim().toLowerCase();
}

function senderMatches(sender: string, identities: string[]): boolean {
  const email = address(sender);
  const domain = email.split('@')[1];
  if (!domain) return false;
  return identities.some((item) => {
    const expected = item.trim().toLowerCase();
    return expected.includes('@') ? email === expected : domain === expected;
  });
}

function isVerificationText(text: string): boolean {
  return /verif(?:y|ication)|confirm|activate|sign.in|one.time|security code/i.test(text);
}

function validLink(value: string, allowedOrigins: string[]): string | null {
  try {
    const link = new URL(value.replaceAll('&amp;', '&'));
    if (link.protocol !== 'https:' || link.username || link.password) return null;
    return allowedOrigins.some((origin) => {
      try {
        const allowed = new URL(origin);
        return allowed.protocol === 'https:' && allowed.origin === link.origin;
      } catch {
        return false;
      }
    })
      ? link.toString()
      : null;
  } catch {
    return null;
  }
}

function extractCode(message: MailMessage): string | undefined {
  const content = `${message.subject}\n${message.text}`;
  const matches = [
    ...content.matchAll(
      /(?:verification|confirm(?:ation)?|security|one.time|sign.in)?\s*(?:code|pin)\s*(?:is|[:#-])?\s*\b(\d{4,8})\b/gi,
    ),
    ...content.matchAll(/\b(\d{4,8})\b\s*(?:is your|verification|confirmation|security|code)/gi),
  ];
  const codes = new Set(
    matches.map((match) => match[1]).filter((value): value is string => !!value),
  );
  return codes.size === 1 ? [...codes][0] : undefined;
}

/** Returns no private message body; caller journals only the opaque provider message ID. */
export function correlateVerification(
  messages: MailMessage[],
  request: VerificationRequest,
): VerificationResult {
  const recipient = address(request.recipient);
  if (!recipient.includes('@') || !request.senderIdentities.length)
    throw new Error('Verification request requires recipient and sender identity');
  const candidates = messages
    .filter(
      (message) =>
        message.receivedAt >= request.requestedAt - 30_000 &&
        !request.usedMessageIds.has(message.id) &&
        message.recipients.some((item) => address(item) === recipient) &&
        senderMatches(message.sender, request.senderIdentities) &&
        isVerificationText(`${message.subject}\n${message.text}`),
    )
    .map((message) => {
      const code = extractCode(message);
      const links = [
        ...new Set(message.links.map((link) => validLink(link, request.allowedOrigins))),
      ].filter((link): link is string => !!link);
      return { message, code, links };
    })
    .filter(({ code, links }) => !!code || links.length > 0);
  if (!candidates.length) return { status: 'waiting' };
  if (candidates.length !== 1 || (candidates[0]?.links.length ?? 0) > 1)
    return { status: 'ambiguous', messageIds: candidates.map(({ message }) => message.id) };
  const candidate = candidates[0];
  if (!candidate) return { status: 'waiting' };
  return {
    status: 'found',
    messageId: candidate.message.id,
    code: candidate.code,
    link: candidate.links[0],
  };
}

/** Bounded polling. The caller persists `usedMessageIds` after consuming a result. */
export async function waitForVerification(
  mailbox: MailboxProvider,
  request: VerificationRequest,
  options: { signal?: AbortSignal; timeoutMs?: number; initialDelayMs?: number } = {},
): Promise<VerificationResult> {
  const deadline = Date.now() + (options.timeoutMs ?? 300_000);
  let delay = options.initialDelayMs ?? 2_000;
  while (Date.now() < deadline) {
    options.signal?.throwIfAborted();
    const result = correlateVerification(
      await mailbox.listRecent(request.requestedAt - 30_000, options.signal),
      request,
    );
    if (result.status !== 'waiting') return result;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          options.signal?.removeEventListener('abort', abort);
          resolve();
        },
        Math.min(delay, Math.max(0, deadline - Date.now())),
      );
      const abort = () => {
        clearTimeout(timer);
        reject(new Error('Verification wait cancelled'));
      };
      options.signal?.addEventListener('abort', abort, { once: true });
    });
    delay = Math.min(Math.ceil(delay * 1.5), 15_000);
  }
  return { status: 'waiting' };
}
