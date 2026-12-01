import net from 'node:net';

export interface UrlValidationResult {
  valid: boolean;
  normalizedUrl?: string;
  reason?: string;
}

const PRIVATE_IPV4_PATTERNS = [
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^192\.168\./,
  /^0\./,
  /^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./,
];

function isPrivateIpv4(ip: string): boolean {
  return PRIVATE_IPV4_PATTERNS.some((p) => p.test(ip));
}

function isPrivateIp(host: string): boolean {
  const cleaned = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (cleaned === 'localhost' || cleaned.endsWith('.local') || cleaned.endsWith('.internal')) {
    return true;
  }
  if (net.isIPv4(cleaned)) {
    return isPrivateIpv4(cleaned);
  }
  if (net.isIPv6(cleaned)) {
    // Handle IPv4-mapped IPv6 addresses: ::ffff:127.0.0.1 or ::ffff:7f00:1
    const v4MappedDotted = cleaned.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (v4MappedDotted && net.isIPv4(v4MappedDotted[1])) {
      return isPrivateIpv4(v4MappedDotted[1]);
    }
    const v4MappedHex = cleaned.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (v4MappedHex) {
      const hi = parseInt(v4MappedHex[1], 16);
      const lo = parseInt(v4MappedHex[2], 16);
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateIpv4(ipv4);
    }
    const normalized = cleaned.replace(/^0+:/, ':');
    return (
      cleaned === '::1' ||
      cleaned === '::' ||
      cleaned === '0:0:0:0:0:0:0:1' ||
      cleaned === '0:0:0:0:0:0:0:0' ||
      normalized === '::1' ||
      cleaned.startsWith('fc') ||
      cleaned.startsWith('fd') ||
      cleaned.startsWith('fe80') ||
      cleaned.startsWith('fe9') ||
      cleaned.startsWith('fea') ||
      cleaned.startsWith('feb')
    );
  }
  return false;
}

function isLoopbackHost(host: string): boolean {
  const cleaned = host.replace(/^\[|\]$/g, '').toLowerCase();
  return (
    cleaned === 'localhost' ||
    cleaned === '127.0.0.1' ||
    cleaned === '::1' ||
    cleaned === '0:0:0:0:0:0:0:1' ||
    cleaned === '::ffff:127.0.0.1' ||
    cleaned === '::ffff:7f00:1'
  );
}

export function validateOutboundUrl(
  rawUrl: string,
  options: { allowLocalhost?: boolean; requireHttps?: boolean } = {}
): UrlValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, reason: 'URL is empty' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'Invalid URL format' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, reason: `Unsupported protocol: ${parsed.protocol}` };
  }

  if (options.requireHttps && parsed.protocol !== 'https:') {
    return { valid: false, reason: 'HTTPS is required' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'Embedded credentials in URLs are not allowed' };
  }

  if (isPrivateIp(parsed.hostname)) {
    if (!options.allowLocalhost || !isLoopbackHost(parsed.hostname)) {
      return { valid: false, reason: `Private or loopback host blocked: ${parsed.hostname}` };
    }
  }

  return {
    valid: true,
    normalizedUrl: parsed.toString(),
  };
}

export function normalizeWebsiteUrl(rawUrl: string | null | undefined): {
  url: string | null;
  domain: string | null;
} {
  if (!rawUrl || !rawUrl.trim()) return { url: null, domain: null };
  let candidate = rawUrl.trim();
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { url: null, domain: null };
    }
    if (parsed.username || parsed.password || !parsed.hostname) {
      return { url: null, domain: null };
    }
    const domain = parsed.hostname.toLowerCase().replace(/^www\./, '');
    return {
      url: parsed.toString(),
      domain,
    };
  } catch {
    return { url: null, domain: null };
  }
}

const SECRET_PATTERNS = [
  /(sk-[a-zA-Z0-9_-]{12,})/g,
  /(freellmapi-[a-zA-Z0-9_-]{8,})/gi,
  /(AIza[0-9A-Za-z_-]{20,})/g,
  /(Bearer\s+[a-zA-Z0-9._-]{12,})/gi,
  /(x-api-key["']?\s*[:=]\s*["']?[a-zA-Z0-9._-]{10,})/gi,
];

export function redactSecretsInString(input: string): string {
  let output = input;
  for (const pattern of SECRET_PATTERNS) {
    output = output.replace(pattern, '[REDACTED_SECRET]');
  }
  return output;
}

export function redactSecretsInObject<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return redactSecretsInString(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSecretsInObject(item)) as unknown as T;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/(api[_-]?key|token|secret|password|authorization|cookie)/i.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSecretsInObject(v);
      }
    }
    return out as T;
  }
  return value;
}
