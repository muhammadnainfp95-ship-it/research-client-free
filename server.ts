import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, ThinkingLevel, Type, type GenerateContentParameters } from '@google/genai';
import {
  BLUEPRINT_LIMITS,
  buildMimeEmail,
  clampString,
  isValidEmail,
  normalizeInstagramHandle,
  runWithConcurrency,
  safeParseJsonFromModel,
} from './src/utils/outreachLogic.ts';
import {
  DEFAULT_YOUTUBE_COMMENT_STYLE,
  buildYouTubeChannelVideosUrl,
  buildYouTubeWatchUrl,
  extractYouTubeChannelFromHtml,
  extractYouTubeHandle,
  extractYouTubeVideoId,
  extractYouTubeVideoInfoFromHtml,
  formatYouTubeCommentTemplate,
  hasCustomCommentTemplateTokens,
  hasUnresolvedTemplateTokens,
  normalizeYouTubeChannelUrl,
  type YouTubeLatestVideoInfo,
} from './src/utils/youtubeHelpers.ts';
import type {
  DiscoveredLead,
  DiscoverySource,
  SearchProvider,
  SourceEngine,
} from './src/types/agent.ts';
import {
  interleaveLeadsByChannel,
  resolveUnifiedSourceEngine,
  summarizeDiscoveredChannels,
} from './src/utils/discoveryMerge.ts';
import {
  buildYouTubeSearchQuery,
  buildYouTubeSearchUrl,
  isEducationalYouTubeTopic,
  parseYouTubeAboutPage,
  parseYouTubeRssUploadStats,
  parseYouTubeSearchChannels,
  rankYouTubeChannelsByActivity,
  type YouTubeAboutDetails,
  type YouTubeChannelCandidate,
  type YouTubeRssUploadStats,
} from './src/utils/youtubeParser.ts';
import {
  extractContactPageUrls,
  extractEmailsFromTextOrHtml,
  extractFirstYouTubeVideoUrl,
  extractInstagramHandleFromHtml,
  isAcceptablePublicEmail,
  isSafePublicHttpUrl,
  normalizeDomainHost,
} from './src/utils/emailFinder.ts';
import {
  filterAutopilotWebAndYouTubeLeads,
  filterWebOnlyEmailLeads,
  isCoffeeNicheKeyword,
  isNonYouTubeSocialWebsite,
  isSocialPlatformWebsite,
  sanitizeMixedKeywords,
} from './src/utils/autopilotLogic.ts';
import {
  deduplicateWebHits,
  normalizeExaResults,
  normalizeFirecrawlResults,
  type ExaApiResultItem,
  type ExternalWebSearchEngine,
  type FirecrawlApiResultItem,
  type NormalizedWebHit,
} from './src/utils/webSearchProviders.ts';
import { QuotaCooldownTracker } from './src/utils/geminiHelpers.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PRIMARY_FREE_MODEL = 'gemini-4-hydrogen';
const LITE_FREE_MODEL = 'gemini-3.5-flash-lite';
const QUOTA_COOLDOWN_MS = 5 * 60_000;
const TRANSIENT_COOLDOWN_MS = 60_000;
const geminiCooldowns = new QuotaCooldownTracker();

function isQuotaOrRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.toLowerCase().includes('quota') ||
    msg.toLowerCase().includes('rate limit')
  );
}

function isTransientOrQuotaError(err: unknown): boolean {
  if (isQuotaOrRateLimitError(err)) return true;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('deadline') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('aborted') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('500') ||
    msg.includes('internal')
  );
}

function isAuthKeyError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('API_KEY_INVALID') ||
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('403')
  );
}

function formatUpstreamGeminiError(err: unknown): { status: number; code: string; message: string } {
  if (err instanceof Error && err.message === 'GEMINI_API_KEY_MISSING') {
    return {
      status: 500,
      code: 'GEMINI_API_KEY_MISSING',
      message: 'GEMINI_API_KEY is missing. Configure it in Settings > Secrets.',
    };
  }
  if (err instanceof Error && err.message === 'TAVILY_API_KEY_MISSING') {
    return {
      status: 400,
      code: 'TAVILY_API_KEY_MISSING',
      message:
        'Tavily API key is not configured in Settings > Secrets. Add TAVILY_API_KEY or switch to All Channels / Gemini Web Search.',
    };
  }
  if (err instanceof Error && err.message === 'EXA_API_KEY_MISSING') {
    return {
      status: 400,
      code: 'EXA_API_KEY_MISSING',
      message:
        'Exa API key is not configured in Settings > Secrets. Add EXA_API_KEY or switch to All Channels / Gemini Web Search.',
    };
  }
  if (err instanceof Error && err.message === 'FIRECRAWL_API_KEY_MISSING') {
    return {
      status: 400,
      code: 'FIRECRAWL_API_KEY_MISSING',
      message:
        'Firecrawl API key is not configured in Settings > Secrets. Add FIRECRAWL_API_KEY or switch to All Channels / Gemini Web Search.',
    };
  }
  if (isQuotaOrRateLimitError(err)) {
    const hasTavily = Boolean(process.env.TAVILY_API_KEY);
    return {
      status: 429,
      code: 'GEMINI_QUOTA_EXCEEDED',
      message: hasTavily
        ? 'Gemini free-tier quota reached. Switch Web Search Engine to Tavily Web Search or wait 30–60 seconds and try again.'
        : 'Gemini free-tier rate limit or daily quota reached. Wait 30–60 seconds and try again, or add a free TAVILY_API_KEY in Settings > Secrets.',
    };
  }
  if (isTransientOrQuotaError(err)) {
    return {
      status: 503,
      code: 'GEMINI_TEMPORARILY_UNAVAILABLE',
      message: 'Gemini free-tier model is experiencing temporary high demand. Please retry in a few seconds.',
    };
  }
  if (isAuthKeyError(err)) {
    return {
      status: 403,
      code: 'GEMINI_AUTH_ERROR',
      message: 'Gemini API key was rejected. Please verify your key in Settings > Secrets.',
    };
  }
  return {
    status: 500,
    code: 'AGENT_ERROR',
    message: err instanceof Error ? err.message : 'Unexpected agent error',
  };
}

function usesGoogleSearchTool(params: Omit<GenerateContentParameters, 'model'>): boolean {
  const tools = params.config?.tools;
  if (!Array.isArray(tools)) return false;
  return tools.some((t) => Boolean(t && typeof t === 'object' && 'googleSearch' in t));
}

function usesGroundedTool(params: Omit<GenerateContentParameters, 'model'>): boolean {
  const tools = params.config?.tools;
  if (!Array.isArray(tools)) return false;
  return tools.some(
    (t) => Boolean(t && typeof t === 'object' && ('googleSearch' in t || 'urlContext' in t))
  );
}

async function generateContentWithFreeFallbackResult(
  ai: GoogleGenAI,
  params: Omit<GenerateContentParameters, 'model'>
) {
  const hasGoogleSearch = usesGoogleSearchTool(params);
  if (hasGoogleSearch && geminiCooldowns.isCoolingDown('googleSearch')) {
    throw new Error('429 RESOURCE_EXHAUSTED: Google Search grounding quota cooldown active.');
  }

  const timeoutMs = usesGroundedTool(params) ? 22_000 : 15_000;
  const runModel = (model: typeof PRIMARY_FREE_MODEL | typeof LITE_FREE_MODEL) =>
    ai.models.generateContent({
      model,
      ...params,
      config: {
        ...params.config,
        thinkingConfig: {
          thinkingLevel:
            model === PRIMARY_FREE_MODEL ? ThinkingLevel.LOW : ThinkingLevel.MINIMAL,
        },
        abortSignal: params.config?.abortSignal ?? AbortSignal.timeout(timeoutMs),
      },
    });

  if (!geminiCooldowns.isCoolingDown('primaryModel')) {
    try {
      const response = await runModel(PRIMARY_FREE_MODEL);
      return { response, model: PRIMARY_FREE_MODEL };
    } catch (err) {
      if (!isTransientOrQuotaError(err)) {
        throw err;
      }
      geminiCooldowns.trip(
        'primaryModel',
        isQuotaOrRateLimitError(err) ? QUOTA_COOLDOWN_MS : TRANSIENT_COOLDOWN_MS
      );
    }
  }

  // Fallback to free Flash-Lite model (separate free-tier quota bucket)
  try {
    const response = await runModel(LITE_FREE_MODEL);
    return { response, model: LITE_FREE_MODEL };
  } catch (fallbackErr) {
    if (hasGoogleSearch && isQuotaOrRateLimitError(fallbackErr)) {
      geminiCooldowns.trip('googleSearch', QUOTA_COOLDOWN_MS);
    }
    if (!isQuotaOrRateLimitError(fallbackErr) && isTransientOrQuotaError(fallbackErr)) {
      await new Promise((resolve) => setTimeout(resolve, 900));
      const response = await runModel(LITE_FREE_MODEL);
      return { response, model: LITE_FREE_MODEL };
    }
    throw fallbackErr;
  }
}

