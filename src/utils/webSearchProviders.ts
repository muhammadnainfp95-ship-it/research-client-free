import { clampString } from './outreachLogic.ts';

export type ExternalWebSearchEngine = 'tavily' | 'exa' | 'firecrawl';

export interface NormalizedWebHit {
  title: string;
  url: string;
  content: string;
  engine: ExternalWebSearchEngine;
}

export interface ExaApiResultItem {
  title?: string | null;
  url?: string | null;
  text?: string | null;
  highlights?: string[] | null;
  summary?: string | null;
}

export interface FirecrawlApiResultItem {
  title?: string | null;
  url?: string | null;
  description?: string | null;
  markdown?: string | null;
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function normalizeExaResults(results: ExaApiResultItem[] | undefined): NormalizedWebHit[] {
  if (!Array.isArray(results)) return [];
  const hits: NormalizedWebHit[] = [];

  for (const item of results) {
    const url = clampString(item.url ?? '', 400);
    if (!isValidHttpUrl(url)) continue;

    const rawText =
      (item.text ?? '').trim() ||
      (Array.isArray(item.highlights) ? item.highlights.join(' ') : '').trim() ||
      (item.summary ?? '').trim();

    hits.push({
      title: clampString(item.title || url, 160),
      url,
      content: clampString(rawText.replace(/\s+/g, ' '), 1500),
      engine: 'exa',
    });
  }

  return hits;
}

export function normalizeFirecrawlResults(
  results: FirecrawlApiResultItem[] | undefined
): NormalizedWebHit[] {
  if (!Array.isArray(results)) return [];
  const hits: NormalizedWebHit[] = [];

  for (const item of results) {
    const url = clampString(item.url ?? '', 400);
    if (!isValidHttpUrl(url)) continue;

    const rawContent = [item.description ?? '', item.markdown ?? '']
      .map((s) => s.trim())
      .filter(Boolean)
      .join(' — ');

    hits.push({
      title: clampString(item.title || url, 160),
      url,
      content: clampString(rawContent.replace(/\s+/g, ' '), 1500),
      engine: 'firecrawl',
    });
  }

  return hits;
}

export function deduplicateWebHits(hits: NormalizedWebHit[]): NormalizedWebHit[] {
  const seen = new Set<string>();
  const unique: NormalizedWebHit[] = [];
  for (const hit of hits) {
    const key = hit.url.trim().toLowerCase().replace(/\/+$/, '');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(hit);
  }
  return unique;
}
