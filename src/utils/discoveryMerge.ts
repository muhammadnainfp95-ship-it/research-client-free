import type { DiscoveredLead, DiscoverySource, SourceEngine } from '../types/agent.ts';
import { deduplicateLeads, normalizeInstagramHandle } from './outreachLogic.ts';

export type UnifiedChannelHint = 'youtube' | 'instagram' | 'facebook' | 'web' | '';

export function resolveUnifiedSourceEngine(params: {
  channelHint?: string;
  website?: string;
  sourceUrl?: string;
  contactRole?: string;
  instagramHandle?: string;
  defaultWebEngine: SourceEngine;
}): SourceEngine {
  const hint = (params.channelHint ?? '').trim().toLowerCase();
  const website = (params.website ?? '').trim().toLowerCase();
  const sourceUrl = (params.sourceUrl ?? '').trim().toLowerCase();
  const role = (params.contactRole ?? '').trim().toLowerCase();
  const ig = normalizeInstagramHandle(params.instagramHandle ?? '');

  if (
    hint === 'youtube' ||
    sourceUrl.includes('youtube.com/') ||
    sourceUrl.includes('youtu.be/') ||
    website.includes('youtube.com/') ||
    role.includes('youtube')
  ) {
    return 'youtube';
  }

  if (
    hint === 'instagram' ||
    sourceUrl.includes('instagram.com/') ||
    website.includes('instagram.com/') ||
    role.includes('instagram') ||
    role.includes('influencer') ||
    (ig && !website && !sourceUrl.includes('facebook.com') && !role.includes('facebook'))
  ) {
    return 'instagram';
  }

  if (
    hint === 'facebook' ||
    sourceUrl.includes('facebook.com/') ||
    sourceUrl.includes('fb.com/') ||
    website.includes('facebook.com/') ||
    website.includes('fb.com/') ||
    role.includes('facebook')
  ) {
    return 'facebook';
  }

  if (hint === 'exa') {
    return 'exa';
  }

  if (hint === 'firecrawl') {
    return 'firecrawl';
  }

  return params.defaultWebEngine;
}

export function interleaveLeadsByChannel(
  buckets: DiscoveredLead[][],
  maxLeads: number
): DiscoveredLead[] {
  const cursors = buckets.map(() => 0);
  const ordered: DiscoveredLead[] = [];
  let progressed = true;

  while (ordered.length < maxLeads * 2 && progressed) {
    progressed = false;
    for (let b = 0; b < buckets.length; b += 1) {
      const list = buckets[b];
      const idx = cursors[b];
      if (idx < list.length) {
        ordered.push(list[idx]);
        cursors[b] = idx + 1;
        progressed = true;
      }
    }
  }

  return deduplicateLeads([], ordered).slice(0, maxLeads);
}

export function summarizeDiscoveredChannels(
  leads: Pick<DiscoveredLead, 'sourceEngine'>[],
  sources: Pick<DiscoverySource, 'engine'>[]
): string[] {
  const active = new Set<string>();
  for (const lead of leads) {
    if (lead.sourceEngine === 'youtube') active.add('YouTube');
    else if (lead.sourceEngine === 'instagram') active.add('Instagram');
    else if (lead.sourceEngine === 'facebook') active.add('Facebook');
    else if (lead.sourceEngine === 'exa') active.add('Exa');
    else if (lead.sourceEngine === 'firecrawl') active.add('Firecrawl');
    else if (lead.sourceEngine === 'tavily') active.add('Tavily');
    else if (lead.sourceEngine === 'gemini_search') active.add('Gemini Search');
    else if (lead.sourceEngine === 'gemini_tavily') {
      active.add('Tavily');
      active.add('Gemini Search');
    }
  }
  for (const src of sources) {
    if (src.engine === 'youtube') active.add('YouTube');
    else if (src.engine === 'instagram') active.add('Instagram');
    else if (src.engine === 'facebook') active.add('Facebook');
    else if (src.engine === 'exa') active.add('Exa');
    else if (src.engine === 'firecrawl') active.add('Firecrawl');
    else if (src.engine === 'tavily') active.add('Tavily');
    else if (src.engine === 'gemini_search' || src.engine === 'gemini_url_context') {
      active.add('Gemini Search');
    }
  }
  return ['YouTube', 'Instagram', 'Facebook', 'Exa', 'Firecrawl', 'Tavily', 'Gemini Search'].filter(
    (label) => active.has(label)
  );
}