async function generateContentWithFreeFallback(
  ai: GoogleGenAI,
  params: Omit<GenerateContentParameters, 'model'>
) {
  const { response } = await generateContentWithFreeFallbackResult(ai, params);
  return response;
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY_MISSING');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

interface TavilyResultItem {
  title?: string;
  url?: string;
  content?: string;
  score?: number;
}

interface TavilySearchResponse {
  results?: TavilyResultItem[];
  error?: string;
}

async function runTavilySearch(query: string, maxResults = 8): Promise<TavilyResultItem[]> {
  const tavilyKey = process.env.TAVILY_API_KEY;
  if (!tavilyKey) {
    throw new Error('TAVILY_API_KEY_MISSING');
  }

  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: tavilyKey,
      query,
      search_depth: 'basic', // Free tier friendly: 1 credit per search
      include_answer: false,
      include_raw_content: false,
      max_results: Math.min(Math.max(maxResults, 3), 10),
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Tavily search failed (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as TavilySearchResponse;
  return data.results ?? [];
}

async function runExaSearch(query: string, maxResults = 6): Promise<NormalizedWebHit[]> {
  const exaKey = process.env.EXA_API_KEY;
  if (!exaKey) {
    throw new Error('EXA_API_KEY_MISSING');
  }

  const res = await fetch('https://api.exa.ai/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': exaKey,
    },
    body: JSON.stringify({
      query,
      numResults: Math.min(Math.max(maxResults, 2), 10),
      contents: {
        text: { maxCharacters: 1200 },
      },
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Exa search failed (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as { results?: ExaApiResultItem[] };
  return normalizeExaResults(data.results);
}

async function runFirecrawlSearch(query: string, maxResults = 5): Promise<NormalizedWebHit[]> {
  const fcKey = process.env.FIRECRAWL_API_KEY;
  if (!fcKey) {
    throw new Error('FIRECRAWL_API_KEY_MISSING');
  }

  const res = await fetch('https://api.firecrawl.dev/v1/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${fcKey}`,
    },
    body: JSON.stringify({
      query,
      limit: Math.min(Math.max(maxResults, 2), 8),
      scrapeOptions: {
        formats: ['markdown'],
      },
    }),
    signal: AbortSignal.timeout(12_000),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Firecrawl search failed (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as { data?: FirecrawlApiResultItem[] };
  return normalizeFirecrawlResults(data.data);
}

async function runFirecrawlScrape(url: string): Promise<string> {
  const fcKey = process.env.FIRECRAWL_API_KEY;
  if (!fcKey || !isValidHttpUrl(url)) return '';
  try {
    const res = await fetch('https://api.firecrawl.dev/v1/scrape', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fcKey}`,
      },
      body: JSON.stringify({
        url,
        formats: ['markdown'],
      }),
      signal: AbortSignal.timeout(9_000),
    });
    if (!res.ok) return '';
    const data = (await res.json()) as { data?: { markdown?: string } };
    return (data.data?.markdown ?? '').slice(0, 100_000);
  } catch {
    return '';
  }
}

function isValidHttpUrl(raw: string): boolean {
  return isSafePublicHttpUrl(raw);
}

async function runGeminiWebSearch(
  ai: GoogleGenAI,
  targetAudience: string,
  maxLeads: number,
  webOnly = false
): Promise<{ text: string; sources: DiscoverySource[] }> {
  const prompt = webOnly
    ? `Find ${maxLeads} real businesses or organizations with official company websites matching "${targetAudience}" that likely rely on manual customer messaging, inquiries, emailing, bookings, or order follow-ups and would benefit from workflow automation. For each business, include company name, official website URL (no social-only profiles), location, any publicly listed contact email, decision maker name/role if available, and what manual email or messaging workflow they could automate.`
    : `Find ${maxLeads} real businesses or YouTube channels matching "${targetAudience}" that likely rely on manual customer messaging, inquiries, emailing, bookings, or order follow-ups and would benefit from workflow automation. For each prospect, include company or channel name, website or YouTube channel URL, location, any publicly listed contact email, decision maker name/role if available, and what manual workflow/system they could automate.`;

  const groundedResp = await generateContentWithFreeFallback(ai, {
    contents: prompt,
    config: {
      tools: [{ googleSearch: {} }],
    },
  });

  const chunks = groundedResp.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const sources: DiscoverySource[] = [];
  const seen = new Set<string>();
  for (const c of chunks) {
    const uri = clampString(c.web?.uri, BLUEPRINT_LIMITS.sourceUrl);
    if (!uri || seen.has(uri)) continue;
    seen.add(uri);
    sources.push({
      title: clampString(c.web?.title || uri, 120),
      uri,
      engine: 'gemini_search',
    });
  }

  return {
    text: groundedResp.text ?? '',
    sources,
  };
}

async function runGeminiUrlContextEnrichment(
  ai: GoogleGenAI,
  urls: string[],
  targetAudience: string
): Promise<{ summaryText: string; usedUrls: string[] }> {
  const validUrls = Array.from(new Set(urls.filter((u) => isValidHttpUrl(u)))).slice(0, 3);
  if (validUrls.length === 0) {
    return { summaryText: '', usedUrls: [] };
  }

  const resp = await generateContentWithFreeFallback(ai, {
    contents: [
      `Read these company web pages and extract factual contact details for prospective clients matching "${targetAudience}" who could automate their messaging, emailing, or operational systems:`,
      ...validUrls,
      'For each site you can read, list: company name, exact public contact email if shown on the page, official YouTube channel URL if shown, key contact person/role if listed, location, and 1 specific operational or communication workflow on their site (inquiries, forms, quotes, bookings, orders) that can be automated.',
      'Never invent or guess any email address or YouTube channel URL that is not explicitly present on the page.',
    ].join('\n'),
    config: {
      tools: [{ urlContext: {} }],
    },
  });

  return {
    summaryText: resp.text ?? '',
    usedUrls: validUrls,
  };
}

const SENDER_POSITIONING_DIRECTIVE =
  'Always target prospects from the angle of automating their messaging, emailing, and daily operational workflows. Introduce the sender naturally using the provided offer summary and keep outreach authentic, concise, and helpful.';

const YOUTUBE_FETCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
};

interface EnrichedYouTubeChannel {
  candidate: YouTubeChannelCandidate;
  about: YouTubeAboutDetails;
  rssStats?: YouTubeRssUploadStats | null;
}

async function fetchYouTubeRssUploadStats(channelId: string): Promise<YouTubeRssUploadStats | null> {
  if (!/^UC[a-zA-Z0-9_-]{18,30}$/.test(channelId)) return null;
  try {
    const res = await fetch(
      `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`,
      {
        headers: YOUTUBE_FETCH_HEADERS,
        signal: AbortSignal.timeout(4500),
      }
    );
    if (!res.ok) return null;
    const xml = await res.text();
    const stats = parseYouTubeRssUploadStats(xml);
    return stats.totalFeedEntries > 0 ? stats : null;
  } catch {
    return null;
  }
}

async function fetchYouTubeChannelsWithAbout(
  topic: string,
  maxChannels: number,
  options: { prioritizeFrequentCreators?: boolean } = {}
): Promise<EnrichedYouTubeChannel[]> {
  const prioritizeFrequentCreators = options.prioritizeFrequentCreators !== false;
  const candidateLimit = prioritizeFrequentCreators
    ? Math.min(Math.max(maxChannels * 2, 10), 16)
    : maxChannels;
  const searchUrl = buildYouTubeSearchUrl(topic);
  const res = await fetch(searchUrl, {
    headers: YOUTUBE_FETCH_HEADERS,
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`YouTube search returned HTTP ${res.status}`);
  }
  const html = await res.text();
  const candidates = parseYouTubeSearchChannels(html, candidateLimit);
  if (candidates.length === 0) return [];

  const enrichedSettled = await Promise.allSettled(
    candidates.map(async (ch) => {
      const [aboutRes, rssStats] = await Promise.all([
        fetch(`${ch.channelUrl.replace(/\/+$/, '')}/about`, {
          headers: YOUTUBE_FETCH_HEADERS,
          signal: AbortSignal.timeout(5000),
        }).catch(() => null),
        fetchYouTubeRssUploadStats(ch.channelId),
      ]);

      let about: YouTubeAboutDetails = {
        subscriberCount: ch.subscriberHint,
        videoCount: ch.videoCountHint ?? '',
        description: ch.descriptionSnippet,
        website: '',
        instagramHandle: '',
        email: '',
        externalLinks: [],
      };

      if (aboutRes?.ok) {
        const aboutHtml = await aboutRes.text();
        about = parseYouTubeAboutPage(aboutHtml);
        if (!about.videoCount && ch.videoCountHint) {
          about.videoCount = ch.videoCountHint;
        }
      }

      return { candidate: ch, about, rssStats } satisfies EnrichedYouTubeChannel;
    })
  );

  const enriched = enrichedSettled.map((outcome, idx) =>
    outcome.status === 'fulfilled'
      ? outcome.value
      : {
          candidate: candidates[idx],
          about: {
            subscriberCount: candidates[idx].subscriberHint,
            videoCount: candidates[idx].videoCountHint ?? '',
            description: candidates[idx].descriptionSnippet,
            website: '',
            instagramHandle: '',
            email: '',
            externalLinks: [],
          },
          rssStats: null,
        }
  );

  return rankYouTubeChannelsByActivity(enriched, prioritizeFrequentCreators).slice(0, maxChannels);
}

async function fetchHtmlSafely(
  url: string,
  timeoutMs = 4000,
  maxChars = 300_000
): Promise<string> {
  let currentUrl = url;
  for (let hop = 0; hop <= 3; hop += 1) {
    if (!isValidHttpUrl(currentUrl)) return '';
    try {
      const res = await fetch(currentUrl, {
        headers: YOUTUBE_FETCH_HEADERS,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) return '';
        try {
          currentUrl = new URL(loc, currentUrl).toString();
          continue;
        } catch {
          return '';
        }
      }
      const text = await res.text();
      // Some sites return useful contact footers even on 404 pages, so accept HTML text
      return text.slice(0, maxChars);
    } catch {
      return '';
    }
  }
  return '';
}

function isNonPersonalPlatformHost(url: string): boolean {
  const host = normalizeDomainHost(url);
  return (
    !host ||
    host.endsWith('youtube.com') ||
    host === 'youtu.be' ||
    host.endsWith('instagram.com') ||
    host === 'instagr.am' ||
    host.endsWith('twitter.com') ||
    host === 'x.com' ||
    host.endsWith('tiktok.com')
  );
}

async function scrapeUrlsForPublicContacts(
  urls: string[],
  preferredSiteUrl = ''
): Promise<{ email: string; instagramHandle: string; youtubeChannelUrl: string; foundOnUrl: string }> {
  const targetUrls = Array.from(
    new Set(urls.filter((u) => isValidHttpUrl(u) && !isNonPersonalPlatformHost(u)))
  ).slice(0, 3);

  if (targetUrls.length === 0) {
    return { email: '', instagramHandle: '', youtubeChannelUrl: '', foundOnUrl: '' };
  }

  let bestEmail = '';
  let bestIg = '';
  let bestYt = '';
  let foundOnUrl = '';

  const rootHtmls = await Promise.all(targetUrls.map((u) => fetchHtmlSafely(u, 3200)));

  const subpageUrls: Array<{ url: string; root: string }> = [];
  for (let i = 0; i < targetUrls.length; i += 1) {
    const url = targetUrls[i];
    const html = rootHtmls[i];
    if (!html) continue;

    const emails = extractEmailsFromTextOrHtml(html, preferredSiteUrl || url);
    if (!bestEmail && emails.length > 0) {
      bestEmail = emails[0];
      foundOnUrl = url;
    }
    if (!bestIg) {
      bestIg = extractInstagramHandleFromHtml(html);
    }
    if (!bestYt) {
      bestYt = extractYouTubeChannelFromHtml(html);
    }

    if (!bestEmail || !bestIg || !bestYt) {
      const contactPages = extractContactPageUrls(html, url, 2);
      for (const cp of contactPages) {
        subpageUrls.push({ url: cp, root: url });
      }
    }
  }

  if ((!bestEmail || !bestIg || !bestYt) && subpageUrls.length > 0) {
    const limitedSubs = subpageUrls.slice(0, 3);
    const subHtmls = await Promise.all(limitedSubs.map((s) => fetchHtmlSafely(s.url, 2600)));
    for (let i = 0; i < limitedSubs.length; i += 1) {
      const html = subHtmls[i];
      if (!html) continue;
      const emails = extractEmailsFromTextOrHtml(html, preferredSiteUrl || limitedSubs[i].root);
      if (!bestEmail && emails.length > 0) {
        bestEmail = emails[0];
        foundOnUrl = limitedSubs[i].url;
      }
      if (!bestIg) {
        bestIg = extractInstagramHandleFromHtml(html);
      }
      if (!bestYt) {
        bestYt = extractYouTubeChannelFromHtml(html);
      }
    }
  }

  return { email: bestEmail, instagramHandle: bestIg, youtubeChannelUrl: bestYt, foundOnUrl };
}

async function fetchLatestYouTubeVideoFromRss(
  channelId: string,
  channelUrl: string
): Promise<(YouTubeLatestVideoInfo & { channelUrl: string }) | null> {
  if (!/^UC[a-zA-Z0-9_-]{18,30}$/.test(channelId)) return null;
  try {
    const rssRes = await fetch(
      `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`,
      { headers: YOUTUBE_FETCH_HEADERS, signal: AbortSignal.timeout(5000) }
    );
    if (!rssRes.ok) return null;
    const xml = await rssRes.text();
    const vidMatch = xml.match(/<yt:videoId>([a-zA-Z0-9_-]{11})<\/yt:videoId>/);
    const titleMatch = xml.match(/<entry>[\s\S]*?<title>([^<]+)<\/title>/);
    const vid = vidMatch?.[1] ?? '';
    if (!vid) return null;
    return {
      videoId: vid,
      videoUrl: buildYouTubeWatchUrl(vid),
      videoTitle: clampString(titleMatch?.[1] ?? '', 180),
      channelUrl,
    };
  } catch {
    return null;
  }
}

async function fetchLatestYouTubeVideo(
  channelUrlOrHandle: string,
  authHeader?: string
): Promise<(YouTubeLatestVideoInfo & { channelUrl: string }) | null> {
  const canonicalUrl = normalizeYouTubeChannelUrl(channelUrlOrHandle);
  const resolvedChannelUrl = canonicalUrl || channelUrlOrHandle;
  const videosUrl = buildYouTubeChannelVideosUrl(resolvedChannelUrl);
  let videosHtml = '';

  if (videosUrl) {
    videosHtml = await fetchHtmlSafely(videosUrl, 6000, 2_500_000);
    const info = extractYouTubeVideoInfoFromHtml(videosHtml);
    if (info) {
      return {
        ...info,
        channelUrl: resolvedChannelUrl,
      };
    }

    const streamsUrl = videosUrl.replace(/\/videos$/, '/streams');
    const streamsHtml = await fetchHtmlSafely(streamsUrl, 5000, 2_500_000);
    const streamInfo = extractYouTubeVideoInfoFromHtml(streamsHtml);
    if (streamInfo) {
      return {
        ...streamInfo,
        channelUrl: resolvedChannelUrl,
      };
    }
  }

  const directIdMatch = resolvedChannelUrl.match(/youtube\.com\/channel\/(UC[a-zA-Z0-9_-]+)/);
  const htmlExternalIdMatch = videosHtml.match(/"externalId":"(UC[a-zA-Z0-9_-]{18,30})"/);
  const rssChannelId = directIdMatch?.[1] || htmlExternalIdMatch?.[1] || '';
  if (rssChannelId) {
    const rssInfo = await fetchLatestYouTubeVideoFromRss(rssChannelId, resolvedChannelUrl);
    if (rssInfo) return rssInfo;
  }

  const ytApiKey = process.env.YOUTUBE_API_KEY?.trim() || '';
  if (((authHeader && authHeader.startsWith('Bearer ')) || ytApiKey) && canonicalUrl) {
    try {
      const handleMatch = canonicalUrl.match(/youtube\.com\/(@[a-zA-Z0-9._-]+)/);
      const idMatch = canonicalUrl.match(/youtube\.com\/channel\/(UC[a-zA-Z0-9_-]+)/);
      const channelApi = new URL('https://www.googleapis.com/youtube/v3/channels');
      channelApi.searchParams.set('part', 'contentDetails');
      if (idMatch?.[1]) {
        channelApi.searchParams.set('id', idMatch[1]);
      } else if (handleMatch?.[1]) {
        channelApi.searchParams.set('forHandle', handleMatch[1]);
      }
      if (!authHeader && ytApiKey) {
        channelApi.searchParams.set('key', ytApiKey);
      }
      if (channelApi.searchParams.has('id') || channelApi.searchParams.has('forHandle')) {
        const chRes = await fetch(channelApi, {
          headers: authHeader ? { Authorization: authHeader } : undefined,
          signal: AbortSignal.timeout(8000),
        });
        if (chRes.ok) {
          const chJson = (await chRes.json()) as {
            items?: Array<{ contentDetails?: { relatedPlaylists?: { uploads?: string } } }>;
          };
          const uploadsId = chJson.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
          if (uploadsId) {
            const plApi = new URL('https://www.googleapis.com/youtube/v3/playlistItems');
            plApi.searchParams.set('part', 'snippet');
            plApi.searchParams.set('playlistId', uploadsId);
            plApi.searchParams.set('maxResults', '1');
            if (!authHeader && ytApiKey) {
              plApi.searchParams.set('key', ytApiKey);
            }
            const plRes = await fetch(plApi, {
              headers: authHeader ? { Authorization: authHeader } : undefined,
              signal: AbortSignal.timeout(8000),
            });
            if (plRes.ok) {
              const plJson = (await plRes.json()) as {
                items?: Array<{
                  snippet?: { title?: string; resourceId?: { videoId?: string } };
                }>;
              };
              const vid = plJson.items?.[0]?.snippet?.resourceId?.videoId ?? '';
              const cleanId = extractYouTubeVideoId(vid);
              if (cleanId) {
                return {
                  videoId: cleanId,
                  videoUrl: buildYouTubeWatchUrl(cleanId),
                  videoTitle: clampString(plJson.items?.[0]?.snippet?.title, 180),
                  channelUrl: canonicalUrl,
                };
              }
            }
          }
        }
      }
    } catch {
      // Ignore YouTube Data API lookup fallback errors
    }
  }

  return null;
}

async function verifyYouTubeVideoCommentable(
  videoId: string,
  authHeader?: string
): Promise<{
  commentable: boolean;
  definitive: boolean;
  errorCode?: string;
  reason?: string;
}> {
  const cleanId = extractYouTubeVideoId(videoId);
  if (!cleanId) {
    return {
      commentable: false,
      definitive: true,
      errorCode: 'NO_VIDEO_FOUND',
      reason: 'Invalid YouTube video ID.',
    };
  }
  const ytApiKey = process.env.YOUTUBE_API_KEY?.trim() || '';
  const hasBearer = Boolean(authHeader && authHeader.startsWith('Bearer '));
  if (!hasBearer && !ytApiKey) {
    return { commentable: true, definitive: false };
  }

  try {
    const apiUrl = new URL('https://www.googleapis.com/youtube/v3/commentThreads');
    apiUrl.searchParams.set('part', 'id');
    apiUrl.searchParams.set('videoId', cleanId);
    apiUrl.searchParams.set('maxResults', '1');
    if (!hasBearer && ytApiKey) {
      apiUrl.searchParams.set('key', ytApiKey);
    }

    const res = await fetch(apiUrl, {
      headers: hasBearer ? { Authorization: authHeader! } : undefined,
      signal: AbortSignal.timeout(7000),
    });

    if (res.ok) {
      return { commentable: true, definitive: true };
    }

    const payload = (await res.json().catch(() => ({}))) as {
      error?: { message?: string; errors?: Array<{ reason?: string }> };
    };
    const reason = payload.error?.errors?.[0]?.reason ?? '';
    const msg = clampString(payload.error?.message, 220);
    const lower = msg.toLowerCase();

    if (
      reason === 'commentsDisabled' ||
      reason === 'commentNotAllowed' ||
      lower.includes('disabled comments')
    ) {
      return {
        commentable: false,
        definitive: true,
        errorCode: 'YOUTUBE_COMMENTS_DISABLED',
        reason: msg || 'Comments are disabled on this video.',
      };
    }

    if (reason === 'videoNotFound' || res.status === 404) {
      return {
        commentable: false,
        definitive: true,
        errorCode: 'NO_VIDEO_FOUND',
        reason: msg || 'YouTube video was not found or is unavailable.',
      };
    }

    return { commentable: true, definitive: false };
  } catch {
    return { commentable: true, definitive: false };
  }
}

function buildFallbackYouTubeComment(params: {
  companyName: string;
  contactName?: string;
  youtubeChannelUrl?: string;
  youtubeHandle?: string;
  videoTitle?: string;
  senderName: string;
  offerSummary?: string;
  youtubeCommentStyle?: string;
  isEdu?: boolean;
}): string {
  const style = (params.youtubeCommentStyle ?? '').trim();
  if (style && hasCustomCommentTemplateTokens(style)) {
    const templated = formatYouTubeCommentTemplate(style, {
      contactName: params.contactName,
      companyName: params.companyName,
      channelHandle: params.youtubeHandle || params.companyName,
      videoTitle: params.videoTitle,
      senderName: params.senderName,
      offerSummary: params.offerSummary,
    });
    if (templated) return clampString(templated, BLUEPRINT_LIMITS.youtubeComment);
  }

  const videoBit = params.videoTitle ? ` on "${params.videoTitle}"` : '';
  if (params.isEdu) {
    return clampString(
      `Great breakdown${videoBit}, ${params.companyName}. Really clear explanation for students — as a Make & AI builder, I love seeing educational channels scale without getting buried in manual comment & inbox admin. Keep these lessons coming! — ${params.senderName}`,
      BLUEPRINT_LIMITS.youtubeComment
    );
  }
  return clampString(
    `Really enjoyed your take${videoBit}, ${params.companyName}. Practical insights here — I build Make & AI agents for creator workflows and always appreciate channels sharing actionable work like this. Looking forward to the next upload! — ${params.senderName}`,
    BLUEPRINT_LIMITS.youtubeComment
  );
}

async function fetchYouTubeVideoDescriptionContacts(
  channelUrl: string
): Promise<{ email: string; instagramHandle: string; foundOnUrl: string }> {
  if (!isValidHttpUrl(channelUrl) || !channelUrl.includes('youtube.com')) {
    return { email: '', instagramHandle: '', foundOnUrl: '' };
  }
  const videosUrl = `${channelUrl.replace(/\/+$/, '')}/videos`;
  const videosHtml = await fetchHtmlSafely(videosUrl, 5000, 2_500_000);
  if (!videosHtml) return { email: '', instagramHandle: '', foundOnUrl: '' };

  const vidInfo = extractYouTubeVideoInfoFromHtml(videosHtml);
  const watchUrl = vidInfo?.videoUrl || extractFirstYouTubeVideoUrl(videosHtml);
  if (!watchUrl) return { email: '', instagramHandle: '', foundOnUrl: '' };

  const watchHtml = await fetchHtmlSafely(watchUrl, 4500, 2_500_000);
  if (!watchHtml) return { email: '', instagramHandle: '', foundOnUrl: '' };

  const descMatch = watchHtml.match(/"shortDescription":"((?:[^"\\]|\\.)*)"/);
  let descText = '';
  if (descMatch?.[1]) {
    try {
      descText = JSON.parse(`"${descMatch[1]}"`) as string;
    } catch {
      descText = descMatch[1];
    }
  }

  const emails = extractEmailsFromTextOrHtml(descText);
  const ig = extractInstagramHandleFromHtml(descText);
  return {
    email: emails[0] ?? '',
    instagramHandle: ig,
    foundOnUrl: emails[0] || ig ? watchUrl : '',
  };
}

async function runBatchedGeminiEmailLookup(
  ai: GoogleGenAI,
  targets: Array<{
    companyName: string;
    website: string;
    sourceUrl: string;
    instagramHandle?: string;
  }>
): Promise<Map<string, { email: string; instagramHandle: string }>> {
  const results = new Map<string, { email: string; instagramHandle: string }>();
  if (targets.length === 0) return results;

  const listText = targets
    .slice(0, 6)
    .map(
      (t, idx) =>
        `${idx + 1}. ${t.companyName}${t.instagramHandle ? ` | IG: @${t.instagramHandle}` : ''}${
          t.website ? ` | site: ${t.website}` : ''
        }${t.sourceUrl && t.sourceUrl !== t.website ? ` | source: ${t.sourceUrl}` : ''}`
    )
    .join('\n');

  try {
    const resp = await generateContentWithFreeFallback(ai, {
      contents: [
        'Search the web for the publicly listed business, collab, booking, tutoring, or contact email address and official Instagram handle of each prospect below.',
        'Strict rule: ONLY report an email address or Instagram handle that is actually published online on their website, contact page, YouTube bio, Instagram bio, Linktree, Beacons, Patreon, or social profile. Never guess or invent an email.',
        'Format one line per prospect strictly as:',
        'NAME | EMAIL_OR_NONE | IG_HANDLE_OR_NONE',
        '',
        listText,
      ].join('\n'),
      config: {
        tools: [{ googleSearch: {} }],
      },
    });

    const lines = (resp.text ?? '').split('\n');
    for (const rawLine of lines) {
      const parts = rawLine.split('|').map((s) => s.trim());
      if (parts.length < 2) continue;
      const namePart = parts[0].replace(/^\d+\.\s*/, '').trim().toLowerCase();
      const emailCandidate = (parts[1] ?? '').replace(/^mailto:/i, '').trim().toLowerCase();
      const igCandidate = normalizeInstagramHandle(parts[2] ?? '');

      const matched = targets.find(
        (t) =>
          t.companyName.toLowerCase() === namePart ||
          namePart.includes(t.companyName.toLowerCase()) ||
          t.companyName.toLowerCase().includes(namePart) ||
          (t.instagramHandle && namePart.includes(t.instagramHandle.toLowerCase()))
      );
      if (!matched) continue;

      const validEmail = isAcceptablePublicEmail(emailCandidate) ? emailCandidate : '';
      if (validEmail || igCandidate) {
        results.set(matched.companyName.toLowerCase(), {
          email: validEmail,
          instagramHandle: igCandidate,
        });
      }
    }
  } catch {
    // Gracefully skip if search quota or rate limit occurs
  }

  return results;
}

async function enrichLeadsWithMissingContacts(
  ai: GoogleGenAI | null,
  leads: DiscoveredLead[],
  options?: {
    skipDirectScan?: boolean;
    emailOnly?: boolean;
    includeYouTube?: boolean;
    senderName?: string;
    offerSummary?: string;
    youtubeCommentStyle?: string;
    includeDrafts?: boolean;
  }
): Promise<DiscoveredLead[]> {
  if (leads.length === 0) return leads;
  const allowYt = !options?.emailOnly || Boolean(options?.includeYouTube);

  let afterDirect = leads;
  if (!options?.skipDirectScan) {
    // Step 1: Free direct website + /contact HTML scan for any lead missing email/IG/YT
    const directResults = await Promise.allSettled(
      leads.map((lead) =>
        !lead.email ||
        (!options?.emailOnly && !lead.instagramHandle) ||
        (allowYt && !lead.youtubeChannelUrl)
          ? scrapeUrlsForPublicContacts([lead.website, lead.sourceUrl], lead.website)
          : Promise.resolve({ email: '', instagramHandle: '', youtubeChannelUrl: '', foundOnUrl: '' })
      )
    );

    afterDirect = leads.map((lead, idx) => {
      const r = directResults[idx];
      const scrapedYt = r.status === 'fulfilled' ? r.value.youtubeChannelUrl : '';
      const resolvedYtUrl = allowYt
        ? normalizeYouTubeChannelUrl(lead.youtubeChannelUrl || scrapedYt || lead.sourceUrl || lead.website)
        : '';
      const resolvedYtHandle = resolvedYtUrl
        ? extractYouTubeHandle(lead.youtubeHandle || resolvedYtUrl)
        : '';
      const nextComment =
        allowYt && resolvedYtUrl
          ? lead.youtubeComment ||
            (options?.includeDrafts
              ? buildFallbackYouTubeComment({
                  companyName: lead.companyName,
                  contactName: lead.contactName,
                  youtubeChannelUrl: resolvedYtUrl,
                  youtubeHandle: resolvedYtHandle,
                  senderName: options?.senderName || 'Alex',
                  offerSummary: options?.offerSummary,
                  youtubeCommentStyle: options?.youtubeCommentStyle,
                })
              : '')
          : '';

      if (r.status !== 'fulfilled') {
        return {
          ...lead,
          youtubeChannelUrl: resolvedYtUrl,
          youtubeHandle: resolvedYtHandle,
          youtubeComment: nextComment,
        };
      }
      return {
        ...lead,
        email: lead.email || r.value.email,
        instagramHandle: options?.emailOnly ? '' : lead.instagramHandle || r.value.instagramHandle,
        youtubeChannelUrl: resolvedYtUrl,
        youtubeHandle: resolvedYtHandle,
        youtubeComment: nextComment,
      };
    });
  }

  // Step 2: 1 batched Gemini Google Search lookup for leads STILL missing email
  const stillMissing = afterDirect.filter((l) => !l.email).slice(0, 6);
  if (!ai || stillMissing.length === 0) return afterDirect;

  const lookupMap = await runBatchedGeminiEmailLookup(
    ai,
    stillMissing.map((l) => ({
      companyName: l.companyName,
      website: l.website,
      sourceUrl: l.sourceUrl,
      instagramHandle: options?.emailOnly ? '' : l.instagramHandle,
    }))
  );

  return afterDirect.map((lead) => {
    const hit = lookupMap.get(lead.companyName.toLowerCase());
    if (!hit) return lead;
    return {
      ...lead,
      email: lead.email || hit.email,
      instagramHandle: options?.emailOnly ? '' : lead.instagramHandle || hit.instagramHandle,
    };
  });
}

function formatYouTubeChannelContextLines(
  channels: EnrichedYouTubeChannel[],
  includeEmailFallback = true
): string {
  return channels
    .map(({ candidate, about, rssStats }, idx) =>
      [
        `[YT${idx + 1}] Channel Name: ${candidate.title}`,
        `Channel URL (youtubeChannelUrl / sourceUrl): ${candidate.channelUrl}`,
        candidate.handle ? `YouTube Handle: ${candidate.handle}` : '',
        about.subscriberCount || candidate.subscriberHint
          ? `Subscribers: ${about.subscriberCount || candidate.subscriberHint}`
          : '',
        about.videoCount || candidate.videoCountHint
          ? `Videos: ${about.videoCount || candidate.videoCountHint}`
          : '',
        rssStats?.uploadFrequencyLabel ? `Upload Cadence: ${rssStats.uploadFrequencyLabel}` : '',
        rssStats?.latestVideoTitle
          ? `Latest Video: "${rssStats.latestVideoTitle}"${
              rssStats.latestVideoPublishedIso
                ? ` (${rssStats.latestVideoPublishedIso.slice(0, 10)})`
                : ''
            }`
          : '',
        about.website ? `Linked Website: ${about.website}` : `Website: ${candidate.channelUrl}`,
        includeEmailFallback && about.email ? `Public Email Found: ${about.email}` : '',
        about.instagramHandle ? `Instagram Found: @${about.instagramHandle}` : '',
        about.externalLinks.length > 0
          ? `Other External Links: ${about.externalLinks.join(', ')}`
          : '',
        `Description: ${about.description || candidate.descriptionSnippet || 'YouTube channel'}`,
      ]
        .filter(Boolean)
        .join('\n')
    )
    .join('\n\n');
}

function attachRssVideoIdsToLeads(
  leads: DiscoveredLead[],
  channels: EnrichedYouTubeChannel[]
): DiscoveredLead[] {
  if (channels.length === 0 || leads.length === 0) return leads;
  const byChannelUrl = new Map<string, string>();
  for (const ch of channels) {
    const vid = ch.rssStats?.latestVideoId ?? '';
    if (!vid) continue;
    const norm = normalizeYouTubeChannelUrl(ch.candidate.channelUrl).toLowerCase();
    if (norm) byChannelUrl.set(norm, vid);
    if (ch.candidate.handle) {
      const handleNorm = normalizeYouTubeChannelUrl(ch.candidate.handle).toLowerCase();
      if (handleNorm) byChannelUrl.set(handleNorm, vid);
    }
  }
  if (byChannelUrl.size === 0) return leads;

  return leads.map((lead) => {
    if (lead.youtubeVideoId) return lead;
    const key = normalizeYouTubeChannelUrl(
      lead.youtubeChannelUrl || lead.youtubeHandle || lead.sourceUrl || lead.website
    ).toLowerCase();
    const matchedVid = key ? byChannelUrl.get(key) : '';
    return matchedVid ? { ...lead, youtubeVideoId: matchedVid } : lead;
  });
}

function buildYouTubeFallbackLeads(
  channels: EnrichedYouTubeChannel[],
  senderName: string,
  includeDrafts: boolean,
  maxLeads: number,
  youtubeCommentStyle = '',
  offerSummary = ''
): DiscoveredLead[] {
  return channels.slice(0, maxLeads).map(({ candidate, about, rssStats }) => {
    const subs = about.subscriberCount || candidate.subscriberHint;
    const cadence = rssStats?.uploadFrequencyLabel ?? '';
    const website = about.website || candidate.channelUrl;
    const canonicalYt = normalizeYouTubeChannelUrl(candidate.channelUrl) || candidate.channelUrl;
    const ytHandle = extractYouTubeHandle(candidate.handle || canonicalYt);
    const hasZeroVideos = /^0\b/i.test((about.videoCount || candidate.videoCountHint || '').trim());
    const isEdu = isEducationalYouTubeTopic(
      `${candidate.title} ${about.description} ${candidate.descriptionSnippet}`
    );
    const cadencePhrase = cadence && !rssStats?.isDormant ? ` · ${cadence}` : '';
    const fitReason = isEdu
      ? `Educational YouTube creator${subs ? ` (${subs}${cadencePhrase})` : cadence ? ` (${cadence})` : ''} uploading regular videos where Make & AI workflows can automate student inquiries, email replies, and community follow-ups.`
      : `${rssStats?.isFrequentUploader ? 'Frequent video creator' : 'Active YouTube channel'}${subs ? ` (${subs}${cadencePhrase})` : cadence ? ` (${cadence})` : ''} where Make & AI workflows can automate comment engagement, sponsorship/client emails, and video publishing admin.`;

    return {
      companyName: clampString(candidate.title, BLUEPRINT_LIMITS.companyName),
      contactName: clampString(candidate.title, BLUEPRINT_LIMITS.contactName),
      contactRole: isEdu ? 'YouTube Educator' : 'YouTube Creator',
      email: isValidEmail(about.email) ? about.email.toLowerCase() : '',
      website: clampString(website, BLUEPRINT_LIMITS.website),
      location: clampString(
        subs && cadence && !rssStats?.isDormant
          ? `${subs} · ${cadence}`
          : subs || cadence || 'YouTube Channel',
        BLUEPRINT_LIMITS.location
      ),
      fitReason: clampString(fitReason, BLUEPRINT_LIMITS.fitReason),
      sourceUrl: clampString(canonicalYt, BLUEPRINT_LIMITS.sourceUrl),
      sourceEngine: 'youtube',
      emailSubject: includeDrafts
        ? clampString(
            isEdu
              ? `Automating viewer inquiries & student emails for ${candidate.title}`
              : `Automating YouTube outreach & collab emails for ${candidate.title}`,
            BLUEPRINT_LIMITS.emailSubject
          )
        : '',
      emailBody: includeDrafts
        ? clampString(
            `Hi ${candidate.title} team,\n\nI came across your YouTube channel${subs ? ` (${subs})` : ''} and really appreciate the videos you share consistently with your audience.\n\n${offerSummary || 'I build Make & AI workflow automations that help YouTube creators and businesses automate repetitive emailing, viewer messaging, and daily follow-ups.'}\n\nWould you be open to a quick chat about what workflows we could automate for your channel?\n\nBest,\n${senderName}`,
            BLUEPRINT_LIMITS.emailBody
          )
        : '',
      instagramHandle: '',
      instagramMessage: '',
      youtubeChannelUrl: clampString(canonicalYt, BLUEPRINT_LIMITS.youtubeChannelUrl),
      youtubeHandle: clampString(ytHandle, BLUEPRINT_LIMITS.youtubeHandle),
      youtubeVideoId: !hasZeroVideos ? rssStats?.latestVideoId || '' : '',
      youtubeComment:
        includeDrafts && !hasZeroVideos
          ? buildFallbackYouTubeComment({
              companyName: candidate.title,
              contactName: candidate.title,
              youtubeChannelUrl: canonicalYt,
              youtubeHandle: ytHandle,
              videoTitle: rssStats?.latestVideoTitle || '',
              senderName,
              offerSummary,
              youtubeCommentStyle,
              isEdu,
            })
          : '',
    };
  });
}

function buildTavilyWebFallbackLeads(
  items: (TavilyResultItem & { engine?: ExternalWebSearchEngine })[],
  senderName: string,
  includeDrafts: boolean,
  maxLeads: number,
  emailOnly = false,
  includeYouTube = false,
  youtubeCommentStyle = '',
  offerSummary = ''
): DiscoveredLead[] {
  const leads: DiscoveredLead[] = [];
  const seenHosts = new Set<string>();
  const allowYt = !emailOnly || includeYouTube;

  for (const item of items) {
    if (leads.length >= maxLeads) break;
    const rawUrl = item.url ?? '';
    if (!isValidHttpUrl(rawUrl) || isNonPersonalPlatformHost(rawUrl)) continue;
    const host = normalizeDomainHost(rawUrl);
    if (!host || seenHosts.has(host)) continue;
    seenHosts.add(host);

    const combined = `${item.title ?? ''}\n${item.content ?? ''}`;
    const emails = extractEmailsFromTextOrHtml(combined, rawUrl);
    const ytChannelUrl = allowYt ? extractYouTubeChannelFromHtml(combined) : '';
    const ytHandle = ytChannelUrl ? extractYouTubeHandle(ytChannelUrl) : '';
    const cleanName = clampString(
      (item.title ?? host).split(/\s+[-–|:]\s+/)[0]?.trim() || host,
      BLUEPRINT_LIMITS.companyName
    );
    const engine: SourceEngine = item.engine ?? 'tavily';

    leads.push({
      companyName: cleanName,
      contactName: 'Team / Founder',
      contactRole: 'Team / General',
      email: emails[0] ?? '',
      website: clampString(rawUrl, BLUEPRINT_LIMITS.website),
      location: 'Web prospect',
      fitReason: clampString(
        `Discovered via web search for this keyword; candidate for automating customer messaging, emailing, and inquiry follow-ups via Make & AI agents.`,
        BLUEPRINT_LIMITS.fitReason
      ),
      sourceUrl: clampString(rawUrl, BLUEPRINT_LIMITS.sourceUrl),
      sourceEngine: engine,
      emailSubject: includeDrafts
        ? clampString(`Automating messaging & client emails for ${cleanName}`, BLUEPRINT_LIMITS.emailSubject)
        : '',
      emailBody: includeDrafts
        ? clampString(
            `Hi ${cleanName} team,\n\nI came across your website while researching businesses in your space.\n\n${offerSummary || 'I build Make & AI workflow automations that help teams automate customer messaging, repetitive emailing, and lead follow-ups so you spend less time on manual inbox admin.'}\n\nWould you be open to a quick 10-minute chat on what workflows we could automate for your team?\n\nBest,\n${senderName}`,
            BLUEPRINT_LIMITS.emailBody
          )
        : '',
      instagramHandle: '',
      instagramMessage: '',
      youtubeChannelUrl: ytChannelUrl,
      youtubeHandle: ytHandle,
      youtubeComment:
        includeDrafts && allowYt && ytChannelUrl
          ? buildFallbackYouTubeComment({
              companyName: cleanName,
              youtubeChannelUrl: ytChannelUrl,
              youtubeHandle: ytHandle,
              senderName,
              offerSummary,
              youtubeCommentStyle,
            })
          : '',
    });
  }

  return leads;
}

async function extractProspectsWithGemini(params: {
  ai: GoogleGenAI;
  targetAudience: string;
  offerSummary: string;
  senderName: string;
  includeDrafts: boolean;
  emailOnly?: boolean;
  includeYouTube?: boolean;
  youtubeCommentStyle?: string;
  rawSearchContext: string;
  sourceEngine: SourceEngine;
  unifiedWebEngine?: SourceEngine;
  maxLeads: number;
  extraGuidance?: string;
}): Promise<DiscoveredLead[]> {
  const allowYt = !params.emailOnly || Boolean(params.includeYouTube);
  const customStyle = (params.youtubeCommentStyle ?? '').trim() || DEFAULT_YOUTUBE_COMMENT_STYLE;
  const promptLines = [
    `Target customer profile: ${params.targetAudience}`,
    `Our offer: ${params.offerSummary}`,
    SENDER_POSITIONING_DIRECTIVE,
    `Extract up to ${params.maxLeads} real prospective customer organizations from the web research below, prioritizing businesses that have clear opportunities to automate their messaging, emailing, or operational workflows.`,
    'Rules:',
    '- Only include real organizations/companies found in the web research.',
    '- Extract a contact email ONLY if an email address appears in the search results; otherwise return "" for email (never guess or fabricate email addresses).',
    params.emailOnly && params.includeYouTube
      ? '- Web + YouTube + Email mode: skip Instagram, TikTok, or X/Twitter URLs (return "" for instagramHandle), and DO extract real YouTube channel URLs (youtube.com/@handle or /channel/UC...) into youtubeChannelUrl whenever present.'
      : params.emailOnly
      ? '- Web & email only mode: skip YouTube, Instagram, TikTok, or X/Twitter profile URLs and return "" for instagramHandle and youtubeChannelUrl.'
      : '- Return "" for instagramHandle and extract youtubeChannelUrl ONLY if a real YouTube channel URL appears in the search results (never guess or fabricate URLs).',
    '- Include the real website URL and sourceUrl from the research.',
    '- Write a concise 1-sentence fitReason explaining both why they match AND what manual system/messaging/email workflow they can automate.',
  ];

  if (params.extraGuidance) {
    promptLines.push(params.extraGuidance);
  }

  if (params.includeDrafts) {
    promptLines.push(
      allowYt
        ? `- Also write a tailored plain-text outreach email (emailSubject under 65 chars, emailBody 75-115 words, no hype/exclamation marks, signed by ${params.senderName}) AND—for any prospect that has a YouTube channel URL—write a customized YouTube video comment (youtubeComment, 140-350 chars, following this custom style/instructions: "${customStyle}", never spammy, no hashtags) referencing their channel naturally. Set instagramMessage to "".`
        : `- Also write a tailored plain-text outreach email (emailSubject under 65 chars, emailBody 75-115 words, no hype/exclamation marks, signed by ${params.senderName}) pitched around our offer summary. Set instagramMessage and youtubeComment to "".`
    );
  } else {
    promptLines.push('- Set emailSubject, emailBody, instagramMessage, and youtubeComment to empty strings "".');
  }

  promptLines.push('', 'Web research results:', params.rawSearchContext);

  const response = await generateContentWithFreeFallback(params.ai, {
    contents: promptLines.join('\n'),
    config: {
      systemInstruction:
        'You are a precise B2B prospect research analyst and automation outreach writer. Extract factual company leads strictly from the provided web search context, highlight system-automation opportunities, and position the sender as a Make & AI agent builder offering reasonable pricing.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            companyName: { type: Type.STRING, description: 'Company or organization name' },
            contactName: { type: Type.STRING, description: 'Contact person name if present, else empty string' },
            contactRole: { type: Type.STRING, description: 'Contact role/title if present, else empty string' },
            email: { type: Type.STRING, description: 'Public business email if present in snippets, else empty string' },
            instagramHandle: { type: Type.STRING, description: 'Public Instagram username or URL if present in snippets, else empty string' },
            youtubeChannelUrl: { type: Type.STRING, description: 'Public YouTube channel URL if present in snippets, else empty string' },
            website: { type: Type.STRING, description: 'Company website URL' },
            location: { type: Type.STRING, description: 'City/State/Country if known, else empty string' },
            fitReason: { type: Type.STRING, description: 'One-sentence reason this company fits the target audience' },
            sourceUrl: { type: Type.STRING, description: 'URL of the search result where this lead was found' },
            emailSubject: { type: Type.STRING, description: 'Personalized outreach email subject line or empty string' },
            emailBody: { type: Type.STRING, description: 'Personalized outreach email body or empty string' },
            instagramMessage: { type: Type.STRING, description: 'Personalized short Instagram DM message or empty string' },
            youtubeComment: { type: Type.STRING, description: 'Customized YouTube comment for channels with a YouTube URL, else empty string' },
            channelHint: {
              type: Type.STRING,
              description: 'Channel origin: "youtube", "instagram", "exa", "firecrawl", or "web"',
            },
          },
          required: [
            'companyName',
            'contactName',
            'contactRole',
            'email',
            'instagramHandle',
            'youtubeChannelUrl',
            'website',
            'location',
            'fitReason',
            'sourceUrl',
            'emailSubject',
            'emailBody',
            'instagramMessage',
            'youtubeComment',
            'channelHint',
          ],
        },
      },
    },
  });

  const parsed = safeParseJsonFromModel<Array<Record<string, unknown>>>(response.text ?? '[]', []);
  if (!Array.isArray(parsed)) return [];

  return parsed
    .slice(0, params.maxLeads)
    .map((item) => {
      const rawEmail = clampString(item.email, BLUEPRINT_LIMITS.email);
      const cleanWebsite = clampString(item.website, BLUEPRINT_LIMITS.website);
      const cleanSourceUrl = clampString(item.sourceUrl, BLUEPRINT_LIMITS.sourceUrl);
      const cleanRole = clampString(item.contactRole, BLUEPRINT_LIMITS.contactRole);
      const cleanIg = normalizeInstagramHandle(item.instagramHandle);
      const cleanYtUrl = allowYt
        ? normalizeYouTubeChannelUrl(item.youtubeChannelUrl) ||
          normalizeYouTubeChannelUrl(cleanSourceUrl) ||
          normalizeYouTubeChannelUrl(cleanWebsite)
        : '';
      const cleanYtHandle = cleanYtUrl ? extractYouTubeHandle(cleanYtUrl) : '';
      const rawYtComment = clampString(item.youtubeComment, BLUEPRINT_LIMITS.youtubeComment);
      const templatedComment =
        params.includeDrafts && allowYt && cleanYtUrl && hasCustomCommentTemplateTokens(customStyle)
          ? formatYouTubeCommentTemplate(customStyle, {
              contactName: clampString(item.contactName, BLUEPRINT_LIMITS.contactName),
              companyName: clampString(item.companyName, BLUEPRINT_LIMITS.companyName),
              channelHandle: cleanYtHandle,
              senderName: params.senderName,
              offerSummary: params.offerSummary,
            })
          : '';
      const resolvedEngine = params.unifiedWebEngine
        ? resolveUnifiedSourceEngine({
            channelHint: clampString(item.channelHint, 32),
            website: cleanWebsite,
            sourceUrl: cleanSourceUrl,
            contactRole: cleanRole,
            instagramHandle: cleanIg,
            defaultWebEngine: params.unifiedWebEngine,
          })
        : params.sourceEngine;

      return {
        companyName: clampString(item.companyName, BLUEPRINT_LIMITS.companyName),
        contactName: clampString(item.contactName, BLUEPRINT_LIMITS.contactName),
        contactRole: cleanRole,
        email: isValidEmail(rawEmail) ? rawEmail.toLowerCase() : '',
        website: cleanWebsite,
        location: clampString(item.location, BLUEPRINT_LIMITS.location),
        fitReason: clampString(item.fitReason, BLUEPRINT_LIMITS.fitReason),
        sourceUrl: cleanSourceUrl,
        sourceEngine: resolvedEngine,
        emailSubject: params.includeDrafts
          ? clampString(item.emailSubject, BLUEPRINT_LIMITS.emailSubject)
          : '',
        emailBody: params.includeDrafts
          ? clampString(item.emailBody, BLUEPRINT_LIMITS.emailBody)
          : '',
        instagramHandle: '',
        instagramMessage: '',
        youtubeChannelUrl: cleanYtUrl,
        youtubeHandle: cleanYtHandle,
        youtubeComment:
          params.includeDrafts && allowYt && cleanYtUrl
            ? templatedComment ||
              rawYtComment ||
              buildFallbackYouTubeComment({
                companyName: clampString(item.companyName, BLUEPRINT_LIMITS.companyName),
                contactName: clampString(item.contactName, BLUEPRINT_LIMITS.contactName),
                youtubeChannelUrl: cleanYtUrl,
                youtubeHandle: cleanYtHandle,
                senderName: params.senderName,
                offerSummary: params.offerSummary,
                youtubeCommentStyle: customStyle,
              })
            : '',
      };
    })
    .filter((lead) => Boolean(lead.companyName));
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      tavilyConfigured: Boolean(process.env.TAVILY_API_KEY),
      exaConfigured: Boolean(process.env.EXA_API_KEY),
      firecrawlConfigured: Boolean(process.env.FIRECRAWL_API_KEY),
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      youtubeCommentingReady: true,
      model: PRIMARY_FREE_MODEL,
    });
  });

  app.post('/api/youtube/latest-video', async (req, res) => {
    try {
      const channelInput = clampString(req.body?.channelUrl, BLUEPRINT_LIMITS.youtubeChannelUrl);
      const authHeader =
        typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;

      const canonicalChannelUrl = normalizeYouTubeChannelUrl(channelInput);
      if (!canonicalChannelUrl) {
        return res.status(400).json({
          error: 'INVALID_YOUTUBE_CHANNEL',
          message: 'Provide a valid YouTube channel URL or @handle (e.g. youtube.com/@channel).',
        });
      }

      const latest = await fetchLatestYouTubeVideo(canonicalChannelUrl, authHeader);
      if (!latest) {
        return res.status(404).json({
          error: 'NO_VIDEO_FOUND',
          message:
            'Could not find a public video on this YouTube channel yet. Paste a specific video ID or watch URL.',
        });
      }

      return res.json(latest);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to resolve latest YouTube video.';
      return res.status(500).json({ error: 'YOUTUBE_VIDEO_LOOKUP_ERROR', message });
    }
  });

  app.post('/api/youtube/prune-non-sendable', async (req, res) => {
    try {
      const authHeader =
        typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
      const rawItems = Array.isArray(req.body?.items)
        ? (req.body.items as Array<{
            id?: unknown;
            prospectId?: unknown;
            channelUrl?: unknown;
            videoId?: unknown;
            commentText?: unknown;
          }>).slice(0, 40)
        : [];

      interface YouTubePruneResult {
        id: string;
        prospectId: string;
        sendable: boolean;
        reason?: string;
        videoId?: string;
        videoTitle?: string;
      }

      const settled = await runWithConcurrency(
        rawItems,
        5,
        async (entry): Promise<YouTubePruneResult> => {
          const id = clampString(entry.id ?? entry.prospectId, BLUEPRINT_LIMITS.id);
          const channelUrl = clampString(entry.channelUrl, BLUEPRINT_LIMITS.youtubeChannelUrl);
          const rawVideoInput = clampString(entry.videoId, 300);
          const commentText = clampString(entry.commentText, BLUEPRINT_LIMITS.youtubeComment);

          if (!id) {
            return { id: '', prospectId: '', sendable: false, reason: 'INVALID_COMMENT' };
          }
          if (!commentText || commentText.trim().length < 5 || hasUnresolvedTemplateTokens(commentText)) {
            return { id, prospectId: id, sendable: false, reason: 'INVALID_COMMENT' };
          }

          let resolvedVideoId = extractYouTubeVideoId(rawVideoInput);
          let resolvedVideoTitle = '';

          if (!resolvedVideoId && channelUrl) {
            const latest = await fetchLatestYouTubeVideo(channelUrl, authHeader);
            if (latest) {
              resolvedVideoId = latest.videoId;
              resolvedVideoTitle = latest.videoTitle;
            }
          }

          if (!resolvedVideoId) {
            return { id, prospectId: id, sendable: false, reason: 'NO_VIDEO_FOUND' };
          }

          const check = await verifyYouTubeVideoCommentable(resolvedVideoId, authHeader);
          if (!check.commentable && check.definitive) {
            return {
              id,
              prospectId: id,
              sendable: false,
              reason: check.errorCode || 'YOUTUBE_COMMENTS_DISABLED',
            };
          }

          return {
            id,
            prospectId: id,
            sendable: true,
            videoId: resolvedVideoId,
            videoTitle: resolvedVideoTitle,
          };
        }
      );

      const results = settled
        .filter(
          (r): r is PromiseFulfilledResult<YouTubePruneResult> =>
            r.status === 'fulfilled' && Boolean(r.value.id)
        )
        .map((r) => r.value);

      return res.json({ results });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to validate YouTube comment queue.';
      return res.status(500).json({ error: 'YOUTUBE_PRUNE_ERROR', message });
    }
  });

  app.post('/api/youtube/comment', async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({
          error: 'YOUTUBE_AUTH_REQUIRED',
          message: 'Sign in or reconnect Google (Gmail & YouTube) to post YouTube comments.',
        });
      }

      const channelUrl = clampString(req.body?.channelUrl, BLUEPRINT_LIMITS.youtubeChannelUrl);
      const rawVideoInput = clampString(req.body?.videoId, 300);
      const commentText = clampString(req.body?.commentText, BLUEPRINT_LIMITS.youtubeComment);

      if (!commentText || commentText.trim().length < 5 || hasUnresolvedTemplateTokens(commentText)) {
        return res.status(400).json({
          error: 'INVALID_COMMENT',
          nonSendable: true,
          message: 'YouTube comment is empty or contains unresolved placeholders and was removed.',
        });
      }

      let resolvedVideoId = extractYouTubeVideoId(rawVideoInput);
      let resolvedVideoTitle = clampString(req.body?.videoTitle, 180);

      if (!resolvedVideoId && channelUrl) {
        const latest = await fetchLatestYouTubeVideo(channelUrl, authHeader);
        if (latest) {
          resolvedVideoId = latest.videoId;
          resolvedVideoTitle = resolvedVideoTitle || latest.videoTitle;
        }
      }

      if (!resolvedVideoId) {
        return res.status(400).json({
          error: 'NO_VIDEO_FOUND',
          nonSendable: true,
          message: 'This YouTube channel has no public video available for commenting.',
        });
      }

      const ytRes = await fetch(
        'https://www.googleapis.com/youtube/v3/commentThreads?part=snippet',
        {
          method: 'POST',
          headers: {
            Authorization: authHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            snippet: {
              videoId: resolvedVideoId,
              topLevelComment: {
                snippet: {
                  textOriginal: commentText,
                },
              },
            },
          }),
          signal: AbortSignal.timeout(12_000),
        }
      );

      const ytPayload = (await ytRes.json()) as {
        id?: string;
        error?: {
          code?: number;
          message?: string;
          errors?: Array<{ reason?: string; message?: string }>;
        };
      };

      if (!ytRes.ok) {
        const reason = ytPayload.error?.errors?.[0]?.reason ?? '';
        const rawErrMsg = clampString(ytPayload.error?.message, 260);
        const lowerMsg = rawErrMsg.toLowerCase();

        if (
          reason === 'accessNotConfigured' ||
          lowerMsg.includes('has not been used in project') ||
          lowerMsg.includes('youtube data api v3') ||
          lowerMsg.includes('is disabled')
        ) {
          return res.status(403).json({
            error: 'YOUTUBE_API_DISABLED',
            message:
              'YouTube Data API v3 is not enabled in your Google Cloud project yet. Open Google Cloud Console -> APIs & Services -> Library -> enable "YouTube Data API v3", wait 1 minute, and retry.',
          });
        }

        if (
          ytRes.status === 401 ||
          reason === 'authError' ||
          reason === 'expired'
        ) {
          return res.status(401).json({
            error: 'YOUTUBE_AUTH_REQUIRED',
            message:
              'Your Google sign-in token expired. Reconnect Google (Gmail & YouTube) to keep posting YouTube comments.',
          });
        }

        if (
          reason === 'insufficientPermissions' ||
          lowerMsg.includes('insufficient') ||
          lowerMsg.includes('scope')
        ) {
          return res.status(403).json({
            error: 'YOUTUBE_SCOPE_REQUIRED',
            message:
              'Your Google sign-in token does not yet include YouTube commenting permission. Click Reconnect Google (Gmail & YouTube) and approve YouTube access.',
          });
        }

        if (
          reason === 'commentsDisabled' ||
          reason === 'commentNotAllowed' ||
          lowerMsg.includes('disabled comments')
        ) {
          return res.status(400).json({
            error: 'YOUTUBE_COMMENTS_DISABLED',
            nonSendable: true,
            message: 'Comments are turned off on this YouTube video.',
          });
        }

        if (reason === 'videoNotFound' || ytRes.status === 404) {
          return res.status(404).json({
            error: 'NO_VIDEO_FOUND',
            nonSendable: true,
            message: 'This YouTube video is unavailable for commenting.',
          });
        }

        if (ytRes.status === 403 && (reason === 'youtubeSignupRequired' || lowerMsg.includes('channel'))) {
          return res.status(403).json({
            error: 'YOUTUBE_CHANNEL_REQUIRED',
            message:
              'Your Google account needs an active YouTube channel before posting comments via API.',
          });
        }

        return res.status(ytRes.status >= 400 && ytRes.status < 500 ? ytRes.status : 502).json({
          error: 'YOUTUBE_COMMENT_FAILED',
          message: rawErrMsg || `YouTube API returned ${ytRes.status} while posting comment.`,
        });
      }

      return res.json({
        commentId: clampString(ytPayload.id, BLUEPRINT_LIMITS.youtubeCommentId),
        videoId: resolvedVideoId,
        videoUrl: buildYouTubeWatchUrl(resolvedVideoId),
        videoTitle: resolvedVideoTitle,
        commentedAtIso: new Date().toISOString(),
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to post YouTube comment.';
      return res.status(500).json({ error: 'YOUTUBE_COMMENT_ERROR', message });
    }
  });

  app.post('/api/agent/discover', async (req, res) => {
    try {
      const targetAudience = clampString(req.body?.targetAudience, BLUEPRINT_LIMITS.targetAudience);
      const offerSummary = clampString(req.body?.offerSummary, BLUEPRINT_LIMITS.offerSummary);
      const senderName = clampString(req.body?.senderName, BLUEPRINT_LIMITS.senderName) || 'Alex';
      const includeDrafts = Boolean(req.body?.includeDrafts);
      const rawProvider = req.body?.searchProvider;
      const searchProvider: SearchProvider =
        rawProvider === 'all' || rawProvider === 'instagram'
          ? 'all'
          : rawProvider === 'web_only'
          ? 'web_only'
          : rawProvider === 'exa'
          ? 'exa'
          : rawProvider === 'firecrawl'
          ? 'firecrawl'
          : rawProvider === 'youtube'
          ? 'youtube'
          : rawProvider === 'gemini_search'
          ? 'gemini_search'
          : rawProvider === 'both'
          ? 'both'
          : 'tavily';
      const emailOnly = Boolean(req.body?.emailOnly) || searchProvider === 'web_only';
      const includeYouTube = Boolean(req.body?.includeYouTube);
      const prioritizeFrequentCreators =
        req.body?.prioritizeFrequentCreators !== undefined
          ? Boolean(req.body.prioritizeFrequentCreators)
          : true;
      const youtubeCommentStyle = clampString(
        req.body?.youtubeCommentStyle,
        BLUEPRINT_LIMITS.youtubeCommentStyle
      );
      const defaultMax = searchProvider === 'all' ? 12 : searchProvider === 'web_only' ? 10 : 6;
      const maxLeads = Math.min(Math.max(Number(req.body?.maxLeads) || defaultMax, 1), 12);

      if (!targetAudience) {
        return res.status(400).json({ error: 'INVALID_INPUT', message: 'Target customer profile is required.' });
      }

      if (searchProvider === 'web_only') {
        const ai = process.env.GEMINI_API_KEY ? getGeminiClient() : null;
        const hasTavily = Boolean(process.env.TAVILY_API_KEY);
        const hasExa = Boolean(process.env.EXA_API_KEY);
        const hasFirecrawl = Boolean(process.env.FIRECRAWL_API_KEY);
        const webEmailOnly = emailOnly;
        const excludeSocialUrl = includeYouTube
          ? isNonYouTubeSocialWebsite
          : isSocialPlatformWebsite;
        const youtubeQuery = buildYouTubeSearchQuery(targetAudience);

        const [ytOutcome, tavilyOutcome, exaOutcome, firecrawlOutcome, geminiOutcome] =
          await Promise.allSettled([
            includeYouTube
              ? fetchYouTubeChannelsWithAbout(youtubeQuery, 5, { prioritizeFrequentCreators })
              : Promise.resolve([] as EnrichedYouTubeChannel[]),
            hasTavily
              ? Promise.all([
                  runTavilySearch(`${targetAudience} companies official website`, 4),
                  runTavilySearch(`${targetAudience} contact email OR "hello@" OR "info@"`, 4),
                  includeYouTube
                    ? runTavilySearch(`${targetAudience} site:youtube.com/@ OR site:youtube.com/channel`, 4)
                    : Promise.resolve([] as TavilyResultItem[]),
                ]).then(([webHits, emailHits, ytHits]) => [...webHits, ...emailHits, ...ytHits])
              : Promise.resolve([] as TavilyResultItem[]),
            hasExa
              ? Promise.all([
                  runExaSearch(`${targetAudience} company official website`, 4),
                  runExaSearch(
                    includeYouTube
                      ? `${targetAudience} youtube channel OR contact email`
                      : `${targetAudience} contact email`,
                    4
                  ),
                ]).then(([a, b]) => deduplicateWebHits([...a, ...b]))
              : Promise.resolve([] as NormalizedWebHit[]),
            hasFirecrawl
              ? Promise.all([
                  runFirecrawlSearch(`${targetAudience} official website`, 4),
                  runFirecrawlSearch(
                    includeYouTube
                      ? `${targetAudience} youtube channel OR contact email`
                      : `${targetAudience} contact email`,
                    4
                  ),
                ]).then(([a, b]) => deduplicateWebHits([...a, ...b]))
              : Promise.resolve([] as NormalizedWebHit[]),
            ai
              ? includeYouTube
                ? generateContentWithFreeFallback(ai, {
                    contents: [
                      `Search for up to ${maxLeads} real prospective businesses or creators matching "${targetAudience}" across company websites AND active YouTube channels:`,
                      '1. Real companies/organizations with official websites and public contact emails if available.',
                      prioritizeFrequentCreators
                        ? '2. Active YouTube creators and channels who frequently publish videos (weekly+ uploads, tutorials, reviews, podcasts, or video series — include exact youtube.com/@handle or /channel/ URL, linked website if listed, and any public email).'
                        : '2. Real YouTube channels (include exact youtube.com/@handle or /channel/ URL, linked website if listed, and any public email).',
                      'Skip Instagram, TikTok, and X/Twitter profiles. Never invent emails or YouTube URLs.',
                    ].join('\n'),
                    config: { tools: [{ googleSearch: {} }] },
                  }).then((resp) => {
                    const gChunks = resp.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
                    const gSources: DiscoverySource[] = [];
                    for (const c of gChunks) {
                      const uri = clampString(c.web?.uri, BLUEPRINT_LIMITS.sourceUrl);
                      if (!uri) continue;
                      const lower = uri.toLowerCase();
                      gSources.push({
                        title: clampString(c.web?.title || uri, 120),
                        uri,
                        engine:
                          lower.includes('youtube.com') || lower.includes('youtu.be/')
                            ? 'youtube'
                            : 'gemini_search',
                      });
                    }
                    return { text: resp.text ?? '', sources: gSources };
                  })
                : runGeminiWebSearch(ai, targetAudience, maxLeads, true)
              : Promise.resolve(null),
          ]);

        let ytChannels = ytOutcome.status === 'fulfilled' ? ytOutcome.value : [];
        const tavilyHits: (TavilyResultItem & { engine: ExternalWebSearchEngine })[] = (
          tavilyOutcome.status === 'fulfilled' ? tavilyOutcome.value : []
        )
          .filter((item) => Boolean(item.url) && !excludeSocialUrl(item.url ?? ''))
          .map((item) => ({ ...item, engine: 'tavily' as const }));
        const exaHits = (exaOutcome.status === 'fulfilled' ? exaOutcome.value : []).filter(
          (item) => !excludeSocialUrl(item.url)
        );
        const firecrawlHits = (firecrawlOutcome.status === 'fulfilled' ? firecrawlOutcome.value : []).filter(
          (item) => !excludeSocialUrl(item.url)
        );
        const externalWebHits = [...exaHits, ...firecrawlHits, ...tavilyHits];
        const geminiSearchData = geminiOutcome.status === 'fulfilled' ? geminiOutcome.value : null;

        if (ytChannels.length === 0 && externalWebHits.length === 0 && !geminiSearchData) {
          if (geminiOutcome.status === 'rejected') throw geminiOutcome.reason;
          if (exaOutcome.status === 'rejected') throw exaOutcome.reason;
          if (firecrawlOutcome.status === 'rejected') throw firecrawlOutcome.reason;
          if (tavilyOutcome.status === 'rejected') throw tavilyOutcome.reason;
          return res.json({
            leads: [],
            searchMeta: {
              provider: 'web_only',
              resultCount: 0,
              activeChannels: [],
              sources: [],
            },
          });
        }

        const sources: DiscoverySource[] = [];
        const seenUri = new Set<string>();
        const pushSource = (src: DiscoverySource) => {
          if (!src.uri || seenUri.has(src.uri) || excludeSocialUrl(src.uri)) return;
          seenUri.add(src.uri);
          sources.push(src);
        };

        for (const ch of ytChannels) {
          pushSource({
            title: clampString(
              `${ch.candidate.title}${ch.about.subscriberCount ? ` (${ch.about.subscriberCount})` : ''}`,
              120
            ),
            uri: clampString(ch.candidate.channelUrl, BLUEPRINT_LIMITS.sourceUrl),
            engine: 'youtube',
          });
        }

        for (const s of geminiSearchData?.sources ?? []) {
          pushSource(s);
        }
        for (const r of externalWebHits) {
          const uri = clampString(r.url, BLUEPRINT_LIMITS.sourceUrl);
          if (!uri) continue;
          const lower = uri.toLowerCase();
          pushSource({
            title: clampString(r.title || uri, 120),
            uri,
            engine:
              includeYouTube && (lower.includes('youtube.com') || lower.includes('youtu.be/'))
                ? 'youtube'
                : r.engine,
          });
        }

        if (ytChannels.length > 0) {
          const ytEnriched = await Promise.allSettled(
            ytChannels.map(async ({ candidate, about }) => {
              const candidateLinks = [about.website, ...about.externalLinks].filter(Boolean);
              const [siteRes, vidRes] = await Promise.all([
                !about.email && candidateLinks.length > 0
                  ? scrapeUrlsForPublicContacts(candidateLinks, about.website)
                  : Promise.resolve({ email: '', instagramHandle: '', youtubeChannelUrl: '', foundOnUrl: '' }),
                !about.email
                  ? fetchYouTubeVideoDescriptionContacts(candidate.channelUrl)
                  : Promise.resolve({ email: '', instagramHandle: '', foundOnUrl: '' }),
              ]);
              return {
                candidate,
                about: {
                  ...about,
                  email: about.email || siteRes.email || vidRes.email,
                },
              };
            })
          );
          ytChannels = ytEnriched.map((res, idx) =>
            res.status === 'fulfilled' ? res.value : ytChannels[idx]
          );
        }

        // Scrape discovered business websites directly for public contact emails & YouTube channel links
        const candidateSites = Array.from(
          new Set(
            sources
              .map((s) => s.uri)
              .filter((u) => isValidHttpUrl(u) && !isNonPersonalPlatformHost(u))
          )
        ).slice(0, 6);

        const siteScanSettled =
          candidateSites.length > 0
            ? await Promise.allSettled(
                candidateSites.map((u) => scrapeUrlsForPublicContacts([u], u))
              )
            : [];

        const siteEmailLines: string[] = [];
        for (let i = 0; i < candidateSites.length; i += 1) {
          const outcome = siteScanSettled[i];
          if (
            outcome?.status === 'fulfilled' &&
            (outcome.value.email || (includeYouTube && outcome.value.youtubeChannelUrl))
          ) {
            siteEmailLines.push(
              `Site: ${candidateSites[i]} | Public Email: ${outcome.value.email || 'none'}${
                includeYouTube && outcome.value.youtubeChannelUrl
                  ? ` | YouTube: ${outcome.value.youtubeChannelUrl}`
                  : ''
              }`
            );
          }
        }

        const contextSections: string[] = [];
        if (ytChannels.length > 0) {
          contextSections.push(
            `=== 1. YouTube Channels & /about Details ===\n${formatYouTubeChannelContextLines(ytChannels, true)}`
          );
        }
        if (geminiSearchData?.text) {
          const chunkLines = geminiSearchData.sources
            .filter((s) => !excludeSocialUrl(s.uri))
            .map((s, idx) => `[G${idx + 1}] ${s.title} — ${s.uri}`)
            .join('\n');
          contextSections.push(
            `=== 2. Gemini Google Web Search ===\n${geminiSearchData.text}\n${chunkLines}`
          );
        }
        if (exaHits.length > 0) {
          contextSections.push(
            `=== 3. Exa Web Search Results ===\n${exaHits
              .map((r, idx) => `[EX${idx + 1}] Title: ${r.title}\nURL: ${r.url}\nSnippet: ${r.content}`)
              .join('\n\n')}`
          );
        }
        if (firecrawlHits.length > 0) {
          contextSections.push(
            `=== 4. Firecrawl Web Search Results ===\n${firecrawlHits
              .map((r, idx) => `[FC${idx + 1}] Title: ${r.title}\nURL: ${r.url}\nSnippet: ${r.content}`)
              .join('\n\n')}`
          );
        }
        if (tavilyHits.length > 0) {
          contextSections.push(
            `=== 5. Tavily Web Search Results ===\n${tavilyHits
              .map(
                (r, idx) =>
                  `[T${idx + 1}] Title: ${r.title ?? ''}\nURL: ${r.url ?? ''}\nSnippet: ${r.content ?? ''}`
              )
              .join('\n\n')}`
          );
        }
        if (siteEmailLines.length > 0) {
          contextSections.push(`=== 6. Direct Website Contact Scan ===\n${siteEmailLines.join('\n')}`);
        }

        const webEngine: SourceEngine =
          geminiSearchData && tavilyHits.length > 0
            ? 'gemini_tavily'
            : geminiSearchData
            ? 'gemini_search'
            : exaHits.length > 0
            ? 'exa'
            : firecrawlHits.length > 0
            ? 'firecrawl'
            : 'tavily';

        const webOnlyGuidance = includeYouTube
          ? [
              '- Autopilot Web + YouTube + Email mode: include businesses with official websites AND YouTube channels from section [YT*] or search results (skip TikTok or X/Twitter profile results).',
              '- Set channelHint="youtube" for [YT*] or youtube.com channel hits, "exa" for [EX*] hits, "firecrawl" for [FC*] hits, otherwise "web".',
              '- Extract youtubeChannelUrl whenever a youtube.com/@handle or /channel/ URL appears in [YT*], snippets, or Direct Website Contact Scan.',
              '- For every lead with a youtubeChannelUrl, write a customized youtubeComment matching the custom comment instructions/template.',
            ].join('\n')
          : [
              '- Autopilot Web Search & Email Only mode: ONLY return businesses with official company websites (skip YouTube, TikTok, or X/Twitter profile results).',
              '- Set channelHint="exa" for [EX*] hits, "firecrawl" for [FC*] hits, otherwise "web".',
              '- Prioritize leads where a public business email is available in snippets or Direct Website Contact Scan.',
            ].join('\n');

        let extractedLeads: DiscoveredLead[] = [];
        if (ai && contextSections.length > 0) {
          try {
            const rawExtracted = await extractProspectsWithGemini({
              ai,
              targetAudience,
              offerSummary,
              senderName,
              includeDrafts,
              emailOnly: webEmailOnly,
              includeYouTube,
              youtubeCommentStyle,
              rawSearchContext: contextSections.join('\n\n'),
              sourceEngine: webEngine,
              unifiedWebEngine: webEngine,
              maxLeads,
              extraGuidance: webOnlyGuidance,
            });
            extractedLeads = await enrichLeadsWithMissingContacts(ai, rawExtracted, {
              skipDirectScan: false,
              emailOnly: webEmailOnly,
              includeYouTube,
              senderName,
              offerSummary,
              youtubeCommentStyle,
              includeDrafts,
            });
          } catch (extractErr) {
            if (!isTransientOrQuotaError(extractErr)) {
              throw extractErr;
            }
          }
        }

        let fallbackLeads: DiscoveredLead[] = [];
        if (extractedLeads.length === 0) {
          const webFallback = buildTavilyWebFallbackLeads(
            externalWebHits,
            senderName,
            includeDrafts,
            maxLeads,
            true,
            includeYouTube,
            youtubeCommentStyle,
            offerSummary
          );
          const ytFallback = includeYouTube
            ? buildYouTubeFallbackLeads(
                ytChannels,
                senderName,
                includeDrafts,
                Math.max(4, Math.floor(maxLeads / 2)),
                youtubeCommentStyle,
                offerSummary
              ).map((l) => ({ ...l, instagramHandle: '', instagramMessage: '' }))
            : [];
          fallbackLeads = await enrichLeadsWithMissingContacts(
            null,
            interleaveLeadsByChannel([ytFallback, webFallback], maxLeads),
            {
              emailOnly: true,
              includeYouTube,
              senderName,
              offerSummary,
              youtubeCommentStyle,
              includeDrafts,
            }
          );
        }

        const rawFinal = attachRssVideoIdsToLeads(
          extractedLeads.length > 0 ? extractedLeads : fallbackLeads,
          ytChannels
        );
        const leads = (
          includeYouTube
            ? filterAutopilotWebAndYouTubeLeads(rawFinal)
            : filterWebOnlyEmailLeads(rawFinal)
        ).slice(0, maxLeads);

        const activeChannels = summarizeDiscoveredChannels(leads, sources);
        const youtubeUsed =
          includeYouTube &&
          (ytChannels.length > 0 ||
            leads.some((l) => Boolean(l.youtubeChannelUrl) || l.sourceEngine === 'youtube'));

        return res.json({
          leads,
          searchMeta: {
            provider: 'web_only',
            resultCount: leads.length,
            geminiSearchUsed: Boolean(geminiSearchData),
            tavilyUsed: tavilyHits.length > 0,
            exaUsed: exaHits.length > 0,
            firecrawlUsed: firecrawlHits.length > 0,
            youtubeUsed,
            instagramUsed: false,
            activeChannels,
            sources: sources.slice(0, 14),
          },
        });
      }

      if (searchProvider === 'all') {
        const ai = process.env.GEMINI_API_KEY ? getGeminiClient() : null;
        const hasTavily = Boolean(process.env.TAVILY_API_KEY);
        const hasExa = Boolean(process.env.EXA_API_KEY);
        const hasFirecrawl = Boolean(process.env.FIRECRAWL_API_KEY);
        const youtubeQuery = buildYouTubeSearchQuery(targetAudience);

        const [ytOutcome, tavilyOutcome, exaOutcome, firecrawlOutcome, geminiOutcome] =
          await Promise.allSettled([
            fetchYouTubeChannelsWithAbout(youtubeQuery, 5, { prioritizeFrequentCreators }),
            hasTavily
              ? Promise.all([
                  runTavilySearch(`${targetAudience} companies official website`, 4),
                  runTavilySearch(`${targetAudience} site:youtube.com/@ OR site:youtube.com/channel`, 4),
                  runTavilySearch(`${targetAudience} contact email OR "hello@" OR "info@"`, 4),
                ]).then(([webHits, ytHits, emailHits]) => ({
                  webHits,
                  ytHits,
                  emailHits,
                }))
              : Promise.resolve({
                  webHits: [] as TavilyResultItem[],
                  ytHits: [] as TavilyResultItem[],
                  emailHits: [] as TavilyResultItem[],
                }),
            hasExa
              ? Promise.all([
                  runExaSearch(`${targetAudience} official website contact email`, 4),
                  runExaSearch(`${targetAudience} youtube channel`, 4),
                ]).then(([exaWeb, exaYt]) => deduplicateWebHits([...exaWeb, ...exaYt]))
              : Promise.resolve([] as NormalizedWebHit[]),
            hasFirecrawl
              ? Promise.all([
                  runFirecrawlSearch(`${targetAudience} contact email official website`, 4),
                  runFirecrawlSearch(`${targetAudience} youtube channel`, 4),
                ]).then(([fcWeb, fcYt]) => deduplicateWebHits([...fcWeb, ...fcYt]))
              : Promise.resolve([] as NormalizedWebHit[]),
            ai
              ? generateContentWithFreeFallback(ai, {
                  contents: [
                    `Run a comprehensive prospect discovery search for "${targetAudience}" across web businesses AND active YouTube creators:`,
                    'Part A (Businesses & Websites): List up to 6 real companies/organizations matching this keyword that handle messaging, emailing, inquiries, or bookings manually. Include company name, website URL, location, public email if listed, and YouTube channel URL if listed.',
                    prioritizeFrequentCreators
                      ? 'Part B (Frequent Video Creators & YouTube Channels): List up to 4 real YouTube channels that frequently upload videos (weekly+ creators, educators, reviewers, or podcasters) matching this keyword, with exact youtube.com/@handle or /channel/ URL, linked website if listed, and any public email.'
                      : 'Part B (YouTube Channels): List up to 4 real YouTube channels matching this keyword with exact youtube.com/@handle or /channel/ URL, linked website if listed, and any public email.',
                    'Strict rule: Only include real businesses, channels, emails, and URLs that appear in Google Search results. Never invent or guess an email or channel URL.',
                  ].join('\n'),
                  config: {
                    tools: [{ googleSearch: {} }],
                  },
                })
              : Promise.resolve(null),
          ]);

        let ytChannels = ytOutcome.status === 'fulfilled' ? ytOutcome.value : [];
        const tavilyData =
          tavilyOutcome.status === 'fulfilled'
            ? tavilyOutcome.value
            : { webHits: [], ytHits: [], emailHits: [] };
        const tavilyAll: (TavilyResultItem & { engine: ExternalWebSearchEngine })[] = [
          ...tavilyData.webHits,
          ...tavilyData.ytHits,
          ...tavilyData.emailHits,
        ].map((item) => ({ ...item, engine: 'tavily' as const }));
        const exaHits = exaOutcome.status === 'fulfilled' ? exaOutcome.value : [];
        const firecrawlHits = firecrawlOutcome.status === 'fulfilled' ? firecrawlOutcome.value : [];
        const externalWebHits = [...exaHits, ...firecrawlHits, ...tavilyAll];
        const geminiResp = geminiOutcome.status === 'fulfilled' ? geminiOutcome.value : null;

        if (ytChannels.length === 0 && externalWebHits.length === 0 && !geminiResp) {
          if (geminiOutcome.status === 'rejected') {
            throw geminiOutcome.reason;
          }
          if (exaOutcome.status === 'rejected') {
            throw exaOutcome.reason;
          }
          if (firecrawlOutcome.status === 'rejected') {
            throw firecrawlOutcome.reason;
          }
          if (tavilyOutcome.status === 'rejected') {
            throw tavilyOutcome.reason;
          }
          return res.json({
            leads: [],
            searchMeta: {
              provider: 'all',
              resultCount: 0,
              activeChannels: [],
              sources: [],
            },
          });
        }

        const sources: DiscoverySource[] = [];
        const seenUri = new Set<string>();
        const pushSource = (src: DiscoverySource) => {
          if (!src.uri || seenUri.has(src.uri)) return;
          seenUri.add(src.uri);
          sources.push(src);
        };

        for (const ch of ytChannels) {
          pushSource({
            title: clampString(
              `${ch.candidate.title}${ch.about.subscriberCount ? ` (${ch.about.subscriberCount})` : ''}`,
              120
            ),
            uri: clampString(ch.candidate.channelUrl, BLUEPRINT_LIMITS.sourceUrl),
            engine: 'youtube',
          });
        }

        const geminiText = geminiResp?.text ?? '';
        const chunks = geminiResp?.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
        for (const c of chunks) {
          const uri = clampString(c.web?.uri, BLUEPRINT_LIMITS.sourceUrl);
          if (!uri) continue;
          const lower = uri.toLowerCase();
          pushSource({
            title: clampString(c.web?.title || uri, 120),
            uri,
            engine: lower.includes('youtube.com') ? 'youtube' : 'gemini_search',
          });
        }

        for (const r of externalWebHits) {
          const uri = clampString(r.url, BLUEPRINT_LIMITS.sourceUrl);
          if (!uri) continue;
          const lower = uri.toLowerCase();
          pushSource({
            title: clampString(r.title || uri, 120),
            uri,
            engine: lower.includes('youtube.com') ? 'youtube' : r.engine,
          });
        }

        // Enrich YouTube channels + company URLs concurrently via free HTML scraping
        const candidateWebUrls = Array.from(
          new Set(
            [
              ...sources.map((s) => s.uri),
              ...(geminiText.match(/https?:\/\/[^\s)"'<>]+/g) ?? []),
              ...externalWebHits.flatMap((t) => (t.content ?? '').match(/https?:\/\/[^\s)"'<>]+/g) ?? []),
            ]
              .map((u) => u.replace(/[.,;)]+$/, ''))
              .filter((u) => isValidHttpUrl(u) && !isNonPersonalPlatformHost(u))
          )
        ).slice(0, 5);

        const [ytEnrichedSettled, siteScanSettled] = await Promise.all([
          ytChannels.length > 0
            ? Promise.allSettled(
                ytChannels.map(async ({ candidate, about }) => {
                  const candidateLinks = [about.website, ...about.externalLinks].filter(Boolean);
                  const [siteRes, vidRes] = await Promise.all([
                    !about.email && candidateLinks.length > 0
                      ? scrapeUrlsForPublicContacts(candidateLinks, about.website)
                      : Promise.resolve({ email: '', instagramHandle: '', youtubeChannelUrl: '', foundOnUrl: '' }),
                    !about.email
                      ? fetchYouTubeVideoDescriptionContacts(candidate.channelUrl)
                      : Promise.resolve({ email: '', instagramHandle: '', foundOnUrl: '' }),
                  ]);
                  if (siteRes.foundOnUrl) {
                    pushSource({
                      title: clampString(`${candidate.title} Contact Page`, 120),
                      uri: clampString(siteRes.foundOnUrl, BLUEPRINT_LIMITS.sourceUrl),
                      engine: 'youtube',
                    });
                  }
                  return {
                    candidate,
                    about: {
                      ...about,
                      email: about.email || siteRes.email || vidRes.email,
                      instagramHandle: '',
                    },
                  };
                })
              )
            : Promise.resolve([]),
          candidateWebUrls.length > 0
            ? Promise.allSettled(
                candidateWebUrls.map((u) => scrapeUrlsForPublicContacts([u], u))
              )
            : Promise.resolve([]),
        ]);

        if (ytEnrichedSettled.length > 0) {
          ytChannels = ytEnrichedSettled.map((res, idx) =>
            res.status === 'fulfilled' ? res.value : ytChannels[idx]
          );
        }

        const siteScanLines: string[] = [];
        for (let i = 0; i < candidateWebUrls.length; i += 1) {
          const outcome = siteScanSettled[i];
          if (outcome?.status === 'fulfilled' && (outcome.value.email || outcome.value.youtubeChannelUrl)) {
            siteScanLines.push(
              `Site: ${candidateWebUrls[i]} | Email: ${outcome.value.email || 'none'}${
                outcome.value.youtubeChannelUrl ? ` | YT: ${outcome.value.youtubeChannelUrl}` : ''
              }`
            );
          }
        }

        const contextSections: string[] = [];
        if (ytChannels.length > 0) {
          contextSections.push(
            `=== 1. YouTube Channels & /about Details ===\n${formatYouTubeChannelContextLines(ytChannels, true)}`
          );
        }

        if (geminiText) {
          const chunkLines = chunks
            .map((c, idx) => `[G${idx + 1}] ${c.web?.title ?? ''} — ${c.web?.uri ?? ''}`)
            .join('\n');
          contextSections.push(
            `=== 2. Gemini Google Search (Web Businesses + YouTube) ===\n${geminiText}\n${chunkLines}`
          );
        }

        if (tavilyAll.length > 0) {
          const tavilyText = tavilyAll
            .map(
              (r, idx) =>
                `[T${idx + 1}] Title: ${r.title ?? ''}\nURL: ${r.url ?? ''}\nSnippet: ${r.content ?? ''}`
            )
            .join('\n\n');
          contextSections.push(`=== 3. Tavily Web & YouTube Search Results ===\n${tavilyText}`);
        }

        if (exaHits.length > 0) {
          const exaText = exaHits
            .map(
              (r, idx) =>
                `[EX${idx + 1}] Title: ${r.title}\nURL: ${r.url}\nSnippet: ${r.content}`
            )
            .join('\n\n');
          contextSections.push(`=== 4. Exa Web Search Results ===\n${exaText}`);
        }

        if (firecrawlHits.length > 0) {
          const fcText = firecrawlHits
            .map(
              (r, idx) =>
                `[FC${idx + 1}] Title: ${r.title}\nURL: ${r.url}\nSnippet: ${r.content}`
            )
            .join('\n\n');
          contextSections.push(`=== 5. Firecrawl Web Search & Markdown Results ===\n${fcText}`);
        }

        if (siteScanLines.length > 0) {
          contextSections.push(`=== 6. Direct Site Contact Scan ===\n${siteScanLines.join('\n')}`);
        }

        const webEngine: SourceEngine =
          geminiResp && tavilyAll.length > 0
            ? 'gemini_tavily'
            : geminiResp
            ? 'gemini_search'
            : exaHits.length > 0
            ? 'exa'
            : firecrawlHits.length > 0
            ? 'firecrawl'
            : 'tavily';

        const ytFallback = buildYouTubeFallbackLeads(
          ytChannels,
          senderName,
          includeDrafts,
          5,
          youtubeCommentStyle,
          offerSummary
        );
        const webFallback = buildTavilyWebFallbackLeads(
          [
            ...exaHits,
            ...firecrawlHits,
            ...tavilyData.webHits.map((t) => ({ ...t, engine: 'tavily' as const })),
            ...tavilyData.emailHits.map((t) => ({ ...t, engine: 'tavily' as const })),
          ],
          senderName,
          includeDrafts,
          6,
          false,
          true,
          youtubeCommentStyle,
          offerSummary
        );

        const unifiedGuidance = [
          `- This is a unified Web + YouTube search. Aim for a balanced mix across YouTube channels (set channelHint="youtube") and web businesses (set channelHint="exa" if primarily from [EX*], "firecrawl" if primarily from [FC*], otherwise "web") — up to ${Math.max(3, Math.ceil(maxLeads / 2))} from each channel.`,
          '- For YouTube leads: set contactRole to "YouTube Educator" (if educational/tutoring) or "YouTube Creator", sourceUrl & youtubeChannelUrl to the YouTube channel URL, include a customized youtubeComment, and preserve any Public Email Found.',
          '- For Web business leads: set channelHint="exa", "firecrawl", or "web" matching the source section, include their official website, any public email found, and youtubeChannelUrl + youtubeComment if their site links a YouTube channel.',
        ].join('\n');

        let extractedLeads: DiscoveredLead[] = [];
        if (ai && contextSections.length > 0) {
          try {
            const rawExtracted = await extractProspectsWithGemini({
              ai,
              targetAudience,
              offerSummary,
              senderName,
              includeDrafts,
              includeYouTube: true,
              youtubeCommentStyle,
              rawSearchContext: contextSections.join('\n\n'),
              sourceEngine: webEngine,
              unifiedWebEngine: webEngine,
              maxLeads,
              extraGuidance: unifiedGuidance,
            });
            extractedLeads = await enrichLeadsWithMissingContacts(ai, rawExtracted, {
              skipDirectScan: true,
              emailOnly: true,
              includeYouTube: true,
              senderName,
              offerSummary,
              youtubeCommentStyle,
              includeDrafts,
            });
          } catch (extractErr) {
            if (!isTransientOrQuotaError(extractErr)) {
              throw extractErr;
            }
          }
        }

        const ytExtracted = extractedLeads.filter((l) => l.sourceEngine === 'youtube');
        const webExtracted = extractedLeads.filter((l) => l.sourceEngine !== 'youtube');

        const leads = attachRssVideoIdsToLeads(
          interleaveLeadsByChannel(
            [
              ytExtracted.length > 0 ? ytExtracted : ytFallback,
              webExtracted.length > 0 ? webExtracted : webFallback,
            ],
            maxLeads
          ),
          ytChannels
        );

        const activeChannels = summarizeDiscoveredChannels(leads, sources);

        return res.json({
          leads,
          searchMeta: {
            provider: 'all',
            resultCount: leads.length,
            geminiSearchUsed: Boolean(geminiResp),
            tavilyUsed: tavilyAll.length > 0,
            exaUsed: exaHits.length > 0,
            firecrawlUsed: firecrawlHits.length > 0,
            youtubeUsed: ytChannels.length > 0 || leads.some((l) => l.sourceEngine === 'youtube' || Boolean(l.youtubeChannelUrl)),
            instagramUsed: false,
            activeChannels,
            sources: sources.slice(0, 16),
          },
        });
      }

      if (searchProvider === 'youtube') {
        const youtubeQuery = buildYouTubeSearchQuery(targetAudience);
        let channels: EnrichedYouTubeChannel[] = [];
        try {
          channels = await fetchYouTubeChannelsWithAbout(
            youtubeQuery,
            Math.min(maxLeads + 2, 10),
            { prioritizeFrequentCreators }
          );
        } catch {
          channels = [];
        }

        const sources: DiscoverySource[] = [];
        const seenUri = new Set<string>();
        const pushSource = (src: DiscoverySource) => {
          if (!src.uri || seenUri.has(src.uri)) return;
          seenUri.add(src.uri);
          sources.push(src);
        };

        for (const item of channels) {
          pushSource({
            title: clampString(
              `${item.candidate.title}${item.about.subscriberCount ? ` (${item.about.subscriberCount})` : ''}`,
              120
            ),
            uri: clampString(item.candidate.channelUrl, BLUEPRINT_LIMITS.sourceUrl),
            engine: 'youtube',
          });
        }

        // Free direct scan of linked tutor websites, /contact pages, external links & latest YouTube video descriptions (concurrent)
        if (channels.length > 0) {
          const siteEnrichments = await Promise.allSettled(
            channels.map(async ({ candidate, about }) => {
              const candidateLinks = [about.website, ...about.externalLinks].filter(Boolean);
              const [siteRes, vidRes] = await Promise.all([
                (!about.email || !about.instagramHandle) && candidateLinks.length > 0
                  ? scrapeUrlsForPublicContacts(candidateLinks, about.website)
                  : Promise.resolve({ email: '', instagramHandle: '', youtubeChannelUrl: '', foundOnUrl: '' }),
                !about.email
                  ? fetchYouTubeVideoDescriptionContacts(candidate.channelUrl)
                  : Promise.resolve({ email: '', instagramHandle: '', foundOnUrl: '' }),
              ]);

              const nextEmail = about.email || siteRes.email || vidRes.email;
              const nextIg =
                about.instagramHandle || siteRes.instagramHandle || vidRes.instagramHandle;

              if (siteRes.foundOnUrl) {
                pushSource({
                  title: clampString(`${candidate.title} Contact Page`, 120),
                  uri: clampString(siteRes.foundOnUrl, BLUEPRINT_LIMITS.sourceUrl),
                  engine: 'youtube',
                });
              }

              return {
                candidate,
                about: {
                  ...about,
                  email: nextEmail,
                  instagramHandle: nextIg,
                },
              };
            })
          );

          channels = siteEnrichments.map((res, idx) =>
            res.status === 'fulfilled' ? res.value : channels[idx]
          );
        }

        const contextSections: string[] = [];
        if (channels.length > 0) {
          contextSections.push(
            `=== Live YouTube Channels & /about Details ===\n${formatYouTubeChannelContextLines(channels, true)}`
          );
        }

        // Optional free Tavily enrichment if configured (especially helpful for missing emails/IG or when direct HTML fetch returned 0)
        if (process.env.TAVILY_API_KEY) {
          try {
            const tavilyQueries =
              channels.length === 0
                ? [runTavilySearch(`${youtubeQuery} site:youtube.com`, 6)]
                : [
                    runTavilySearch(
                      `${channels
                        .slice(0, 4)
                        .map((c) => `"${c.candidate.title}"`)
                        .join(' OR ')} email OR contact`,
                      5
                    ),
                  ];
            const tavilyRes = (await Promise.all(tavilyQueries)).flat();
            if (tavilyRes.length > 0) {
              for (const r of tavilyRes) {
                const uri = clampString(r.url, BLUEPRINT_LIMITS.sourceUrl);
                if (uri) {
                  pushSource({
                    title: clampString(r.title || uri, 120),
                    uri,
                    engine: uri.includes('youtube.com') ? 'youtube' : 'tavily',
                  });
                }
              }
              const tavilyText = tavilyRes
                .map(
                  (r, idx) =>
                    `[T${idx + 1}] Title: ${r.title ?? ''}\nURL: ${r.url ?? ''}\nSnippet: ${r.content ?? ''}`
                )
                .join('\n\n');
              contextSections.push(`=== Tavily Web & Contact Results ===\n${tavilyText}`);
            }
          } catch {
            // Keep YouTube direct discovery running even if Tavily fails
          }
        }

        const ai = process.env.GEMINI_API_KEY ? getGeminiClient() : null;

        // Fallback to Gemini Google Search if direct YouTube HTML and Tavily returned nothing
        if (contextSections.length === 0 && ai) {
          const fallbackSearch = await runGeminiWebSearch(
            ai,
            `${youtubeQuery} YouTube channels creators contact email`,
            maxLeads
          );
          for (const s of fallbackSearch.sources) {
            pushSource(s);
          }
          if (fallbackSearch.text) {
            contextSections.push(`=== Gemini YouTube Channel Search ===\n${fallbackSearch.text}`);
          }
        }

        if (contextSections.length === 0) {
          return res.json({
            leads: [],
            searchMeta: { provider: 'youtube', resultCount: 0, sources: [] },
          });
        }

        const youtubeGuidance = [
          '- These prospects are YouTube channels across any requested niche (creators, brands, podcasters, reviewers, coaches, agencies, or educators).',
          '- Set companyName to the YouTube channel name, contactRole to "YouTube Educator" if educational/tutoring or "YouTube Creator" otherwise, sourceUrl AND youtubeChannelUrl to the exact YouTube channel URL, website to their linked personal/business website (or their YouTube channel URL if no separate website is listed), and location to their subscriber count (e.g. "539K subscribers") or country if known.',
          '- Preserve any Public Email Found shown in the channel records.',
          '- In fitReason, email, and customized youtubeComment, tailor the outreach to their actual channel niche using our offer summary.',
        ].join('\n');

        let leads: DiscoveredLead[] = [];
        if (ai) {
          try {
            leads = await extractProspectsWithGemini({
              ai,
              targetAudience,
              offerSummary,
              senderName,
              includeDrafts,
              includeYouTube: true,
              youtubeCommentStyle,
              rawSearchContext: contextSections.join('\n\n'),
              sourceEngine: 'youtube',
              maxLeads,
              extraGuidance: youtubeGuidance,
            });
          } catch (extractErr) {
            if (isTransientOrQuotaError(extractErr) && channels.length > 0) {
              leads = buildYouTubeFallbackLeads(
                channels,
                senderName,
                includeDrafts,
                maxLeads,
                youtubeCommentStyle,
                offerSummary
              );
            } else {
              throw extractErr;
            }
          }
        }
        if (leads.length === 0 && channels.length > 0) {
          leads = buildYouTubeFallbackLeads(
            channels,
            senderName,
            includeDrafts,
            maxLeads,
            youtubeCommentStyle,
            offerSummary
          );
        }

        // Final 1-shot batched Google Search lookup for any YouTube channels still missing email
        leads = await enrichLeadsWithMissingContacts(ai, leads, {
          skipDirectScan: true,
          emailOnly: true,
          includeYouTube: true,
          senderName,
          offerSummary,
          youtubeCommentStyle,
          includeDrafts,
        });

        leads = attachRssVideoIdsToLeads(leads, channels);

        return res.json({
          leads,
          searchMeta: {
            provider: 'youtube',
            resultCount: channels.length || leads.length,
            sources: sources.slice(0, 10),
          },
        });
      }

      const ai = process.env.GEMINI_API_KEY ? getGeminiClient() : null;

      if (searchProvider === 'exa') {
        if (!process.env.EXA_API_KEY) {
          return res.status(400).json({
            error: 'EXA_API_KEY_MISSING',
            message:
              'Exa API key is not set in Settings > Secrets. Add EXA_API_KEY or switch Search Engine to All Channels / Gemini Web Search.',
          });
        }

        const [primaryHits, socialHits] = await Promise.all([
          runExaSearch(`${targetAudience} official website contact email`, 6),
          runExaSearch(`${targetAudience} youtube channel`, 4),
        ]);
        const combined = deduplicateWebHits([...primaryHits, ...socialHits]);
        if (combined.length === 0) {
          return res.json({ leads: [], searchMeta: { provider: 'exa', resultCount: 0, sources: [] } });
        }

        const sources: DiscoverySource[] = combined.map((r) => ({
          title: clampString(r.title || r.url, 120),
          uri: clampString(r.url, BLUEPRINT_LIMITS.sourceUrl),
          engine: 'exa',
        }));

        const contextText = combined
          .map((r, idx) => `[EX${idx + 1}] Title: ${r.title}\nURL: ${r.url}\nSnippet: ${r.content}`)
          .join('\n\n');

        let leads: DiscoveredLead[] = [];
        if (ai) {
          try {
            const rawLeads = await extractProspectsWithGemini({
              ai,
              targetAudience,
              offerSummary,
              senderName,
              includeDrafts,
              includeYouTube: true,
              youtubeCommentStyle,
              rawSearchContext: contextText,
              sourceEngine: 'exa',
              maxLeads,
            });
            leads = await enrichLeadsWithMissingContacts(ai, rawLeads, {
              includeYouTube: true,
              senderName,
              offerSummary,
              youtubeCommentStyle,
              includeDrafts,
            });
          } catch (extractErr) {
            if (!isTransientOrQuotaError(extractErr)) throw extractErr;
            leads = await enrichLeadsWithMissingContacts(
              null,
              buildTavilyWebFallbackLeads(
                combined,
                senderName,
                includeDrafts,
                maxLeads,
                false,
                true,
                youtubeCommentStyle,
                offerSummary
              ),
              { includeYouTube: true, senderName, offerSummary, youtubeCommentStyle, includeDrafts }
            );
          }
        } else {
          leads = await enrichLeadsWithMissingContacts(
            null,
            buildTavilyWebFallbackLeads(
              combined,
              senderName,
              includeDrafts,
              maxLeads,
              false,
              true,
              youtubeCommentStyle,
              offerSummary
            ),
            { includeYouTube: true, senderName, offerSummary, youtubeCommentStyle, includeDrafts }
          );
        }

        return res.json({
          leads,
          searchMeta: {
            provider: 'exa',
            resultCount: combined.length,
            exaUsed: true,
            sources: sources.slice(0, 10),
          },
        });
      }

      if (searchProvider === 'firecrawl') {
        if (!process.env.FIRECRAWL_API_KEY) {
          return res.status(400).json({
            error: 'FIRECRAWL_API_KEY_MISSING',
            message:
              'Firecrawl API key is not set in Settings > Secrets. Add FIRECRAWL_API_KEY or switch Search Engine to All Channels / Gemini Web Search.',
          });
        }

        const [primaryHits, contactHits] = await Promise.all([
          runFirecrawlSearch(`${targetAudience} official website`, 5),
          runFirecrawlSearch(`${targetAudience} contact email OR youtube channel`, 4),
        ]);
        const combined = deduplicateWebHits([...primaryHits, ...contactHits]);
        if (combined.length === 0) {
          return res.json({
            leads: [],
            searchMeta: { provider: 'firecrawl', resultCount: 0, sources: [] },
          });
        }

        const sources: DiscoverySource[] = combined.map((r) => ({
          title: clampString(r.title || r.url, 120),
          uri: clampString(r.url, BLUEPRINT_LIMITS.sourceUrl),
          engine: 'firecrawl',
        }));

        const contextText = combined
          .map((r, idx) => `[FC${idx + 1}] Title: ${r.title}\nURL: ${r.url}\nSnippet: ${r.content}`)
          .join('\n\n');

        let leads: DiscoveredLead[] = [];
        if (ai) {
          try {
            const rawLeads = await extractProspectsWithGemini({
              ai,
              targetAudience,
              offerSummary,
              senderName,
              includeDrafts,
              includeYouTube: true,
              youtubeCommentStyle,
              rawSearchContext: contextText,
              sourceEngine: 'firecrawl',
              maxLeads,
            });
            leads = await enrichLeadsWithMissingContacts(ai, rawLeads, {
              includeYouTube: true,
              senderName,
              offerSummary,
              youtubeCommentStyle,
              includeDrafts,
            });
          } catch (extractErr) {
            if (!isTransientOrQuotaError(extractErr)) throw extractErr;
            leads = await enrichLeadsWithMissingContacts(
              null,
              buildTavilyWebFallbackLeads(
                combined,
                senderName,
                includeDrafts,
                maxLeads,
                false,
                true,
                youtubeCommentStyle,
                offerSummary
              ),
              { includeYouTube: true, senderName, offerSummary, youtubeCommentStyle, includeDrafts }
            );
          }
        } else {
          leads = await enrichLeadsWithMissingContacts(
            null,
            buildTavilyWebFallbackLeads(
              combined,
              senderName,
              includeDrafts,
              maxLeads,
              false,
              true,
              youtubeCommentStyle,
              offerSummary
            ),
            { includeYouTube: true, senderName, offerSummary, youtubeCommentStyle, includeDrafts }
          );
        }

        return res.json({
          leads,
          searchMeta: {
            provider: 'firecrawl',
            resultCount: combined.length,
            firecrawlUsed: true,
            sources: sources.slice(0, 10),
          },
        });
      }

      if (searchProvider === 'tavily') {
        if (!process.env.TAVILY_API_KEY) {
          return res.status(400).json({
            error: 'TAVILY_API_KEY_MISSING',
            message:
              'Tavily API key is not set in Settings > Secrets. Add a free Tavily API key (1,000 searches/mo free at tavily.com) or switch Search Engine to Gemini Web Search.',
          });
        }

        const [primaryResults, contactResults, ytResults] = await Promise.all([
          runTavilySearch(`${targetAudience} companies official website`, 5),
          runTavilySearch(`${targetAudience} contact email OR "hello@" OR "info@"`, 4),
          runTavilySearch(`${targetAudience} site:youtube.com/@ OR site:youtube.com/channel`, 4),
        ]);

        const combined = [...primaryResults, ...contactResults, ...ytResults];
        if (combined.length === 0) {
          return res.json({ leads: [], searchMeta: { provider: 'tavily', resultCount: 0, sources: [] } });
        }

        const sources: DiscoverySource[] = [];
        const seenUri = new Set<string>();
        for (const r of combined) {
          const uri = clampString(r.url, BLUEPRINT_LIMITS.sourceUrl);
          if (!uri || seenUri.has(uri)) continue;
          seenUri.add(uri);
          sources.push({
            title: clampString(r.title || uri, 120),
            uri,
            engine: 'tavily',
          });
        }

        const contextText = combined
          .map(
            (r, idx) =>
              `[${idx + 1}] Title: ${r.title ?? ''}\nURL: ${r.url ?? ''}\nSnippet: ${r.content ?? ''}`
          )
          .join('\n\n');

        let leads: DiscoveredLead[] = [];
        if (ai) {
          try {
            const rawLeads = await extractProspectsWithGemini({
              ai,
              targetAudience,
              offerSummary,
              senderName,
              includeDrafts,
              includeYouTube: true,
              youtubeCommentStyle,
              rawSearchContext: contextText,
              sourceEngine: 'tavily',
              maxLeads,
            });
            leads = await enrichLeadsWithMissingContacts(ai, rawLeads, {
              includeYouTube: true,
              senderName,
              offerSummary,
              youtubeCommentStyle,
              includeDrafts,
            });
          } catch (extractErr) {
            if (!isTransientOrQuotaError(extractErr)) throw extractErr;
            leads = await enrichLeadsWithMissingContacts(
              null,
              buildTavilyWebFallbackLeads(
                combined,
                senderName,
                includeDrafts,
                maxLeads,
                false,
                true,
                youtubeCommentStyle,
                offerSummary
              ),
              { includeYouTube: true, senderName, offerSummary, youtubeCommentStyle, includeDrafts }
            );
          }
        } else {
          leads = await enrichLeadsWithMissingContacts(
            null,
            buildTavilyWebFallbackLeads(
              combined,
              senderName,
              includeDrafts,
              maxLeads,
              false,
              true,
              youtubeCommentStyle,
              offerSummary
            ),
            { includeYouTube: true, senderName, offerSummary, youtubeCommentStyle, includeDrafts }
          );
        }

        return res.json({
          leads,
          searchMeta: {
            provider: 'tavily',
            resultCount: combined.length,
            sources: sources.slice(0, 8),
          },
        });
      }

      if (!ai) {
        throw new Error('GEMINI_API_KEY_MISSING');
      }

      if (searchProvider === 'both') {
        const hasTavily = Boolean(process.env.TAVILY_API_KEY);
        const [tavilyOutcome, geminiSearchOutcome] = await Promise.allSettled([
          hasTavily
            ? Promise.all([
                runTavilySearch(`${targetAudience} companies official website`, 5),
                runTavilySearch(`${targetAudience} contact email OR "hello@" OR "info@"`, 4),
                runTavilySearch(`${targetAudience} site:youtube.com/@ OR site:youtube.com/channel`, 4),
              ]).then(([a, b, c]) => [...a, ...b, ...c])
            : Promise.resolve([] as TavilyResultItem[]),
          runGeminiWebSearch(ai, targetAudience, maxLeads),
        ]);

        const tavilyItems = tavilyOutcome.status === 'fulfilled' ? tavilyOutcome.value : [];
        const geminiSearchData =
          geminiSearchOutcome.status === 'fulfilled' ? geminiSearchOutcome.value : null;

        if (tavilyItems.length === 0 && !geminiSearchData) {
          if (geminiSearchOutcome.status === 'rejected') {
            throw geminiSearchOutcome.reason;
          }
          if (tavilyOutcome.status === 'rejected') {
            throw tavilyOutcome.reason;
          }
          return res.json({ leads: [], searchMeta: { provider: 'both', resultCount: 0, sources: [] } });
        }

        const allSources: DiscoverySource[] = [];
        const seenUri = new Set<string>();
        const pushSource = (src: DiscoverySource) => {
          if (!src.uri || seenUri.has(src.uri)) return;
          seenUri.add(src.uri);
          allSources.push(src);
        };

        for (const s of geminiSearchData?.sources ?? []) {
          pushSource(s);
        }
        for (const r of tavilyItems) {
          const uri = clampString(r.url, BLUEPRINT_LIMITS.sourceUrl);
          if (uri) {
            pushSource({
              title: clampString(r.title || uri, 120),
              uri,
              engine: 'tavily',
            });
          }
        }

        const contextSections: string[] = [];
        if (geminiSearchData) {
          const sourceLines = geminiSearchData.sources
            .map((s, idx) => `[G${idx + 1}] ${s.title} — ${s.uri}`)
            .join('\n');
          contextSections.push(
            `=== Gemini Google Search Grounding Results ===\n${geminiSearchData.text}\n${sourceLines}`
          );
        }

        if (tavilyItems.length > 0) {
          const tavilyText = tavilyItems
            .map(
              (r, idx) =>
                `[T${idx + 1}] Title: ${r.title ?? ''}\nURL: ${r.url ?? ''}\nSnippet: ${r.content ?? ''}`
            )
            .join('\n\n');
          contextSections.push(`=== Tavily Web Search Results ===\n${tavilyText}`);
        }

        // If Gemini Google Search grounding hit quota/unavailable, use Gemini URL Context on top Tavily pages
        let geminiUrlContextUsed = false;
        if (!geminiSearchData && tavilyItems.length > 0) {
          try {
            const candidateUrls = tavilyItems
              .map((r) => r.url ?? '')
              .filter((u) => isValidHttpUrl(u))
              .slice(0, 3);
            const enriched = await runGeminiUrlContextEnrichment(ai, candidateUrls, targetAudience);
            if (enriched.summaryText) {
              geminiUrlContextUsed = true;
              contextSections.push(
                `=== Gemini Live Web Page Scan (URL Context) ===\n${enriched.summaryText}`
              );
              for (const u of enriched.usedUrls) {
                allSources.push({ title: u, uri: u, engine: 'gemini_url_context' });
              }
            }
          } catch {
            // Proceed with Tavily results if URL context fails
          }
        }

        const rawLeads = await extractProspectsWithGemini({
          ai,
          targetAudience,
          offerSummary,
          senderName,
          includeDrafts,
          includeYouTube: true,
          youtubeCommentStyle,
          rawSearchContext: contextSections.join('\n\n'),
          sourceEngine:
            geminiSearchData || geminiUrlContextUsed
              ? hasTavily && tavilyItems.length > 0
                ? 'gemini_tavily'
                : 'gemini_search'
              : 'tavily',
          maxLeads,
        });
        const leads = await enrichLeadsWithMissingContacts(ai, rawLeads, {
          includeYouTube: true,
          senderName,
          offerSummary,
          youtubeCommentStyle,
          includeDrafts,
        });

        return res.json({
          leads,
          searchMeta: {
            provider: 'both',
            resultCount: tavilyItems.length + (geminiSearchData?.sources.length ?? 0),
            geminiSearchUsed: Boolean(geminiSearchData),
            geminiUrlContextUsed,
            tavilyUsed: tavilyItems.length > 0,
            sources: allSources.slice(0, 10),
          },
        });
      }

      // Free built-in Gemini Web Search grounding (with Flash-Lite fallback,
      // and Tavily + Gemini URL Context fallback if Google Search grounding quota is exhausted)
      try {
        const geminiSearchData = await runGeminiWebSearch(ai, targetAudience, maxLeads);
        const sourceLines = geminiSearchData.sources
          .map((s, idx) => `[${idx + 1}] ${s.title} — ${s.uri}`)
          .join('\n');

        const rawContext = `${geminiSearchData.text}\n\nGrounding URLs:\n${sourceLines}`;
        const rawLeads = await extractProspectsWithGemini({
          ai,
          targetAudience,
          offerSummary,
          senderName,
          includeDrafts,
          includeYouTube: true,
          youtubeCommentStyle,
          rawSearchContext: rawContext,
          sourceEngine: 'gemini_search',
          maxLeads,
        });
        const leads = await enrichLeadsWithMissingContacts(ai, rawLeads, {
          includeYouTube: true,
          senderName,
          offerSummary,
          youtubeCommentStyle,
          includeDrafts,
        });

        return res.json({
          leads,
          searchMeta: {
            provider: 'gemini_search',
            resultCount: geminiSearchData.sources.length || leads.length,
            geminiSearchUsed: true,
            sources: geminiSearchData.sources.slice(0, 8),
          },
        });
      } catch (groundingErr) {
        if (isQuotaOrRateLimitError(groundingErr) && process.env.TAVILY_API_KEY) {
          const [primaryResults, contactResults, ytResults] = await Promise.all([
            runTavilySearch(`${targetAudience} companies official website`, 5),
            runTavilySearch(`${targetAudience} contact email OR "hello@" OR "info@"`, 4),
            runTavilySearch(`${targetAudience} site:youtube.com/@ OR site:youtube.com/channel`, 4),
          ]);
          const combined = [...primaryResults, ...contactResults, ...ytResults];
          if (combined.length === 0) {
            return res.json({
              leads: [],
              searchMeta: {
                provider: 'tavily',
                resultCount: 0,
                fallbackFrom: 'gemini_search',
                sources: [],
              },
            });
          }

          const sources: DiscoverySource[] = [];
          const seenUri = new Set<string>();
          for (const r of combined) {
            const uri = clampString(r.url, BLUEPRINT_LIMITS.sourceUrl);
            if (!uri || seenUri.has(uri)) continue;
            seenUri.add(uri);
            sources.push({
              title: clampString(r.title || uri, 120),
              uri,
              engine: 'tavily',
            });
          }

          const contextText = combined
            .map(
              (r, idx) =>
                `[${idx + 1}] Title: ${r.title ?? ''}\nURL: ${r.url ?? ''}\nSnippet: ${r.content ?? ''}`
            )
            .join('\n\n');

          const rawLeads = await extractProspectsWithGemini({
            ai,
            targetAudience,
            offerSummary,
            senderName,
            includeDrafts,
            includeYouTube: true,
            youtubeCommentStyle,
            rawSearchContext: contextText,
            sourceEngine: 'tavily',
            maxLeads,
          });
          const leads = await enrichLeadsWithMissingContacts(ai, rawLeads, {
            includeYouTube: true,
            senderName,
            offerSummary,
            youtubeCommentStyle,
            includeDrafts,
          });
          return res.json({
            leads,
            searchMeta: {
              provider: 'tavily',
              resultCount: combined.length,
              fallbackFrom: 'gemini_search',
              sources: sources.slice(0, 8),
            },
          });
        }
        throw groundingErr;
      }
    } catch (err) {
      const formatted = formatUpstreamGeminiError(err);
      if (formatted.status >= 500) {
        console.error('Discover error:', err);
      } else {
        console.warn(`Discover warning (${formatted.code}): ${formatted.message}`);
      }
      return res.status(formatted.status).json({
        error: formatted.code,
        message: formatted.message,
      });
    }
  });

  app.post('/api/agent/enrich', async (req, res) => {
    try {
      const companyName = clampString(req.body?.companyName, BLUEPRINT_LIMITS.companyName);
      const website = clampString(req.body?.website, BLUEPRINT_LIMITS.website);
      const offerSummary = clampString(req.body?.offerSummary, BLUEPRINT_LIMITS.offerSummary);
      const senderName = clampString(req.body?.senderName, BLUEPRINT_LIMITS.senderName) || 'Alex';
      const youtubeCommentStyle =
        clampString(req.body?.youtubeCommentStyle, BLUEPRINT_LIMITS.youtubeCommentStyle) ||
        DEFAULT_YOUTUBE_COMMENT_STYLE;

      if (!companyName || !isValidHttpUrl(website)) {
        return res.status(400).json({
          error: 'INVALID_INPUT',
          message: 'A valid http/https company website URL is required to scan with Gemini.',
        });
      }

      const ai = getGeminiClient();
      const pageScan = await generateContentWithFreeFallback(ai, {
        contents: [
          `Read ${website} using URL Context for ${companyName}.`,
          'Extract: any explicitly listed public business contact email, any official YouTube channel URL (youtube.com/@handle or /channel/UC...), key team/founder name and role if shown, city/location, and specific workflows/systems on their site (messaging, inquiries, emailing, bookings, orders) that could be automated.',
          `Offer context: ${offerSummary || 'Make & AI automation workflows for messaging, emailing, and daily follow-ups'}`,
          'Never invent or guess an email address or YouTube channel URL that is not on the page.',
        ].join('\n'),
        config: {
          tools: [{ urlContext: {} }],
        },
      });

      const structured = await generateContentWithFreeFallback(ai, {
        contents: [
          `Company: ${companyName}`,
          `Website: ${website}`,
          `Offer: ${offerSummary}`,
          `Sender name: ${senderName}`,
          SENDER_POSITIONING_DIRECTIVE,
          `Convert the live webpage scan below into structured JSON. Only include email and youtubeChannelUrl if they literally appeared on the website (or if website itself is a YouTube channel); otherwise "". Set instagramHandle and instagramMessage to "". Write fitReason highlighting what systems/messaging/email workflows they can automate. Also draft a personalized plain-text outreach email (subject under 65 chars, body 75-115 words, no hype/exclamation marks), AND—if a YouTube channel is found—a customized YouTube comment (youtubeComment, 140-350 chars) following: "${youtubeCommentStyle}".`,
          '',
          pageScan.text ?? '',
        ].join('\n'),
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              email: { type: Type.STRING },
              instagramHandle: { type: Type.STRING },
              youtubeChannelUrl: { type: Type.STRING },
              contactName: { type: Type.STRING },
              contactRole: { type: Type.STRING },
              location: { type: Type.STRING },
              fitReason: { type: Type.STRING },
              emailSubject: { type: Type.STRING },
              emailBody: { type: Type.STRING },
              instagramMessage: { type: Type.STRING },
              youtubeComment: { type: Type.STRING },
            },
            required: [
              'email',
              'instagramHandle',
              'youtubeChannelUrl',
              'contactName',
              'contactRole',
              'location',
              'fitReason',
              'emailSubject',
              'emailBody',
              'instagramMessage',
              'youtubeComment',
            ],
          },
        },
      });

      const parsed = safeParseJsonFromModel<Record<string, unknown>>(structured.text ?? '{}', {});
      const rawEmail = clampString(parsed.email, BLUEPRINT_LIMITS.email);
      const directContact = await scrapeUrlsForPublicContacts([website], website);
      const parsedEmail = isAcceptablePublicEmail(rawEmail) ? rawEmail.toLowerCase() : '';
      let fcEmail = '';
      let fcIg = '';
      let fcYt = '';
      if (!parsedEmail && !directContact.email && process.env.FIRECRAWL_API_KEY) {
        const fcMarkdown = await runFirecrawlScrape(website);
        if (fcMarkdown) {
          fcEmail = extractEmailsFromTextOrHtml(fcMarkdown, website)[0] ?? '';
          fcIg = extractInstagramHandleFromHtml(fcMarkdown);
          fcYt = extractYouTubeChannelFromHtml(fcMarkdown);
        }
      }

      const resolvedYtUrl = clampString(
        normalizeYouTubeChannelUrl(parsed.youtubeChannelUrl) ||
          directContact.youtubeChannelUrl ||
          fcYt ||
          normalizeYouTubeChannelUrl(website),
        BLUEPRINT_LIMITS.youtubeChannelUrl
      );
      const resolvedYtHandle = resolvedYtUrl ? extractYouTubeHandle(resolvedYtUrl) : '';
      const templatedComment =
        resolvedYtUrl && hasCustomCommentTemplateTokens(youtubeCommentStyle)
          ? formatYouTubeCommentTemplate(youtubeCommentStyle, {
              contactName: clampString(parsed.contactName, BLUEPRINT_LIMITS.contactName),
              companyName,
              channelHandle: resolvedYtHandle,
              senderName,
              offerSummary,
            })
          : '';
      const resolvedYtComment = resolvedYtUrl
        ? clampString(
            templatedComment ||
              clampString(parsed.youtubeComment, BLUEPRINT_LIMITS.youtubeComment) ||
              buildFallbackYouTubeComment({
                companyName,
                contactName: clampString(parsed.contactName, BLUEPRINT_LIMITS.contactName),
                youtubeChannelUrl: resolvedYtUrl,
                youtubeHandle: resolvedYtHandle,
                senderName,
                offerSummary,
                youtubeCommentStyle,
              }),
            BLUEPRINT_LIMITS.youtubeComment
          )
        : '';

      return res.json({
        email: parsedEmail || directContact.email || fcEmail,
        instagramHandle: '',
        youtubeChannelUrl: resolvedYtUrl,
        youtubeHandle: resolvedYtHandle,
        contactName: clampString(parsed.contactName, BLUEPRINT_LIMITS.contactName),
        contactRole: clampString(parsed.contactRole, BLUEPRINT_LIMITS.contactRole),
        location: clampString(parsed.location, BLUEPRINT_LIMITS.location),
        fitReason: clampString(parsed.fitReason, BLUEPRINT_LIMITS.fitReason),
        emailSubject: clampString(parsed.emailSubject, BLUEPRINT_LIMITS.emailSubject),
        emailBody: clampString(parsed.emailBody, BLUEPRINT_LIMITS.emailBody),
        instagramMessage: '',
        youtubeComment: resolvedYtComment,
      });
    } catch (err) {
      const formatted = formatUpstreamGeminiError(err);
      if (formatted.status >= 500) {
        console.error('Enrich error:', err);
      } else {
        console.warn(`Enrich warning (${formatted.code}): ${formatted.message}`);
      }
      return res.status(formatted.status).json({
        error: formatted.code,
        message: formatted.message,
      });
    }
  });

  app.post('/api/agent/find-email', async (req, res) => {
    try {
      const companyName = clampString(req.body?.companyName, BLUEPRINT_LIMITS.companyName);
      const contactName = clampString(req.body?.contactName, BLUEPRINT_LIMITS.contactName);
      const website = clampString(req.body?.website, BLUEPRINT_LIMITS.website);
      const sourceUrl = clampString(req.body?.sourceUrl, BLUEPRINT_LIMITS.sourceUrl);
      const existingIg = normalizeInstagramHandle(req.body?.instagramHandle);

      if (!companyName) {
        return res.status(400).json({
          error: 'INVALID_INPUT',
          message: 'Company or channel name is required to search for an email.',
        });
      }

      let foundEmail = '';
      let foundIg = existingIg;
      let foundOnUrl = '';
      const candidateSites: string[] = [];
      if (isValidHttpUrl(website)) candidateSites.push(website);
      if (isValidHttpUrl(sourceUrl) && sourceUrl !== website) candidateSites.push(sourceUrl);

      // Layer 1: If a YouTube channel URL is present, scrape /about + external links + latest video description
      const ytUrl = [sourceUrl, website].find((u) => u.includes('youtube.com'));
      if (ytUrl) {
        const aboutHtml = await fetchHtmlSafely(`${ytUrl.replace(/\/+$/, '')}/about`, 5000, 2_500_000);
        if (aboutHtml) {
          const about = parseYouTubeAboutPage(aboutHtml);
          if (about.email && isAcceptablePublicEmail(about.email)) {
            foundEmail = about.email;
            foundOnUrl = `${ytUrl.replace(/\/+$/, '')}/about`;
          }
          if (!foundIg && about.instagramHandle) {
            foundIg = about.instagramHandle;
          }
          for (const ext of [about.website, ...about.externalLinks]) {
            if (isValidHttpUrl(ext) && !candidateSites.includes(ext)) {
              candidateSites.push(ext);
            }
          }
        }

        if (!foundEmail) {
          const vidRes = await fetchYouTubeVideoDescriptionContacts(ytUrl);
          if (vidRes.email) {
            foundEmail = vidRes.email;
            foundOnUrl = vidRes.foundOnUrl;
          }
          if (!foundIg && vidRes.instagramHandle) {
            foundIg = vidRes.instagramHandle;
          }
        }
      }

      // Layer 2: Direct website + /contact + /about + external link HTML scan
      if (!foundEmail && candidateSites.length > 0) {
        const siteRes = await scrapeUrlsForPublicContacts(candidateSites, website);
        if (siteRes.email) {
          foundEmail = siteRes.email;
          foundOnUrl = siteRes.foundOnUrl;
        }
        if (!foundIg && siteRes.instagramHandle) {
          foundIg = siteRes.instagramHandle;
        }
      }

      // Layer 2b: Firecrawl live markdown scrape if direct HTML scan found no email
      if (!foundEmail && process.env.FIRECRAWL_API_KEY && isValidHttpUrl(website) && !isNonPersonalPlatformHost(website)) {
        const fcMarkdown = await runFirecrawlScrape(website);
        if (fcMarkdown) {
          const fcEmails = extractEmailsFromTextOrHtml(fcMarkdown, website);
          if (fcEmails.length > 0) {
            foundEmail = fcEmails[0];
            foundOnUrl = website;
          }
          if (!foundIg) {
            foundIg = extractInstagramHandleFromHtml(fcMarkdown);
          }
        }
      }

      // Layer 3: Tavily, Exa & Firecrawl Web Search (whichever keys are configured)
      if (
        !foundEmail &&
        (process.env.TAVILY_API_KEY || process.env.EXA_API_KEY || process.env.FIRECRAWL_API_KEY)
      ) {
        try {
          const domain = normalizeDomainHost(website);
          const isSocialHost =
            domain.includes('youtube.com') ||
            domain.includes('instagram.com') ||
            domain.includes('linktr.ee') ||
            domain.includes('beacons.ai');
          const q =
            domain && !isSocialHost
              ? `("${companyName}" OR site:${domain}) (email OR contact)`
              : existingIg
              ? `("${existingIg}" OR "${companyName}") (email OR contact OR collab OR linktr.ee)`
              : `"${companyName}" ${contactName || ''} (email OR contact)`.trim();

          const [tavilyOutcome, exaOutcome, fcOutcome] = await Promise.allSettled([
            process.env.TAVILY_API_KEY ? runTavilySearch(q, 5) : Promise.resolve([]),
            process.env.EXA_API_KEY ? runExaSearch(q, 4) : Promise.resolve([]),
            process.env.FIRECRAWL_API_KEY ? runFirecrawlSearch(q, 4) : Promise.resolve([]),
          ]);

          const combinedSearchHits: TavilyResultItem[] = [
            ...(tavilyOutcome.status === 'fulfilled' ? tavilyOutcome.value : []),
            ...(exaOutcome.status === 'fulfilled' ? exaOutcome.value : []),
            ...(fcOutcome.status === 'fulfilled' ? fcOutcome.value : []),
          ];

          const nameTokens = companyName
            .toLowerCase()
            .split(/\s+/)
            .map((w) => w.replace(/[^a-z0-9]/g, ''))
            .filter(
              (w) =>
                w.length >= 3 &&
                !['the', 'and', 'for', 'with', 'inc', 'llc', 'official', 'team'].includes(w)
            );
          const isRelevantHit = (hit: TavilyResultItem) => {
            const hay = `${hit.url ?? ''} ${hit.title ?? ''} ${hit.content ?? ''}`.toLowerCase();
            if (existingIg && hay.includes(existingIg.toLowerCase())) return true;
            if (domain && !isSocialHost && hay.includes(domain)) return true;
            if (nameTokens.length > 0 && nameTokens.some((tok) => hay.includes(tok))) return true;
            return false;
          };

          const relevantHits = combinedSearchHits.filter(isRelevantHit);
          for (const hit of relevantHits) {
            const snippetEmails = extractEmailsFromTextOrHtml(hit.content ?? '', website);
            if (snippetEmails.length > 0) {
              foundEmail = snippetEmails[0];
              foundOnUrl = hit.url ?? '';
              break;
            }
          }
          if (!foundEmail && relevantHits.length > 0) {
            const extraSiteRes = await scrapeUrlsForPublicContacts(
              relevantHits.map((h) => h.url ?? '').slice(0, 3),
              website
            );
            if (extraSiteRes.email) {
              foundEmail = extraSiteRes.email;
              foundOnUrl = extraSiteRes.foundOnUrl;
            }
            if (!foundIg && extraSiteRes.instagramHandle) {
              foundIg = extraSiteRes.instagramHandle;
            }
          }
        } catch {
          // Proceed to Gemini Google Search
        }
      }

      // Layer 4: Free Gemini Google Search grounding
      if (!foundEmail && process.env.GEMINI_API_KEY) {
        const ai = getGeminiClient();
        const lookupMap = await runBatchedGeminiEmailLookup(ai, [
          { companyName, website, sourceUrl, instagramHandle: existingIg },
        ]);
        const hit = lookupMap.get(companyName.toLowerCase());
        if (hit?.email) {
          foundEmail = hit.email;
          foundOnUrl = 'Google Search';
        }
        if (!foundIg && hit?.instagramHandle) {
          foundIg = hit.instagramHandle;
        }
      }

      return res.json({
        email: foundEmail,
        instagramHandle: foundIg,
        foundOnUrl,
      });
    } catch (err) {
      const formatted = formatUpstreamGeminiError(err);
      return res.status(formatted.status).json({
        error: formatted.code,
        message: formatted.message,
      });
    }
  });

  app.post('/api/agent/draft', async (req, res) => {
    try {
      const companyName = clampString(req.body?.companyName, BLUEPRINT_LIMITS.companyName);
      const contactName = clampString(req.body?.contactName, BLUEPRINT_LIMITS.contactName);
      const contactRole = clampString(req.body?.contactRole, BLUEPRINT_LIMITS.contactRole);
      const website = clampString(req.body?.website, BLUEPRINT_LIMITS.website);
      const fitReason = clampString(req.body?.fitReason, BLUEPRINT_LIMITS.fitReason);
      const offerSummary = clampString(req.body?.offerSummary, BLUEPRINT_LIMITS.offerSummary);
      const senderName = clampString(req.body?.senderName, BLUEPRINT_LIMITS.senderName) || 'Alex';
      const emailOnly = Boolean(req.body?.emailOnly);
      const youtubeChannelUrl = normalizeYouTubeChannelUrl(
        clampString(req.body?.youtubeChannelUrl, BLUEPRINT_LIMITS.youtubeChannelUrl) || website
      );
      const youtubeHandle = extractYouTubeHandle(youtubeChannelUrl);
      const includeYouTube = Boolean(req.body?.includeYouTube) || Boolean(youtubeChannelUrl);
      const youtubeCommentStyle = clampString(
        req.body?.youtubeCommentStyle,
        BLUEPRINT_LIMITS.youtubeCommentStyle
      );
      const customCommentPrompt = clampString(
        req.body?.customCommentPrompt,
        BLUEPRINT_LIMITS.youtubeCommentStyle
      );
      const videoTitle = clampString(req.body?.videoTitle, 180);
      const activeCommentDirective =
        customCommentPrompt || youtubeCommentStyle || DEFAULT_YOUTUBE_COMMENT_STYLE;
      const allowYt = (!emailOnly || includeYouTube) && Boolean(youtubeChannelUrl);

      if (!companyName || !offerSummary) {
        return res.status(400).json({
          error: 'INVALID_INPUT',
          message: 'Company name and offer summary are required to draft an email.',
        });
      }

      const isYouTubeChannel =
        Boolean(youtubeChannelUrl) ||
        website.toLowerCase().includes('youtube.com') ||
        contactRole.toLowerCase().includes('youtube') ||
        contactRole.toLowerCase().includes('tutor') ||
        contactRole.toLowerCase().includes('educator') ||
        fitReason.toLowerCase().includes('youtube');

      const isYouTubeTutor =
        isYouTubeChannel &&
        isEducationalYouTubeTopic(`${contactRole} ${fitReason} ${companyName}`);

      // If the user explicitly supplied a token-based template (e.g. {name}, {video}, {channel}), expand directly when regenerating custom comment only or alongside Gemini
      const deterministicTemplateComment =
        allowYt && hasCustomCommentTemplateTokens(activeCommentDirective)
          ? formatYouTubeCommentTemplate(activeCommentDirective, {
              contactName,
              companyName,
              channelHandle: youtubeHandle || companyName,
              videoTitle,
              senderName,
              offerSummary,
            })
          : '';

      const ai = getGeminiClient();

      const response = await generateContentWithFreeFallback(ai, {
        contents: [
          allowYt
            ? `Write a short, personalized B2B cold outreach email AND a customized YouTube video comment for ${companyName}.`
            : `Write a short, personalized B2B cold outreach email to ${companyName}.`,
          contactName ? `Recipient: ${contactName}${contactRole ? ` (${contactRole})` : ''}` : 'Recipient: Team / Founder',
          website ? `Website / Channel: ${website}` : '',
          youtubeChannelUrl ? `YouTube Channel: ${youtubeChannelUrl}` : '',
          videoTitle ? `Target YouTube Video Title: ${videoTitle}` : '',
          fitReason ? `Automation fit: ${fitReason}` : '',
          `Our offer: ${offerSummary}`,
          `Sign off from: ${senderName}`,
          SENDER_POSITIONING_DIRECTIVE,
          isYouTubeChannel
            ? 'Because this prospect is a YouTube creator/channel, tailor the outreach to their channel workflows, viewer inquiries, and collaboration/client emailing.'
            : 'Make sure the email clearly pitches helping them automate their customer messaging, repetitive emailing, and manual follow-ups based on our offer summary.',
          'Email constraints: Subject under 65 characters, no hype or exclamation marks, body 75-120 words, clear low-friction CTA.',
          'Set instagramMessage to empty string "".',
          allowYt
            ? `YouTube Comment constraints (youtubeComment, 140-400 chars): Follow this exact user customization directive: "${activeCommentDirective}". Keep it authentic, specific to ${videoTitle ? `the video "${videoTitle}" and ` : ''}their channel ${companyName}, conversational plain text with no hashtags or spammy links.`
            : 'Set youtubeComment to empty string "".',
        ]
          .filter(Boolean)
          .join('\n'),
        config: {
          systemInstruction:
            'You are a thoughtful B2B outreach writer. Write plain-text, concise, genuine emails and customized YouTube comments focused on the campaign offer and prospect fit.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              subject: { type: Type.STRING, description: 'Concise email subject line' },
              body: { type: Type.STRING, description: 'Plain-text email body' },
              instagramMessage: { type: Type.STRING, description: 'Empty string' },
              youtubeComment: { type: Type.STRING, description: 'Customized YouTube comment text or empty string' },
            },
            required: ['subject', 'body', 'instagramMessage', 'youtubeComment'],
          },
        },
      });

      const parsed = safeParseJsonFromModel<{
        subject?: string;
        body?: string;
        instagramMessage?: string;
        youtubeComment?: string;
      }>(response.text ?? '{}', {});

      const finalYtComment = allowYt
        ? clampString(
            deterministicTemplateComment ||
              parsed.youtubeComment ||
              buildFallbackYouTubeComment({
                companyName,
                contactName,
                youtubeChannelUrl,
                youtubeHandle,
                videoTitle,
                senderName,
                offerSummary,
                youtubeCommentStyle: activeCommentDirective,
                isEdu: isYouTubeTutor,
              }),
            BLUEPRINT_LIMITS.youtubeComment
          )
        : '';

      return res.json({
        subject: clampString(parsed.subject, BLUEPRINT_LIMITS.emailSubject),
        body: clampString(parsed.body, BLUEPRINT_LIMITS.emailBody),
        instagramMessage: '',
        youtubeComment: finalYtComment,
      });
    } catch (err) {
      const formatted = formatUpstreamGeminiError(err);
      if (formatted.status >= 500) {
        console.error('Draft error:', err);
      } else {
        console.warn(`Draft warning (${formatted.code}): ${formatted.message}`);
      }
      return res.status(formatted.status).json({
        error: formatted.code,
        message: formatted.message,
      });
    }
  });

  app.post('/api/agent/research-keywords', async (req, res) => {
    try {
      const targetAudience = clampString(req.body?.targetAudience, BLUEPRINT_LIMITS.targetAudience);
      const offerSummary = clampString(req.body?.offerSummary, BLUEPRINT_LIMITS.offerSummary);
      const seedTopic = clampString(req.body?.seedTopic, 160);
      const existingKeywords = Array.isArray(req.body?.existingKeywords)
        ? (req.body.existingKeywords as unknown[]).map((k) => clampString(k, 160)).filter(Boolean)
        : [];
      const count = Math.min(Math.max(Number(req.body?.count) || 8, 3), 12);
      const webOnly = Boolean(req.body?.webOnly);
      const prioritizeFrequentCreators =
        req.body?.prioritizeFrequentCreators !== undefined
          ? Boolean(req.body.prioritizeFrequentCreators)
          : !webOnly;
      const mixDiverse =
        req.body?.mixDiverse !== undefined ? Boolean(req.body.mixDiverse) : !seedTopic;
      const seedExplicitlyCoffee = Boolean(seedTopic && isCoffeeNicheKeyword(seedTopic));
      const excludeCoffee = mixDiverse && !seedExplicitlyCoffee;
      const includeAudienceAnchor =
        Boolean(targetAudience) && (!excludeCoffee || !isCoffeeNicheKeyword(targetAudience));

      const ai = getGeminiClient();
      const excludeSet = new Set(
        existingKeywords.map((k) => k.trim().toLowerCase()).filter(Boolean)
      );

      const prompt = [
        webOnly
          ? 'Generate fresh, high-intent B2B web-search keywords for discovering real companies with official websites and public contact emails for automated email outreach.'
          : prioritizeFrequentCreators
          ? 'Generate fresh, high-intent outreach discovery keywords targeting both B2B service businesses AND active content creators / YouTubers who frequently make and upload videos.'
          : 'Generate fresh, high-intent B2B and creator prospect discovery search keywords for an automated outreach pipeline.',
        `Offer / service pitched: ${offerSummary || 'Make & AI agent builder automating customer messaging, emailing, and daily workflows at a reasonable price.'}`,
        includeAudienceAnchor ? `Current campaign ICP context: ${targetAudience}` : '',
        seedTopic
          ? mixDiverse
            ? `Focus niche / seed direction requested: ${seedTopic} (blend this direction with adjacent and varied B2B/service verticals and active video creators).`
            : `Focus niche / seed direction requested: ${seedTopic}`
          : '',
        mixDiverse
          ? prioritizeFrequentCreators && !webOnly
            ? `Diversity requirement: Return a diverse mix spanning ${count} DIFFERENT niches, blending roughly half ACTIVE FREQUENT VIDEO CREATORS (channels uploading videos weekly or multiple times a week — e.g. tech product reviewers, AI/productivity YouTubers, video podcast channels, coding/math educators, cooking & recipe creators, fitness/workout YouTubers, finance & market commentators, DIY/maker video creators) and half B2B businesses (dental/medical clinics, Shopify ecommerce brands, B2B SaaS startups, boutique digital agencies, home service contractors, online coaching businesses). Never cluster multiple keywords inside the same industry.`
            : `Diversity requirement: Return a diverse mix spanning ${count} DIFFERENT non-overlapping industries (for example: dental/medical clinics, Shopify ecommerce brands, B2B SaaS startups, real estate brokerages, accounting/law firms, boutique digital agencies, home service contractors, fitness/wellness studios, freight/logistics brokers, or online coaching businesses). Never cluster multiple keywords inside the same industry.`
          : '',
        !mixDiverse && prioritizeFrequentCreators && !webOnly
          ? 'Include active YouTubers and frequent video creators who upload videos consistently (weekly+ tutorials, reviews, vlogs, podcasts, or channel series) within this focus area.'
          : '',
        excludeCoffee
          ? 'Important exclusion: Do NOT generate coffee roasters, coffee shops, cafes, espresso, barista, or tea keywords — explore fresh cross-industry verticals instead.'
          : '',
        existingKeywords.length > 0
          ? `Do NOT repeat or closely rephrase these already queued/used keywords: ${existingKeywords.slice(0, 30).join(' | ')}`
          : '',
        webOnly
          ? `Return exactly ${count} concrete, web-search-friendly business niche keywords (each 2 to 6 words, e.g. "Shopify skincare brands", "Austin dental clinics", "B2B logistics agencies", "Boutique accounting firms", "Residential HVAC contractors") targeting real businesses with websites and contact emails (do NOT return YouTube or social-only creator niches).`
          : prioritizeFrequentCreators
          ? `Return exactly ${count} concrete, search-friendly niche keywords (each 2 to 6 words, e.g. "weekly YouTube tech reviewers", "daily finance YouTube creators", "YouTube video podcast hosts", "SaaS tutorial YouTube educators", "Shopify skincare founders", "Austin dental clinics") that yield both frequent video uploaders on YouTube AND real businesses who manually handle messaging or emailing.`
          : `Return exactly ${count} concrete, search-friendly niche keywords (each 2 to 6 words, e.g. "YouTube calculus tutors", "Shopify skincare founders", "Austin dental clinics", "B2B logistics agencies") that yield real businesses and YouTube creators who manually handle messaging or emailing.`,
        'Also include a concise 1-sentence rationale explaining why these mixed niches (including frequent video creators when enabled) are strong automation buyers.',
      ]
        .filter(Boolean)
        .join('\n');

      const { response, model: usedModel } = await generateContentWithFreeFallbackResult(ai, {
        contents: prompt,
        config: {
          systemInstruction:
            'You are a B2B lead-generation keyword strategist. Return clean, specific, cross-industry search keywords ready for multi-channel discovery.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              keywords: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'Fresh 2-6 word cross-industry search keywords for prospect discovery',
              },
              rationale: {
                type: Type.STRING,
                description: 'Brief 1-sentence explanation of the keyword batch strategy',
              },
            },
            required: ['keywords', 'rationale'],
          },
        },
      });

      const parsed = safeParseJsonFromModel<{
        keywords?: unknown;
        rationale?: unknown;
      }>(response.text ?? '{}', {});

      const keywords = sanitizeMixedKeywords(parsed.keywords, count, excludeSet, {
        excludeCoffee,
      });
      const rationale = clampString(parsed.rationale, 280);

      return res.json({
        keywords,
        rationale,
        model: usedModel,
      });
    } catch (err) {
      const formatted = formatUpstreamGeminiError(err);
      if (formatted.status >= 500) {
        console.error('Keyword research error:', err);
      } else {
        console.warn(`Keyword research warning (${formatted.code}): ${formatted.message}`);
      }
      return res.status(formatted.status).json({
        error: formatted.code,
        message: formatted.message,
      });
    }
  });

  app.post('/api/gmail/send', async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({
          error: 'GMAIL_AUTH_REQUIRED',
          message: 'Sign in with Google to send emails through Gmail.',
        });
      }

      const to = clampString(req.body?.to, BLUEPRINT_LIMITS.email);
      const subject = clampString(req.body?.subject, BLUEPRINT_LIMITS.emailSubject);
      const body = clampString(req.body?.body, BLUEPRINT_LIMITS.emailBody);
      const fromName = clampString(req.body?.fromName, BLUEPRINT_LIMITS.senderName);

      if (!isValidEmail(to)) {
        return res.status(400).json({ error: 'INVALID_RECIPIENT', message: 'Valid recipient email is required.' });
      }
      if (!subject || !body) {
        return res.status(400).json({ error: 'INVALID_CONTENT', message: 'Subject and body are required.' });
      }

      const raw = buildMimeEmail({ to, subject, body, fromName });

      const gmailRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ raw }),
        signal: AbortSignal.timeout(12_000),
      });

      const gmailPayload = (await gmailRes.json()) as {
        id?: string;
        threadId?: string;
        error?: { message?: string; code?: number };
      };

      if (!gmailRes.ok) {
        return res.status(gmailRes.status).json({
          error: 'GMAIL_SEND_FAILED',
          message: gmailPayload.error?.message ?? `Gmail API returned ${gmailRes.status}`,
        });
      }

      return res.json({
        id: gmailPayload.id ?? '',
        threadId: gmailPayload.threadId ?? '',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to send email via Gmail';
      console.error('Gmail send error:', err);
      return res.status(500).json({ error: 'GMAIL_SEND_ERROR', message });
    }
  });

  app.post('/api/gmail/check-replies', async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({
          error: 'GMAIL_AUTH_REQUIRED',
          message: 'Sign in with Google to check Gmail replies.',
        });
      }

      const threads = Array.isArray(req.body?.threads)
        ? (req.body.threads as Array<{ prospectId?: string; threadId?: string }>).slice(0, 25)
        : [];

      const updates: Array<{ prospectId: string; hasReply: boolean; replySnippet: string }> = [];

      for (const item of threads) {
        const prospectId = clampString(item.prospectId, BLUEPRINT_LIMITS.id);
        const threadId = clampString(item.threadId, BLUEPRINT_LIMITS.gmailId);
        if (!prospectId || !threadId) continue;

        const gmailRes = await fetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(threadId)}?format=metadata&metadataHeaders=From`,
          {
            headers: { Authorization: authHeader },
            signal: AbortSignal.timeout(10_000),
          }
        );
        if (gmailRes.status === 401 || gmailRes.status === 403) {
          return res.status(gmailRes.status).json({
            error: 'GMAIL_AUTH_EXPIRED',
            message: 'Gmail session expired. Please reconnect Google & Gmail.',
          });
        }
        if (!gmailRes.ok) continue;

        const threadData = (await gmailRes.json()) as {
          messages?: Array<{ labelIds?: string[]; snippet?: string }>;
        };
        const messages = threadData.messages ?? [];
        const inbound = messages.filter((m) => !(m.labelIds ?? []).includes('SENT'));
        if (inbound.length > 0) {
          const latest = inbound[inbound.length - 1];
          updates.push({
            prospectId,
            hasReply: true,
            replySnippet: clampString(latest?.snippet ?? 'Reply received in Gmail', BLUEPRINT_LIMITS.replySnippet),
          });
        }
      }

      return res.json({ updates });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to check replies';
      console.error('Gmail reply check error:', err);
      return res.status(500).json({ error: 'GMAIL_CHECK_ERROR', message });
    }
  });

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      const errObj = err as { type?: unknown; status?: unknown } | null;
      if (errObj?.type === 'entity.too.large' || errObj?.status === 413) {
        return res.status(413).json({
          error: 'PAYLOAD_TOO_LARGE',
          message: 'Request payload is too large. Keep attachments under 4 MB.',
        });
      }
      if (err instanceof SyntaxError && errObj?.status === 400) {
        return res.status(400).json({
          error: 'INVALID_JSON',
          message: 'Invalid JSON request body.',
        });
      }
      return next(err);
    }
  );

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`ProspectFlow server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
