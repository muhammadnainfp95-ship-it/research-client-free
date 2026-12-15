import { isValidEmail, normalizeInstagramHandle } from './outreachLogic.ts';

export interface YouTubeChannelCandidate {
  channelId: string;
  title: string;
  channelUrl: string;
  handle: string;
  descriptionSnippet: string;
  subscriberHint: string;
}

export interface YouTubeAboutDetails {
  subscriberCount: string;
  videoCount: string;
  description: string;
  website: string;
  instagramHandle: string;
  email: string;
  externalLinks: string[];
}

const EDUCATIONAL_YT_REGEX = /\b(tutor|tutoring|teacher|lecturer|educator|course|academy|lectures|coaching|study|exam|curriculum|school|university)\b/i;

const SOCIAL_DOMAINS = [
  'youtube.com',
  'youtu.be',
  'instagram.com',
  'instagr.am',
  'facebook.com',
  'fb.com',
  'twitter.com',
  'x.com',
  'tiktok.com',
  'linkedin.com',
  'discord.gg',
  'discord.com',
  'patreon.com',
  'ko-fi.com',
  'buymeacoffee.com',
  't.me',
];

const IGNORED_EMAIL_DOMAINS = [
  'youtube.com',
  'google.com',
  'gstatic.com',
  'googleusercontent.com',
  'example.com',
  'w3.org',
  'sentry.io',
];

export function isEducationalYouTubeTopic(text: string): boolean {
  return EDUCATIONAL_YT_REGEX.test(text);
}

export function buildYouTubeSearchQuery(rawTopic: string): string {
  const clean = rawTopic.trim();
  return clean || 'creators and business channels';
}

export function buildYouTubeSearchUrl(rawTopic: string): string {
  const query = buildYouTubeSearchQuery(rawTopic);
  // sp=EgIQAg%3D%3D restricts YouTube search results specifically to Channels
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=EgIQAg%3D%3D`;
}

export function extractYtInitialData(html: string): Record<string, unknown> | null {
  const match =
    html.match(/var\s+ytInitialData\s*=\s*(\{.*?\});<\/script>/) ??
    html.match(/window\["ytInitialData"\]\s*=\s*(\{.*?\});/);
  if (!match?.[1]) return null;
  try {
    return JSON.parse(match[1]) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function parseYouTubeSearchChannels(html: string, limit = 8): YouTubeChannelCandidate[] {
  const data = extractYtInitialData(html);
  if (!data) return [];

  const contents = (data as {
    contents?: {
      twoColumnSearchResultsRenderer?: {
        primaryContents?: {
          sectionListRenderer?: {
            contents?: Array<{
              itemSectionRenderer?: {
                contents?: Array<Record<string, unknown>>;
              };
            }>;
          };
        };
      };
    };
  })?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents;

  if (!Array.isArray(contents)) return [];

  const results: YouTubeChannelCandidate[] = [];
  const seenIds = new Set<string>();

  for (const section of contents) {
    const items = section?.itemSectionRenderer?.contents;
    if (!Array.isArray(items)) continue;

    for (const item of items) {
      const ch = item?.channelRenderer as
        | {
            channelId?: string;
            title?: { simpleText?: string };
            navigationEndpoint?: { browseEndpoint?: { canonicalBaseUrl?: string } };
            subscriberCountText?: { simpleText?: string };
            videoCountText?: { runs?: Array<{ text?: string }> };
            descriptionSnippet?: { runs?: Array<{ text?: string }> };
          }
        | undefined;
      if (!ch?.channelId || seenIds.has(ch.channelId)) continue;

      const title = (ch.title?.simpleText ?? '').trim();
      if (!title) continue;

      seenIds.add(ch.channelId);
      const canonical = ch.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl ?? '';
      const channelUrl = canonical
        ? `https://www.youtube.com${canonical.startsWith('/') ? canonical : `/${canonical}`}`
        : `https://www.youtube.com/channel/${ch.channelId}`;

      const handle = canonical.startsWith('/@') ? canonical.slice(1) : '';
      const descriptionSnippet = (ch.descriptionSnippet?.runs ?? [])
        .map((r) => r.text ?? '')
        .join('')
        .trim();

      const rawSubHint = (ch.subscriberCountText?.simpleText ?? '').trim();
      const subscriberHint = rawSubHint.startsWith('@') ? '' : rawSubHint;

      results.push({
        channelId: ch.channelId,
        title,
        channelUrl,
        handle,
        descriptionSnippet,
        subscriberHint,
      });

      if (results.length >= limit) {
        return results;
      }
    }
  }

  return results;
}

