import dns from 'node:dns/promises';
import net from 'node:net';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  '169.254.169.254',
]);

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // ULA fc00::/7
  if (
    normalized.startsWith('fe8') ||
    normalized.startsWith('fe9') ||
    normalized.startsWith('fea') ||
    normalized.startsWith('feb')
  ) {
    return true; // link-local fe80::/10
  }
  if (normalized.startsWith('ff')) return true; // multicast
  if (normalized.startsWith('::ffff:')) {
    const mappedV4 = normalized.slice(7);
    if (net.isIPv4(mappedV4)) {
      return isPrivateOrReservedIpv4(mappedV4);
    }
  }
  return false;
}

function isBlockedIp(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) return isPrivateOrReservedIpv4(ip);
  if (version === 6) return isPrivateOrReservedIpv6(ip);
  return true;
}

/**
 * Validates that a URL uses http/https and resolves strictly to public IP addresses.
 */
export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('رابط غير صالح.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('يُسمح فقط بروابط HTTP و HTTPS.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('الرابط يحتوي على بيانات اعتماد غير مسموح بها.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    throw new Error('عنوان الخادم غير مسموح به.');
  }

  if (net.isIP(host)) {
    if (isBlockedIp(host)) {
      throw new Error('لا يُسمح بالوصول إلى عناوين الشبكة الداخلية.');
    }
    return parsed;
  }

  let records: { address: string; family: number }[];
  try {
    records = await dns.lookup(host, { all: true });
  } catch {
    throw new Error('تعذر تحليل اسم النطاق المطلوب.');
  }

  if (!records || records.length === 0) {
    throw new Error('تعذر العثور على عنوان IP صالح للنطاق.');
  }

  for (const rec of records) {
    if (isBlockedIp(rec.address)) {
      throw new Error('النطاق يشير إلى عنوان داخلي محظور.');
    }
  }

  return parsed;
}

export interface SafeFetchOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxRedirects?: number;
}

/**
 * Fetches an external URL while verifying every redirect target against SSRF protections.
 */
export async function safeFetch(
  rawUrl: string,
  options: SafeFetchOptions = {}
): Promise<{ response: Response; finalUrl: string }> {
  const maxRedirects = options.maxRedirects ?? 5;
  const timeoutMs = options.timeoutMs ?? 12000;
  let currentUrl = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const validated = await assertSafePublicUrl(currentUrl);
    const response = await fetch(validated.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent':
          'MadarAlBahth/1.0 (Academic Open-Access Research Aggregator; mailto:research@madar-al-bahth.org)',
        ...options.headers,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        return { response, finalUrl: validated.toString() };
      }
      // Cancel unread redirect body
      try {
        await response.body?.cancel();
      } catch {
        // ignore cancel error
      }
      currentUrl = new URL(location, validated).toString();
      continue;
    }

    return { response, finalUrl: validated.toString() };
  }

  throw new Error('تجاوز الرابط الحد الأقصى لعدد عمليات إعادة التوجيه.');
}

/**
 * Sanitizes a paper title or filename for safe Content-Disposition headers.
 */
export function sanitizePdfFilename(rawName: string | undefined): {
  asciiName: string;
  utf8Name: string;
} {
  const cleaned = (rawName || 'research-paper')
    .replace(/[\r\n\t\0/\\:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);

  const base = cleaned || 'research-paper';
  const withExt = base.toLowerCase().endsWith('.pdf') ? base : `${base}.pdf`;

  const asciiBase =
    base
      .replace(/[^\x20-\x7E]/g, '')
      .replace(/[^a-zA-Z0-9._ -]/g, '')
      .trim()
      .slice(0, 80) || 'research-paper';
  const asciiName = asciiBase.toLowerCase().endsWith('.pdf')
    ? asciiBase
    : `${asciiBase}.pdf`;

  return { asciiName, utf8Name: withExt };
}
