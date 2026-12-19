import type {
  Campaign,
  DiscoveredLead,
  InstagramStatus,
  PipelineMetrics,
  Prospect,
  ProspectStatus,
  SearchProvider,
  SourceEngine,
  YouTubeCommentStatus,
} from '../types/agent.ts';
import {
  DEFAULT_YOUTUBE_COMMENT_STYLE,
  extractYouTubeChannelFromProspect,
  extractYouTubeHandle,
  extractYouTubeVideoId,
  normalizeYouTubeChannelUrl,
} from './youtubeHelpers.ts';

export const BLUEPRINT_LIMITS = {
  id: 128,
  campaignName: 120,
  targetAudience: 300,
  offerSummary: 800,
  senderName: 100,
  youtubeCommentStyle: 500,
  companyName: 160,
  contactName: 120,
  contactRole: 120,
  email: 200,
  website: 300,
  location: 120,
  fitReason: 600,
  sourceUrl: 400,
  emailSubject: 200,
  emailBody: 4000,
  gmailId: 128,
  sentAtIso: 40,
  replySnippet: 500,
  instagramHandle: 60,
  instagramMessage: 1000,
  youtubeChannelUrl: 300,
  youtubeHandle: 100,
  youtubeComment: 1000,
  youtubeVideoId: 32,
  youtubeCommentId: 128,
  logNote: 400,
} as const;

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function clampString(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

export function isValidFirestoreId(id: string): boolean {
  return id.length >= 1 && id.length <= BLUEPRINT_LIMITS.id && VALID_ID_REGEX.test(id);
}

export function isValidEmail(email: string): boolean {
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > BLUEPRINT_LIMITS.email) return false;
  return EMAIL_REGEX.test(trimmed);
}

