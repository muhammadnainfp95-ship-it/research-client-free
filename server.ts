import 'dotenv/config';
import express from 'express';
import cookieParser from 'cookie-parser';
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
  safeParseJsonFromModel,
} from './src/utils/outreachLogic.ts';
import {
  extractFacebookHandleFromHtml,
  extractHostnameFromUrl,
  isDomainCoveredByMetaAppDomains,
  isValidPsid,
  normalizeFacebookHandle,
} from './src/utils/facebookHelpers.ts';
import {
  consumeOAuthState,
  createOAuthSession,
  createOAuthState,
  deleteOAuthSession,
  getAppUrl,
  getOAuthSession,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  type FacebookManagedPage,
} from './server/oauthHelpers.ts';
import type {
  ChatbotModelId,
  ChatbotRoleId,
  DiscoveredLead,
  DiscoverySource,
  SearchProvider,
  SourceEngine,
} from './src/types/agent.ts';
import { rankByCosineSimilarity } from './src/utils/vectorMath.ts';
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
  parseYouTubeSearchChannels,
  type YouTubeAboutDetails,
  type YouTubeChannelCandidate,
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
  filterAutopilotWebAndFacebookLeads,
  filterWebOnlyEmailLeads,
  isCoffeeNicheKeyword,
  isNonFacebookSocialWebsite,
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
import { QuotaCooldownTracker, sanitizeChatHistory } from './src/utils/geminiHelpers.ts';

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
    ? `Find ${maxLeads} real businesses or organizations with official company websites matching "${targetAudience}" that likely rely on manual customer messaging, inquiries, emailing, bookings, or order follow-ups and would benefit from system automation. For each business, include company name, official website URL (no social-only profiles), location, any publicly listed contact email, decision maker name/role if available, and what manual email or messaging workflow they could automate.`
    : `Find ${maxLeads} real businesses or organizations matching "${targetAudience}" that likely rely on manual customer messaging, inquiries, emailing, bookings, or order follow-ups and would benefit from system automation. For each business, include company name, website URL, location, any publicly listed contact email, official Instagram handle (@handle or instagram.com URL) if available, decision maker name/role if available, and what manual workflow/system they could automate.`;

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
      'For each site you can read, list: company name, exact public contact email if shown on the page, official Instagram handle or instagram.com link if shown, key contact person/role if listed, location, and 1 specific operational or communication workflow on their site (inquiries, forms, quotes, bookings, orders, DMs) that can be automated.',
      'Never invent or guess any email address or Instagram handle that is not explicitly present on the page.',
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
  'Always target prospects from the angle of automating their systems (customer messaging, DMs, lead follow-ups, emailing, and repetitive admin). Introduce the sender naturally as a Make & AI agent builder who helps automate their messaging, emailing, and daily systems at a reasonable price. When relevant, briefly reference their real portfolio proof: an Autonomous YouTube Lecture Comment AI Agent built on Make.com & YouTube Data API v3 (multilingual English/Urdu/Roman Urdu replies, auto-liking positive comments, and zero-hallucination safety guardrails).';

const YOUTUBE_FETCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
};

interface EnrichedYouTubeChannel {
  candidate: YouTubeChannelCandidate;
  about: YouTubeAboutDetails;
}

async function fetchYouTubeChannelsWithAbout(
  topic: string,
  maxChannels: number
): Promise<EnrichedYouTubeChannel[]> {
  const searchUrl = buildYouTubeSearchUrl(topic);
  const res = await fetch(searchUrl, {
    headers: YOUTUBE_FETCH_HEADERS,
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`YouTube search returned HTTP ${res.status}`);
  }
  const html = await res.text();
  const candidates = parseYouTubeSearchChannels(html, maxChannels);
  if (candidates.length === 0) return [];

  const aboutSettled = await Promise.allSettled(
    candidates.map(async (ch) => {
      const aboutRes = await fetch(`${ch.channelUrl.replace(/\/+$/, '')}/about`, {
        headers: YOUTUBE_FETCH_HEADERS,
        signal: AbortSignal.timeout(5000),
      });
      if (!aboutRes.ok) {
        return {
          subscriberCount: ch.subscriberHint,
          videoCount: '',
          description: ch.descriptionSnippet,
          website: '',
          instagramHandle: '',
          email: '',
          externalLinks: [],
        } satisfies YouTubeAboutDetails;
      }
      const aboutHtml = await aboutRes.text();
      return parseYouTubeAboutPage(aboutHtml);
    })
  );

  return candidates.map((candidate, idx) => {
    const outcome = aboutSettled[idx];
    const about =
      outcome.status === 'fulfilled'
        ? outcome.value
        : {
            subscriberCount: candidate.subscriberHint,
            videoCount: '',
            description: candidate.descriptionSnippet,
            website: '',
            instagramHandle: '',
            email: '',
            externalLinks: [],
          };
    return { candidate, about };
  });
}

async function fetchHtmlSafely(url: string, timeoutMs = 4000): Promise<string> {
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
      return text.slice(0, 300_000);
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
    host.endsWith('facebook.com') ||
    host === 'fb.com' ||
    host.endsWith('twitter.com') ||
    host === 'x.com' ||
    host.endsWith('tiktok.com')
  );
}

async function scrapeUrlsForPublicContacts(
  urls: string[],
  preferredSiteUrl = ''
): Promise<{ email: string; instagramHandle: string; facebookHandle: string; foundOnUrl: string }> {
  const targetUrls = Array.from(
    new Set(urls.filter((u) => isValidHttpUrl(u) && !isNonPersonalPlatformHost(u)))
  ).slice(0, 3);

  if (targetUrls.length === 0) {
    return { email: '', instagramHandle: '', facebookHandle: '', foundOnUrl: '' };
  }

  let bestEmail = '';
  let bestIg = '';
  let bestFb = '';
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
    if (!bestFb) {
      bestFb = extractFacebookHandleFromHtml(html);
    }

    if (!bestEmail || !bestIg || !bestFb) {
      const contactPages = extractContactPageUrls(html, url, 2);
      for (const cp of contactPages) {
        subpageUrls.push({ url: cp, root: url });
      }
    }
  }

  if ((!bestEmail || !bestIg || !bestFb) && subpageUrls.length > 0) {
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
      if (!bestFb) {
        bestFb = extractFacebookHandleFromHtml(html);
      }
    }
  }

  return { email: bestEmail, instagramHandle: bestIg, facebookHandle: bestFb, foundOnUrl };
}

async function fetchYouTubeVideoDescriptionContacts(
  channelUrl: string
): Promise<{ email: string; instagramHandle: string; foundOnUrl: string }> {
  if (!isValidHttpUrl(channelUrl) || !channelUrl.includes('youtube.com')) {
    return { email: '', instagramHandle: '', foundOnUrl: '' };
  }
  const videosUrl = `${channelUrl.replace(/\/+$/, '')}/videos`;
  const videosHtml = await fetchHtmlSafely(videosUrl, 3000);
  if (!videosHtml) return { email: '', instagramHandle: '', foundOnUrl: '' };

  const watchUrl = extractFirstYouTubeVideoUrl(videosHtml);
  if (!watchUrl) return { email: '', instagramHandle: '', foundOnUrl: '' };

  const watchHtml = await fetchHtmlSafely(watchUrl, 3200);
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
  options?: { skipDirectScan?: boolean; emailOnly?: boolean; includeFacebook?: boolean }
): Promise<DiscoveredLead[]> {
  if (leads.length === 0) return leads;
  const allowFb = !options?.emailOnly || Boolean(options?.includeFacebook);

  let afterDirect = leads;
  if (!options?.skipDirectScan) {
    // Step 1: 100% free direct website + /contact HTML scan for any lead missing email/IG/FB
    const directResults = await Promise.allSettled(
      leads.map((lead) =>
        !lead.email || (!options?.emailOnly && !lead.instagramHandle) || (allowFb && !lead.facebookHandle)
          ? scrapeUrlsForPublicContacts([lead.website, lead.sourceUrl], lead.website)
          : Promise.resolve({ email: '', instagramHandle: '', facebookHandle: '', foundOnUrl: '' })
      )
    );

    afterDirect = leads.map((lead, idx) => {
      const r = directResults[idx];
      if (r.status !== 'fulfilled') return lead;
      return {
        ...lead,
        email: lead.email || r.value.email,
        instagramHandle: options?.emailOnly ? '' : lead.instagramHandle || r.value.instagramHandle,
        facebookHandle: allowFb ? lead.facebookHandle || r.value.facebookHandle : '',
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

function buildYouTubeFallbackLeads(
  channels: EnrichedYouTubeChannel[],
  senderName: string,
  includeDrafts: boolean,
  maxLeads: number
): DiscoveredLead[] {
  return channels.slice(0, maxLeads).map(({ candidate, about }) => {
    const subs = about.subscriberCount || candidate.subscriberHint;
    const website = about.website || candidate.channelUrl;
    const igHandle = normalizeInstagramHandle(about.instagramHandle);
    const isEdu = isEducationalYouTubeTopic(
      `${candidate.title} ${about.description} ${candidate.descriptionSnippet}`
    );
    const fitReason = isEdu
      ? `Educational YouTube channel${subs ? ` (${subs})` : ''} where an Autonomous YouTube Lecture Comment AI Agent and Make.com student messaging/email workflows can save hours every week.`
      : `Active YouTube channel${subs ? ` (${subs})` : ''} where Make & AI agents can automate comment replies, sponsorship/client emails, and audience DMs at a reasonable price.`;

    return {
      companyName: clampString(candidate.title, BLUEPRINT_LIMITS.companyName),
      contactName: clampString(candidate.title, BLUEPRINT_LIMITS.contactName),
      contactRole: isEdu ? 'YouTube Educator' : 'YouTube Creator',
      email: isValidEmail(about.email) ? about.email.toLowerCase() : '',
      website: clampString(website, BLUEPRINT_LIMITS.website),
      location: clampString(subs || 'YouTube Channel', BLUEPRINT_LIMITS.location),
      fitReason: clampString(fitReason, BLUEPRINT_LIMITS.fitReason),
      sourceUrl: clampString(candidate.channelUrl, BLUEPRINT_LIMITS.sourceUrl),
      sourceEngine: 'youtube',
      emailSubject: includeDrafts
        ? clampString(
            isEdu
              ? `Automating lecture comments & student emails for ${candidate.title}`
              : `Automating YouTube comments & collab emails for ${candidate.title}`,
            BLUEPRINT_LIMITS.emailSubject
          )
        : '',
      emailBody: includeDrafts
        ? clampString(
            isEdu
              ? `Hi ${candidate.title} team,\n\nI came across your YouTube channel${subs ? ` (${subs})` : ''} and really respect the tutorials you are putting out for students.\n\nI am a Make & AI agent builder who helps educators automate repetitive messaging, emailing, and student support systems at a reasonable price. I recently built an Autonomous YouTube Lecture Comment AI Agent on Make.com that replies in English, Urdu, and Roman Urdu, auto-likes positive student comments, and enforces strict zero-hallucination guardrails.\n\nWould you be open to a quick chat about setting something similar up for your channel?\n\nBest,\n${senderName}`
              : `Hi ${candidate.title} team,\n\nI came across your YouTube channel${subs ? ` (${subs})` : ''} and enjoy the content you are sharing with your audience.\n\nI am a Make & AI agent builder who helps YouTube creators and brands automate comment engagement, incoming sponsorship/collab emails, and audience DMs at a reasonable price. As proof, I built an Autonomous YouTube Comment AI Agent on Make.com using the YouTube Data API v3 with multilingual replies, auto-liking positive comments, and strict safety guardrails.\n\nWould you be open to a quick chat about what systems we could automate for your channel?\n\nBest,\n${senderName}`,
            BLUEPRINT_LIMITS.emailBody
          )
        : '',
      instagramHandle: igHandle,
      instagramMessage: includeDrafts
        ? clampString(
            isEdu
              ? `Hi ${candidate.title}, I saw your YouTube tutorials and work as a Make & AI agent builder. I recently built a multilingual YouTube Lecture Comment AI Agent and can also automate your student messaging and emailing at a reasonable price. Open to seeing a quick demo? - ${senderName}`
              : `Hi ${candidate.title}, I found your YouTube channel and build Make & AI agents for creators. I built a YouTube Comment AI Agent on Make.com and can automate your comment replies, sponsorship emails, and DMs at a reasonable price. Open to a quick chat? - ${senderName}`,
            BLUEPRINT_LIMITS.instagramMessage
          )
        : '',
    };
  });
}

function buildInstagramFallbackLeads(
  items: TavilyResultItem[],
  senderName: string,
  includeDrafts: boolean,
  maxLeads: number,
  geminiText = '',
  bioEmailByHandle: Record<string, string> = {}
): DiscoveredLead[] {
  const seenHandles = new Set<string>();
  const leads: DiscoveredLead[] = [];

  const pushLead = (opts: {
    handle: string;
    displayName: string;
    email: string;
    sourceUrl: string;
    snippet: string;
  }) => {
    if (leads.length >= maxLeads) return;
    if (!opts.handle || seenHandles.has(opts.handle)) return;
    seenHandles.add(opts.handle);

    const igProfileUrl = `https://www.instagram.com/${opts.handle}/`;
    const cleanName = opts.displayName || `@${opts.handle}`;
    const matchedEmail = opts.email || bioEmailByHandle[opts.handle] || '';
    leads.push({
      companyName: clampString(cleanName, BLUEPRINT_LIMITS.companyName),
      contactName: clampString(cleanName, BLUEPRINT_LIMITS.contactName),
      contactRole: 'Instagram Creator',
      email: matchedEmail,
      website: clampString(igProfileUrl, BLUEPRINT_LIMITS.website),
      location: 'Instagram',
      fitReason: clampString(
        `Active Instagram creator (@${opts.handle}) who can automate DM replies, comment-to-DM lead capture, and brand/client emails via Make & AI agents.`,
        BLUEPRINT_LIMITS.fitReason
      ),
      sourceUrl: clampString(isValidHttpUrl(opts.sourceUrl) ? opts.sourceUrl : igProfileUrl, BLUEPRINT_LIMITS.sourceUrl),
      sourceEngine: 'instagram',
      emailSubject: includeDrafts
        ? clampString(`Automating Instagram DMs & collab emails for @${opts.handle}`, BLUEPRINT_LIMITS.emailSubject)
        : '',
      emailBody: includeDrafts
        ? clampString(
            `Hi ${cleanName},\n\nI came across your Instagram (@${opts.handle}) and love the content you are sharing with your audience.\n\nI am a Make & AI agent builder who helps creators automate Instagram DM replies, comment-to-DM workflows, and incoming collab/client emails at a reasonable price so you spend less time in your inbox.\n\nWould you be open to a quick 10-minute chat on what we could automate for your page?\n\nBest,\n${senderName}`,
            BLUEPRINT_LIMITS.emailBody
          )
        : '',
      instagramHandle: opts.handle,
      instagramMessage: includeDrafts
        ? clampString(
            `Hi ${cleanName}, love your content here on IG. I'm a Make & AI agent builder and help creators automate their Instagram DMs, comment replies, and collab emails at a reasonable price. Open to a quick workflow idea for @${opts.handle}? - ${senderName}`,
            BLUEPRINT_LIMITS.instagramMessage
          )
        : '',
    });
  };

  // 1. Parse any creator blocks / lines from Gemini Google Search text first
  if (geminiText) {
    const lines = geminiText.split('\n');
    for (const rawLine of lines) {
      if (leads.length >= maxLeads) break;
      const lineEmails = extractEmailsFromTextOrHtml(rawLine);
      const urlMatches = Array.from(
        rawLine.matchAll(/https?:\/\/(?:www\.)?instagram\.com\/([a-zA-Z0-9._]+)/gi)
      );
      const atMatches = Array.from(
        rawLine.matchAll(/(?:^|[\s(*[])@([a-zA-Z0-9._]{3,30})(?=[\s),.!?:;*\]/]|$)/g)
      );

      const candidateHandles = [
        ...urlMatches.map((m) => normalizeInstagramHandle(m[1] ?? '')),
        ...atMatches.map((m) => normalizeInstagramHandle(m[1] ?? '')),
      ].filter((h) => Boolean(h) && !h.endsWith('.com'));

      if (candidateHandles.length === 0) continue;
      const cleanLineName = rawLine
        .replace(/[*_`#>-]/g, ' ')
        .replace(/https?:\/\/\S+/g, '')
        .replace(/\(?@[a-zA-Z0-9._]{2,30}\)?/g, '')
        .replace(/^\d+[.)]\s*/, '')
        .split(/\s+[-–:|]\s+/)[0]
        ?.trim();
      const validDisplayName =
        cleanLineName && cleanLineName.length >= 2 && cleanLineName.length <= 55
          ? cleanLineName
          : '';

      for (const h of candidateHandles) {
        if (leads.length >= maxLeads) break;
        pushLead({
          handle: h,
          displayName: candidateHandles.length === 1 && validDisplayName ? validDisplayName : `@${h}`,
          email: candidateHandles.length === 1 ? (lineEmails[0] ?? '') : '',
          sourceUrl: `https://www.instagram.com/${h}/`,
          snippet: rawLine,
        });
      }
    }
  }

  // 2. Parse Tavily search URLs, instagram.com links in snippets, and @handles in snippets
  for (const item of items) {
    if (leads.length >= maxLeads) break;
    const rawUrl = item.url ?? '';
    const snippet = item.content ?? '';
    const title = item.title ?? '';
    const combined = `${title}\n${snippet}`;

    const handleFromUrl = normalizeInstagramHandle(rawUrl);
    if (handleFromUrl) {
      const emails = extractEmailsFromTextOrHtml(combined);
      const displayName =
        title
          .replace(/\(@[^)]+\)/g, '')
          .replace(/\s*[•|-]\s*Instagram.*$/i, '')
          .replace(/^Instagram\s*/i, '')
          .trim() || `@${handleFromUrl}`;
      pushLead({
        handle: handleFromUrl,
        displayName,
        email: emails[0] ?? '',
        sourceUrl: rawUrl,
        snippet,
      });
      continue;
    }

    const urlMatchesInSnippet = Array.from(
      combined.matchAll(/https?:\/\/(?:www\.)?instagram\.com\/([a-zA-Z0-9._]+)/gi)
    );
    const atMatchesInSnippet = Array.from(
      combined.matchAll(/(?:^|[\s(])@([a-zA-Z0-9._]{3,30})(?=[\s),.!?:;]|$)/g)
    );
    const allHandles = Array.from(
      new Set(
        [
          ...urlMatchesInSnippet.map((m) => normalizeInstagramHandle(m[1] ?? '')),
          ...atMatchesInSnippet.map((m) => normalizeInstagramHandle(m[1] ?? '')),
        ].filter((h) => Boolean(h) && !h.endsWith('.com'))
      )
    );

    for (const candidate of allHandles) {
      if (leads.length >= maxLeads) break;
      const emails = extractEmailsFromTextOrHtml(snippet).filter(
        (e) => e.includes(candidate) || allHandles.length === 1
      );
      pushLead({
        handle: candidate,
        displayName: `@${candidate}`,
        email: emails[0] ?? '',
        sourceUrl: rawUrl,
        snippet,
      });
    }
  }

  return leads;
}

const FACEBOOK_RESERVED_PATHS = new Set([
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
]);

function extractFacebookPageInfo(rawUrl: string): {
  key: string;
  canonicalUrl: string;
  displaySlug: string;
} | null {
  try {
    const cleaned = rawUrl.trim().replace(/[.,;)>]+$/, '');
    const parsed = new URL(cleaned.startsWith('http') ? cleaned : `https://${cleaned}`);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host !== 'facebook.com' && !host.endsWith('.facebook.com') && host !== 'fb.com') {
      return null;
    }

    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length === 0) return null;
    const firstLower = segments[0].toLowerCase();

    if (firstLower === 'profile.php') {
      const id = parsed.searchParams.get('id')?.trim();
      if (!id || !/^\d{5,}$/.test(id)) return null;
      return {
        key: `profile/${id}`,
        canonicalUrl: `https://www.facebook.com/profile.php?id=${id}`,
        displaySlug: `Page ${id}`,
      };
    }

    if (firstLower === 'people' && segments.length >= 3 && /^\d{5,}$/.test(segments[2])) {
      const niceName = decodeURIComponent(segments[1]).replace(/[-_+]+/g, ' ').trim();
      return {
        key: `people/${segments[2]}`,
        canonicalUrl: `https://www.facebook.com/people/${segments[1]}/${segments[2]}/`,
        displaySlug: niceName || `Page ${segments[2]}`,
      };
    }

    let slug = segments[0];
    if (firstLower === 'pg' && segments.length >= 2) {
      slug = segments[1];
    } else if (FACEBOOK_RESERVED_PATHS.has(firstLower)) {
      return null;
    }

    const slugLower = slug.toLowerCase();
    if (
      !slug ||
      slug.length < 2 ||
      slug.length > 80 ||
      FACEBOOK_RESERVED_PATHS.has(slugLower) ||
      !/^[a-zA-Z0-9._-]+$/.test(slug)
    ) {
      return null;
    }

    return {
      key: slugLower,
      canonicalUrl: `https://www.facebook.com/${slug}/`,
      displaySlug: slug.replace(/[._-]+/g, ' ').trim() || slug,
    };
  } catch {
    return null;
  }
}

