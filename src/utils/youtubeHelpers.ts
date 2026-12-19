import { extractYtInitialData } from './youtubeParser.ts';

export interface YouTubeLatestVideoInfo {
  videoId: string;
  videoUrl: string;
  videoTitle: string;
}

const RESERVED_YT_SEGMENTS = new Set([
  'watch',
  'shorts',
  'results',
  'feed',
  'playlist',
  'embed',
  'redirect',
  'account',
  'about',
  'gaming',
  'live',
  'podcasts',
  'courses',
  'premium',
  'creators',
  'ads',
  'howyoutubeworks',
  't',
]);

export const DEFAULT_YOUTUBE_COMMENT_STYLE =
  'Write a warm, specific 1-2 sentence YouTube comment referencing their channel or latest video, and naturally mention our Make & AI workflow automation for {channel}. Keep it human, non-spammy, and conversational.';

export function isValidYouTubeVideoId(videoId: unknown): boolean {
  if (typeof videoId !== 'string') return false;
  return /^[a-zA-Z0-9_-]{11}$/.test(videoId.trim());
}

export function extractYouTubeVideoId(input: unknown): string {
  if (typeof input !== 'string') return '';
  const trimmed = input.trim();
  if (!trimmed) return '';
  if (isValidYouTubeVideoId(trimmed)) return trimmed;
  try {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const u = new URL(withScheme);
    const host = u.hostname.toLowerCase().replace(/^www\.|^m\./, '');
    if (host === 'youtu.be') {
      const seg = u.pathname.split('/').filter(Boolean)[0] ?? '';
      return isValidYouTubeVideoId(seg) ? seg : '';
    }
    if (host === 'youtube.com') {
      const v = u.searchParams.get('v') ?? '';
      if (isValidYouTubeVideoId(v)) return v;
      const parts = u.pathname.split('/').filter(Boolean);
      if ((parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live') && parts[1]) {
        return isValidYouTubeVideoId(parts[1]) ? parts[1] : '';
      }
    }
  } catch {
    // ignore malformed URL
  }
  return '';
}

export function buildYouTubeWatchUrl(videoId: string): string {
  const clean = extractYouTubeVideoId(videoId);
  return clean ? `https://www.youtube.com/watch?v=${clean}` : '';
}

export function normalizeYouTubeChannelUrl(input: unknown): string {
  if (typeof input !== 'string') return '';
  const raw = input.trim();
  if (!raw) return '';

  // Direct @handle input (e.g. "@MathWithSam" or "MathWithSam" when passed as handle? Only trust @handle unless full URL)
  if (/^@[a-zA-Z0-9._-]{2,80}$/.test(raw)) {
    return `https://www.youtube.com/${raw}`;
  }

  // Direct channel ID (UC...)
  if (/^UC[a-zA-Z0-9_-]{18,30}$/.test(raw)) {
    return `https://www.youtube.com/channel/${raw}`;
  }

  const normalizedCandidate =
    /^https?:\/\//i.test(raw)
      ? raw
      : /(?:youtube\.com|youtu\.be)\//i.test(raw)
      ? `https://${raw}`
      : '';

  if (!normalizedCandidate) return '';

  try {
    const parsed = new URL(normalizedCandidate);
    const host = parsed.hostname.toLowerCase().replace(/^www\.|^m\./, '');
    if (host !== 'youtube.com') return '';

    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length === 0) return '';

    const first = segments[0];
    if (first.startsWith('@') && /^@[a-zA-Z0-9._-]{2,80}$/.test(first)) {
      return `https://www.youtube.com/${first}`;
    }

    if ((first === 'channel' || first === 'c' || first === 'user') && segments[1]) {
      const slug = segments[1].trim();
      if (/^[a-zA-Z0-9._-]{2,100}$/.test(slug)) {
        return `https://www.youtube.com/${first}/${slug}`;
      }
      return '';
    }

    if (!RESERVED_YT_SEGMENTS.has(first.toLowerCase()) && /^[a-zA-Z0-9._-]{2,80}$/.test(first)) {
      return `https://www.youtube.com/@${first}`;
    }

    return '';
  } catch {
    return '';
  }
}