export function decodeYouTubeRedirectUrl(rawUrl: string): string {
  const unescaped = rawUrl.replace(/\\u0026/g, '&').trim();
  if (!unescaped) return '';

  try {
    const full = unescaped.startsWith('/') ? `https://www.youtube.com${unescaped}` : unescaped;
    const parsed = new URL(full);
    if (parsed.hostname.endsWith('youtube.com') && parsed.pathname === '/redirect') {
      const target = parsed.searchParams.get('q') ?? '';
      if (!target) return '';
      const targetUrl = new URL(target);
      return targetUrl.protocol === 'http:' || targetUrl.protocol === 'https:' ? targetUrl.toString() : '';
    }
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : '';
  } catch {
    return '';
  }
}

function isSocialHostname(urlStr: string): boolean {
  try {
    const host = new URL(urlStr).hostname.toLowerCase().replace(/^www\./, '');
    return SOCIAL_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return true;
  }
}

export function parseYouTubeAboutPage(html: string): YouTubeAboutDetails {
  const data = extractYtInitialData(html);
  const jsonText = data ? JSON.stringify(data) : html;

  const subMatch = jsonText.match(/"subscriberCountText":"([^"]+)"/);
  const vidMatch = jsonText.match(/"videoCountText":"([^"]+)"/);
  const descMatch = jsonText.match(/"description":"((?:[^"\\]|\\.)*)"/);

  let description = '';
  if (descMatch?.[1]) {
    try {
      description = JSON.parse(`"${descMatch[1]}"`) as string;
    } catch {
      description = descMatch[1];
    }
  }

  const linkMatches = [...jsonText.matchAll(/"urlEndpoint":\{"url":"([^"]+)"/g)].map((m) => m[1]);
  const externalLinks: string[] = [];
  const seenLinks = new Set<string>();
  let instagramHandle = '';
  let website = '';

  for (const rawLink of linkMatches) {
    const decoded = decodeYouTubeRedirectUrl(rawLink);
    if (!decoded || seenLinks.has(decoded)) continue;
    if (decoded.includes('youtube.com/channel/') && decoded.endsWith('/join')) continue;
    seenLinks.add(decoded);
    externalLinks.push(decoded);

    if (!instagramHandle && /instagram\.com|instagr\.am/i.test(decoded)) {
      instagramHandle = normalizeInstagramHandle(decoded);
    }
    if (!website && !isSocialHostname(decoded)) {
      website = decoded;
    }
  }

  // Fallback check inside description text for instagram handle or website
  if (!instagramHandle && description) {
    const igInDesc = description.match(/(?:https?:\/\/)?(?:www\.)?instagram\.com\/([a-zA-Z0-9._]{1,30})/i);
    if (igInDesc?.[0]) {
      instagramHandle = normalizeInstagramHandle(igInDesc[0]);
    }
  }

  // Extract explicit public email if present in channel description/metadata
  let email = '';
  const searchPool = `${description}\n${jsonText}`;
  const emailMatches = searchPool.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) ?? [];
  for (const candidate of emailMatches) {
    const lower = candidate.toLowerCase();
    const domain = lower.split('@')[1] ?? '';
    const tld = domain.split('.').pop() ?? '';
    if (['png', 'jpg', 'jpeg', 'webp', 'svg', 'gif', 'css', 'js'].includes(tld)) continue;
    if (IGNORED_EMAIL_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) continue;
    if (isValidEmail(lower)) {
      email = lower;
      break;
    }
  }

  return {
    subscriberCount: subMatch?.[1] ?? '',
    videoCount: vidMatch?.[1] ?? '',
    description: description.slice(0, 500),
    website,
    instagramHandle,
    email,
    externalLinks: externalLinks.slice(0, 6),
  };
}
