import { isValidEmail, normalizeInstagramHandle } from './outreachLogic.ts';

export interface YouTubeChannelCandidate {
  channelId: string;
  title: string;
  channelUrl: string;
  handle: string;
  descriptionSnippet: string;
  subscriberHint: string;
  videoCountHint?: string;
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
            videoCountText?: { simpleText?: string; runs?: Array<{ text?: string }> };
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
      const videoCountHint =
        (ch.videoCountText?.simpleText ?? '').trim() ||
        (ch.videoCountText?.runs ?? []).map((r) => r.text ?? '').join('').trim();

      results.push({
        channelId: ch.channelId,
        title,
        channelUrl,
        handle,
        descriptionSnippet,
        subscriberHint,
        ...(videoCountHint ? { videoCountHint } : {}),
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

export interface YouTubeRssUploadStats {
  latestVideoId: string;
  latestVideoTitle: string;
  latestVideoPublishedIso: string;
  recentUploadCount30d: number;
  recentUploadCount90d: number;
  totalFeedEntries: number;
  avgDaysBetweenUploads: number | null;
  isFrequentUploader: boolean;
  isDormant: boolean;
  uploadFrequencyLabel: string;
  activityScore: number;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

export function parseVideoCountNumber(rawText: string | undefined): number {
  if (!rawText) return 0;
  const match = rawText.trim().match(/([\d.,]+)\s*([kmb])?/i);
  if (!match) return 0;
  const num = Number(match[1].replace(/,/g, ''));
  if (!Number.isFinite(num)) return 0;
  const suffix = (match[2] ?? '').toLowerCase();
  if (suffix === 'k') return Math.round(num * 1_000);
  if (suffix === 'm') return Math.round(num * 1_000_000);
  if (suffix === 'b') return Math.round(num * 1_000_000_000);
  return Math.round(num);
}

export function parseYouTubeRssUploadStats(
  xml: string,
  nowMs = Date.now()
): YouTubeRssUploadStats {
  const empty: YouTubeRssUploadStats = {
    latestVideoId: '',
    latestVideoTitle: '',
    latestVideoPublishedIso: '',
    recentUploadCount30d: 0,
    recentUploadCount90d: 0,
    totalFeedEntries: 0,
    avgDaysBetweenUploads: null,
    isFrequentUploader: false,
    isDormant: false,
    uploadFrequencyLabel: '',
    activityScore: 0,
  };
  if (!xml) return empty;

  const entryMatches = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)];
  if (entryMatches.length === 0) return empty;

  const entries: Array<{ videoId: string; title: string; publishedMs: number; publishedIso: string }> = [];
  for (const match of entryMatches) {
    const block = match[1] ?? '';
    const vidMatch = block.match(/<yt:videoId>([a-zA-Z0-9_-]{11})<\/yt:videoId>/);
    const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/);
    const pubMatch = block.match(/<published>([^<]+)<\/published>/);
    const videoId = vidMatch?.[1] ?? '';
    if (!videoId) continue;
    const publishedIso = (pubMatch?.[1] ?? '').trim();
    const publishedMs = publishedIso ? Date.parse(publishedIso) : NaN;
    entries.push({
      videoId,
      title: decodeXmlEntities(titleMatch?.[1] ?? '').slice(0, 180),
      publishedMs,
      publishedIso,
    });
  }

  if (entries.length === 0) return empty;

  entries.sort((a, b) => {
    const am = Number.isFinite(a.publishedMs) ? a.publishedMs : 0;
    const bm = Number.isFinite(b.publishedMs) ? b.publishedMs : 0;
    return bm - am;
  });

  const latest = entries[0];
  const dayMs = 86_400_000;
  const validDates = entries
    .map((e) => e.publishedMs)
    .filter((ms) => Number.isFinite(ms) && ms <= nowMs + dayMs);

  const recentUploadCount30d = validDates.filter((ms) => nowMs - ms <= 30 * dayMs).length;
  const recentUploadCount90d = validDates.filter((ms) => nowMs - ms <= 90 * dayMs).length;

  let avgDaysBetweenUploads: number | null = null;
  if (validDates.length >= 2) {
    const newest = validDates[0];
    const oldest = validDates[validDates.length - 1];
    const spanDays = Math.max(1, (newest - oldest) / dayMs);
    avgDaysBetweenUploads = Number((spanDays / (validDates.length - 1)).toFixed(1));
  }

  const latestAgeDays = Number.isFinite(latest.publishedMs)
    ? Math.max(0, (nowMs - latest.publishedMs) / dayMs)
    : Infinity;

  const isDormant = latestAgeDays > 180;
  const isFrequentUploader =
    !isDormant &&
    (recentUploadCount30d >= 2 ||
      (recentUploadCount90d >= 4 && avgDaysBetweenUploads !== null && avgDaysBetweenUploads <= 21) ||
      (latestAgeDays <= 14 && entries.length >= 3 && (avgDaysBetweenUploads ?? 99) <= 21));

  let uploadFrequencyLabel = '';
  if (isDormant) {
    uploadFrequencyLabel = 'Inactive (180d+ ago)';
  } else if (recentUploadCount30d >= 12 || (avgDaysBetweenUploads !== null && avgDaysBetweenUploads <= 2.5)) {
    uploadFrequencyLabel = 'Uploads multiple times/wk';
  } else if (recentUploadCount30d >= 4 || (avgDaysBetweenUploads !== null && avgDaysBetweenUploads <= 8.5)) {
    uploadFrequencyLabel = 'Uploads weekly+';
  } else if (recentUploadCount30d >= 2 || (avgDaysBetweenUploads !== null && avgDaysBetweenUploads <= 18)) {
    uploadFrequencyLabel = 'Uploads ~2x/month';
  } else if (recentUploadCount90d >= 2) {
    uploadFrequencyLabel = 'Uploads monthly';
  } else if (entries.length > 0) {
    uploadFrequencyLabel = 'Occasional uploads';
  }

  let activityScore = 0;
  if (!isDormant) {
    activityScore += recentUploadCount30d * 20;
    activityScore += recentUploadCount90d * 5;
    if (latestAgeDays <= 7) activityScore += 25;
    else if (latestAgeDays <= 30) activityScore += 15;
    else if (latestAgeDays <= 90) activityScore += 5;
    if (avgDaysBetweenUploads !== null && avgDaysBetweenUploads <= 7) activityScore += 20;
    else if (avgDaysBetweenUploads !== null && avgDaysBetweenUploads <= 14) activityScore += 10;
  } else {
    activityScore = -50;
  }

  return {
    latestVideoId: latest.videoId,
    latestVideoTitle: latest.title,
    latestVideoPublishedIso: latest.publishedIso,
    recentUploadCount30d,
    recentUploadCount90d,
    totalFeedEntries: entries.length,
    avgDaysBetweenUploads,
    isFrequentUploader,
    isDormant,
    uploadFrequencyLabel,
    activityScore,
  };
}

export function rankYouTubeChannelsByActivity<
  T extends {
    candidate: { videoCountHint?: string };
    about: { videoCount?: string };
    rssStats?: YouTubeRssUploadStats | null;
  }
>(channels: T[], prioritizeFrequentUploaders = true): T[] {
  if (!prioritizeFrequentUploaders || channels.length <= 1) return channels;

  const nonZero = channels.filter((ch) => {
    const rawCount = (ch.about.videoCount || ch.candidate.videoCountHint || '').trim();
    if (/^0\b/i.test(rawCount)) return false;
    return true;
  });

  const pool = nonZero.length > 0 ? nonZero : channels;
  const activePool = pool.filter((ch) => !ch.rssStats?.isDormant);
  const effectivePool = activePool.length > 0 ? activePool : pool;

  return [...effectivePool].sort((a, b) => {
    const aFreq = a.rssStats?.isFrequentUploader ? 1 : 0;
    const bFreq = b.rssStats?.isFrequentUploader ? 1 : 0;
    if (aFreq !== bFreq) return bFreq - aFreq;

    const aScore = a.rssStats?.activityScore ?? 0;
    const bScore = b.rssStats?.activityScore ?? 0;
    if (aScore !== bScore) return bScore - aScore;

    const aVideos = parseVideoCountNumber(a.about.videoCount || a.candidate.videoCountHint);
    const bVideos = parseVideoCountNumber(b.about.videoCount || b.candidate.videoCountHint);
    return bVideos - aVideos;
  });
}