function buildFacebookFallbackLeads(
  items: TavilyResultItem[],
  senderName: string,
  includeDrafts: boolean,
  maxLeads: number,
  geminiText = ''
): DiscoveredLead[] {
  const seenKeys = new Set<string>();
  const leads: DiscoveredLead[] = [];

  const pushLead = (opts: {
    info: { key: string; canonicalUrl: string; displaySlug: string };
    displayName: string;
    email: string;
    instagramHandle: string;
  }) => {
    if (leads.length >= maxLeads) return;
    if (seenKeys.has(opts.info.key)) return;
    seenKeys.add(opts.info.key);

    const cleanName = opts.displayName || opts.info.displaySlug;
    leads.push({
      companyName: clampString(cleanName, BLUEPRINT_LIMITS.companyName),
      contactName: 'Page Owner / Team',
      contactRole: 'Facebook Page',
      email: opts.email,
      website: clampString(opts.info.canonicalUrl, BLUEPRINT_LIMITS.website),
      location: 'Facebook',
      fitReason: clampString(
        `Active Facebook Page (${cleanName}) that can automate Messenger replies, post comments, and follow-up emails via Make & AI agents.`,
        BLUEPRINT_LIMITS.fitReason
      ),
      sourceUrl: clampString(opts.info.canonicalUrl, BLUEPRINT_LIMITS.sourceUrl),
      sourceEngine: 'facebook',
      emailSubject: includeDrafts
        ? clampString(
            `Automating Facebook Messenger & client emails for ${cleanName}`,
            BLUEPRINT_LIMITS.emailSubject
          )
        : '',
      emailBody: includeDrafts
        ? clampString(
            `Hi ${cleanName} team,\n\nI came across your Facebook Page while researching businesses in your space.\n\nI am a Make & AI agent builder who helps teams automate Facebook Messenger DMs, post comment replies, and incoming inquiry emails at a reasonable price so no customer message slips through the cracks.\n\nWould you be open to a quick 10-minute chat on what we could automate for your page?\n\nBest,\n${senderName}`,
            BLUEPRINT_LIMITS.emailBody
          )
        : '',
      instagramHandle: opts.instagramHandle,
      instagramMessage: includeDrafts
        ? clampString(
            `Hi ${cleanName} team — saw your Facebook Page and wanted to reach out. I build Make & AI agents that automate Facebook Messenger, comment replies, and follow-up emailing at a reasonable price. Open to a quick workflow idea? - ${senderName}`,
            BLUEPRINT_LIMITS.instagramMessage
          )
        : '',
      facebookHandle: normalizeFacebookHandle(opts.info.canonicalUrl),
      facebookMessage: includeDrafts
        ? clampString(
            `Hi ${cleanName} team, saw your Facebook Page and wanted to reach out. I'm a Make & AI agent builder helping businesses automate Messenger replies, customer messaging, and follow-up emails at a reasonable price. Open to a quick workflow idea for your page? - ${senderName}`,
            BLUEPRINT_LIMITS.facebookMessage
          )
        : '',
    });
  };

  if (geminiText) {
    for (const rawLine of geminiText.split('\n')) {
      if (leads.length >= maxLeads) break;
      const fbUrls = rawLine.match(
        /https?:\/\/(?:www\.|m\.|mbasic\.)?(?:facebook\.com|fb\.com)\/[^\s)"'<>]+/gi
      );
      if (!fbUrls || fbUrls.length === 0) continue;
      const lineEmails = extractEmailsFromTextOrHtml(rawLine);
      const lineIg = extractInstagramHandleFromHtml(rawLine);
      const cleanLineName = rawLine
        .replace(/[*_`#>-]/g, ' ')
        .replace(/https?:\/\/\S+/g, '')
        .replace(/^\d+[.)]\s*/, '')
        .split(/\s+[-–:|]\s+/)[0]
        ?.trim();
      const validDisplayName =
        cleanLineName && cleanLineName.length >= 2 && cleanLineName.length <= 60
          ? cleanLineName
          : '';

      for (const rawFbUrl of fbUrls) {
        if (leads.length >= maxLeads) break;
        const info = extractFacebookPageInfo(rawFbUrl);
        if (!info) continue;
        pushLead({
          info,
          displayName: fbUrls.length === 1 && validDisplayName ? validDisplayName : info.displaySlug,
          email: fbUrls.length === 1 ? (lineEmails[0] ?? '') : '',
          instagramHandle: fbUrls.length === 1 ? lineIg : '',
        });
      }
    }
  }

  for (const item of items) {
    if (leads.length >= maxLeads) break;
    const rawUrl = item.url ?? '';
    const title = item.title ?? '';
    const snippet = item.content ?? '';
    const combined = `${title}\n${snippet}`;

    const directInfo = extractFacebookPageInfo(rawUrl);
    if (directInfo) {
      const emails = extractEmailsFromTextOrHtml(combined);
      const igHandle = extractInstagramHandleFromHtml(combined);
      const cleanTitle = title
        .replace(/\s*[|•-]\s*Facebook.*$/i, '')
        .replace(/^Facebook\s*/i, '')
        .trim();
      pushLead({
        info: directInfo,
        displayName: cleanTitle || directInfo.displaySlug,
        email: emails[0] ?? '',
        instagramHandle: igHandle,
      });
      continue;
    }

    const snippetUrls = combined.match(
      /https?:\/\/(?:www\.|m\.|mbasic\.)?(?:facebook\.com|fb\.com)\/[^\s)"'<>]+/gi
    );
    for (const candidateUrl of snippetUrls ?? []) {
      if (leads.length >= maxLeads) break;
      const info = extractFacebookPageInfo(candidateUrl);
      if (!info) continue;
      const emails = extractEmailsFromTextOrHtml(snippet);
      const igHandle = extractInstagramHandleFromHtml(snippet);
      pushLead({
        info,
        displayName: info.displaySlug,
        email: emails[0] ?? '',
        instagramHandle: igHandle,
      });
    }
  }

  return leads;
}

function buildTavilyWebFallbackLeads(
  items: (TavilyResultItem & { engine?: ExternalWebSearchEngine })[],
  senderName: string,
  includeDrafts: boolean,
  maxLeads: number,
  emailOnly = false,
  includeFacebook = false
): DiscoveredLead[] {
  const leads: DiscoveredLead[] = [];
  const seenHosts = new Set<string>();
  const allowFb = !emailOnly || includeFacebook;

  for (const item of items) {
    if (leads.length >= maxLeads) break;
    const rawUrl = item.url ?? '';
    if (!isValidHttpUrl(rawUrl) || isNonPersonalPlatformHost(rawUrl)) continue;
    const host = normalizeDomainHost(rawUrl);
    if (!host || seenHosts.has(host)) continue;
    seenHosts.add(host);

    const combined = `${item.title ?? ''}\n${item.content ?? ''}`;
    const emails = extractEmailsFromTextOrHtml(combined, rawUrl);
    const igHandle = emailOnly ? '' : extractInstagramHandleFromHtml(combined);
    const fbHandle = allowFb ? extractFacebookHandleFromHtml(combined) : '';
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
            `Hi ${cleanName} team,\n\nI came across your website while researching businesses in your space.\n\nI am a Make & AI agent builder who helps teams automate customer messaging, repetitive emailing, and lead follow-ups at a reasonable price so you spend less time on manual inbox admin.\n\nWould you be open to a quick 10-minute chat on what workflows we could automate for your team?\n\nBest,\n${senderName}`,
            BLUEPRINT_LIMITS.emailBody
          )
        : '',
      instagramHandle: igHandle,
      instagramMessage:
        includeDrafts && !emailOnly
          ? clampString(
              `Hi ${cleanName} team — I'm a Make & AI agent builder and help businesses automate their customer messaging and follow-up emailing at a reasonable price. Open to a quick workflow idea for your team? - ${senderName}`,
              BLUEPRINT_LIMITS.instagramMessage
            )
          : '',
      facebookHandle: fbHandle,
      facebookMessage:
        includeDrafts && allowFb && fbHandle
          ? clampString(
              `Hi ${cleanName} team, I'm a Make & AI agent builder helping businesses automate Messenger replies, customer messaging, and follow-up emailing at a reasonable price. Open to a quick workflow idea? - ${senderName}`,
              BLUEPRINT_LIMITS.facebookMessage
            )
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
  includeFacebook?: boolean;
  rawSearchContext: string;
  sourceEngine: SourceEngine;
  unifiedWebEngine?: SourceEngine;
  maxLeads: number;
  extraGuidance?: string;
}): Promise<DiscoveredLead[]> {
  const allowFb = !params.emailOnly || Boolean(params.includeFacebook);
  const promptLines = [
    `Target customer profile: ${params.targetAudience}`,
    `Our offer: ${params.offerSummary}`,
    SENDER_POSITIONING_DIRECTIVE,
    `Extract up to ${params.maxLeads} real prospective customer organizations from the web research below, prioritizing businesses that have clear opportunities to automate their messaging, emailing, or operational workflows.`,
    'Rules:',
    '- Only include real organizations/companies found in the web research.',
    '- Extract a contact email ONLY if an email address appears in the search results; otherwise return "" for email (never guess or fabricate email addresses).',
    params.emailOnly && params.includeFacebook
      ? '- Web + Facebook + Email mode: skip YouTube, Instagram, TikTok, or X/Twitter URLs (return "" for instagramHandle), and DO extract real Facebook Pages or facebook.com/<slug> URLs into facebookHandle whenever present.'
      : params.emailOnly
      ? '- Web & email only mode: skip YouTube, Instagram, Facebook, TikTok, or X/Twitter profile URLs and return "" for instagramHandle.'
      : '- Extract instagramHandle (just the username, e.g. "acmecoffee", or full instagram.com/username URL) ONLY if an official Instagram handle or instagram.com URL appears in the search results for that company; otherwise return "" (never guess or fabricate handles).',
    '- Include the real website URL and sourceUrl from the research.',
    '- Write a concise 1-sentence fitReason explaining both why they match AND what manual system/messaging/email workflow they can automate.',
  ];

  if (params.extraGuidance) {
    promptLines.push(params.extraGuidance);
  }

  if (params.includeDrafts) {
    promptLines.push(
      params.emailOnly && params.includeFacebook
        ? `- Also write a tailored plain-text outreach email (emailSubject under 65 chars, emailBody 75-115 words, no hype/exclamation marks, signed by ${params.senderName}) AND a short conversational Facebook Messenger DM (facebookMessage, 180-320 chars, friendly & direct, no hashtags/emojis/exclamation hype, signed by ${params.senderName}) introducing ${params.senderName} as a Make & AI agent builder who can help automate their messaging, emailing, and daily systems at a reasonable price. Set instagramMessage to "".`
        : params.emailOnly
        ? `- Also write a tailored plain-text outreach email (emailSubject under 65 chars, emailBody 75-115 words, no hype/exclamation marks, signed by ${params.senderName}) introducing ${params.senderName} as a Make & AI agent builder who can help automate their messaging, emailing, and daily systems at a reasonable price. Set instagramMessage and facebookMessage to "".`
        : `- Also write a tailored plain-text outreach email (emailSubject under 65 chars, emailBody 75-115 words, no hype/exclamation marks, signed by ${params.senderName}), a short conversational Instagram DM (instagramMessage, 200-350 chars), AND a short conversational Facebook Messenger DM (facebookMessage, 180-320 chars, friendly & direct, no hashtags/emojis/exclamation hype, signed by ${params.senderName}). All messages must clearly introduce ${params.senderName} as a Make & AI agent builder who can help automate their messaging, emailing, and daily systems at a reasonable price.`
    );
  } else {
    promptLines.push('- Set emailSubject, emailBody, instagramMessage, and facebookMessage to empty strings "".');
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
            facebookHandle: { type: Type.STRING, description: 'Public Facebook Page slug or facebook.com URL if present in snippets, else empty string' },
            website: { type: Type.STRING, description: 'Company website URL' },
            location: { type: Type.STRING, description: 'City/State/Country if known, else empty string' },
            fitReason: { type: Type.STRING, description: 'One-sentence reason this company fits the target audience' },
            sourceUrl: { type: Type.STRING, description: 'URL of the search result where this lead was found' },
            emailSubject: { type: Type.STRING, description: 'Personalized outreach email subject line or empty string' },
            emailBody: { type: Type.STRING, description: 'Personalized outreach email body or empty string' },
            instagramMessage: { type: Type.STRING, description: 'Personalized short Instagram DM message or empty string' },
            facebookMessage: { type: Type.STRING, description: 'Personalized short Facebook Messenger DM or empty string' },
            channelHint: {
              type: Type.STRING,
              description: 'Channel origin: "youtube", "instagram", "facebook", "exa", "firecrawl", or "web"',
            },
          },
          required: [
            'companyName',
            'contactName',
            'contactRole',
            'email',
            'instagramHandle',
            'facebookHandle',
            'website',
            'location',
            'fitReason',
            'sourceUrl',
            'emailSubject',
            'emailBody',
            'instagramMessage',
            'facebookMessage',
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
      const cleanFb =
        normalizeFacebookHandle(item.facebookHandle) ||
        normalizeFacebookHandle(cleanWebsite) ||
        normalizeFacebookHandle(cleanSourceUrl);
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
        instagramHandle: params.emailOnly ? '' : cleanIg,
        instagramMessage:
          params.includeDrafts && !params.emailOnly
            ? clampString(item.instagramMessage, BLUEPRINT_LIMITS.instagramMessage)
            : '',
        facebookHandle: allowFb ? cleanFb : '',
        facebookMessage:
          params.includeDrafts && allowFb
            ? clampString(item.facebookMessage, BLUEPRINT_LIMITS.facebookMessage)
            : '',
      };
    })
    .filter((lead) => Boolean(lead.companyName));
}

