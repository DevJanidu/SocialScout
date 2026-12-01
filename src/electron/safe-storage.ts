import fs from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';
import { EncryptedFileSecretStore, type SecretStore } from '../core/security/secret-store';

/**
 * Operating-system-backed credential storage using Electron's safeStorage
 * (Windows DPAPI / macOS Keychain / Linux Secret Service).
 */
export class ElectronSafeSecretStore implements SecretStore {
  readonly backendName: string;
  readonly isHardwareOrOsBacked: boolean;
  private readonly storePath: string;
  private readonly fallback: EncryptedFileSecretStore | null;

  constructor(storageDir: string) {
    fs.mkdirSync(storageDir, { recursive: true });
    this.storePath = path.join(storageDir, 'os-secrets.json');

    const osAvailable = safeStorage.isEncryptionAvailable();
    this.isHardwareOrOsBacked = osAvailable;
    this.backendName = osAvailable ? 'electron-os-safeStorage' : 'aes-256-gcm-local-vault';
    this.fallback = osAvailable ? null : new EncryptedFileSecretStore(storageDir);
  }

  private readMap(): Record<string, string> {
    if (!fs.existsSync(this.storePath)) return {};
    try {
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      return typeof parsed === 'object' && parsed !== null ? parsed : {};
    } catch {
      return {};
    }
  }

  private writeMap(map: Record<string, string>): void {
    fs.writeFileSync(this.storePath, JSON.stringify(map, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  }

  async setSecret(key: string, plaintext: string): Promise<void> {
    if (this.fallback) {
      await this.fallback.setSecret(key, plaintext);
      return;
    }
    const encrypted = safeStorage.encryptString(plaintext);
    const map = this.readMap();
    map[key] = encrypted.toString('base64');
    this.writeMap(map);
  }

  async getSecret(key: string): Promise<string | null> {
    if (this.fallback) {
      return this.fallback.getSecret(key);
    }
    const map = this.readMap();
    const encoded = map[key];
    if (!encoded) return null;
    try {
      return safeStorage.decryptString(Buffer.from(encoded, 'base64'));
    } catch {
      return null;
    }
  }

  async deleteSecret(key: string): Promise<void> {
    if (this.fallback) {
      await this.fallback.deleteSecret(key);
      return;
    }
    const map = this.readMap();
    if (key in map) {
      delete map[key];
      this.writeMap(map);
    }
  }

  async hasSecret(key: string): Promise<boolean> {
    if (this.fallback) {
      return this.fallback.hasSecret(key);
    }
    const map = this.readMap();
    return key in map;
  }
}
