const RESERVED_FB_SEGMENTS = new Set([
  'login',
  'help',
  'share',
  'sharer',
  'sharer.php',
  'watch',
  'marketplace',
  'events',
  'gaming',
  'policies',
  'privacy',
  'groups',
  'reel',
  'reels',
  'stories',
  'photo',
  'photo.php',
  'photos',
  'video',
  'videos',
  'dialog',
  'plugins',
  'r.php',
  'l.php',
  'ajax',
  'api',
  'hashtag',
  'search',
  'pages',
  'public',
  'directory',
  'business',
  'tr',
  'ads',
  'developers',
  'legal',
  'safety',
  'cookies',
  'messenger',
]);

export function normalizeFacebookHandle(input: unknown): string {
  if (typeof input !== 'string') return '';
  let raw = input.trim().replace(/[.,;)>]+$/, '');
  if (!raw) return '';

  // Handle full URLs (facebook.com, fb.com, m.facebook.com, mbasic.facebook.com, m.me)
  if (/facebook\.com|fb\.com|m\.me/i.test(raw) || /^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
      const rawHost = parsed.hostname.toLowerCase().replace(/^www\./, '');
      const host = rawHost === 'm.me' ? 'm.me' : rawHost.replace(/^(?:m|mbasic)\./, '');
      if (host !== 'facebook.com' && !host.endsWith('.facebook.com') && host !== 'fb.com' && host !== 'm.me') {
        return '';
      }
      const segments = parsed.pathname.split('/').filter(Boolean);
      if (segments.length === 0) return '';
      const firstLower = segments[0].toLowerCase();

      if (host === 'm.me') {
        const slug = segments[0];
        if (!slug || slug.length < 2 || slug.length > 80 || !/^[a-zA-Z0-9._-]+$/.test(slug)) {
          return '';
        }
        return slug.toLowerCase();
      }

      if (firstLower === 'profile.php') {
        const id = parsed.searchParams.get('id')?.trim();
        return id && /^\d{5,32}$/.test(id) ? id : '';
      }

      if (firstLower === 'people' && segments.length >= 3 && /^\d{5,32}$/.test(segments[2])) {
        return segments[2];
      }

      let slug = segments[0];
      if (firstLower === 'pg' && segments.length >= 2) {
        slug = segments[1];
      } else if (RESERVED_FB_SEGMENTS.has(firstLower)) {
        return '';
      }

      const lowerSlug = slug.toLowerCase();
      if (
        !slug ||
        slug.length < 2 ||
        slug.length > 80 ||
        RESERVED_FB_SEGMENTS.has(lowerSlug) ||
        !/^[a-zA-Z0-9._-]+$/.test(slug)
      ) {
        return '';
      }
      return lowerSlug;
    } catch {
      return '';
    }
  }

  raw = raw.replace(/^@+/, '').replace(/^\/+|\/+$/g, '').toLowerCase();
  if (!raw || raw.length < 2 || raw.length > 80 || RESERVED_FB_SEGMENTS.has(raw)) {
    return '';
  }
  if (!/^[a-z0-9._-]+$/.test(raw)) {
    return '';
  }
  return raw;
}

export function buildFacebookPageUrl(handle: string): string {
  const clean = normalizeFacebookHandle(handle);
  if (!clean) return '';
  if (/^\d{5,32}$/.test(clean)) {
    return `https://www.facebook.com/profile.php?id=${encodeURIComponent(clean)}`;
  }
  return `https://www.facebook.com/${encodeURIComponent(clean)}/`;
}

export function buildFacebookDmUrl(handle: string): string {
  const clean = normalizeFacebookHandle(handle);
  return clean ? `https://m.me/${encodeURIComponent(clean)}` : '';
}

export function extractFacebookHandleFromProspect(prospect: {
  facebookHandle?: string;
  website?: string;
  sourceUrl?: string;
}): string {
  return (
    normalizeFacebookHandle(prospect.facebookHandle) ||
    normalizeFacebookHandle(prospect.website) ||
    normalizeFacebookHandle(prospect.sourceUrl)
  );
}

export function isValidPsid(psid: unknown): boolean {
  if (typeof psid !== 'string') return false;
  return /^\d{5,32}$/.test(psid.trim());
}

export function extractFacebookHandleFromHtml(html: string): string {
  if (!html) return '';
  const regex =
    /https?:\/\/(?:www\.|m\.|mbasic\.)?(?:facebook\.com|fb\.com|m\.me)\/([a-zA-Z0-9._/?=&%-]+)/gi;
  for (const match of html.matchAll(regex)) {
    const rawUrl = match[0] ?? '';
    const candidate = normalizeFacebookHandle(rawUrl);
    if (candidate) return candidate;
  }
  return '';
}

export function extractHostnameFromUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  try {
    const normalized = /^https?:\/\//i.test(rawUrl.trim())
      ? rawUrl.trim()
      : `https://${rawUrl.trim()}`;
    return new URL(normalized).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function isDomainCoveredByMetaAppDomains(
  expectedDomain: string,
  metaAppDomains: string[]
): boolean {
  const target = expectedDomain.trim().toLowerCase().replace(/^\.+|\.+$/g, '');
  if (!target || !Array.isArray(metaAppDomains) || metaAppDomains.length === 0) {
    return false;
  }
  return metaAppDomains.some((raw) => {
    const candidate = String(raw ?? '')
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '')
      .replace(/^\.+|\.+$/g, '');
    if (!candidate) return false;
    return target === candidate || target.endsWith(`.${candidate}`);
  });
}

