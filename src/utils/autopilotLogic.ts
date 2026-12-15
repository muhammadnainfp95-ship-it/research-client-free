import type { Campaign, DiscoveredLead, FacebookThreadSummary, Prospect } from '../types/agent.ts';
import { clampString, isValidEmail, normalizeDomain } from './outreachLogic.ts';
import {
  extractFacebookHandleFromProspect,
  isValidPsid,
  normalizeFacebookHandle,
} from './facebookHelpers.ts';

export const AUTOPILOT_LIMITS = {
  maxQueueSize: 30,
  maxUsedSize: 40,
  maxKeywordLength: 160,
  minIntervalMinutes: 5,
  maxIntervalMinutes: 1440,
  minBatchSize: 1,
  maxBatchSize: 10,
} as const;

export interface NormalizedAutopilotConfig {
  autopilotEnabled: boolean;
  keywordIntervalMinutes: number;
  emailIntervalMinutes: number;
  emailsPerBatch: number;
  keywordQueue: string[];
  usedKeywords: string[];
  lastKeywordAtIso: string;
  lastEmailRunAtIso: string;
}

export function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  const rounded = Math.round(num);
  return Math.min(Math.max(rounded, min), max);
}

export function sanitizeKeywordList(
  rawList: unknown,
  maxItems: number,
  excludeLowerSet?: Set<string>
): string[] {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set<string>();
  const clean: string[] = [];

  for (const item of rawList) {
    const trimmed = clampString(item, AUTOPILOT_LIMITS.maxKeywordLength).replace(/\s+/g, ' ');
    if (trimmed.length < 2) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    if (excludeLowerSet?.has(key)) continue;
    seen.add(key);
    clean.push(trimmed);
    if (clean.length >= maxItems) break;
  }

  return clean;
}

const COFFEE_NICHE_REGEX =
  /\b(coffee|roaster|roasters|roasting|espresso|cafe|cafes|barista|latte)\b/i;

export function isCoffeeNicheKeyword(keyword: string): boolean {
  return COFFEE_NICHE_REGEX.test(keyword);
}

export function sanitizeMixedKeywords(
  rawList: unknown,
  maxItems: number,
  excludeLowerSet?: Set<string>,
  options: { excludeCoffee?: boolean } = {}
): string[] {
  const sanitized = sanitizeKeywordList(rawList, Math.max(maxItems * 2, maxItems), excludeLowerSet);
  if (!options.excludeCoffee) {
    return sanitized.slice(0, maxItems);
  }
  const nonCoffee = sanitized.filter((kw) => !isCoffeeNicheKeyword(kw));
  if (nonCoffee.length > 0) {
    return nonCoffee.slice(0, maxItems);
  }
  return sanitized.slice(0, maxItems);
}

export function normalizeAutopilotConfig(
  campaign: Partial<Campaign> | null | undefined
): NormalizedAutopilotConfig {
  return {
    autopilotEnabled: Boolean(campaign?.autopilotEnabled),
    keywordIntervalMinutes: clampInt(
      campaign?.keywordIntervalMinutes,
      60,
      AUTOPILOT_LIMITS.minIntervalMinutes,
      AUTOPILOT_LIMITS.maxIntervalMinutes
    ),
    emailIntervalMinutes: clampInt(
      campaign?.emailIntervalMinutes,
      30,
      AUTOPILOT_LIMITS.minIntervalMinutes,
      AUTOPILOT_LIMITS.maxIntervalMinutes
    ),
    emailsPerBatch: clampInt(
      campaign?.emailsPerBatch,
      2,
      AUTOPILOT_LIMITS.minBatchSize,
      AUTOPILOT_LIMITS.maxBatchSize
    ),
    keywordQueue: sanitizeKeywordList(campaign?.keywordQueue, AUTOPILOT_LIMITS.maxQueueSize),
    usedKeywords: sanitizeKeywordList(campaign?.usedKeywords, AUTOPILOT_LIMITS.maxUsedSize),
    lastKeywordAtIso: clampString(campaign?.lastKeywordAtIso, 40),
    lastEmailRunAtIso: clampString(campaign?.lastEmailRunAtIso, 40),
  };
}

