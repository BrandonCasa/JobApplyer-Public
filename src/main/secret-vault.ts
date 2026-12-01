import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { safeStorage } from 'electron';
import { type SecretName, secretNameSchema } from '../shared/contracts';

/** Secrets are encrypted by the OS and never included in settings snapshots. */
export class SecretVault {
  private entries: Record<string, string>;

  constructor(private readonly path: string) {
    const raw: unknown = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
    this.entries =
      typeof raw === 'object' && raw !== null && !Array.isArray(raw)
        ? Object.fromEntries(
            Object.entries(raw).filter(
              ([name, value]) =>
                (secretNameSchema.safeParse(name).success ||
                  /^employer:[0-9a-f]{64}$/.test(name)) &&
                typeof value === 'string',
            ),
          )
        : {};
  }

  names(): SecretName[] {
    return secretNameSchema.options.filter((name) => Boolean(this.entries[name]));
  }

  get(name: SecretName): string | null {
    return this.getEncrypted(name);
  }

  private getEncrypted(name: string): string | null {
    const encrypted = this.entries[name];
    if (!encrypted) return null;
    if (!safeStorage.isEncryptionAvailable()) throw new Error('OS secret storage is unavailable');
    return safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
  }

  set(name: SecretName, value: string): void {
    this.setEncrypted(name, value);
  }

  async read(key: string): Promise<string | null> {
    if (!/^employer:[0-9a-f]{64}$/.test(key)) throw new Error('Invalid credential key');
    return this.getEncrypted(key);
  }

  async write(key: string, password: string): Promise<void> {
    if (!/^employer:[0-9a-f]{64}$/.test(key)) throw new Error('Invalid credential key');
    this.setEncrypted(key, password);
  }

  async remove(key: string): Promise<void> {
    if (!/^employer:[0-9a-f]{64}$/.test(key)) throw new Error('Invalid credential key');
    this.setEncrypted(key, '');
  }

  private setEncrypted(name: string, value: string): void {
    if (value && !safeStorage.isEncryptionAvailable())
      throw new Error('OS secret storage is unavailable');
    const next = { ...this.entries };
    if (value) next[name] = safeStorage.encryptString(value).toString('base64');
    else delete next[name];
    const temp = `${this.path}.tmp`;
    writeFileSync(temp, JSON.stringify(next), { encoding: 'utf8', mode: 0o600 });
    renameSync(temp, this.path);
    this.entries = next;
  }
}
