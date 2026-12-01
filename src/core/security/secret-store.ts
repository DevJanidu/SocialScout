import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface SecretStore {
  readonly backendName: string;
  readonly isHardwareOrOsBacked: boolean;
  setSecret(key: string, plaintext: string): Promise<void>;
  getSecret(key: string): Promise<string | null>;
  deleteSecret(key: string): Promise<void>;
  hasSecret(key: string): Promise<boolean>;
}

export function maskSecretHint(secret: string | null | undefined): string | null {
  if (!secret || secret.trim().length === 0) return null;
  const trimmed = secret.trim();
  if (trimmed.length <= 8) {
    return `${trimmed.slice(0, 2)}••••`;
  }
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

interface EncryptedRecord {
  iv: string;
  tag: string;
  ciphertext: string;
}

/**
 * Encrypted file secret store using AES-256-GCM.
 * Used in non-Electron environments (unit tests, CLI, future server mode).
 * In Electron desktop mode, ElectronSafeStorage (DPAPI on Windows / Keychain on macOS) is injected instead.
 */
export class EncryptedFileSecretStore implements SecretStore {
  readonly backendName = 'aes-256-gcm-local-vault';
  readonly isHardwareOrOsBacked = false;
  private readonly vaultPath: string;
  private readonly keyBytes: Buffer;

  constructor(storageDir: string, masterSeed?: string) {
    fs.mkdirSync(storageDir, { recursive: true });
    this.vaultPath = path.join(storageDir, 'secrets.vault.json');

    const keyFile = path.join(storageDir, '.vault.salt');
    let salt: Buffer;
    if (fs.existsSync(keyFile)) {
      salt = fs.readFileSync(keyFile);
    } else {
      salt = crypto.randomBytes(32);
      fs.writeFileSync(keyFile, salt, { mode: 0o600 });
    }

    const material =
      masterSeed ??
      `${os.hostname()}:${os.userInfo().username}:${path.resolve(storageDir)}:agent-os-v1`;
    this.keyBytes = crypto.scryptSync(material, salt, 32);
  }

  private readVault(): Record<string, EncryptedRecord> {
    if (!fs.existsSync(this.vaultPath)) return {};
    try {
      const raw = fs.readFileSync(this.vaultPath, 'utf8');
      const parsed = JSON.parse(raw);
      return typeof parsed === 'object' && parsed !== null ? parsed : {};
    } catch {
      return {};
    }
  }

  private writeVault(records: Record<string, EncryptedRecord>): void {
    fs.writeFileSync(this.vaultPath, JSON.stringify(records, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  }

  async setSecret(key: string, plaintext: string): Promise<void> {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.keyBytes, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const vault = this.readVault();
    vault[key] = {
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: encrypted.toString('base64'),
    };
    this.writeVault(vault);
  }

  async getSecret(key: string): Promise<string | null> {
    const vault = this.readVault();
    const rec = vault[key];
    if (!rec) return null;
    try {
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        this.keyBytes,
        Buffer.from(rec.iv, 'base64')
      );
      decipher.setAuthTag(Buffer.from(rec.tag, 'base64'));
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(rec.ciphertext, 'base64')),
        decipher.final(),
      ]);
      return decrypted.toString('utf8');
    } catch {
      return null;
    }
  }

  async deleteSecret(key: string): Promise<void> {
    const vault = this.readVault();
    if (key in vault) {
      delete vault[key];
      this.writeVault(vault);
    }
  }

  async hasSecret(key: string): Promise<boolean> {
    const vault = this.readVault();
    return key in vault;
  }
}

export class InMemorySecretStore implements SecretStore {
  readonly backendName = 'in-memory-test-store';
  readonly isHardwareOrOsBacked = false;
  private readonly store = new Map<string, string>();

  async setSecret(key: string, plaintext: string): Promise<void> {
    this.store.set(key, plaintext);
  }

  async getSecret(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }

  async deleteSecret(key: string): Promise<void> {
    this.store.delete(key);
  }

  async hasSecret(key: string): Promise<boolean> {
    return this.store.has(key);
  }
}