export function mergeResearchedKeywords(
  currentQueue: string[],
  usedKeywords: string[],
  incomingKeywords: string[],
  currentAudience = ''
): string[] {
  const existingSet = new Set<string>(
    [...currentQueue, ...usedKeywords, currentAudience]
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean)
  );
  const additions = sanitizeKeywordList(
    incomingKeywords,
    AUTOPILOT_LIMITS.maxQueueSize,
    existingSet
  );
  return sanitizeKeywordList(
    [...currentQueue, ...additions],
    AUTOPILOT_LIMITS.maxQueueSize
  );
}

export function consumeNextKeyword(
  queue: string[],
  usedKeywords: string[]
): { nextKeyword: string | null; nextQueue: string[]; nextUsed: string[] } {
  const cleanQueue = sanitizeKeywordList(queue, AUTOPILOT_LIMITS.maxQueueSize);
  if (cleanQueue.length === 0) {
    return {
      nextKeyword: null,
      nextQueue: [],
      nextUsed: sanitizeKeywordList(usedKeywords, AUTOPILOT_LIMITS.maxUsedSize),
    };
  }

  const [nextKeyword, ...restQueue] = cleanQueue;
  const cleanUsed = sanitizeKeywordList(
    [nextKeyword, ...usedKeywords],
    AUTOPILOT_LIMITS.maxUsedSize
  );

  return {
    nextKeyword,
    nextQueue: restQueue,
    nextUsed: cleanUsed,
  };
}

export function isScheduleDue(
  lastRunIso: string | undefined,
  intervalMinutes: number,
  nowMs = Date.now()
): boolean {
  const safeIntervalMs =
    clampInt(
      intervalMinutes,
      60,
      AUTOPILOT_LIMITS.minIntervalMinutes,
      AUTOPILOT_LIMITS.maxIntervalMinutes
    ) * 60_000;

  if (!lastRunIso || !lastRunIso.trim()) return true;
  const parsed = Date.parse(lastRunIso);
  if (!Number.isFinite(parsed)) return true;
  return nowMs - parsed >= safeIntervalMs;
}

export function getNextRunRemainingMs(
  lastRunIso: string | undefined,
  intervalMinutes: number,
  nowMs = Date.now()
): number {
  const safeIntervalMs =
    clampInt(
      intervalMinutes,
      60,
      AUTOPILOT_LIMITS.minIntervalMinutes,
      AUTOPILOT_LIMITS.maxIntervalMinutes
    ) * 60_000;

  if (!lastRunIso || !lastRunIso.trim()) return 0;
  const parsed = Date.parse(lastRunIso);
  if (!Number.isFinite(parsed)) return 0;
  const elapsed = nowMs - parsed;
  return Math.max(0, safeIntervalMs - elapsed);
}

export function formatRemainingDuration(remainingMs: number): string {
  if (remainingMs <= 0) return 'Due now';
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  }
  return `${seconds}s`;
}

export function selectScheduledEmailProspects(
  prospects: Prospect[],
  campaignId: string,
  maxBatch: number
): Prospect[] {
  const limit = clampInt(
    maxBatch,
    2,
    AUTOPILOT_LIMITS.minBatchSize,
    AUTOPILOT_LIMITS.maxBatchSize
  );
  return prospects
    .filter(
      (p) =>
        p.campaignId === campaignId &&
        (p.status === 'drafted' || p.status === 'queued') &&
        isValidEmail(p.email) &&
        Boolean(p.emailSubject.trim()) &&
        Boolean(p.emailBody.trim())
    )
    .slice(0, limit);
}

const SOCIAL_ONLY_HOSTS = [
  'youtube.com',
  'youtu.be',
  'instagram.com',
  'instagr.am',
  'facebook.com',
  'fb.com',
  'tiktok.com',
  'twitter.com',
  'x.com',
];

export function isSocialPlatformWebsite(rawUrl: string): boolean {
  const host = normalizeDomain(rawUrl);
  if (!host) return false;
  return SOCIAL_ONLY_HOSTS.some((social) => host === social || host.endsWith(`.${social}`));
}