export function toSafeExternalHref(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/[\s\x00-\x1f\x7f]/.test(trimmed)) return '';
  if (trimmed.startsWith('/')) return '';

  const hasScheme = /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed);
  let candidate = trimmed;
  if (!hasScheme) {
    if (!/^[^\s/?#]+\.[^\s/?#]+/.test(trimmed)) return '';
    candidate = `https://${trimmed}`;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    if (!parsed.hostname || !parsed.hostname.includes('.')) {
      return '';
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

export function safeParseJsonFromModel<T>(rawText: string, fallback: T): T {
  const expectsArray = Array.isArray(fallback);
  const expectsObject =
    typeof fallback === 'object' && fallback !== null && !Array.isArray(fallback);

  const isCompatible = (val: unknown): val is T => {
    if (expectsArray) return Array.isArray(val);
    if (expectsObject) return val !== null && typeof val === 'object' && !Array.isArray(val);
    return val !== undefined;
  };

  if (typeof rawText !== 'string' || !rawText.trim()) return fallback;

  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    const direct = JSON.parse(cleaned);
    if (isCompatible(direct)) return direct;
  } catch {
    // Fall through to bracket extraction
  }

  const openChar = expectsArray ? '[' : '{';
  const closeChar = expectsArray ? ']' : '}';
  const startIdx = cleaned.indexOf(openChar);
  if (startIdx >= 0) {
    let depth = 0;
    let inString = false;
    let escapeNext = false;
    for (let i = startIdx; i < cleaned.length; i += 1) {
      const ch = cleaned[i];
      if (escapeNext) {
        escapeNext = false;
        continue;
      }
      if (ch === '\\' && inString) {
        escapeNext = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (!inString) {
        if (ch === openChar) depth += 1;
        else if (ch === closeChar) {
          depth -= 1;
          if (depth === 0) {
            const slice = cleaned.slice(startIdx, i + 1);
            try {
              const extracted = JSON.parse(slice);
              if (isCompatible(extracted)) return extracted;
            } catch {
              // Keep searching or fall back
            }
            break;
          }
        }
      }
    }

    const lastIdx = cleaned.lastIndexOf(closeChar);
    if (lastIdx > startIdx) {
      try {
        const sliced = JSON.parse(cleaned.slice(startIdx, lastIdx + 1));
        if (isCompatible(sliced)) return sliced;
      } catch {
        // Return fallback
      }
    }
  }

  return fallback;
}

const SHARED_PLATFORM_HOSTS = new Set([
  'youtube.com',
  'youtu.be',
  'instagram.com',
  'instagr.am',
  'linktr.ee',
  'beacons.ai',
  'stan.store',
  'carrd.co',
  'tiktok.com',
  'linkedin.com',
  'twitter.com',
  'x.com',
]);

export function normalizeLeadWebsiteKey(website: string): string {
  const host = normalizeDomain(website);
  if (!host) return '';
  if (!SHARED_PLATFORM_HOSTS.has(host)) {
    return host;
  }
  try {
    const raw = website.trim();
    const withScheme = raw.startsWith('http://') || raw.startsWith('https://') ? raw : `https://${raw}`;
    const u = new URL(withScheme);
    const segments = u.pathname
      .toLowerCase()
      .split('/')
      .filter(Boolean);
    if (segments.length === 0) return host;
    if (host === 'youtube.com' && ['channel', 'c', 'user'].includes(segments[0]) && segments[1]) {
      return `${host}/${segments[0]}/${segments[1]}`;
    }
    return `${host}/${segments[0]}`;
  } catch {
    return host;
  }
}

export function normalizeDomain(website: string): string {
  const raw = website.trim().toLowerCase();
  if (!raw) return '';
  try {
    const withScheme = raw.startsWith('http://') || raw.startsWith('https://') ? raw : `https://${raw}`;
    const host = new URL(withScheme).hostname;
    return host.replace(/^www\./, '');
  } catch {
    return raw.replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0] ?? '';
  }
}

const RESERVED_IG_SEGMENTS = new Set([
  'p',
  'reel',
  'reels',
  'stories',
  'explore',
  'accounts',
  'directory',
  'popular',
  'tags',
  'topics',
  'locations',
  'channels',
  'about',
  'developer',
  'legal',
  'privacy',
  'direct',
  'share',
  'api',
  'web',
  'oauth',
]);

export function normalizeInstagramHandle(input: unknown): string {
  if (typeof input !== 'string') return '';
  let raw = input.trim();
  if (!raw) return '';

  const urlMatch = raw.match(/(?:https?:\/\/)?(?:www\.)?(?:instagram\.com|instagr\.am|ig\.me\/m)\/([^/?#\s]+)/i);
  if (urlMatch && urlMatch[1]) {
    raw = urlMatch[1];
  }

  raw = raw.replace(/^@+/, '').replace(/\/+$/, '').toLowerCase();
  if (!raw || RESERVED_IG_SEGMENTS.has(raw)) return '';
  if (!/^[a-z0-9._]{1,30}$/.test(raw)) return '';
  return raw;
}

export function buildInstagramDmUrl(handle: string): string {
  const clean = normalizeInstagramHandle(handle);
  return clean ? `https://ig.me/m/${encodeURIComponent(clean)}` : '';
}

export function buildInstagramProfileUrl(handle: string): string {
  const clean = normalizeInstagramHandle(handle);
  return clean ? `https://www.instagram.com/${encodeURIComponent(clean)}/` : '';
}

export function deduplicateLeads(
  existingProspects: Pick<Prospect, 'companyName' | 'email' | 'website'>[],
  incomingLeads: DiscoveredLead[]
): DiscoveredLead[] {
  const seenEmails = new Set<string>();
  const seenDomains = new Set<string>();
  const seenNames = new Set<string>();

  for (const p of existingProspects) {
    if (p.email.trim()) seenEmails.add(p.email.trim().toLowerCase());
    const domain = normalizeLeadWebsiteKey(p.website);
    if (domain) seenDomains.add(domain);
    if (p.companyName.trim()) seenNames.add(p.companyName.trim().toLowerCase());
  }

  const unique: DiscoveredLead[] = [];
  for (const lead of incomingLeads) {
    const cleanCompany = clampString(lead.companyName, BLUEPRINT_LIMITS.companyName);
    if (!cleanCompany) continue;

    const cleanEmail = clampString(lead.email, BLUEPRINT_LIMITS.email).toLowerCase();
    const cleanDomain = normalizeLeadWebsiteKey(lead.website);
    const cleanNameKey = cleanCompany.toLowerCase();

    if (cleanEmail && seenEmails.has(cleanEmail)) continue;
    if (cleanDomain && seenDomains.has(cleanDomain)) continue;
    if (seenNames.has(cleanNameKey)) continue;

    if (cleanEmail) seenEmails.add(cleanEmail);
    if (cleanDomain) seenDomains.add(cleanDomain);
    seenNames.add(cleanNameKey);

    const ytChannelUrl = clampString(
      normalizeYouTubeChannelUrl(lead.youtubeChannelUrl) ||
        normalizeYouTubeChannelUrl(lead.sourceUrl) ||
        normalizeYouTubeChannelUrl(lead.website) ||
        normalizeYouTubeChannelUrl(lead.youtubeHandle),
      BLUEPRINT_LIMITS.youtubeChannelUrl
    );
    const ytHandle = clampString(
      extractYouTubeHandle(lead.youtubeHandle || ytChannelUrl),
      BLUEPRINT_LIMITS.youtubeHandle
    );

    unique.push({
      companyName: cleanCompany,
      contactName: clampString(lead.contactName, BLUEPRINT_LIMITS.contactName),
      contactRole: clampString(lead.contactRole, BLUEPRINT_LIMITS.contactRole),
      email: cleanEmail,
      website: clampString(lead.website, BLUEPRINT_LIMITS.website),
      location: clampString(lead.location, BLUEPRINT_LIMITS.location),
      fitReason: clampString(lead.fitReason, BLUEPRINT_LIMITS.fitReason),
      sourceUrl: clampString(lead.sourceUrl, BLUEPRINT_LIMITS.sourceUrl),
      sourceEngine: lead.sourceEngine,
      emailSubject: clampString(lead.emailSubject, BLUEPRINT_LIMITS.emailSubject),
      emailBody: clampString(lead.emailBody, BLUEPRINT_LIMITS.emailBody),
      instagramHandle: normalizeInstagramHandle(lead.instagramHandle),
      instagramMessage: clampString(lead.instagramMessage, BLUEPRINT_LIMITS.instagramMessage),
      youtubeChannelUrl: ytChannelUrl,
      youtubeHandle: ytHandle,
      youtubeComment: ytChannelUrl
        ? clampString(lead.youtubeComment, BLUEPRINT_LIMITS.youtubeComment)
        : '',
    });
  }

  return unique;
}

export const DEFAULT_AUTOMATION_OFFER =
  'I build Make & AI workflow automations that help businesses and YouTube creators automate messaging, customer emails, and daily follow-ups.';

export function sanitizeCampaignInput(input: {
  ownerId: string;
  name: string;
  targetAudience: string;
  offerSummary: string;
  senderName: string;
  searchProvider: SearchProvider;
  autoDraft: boolean;
  youtubeCommentStyle?: string;
  autopilotEnabled?: boolean;
  keywordIntervalMinutes?: number;
  emailIntervalMinutes?: number;
  emailsPerBatch?: number;
  keywordQueue?: string[];
  usedKeywords?: string[];
  lastKeywordAtIso?: string;
  lastEmailRunAtIso?: string;
}) {
  const clampNum = (val: unknown, fallback: number, min: number, max: number) => {
    const n = typeof val === 'number' ? val : Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(Math.max(Math.round(n), min), max);
  };
  const cleanList = (arr: unknown, maxItems: number): string[] => {
    if (!Array.isArray(arr)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of arr) {
      const k = clampString(item, 160).replace(/\s+/g, ' ');
      if (k.length < 2) continue;
      const lower = k.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      out.push(k);
      if (out.length >= maxItems) break;
    }
    return out;
  };

  return {
    ownerId: clampString(input.ownerId, BLUEPRINT_LIMITS.id),
    name: clampString(input.name, BLUEPRINT_LIMITS.campaignName) || 'Untitled Campaign',
    targetAudience:
      clampString(input.targetAudience, BLUEPRINT_LIMITS.targetAudience) ||
      'Growing businesses managing messaging, emailing, and customer workflows manually',
    offerSummary: clampString(input.offerSummary, BLUEPRINT_LIMITS.offerSummary) || DEFAULT_AUTOMATION_OFFER,
    senderName: clampString(input.senderName, BLUEPRINT_LIMITS.senderName) || 'Founder',
    searchProvider:
      input.searchProvider === 'all'
        ? 'all'
        : input.searchProvider === 'web_only'
        ? 'web_only'
        : input.searchProvider === 'gemini_search'
        ? 'gemini_search'
        : input.searchProvider === 'both'
        ? 'both'
        : input.searchProvider === 'exa'
        ? 'exa'
        : input.searchProvider === 'firecrawl'
        ? 'firecrawl'
        : input.searchProvider === 'youtube'
        ? 'youtube'
        : input.searchProvider === 'instagram'
        ? 'all'
        : 'tavily',
    autoDraft: Boolean(input.autoDraft),
    youtubeCommentStyle:
      clampString(input.youtubeCommentStyle, BLUEPRINT_LIMITS.youtubeCommentStyle) ||
      DEFAULT_YOUTUBE_COMMENT_STYLE,
    autopilotEnabled: Boolean(input.autopilotEnabled),
    keywordIntervalMinutes: clampNum(input.keywordIntervalMinutes, 5, 5, 1440),
    emailIntervalMinutes: clampNum(input.emailIntervalMinutes, 5, 5, 1440),
    emailsPerBatch: clampNum(input.emailsPerBatch, 100, 1, 100),
    keywordQueue: cleanList(input.keywordQueue, 30),
    usedKeywords: cleanList(input.usedKeywords, 40),
    lastKeywordAtIso: clampString(input.lastKeywordAtIso, 40),
    lastEmailRunAtIso: clampString(input.lastEmailRunAtIso, 40),
  } as const;
}

export function sanitizeProspectInput(input: {
  ownerId: string;
  campaignId: string;
  companyName: string;
  contactName?: string;
  contactRole?: string;
  email?: string;
  website?: string;
  location?: string;
  fitReason?: string;
  sourceUrl?: string;
  sourceEngine?: SourceEngine;
  status?: ProspectStatus;
  emailSubject?: string;
  emailBody?: string;
  gmailMessageId?: string;
  gmailThreadId?: string;
  sentAtIso?: string;
  replySnippet?: string;
  instagramHandle?: string;
  instagramMessage?: string;
  instagramStatus?: InstagramStatus;
  instagramSentAtIso?: string;
  youtubeChannelUrl?: string;
  youtubeHandle?: string;
  youtubeComment?: string;
  youtubeStatus?: YouTubeCommentStatus;
  youtubeCommentedAtIso?: string;
  youtubeVideoId?: string;
  youtubeCommentId?: string;
}) {
  const validEngines: SourceEngine[] = [
    'tavily',
    'exa',
    'firecrawl',
    'gemini_search',
    'gemini_tavily',
    'youtube',
    'instagram',
    'sample',
  ];
  const validStatuses: ProspectStatus[] = [
    'discovered',
    'drafted',
    'queued',
    'sent',
    'replied',
    'bounced',
    'archived',
  ];
  const validIgStatuses: InstagramStatus[] = ['none', 'drafted', 'sent'];
  const validYtStatuses: YouTubeCommentStatus[] = ['none', 'drafted', 'commented'];

  const sourceEngine: SourceEngine =
    input.sourceEngine && validEngines.includes(input.sourceEngine)
      ? input.sourceEngine
      : 'tavily';

  const status: ProspectStatus =
    input.status && validStatuses.includes(input.status)
      ? input.status
      : 'discovered';

  const cleanIgHandle = normalizeInstagramHandle(input.instagramHandle);
  const cleanIgMessage = clampString(input.instagramMessage, BLUEPRINT_LIMITS.instagramMessage);
  const instagramStatus: InstagramStatus =
    input.instagramStatus && validIgStatuses.includes(input.instagramStatus)
      ? input.instagramStatus
      : cleanIgHandle && cleanIgMessage
      ? 'drafted'
      : 'none';

  const safeWebsite = clampString(toSafeExternalHref(input.website), BLUEPRINT_LIMITS.website);
  const safeSourceUrl = clampString(toSafeExternalHref(input.sourceUrl), BLUEPRINT_LIMITS.sourceUrl);

  const cleanYtUrl = clampString(
    normalizeYouTubeChannelUrl(input.youtubeChannelUrl) ||
      normalizeYouTubeChannelUrl(safeSourceUrl) ||
      normalizeYouTubeChannelUrl(safeWebsite) ||
      normalizeYouTubeChannelUrl(input.youtubeHandle),
    BLUEPRINT_LIMITS.youtubeChannelUrl
  );
  const cleanYtHandle = clampString(
    extractYouTubeHandle(input.youtubeHandle || cleanYtUrl),
    BLUEPRINT_LIMITS.youtubeHandle
  );
  const cleanYtComment = clampString(input.youtubeComment, BLUEPRINT_LIMITS.youtubeComment);
  const youtubeStatus: YouTubeCommentStatus =
    input.youtubeStatus && validYtStatuses.includes(input.youtubeStatus)
      ? input.youtubeStatus
      : cleanYtUrl && cleanYtComment
      ? 'drafted'
      : 'none';
  const cleanYtVideoId = clampString(
    extractYouTubeVideoId(input.youtubeVideoId) || input.youtubeVideoId,
    BLUEPRINT_LIMITS.youtubeVideoId
  );

  return {
    ownerId: clampString(input.ownerId, BLUEPRINT_LIMITS.id),
    campaignId: clampString(input.campaignId, BLUEPRINT_LIMITS.id),
    companyName: clampString(input.companyName, BLUEPRINT_LIMITS.companyName) || 'Unknown Company',
    contactName: clampString(input.contactName, BLUEPRINT_LIMITS.contactName),
    contactRole: clampString(input.contactRole, BLUEPRINT_LIMITS.contactRole),
    email: clampString(input.email, BLUEPRINT_LIMITS.email).toLowerCase(),
    website: safeWebsite,
    location: clampString(input.location, BLUEPRINT_LIMITS.location),
    fitReason: clampString(input.fitReason, BLUEPRINT_LIMITS.fitReason),
    sourceUrl: safeSourceUrl,
    sourceEngine,
    status,
    emailSubject: clampString(input.emailSubject, BLUEPRINT_LIMITS.emailSubject),
    emailBody: clampString(input.emailBody, BLUEPRINT_LIMITS.emailBody),
    gmailMessageId: clampString(input.gmailMessageId, BLUEPRINT_LIMITS.gmailId),
    gmailThreadId: clampString(input.gmailThreadId, BLUEPRINT_LIMITS.gmailId),
    sentAtIso: clampString(input.sentAtIso, BLUEPRINT_LIMITS.sentAtIso),
    replySnippet: clampString(input.replySnippet, BLUEPRINT_LIMITS.replySnippet),
    instagramHandle: cleanIgHandle,
    instagramMessage: cleanIgMessage,
    instagramStatus,
    instagramSentAtIso: clampString(input.instagramSentAtIso, BLUEPRINT_LIMITS.sentAtIso),
    youtubeChannelUrl: cleanYtUrl,
    youtubeHandle: cleanYtHandle,
    youtubeComment: cleanYtComment,
    youtubeStatus,
    youtubeCommentedAtIso: clampString(input.youtubeCommentedAtIso, BLUEPRINT_LIMITS.sentAtIso),
    youtubeVideoId: cleanYtVideoId,
    youtubeCommentId: clampString(input.youtubeCommentId, BLUEPRINT_LIMITS.youtubeCommentId),
  };
}

export function buildMimeEmail(params: {
  to: string;
  subject: string;
  body: string;
  fromName?: string;
}): string {
  const cleanTo = params.to.replace(/[\r\n\0]+/g, '').trim();
  const cleanSubject = params.subject.replace(/[\r\n\0]+/g, ' ').trim();
  const cleanFromName = (params.fromName ?? '').replace(/[\r\n\0"]+/g, '').trim();
  const cleanBody = params.body.replace(/\0/g, '').replace(/\r?\n/g, '\r\n');

  const encodedSubject = /[^\x20-\x7E]/.test(cleanSubject)
    ? `=?UTF-8?B?${Buffer.from(cleanSubject, 'utf8').toString('base64')}?=`
    : cleanSubject;

  const headers: string[] = [];
  if (cleanFromName) {
    const formattedFrom = /[^\x20-\x7E]/.test(cleanFromName)
      ? `=?UTF-8?B?${Buffer.from(cleanFromName, 'utf8').toString('base64')}?= <me>`
      : `"${cleanFromName}" <me>`;
    headers.push(`From: ${formattedFrom}`);
  }
  headers.push(`To: ${cleanTo}`);
  headers.push(`Subject: ${encodedSubject}`);
  headers.push('MIME-Version: 1.0');
  headers.push('Content-Type: text/plain; charset="UTF-8"');
  headers.push('Content-Transfer-Encoding: 7bit');

  const rawMessage = `${headers.join('\r\n')}\r\n\r\n${cleanBody}`;

  return Buffer.from(rawMessage, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function isEmailReadyToSend(p: Prospect): boolean {
  return (
    (p.status === 'drafted' || p.status === 'queued') &&
    isValidEmail(p.email) &&
    Boolean(p.emailSubject.trim()) &&
    Boolean(p.emailBody.trim())
  );
}

export function computePipelineMetrics(prospects: Prospect[]): PipelineMetrics {
  let readyToDraft = 0;
  let readyToSend = 0;
  let sent = 0;
  let replied = 0;
  let instagramFound = 0;
  let instagramSent = 0;
  let youtubeFound = 0;
  let youtubeCommented = 0;

  for (const p of prospects) {
    if (p.status === 'archived') continue;
    if (p.status === 'discovered') readyToDraft += 1;
    if (isEmailReadyToSend(p)) {
      readyToSend += 1;
    }
    if (p.status === 'sent' || p.status === 'replied') {
      sent += 1;
    }
    if (p.status === 'replied') {
      replied += 1;
    }
    if (normalizeInstagramHandle(p.instagramHandle)) {
      instagramFound += 1;
    }
    if (p.instagramStatus === 'sent') {
      instagramSent += 1;
    }
    if (extractYouTubeChannelFromProspect(p)) {
      youtubeFound += 1;
    }
    if (p.youtubeStatus === 'commented') {
      youtubeCommented += 1;
    }
  }

  const activeTotal = prospects.filter((p) => p.status !== 'archived').length;
  const replyRatePct = sent > 0 ? Math.round((replied / sent) * 100) : 0;

  return {
    total: activeTotal,
    readyToDraft,
    readyToSend,
    sent,
    replied,
    replyRatePct,
    instagramFound,
    instagramSent,
    youtubeFound,
    youtubeCommented,
  };
}

export function filterProspects(
  prospects: Prospect[],
  searchQuery: string,
  statusFilter: string
): Prospect[] {
  const q = searchQuery.trim().toLowerCase();
  return prospects.filter((p) => {
    if (statusFilter === 'has_ig') {
      if (!normalizeInstagramHandle(p.instagramHandle)) return false;
    } else if (statusFilter === 'youtube' || statusFilter === 'has_yt') {
      if (
        p.sourceEngine !== 'youtube' &&
        !extractYouTubeChannelFromProspect(p) &&
        !p.sourceUrl.toLowerCase().includes('youtube.com')
      ) {
        return false;
      }
    } else if (statusFilter === 'instagram') {
      if (
        p.sourceEngine !== 'instagram' &&
        !p.sourceUrl.toLowerCase().includes('instagram.com') &&
        !p.website.toLowerCase().includes('instagram.com')
      ) {
        return false;
      }
    } else if (statusFilter !== 'all' && p.status !== statusFilter) {
      return false;
    }
    if (!q) return true;
    return (
      p.companyName.toLowerCase().includes(q) ||
      p.contactName.toLowerCase().includes(q) ||
      p.email.toLowerCase().includes(q) ||
      p.instagramHandle.toLowerCase().includes(q) ||
      (p.youtubeHandle ?? '').toLowerCase().includes(q) ||
      p.location.toLowerCase().includes(q) ||
      p.fitReason.toLowerCase().includes(q)
    );
  });
}

export function createSampleCampaignAndProspects(ownerId: string): {
  campaign: Campaign;
  prospects: Prospect[];
} {
  const campaignId = 'demo_roasters_outreach';
  const campaign: Campaign = {
    id: campaignId,
    ownerId,
    name: 'Make & AI Automation Outreach',
    targetAudience:
      'Independent specialty coffee roasters and YouTube coffee educators handling wholesale emails and comments manually',
    offerSummary: DEFAULT_AUTOMATION_OFFER,
    senderName: 'Alex Rivera',
    searchProvider: 'all',
    autoDraft: true,
    youtubeCommentStyle: DEFAULT_YOUTUBE_COMMENT_STYLE,
  };

  const prospects: Prospect[] = [
    {
      id: 'sample_cascade_roast',
      ownerId,
      campaignId,
      companyName: 'Cascade Crest Roasters',
      contactName: 'Hannah Lin',
      contactRole: 'Head of Wholesale',
      email: 'wholesale@cascadecrest.example.com',
      website: 'https://cascadecrest.example.com',
      location: 'Portland, OR',
      fitReason:
        'Runs an active cafe wholesale program via manual PDF order sheets—strong fit to automate order confirmations, emails, and messaging.',
      sourceUrl: 'https://cascadecrest.example.com/wholesale',
      sourceEngine: 'sample',
      status: 'drafted',
      emailSubject: 'Automating wholesale emails & reorders for Cascade Crest',
      emailBody:
        "Hi Hannah,\n\nI noticed Cascade Crest runs a growing wholesale program across Portland cafes while still coordinating restocks through manual PDF sheets and emails.\n\nI'm a Make & AI agent builder—I help small teams automate repetitive messaging, follow-up emailing, and order workflows so your staff isn't stuck in inbox admin, all at a very reasonable price.\n\nOpen to a quick 10-minute chat on what we could automate for your wholesale desk?\n\nBest,\nAlex Rivera",
      gmailMessageId: '',
      gmailThreadId: '',
      sentAtIso: '',
      replySnippet: '',
      instagramHandle: 'cascadecrestroast',
      instagramMessage:
        "Hi Cascade Crest team — I'm a Make & AI agent builder and noticed your growing Portland wholesale program. I help brands automate their customer messaging, follow-up emails, and order workflows at a reasonable price. Open to seeing how it could save your team hours each week?",
      instagramStatus: 'drafted',
      instagramSentAtIso: '',
      youtubeChannelUrl: 'https://www.youtube.com/@CascadeCrestRoast',
      youtubeHandle: '@CascadeCrestRoast',
      youtubeComment:
        'Great dial-in breakdown on Portland single-origin roasts! Love seeing how hands-on your wholesale team is — let me know if you ever want to automate viewer Q&A and wholesale inquiry follow-ups on Make.',
      youtubeStatus: 'drafted',
      youtubeCommentedAtIso: '',
      youtubeVideoId: '',
      youtubeCommentId: '',
    },
    {
      id: 'sample_sound_beans',
      ownerId,
      campaignId,
      companyName: 'Puget Sound Bean Collective',
      contactName: 'Marcus Vance',
      contactRole: 'Founder',
      email: 'marcus@soundbeans.example.com',
      website: 'https://soundbeans.example.com',
      location: 'Seattle, WA',
      fitReason:
        'Hiring a part-time coordinator for B2B account communication—prime candidate for Make & AI agent messaging and email automation.',
      sourceUrl: 'https://soundbeans.example.com/about',
      sourceEngine: 'sample',
      status: 'discovered',
      emailSubject: '',
      emailBody: '',
      gmailMessageId: '',
      gmailThreadId: '',
      sentAtIso: '',
      replySnippet: '',
      instagramHandle: 'soundbeanscoffee',
      instagramMessage: '',
      instagramStatus: 'none',
      instagramSentAtIso: '',
      youtubeChannelUrl: '',
      youtubeHandle: '',
      youtubeComment: '',
      youtubeStatus: 'none',
      youtubeCommentedAtIso: '',
      youtubeVideoId: '',
      youtubeCommentId: '',
    },
    {
      id: 'sample_willamette_coffee',
      ownerId,
      campaignId,
      companyName: 'Willamette Hearth Coffee',
      contactName: 'Elena Gomez',
      contactRole: 'Operations Lead',
      email: 'hello@willamettehearth.example.com',
      website: 'https://willamettehearth.example.com',
      location: 'Eugene, OR',
      fitReason:
        'Supplies 18 regional restaurants with recurring weekly deliveries that require frequent scheduling messages and follow-up emails.',
      sourceUrl: 'https://willamettehearth.example.com/partners',
      sourceEngine: 'sample',
      status: 'sent',
      emailSubject: 'Automating messaging & client emails at Willamette Hearth',
      emailBody:
        "Hi Elena,\n\nI saw Willamette Hearth coordinates weekly deliveries for 18 regional restaurants. I'm a Make & AI agent builder who helps teams automate recurring client messaging, invoicing reminders, and emailing at a reasonable price.\n\nWorth a brief chat next week?\n\nBest,\nAlex Rivera",
      gmailMessageId: 'demo-msg-101',
      gmailThreadId: 'demo-thr-101',
      sentAtIso: '2026-12-10T16:30:00.000Z',
      replySnippet: '',
      instagramHandle: 'willamettehearth',
      instagramMessage:
        "Hey Elena & team — I'm a Make & AI agent builder and saw you manage 18 restaurant accounts around Eugene. I help businesses automate customer messaging and follow-up emailing at a reasonable price—happy to share a quick workflow idea if helpful.",
      instagramStatus: 'sent',
      instagramSentAtIso: '2026-12-10T16:35:00.000Z',
      youtubeChannelUrl: '',
      youtubeHandle: '',
      youtubeComment: '',
      youtubeStatus: 'none',
      youtubeCommentedAtIso: '',
      youtubeVideoId: '',
      youtubeCommentId: '',
    },
  ];

  return { campaign, prospects };
}

export function getSendableEmailProspects(prospects: Prospect[]): Prospect[] {
  return prospects.filter(isEmailReadyToSend);
}

export async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<PromiseSettledResult<R>[]> {
  if (items.length === 0) return [];
  const safeLimit = Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length));
  const results = new Array<PromiseSettledResult<R>>(items.length);
  let cursor = 0;

  const runners = Array.from({ length: safeLimit }, async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) break;
      try {
        const value = await worker(items[idx], idx);
        results[idx] = { status: 'fulfilled', value };
      } catch (reason) {
        results[idx] = { status: 'rejected', reason };
      }
    }
  });

  await Promise.all(runners);
  return results;
}
