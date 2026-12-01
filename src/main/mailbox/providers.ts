import type { MailProviderId, MailTokenVault, OAuthClientConfig } from './oauth';
import { validMailToken } from './oauth';

export interface MailMessage {
  id: string;
  provider: MailProviderId;
  sender: string;
  recipients: string[];
  receivedAt: number;
  subject: string;
  text: string;
  links: string[];
}

export interface MailboxProvider {
  readonly id: MailProviderId;
  listRecent(since: number, signal?: AbortSignal): Promise<MailMessage[]>;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Malformed mailbox response');
  return value as Record<string, unknown>;
}

function string(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function linksFromHtml(html: string): string[] {
  const links: string[] = [];
  for (const match of html.matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi)) {
    const value = match[1]?.replaceAll('&amp;', '&');
    if (value) links.push(value);
  }
  return links;
}

function linksFromText(text: string): string[] {
  return [...text.matchAll(/https:\/\/[^\s<>"']+/gi)].map((match) =>
    (match[0] ?? '').replace(/[),.;]+$/, ''),
  );
}

function flattenGmailPart(part: unknown): { text: string[]; links: string[] } {
  const source = record(part);
  const mime = string(source.mimeType);
  const body = source.body ? record(source.body) : {};
  const data = string(body.data);
  const decoded = data ? Buffer.from(data, 'base64url').toString('utf8') : '';
  const parts = list(source.parts).map(flattenGmailPart);
  const plain = mime === 'text/plain' && decoded ? [decoded] : [];
  const html = mime === 'text/html' && decoded ? [decoded.replace(/<[^>]+>/g, ' ')] : [];
  return {
    text: [...plain, ...html, ...parts.flatMap((item) => item.text)],
    links: [
      ...(mime === 'text/html' ? linksFromHtml(decoded) : linksFromText(decoded)),
      ...parts.flatMap((item) => item.links),
    ],
  };
}

async function requestJson(
  url: string,
  token: string,
  transport: typeof fetch,
  signal?: AbortSignal,
  extraHeaders: Record<string, string> = {},
): Promise<Record<string, unknown>> {
  const response = await transport(url, {
    headers: { authorization: `Bearer ${token}`, ...extraHeaders },
    redirect: 'error',
    signal,
  });
  if (!response.ok) throw new Error(`Mailbox request failed (${response.status})`);
  return record(await response.json());
}

abstract class BaseMailbox implements MailboxProvider {
  abstract readonly id: MailProviderId;
  constructor(
    protected readonly config: OAuthClientConfig,
    protected readonly vault: MailTokenVault,
    protected readonly transport: typeof fetch = fetch,
  ) {}
  protected token(signal?: AbortSignal): Promise<string> {
    return validMailToken(this.id, this.config, this.vault, this.transport, signal);
  }
  abstract listRecent(since: number, signal?: AbortSignal): Promise<MailMessage[]>;
}

export class GmailMailbox extends BaseMailbox {
  readonly id = 'gmail' as const;

  async listRecent(since: number, signal?: AbortSignal): Promise<MailMessage[]> {
    const token = await this.token(signal);
    const query = new URL('https://gmail.googleapis.com/gmail/v1/users/me/messages');
    query.searchParams.set('q', `after:${Math.floor(since / 1000)}`);
    query.searchParams.set('maxResults', '50');
    const messages: MailMessage[] = [];
    let more = false;
    for (let pageNumber = 0; pageNumber < 5; pageNumber++) {
      const index = await requestJson(query.toString(), token, this.transport, signal);
      for (const entry of list(index.messages)) {
        const id = string(record(entry).id);
        if (!id) continue;
        const detail = new URL(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}`,
        );
        detail.searchParams.set('format', 'full');
        const message = await requestJson(detail.toString(), token, this.transport, signal);
        const parsed = gmailMessage(id, message, since);
        if (parsed) messages.push(parsed);
      }
      const nextPageToken = string(index.nextPageToken);
      more = !!nextPageToken;
      if (!more) break;
      query.searchParams.set('pageToken', nextPageToken);
    }
    if (more) throw new Error('Mailbox search exceeded its page limit');
    return messages;
  }
}

function graphAddress(value: unknown): string {
  if (!value) return '';
  const source = record(value);
  return string(record(source.emailAddress).address);
}

export class OutlookMailbox extends BaseMailbox {
  readonly id = 'outlook' as const;

  async listRecent(since: number, signal?: AbortSignal): Promise<MailMessage[]> {
    const token = await this.token(signal);
    const query = new URL('https://graph.microsoft.com/v1.0/me/messages');
    query.searchParams.set('$filter', `receivedDateTime ge ${new Date(since).toISOString()}`);
    query.searchParams.set('$orderby', 'receivedDateTime desc');
    query.searchParams.set('$top', '50');
    query.searchParams.set(
      '$select',
      'id,receivedDateTime,subject,from,toRecipients,body,internetMessageId',
    );
    const messages: MailMessage[] = [];
    let pageUrl = query.toString();
    let more = false;
    for (let pageNumber = 0; pageNumber < 5; pageNumber++) {
      const page = await requestJson(pageUrl, token, this.transport, signal, {
        Prefer: 'outlook.body-content-type="text"',
      });
      for (const item of list(page.value)) {
        const message = record(item);
        const id = string(message.id);
        const receivedAt = Date.parse(string(message.receivedDateTime));
        if (!id || !Number.isFinite(receivedAt) || receivedAt < since) continue;
        const body = record(message.body);
        const text = string(body.content).slice(0, 100_000);
        messages.push({
          id,
          provider: this.id,
          sender: graphAddress(message.from),
          recipients: list(message.toRecipients).map(graphAddress),
          receivedAt,
          subject: string(message.subject),
          text,
          links: [...new Set(linksFromText(text))].slice(0, 200),
        });
      }
      const nextLink = string(page['@odata.nextLink']);
      more = !!nextLink;
      if (!more) break;
      const next = new URL(nextLink);
      if (next.protocol !== 'https:' || next.origin !== 'https://graph.microsoft.com')
        throw new Error('Mailbox provider returned an unsafe continuation URL');
      pageUrl = next.toString();
    }
    if (more) throw new Error('Mailbox search exceeded its page limit');
    return messages;
  }
}

function gmailMessage(
  id: string,
  message: Record<string, unknown>,
  since: number,
): MailMessage | undefined {
  const payload = record(message.payload);
  const headers = new Map(
    list(payload.headers).map((item) => {
      const header = record(item);
      return [string(header.name).toLowerCase(), string(header.value)] as const;
    }),
  );
  const body = flattenGmailPart(payload);
  const receivedAt = Number(message.internalDate);
  if (!Number.isFinite(receivedAt) || receivedAt < since) return undefined;
  return {
    id,
    provider: 'gmail',
    sender: headers.get('from') ?? '',
    recipients: (headers.get('to') ?? '').split(',').map((value) => value.trim()),
    receivedAt,
    subject: headers.get('subject') ?? '',
    text: body.text.join('\n').slice(0, 100_000),
    links: [...new Set(body.links)].slice(0, 200),
  };
}
