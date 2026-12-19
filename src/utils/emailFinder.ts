import { isValidEmail, normalizeInstagramHandle } from './outreachLogic.ts';

const IGNORED_EMAIL_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'svg',
  'gif',
  'ico',
  'css',
  'js',
  'mjs',
  'woff',
  'woff2',
  'ttf',
  'eot',
  'mp4',
  'mp3',
  'pdf',
  'zip',
  'html',
  'htm',
  'php',
  'asp',
  'aspx',
]);

const IGNORED_EMAIL_DOMAINS = [
  'youtube.com',
  'youtu.be',
  'google.com',
  'googleapis.com',
  'gstatic.com',
  'googleusercontent.com',
  'example.com',
  'example.org',
  'domain.com',
  'email.com',
  'test.com',
  'w3.org',
  'schema.org',
  'sentry.io',
  'sentry-next.wixpress.com',
  'wixpress.com',
  'wix.com',
  'wordpress.org',
  'gravatar.com',
  'cloudflare.com',
  'jsdelivr.net',
  'fontawesome.com',
  'apple.com',
  'microsoft.com',
  'instagram.com',
  'twitter.com',
  'x.com',
  'tiktok.com',
];

const IGNORED_LOCAL_PREFIXES = [
  'noreply',
  'no-reply',
  'donotreply',
  'do-not-reply',
  'mailer-daemon',
  'postmaster',
  'bounce',
  'u003e',
  'u002f',
  'yourname',
  'placeholder',
];

const PREFERRED_LOCAL_PREFIXES = [
  'contact',
  'hello',
  'hi',
  'info',
  'team',
  'admin',
  'support',
  'business',
  'inquiries',
  'inquiry',
  'enquiries',
  'booking',
  'tutor',
  'tutoring',
  'hello',
  'collab',
  'partnerships',
  'office',
  'sales',
];

export function decodeCloudflareEmail(hexString: string): string {
  const clean = hexString.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6,}$/.test(clean) || clean.length % 2 !== 0) return '';
  const key = parseInt(clean.slice(0, 2), 16);
  if (Number.isNaN(key)) return '';
  let decoded = '';
  for (let i = 2; i < clean.length; i += 2) {
    const byte = parseInt(clean.slice(i, i + 2), 16);
    if (Number.isNaN(byte)) return '';
    decoded += String.fromCharCode(byte ^ key);
  }
  const lower = decoded.trim().toLowerCase();
  return isValidEmail(lower) ? lower : '';
}

export function normalizeDomainHost(urlOrHost: string): string {
  const raw = urlOrHost.trim().toLowerCase();
  if (!raw) return '';
  try {
    const u = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
    return u.hostname.replace(/^www\./, '');
  } catch {
    return raw.replace(/^www\./, '').split('/')[0] ?? '';
  }
}

export function isAcceptablePublicEmail(rawEmail: string): boolean {
  const email = rawEmail.trim().toLowerCase();
  if (!isValidEmail(email) || email.length > 160) return false;
  const parts = email.split('@');
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (!local || !domain || local.length > 64) return false;

  const tld = domain.split('.').pop() ?? '';
  if (!/^[a-z]{2,10}$/.test(tld) || IGNORED_EMAIL_EXTENSIONS.has(tld)) return false;

  if (IGNORED_EMAIL_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) {
    return false;
  }

  if (IGNORED_LOCAL_PREFIXES.some((p) => local === p || local.startsWith(`${p}+`) || local.startsWith(`${p}_`))) {
    return false;
  }

  // Skip hex/UUID hash-looking addresses (e.g., sentry DSNs or asset hashes)
  if (/^[0-9a-f]{16,}$/i.test(local)) return false;

  return true;
}

function scoreEmailCandidate(email: string, preferredDomain: string): number {
  const [local = '', domain = ''] = email.toLowerCase().split('@');
  let score = 0;
  if (preferredDomain && (domain === preferredDomain || domain.endsWith(`.${preferredDomain}`))) {
    score += 100;
  }
  if (PREFERRED_LOCAL_PREFIXES.includes(local)) {
    score += 40;
  } else if (PREFERRED_LOCAL_PREFIXES.some((p) => local.startsWith(p))) {
    score += 20;
  }
  if (domain === 'gmail.com' || domain === 'outlook.com' || domain === 'yahoo.com' || domain === 'proton.me') {
    score += 10;
  }
  if (local.includes('privacy') || local.includes('legal') || local.includes('dmca')) {
    score -= 30;
  }
  return score;
}