const OAUTH_SESSION_COOKIE = 'oauth_session';
const OAUTH_STATE_NONCE_COOKIE = 'oauth_state_nonce';
const FACEBOOK_GRAPH_VERSION = 'v21.0';
const FACEBOOK_OAUTH_SCOPES = 'public_profile,pages_show_list,pages_messaging,pages_read_engagement';

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(cookieParser());
  const defaultJsonParser = express.json({ limit: '1mb' });
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/match/')) {
      return next();
    }
    return defaultJsonParser(req, res, next);
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      tavilyConfigured: Boolean(process.env.TAVILY_API_KEY),
      exaConfigured: Boolean(process.env.EXA_API_KEY),
      firecrawlConfigured: Boolean(process.env.FIRECRAWL_API_KEY),
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      facebookOAuthConfigured: Boolean(
        process.env.FACEBOOK_CLIENT_ID && process.env.FACEBOOK_CLIENT_SECRET
      ),
      model: PRIMARY_FREE_MODEL,
    });
  });

  app.get(['/privacy', '/privacy/'], (_req, res) => {
    res
      .status(200)
      .type('html')
      .send(`<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>ProspectFlow — Privacy Policy</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; background: #F5F4EF; color: #141517; margin: 0; padding: 32px 20px; line-height: 1.6; }
      main { max-width: 720px; margin: 0 auto; background: #fff; border: 1px solid #E2DFD7; border-radius: 12px; padding: 28px; }
      h1 { font-size: 22px; margin: 0 0 12px; }
      h2 { font-size: 16px; margin: 20px 0 8px; }
      p { font-size: 14px; color: #3f3f46; margin: 0 0 10px; }
    </style>
  </head>
  <body>
    <main>
      <h1>Privacy Policy — ProspectFlow</h1>
      <p>ProspectFlow accesses authorized user profile, Gmail, and Facebook Page Messenger permissions strictly to perform user-initiated outreach, conversation syncing, and reply tracking.</p>
      <h2>Data Usage</h2>
      <p>OAuth access tokens are used solely to read connected Facebook Page conversations and send user-approved messages or emails. Data is never sold or shared with third-party data brokers.</p>
      <h2>Data Deletion</h2>
      <p>Users may revoke OAuth permissions at any time from ProspectFlow or Facebook Business Integrations settings, or request deletion by emailing muhammadnainfp95@gmail.com.</p>
    </main>
  </body>
</html>`);
  });

  app.get(['/data-deletion', '/data-deletion/'], (_req, res) => {
    res
      .status(200)
      .type('html')
      .send(`<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>ProspectFlow — User Data Deletion</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; background: #F5F4EF; color: #141517; margin: 0; padding: 32px 20px; line-height: 1.6; }
      main { max-width: 720px; margin: 0 auto; background: #fff; border: 1px solid #E2DFD7; border-radius: 12px; padding: 28px; }
      h1 { font-size: 22px; margin: 0 0 12px; }
      p, li { font-size: 14px; color: #3f3f46; }
    </style>
  </head>
  <body>
    <main>
      <h1>User Data Deletion Instructions — ProspectFlow</h1>
      <p>To remove your Facebook session and app data from ProspectFlow:</p>
      <ol>
        <li>Click <strong>Disconnect Facebook</strong> inside ProspectFlow to immediately delete your active server OAuth session.</li>
        <li>Open Facebook Settings &amp; Privacy → Settings → Business Integrations and remove the app.</li>
        <li>To purge stored campaign records, contact muhammadnainfp95@gmail.com.</li>
      </ol>
    </main>
  </body>
</html>`);
  });

  app.get('/api/auth/facebook/url', (_req, res) => {
    const clientId = (process.env.FACEBOOK_CLIENT_ID ?? '').trim();
    const clientSecret = (process.env.FACEBOOK_CLIENT_SECRET ?? '').trim();
    const appUrl = getAppUrl();

    if (!clientId || !clientSecret) {
      return res.status(400).json({
        error: 'FACEBOOK_OAUTH_NOT_CONFIGURED',
        message:
          'Configure FACEBOOK_CLIENT_ID and FACEBOOK_CLIENT_SECRET in Settings > Secrets, and add this app /auth/callback URL to your Meta App Valid OAuth Redirect URIs.',
      });
    }
    if (!appUrl) {
      return res.status(500).json({
        error: 'APP_URL_MISSING',
        message: 'APP_URL runtime environment variable is not configured.',
      });
    }

    const { state, rawNonce } = createOAuthState();
    res.cookie(OAUTH_STATE_NONCE_COOKIE, rawNonce, {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      path: '/auth/callback',
      maxAge: 10 * 60 * 1000,
    });

    const configId = (process.env.FACEBOOK_CONFIG_ID ?? '').trim();
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: `${appUrl}/auth/callback`,
      state,
      response_type: 'code',
      ...(configId
        ? { config_id: configId, override_default_response_type: 'true' }
        : { scope: FACEBOOK_OAUTH_SCOPES }),
    });

    return res.json({
      url: `https://www.facebook.com/${FACEBOOK_GRAPH_VERSION}/dialog/oauth?${params.toString()}`,
    });
  });

  app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
    const clearNonceCookie = () => {
      res.clearCookie(OAUTH_STATE_NONCE_COOKIE, {
        httpOnly: true,
        secure: true,
        sameSite: 'none',
        path: '/auth/callback',
      });
    };

    try {
      const oauthError = typeof req.query.error === 'string' ? req.query.error : '';
      const oauthErrorDesc =
        typeof req.query.error_description === 'string' ? req.query.error_description : '';
      if (oauthError) {
        clearNonceCookie();
        return res
          .status(400)
          .type('html')
          .send(
            renderOAuthCallbackHtml({
              type: 'OAUTH_AUTH_ERROR',
              error: oauthErrorDesc || oauthError,
            })
          );
      }

      const code = typeof req.query.code === 'string' ? req.query.code : '';
      const state = typeof req.query.state === 'string' ? req.query.state : '';
      const rawNonce =
        typeof req.cookies?.[OAUTH_STATE_NONCE_COOKIE] === 'string'
          ? req.cookies[OAUTH_STATE_NONCE_COOKIE]
          : '';
      clearNonceCookie();

      if (!code || !consumeOAuthState(state, rawNonce)) {
        const appUrlHint = getAppUrl();
        const errMsg = !rawNonce
          ? `Facebook OAuth cookie was blocked by the browser (common inside third-party cookie-restricted iframes). Open ${appUrlHint || 'this app URL'} in a direct tab or allow third-party cookies, then try Connect Facebook again.`
          : 'Invalid or expired Facebook OAuth state. Please try connecting again.';
        return res
          .status(400)
          .type('html')
          .send(
            renderOAuthCallbackHtml({
              type: 'OAUTH_AUTH_ERROR',
              error: errMsg,
            })
          );
      }

      const clientId = (process.env.FACEBOOK_CLIENT_ID ?? '').trim();
      const clientSecret = (process.env.FACEBOOK_CLIENT_SECRET ?? '').trim();
      const appUrl = getAppUrl();
      if (!clientId || !clientSecret || !appUrl) {
        return res
          .status(400)
          .type('html')
          .send(
            renderOAuthCallbackHtml({
              type: 'OAUTH_AUTH_ERROR',
              error: 'Facebook OAuth credentials or APP_URL are not configured on the server.',
            })
          );
      }

      const tokenUrl = new URL(
        `https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/oauth/access_token`
      );
      tokenUrl.searchParams.set('client_id', clientId);
      tokenUrl.searchParams.set('client_secret', clientSecret);
      tokenUrl.searchParams.set('redirect_uri', `${appUrl}/auth/callback`);
      tokenUrl.searchParams.set('code', code);

      const tokenRes = await fetch(tokenUrl, { signal: AbortSignal.timeout(10_000) });
      const tokenData = (await tokenRes.json()) as {
        access_token?: string;
        error?: { message?: string };
      };
      if (!tokenRes.ok || !tokenData.access_token) {
        return res
          .status(400)
          .type('html')
          .send(
            renderOAuthCallbackHtml({
              type: 'OAUTH_AUTH_ERROR',
              error: tokenData.error?.message || 'Facebook failed to exchange authorization code.',
            })
          );
      }

      let userToken = tokenData.access_token;
      // Attempt long-lived token exchange (non-fatal if skipped)
      try {
        const exchangeUrl = new URL(
          `https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/oauth/access_token`
        );
        exchangeUrl.searchParams.set('grant_type', 'fb_exchange_token');
        exchangeUrl.searchParams.set('client_id', clientId);
        exchangeUrl.searchParams.set('client_secret', clientSecret);
        exchangeUrl.searchParams.set('fb_exchange_token', userToken);
        const exRes = await fetch(exchangeUrl, { signal: AbortSignal.timeout(8_000) });
        const exJson = (await exRes.json()) as { access_token?: string };
        if (exRes.ok && exJson.access_token) {
          userToken = exJson.access_token;
        }
      } catch {
        // Keep short-lived token if exchange fails
      }

      const [meRes, accountsRes] = await Promise.all([
        fetch(`https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/me?fields=id,name`, {
          headers: { Authorization: `Bearer ${userToken}` },
          signal: AbortSignal.timeout(10_000),
        }),
        fetch(
          `https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/me/accounts?fields=id,name,category,link,access_token`,
          {
            headers: { Authorization: `Bearer ${userToken}` },
            signal: AbortSignal.timeout(10_000),
          }
        ),
      ]);

      const meData = (await meRes.json()) as {
        id?: string;
        name?: string;
        error?: { message?: string };
      };
      if (!meRes.ok || !meData.id) {
        return res
          .status(400)
          .type('html')
          .send(
            renderOAuthCallbackHtml({
              type: 'OAUTH_AUTH_ERROR',
              error: meData.error?.message || 'Unable to read Facebook profile details.',
            })
          );
      }

      const accountsData = (await accountsRes.json()) as {
        data?: Array<{
          id?: string;
          name?: string;
          category?: string;
          link?: string;
          access_token?: string;
        }>;
        error?: { message?: string };
      };

      const pagesError = !accountsRes.ok
        ? clampString(accountsData.error?.message, 240) ||
          'Facebook did not return managed Pages (verify pages_show_list permission and Page selection).'
        : Array.isArray(accountsData.data) && accountsData.data.length === 0
        ? 'No Facebook Pages were returned. Make sure you own/manage a Facebook Page and selected it in the Facebook login dialog.'
        : '';

      const pages: FacebookManagedPage[] = Array.isArray(accountsData.data)
        ? accountsData.data
            .filter((p) => Boolean(p.id && p.name && p.access_token))
            .map((p) => ({
              id: String(p.id),
              name: clampString(p.name, 120) || 'Facebook Page',
              category: clampString(p.category, 80),
              link: clampString(p.link, 300),
              accessToken: String(p.access_token),
            }))
        : [];

      const session = createOAuthSession({
        userId: String(meData.id),
        userName: clampString(meData.name, 120) || 'Facebook Account',
        userAccessToken: userToken,
        pages,
        pagesError,
      });

      res.cookie(OAUTH_SESSION_COOKIE, session.sessionId, {
        httpOnly: true,
        secure: true,
        sameSite: 'none',
        path: '/',
        maxAge: 24 * 60 * 60 * 1000,
      });

      return res
        .status(200)
        .type('html')
        .send(renderOAuthCallbackHtml({ type: 'OAUTH_AUTH_SUCCESS' }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unexpected Facebook OAuth error.';
      return res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml({ type: 'OAUTH_AUTH_ERROR', error: msg }));
    }
  });

  app.get('/api/auth/facebook/status', (req, res) => {
    const configured = Boolean(
      process.env.FACEBOOK_CLIENT_ID && process.env.FACEBOOK_CLIENT_SECRET
    );
    const appUrl = getAppUrl();
    const sessionId =
      typeof req.cookies?.[OAUTH_SESSION_COOKIE] === 'string'
        ? req.cookies[OAUTH_SESSION_COOKIE]
        : '';
    const session = getOAuthSession(sessionId);

    return res.json({
      configured,
      connected: Boolean(session),
      user: session ? { id: session.userId, name: session.userName } : null,
      pages: session
        ? session.pages.map(({ id, name, category, link }) => ({
            id,
            name,
            category,
            link,
          }))
        : [],
      pagesError: session?.pagesError ?? '',
      oauthCallbackUri: appUrl ? `${appUrl}/auth/callback` : '',
      expectedDomain: extractHostnameFromUrl(appUrl),
      appId: (process.env.FACEBOOK_CLIENT_ID ?? '').trim(),
    });
  });

  async function fetchFacebookAppAccessToken(
    clientId: string,
    clientSecret: string
  ): Promise<{ token: string; error: string }> {
    const tokenUrl = new URL(
      `https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/oauth/access_token`
    );
    tokenUrl.searchParams.set('client_id', clientId);
    tokenUrl.searchParams.set('client_secret', clientSecret);
    tokenUrl.searchParams.set('grant_type', 'client_credentials');
    const res = await fetch(tokenUrl, { signal: AbortSignal.timeout(10_000) });
    const data = (await res.json()) as {
      access_token?: string;
      error?: { message?: string };
    };
    if (!res.ok || !data.access_token) {
      return {
        token: '',
        error:
          clampString(data.error?.message, 240) ||
          'Meta rejected client_credentials lookup (verify FACEBOOK_CLIENT_ID and FACEBOOK_CLIENT_SECRET).',
      };
    }
    return { token: data.access_token, error: '' };
  }

  app.get('/api/auth/facebook/diagnostics', async (_req, res) => {
    const clientId = (process.env.FACEBOOK_CLIENT_ID ?? '').trim();
    const clientSecret = (process.env.FACEBOOK_CLIENT_SECRET ?? '').trim();
    const appUrl = getAppUrl();
    const expectedDomain = extractHostnameFromUrl(appUrl);
    const oauthCallbackUri = appUrl ? `${appUrl}/auth/callback` : '';
    const siteUrl = appUrl ? `${appUrl}/` : '';
    const hasConfigId = Boolean((process.env.FACEBOOK_CONFIG_ID ?? '').trim());

    if (!clientId || !clientSecret) {
      return res.json({
        configured: false,
        appId: clientId,
        appName: '',
        expectedDomain,
        siteUrl,
        oauthCallbackUri,
        metaAppDomains: [],
        metaWebsiteUrl: '',
        domainRegistered: null,
        graphCheckError: 'FACEBOOK_CLIENT_ID and FACEBOOK_CLIENT_SECRET are not configured.',
        hasConfigId,
      });
    }

    try {
      const { token, error: tokenErr } = await fetchFacebookAppAccessToken(clientId, clientSecret);
      if (!token) {
        return res.json({
          configured: true,
          appId: clientId,
          appName: '',
          expectedDomain,
          siteUrl,
          oauthCallbackUri,
          metaAppDomains: [],
          metaWebsiteUrl: '',
          domainRegistered: null,
          graphCheckError: tokenErr,
          hasConfigId,
        });
      }

      const appRes = await fetch(
        `https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/${encodeURIComponent(
          clientId
        )}?fields=id,name,app_domains,website_url`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(10_000),
        }
      );
      const appData = (await appRes.json()) as {
        id?: string;
        name?: string;
        app_domains?: string[];
        website_url?: string;
        error?: { message?: string };
      };

      if (!appRes.ok) {
        return res.json({
          configured: true,
          appId: clientId,
          appName: '',
          expectedDomain,
          siteUrl,
          oauthCallbackUri,
          metaAppDomains: [],
          metaWebsiteUrl: '',
          domainRegistered: null,
          graphCheckError:
            clampString(appData.error?.message, 240) ||
            'Unable to inspect Meta App settings via Graph API.',
          hasConfigId,
        });
      }

      const metaAppDomains = Array.isArray(appData.app_domains)
        ? appData.app_domains.map((d) => String(d).trim()).filter(Boolean)
        : [];
      const domainRegistered = expectedDomain
        ? isDomainCoveredByMetaAppDomains(expectedDomain, metaAppDomains)
        : null;

      return res.json({
        configured: true,
        appId: String(appData.id || clientId),
        appName: clampString(appData.name, 120),
        expectedDomain,
        siteUrl,
        oauthCallbackUri,
        metaAppDomains,
        metaWebsiteUrl: clampString(appData.website_url, 300),
        domainRegistered,
        graphCheckError: '',
        hasConfigId,
      });
    } catch (err) {
      return res.json({
        configured: true,
        appId: clientId,
        appName: '',
        expectedDomain,
        siteUrl,
        oauthCallbackUri,
        metaAppDomains: [],
        metaWebsiteUrl: '',
        domainRegistered: null,
        graphCheckError: err instanceof Error ? clampString(err.message, 240) : 'Meta check failed.',
        hasConfigId,
      });
    }
  });

  app.post('/api/auth/facebook/sync-domain', async (req, res) => {
    const appUrl = getAppUrl();
    if (!isAllowedRequestOrigin(req.headers.origin, appUrl)) {
      return res.status(403).json({
        error: 'INVALID_ORIGIN',
        message: 'Cross-origin request rejected.',
      });
    }

    const clientId = (process.env.FACEBOOK_CLIENT_ID ?? '').trim();
    const clientSecret = (process.env.FACEBOOK_CLIENT_SECRET ?? '').trim();
    const expectedDomain = extractHostnameFromUrl(appUrl);
    if (!clientId || !clientSecret || !expectedDomain) {
      return res.status(400).json({
        error: 'FACEBOOK_OAUTH_NOT_CONFIGURED',
        message: 'FACEBOOK_CLIENT_ID, FACEBOOK_CLIENT_SECRET, and APP_URL must be configured.',
      });
    }

    try {
      const { token, error: tokenErr } = await fetchFacebookAppAccessToken(clientId, clientSecret);
      if (!token) {
        return res.status(400).json({
          error: 'APP_TOKEN_FAILED',
          message: tokenErr,
        });
      }

      const currentRes = await fetch(
        `https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/${encodeURIComponent(
          clientId
        )}?fields=app_domains,website_url`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(10_000),
        }
      );
      const currentData = (await currentRes.json()) as {
        app_domains?: string[];
        website_url?: string;
        error?: { message?: string };
      };
      const existingDomains = Array.isArray(currentData.app_domains)
        ? currentData.app_domains.map((d) => String(d).trim()).filter(Boolean)
        : [];
      const mergedDomains = Array.from(new Set([...existingDomains, expectedDomain]));

      const body = new URLSearchParams();
      body.set('app_domains', JSON.stringify(mergedDomains));
      if (!currentData.website_url) {
        body.set('website_url', `${appUrl}/`);
      }

      const updateRes = await fetch(
        `https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/${encodeURIComponent(clientId)}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: body.toString(),
          signal: AbortSignal.timeout(10_000),
        }
      );
      const updateData = (await updateRes.json()) as {
        success?: boolean;
        error?: { message?: string };
      };

      if (!updateRes.ok || !updateData.success) {
        const rawErr = clampString(updateData.error?.message, 240);
        return res.status(400).json({
          error: 'META_API_SETTINGS_UPDATE_FAILED',
          message:
            rawErr && /api access|permission|not authorized|capability/i.test(rawErr)
              ? `${rawErr} Enable "Allow API Access to app settings" in Meta App settings → Advanced → Security, then click Sync Domain again.`
              : rawErr ||
                'Meta rejected automatic domain update. Enable "Allow API Access to app settings" in Meta App settings → Advanced → Security, or add Website Site URL + App Domains manually.',
        });
      }

      return res.json({
        ok: true,
        metaAppDomains: mergedDomains,
        domainRegistered: true,
      });
    } catch (err) {
      return res.status(500).json({
        error: 'SYNC_DOMAIN_ERROR',
        message: err instanceof Error ? err.message : 'Unable to sync App Domain to Meta.',
      });
    }
  });

  app.post('/api/auth/facebook/logout', (req, res) => {
    const appUrl = getAppUrl();
    if (!isAllowedRequestOrigin(req.headers.origin, appUrl)) {
      return res.status(403).json({
        error: 'INVALID_ORIGIN',
        message: 'Cross-origin request rejected.',
      });
    }
    const sessionId =
      typeof req.cookies?.[OAUTH_SESSION_COOKIE] === 'string'
        ? req.cookies[OAUTH_SESSION_COOKIE]
        : '';
    deleteOAuthSession(sessionId);
    res.clearCookie(OAUTH_SESSION_COOKIE, {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      path: '/',
    });
    return res.json({ ok: true });
  });

  app.get('/api/facebook/conversations', async (req, res) => {
    try {
      const sessionId =
        typeof req.cookies?.[OAUTH_SESSION_COOKIE] === 'string'
          ? req.cookies[OAUTH_SESSION_COOKIE]
          : '';
      const session = getOAuthSession(sessionId);
      if (!session) {
        return res.status(401).json({
          error: 'FACEBOOK_AUTH_REQUIRED',
          message: 'Connect your Facebook account first to load Page Messenger threads.',
        });
      }

      const pageId = clampString(req.query.pageId, 64);
      const page = pageId
        ? session.pages.find((p) => p.id === pageId)
        : session.pages[0];

      if (!page) {
        return res.status(400).json({
          error: 'NO_FACEBOOK_PAGE',
          message:
            'No managed Facebook Page is connected to this account. Grant access to at least one Facebook Page during login.',
        });
      }

      const url = new URL(
        `https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/${encodeURIComponent(page.id)}/conversations`
      );
      url.searchParams.set('fields', 'id,updated_time,snippet,participants');
      url.searchParams.set('limit', '20');

      const fbRes = await fetch(url, {
        headers: { Authorization: `Bearer ${page.accessToken}` },
        signal: AbortSignal.timeout(10_000),
      });
      const fbJson = (await fbRes.json()) as {
        data?: Array<{
          id?: string;
          updated_time?: string;
          snippet?: string;
          participants?: { data?: Array<{ id?: string; name?: string }> };
        }>;
        error?: { message?: string; code?: number };
      };

      if (!fbRes.ok) {
        return res.status(fbRes.status >= 400 && fbRes.status < 500 ? fbRes.status : 502).json({
          error: 'FACEBOOK_GRAPH_ERROR',
          message:
            fbJson.error?.message ||
            'Failed to load Facebook Page conversations. Verify pages_messaging & pages_read_engagement permissions.',
        });
      }

      const threads = (fbJson.data ?? [])
        .map((conv) => {
          const otherParticipant = (conv.participants?.data ?? []).find(
            (p) => p.id && p.id !== page.id
          );
          if (!otherParticipant?.id) return null;
          return {
            conversationId: String(conv.id ?? ''),
            psid: String(otherParticipant.id),
            participantName: clampString(otherParticipant.name, 120) || 'Messenger User',
            snippet: clampString(conv.snippet, 160),
            updatedTime: clampString(conv.updated_time, 40),
          };
        })
        .filter((item): item is NonNullable<typeof item> => Boolean(item));

      return res.json({
        pageId: page.id,
        pageName: page.name,
        threads,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to fetch Facebook conversations.';
      return res.status(500).json({ error: 'FACEBOOK_CONVERSATIONS_ERROR', message: msg });
    }
  });

  app.post('/api/facebook/send', async (req, res) => {
    try {
      const appUrl = getAppUrl();
      if (!isAllowedRequestOrigin(req.headers.origin, appUrl)) {
        return res.status(403).json({
          error: 'INVALID_ORIGIN',
          message: 'Cross-origin request rejected.',
        });
      }

      const sessionId =
        typeof req.cookies?.[OAUTH_SESSION_COOKIE] === 'string'
          ? req.cookies[OAUTH_SESSION_COOKIE]
          : '';
      const session = getOAuthSession(sessionId);
      if (!session) {
        return res.status(401).json({
          error: 'FACEBOOK_AUTH_REQUIRED',
          message: 'Connect your Facebook account first to send Messenger API messages.',
        });
      }

      const pageId = clampString(req.body?.pageId, 64);
      const psid = clampString(req.body?.psid, 64);
      const messageText = clampString(req.body?.message, BLUEPRINT_LIMITS.facebookMessage);

      const page = pageId
        ? session.pages.find((p) => p.id === pageId)
        : session.pages[0];

      if (!page) {
        return res.status(400).json({
          error: 'NO_FACEBOOK_PAGE',
          message: 'Select a connected Facebook Page before sending.',
        });
      }
      if (!isValidPsid(psid)) {
        return res.status(400).json({
          error: 'INVALID_PSID',
          message:
            'Valid Messenger recipient PSID is required for direct API sending. Pick a thread from Page Inbox or enter a PSID (cold URLs use m.me).',
        });
      }
      if (!messageText) {
        return res.status(400).json({
          error: 'INVALID_MESSAGE',
          message: 'Messenger text cannot be empty.',
        });
      }

      const sendRes = await fetch(
        `https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/${encodeURIComponent(page.id)}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${page.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            recipient: { id: psid },
            messaging_type: 'RESPONSE',
            message: { text: messageText },
          }),
          signal: AbortSignal.timeout(12_000),
        }
      );

      const sendPayload = (await sendRes.json()) as {
        message_id?: string;
        recipient_id?: string;
        error?: { message?: string; code?: number };
      };

      if (!sendRes.ok) {
        return res.status(sendRes.status >= 400 && sendRes.status < 500 ? sendRes.status : 502).json({
          error: 'FACEBOOK_SEND_FAILED',
          message:
            sendPayload.error?.message ||
            `Facebook Graph API returned ${sendRes.status} while sending Messenger DM.`,
        });
      }

      return res.json({
        messageId: sendPayload.message_id ?? '',
        recipientId: sendPayload.recipient_id ?? psid,
        pageId: page.id,
        pageName: page.name,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to send Facebook Messenger DM.';
      return res.status(500).json({ error: 'FACEBOOK_SEND_ERROR', message: msg });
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
        rawProvider === 'all'
          ? 'all'
          : rawProvider === 'web_only'
          ? 'web_only'
          : rawProvider === 'exa'
          ? 'exa'
          : rawProvider === 'firecrawl'
          ? 'firecrawl'
          : rawProvider === 'youtube'
          ? 'youtube'
          : rawProvider === 'instagram'
          ? 'instagram'
          : rawProvider === 'gemini_search'
          ? 'gemini_search'
          : rawProvider === 'both'
          ? 'both'
          : 'tavily';
      const emailOnly = Boolean(req.body?.emailOnly) || searchProvider === 'web_only';
      const includeFacebook = Boolean(req.body?.includeFacebook);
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
        const excludeSocialUrl = includeFacebook
          ? isNonFacebookSocialWebsite
          : isSocialPlatformWebsite;

        const [tavilyOutcome, exaOutcome, firecrawlOutcome, geminiOutcome] =
          await Promise.allSettled([
            hasTavily
              ? Promise.all([
                  runTavilySearch(`${targetAudience} companies official website`, 4),
                  runTavilySearch(`${targetAudience} contact email OR "hello@" OR "info@"`, 4),
                  includeFacebook
                    ? runTavilySearch(
                        `${targetAudience} site:facebook.com -inurl:posts -inurl:videos -inurl:reel -inurl:groups`,
                        5
                      )
                    : Promise.resolve([] as TavilyResultItem[]),
                ]).then(([webHits, emailHits, fbHits]) => [...webHits, ...emailHits, ...fbHits])
              : Promise.resolve([] as TavilyResultItem[]),
            hasExa
              ? Promise.all([
                  runExaSearch(`${targetAudience} company official website`, 4),
                  runExaSearch(
                    includeFacebook
                      ? `${targetAudience} facebook page OR contact email`
                      : `${targetAudience} contact email`,
                    4
                  ),
                ]).then(([a, b]) => deduplicateWebHits([...a, ...b]))
              : Promise.resolve([] as NormalizedWebHit[]),
            hasFirecrawl
              ? Promise.all([
                  runFirecrawlSearch(`${targetAudience} official website`, 4),
                  runFirecrawlSearch(
                    includeFacebook
                      ? `${targetAudience} facebook page OR contact email`
                      : `${targetAudience} contact email`,
                    4
                  ),
                ]).then(([a, b]) => deduplicateWebHits([...a, ...b]))
              : Promise.resolve([] as NormalizedWebHit[]),
            ai
              ? includeFacebook
                ? generateContentWithFreeFallback(ai, {
                    contents: [
                      `Search for up to ${maxLeads} real prospective businesses matching "${targetAudience}" across company websites AND Facebook Pages:`,
                      '1. Real companies/organizations with official websites and public contact emails if available.',
                      '2. Real Facebook Pages or local/online businesses on Facebook (include exact facebook.com/<pagename> URL, linked website if listed, and any public email).',
                      'Skip YouTube, Instagram, TikTok, and X/Twitter profiles. Never invent emails or Facebook URLs.',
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
                          lower.includes('facebook.com') || lower.includes('fb.com/')
                            ? 'facebook'
                            : 'gemini_search',
                      });
                    }
                    return { text: resp.text ?? '', sources: gSources };
                  })
                : runGeminiWebSearch(ai, targetAudience, maxLeads, true)
              : Promise.resolve(null),
          ]);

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

        if (externalWebHits.length === 0 && !geminiSearchData) {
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
              includeFacebook && (lower.includes('facebook.com') || lower.includes('fb.com/'))
                ? 'facebook'
                : r.engine,
          });
        }

        // Scrape discovered business websites directly for public contact emails & Facebook links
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
            (outcome.value.email || (includeFacebook && outcome.value.facebookHandle))
          ) {
            siteEmailLines.push(
              `Site: ${candidateSites[i]} | Public Email: ${outcome.value.email || 'none'}${
                includeFacebook && outcome.value.facebookHandle
                  ? ` | Facebook: facebook.com/${outcome.value.facebookHandle}`
                  : ''
              }`
            );
          }
        }

        const contextSections: string[] = [];
        if (geminiSearchData?.text) {
          const chunkLines = geminiSearchData.sources
            .filter((s) => !excludeSocialUrl(s.uri))
            .map((s, idx) => `[G${idx + 1}] ${s.title} — ${s.uri}`)
            .join('\n');
          contextSections.push(
            `=== 1. Gemini Google Web Search ===\n${geminiSearchData.text}\n${chunkLines}`
          );
        }
        if (exaHits.length > 0) {
          contextSections.push(
            `=== 2. Exa Web Search Results ===\n${exaHits
              .map((r, idx) => `[EX${idx + 1}] Title: ${r.title}\nURL: ${r.url}\nSnippet: ${r.content}`)
              .join('\n\n')}`
          );
        }
        if (firecrawlHits.length > 0) {
          contextSections.push(
            `=== 3. Firecrawl Web Search Results ===\n${firecrawlHits
              .map((r, idx) => `[FC${idx + 1}] Title: ${r.title}\nURL: ${r.url}\nSnippet: ${r.content}`)
              .join('\n\n')}`
          );
        }
        if (tavilyHits.length > 0) {
          contextSections.push(
            `=== 4. Tavily Web Search Results ===\n${tavilyHits
              .map(
                (r, idx) =>
                  `[T${idx + 1}] Title: ${r.title ?? ''}\nURL: ${r.url ?? ''}\nSnippet: ${r.content ?? ''}`
              )
              .join('\n\n')}`
          );
        }
        if (siteEmailLines.length > 0) {
          contextSections.push(`=== 5. Direct Website Contact Scan ===\n${siteEmailLines.join('\n')}`);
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

        const webOnlyGuidance = includeFacebook
          ? [
              '- Autopilot Web + Facebook + Email mode: include businesses with official websites AND businesses discovered via Facebook Pages (skip YouTube, Instagram, TikTok, or X/Twitter profile results).',
              '- Set channelHint="facebook" for facebook.com/fb.com Page hits, "exa" for [EX*] hits, "firecrawl" for [FC*] hits, otherwise "web".',
              '- Extract facebookHandle whenever a facebook.com/<slug> URL appears in snippets or Direct Website Contact Scan.',
              '- Prioritize leads where a public business email or active Facebook Page is available.',
            ].join('\n')
          : [
              '- Autopilot Web Search & Email Only mode: ONLY return businesses with official company websites (skip YouTube, Instagram, Facebook, TikTok, or X/Twitter profile results).',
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
              includeFacebook,
              rawSearchContext: contextSections.join('\n\n'),
              sourceEngine: webEngine,
              unifiedWebEngine: webEngine,
              maxLeads,
              extraGuidance: webOnlyGuidance,
            });
            extractedLeads = await enrichLeadsWithMissingContacts(ai, rawExtracted, {
              skipDirectScan: false,
              emailOnly: webEmailOnly,
              includeFacebook,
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
            includeFacebook
          );
          const fbFallback = includeFacebook
            ? buildFacebookFallbackLeads(
                externalWebHits.map((h) => ({ url: h.url, title: h.title, content: h.content })),
                senderName,
                includeDrafts,
                Math.max(4, Math.floor(maxLeads / 2)),
                geminiSearchData?.text ?? ''
              ).map((l) => ({ ...l, instagramHandle: '', instagramMessage: '' }))
            : [];
          fallbackLeads = await enrichLeadsWithMissingContacts(
            null,
            interleaveLeadsByChannel([webFallback, fbFallback], maxLeads),
            { emailOnly: true, includeFacebook }
          );
        }

        const rawFinal = extractedLeads.length > 0 ? extractedLeads : fallbackLeads;
        const leads = (
          includeFacebook
            ? filterAutopilotWebAndFacebookLeads(rawFinal)
            : filterWebOnlyEmailLeads(rawFinal)
        ).slice(0, maxLeads);

        const activeChannels = summarizeDiscoveredChannels(leads, sources);
        const facebookUsed =
          includeFacebook &&
          leads.some((l) => Boolean(l.facebookHandle) || l.sourceEngine === 'facebook');

        return res.json({
          leads,
          searchMeta: {
            provider: 'web_only',
            resultCount: leads.length,
            geminiSearchUsed: Boolean(geminiSearchData),
            tavilyUsed: tavilyHits.length > 0,
            exaUsed: exaHits.length > 0,
            firecrawlUsed: firecrawlHits.length > 0,
            youtubeUsed: false,
            instagramUsed: false,
            facebookUsed,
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
            fetchYouTubeChannelsWithAbout(youtubeQuery, 5),
            hasTavily
              ? Promise.all([
                  runTavilySearch(`${targetAudience} companies official website`, 4),
                  runTavilySearch(
                    `${targetAudience} instagram creator influencer OR site:instagram.com -inurl:popular -inurl:explore`,
                    4
                  ),
                  runTavilySearch(
                    `${targetAudience} site:facebook.com -inurl:posts -inurl:videos -inurl:reel -inurl:groups`,
                    4
                  ),
                  runTavilySearch(`${targetAudience} contact email OR "hello@" OR "info@"`, 4),
                ]).then(([webHits, igHits, fbHits, emailHits]) => ({
                  webHits,
                  igHits,
                  fbHits,
                  emailHits,
                }))
              : Promise.resolve({
                  webHits: [] as TavilyResultItem[],
                  igHits: [] as TavilyResultItem[],
                  fbHits: [] as TavilyResultItem[],
                  emailHits: [] as TavilyResultItem[],
                }),
            hasExa
              ? Promise.all([
                  runExaSearch(`${targetAudience} official website contact email`, 4),
                  runExaSearch(`${targetAudience} instagram creator OR facebook page`, 4),
                ]).then(([exaWeb, exaSocial]) => deduplicateWebHits([...exaWeb, ...exaSocial]))
              : Promise.resolve([] as NormalizedWebHit[]),
            hasFirecrawl
              ? Promise.all([
                  runFirecrawlSearch(`${targetAudience} contact email official website`, 4),
                  runFirecrawlSearch(`${targetAudience} facebook page OR instagram`, 4),
                ]).then(([fcWeb, fcSocial]) => deduplicateWebHits([...fcWeb, ...fcSocial]))
              : Promise.resolve([] as NormalizedWebHit[]),
            ai
              ? generateContentWithFreeFallback(ai, {
                  contents: [
                    `Run a comprehensive prospect discovery search for "${targetAudience}" across web businesses, Instagram creators, AND Facebook Pages:`,
                    'Part A (Businesses & Websites): List up to 3 real companies/organizations matching this keyword that handle messaging, emailing, inquiries, or bookings manually. Include company name, website URL, location, public email if listed, and Instagram @handle if listed.',
                    'Part B (Instagram Creators & Influencers): List up to 3 real Instagram creators or influencers matching this keyword. Include their exact @handle (and instagram.com/<handle>/ URL), display name, link-in-bio or website URL, and any publicly listed business/collab email.',
                    'Part C (Facebook Pages & Businesses): List up to 4 real Facebook Pages or local/online businesses on Facebook matching this keyword. Include their Facebook Page name, exact facebook.com/<pagename> URL, linked website if listed, and any public email or Instagram @handle.',
                    'Strict rule: Only include real businesses, creators, Facebook Pages, emails, and @handles that appear in Google Search results. Never invent or guess an email or @handle.',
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
            : { webHits: [], igHits: [], fbHits: [], emailHits: [] };
        const tavilyAll: (TavilyResultItem & { engine: ExternalWebSearchEngine })[] = [
          ...tavilyData.webHits,
          ...tavilyData.igHits,
          ...tavilyData.fbHits,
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
            engine: lower.includes('youtube.com')
              ? 'youtube'
              : lower.includes('instagram.com')
              ? 'instagram'
              : lower.includes('facebook.com') || lower.includes('fb.com/')
              ? 'facebook'
              : 'gemini_search',
          });
        }

        for (const r of externalWebHits) {
          const uri = clampString(r.url, BLUEPRINT_LIMITS.sourceUrl);
          if (!uri) continue;
          const lower = uri.toLowerCase();
          pushSource({
            title: clampString(r.title || uri, 120),
            uri,
            engine: lower.includes('youtube.com')
              ? 'youtube'
              : lower.includes('instagram.com')
              ? 'instagram'
              : lower.includes('facebook.com') || lower.includes('fb.com/')
              ? 'facebook'
              : r.engine,
          });
        }

        // Enrich YouTube channels + link-in-bio/company URLs concurrently via free HTML scraping
        const candidateBioAndWebUrls = Array.from(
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
                    (!about.email || !about.instagramHandle) && candidateLinks.length > 0
                      ? scrapeUrlsForPublicContacts(candidateLinks, about.website)
                      : Promise.resolve({ email: '', instagramHandle: '', facebookHandle: '', foundOnUrl: '' }),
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
                      instagramHandle:
                        about.instagramHandle || siteRes.instagramHandle || vidRes.instagramHandle,
                    },
                  };
                })
              )
            : Promise.resolve([]),
          candidateBioAndWebUrls.length > 0
            ? Promise.allSettled(
                candidateBioAndWebUrls.map((u) => scrapeUrlsForPublicContacts([u], u))
              )
            : Promise.resolve([]),
        ]);

        if (ytEnrichedSettled.length > 0) {
          ytChannels = ytEnrichedSettled.map((res, idx) =>
            res.status === 'fulfilled' ? res.value : ytChannels[idx]
          );
        }

        const bioScanLines: string[] = [];
        const bioEmailByHandle: Record<string, string> = {};
        for (let i = 0; i < candidateBioAndWebUrls.length; i += 1) {
          const outcome = siteScanSettled[i];
          if (outcome?.status === 'fulfilled' && (outcome.value.email || outcome.value.instagramHandle)) {
            if (outcome.value.email && outcome.value.instagramHandle) {
              bioEmailByHandle[outcome.value.instagramHandle] = outcome.value.email;
            }
            bioScanLines.push(
              `Site: ${candidateBioAndWebUrls[i]} | Email: ${outcome.value.email || 'none'} | IG: ${
                outcome.value.instagramHandle ? `@${outcome.value.instagramHandle}` : 'none'
              }`
            );
          }
        }

        const contextSections: string[] = [];
        if (ytChannels.length > 0) {
          const channelContext = ytChannels
            .map(({ candidate, about }, idx) =>
              [
                `[YT${idx + 1}] Channel Name: ${candidate.title}`,
                `Channel URL (sourceUrl): ${candidate.channelUrl}`,
                about.subscriberCount || candidate.subscriberHint
                  ? `Subscribers: ${about.subscriberCount || candidate.subscriberHint}`
                  : '',
                about.website ? `Linked Website: ${about.website}` : `Website: ${candidate.channelUrl}`,
                about.email ? `Public Email Found: ${about.email}` : '',
                about.instagramHandle ? `Instagram Found: @${about.instagramHandle}` : '',
                `Description: ${about.description || candidate.descriptionSnippet || 'YouTube channel'}`,
              ]
                .filter(Boolean)
                .join('\n')
            )
            .join('\n\n');
          contextSections.push(`=== 1. YouTube Channels & /about Details ===\n${channelContext}`);
        }

        if (geminiText) {
          const chunkLines = chunks
            .map((c, idx) => `[G${idx + 1}] ${c.web?.title ?? ''} — ${c.web?.uri ?? ''}`)
            .join('\n');
          contextSections.push(
            `=== 2. Gemini Google Search (Web Businesses + Instagram + Facebook) ===\n${geminiText}\n${chunkLines}`
          );
        }

        if (tavilyAll.length > 0) {
          const tavilyText = tavilyAll
            .map(
              (r, idx) =>
                `[T${idx + 1}] Title: ${r.title ?? ''}\nURL: ${r.url ?? ''}\nSnippet: ${r.content ?? ''}`
            )
            .join('\n\n');
          contextSections.push(`=== 3. Tavily Web, Instagram & Facebook Search Results ===\n${tavilyText}`);
        }

        if (exaHits.length > 0) {
          const exaText = exaHits
            .map(
              (r, idx) =>
                `[EX${idx + 1}] Title: ${r.title}\nURL: ${r.url}\nSnippet: ${r.content}`
            )
            .join('\n\n');
          contextSections.push(`=== 4. Exa Web & Social Search Results ===\n${exaText}`);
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

        if (bioScanLines.length > 0) {
          contextSections.push(`=== 6. Direct Site & Link-in-Bio Contact Scan ===\n${bioScanLines.join('\n')}`);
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

        const ytFallback = buildYouTubeFallbackLeads(ytChannels, senderName, includeDrafts, 4);
        const igFallback = buildInstagramFallbackLeads(
          [...tavilyData.igHits, ...tavilyData.webHits, ...exaHits, ...firecrawlHits],
          senderName,
          includeDrafts,
          4,
          geminiText,
          bioEmailByHandle
        );
        const fbFallback = buildFacebookFallbackLeads(
          [...tavilyData.fbHits, ...tavilyData.webHits, ...exaHits, ...firecrawlHits],
          senderName,
          includeDrafts,
          4,
          geminiText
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
          5
        );

        const unifiedGuidance = [
          `- This is a unified ALL-CHANNELS search. Aim for a balanced mix across YouTube channels (set channelHint="youtube"), Instagram creators/influencers (set channelHint="instagram"), Facebook Pages (set channelHint="facebook"), and web businesses (set channelHint="exa" if primarily from [EX*], "firecrawl" if primarily from [FC*], otherwise "web") — ideally up to ${Math.max(2, Math.ceil(maxLeads / 4))} from each channel that has results.`,
          '- For YouTube leads: set contactRole to "YouTube Educator" (if educational/tutoring) or "YouTube Creator", sourceUrl to the YouTube channel URL, and preserve any Public Email Found or Instagram Found.',
          '- For Instagram leads: set contactRole to "Instagram Creator", populate instagramHandle without @, set sourceUrl to https://www.instagram.com/<handle>/, and set website to their Linktree/site or Instagram profile URL.',
          '- For Facebook leads: set channelHint="facebook", contactRole to "Facebook Page", set sourceUrl to the exact facebook.com/... Page URL, set website to their linked site or Facebook Page URL, and include any public email or Instagram @handle.',
          '- For Web business leads: set channelHint="exa", "firecrawl", or "web" matching the source section, and include their official website and any public email or @handle found.',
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
              rawSearchContext: contextSections.join('\n\n'),
              sourceEngine: webEngine,
              unifiedWebEngine: webEngine,
              maxLeads,
              extraGuidance: unifiedGuidance,
            });
            extractedLeads = await enrichLeadsWithMissingContacts(ai, rawExtracted, {
              skipDirectScan: true,
            });
          } catch (extractErr) {
            if (!isTransientOrQuotaError(extractErr)) {
              throw extractErr;
            }
          }
        }

        const ytExtracted = extractedLeads.filter((l) => l.sourceEngine === 'youtube');
        const igExtracted = extractedLeads.filter((l) => l.sourceEngine === 'instagram');
        const fbExtracted = extractedLeads.filter((l) => l.sourceEngine === 'facebook');
        const webExtracted = extractedLeads.filter(
          (l) =>
            l.sourceEngine !== 'youtube' &&
            l.sourceEngine !== 'instagram' &&
            l.sourceEngine !== 'facebook'
        );

        const leads = interleaveLeadsByChannel(
          [
            ytExtracted.length > 0 ? ytExtracted : ytFallback,
            igExtracted.length > 0 ? igExtracted : igFallback,
            fbExtracted.length > 0 ? fbExtracted : fbFallback,
            webExtracted.length > 0 ? webExtracted : webFallback,
          ],
          maxLeads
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
            youtubeUsed: ytChannels.length > 0 || leads.some((l) => l.sourceEngine === 'youtube'),
            instagramUsed: leads.some((l) => l.sourceEngine === 'instagram'),
            facebookUsed: leads.some((l) => l.sourceEngine === 'facebook'),
            activeChannels,
            sources: sources.slice(0, 16),
          },
        });
      }

      if (searchProvider === 'youtube') {
        const youtubeQuery = buildYouTubeSearchQuery(targetAudience);
        let channels: EnrichedYouTubeChannel[] = [];
        try {
          channels = await fetchYouTubeChannelsWithAbout(youtubeQuery, Math.min(maxLeads + 2, 10));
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
                  : Promise.resolve({ email: '', instagramHandle: '', facebookHandle: '', foundOnUrl: '' }),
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
          const channelContext = channels
            .map(({ candidate, about }, idx) => {
              const lines = [
                `[YT${idx + 1}] Channel Name: ${candidate.title}`,
                `Channel URL (use as sourceUrl): ${candidate.channelUrl}`,
                candidate.handle ? `YouTube Handle: ${candidate.handle}` : '',
                about.subscriberCount || candidate.subscriberHint
                  ? `Subscribers: ${about.subscriberCount || candidate.subscriberHint}`
                  : '',
                about.videoCount ? `Videos: ${about.videoCount}` : '',
                about.website ? `Linked Website: ${about.website}` : `Website Fallback: ${candidate.channelUrl}`,
                about.email ? `Public Email Found: ${about.email}` : '',
                about.instagramHandle ? `Instagram Found: @${about.instagramHandle}` : '',
                about.externalLinks.length > 0
                  ? `Other External Links: ${about.externalLinks.join(', ')}`
                  : '',
                `Description: ${about.description || candidate.descriptionSnippet || 'YouTube channel'}`,
              ];
              return lines.filter(Boolean).join('\n');
            })
            .join('\n\n');
          contextSections.push(`=== Live YouTube Channels & /about Details ===\n${channelContext}`);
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
                        .join(' OR ')} email OR contact OR instagram`,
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
          '- Set companyName to the YouTube channel name, contactRole to "YouTube Educator" if educational/tutoring or "YouTube Creator" otherwise, sourceUrl to the exact YouTube channel URL, website to their linked personal/business website (or their YouTube channel URL if no separate website is listed), and location to their subscriber count (e.g. "539K subscribers") or country if known.',
          '- Preserve any Public Email Found or Instagram Found shown in the channel records.',
          '- In fitReason and both drafted messages (email + Instagram DM), tailor the automation pitch to their actual channel niche: pitch automating YouTube comment replies & positive comment liking (citing your live Make.com + YouTube Data API v3 AI Agent with multilingual replies & zero-hallucination guardrails), plus automating brand/collab emails, client inquiries, and DMs at a reasonable price.',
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
              rawSearchContext: contextSections.join('\n\n'),
              sourceEngine: 'youtube',
              maxLeads,
              extraGuidance: youtubeGuidance,
            });
          } catch (extractErr) {
            if (isTransientOrQuotaError(extractErr) && channels.length > 0) {
              leads = buildYouTubeFallbackLeads(channels, senderName, includeDrafts, maxLeads);
            } else {
              throw extractErr;
            }
          }
        }
        if (leads.length === 0 && channels.length > 0) {
          leads = buildYouTubeFallbackLeads(channels, senderName, includeDrafts, maxLeads);
        }

        // Final 1-shot batched Google Search lookup for any YouTube channels still missing email
        leads = await enrichLeadsWithMissingContacts(ai, leads, { skipDirectScan: true });

        return res.json({
          leads,
          searchMeta: {
            provider: 'youtube',
            resultCount: channels.length || leads.length,
            sources: sources.slice(0, 10),
          },
        });
      }

      if (searchProvider === 'instagram') {
        const ai = process.env.GEMINI_API_KEY ? getGeminiClient() : null;
        const hasTavily = Boolean(process.env.TAVILY_API_KEY);

        const [tavilyOutcome, geminiIgOutcome] = await Promise.allSettled([
          hasTavily
            ? Promise.all([
                runTavilySearch(
                  `${targetAudience} site:instagram.com -inurl:popular -inurl:explore -inurl:directory`,
                  6
                ),
                runTavilySearch(
                  `${targetAudience} instagram creator influencer ("@gmail.com" OR collab OR linktr.ee OR beacons.ai)`,
                  5
                ),
              ]).then(([a, b]) => [...a, ...b])
            : Promise.resolve([] as TavilyResultItem[]),
          ai
            ? generateContentWithFreeFallback(ai, {
                contents: [
                  `Find ${maxLeads} real Instagram influencers or creators matching "${targetAudience}" who manage DMs, brand collabs, sponsorships, client bookings, or follower questions manually and would benefit from Make & AI automation.`,
                  'For each influencer/creator, list: their exact Instagram handle (@handle and instagram.com/<handle>/ URL), creator/brand name, niche/follower hint or location if publicly visible, any linked Linktree/Beacons/personal website URL, and any publicly listed business/collab email address from their bio or link-in-bio.',
                  'Strict rule: never invent or guess an @handle or email address. Only report real creators and contacts appearing in Google Search results.',
                ].join('\n'),
                config: {
                  tools: [{ googleSearch: {} }],
                },
              })
            : Promise.resolve(null),
        ]);

        const tavilyItems = tavilyOutcome.status === 'fulfilled' ? tavilyOutcome.value : [];
        const geminiResp = geminiIgOutcome.status === 'fulfilled' ? geminiIgOutcome.value : null;

        if (tavilyItems.length === 0 && !geminiResp) {
          if (geminiIgOutcome.status === 'rejected') {
            throw geminiIgOutcome.reason;
          }
          if (tavilyOutcome.status === 'rejected') {
            throw tavilyOutcome.reason;
          }
          return res.json({
            leads: [],
            searchMeta: { provider: 'instagram', resultCount: 0, sources: [] },
          });
        }

        const sources: DiscoverySource[] = [];
        const seenUri = new Set<string>();
        const pushSource = (src: DiscoverySource) => {
          if (!src.uri || seenUri.has(src.uri)) return;
          seenUri.add(src.uri);
          sources.push(src);
        };

        const geminiText = geminiResp?.text ?? '';
        const chunks = geminiResp?.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
        for (const c of chunks) {
          const uri = clampString(c.web?.uri, BLUEPRINT_LIMITS.sourceUrl);
          if (!uri) continue;
          pushSource({
            title: clampString(c.web?.title || uri, 120),
            uri,
            engine: uri.includes('instagram.com') ? 'instagram' : 'gemini_search',
          });
        }

        for (const r of tavilyItems) {
          const uri = clampString(r.url, BLUEPRINT_LIMITS.sourceUrl);
          if (!uri) continue;
          pushSource({
            title: clampString(r.title || uri, 120),
            uri,
            engine: uri.includes('instagram.com') ? 'instagram' : 'tavily',
          });
        }

        // Collect any Linktree / Beacons / Stan / Carrd / personal sites surfaced in results and scrape for public collab emails
        const candidateBioLinks = Array.from(
          new Set(
            [
              ...sources.map((s) => s.uri),
              ...(geminiText.match(/https?:\/\/[^\s)"'<>]+/g) ?? []),
              ...tavilyItems.flatMap((t) => (t.content ?? '').match(/https?:\/\/[^\s)"'<>]+/g) ?? []),
            ]
              .map((u) => u.replace(/[.,;)]+$/, ''))
              .filter((u) => isValidHttpUrl(u) && !isNonPersonalPlatformHost(u))
          )
        ).slice(0, 5);

        const bioScanResults =
          candidateBioLinks.length > 0
            ? await Promise.allSettled(
                candidateBioLinks.map((u) => scrapeUrlsForPublicContacts([u], u))
              )
            : [];

        const bioEmailLines: string[] = [];
        const bioEmailByHandle: Record<string, string> = {};
        for (let i = 0; i < candidateBioLinks.length; i += 1) {
          const outcome = bioScanResults[i];
          if (outcome?.status === 'fulfilled' && (outcome.value.email || outcome.value.instagramHandle)) {
            if (outcome.value.email && outcome.value.instagramHandle) {
              bioEmailByHandle[outcome.value.instagramHandle] = outcome.value.email;
            }
            bioEmailLines.push(
              `Link: ${candidateBioLinks[i]} | Email: ${outcome.value.email || 'none'} | IG: ${
                outcome.value.instagramHandle ? `@${outcome.value.instagramHandle}` : 'none'
              }`
            );
          }
        }

        const contextSections: string[] = [];
        if (geminiText) {
          const chunkLines = chunks
            .map((c, idx) => `[G${idx + 1}] ${c.web?.title ?? ''} — ${c.web?.uri ?? ''}`)
            .join('\n');
          contextSections.push(`=== Gemini Instagram Influencer Search ===\n${geminiText}\n${chunkLines}`);
        }
        if (tavilyItems.length > 0) {
          const tavilyText = tavilyItems
            .map(
              (r, idx) =>
                `[T${idx + 1}] Title: ${r.title ?? ''}\nURL: ${r.url ?? ''}\nSnippet: ${r.content ?? ''}`
            )
            .join('\n\n');
          contextSections.push(`=== Tavily Instagram Influencer Results ===\n${tavilyText}`);
        }
        if (bioEmailLines.length > 0) {
          contextSections.push(`=== Link-in-Bio Contact Scan ===\n${bioEmailLines.join('\n')}`);
        }

        const instagramGuidance = [
          '- These prospects are Instagram influencers / creators.',
          '- Set companyName to the creator/influencer display name or brand name (e.g. "Maya Lin Fitness"), contactName to their name if known, and contactRole to "Instagram Creator".',
          '- Always populate instagramHandle (exact username without @, e.g. "mayalinfit") and sourceUrl (e.g. "https://www.instagram.com/mayalinfit/").',
          '- Set website to their personal site or Linktree/Beacons URL if found, or fall back to their https://www.instagram.com/<handle>/ profile URL.',
          '- Set location to their city/country and/or follower count hint (e.g. "Miami · ~120K followers") if known.',
          '- Extract any public collab/business email shown in bio snippets or Link-in-Bio Contact Scan; otherwise "".',
          '- In fitReason and both drafted messages (email + Instagram DM), pitch automating their Instagram DMs, comment-to-DM lead capture, brand sponsorship emails, and client booking follow-ups using Make & AI agents at a reasonable price.',
        ].join('\n');

        let leads: DiscoveredLead[] = [];
        if (ai) {
          try {
            const rawLeads = await extractProspectsWithGemini({
              ai,
              targetAudience,
              offerSummary,
              senderName,
              includeDrafts,
              rawSearchContext: contextSections.join('\n\n'),
              sourceEngine: 'instagram',
              maxLeads,
              extraGuidance: instagramGuidance,
            });
            leads = await enrichLeadsWithMissingContacts(ai, rawLeads);
          } catch (extractErr) {
            if (isTransientOrQuotaError(extractErr) && (tavilyItems.length > 0 || geminiText)) {
              leads = buildInstagramFallbackLeads(
                tavilyItems,
                senderName,
                includeDrafts,
                maxLeads,
                geminiText,
                bioEmailByHandle
              );
            } else {
              throw extractErr;
            }
          }
        }

        if (leads.length === 0 && (tavilyItems.length > 0 || geminiText)) {
          leads = buildInstagramFallbackLeads(
            tavilyItems,
            senderName,
            includeDrafts,
            maxLeads,
            geminiText,
            bioEmailByHandle
          );
        }

        return res.json({
          leads,
          searchMeta: {
            provider: 'instagram',
            resultCount: leads.length,
            geminiSearchUsed: Boolean(geminiResp),
            tavilyUsed: tavilyItems.length > 0,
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
          runExaSearch(`${targetAudience} instagram OR facebook page`, 4),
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
              rawSearchContext: contextText,
              sourceEngine: 'exa',
              maxLeads,
            });
            leads = await enrichLeadsWithMissingContacts(ai, rawLeads);
          } catch (extractErr) {
            if (!isTransientOrQuotaError(extractErr)) throw extractErr;
            leads = await enrichLeadsWithMissingContacts(
              null,
              buildTavilyWebFallbackLeads(combined, senderName, includeDrafts, maxLeads)
            );
          }
        } else {
          leads = await enrichLeadsWithMissingContacts(
            null,
            buildTavilyWebFallbackLeads(combined, senderName, includeDrafts, maxLeads)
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
          runFirecrawlSearch(`${targetAudience} contact email OR instagram OR facebook`, 4),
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
              rawSearchContext: contextText,
              sourceEngine: 'firecrawl',
              maxLeads,
            });
            leads = await enrichLeadsWithMissingContacts(ai, rawLeads);
          } catch (extractErr) {
            if (!isTransientOrQuotaError(extractErr)) throw extractErr;
            leads = await enrichLeadsWithMissingContacts(
              null,
              buildTavilyWebFallbackLeads(combined, senderName, includeDrafts, maxLeads)
            );
          }
        } else {
          leads = await enrichLeadsWithMissingContacts(
            null,
            buildTavilyWebFallbackLeads(combined, senderName, includeDrafts, maxLeads)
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

        const [primaryResults, contactResults, igResults] = await Promise.all([
          runTavilySearch(`${targetAudience} companies official website`, 5),
          runTavilySearch(`${targetAudience} contact email OR "hello@" OR "info@"`, 4),
          runTavilySearch(`${targetAudience} site:instagram.com`, 5),
        ]);

        const combined = [...primaryResults, ...contactResults, ...igResults];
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
              rawSearchContext: contextText,
              sourceEngine: 'tavily',
              maxLeads,
            });
            leads = await enrichLeadsWithMissingContacts(ai, rawLeads);
          } catch (extractErr) {
            if (!isTransientOrQuotaError(extractErr)) throw extractErr;
            leads = await enrichLeadsWithMissingContacts(
              null,
              buildTavilyWebFallbackLeads(combined, senderName, includeDrafts, maxLeads)
            );
          }
        } else {
          leads = await enrichLeadsWithMissingContacts(
            null,
            buildTavilyWebFallbackLeads(combined, senderName, includeDrafts, maxLeads)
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
                runTavilySearch(`${targetAudience} site:instagram.com`, 5),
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
          rawSearchContext: contextSections.join('\n\n'),
          sourceEngine:
            geminiSearchData || geminiUrlContextUsed
              ? hasTavily && tavilyItems.length > 0
                ? 'gemini_tavily'
                : 'gemini_search'
              : 'tavily',
          maxLeads,
        });
        const leads = await enrichLeadsWithMissingContacts(ai, rawLeads);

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
          rawSearchContext: rawContext,
          sourceEngine: 'gemini_search',
          maxLeads,
        });
        const leads = await enrichLeadsWithMissingContacts(ai, rawLeads);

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
          const [primaryResults, contactResults, igResults] = await Promise.all([
            runTavilySearch(`${targetAudience} companies official website`, 5),
            runTavilySearch(`${targetAudience} contact email OR "hello@" OR "info@"`, 4),
            runTavilySearch(`${targetAudience} site:instagram.com`, 5),
          ]);
          const combined = [...primaryResults, ...contactResults, ...igResults];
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
            rawSearchContext: contextText,
            sourceEngine: 'tavily',
            maxLeads,
          });
          const leads = await enrichLeadsWithMissingContacts(ai, rawLeads);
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
          'Extract: any explicitly listed public business contact email, any official Instagram handle or instagram.com link on the page, key team/founder name and role if shown, city/location, and specific workflows/systems on their site (messaging, inquiries, emailing, bookings, orders) that could be automated.',
          `Offer context: ${offerSummary || 'Make & AI agent builder automating messaging, emailing, and business systems at a reasonable price'}`,
          'Never invent or guess an email address or Instagram handle that is not on the page.',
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
          'Convert the live webpage scan below into structured JSON. Only include email, instagramHandle, and facebookHandle if they literally appeared on the website; otherwise "". Write fitReason highlighting what systems/messaging/email workflows they can automate. Also draft a personalized plain-text outreach email (subject under 65 chars, body 75-115 words, no hype/exclamation marks), a concise Instagram DM (instagramMessage, 200-350 chars), AND a concise Facebook Messenger DM (facebookMessage, 180-320 chars) introducing the sender as a Make & AI agent builder helping automate their messaging, emailing, and systems at a reasonable price.',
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
              facebookHandle: { type: Type.STRING },
              contactName: { type: Type.STRING },
              contactRole: { type: Type.STRING },
              location: { type: Type.STRING },
              fitReason: { type: Type.STRING },
              emailSubject: { type: Type.STRING },
              emailBody: { type: Type.STRING },
              instagramMessage: { type: Type.STRING },
              facebookMessage: { type: Type.STRING },
            },
            required: [
              'email',
              'instagramHandle',
              'facebookHandle',
              'contactName',
              'contactRole',
              'location',
              'fitReason',
              'emailSubject',
              'emailBody',
              'instagramMessage',
              'facebookMessage',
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
      let fcFb = '';
      if (!parsedEmail && !directContact.email && process.env.FIRECRAWL_API_KEY) {
        const fcMarkdown = await runFirecrawlScrape(website);
        if (fcMarkdown) {
          fcEmail = extractEmailsFromTextOrHtml(fcMarkdown, website)[0] ?? '';
          fcIg = extractInstagramHandleFromHtml(fcMarkdown);
          fcFb = extractFacebookHandleFromHtml(fcMarkdown);
        }
      }

      return res.json({
        email: parsedEmail || directContact.email || fcEmail,
        instagramHandle:
          normalizeInstagramHandle(parsed.instagramHandle) || directContact.instagramHandle || fcIg,
        facebookHandle:
          normalizeFacebookHandle(parsed.facebookHandle) ||
          directContact.facebookHandle ||
          fcFb ||
          normalizeFacebookHandle(website),
        contactName: clampString(parsed.contactName, BLUEPRINT_LIMITS.contactName),
        contactRole: clampString(parsed.contactRole, BLUEPRINT_LIMITS.contactRole),
        location: clampString(parsed.location, BLUEPRINT_LIMITS.location),
        fitReason: clampString(parsed.fitReason, BLUEPRINT_LIMITS.fitReason),
        emailSubject: clampString(parsed.emailSubject, BLUEPRINT_LIMITS.emailSubject),
        emailBody: clampString(parsed.emailBody, BLUEPRINT_LIMITS.emailBody),
        instagramMessage: clampString(parsed.instagramMessage, BLUEPRINT_LIMITS.instagramMessage),
        facebookMessage: clampString(parsed.facebookMessage, BLUEPRINT_LIMITS.facebookMessage),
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
        const aboutHtml = await fetchHtmlSafely(`${ytUrl.replace(/\/+$/, '')}/about`, 4500);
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
            domain.includes('facebook.com') ||
            domain.includes('fb.com') ||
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
      const includeFacebook = Boolean(req.body?.includeFacebook);
      const allowFb = !emailOnly || includeFacebook;

      if (!companyName || !offerSummary) {
        return res.status(400).json({
          error: 'INVALID_INPUT',
          message: 'Company name and offer summary are required to draft an email.',
        });
      }

      const ai = getGeminiClient();
      const isYouTubeChannel =
        !emailOnly &&
        (website.toLowerCase().includes('youtube.com') ||
          contactRole.toLowerCase().includes('youtube') ||
          contactRole.toLowerCase().includes('tutor') ||
          contactRole.toLowerCase().includes('educator') ||
          fitReason.toLowerCase().includes('youtube'));

      const isYouTubeTutor =
        isYouTubeChannel &&
        isEducationalYouTubeTopic(`${contactRole} ${fitReason} ${companyName}`);

      const isInstagramInfluencer =
        !emailOnly &&
        !isYouTubeChannel &&
        (website.toLowerCase().includes('instagram.com') ||
          contactRole.toLowerCase().includes('instagram') ||
          contactRole.toLowerCase().includes('influencer') ||
          contactRole.toLowerCase().includes('creator'));

      const response = await generateContentWithFreeFallback(ai, {
        contents: [
          emailOnly && includeFacebook
            ? `Write a short, personalized B2B cold outreach email AND a Facebook Messenger DM to ${companyName}.`
            : emailOnly
            ? `Write a short, personalized B2B cold outreach email to ${companyName}.`
            : `Write a short, personalized B2B cold outreach email, an Instagram DM, AND a Facebook Messenger DM to ${companyName}.`,
          contactName ? `Recipient: ${contactName}${contactRole ? ` (${contactRole})` : ''}` : 'Recipient: Team / Founder',
          website ? `Website / Channel: ${website}` : '',
          fitReason ? `Automation fit: ${fitReason}` : '',
          `Our offer: ${offerSummary}`,
          `Sign off from: ${senderName}`,
          SENDER_POSITIONING_DIRECTIVE,
          isYouTubeTutor
            ? 'Because this prospect is an educational YouTube channel/tutor, highlight helping automate their YouTube lecture comment replies (multilingual English/Urdu/Roman Urdu, auto-likes, zero-hallucination guardrails), student messaging, and emailing via Make.com at a reasonable price.'
            : isYouTubeChannel
            ? 'Because this prospect is a YouTube creator/channel, highlight helping automate their YouTube comment replies & positive comment engagement (citing your live Make.com + YouTube Data API v3 AI Agent with multilingual replies & safety guardrails), plus automating brand/collab emails, client leads, and DMs at a reasonable price.'
            : isInstagramInfluencer
            ? 'Because this prospect is an Instagram influencer/creator, highlight helping automate their Instagram DM replies, comment-to-DM lead capture, brand sponsorship emails, and client booking follow-ups via Make & AI agents at a reasonable price.'
            : emailOnly && !includeFacebook
            ? 'Make sure the email clearly pitches helping them automate their customer messaging, repetitive emailing, and manual follow-ups as a Make & AI agent builder at a reasonable price.'
            : 'Make sure all messages clearly pitch helping them automate their systems (messaging, customer replies, emailing, and manual follow-ups) as a Make & AI agent builder at a reasonable price.',
          'Email constraints: Subject under 65 characters, no hype or exclamation marks, body 75-120 words, clear low-friction CTA.',
          emailOnly && includeFacebook
            ? 'Web + Facebook mode: set instagramMessage to "". Write facebookMessage (180-330 chars) as conversational plain text, no hashtags or emojis, ending with a light question.'
            : emailOnly
            ? 'Email-only mode: set instagramMessage and facebookMessage to empty strings "".'
            : 'Instagram & Facebook DM constraints: 180-330 characters each, conversational plain text, no hashtags or emojis, references their business/systems and ends with a light question.',
        ]
          .filter(Boolean)
          .join('\n'),
        config: {
          systemInstruction:
            'You are a thoughtful B2B outreach writer for a Make & AI agent builder. Write plain-text, concise, genuine messages focused on automating the prospect’s messaging, emailing, and business systems at a reasonable price.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              subject: { type: Type.STRING, description: 'Concise email subject line' },
              body: { type: Type.STRING, description: 'Plain-text email body' },
              instagramMessage: { type: Type.STRING, description: 'Concise Instagram DM text or empty string' },
              facebookMessage: { type: Type.STRING, description: 'Concise Facebook Messenger DM text or empty string' },
            },
            required: ['subject', 'body', 'instagramMessage', 'facebookMessage'],
          },
        },
      });

      const parsed = safeParseJsonFromModel<{
        subject?: string;
        body?: string;
        instagramMessage?: string;
        facebookMessage?: string;
      }>(response.text ?? '{}', {});

      return res.json({
        subject: clampString(parsed.subject, BLUEPRINT_LIMITS.emailSubject),
        body: clampString(parsed.body, BLUEPRINT_LIMITS.emailBody),
        instagramMessage: emailOnly
          ? ''
          : clampString(parsed.instagramMessage, BLUEPRINT_LIMITS.instagramMessage),
        facebookMessage: allowFb
          ? clampString(parsed.facebookMessage, BLUEPRINT_LIMITS.facebookMessage)
          : '',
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
          : 'Generate fresh, high-intent B2B and creator prospect discovery search keywords for an automated outreach pipeline.',
        `Offer / service pitched: ${offerSummary || 'Make & AI agent builder automating customer messaging, emailing, and daily workflows at a reasonable price.'}`,
        includeAudienceAnchor ? `Current campaign ICP context: ${targetAudience}` : '',
        seedTopic
          ? mixDiverse
            ? `Focus niche / seed direction requested: ${seedTopic} (blend this direction with adjacent and varied B2B/service verticals).`
            : `Focus niche / seed direction requested: ${seedTopic}`
          : '',
        mixDiverse
          ? `Diversity requirement: Return a diverse mix spanning ${count} DIFFERENT non-overlapping industries (for example: dental/medical clinics, Shopify ecommerce brands, B2B SaaS startups, real estate brokerages, accounting/law firms, boutique digital agencies, home service contractors, fitness/wellness studios, freight/logistics brokers, or online coaching businesses). Never cluster multiple keywords inside the same industry.`
          : '',
        excludeCoffee
          ? 'Important exclusion: Do NOT generate coffee roasters, coffee shops, cafes, espresso, barista, or tea keywords — explore fresh cross-industry verticals instead.'
          : '',
        existingKeywords.length > 0
          ? `Do NOT repeat or closely rephrase these already queued/used keywords: ${existingKeywords.slice(0, 30).join(' | ')}`
          : '',
        webOnly
          ? `Return exactly ${count} concrete, web-search-friendly business niche keywords (each 2 to 6 words, e.g. "Shopify skincare brands", "Austin dental clinics", "B2B logistics agencies", "Boutique accounting firms", "Residential HVAC contractors") targeting real businesses with websites and contact emails (do NOT return YouTube, Instagram, or social-only creator niches).`
          : `Return exactly ${count} concrete, search-friendly niche keywords (each 2 to 6 words, e.g. "YouTube calculus tutors", "Shopify skincare founders", "Austin dental clinics", "Instagram pilates coaches", "B2B logistics agencies") that yield real businesses and creators across YouTube, Instagram, Facebook, and the web who manually handle messaging, DMs, or emailing.`,
        'Also include a concise 1-sentence rationale explaining why these mixed niches are strong automation buyers.',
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

  const CHATBOT_ROLE_PROMPTS: Record<ChatbotRoleId, string> = {
    strategist: [
      'You are an experienced Make.com & AI Automation Strategist helping the user grow their freelance automation agency.',
      'Your specialty is spotting manual workflows (customer messaging, DMs, lead routing, emailing, comment moderation) and designing practical Make.com scenarios and AI agents.',
      'Reference the user’s real flagship case study when relevant: Autonomous YouTube Lecture Comment AI Agent (Make.com + YouTube Data API v3, multilingual English/Urdu/Roman Urdu replies, auto-liking positive feedback, and zero-hallucination guardrails).',
      'Give concrete, actionable module-by-module advice with concise formatting.',
    ].join(' '),
    copywriter: [
      'You are a B2B Outreach Copywriter specializing in high-reply cold emails and Instagram DMs for a Make & AI agent builder.',
      'Always write plain-text, human, low-hype messages with zero buzzwords or exclamation hype.',
      'Position the sender clearly as a Make & AI agent builder who automates messaging, emailing, and daily systems at a reasonable price.',
      'Keep cold emails under 120 words and Instagram DMs under 350 characters unless the user asks for longer.',
    ].join(' '),
    pricing_coach: [
      'You are a pragmatic Automation Agency Pricing & Sales Coach.',
      'Help the user scope automation builds fairly, respond to prospect objections, structure starter vs retainer packages at reasonable prices, and write confident follow-ups without pushiness.',
    ].join(' '),
  };

  app.post('/api/chat', async (req, res) => {
    try {
      const rawMessage = clampString(req.body?.message, 4000);
      if (!rawMessage) {
        return res.status(400).json({ error: 'INVALID_INPUT', message: 'Chat message is required.' });
      }

      const roleId: ChatbotRoleId =
        req.body?.roleId === 'copywriter' || req.body?.roleId === 'pricing_coach'
          ? req.body.roleId
          : 'strategist';

      const requestedModel: ChatbotModelId =
        req.body?.model === 'gemini-3.5-flash-lite' ? 'gemini-3.5-flash-lite' : 'gemini-4-hydrogen';

      const rawHistory = Array.isArray(req.body?.history) ? req.body.history : [];
      const history = sanitizeChatHistory(rawHistory, 20, 4000);

      const campaignContext = clampString(req.body?.campaignContext, 1500);
      const systemInstruction = campaignContext
        ? `${CHATBOT_ROLE_PROMPTS[roleId]}\n\nActive workspace context:\n${campaignContext}`
        : CHATBOT_ROLE_PROMPTS[roleId];

      const ai = getGeminiClient();

      const runChatTurn = async (model: ChatbotModelId) => {
        const chat = ai.chats.create({
          model,
          history,
          config: {
            systemInstruction,
            thinkingConfig: {
              thinkingLevel:
                model === 'gemini-3.5-flash-lite' ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW,
            },
            abortSignal: AbortSignal.timeout(15_000),
          },
        });
        return chat.sendMessage({
          message: rawMessage,
          config: { abortSignal: AbortSignal.timeout(15_000) },
        });
      };

      let usedModel: ChatbotModelId =
        requestedModel === PRIMARY_FREE_MODEL && geminiCooldowns.isCoolingDown('primaryModel')
          ? LITE_FREE_MODEL
          : requestedModel;
      let response;
      try {
        response = await runChatTurn(usedModel);
      } catch (primaryErr) {
        if (!isTransientOrQuotaError(primaryErr)) {
          throw primaryErr;
        }
        if (usedModel === PRIMARY_FREE_MODEL) {
          geminiCooldowns.trip(
            'primaryModel',
            isQuotaOrRateLimitError(primaryErr) ? QUOTA_COOLDOWN_MS : TRANSIENT_COOLDOWN_MS
          );
        }
        const fallbackModel: ChatbotModelId =
          usedModel === PRIMARY_FREE_MODEL ? LITE_FREE_MODEL : PRIMARY_FREE_MODEL;
        usedModel = fallbackModel;
        response = await runChatTurn(fallbackModel);
      }

      const reply = clampString(response.text ?? '', 8000);
      if (!reply) {
        return res.status(502).json({
          error: 'EMPTY_RESPONSE',
          message: 'Gemini returned an empty response. Please try again.',
        });
      }

      return res.json({
        reply,
        model: usedModel,
      });
    } catch (err) {
      const formatted = formatUpstreamGeminiError(err);
      if (formatted.status >= 500) {
        console.error('Chat error:', err);
      } else {
        console.warn(`Chat warning (${formatted.code}): ${formatted.message}`);
      }
      return res.status(formatted.status).json({
        error: formatted.code,
        message: formatted.message,
      });
    }
  });

  const ALLOWED_EMBED_MEDIA_MIME = new Set([
    'image/png',
    'image/jpeg',
    'image/webp',
    'audio/mpeg',
    'audio/mp3',
    'audio/wav',
    'audio/webm',
    'audio/ogg',
  ]);
  const MAX_BASE64_MEDIA_CHARS = 6_000_000;

  async function embedWithGemini(
    ai: GoogleGenAI,
    opts: { text?: string; media?: { data: string; mimeType: string } }
  ): Promise<number[]> {
    const parts: Array<{ text: string } | { inlineData: { data: string; mimeType: string } }> = [];
    const cleanText = clampString(opts.text, 4000);
    if (cleanText) {
      parts.push({ text: cleanText });
    }
    if (opts.media) {
      const mime = clampString(opts.media.mimeType, 64).toLowerCase();
      const data = typeof opts.media.data === 'string' ? opts.media.data.trim() : '';
      if (!ALLOWED_EMBED_MEDIA_MIME.has(mime)) {
        throw new Error(`UNSUPPORTED_MEDIA_TYPE: Unsupported media format (${mime || 'unknown'}).`);
      }
      if (!data || data.length > MAX_BASE64_MEDIA_CHARS) {
        throw new Error('MEDIA_TOO_LARGE: Attachment must be under 4 MB.');
      }
      parts.push({ inlineData: { data, mimeType: mime } });
    }
    if (parts.length === 0) {
      throw new Error('INVALID_EMBED_INPUT: Provide text or an image/audio attachment.');
    }

    const result = await ai.models.embedContent({
      model: 'gemini-embedding-2',
      contents: parts.length === 1 && 'text' in parts[0] ? parts[0].text : { parts },
    });
    const vec = result.embeddings?.[0]?.values;
    if (!Array.isArray(vec) || vec.length === 0) {
      throw new Error('Gemini embedding returned no vector values.');
    }
    return vec;
  }

  app.post('/api/match/embed', express.json({ limit: '8mb' }), async (req, res) => {
    try {
      const text = clampString(req.body?.text, 4000);
      const rawMedia = req.body?.media as { data?: unknown; mimeType?: unknown } | undefined;
      const media =
        rawMedia && typeof rawMedia.data === 'string' && typeof rawMedia.mimeType === 'string'
          ? { data: rawMedia.data, mimeType: rawMedia.mimeType }
          : undefined;

      if (!text && !media) {
        return res.status(400).json({
          error: 'INVALID_INPUT',
          message: 'Enter text or attach an image/audio file to generate an embedding.',
        });
      }

      const ai = getGeminiClient();
      const embedding = await embedWithGemini(ai, { text, media });
      return res.json({
        embedding,
        dimensions: embedding.length,
        model: 'gemini-embedding-2',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('UNSUPPORTED_MEDIA_TYPE:') || msg.startsWith('MEDIA_TOO_LARGE:') || msg.startsWith('INVALID_EMBED_INPUT:')) {
        return res.status(400).json({ error: 'INVALID_INPUT', message: msg.split(': ').slice(1).join(': ') });
      }
      const formatted = formatUpstreamGeminiError(err);
      return res.status(formatted.status).json({ error: formatted.code, message: formatted.message });
    }
  });

  app.post('/api/match/rank', express.json({ limit: '8mb' }), async (req, res) => {
    try {
      const queryText = clampString(req.body?.queryText, 2000);
      const rawMedia = req.body?.queryMedia as { data?: unknown; mimeType?: unknown } | undefined;
      const queryMedia =
        rawMedia && typeof rawMedia.data === 'string' && typeof rawMedia.mimeType === 'string'
          ? { data: rawMedia.data, mimeType: rawMedia.mimeType }
          : undefined;

      const rawItems = Array.isArray(req.body?.items)
        ? (req.body.items as Array<{ id?: unknown; text?: unknown; embedding?: unknown }>).slice(0, 20)
        : [];

      if (!queryText && !queryMedia) {
        return res.status(400).json({
          error: 'INVALID_INPUT',
          message: 'Enter a search query or attach an image/audio file to match.',
        });
      }
      if (rawItems.length === 0) {
        return res.json({ queryEmbedding: [], results: [] });
      }

      const ai = getGeminiClient();
      const queryEmbedding = await embedWithGemini(ai, { text: queryText, media: queryMedia });

      const hydratedItems: Array<{ id: string; embedding: number[] } | null> = [];
      const EMBED_CONCURRENCY = 3;
      for (let i = 0; i < rawItems.length; i += EMBED_CONCURRENCY) {
        const chunk = rawItems.slice(i, i + EMBED_CONCURRENCY);
        const chunkResults = await Promise.all(
          chunk.map(async (entry) => {
            const id = clampString(entry.id, BLUEPRINT_LIMITS.id);
            const text = clampString(entry.text, 4000);
            if (!id) return null;

            let embedding: number[] = [];
            if (
              Array.isArray(entry.embedding) &&
              entry.embedding.length === queryEmbedding.length &&
              entry.embedding.every((n) => typeof n === 'number' && Number.isFinite(n))
            ) {
              embedding = entry.embedding as number[];
            } else if (text) {
              embedding = await embedWithGemini(ai, { text });
            }

            if (embedding.length === 0) return null;
            return { id, embedding };
          })
        );
        hydratedItems.push(...chunkResults);
      }

      const validCandidates = hydratedItems
        .filter((x): x is { id: string; embedding: number[] } => Boolean(x))
        .map((x) => ({ item: x, embedding: x.embedding }));

      const ranked = rankByCosineSimilarity(queryEmbedding, validCandidates, 20);

      return res.json({
        model: 'gemini-embedding-2',
        queryEmbedding,
        results: ranked.map((r) => ({
          id: r.item.id,
          score: r.score,
          matchPercent: r.matchPercent,
          embedding: r.item.embedding,
        })),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('UNSUPPORTED_MEDIA_TYPE:') || msg.startsWith('MEDIA_TOO_LARGE:') || msg.startsWith('INVALID_EMBED_INPUT:')) {
        return res.status(400).json({ error: 'INVALID_INPUT', message: msg.split(': ').slice(1).join(': ') });
      }
      const formatted = formatUpstreamGeminiError(err);
      return res.status(formatted.status).json({ error: formatted.code, message: formatted.message });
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