export function extractYouTubeHandle(input: unknown): string {
  if (typeof input !== 'string') return '';
  const trimmed = input.trim();
  if (!trimmed) return '';

  const normalizedUrl = normalizeYouTubeChannelUrl(trimmed);
  if (normalizedUrl) {
    try {
      const parsed = new URL(normalizedUrl);
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (parts[0]?.startsWith('@')) return parts[0];
      if ((parts[0] === 'c' || parts[0] === 'user') && parts[1]) return parts[1];
      if (parts[0] === 'channel' && parts[1]) return parts[1];
    } catch {
      return '';
    }
  }

  const handleOnly = trimmed.replace(/^@+/, '');
  if (/^[a-zA-Z0-9._-]{2,80}$/.test(handleOnly) && !RESERVED_YT_SEGMENTS.has(handleOnly.toLowerCase())) {
    return trimmed.startsWith('@') ? trimmed : `@${handleOnly}`;
  }
  return '';
}

export function extractYouTubeChannelFromHtml(html: string): string {
  if (!html) return '';
  const matches = html.matchAll(
    /(?:https?:\/\/)?(?:www\.)?youtube\.com\/(?:@[a-zA-Z0-9._-]{2,80}|channel\/UC[a-zA-Z0-9_-]{18,30}|c\/[a-zA-Z0-9._-]{2,80}|user\/[a-zA-Z0-9._-]{2,80})/gi
  );
  for (const m of matches) {
    const normalized = normalizeYouTubeChannelUrl(m[0] ?? '');
    if (normalized) return normalized;
  }
  return '';
}

export function extractYouTubeChannelFromProspect(prospect: {
  youtubeChannelUrl?: string;
  youtubeHandle?: string;
  website?: string;
  sourceUrl?: string;
}): string {
  const candidates = [
    prospect.youtubeChannelUrl ?? '',
    prospect.youtubeHandle ?? '',
    prospect.sourceUrl ?? '',
    prospect.website ?? '',
  ];
  for (const candidate of candidates) {
    const normalized = normalizeYouTubeChannelUrl(candidate);
    if (normalized) return normalized;
  }
  return '';
}

export function buildYouTubeChannelVideosUrl(channelUrlOrHandle: string): string {
  const normalized = normalizeYouTubeChannelUrl(channelUrlOrHandle);
  if (!normalized) return '';
  return `${normalized.replace(/\/+$/, '')}/videos`;
}

function readRendererTitle(videoRenderer: Record<string, unknown>): string {
  const titleObj = videoRenderer.title as
    | { simpleText?: string; runs?: Array<{ text?: string }> }
    | undefined;
  if (typeof titleObj?.simpleText === 'string' && titleObj.simpleText.trim()) {
    return titleObj.simpleText.trim();
  }
  if (Array.isArray(titleObj?.runs)) {
    const combined = titleObj.runs.map((r) => r?.text ?? '').join('').trim();
    if (combined) return combined;
  }
  return '';
}

