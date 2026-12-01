import type { MailProviderId, MailToken, MailTokenVault } from './mailbox/oauth';
import type { SecretVault } from './secret-vault';

export class EncryptedMailTokenVault implements MailTokenVault {
  constructor(private readonly secrets: SecretVault) {}
  private key(provider: MailProviderId) {
    return provider === 'gmail' ? ('gmail_oauth' as const) : ('outlook_oauth' as const);
  }
  async read(provider: MailProviderId): Promise<MailToken | null> {
    const text = this.secrets.get(this.key(provider));
    if (!text) return null;
    try {
      const token = JSON.parse(text) as MailToken;
      if (
        typeof token.accessToken !== 'string' ||
        typeof token.expiresAt !== 'number' ||
        !Array.isArray(token.scopes)
      )
        throw new Error('invalid token');
      return token;
    } catch {
      throw new Error('Stored mailbox authorization is invalid; reconnect the mailbox');
    }
  }
  async write(provider: MailProviderId, token: MailToken): Promise<void> {
    this.secrets.set(this.key(provider), JSON.stringify(token));
  }
  async remove(provider: MailProviderId): Promise<void> {
    this.secrets.set(this.key(provider), '');
  }
}
