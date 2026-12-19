import type { Campaign, DiscoveredLead, Prospect } from '../types/agent.ts';
import { clampString, isEmailReadyToSend, normalizeDomain } from './outreachLogic.ts';
import {
  extractYouTubeHandle,
  isYouTubeCommentSendable,
  normalizeYouTubeChannelUrl,
} from './youtubeHelpers.ts';

export const AUTOPILOT_LIMITS = {
  maxQueueSize: 30,
  maxUsedSize: 40,
  maxKeywordLength: 160,
  minIntervalMinutes: 5,
  maxIntervalMinutes: 1440,
  minBatchSize: 1,
  maxBatchSize: 100,
  allAtOnceBatchSize: 100,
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
      5,
      AUTOPILOT_LIMITS.minIntervalMinutes,
      AUTOPILOT_LIMITS.maxIntervalMinutes
    ),
    emailIntervalMinutes: clampInt(
      campaign?.emailIntervalMinutes,
      5,
      AUTOPILOT_LIMITS.minIntervalMinutes,
      AUTOPILOT_LIMITS.maxIntervalMinutes
    ),
    emailsPerBatch: clampInt(
      campaign?.emailsPerBatch,
      AUTOPILOT_LIMITS.allAtOnceBatchSize,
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
      5,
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
      5,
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
    AUTOPILOT_LIMITS.allAtOnceBatchSize,
    AUTOPILOT_LIMITS.minBatchSize,
    AUTOPILOT_LIMITS.maxBatchSize
  );
  return prospects
    .filter((p) => p.campaignId === campaignId && isEmailReadyToSend(p))
    .slice(0, limit);
}

const SOCIAL_ONLY_HOSTS = [
  'youtube.com',
  'youtu.be',
  'instagram.com',
  'instagr.am',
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
      if (lead.sourceEngine === 'youtube' || lead.sourceEngine === 'instagram') {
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
  'instagram.com',
  'instagr.am',
  'tiktok.com',
  'twitter.com',
  'x.com',
];

export function isNonYouTubeSocialWebsite(rawUrl: string): boolean {
  const host = normalizeDomain(rawUrl);
  if (!host) return false;
  return NON_AUTOPILOT_SOCIAL_HOSTS.some((social) => host === social || host.endsWith(`.${social}`));
}

export function filterAutopilotWebAndYouTubeLeads(leads: DiscoveredLead[]): DiscoveredLead[] {
  return leads
    .filter((lead) => {
      if (lead.sourceEngine === 'instagram') {
        return false;
      }
      if (lead.sourceEngine === 'youtube') {
        return true;
      }
      const primaryUrl = lead.website.trim() || lead.sourceUrl.trim();
      if (primaryUrl && isNonYouTubeSocialWebsite(primaryUrl)) {
        return false;
      }
      return true;
    })
    .map((lead) => {
      const ytUrl =
        normalizeYouTubeChannelUrl(lead.youtubeChannelUrl) ||
        normalizeYouTubeChannelUrl(lead.sourceUrl) ||
        normalizeYouTubeChannelUrl(lead.website) ||
        normalizeYouTubeChannelUrl(lead.youtubeHandle);
      const ytHandle = extractYouTubeHandle(lead.youtubeHandle || ytUrl);
      return {
        ...lead,
        instagramHandle: '',
        instagramMessage: '',
        youtubeChannelUrl: ytUrl,
        youtubeHandle: ytHandle,
        youtubeComment: ytUrl ? (lead.youtubeComment ?? '') : '',
      };
    });
}

export function selectScheduledYouTubeProspects(
  prospects: Prospect[],
  campaignId: string,
  maxBatch: number = AUTOPILOT_LIMITS.allAtOnceBatchSize
): Prospect[] {
  const limit = clampInt(
    maxBatch,
    AUTOPILOT_LIMITS.allAtOnceBatchSize,
    AUTOPILOT_LIMITS.minBatchSize,
    AUTOPILOT_LIMITS.maxBatchSize
  );

  return prospects
    .filter((p) => p.campaignId === campaignId && isYouTubeCommentSendable(p))
    .slice(0, limit);
}

export const DISPATCH_SYNC_GRACE_MS = 90_000;

export interface AutopilotTickPlanInput {
  autopilotEnabled: boolean;
  lastKeywordAtIso: string | undefined;
  lastEmailRunAtIso: string | undefined;
  keywordIntervalMinutes: number;
  emailIntervalMinutes: number;
  nowMs?: number;
}

export interface AutopilotTickPlan {
  shouldRunKeyword: boolean;
  shouldRunDispatch: boolean;
  shouldDispatchAfterKeyword: (postKeywordNowMs: number, addedProspectsCount: number) => boolean;
}

export function evaluateAutopilotTickPlan(input: AutopilotTickPlanInput): AutopilotTickPlan {
  if (!input.autopilotEnabled) {
    return {
      shouldRunKeyword: false,
      shouldRunDispatch: false,
      shouldDispatchAfterKeyword: () => false,
    };
  }

  const nowMs = input.nowMs ?? Date.now();
  const shouldRunKeyword = isScheduleDue(
    input.lastKeywordAtIso,
    input.keywordIntervalMinutes,
    nowMs
  );
  const shouldRunDispatch = isScheduleDue(
    input.lastEmailRunAtIso,
    input.emailIntervalMinutes,
    nowMs
  );

  return {
    shouldRunKeyword,
    shouldRunDispatch,
    shouldDispatchAfterKeyword: (postKeywordNowMs: number, addedProspectsCount: number) => {
      if (isScheduleDue(input.lastEmailRunAtIso, input.emailIntervalMinutes, postKeywordNowMs)) {
        return true;
      }
      if (addedProspectsCount <= 0) {
        return false;
      }
      const kMin = clampInt(
        input.keywordIntervalMinutes,
        5,
        AUTOPILOT_LIMITS.minIntervalMinutes,
        AUTOPILOT_LIMITS.maxIntervalMinutes
      );
      const eMin = clampInt(
        input.emailIntervalMinutes,
        5,
        AUTOPILOT_LIMITS.minIntervalMinutes,
        AUTOPILOT_LIMITS.maxIntervalMinutes
      );
      if (eMin > kMin) {
        return false;
      }
      const remainingMs = getNextRunRemainingMs(
        input.lastEmailRunAtIso,
        eMin,
        postKeywordNowMs
      );
      return remainingMs <= DISPATCH_SYNC_GRACE_MS;
    },
  };
}

export function formatCombinedDispatchStatus(params: {
  sentCount: number;
  commentedCount: number;
  firstError?: string;
}): string {
  const parts: string[] = [];
  if (params.sentCount > 0) {
    parts.push(`${params.sentCount} ${params.sentCount === 1 ? 'email' : 'emails'}`);
  }
  if (params.commentedCount > 0) {
    parts.push(
      `${params.commentedCount} YouTube ${params.commentedCount === 1 ? 'comment' : 'comments'}`
    );
  }

  if (parts.length > 0) {
    const base = `Dispatched ${parts.join(' and ')} automatically on schedule.`;
    return params.firstError ? `${base} (${params.firstError})` : base;
  }

  return params.firstError ? params.firstError : '';
}