function findFirstVideoRenderer(node: unknown, depth = 0): YouTubeLatestVideoInfo | null {
  if (!node || typeof node !== 'object' || depth > 18) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findFirstVideoRenderer(item, depth + 1);
      if (found) return found;
    }
    return null;
  }

  const record = node as Record<string, unknown>;
  const lockup = record.lockupViewModel as Record<string, unknown> | undefined;
  if (lockup && typeof lockup.contentId === 'string' && isValidYouTubeVideoId(lockup.contentId)) {
    const videoId = lockup.contentId.trim();
    const meta = lockup.metadata as
      | { lockupMetadataViewModel?: { title?: { content?: string } } }
      | undefined;
    const rawTitle = meta?.lockupMetadataViewModel?.title?.content;
    return {
      videoId,
      videoUrl: buildYouTubeWatchUrl(videoId),
      videoTitle: typeof rawTitle === 'string' ? rawTitle.trim() : '',
    };
  }

  const candidate =
    (record.videoRenderer as Record<string, unknown> | undefined) ??
    (record.gridVideoRenderer as Record<string, unknown> | undefined);

  if (candidate && typeof candidate.videoId === 'string' && isValidYouTubeVideoId(candidate.videoId)) {
    const videoId = candidate.videoId.trim();
    return {
      videoId,
      videoUrl: buildYouTubeWatchUrl(videoId),
      videoTitle: readRendererTitle(candidate),
    };
  }

  for (const val of Object.values(record)) {
    if (val && typeof val === 'object') {
      const found = findFirstVideoRenderer(val, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

export function extractYouTubeVideoInfoFromHtml(videosHtml: string): YouTubeLatestVideoInfo | null {
  if (!videosHtml) return null;

  const initialData = extractYtInitialData(videosHtml);
  if (initialData) {
    const rendered = findFirstVideoRenderer(initialData);
    if (rendered) return rendered;
  }

  const match =
    videosHtml.match(/"videoId":"([a-zA-Z0-9_-]{11})"/) ??
    videosHtml.match(/"contentId":"([a-zA-Z0-9_-]{11})"/);
  if (match?.[1] && isValidYouTubeVideoId(match[1])) {
    return {
      videoId: match[1],
      videoUrl: buildYouTubeWatchUrl(match[1]),
      videoTitle: '',
    };
  }

  return null;
}

const TEMPLATE_TOKEN_REGEX = /\{(name|company|channel|video|sender|offer)\}/i;

export function hasCustomCommentTemplateTokens(template: string): boolean {
  return TEMPLATE_TOKEN_REGEX.test(template);
}

export function formatYouTubeCommentTemplate(
  template: string,
  ctx: {
    contactName?: string;
    companyName?: string;
    channelHandle?: string;
    videoTitle?: string;
    senderName?: string;
    offerSummary?: string;
  }
): string {
  const raw = template.trim();
  if (!raw || !hasCustomCommentTemplateTokens(raw)) return '';

  const firstName = (ctx.contactName ?? '').trim().split(/\s+/)[0] || '';
  const channelName = (ctx.companyName ?? '').trim() || (ctx.channelHandle ?? '').trim() || 'your channel';
  const nameFallback = firstName || channelName;
  const videoName = (ctx.videoTitle ?? '').trim() || 'your latest video';
  const sender = (ctx.senderName ?? '').trim() || 'Alex';
  const offer = (ctx.offerSummary ?? '').trim();

  return raw
    .replace(/\{name\}/gi, nameFallback)
    .replace(/\{company\}/gi, channelName)
    .replace(/\{channel\}/gi, channelName)
    .replace(/\{video\}/gi, videoName)
    .replace(/\{sender\}/gi, sender)
    .replace(/\{offer\}/gi, offer)
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 1000);
}

const UNRESOLVED_TEMPLATE_REGEX =
  /\{(name|company|channel|video|sender|offer)\}|\{\{[^}]+\}\}|\[(name|company|channel|video|sender|offer)\]/i;

export function hasUnresolvedTemplateTokens(comment: unknown): boolean {
  if (typeof comment !== 'string') return false;
  return UNRESOLVED_TEMPLATE_REGEX.test(comment);
}

export function isNonSendableYouTubeReason(codeOrMessage: unknown): boolean {
  if (typeof codeOrMessage !== 'string') return false;
  const lower = codeOrMessage.toLowerCase();
  return (
    lower.includes('no_video_found') ||
    lower.includes('youtube_comments_disabled') ||
    lower.includes('invalid_comment') ||
    lower.includes('videonotfound') ||
    lower.includes('commentsdisabled') ||
    lower.includes('commentnotallowed') ||
    lower.includes('comments are disabled') ||
    lower.includes('disabled comments') ||
    lower.includes('no public videos') ||
    lower.includes('has no public videos') ||
    lower.includes('invalid youtube channel')
  );
}

export interface YouTubeCommentCandidate {
  campaignId?: string;
  status?: string;
  youtubeStatus?: string;
  youtubeComment?: string;
  youtubeChannelUrl?: string;
  youtubeHandle?: string;
  youtubeVideoId?: string;
  website?: string;
  sourceUrl?: string;
}

export function isYouTubeCommentSendable(prospect: YouTubeCommentCandidate): boolean {
  if (prospect.status === 'archived') return false;
  if (prospect.youtubeStatus === 'commented') return false;
  const comment = (prospect.youtubeComment ?? '').trim();
  if (comment.length < 5) return false;
  if (hasUnresolvedTemplateTokens(comment)) return false;
  const hasVideo = Boolean(extractYouTubeVideoId(prospect.youtubeVideoId ?? ''));
  const hasChannel = Boolean(extractYouTubeChannelFromProspect(prospect));
  return hasVideo || hasChannel;
}

export function clearProspectYouTubeComment<
  T extends { youtubeComment?: string; youtubeStatus?: string; youtubeVideoId?: string }
>(prospect: T): T {
  return {
    ...prospect,
    youtubeComment: '',
    youtubeStatus: 'none',
    youtubeVideoId: '',
  };
}

export function filterSendableYouTubeProspects<T extends YouTubeCommentCandidate>(
  prospects: T[],
  campaignId?: string
): T[] {
  return prospects.filter((p) => {
    if (campaignId && p.campaignId !== campaignId) return false;
    return isYouTubeCommentSendable(p);
  });
}