export function filterWebOnlyEmailLeads(leads: DiscoveredLead[]): DiscoveredLead[] {
  return leads
    .filter((lead) => {
      if (
        lead.sourceEngine === 'youtube' ||
        lead.sourceEngine === 'instagram' ||
        lead.sourceEngine === 'facebook'
      ) {
        return false;
      }
      const primaryUrl = lead.website.trim() || lead.sourceUrl.trim();
      if (primaryUrl && isSocialPlatformWebsite(primaryUrl)) {
        return false;
      }
      return true;
    })
    .map((lead) => ({
      ...lead,
      instagramHandle: '',
      instagramMessage: '',
    }));
}

const NON_AUTOPILOT_SOCIAL_HOSTS = [
  'youtube.com',
  'youtu.be',
  'instagram.com',
  'instagr.am',
  'tiktok.com',
  'twitter.com',
  'x.com',
];

export function isNonFacebookSocialWebsite(rawUrl: string): boolean {
  const host = normalizeDomain(rawUrl);
  if (!host) return false;
  return NON_AUTOPILOT_SOCIAL_HOSTS.some((social) => host === social || host.endsWith(`.${social}`));
}

export function filterAutopilotWebAndFacebookLeads(leads: DiscoveredLead[]): DiscoveredLead[] {
  return leads
    .filter((lead) => {
      if (lead.sourceEngine === 'youtube' || lead.sourceEngine === 'instagram') {
        return false;
      }
      const primaryUrl = lead.website.trim() || lead.sourceUrl.trim();
      if (primaryUrl && isNonFacebookSocialWebsite(primaryUrl)) {
        return false;
      }
      return true;
    })
    .map((lead) => {
      const fbHandle = normalizeFacebookHandle(
        lead.facebookHandle || lead.website || lead.sourceUrl
      );
      return {
        ...lead,
        instagramHandle: '',
        instagramMessage: '',
        facebookHandle: fbHandle,
        facebookMessage: fbHandle ? (lead.facebookMessage ?? '') : '',
      };
    });
}

export function selectScheduledFacebookProspects(
  prospects: Prospect[],
  campaignId: string,
  maxBatch = 5,
  apiOnly = false
): Prospect[] {
  const limit = clampInt(
    maxBatch,
    5,
    AUTOPILOT_LIMITS.minBatchSize,
    AUTOPILOT_LIMITS.maxBatchSize
  );

  return prospects
    .filter((p) => {
      if (p.campaignId !== campaignId) return false;
      if (p.status === 'archived' || p.facebookStatus === 'sent') return false;
      if (!Boolean((p.facebookMessage ?? '').trim())) return false;
      const hasPsid = isValidPsid(p.facebookPsid ?? '');
      if (apiOnly) return hasPsid;
      return hasPsid || Boolean(extractFacebookHandleFromProspect(p));
    })
    .sort((a, b) => {
      const aApi = isValidPsid(a.facebookPsid ?? '') ? 1 : 0;
      const bApi = isValidPsid(b.facebookPsid ?? '') ? 1 : 0;
      return bApi - aApi;
    })
    .slice(0, limit);
}

function normalizeMatchText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function matchFacebookThreadToProspect(
  prospect: Prospect,
  threads: FacebookThreadSummary[]
): FacebookThreadSummary | null {
  if (!threads || threads.length === 0) return null;
  const targets = [
    normalizeMatchText(prospect.companyName),
    normalizeMatchText(prospect.contactName),
    normalizeMatchText(extractFacebookHandleFromProspect(prospect)),
  ].filter((t) => t.length >= 4);

  if (targets.length === 0) return null;

  const matches = threads.filter((thread) => {
    if (!isValidPsid(thread.psid)) return false;
    const participant = normalizeMatchText(thread.participantName);
    if (participant.length < 4) return false;
    return targets.some((target) => participant === target || participant.includes(target) || target.includes(participant));
  });

  return matches.length === 1 ? matches[0] : null;
}
