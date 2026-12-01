import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { EncryptedFileSecretStore, maskSecretHint } from '@core/security/secret-store';
import {
  validateOutboundUrl,
  redactSecretsInString,
  redactSecretsInObject,
} from '@core/security/url-guard';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-os-sec-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Security: Secret Storage, URL Guard, and Log Redaction', () => {
  it('encrypts secrets at rest with AES-256-GCM and never stores plaintext on disk', async () => {
    const dir = makeTempDir();
    const store = new EncryptedFileSecretStore(dir);
    const secret = 'freellmapi-super-secret-unified-key-987654';

    await store.setSecret('conn-1', secret);
    expect(await store.hasSecret('conn-1')).toBe(true);
    expect(await store.getSecret('conn-1')).toBe(secret);

    const vaultText = fs.readFileSync(path.join(dir, 'secrets.vault.json'), 'utf8');
    expect(vaultText).not.toContain(secret);

    await store.deleteSecret('conn-1');
    expect(await store.getSecret('conn-1')).toBeNull();
    expect(maskSecretHint(secret)).toBe('free••••7654');
  });

  it('blocks SSRF / private IP / unsafe protocol URLs while permitting public HTTPS URLs', () => {
    expect(validateOutboundUrl('https://example.com/about').valid).toBe(true);
    expect(validateOutboundUrl('http://127.0.0.1:8080/admin').valid).toBe(false);
    expect(validateOutboundUrl('http://localhost:3001/v1').valid).toBe(false);
    expect(validateOutboundUrl('http://localhost:3001/v1', { allowLocalhost: true }).valid).toBe(true);
    expect(validateOutboundUrl('http://192.168.1.50').valid).toBe(false);
    expect(validateOutboundUrl('http://169.254.169.254/latest/meta-data').valid).toBe(false);
    expect(validateOutboundUrl('file:///etc/passwd').valid).toBe(false);
    expect(validateOutboundUrl('javascript:alert(1)').valid).toBe(false);
    expect(validateOutboundUrl('https://user:pass@example.com').valid).toBe(false);
  });

  it('redacts API keys and Bearer tokens from strings and metadata objects', () => {
    const raw = 'Request failed with Bearer eyJhbGciOiJIUzI1NiJ9 and key sk-proj1234567890abcdef';
    const safe = redactSecretsInString(raw);
    expect(safe).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(safe).not.toContain('sk-proj1234567890abcdef');

    const obj = redactSecretsInObject({
      apiKey: 'freellmapi-secret-12345',
      nested: { authorization: 'Bearer abcdef1234567890', ok: true },
    });
    expect(obj.apiKey).toBe('[REDACTED]');
    expect(obj.nested.authorization).toBe('[REDACTED]');
    expect(obj.nested.ok).toBe(true);
  });
});