export function extractEmailsFromTextOrHtml(input: string, preferredSiteUrl = ''): string[] {
  if (!input) return [];
  const candidates = new Set<string>();

  // 1. Decode Cloudflare protected emails (data-cfemail and /cdn-cgi/l/email-protection#...)
  for (const m of input.matchAll(/data-cfemail=["']([0-9a-fA-F]{6,})["']/gi)) {
    const decoded = decodeCloudflareEmail(m[1] ?? '');
    if (decoded) candidates.add(decoded);
  }
  for (const m of input.matchAll(/email-protection#([0-9a-fA-F]{6,})/gi)) {
    const decoded = decodeCloudflareEmail(m[1] ?? '');
    if (decoded) candidates.add(decoded);
  }

  // 2. Extract mailto: links (handling URL-encoded or query parameters)
  for (const m of input.matchAll(/mailto:([^"'\s<>?#]+)/gi)) {
    try {
      const decoded = decodeURIComponent(m[1] ?? '').trim().toLowerCase();
      if (isAcceptablePublicEmail(decoded)) candidates.add(decoded);
    } catch {
      // ignore malformed URI encoding
    }
  }

  // 3. Deobfuscate common "[at]" / "(at)" and "[dot]" / "(dot)" patterns
  const obfRegex =
    /([a-zA-Z0-9._%+-]{1,40})\s*(?:\[at\]|\(at\)|\{at\})\s*([a-zA-Z0-9.-]{1,60})\s*(?:\[dot\]|\(dot\)|\{dot\}|\.)\s*([a-zA-Z]{2,10})/gi;
  for (const m of input.matchAll(obfRegex)) {
    const reconstructed = `${m[1]}@${m[2]}.${m[3]}`.replace(/\s+/g, '').toLowerCase();
    if (isAcceptablePublicEmail(reconstructed)) candidates.add(reconstructed);
  }

  // 4. Standard email extraction (after decoding common HTML entity &#64; / \u0040)
  const normalizedText = input
    .replace(/&#64;|&#x40;|\\u0040/gi, '@')
    .replace(/&#46;|&#x2e;|\\u002e/gi, '.');

  const standardMatches = normalizedText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) ?? [];
  for (const raw of standardMatches) {
    const clean = raw.trim().toLowerCase().replace(/^[._+-]+|[._+-]+$/g, '');
    if (isAcceptablePublicEmail(clean)) {
      candidates.add(clean);
    }
  }

  const preferredDomain = normalizeDomainHost(preferredSiteUrl);
  return Array.from(candidates).sort(
    (a, b) => scoreEmailCandidate(b, preferredDomain) - scoreEmailCandidate(a, preferredDomain)
  );
}

export function extractInstagramHandleFromHtml(html: string): string {
  if (!html) return '';
  const matches = html.matchAll(/(?:https?:\/\/)?(?:www\.)?(?:instagram\.com|instagr\.am)\/([a-zA-Z0-9._]{1,30})/gi);
  for (const m of matches) {
    const handle = normalizeInstagramHandle(m[0] ?? '');
    if (handle) return handle;
  }
  return '';
}

export function extractYouTubeChannelFromHtml(html: string): string {
  if (!html) return '';
  const matches = html.matchAll(
    /(?:https?:\/\/)?(?:www\.)?youtube\.com\/(?:@[a-zA-Z0-9._-]{2,80}|channel\/UC[a-zA-Z0-9_-]{18,30}|c\/[a-zA-Z0-9._-]{2,80}|user\/[a-zA-Z0-9._-]{2,80})/gi
  );
  for (const m of matches) {
    const raw = (m[0] ?? '').trim();
    if (!raw) continue;
    return /^https?:\/\//i.test(raw) ? raw.replace(/^http:\/\//i, 'https://') : `https://${raw}`;
  }
  return '';
}

export function extractContactPageUrls(html: string, baseUrl: string, limit = 3): string[] {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return [];
  }

  const urls: string[] = [];
  const seen = new Set<string>([base.toString().replace(/\/+$/, '')]);

  const addCandidate = (rawHref: string) => {
    try {
      const resolved = new URL(rawHref, base);
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return;
      if (resolved.hostname.replace(/^www\./, '') !== base.hostname.replace(/^www\./, '')) return;
      resolved.hash = '';
      const normalized = resolved.toString().replace(/\/+$/, '');
      if (seen.has(normalized)) return;
      seen.add(normalized);
      urls.push(resolved.toString());
    } catch {
      // ignore invalid URLs
    }
  };

  for (const m of html.matchAll(/href=["']([^"']+)["']/gi)) {
    const href = m[1] ?? '';
    if (/(contact|about|reach|hire|inquir|enquir|support|connect)/i.test(href)) {
      addCandidate(href);
    }
  }

  // Always add standard fallbacks if fewer than limit were discovered in links
  for (const path of ['/contact', '/contact-us', '/about']) {
    if (urls.length >= limit) break;
    addCandidate(path);
  }

  return urls.slice(0, limit);
}

export function extractFirstYouTubeVideoUrl(videosHtml: string): string {
  if (!videosHtml) return '';
  const match = videosHtml.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
  if (!match?.[1]) return '';
  return `https://www.youtube.com/watch?v=${match[1]}`;
}

function isBlockedIpv4Octets(octets: number[]): boolean {
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

export function isSafePublicHttpUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1' ||
    host.startsWith('fe80:') ||
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    /^\d+$/.test(host) ||
    /^0x[0-9a-f]+$/i.test(host)
  ) {
    return false;
  }

  // Block IPv6-mapped IPv4 addresses (dotted ::ffff:127.0.0.1 or URL-normalized ::ffff:7f00:1)
  const mappedPrefixMatch = host.match(/^(?:::ffff:|0:0:0:0:0:ffff:)(.+)$/);
  if (mappedPrefixMatch) {
    const suffix = mappedPrefixMatch[1];
    const dotted = suffix.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (dotted) {
      return !isBlockedIpv4Octets(dotted.slice(1).map((n) => Number(n)));
    }
    const hexPair = suffix.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexPair) {
      const hi = parseInt(hexPair[1], 16);
      const lo = parseInt(hexPair[2], 16);
      return !isBlockedIpv4Octets([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]);
    }
    return false;
  }

  // Block IPv4 private, loopback, link-local, and CGNAT ranges
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    return !isBlockedIpv4Octets(ipv4Match.slice(1).map((n) => Number(n)));
  }

  return true;
}

