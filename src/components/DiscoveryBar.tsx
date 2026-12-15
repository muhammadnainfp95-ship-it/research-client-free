import { useState } from 'react';
import {
  ExternalLink,
  Globe,
  Instagram,
  Layers,
  Loader2,
  Search,
  Sparkles,
  UserPlus,
  Youtube,
} from 'lucide-react';
import type { DiscoverySource, SearchProvider } from '../types/agent.ts';
import { toSafeExternalHref } from '../utils/outreachLogic.ts';

interface DiscoveryBarProps {
  targetAudience: string;
  onChangeTargetAudience: (val: string) => void;
  searchProvider: SearchProvider;
  onChangeSearchProvider: (provider: SearchProvider) => void;
  autoDraft: boolean;
  onChangeAutoDraft: (checked: boolean) => void;
  tavilyConfigured: boolean;
  exaConfigured?: boolean;
  firecrawlConfigured?: boolean;
  geminiConfigured?: boolean;
  isDiscovering: boolean;
  isResearchingKeywords?: boolean;
  discoveryProgress: string;
  sources?: DiscoverySource[];
  errorMsg: string;
  onDismissError: () => void;
  onRunDiscovery: () => void;
  onOpenAddProspect: () => void;
  onQuickResearchKeyword?: () => void;
}

export function DiscoveryBar({
  targetAudience,
  onChangeTargetAudience,
  searchProvider,
  onChangeSearchProvider,
  autoDraft,
  onChangeAutoDraft,
  tavilyConfigured,
  exaConfigured = false,
  firecrawlConfigured = false,
  geminiConfigured = true,
  isDiscovering,
  isResearchingKeywords = false,
  discoveryProgress,
  sources = [],
  errorMsg,
  onDismissError,
  onRunDiscovery,
  onOpenAddProspect,
  onQuickResearchKeyword,
}: DiscoveryBarProps) {
  const [showSources, setShowSources] = useState(false);

  const isAllMode = searchProvider === 'all';
  const isYouTubeMode = searchProvider === 'youtube';
  const isInstagramMode = searchProvider === 'instagram';

  const activeAllChannelsList = [
    'YouTube',
    'Instagram',
    'Facebook',
    ...(exaConfigured ? ['Exa'] : []),
    ...(firecrawlConfigured ? ['Firecrawl'] : []),
    ...(tavilyConfigured ? ['Tavily'] : []),
    'Gemini Search',
  ];

  return (
    <section
      aria-label="Customer discovery agent controls"
      className="bg-white border border-[#E2DFD7] rounded-xl p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="inline-flex flex-wrap items-center gap-1 p-1 bg-[#F5F4EF] border border-[#E2DFD7] rounded-lg max-w-full"
          role="tablist"
          aria-label="Discovery channel mode"
        >
          <button
            type="button"
            role="tab"
            aria-selected={isAllMode}
            onClick={() => onChangeSearchProvider('all')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
              isAllMode
                ? 'bg-white text-[#141517] shadow-sm border border-[#E2DFD7]'
                : 'text-zinc-600 hover:text-[#141517]'
            }`}
          >
            <Layers className="w-3.5 h-3.5 text-[#0F766E]" aria-hidden="true" />
            <span>All Channels</span>
          </button>
        </div>

        <span className="text-xs text-zinc-500">
          {isAllMode
            ? `Searches ${activeAllChannelsList.join(', ')} all at once`
            : isYouTubeMode
            ? 'Discovers any YouTube channels + linked websites, emails & Instagram'
            : isInstagramMode
            ? 'Finds Instagram creators, @handles, link-in-bio sites & public collab emails'
            : 'Live multi-engine web research & outreach'}
        </span>
      </div>

      <div className="flex flex-col lg:flex-row lg:items-end gap-3.5">
        <div className="flex-1 min-w-0 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="discovery-target-input"
              className="block text-xs font-medium text-zinc-700"
            >
              {isAllMode
                ? 'Keyword or target customer niche (searches all channels at once)'
                : isYouTubeMode
                ? 'YouTube channel niche, creator type, or topic'
                : isInstagramMode
                ? 'Instagram influencer niche or topic'
                : 'Target customer profile'}
            </label>
            {onQuickResearchKeyword && geminiConfigured && (
              <button
                type="button"
                onClick={onQuickResearchKeyword}
                disabled={isResearchingKeywords || isDiscovering}
                className="text-xs font-medium text-[#0F766E] hover:text-[#115E59] hover:underline inline-flex items-center gap-1 whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                {isResearchingKeywords ? (
                  <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="w-3 h-3" aria-hidden="true" />
                )}
                <span>{isResearchingKeywords ? 'Researching...' : 'Suggest keyword (Gemini)'}</span>
              </button>
            )}
          </div>
          <div className="relative">
            <Search
              className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              id="discovery-target-input"
              type="text"
              value={targetAudience}
              onChange={(e) => onChangeTargetAudience(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !isDiscovering && targetAudience.trim()) {
                  e.preventDefault();
                  onRunDiscovery();
                }
              }}
              placeholder={
                isAllMode
                  ? 'e.g. Math tutors, fitness coaches, coffee roasters, or SaaS founders'
                  : isYouTubeMode
                  ? 'e.g. Tech reviewers, fitness creators, coding tutors, or podcasts'
                  : isInstagramMode
                  ? 'e.g. Fitness coaches, skincare creators, or tech reviewers in Dubai'
                  : 'e.g. Independent specialty coffee roasters in Portland and Seattle'
              }
              maxLength={300}
              className="w-full h-10 pl-9 pr-3 text-sm text-[#141517] bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white transition-colors"
            />
          </div>
        </div>

        <div className="w-full lg:w-72 shrink-0 space-y-1.5">
          <label
            htmlFor="discovery-search-engine"
            className="block text-xs font-medium text-zinc-700"
          >
            Discovery engine
          </label>
          <div className="relative">
            {isAllMode ? (
              <Layers
                className="w-4 h-4 text-[#0F766E] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
            ) : isYouTubeMode ? (
              <Youtube
                className="w-4 h-4 text-red-600 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
            ) : isInstagramMode ? (
              <Instagram
                className="w-4 h-4 text-pink-600 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
            ) : (
              <Globe
                className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
            )}
            <select
              id="discovery-search-engine"
              value={searchProvider}
              onChange={(e) => onChangeSearchProvider(e.target.value as SearchProvider)}
              className="w-full h-10 pl-9 pr-3 text-sm font-medium text-[#141517] bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E]"
            >
              <option value="all">All Channels (YT + IG + FB + Web)</option>
              <option value="web_only">Web Search Only (All Web Engines)</option>
              <option value="exa">Exa Web Search</option>
              <option value="firecrawl">Firecrawl Search &amp; Scrape</option>
              <option value="both">Tavily + Gemini Search</option>
              <option value="tavily">Tavily Web Search</option>
              <option value="gemini_search">Gemini Web Search</option>
              <option value="youtube">YouTube Channels (Free)</option>
              <option value="instagram">Instagram Influencers (Free)</option>
            </select>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onOpenAddProspect}
            className="h-10 px-4 text-sm font-medium text-[#141517] bg-white border border-[#D6D3CB] hover:bg-[#FAF9F5] rounded-lg transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <UserPlus className="w-4 h-4 text-zinc-500" aria-hidden="true" />
            Add Lead
          </button>

          <button
            type="button"
            onClick={onRunDiscovery}
            disabled={isDiscovering || !targetAudience.trim()}
            className="h-10 px-5 text-sm font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            {isDiscovering && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            <span>
              {isDiscovering
                ? isAllMode
                  ? 'Searching All Channels...'
                  : isYouTubeMode
                  ? 'Searching YouTube...'
                  : isInstagramMode
                  ? 'Searching Instagram...'
                  : 'Searching web...'
                : isAllMode
                ? 'Find All Prospects'
                : isYouTubeMode
                ? 'Find YouTube Channels'
                : isInstagramMode
                ? 'Find IG Influencers'
                : 'Find Customers'}
            </span>
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs text-zinc-600">
        <label className="inline-flex items-center gap-2 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={autoDraft}
            onChange={(e) => onChangeAutoDraft(e.target.checked)}
            className="w-4 h-4 rounded border-zinc-300 text-[#0F766E] focus:ring-[#0F766E]"
          />
          <span>Automatically draft personalized outreach emails &amp; IG DMs for new prospects</span>
        </label>

        <div className="flex items-center gap-3">
          {discoveryProgress ? (
            <span className="font-medium text-[#0F766E]">{discoveryProgress}</span>
          ) : (
            <span className="text-zinc-500">
              {isAllMode
                ? activeAllChannelsList.join(' + ')
                : searchProvider === 'web_only'
                ? 'Web Search Only: Exa + Firecrawl + Tavily + Gemini (Email outreach)'
                : searchProvider === 'exa'
                ? exaConfigured
                  ? 'Exa semantic web search connected'
                  : 'Add EXA_API_KEY in Settings > Secrets to enable Exa'
                : searchProvider === 'firecrawl'
                ? firecrawlConfigured
                  ? 'Firecrawl search & markdown page scrape connected'
                  : 'Add FIRECRAWL_API_KEY in Settings > Secrets to enable Firecrawl'
                : isYouTubeMode
                ? 'Live free YouTube channel search + /about contact scan'
                : isInstagramMode
                ? 'Free Google & web creator search + Linktree/bio email scan'
                : searchProvider === 'both'
                ? tavilyConfigured
                  ? 'Dual engine: Tavily Web Search + Gemini Web & URL Context'
                  : 'Using Gemini Web Search (add TAVILY_API_KEY in Secrets to combine both)'
                : searchProvider === 'tavily'
                ? tavilyConfigured
                  ? 'Tavily Search connected (1,000 free searches/mo)'
                  : 'Requires TAVILY_API_KEY in Secrets (free tier), or switch to Gemini Web Search'
                : 'Free built-in Google Search grounding on Gemini'}
            </span>
          )}

          {sources.length > 0 && (
            <button
              type="button"
              onClick={() => setShowSources((v) => !v)}
              className="text-xs font-medium text-zinc-700 hover:text-[#0F766E] underline underline-offset-2 whitespace-nowrap shrink-0"
            >
              {showSources ? 'Hide sources' : `Sources (${sources.length})`}
            </button>
          )}
        </div>
      </div>

      {showSources && sources.length > 0 && (
        <div className="border-t border-[#E2DFD7] pt-3 grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
          {sources.map((src) => {
            const safeSrcHref = toSafeExternalHref(src.uri);
            const engineLabel =
              src.engine === 'youtube'
                ? 'YouTube'
                : src.engine === 'instagram'
                ? 'Instagram'
                : src.engine === 'facebook'
                ? 'Facebook'
                : src.engine === 'exa'
                ? 'Exa'
                : src.engine === 'firecrawl'
                ? 'Firecrawl'
                : src.engine === 'gemini_search'
                ? 'Google Search'
                : src.engine === 'gemini_url_context'
                ? 'Gemini Scan'
                : 'Tavily';
            if (!safeSrcHref) {
              return (
                <div
                  key={`${src.engine}-${src.uri}`}
                  className="flex items-center justify-between gap-2 px-3 py-2 bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg text-zinc-700 truncate"
                >
                  <span className="truncate font-medium">{src.title || src.uri}</span>
                  <span className="text-[11px] text-zinc-500 shrink-0">{engineLabel}</span>
                </div>
              );
            }
            return (
              <a
                key={`${src.engine}-${src.uri}`}
                href={safeSrcHref}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-between gap-2 px-3 py-2 bg-[#FAF9F5] hover:bg-[#EFECE4] border border-[#E2DFD7] rounded-lg text-zinc-700 truncate"
              >
                <span className="truncate font-medium">{src.title || src.uri}</span>
                <span className="inline-flex items-center gap-1 text-[11px] text-zinc-500 shrink-0">
                  <span>{engineLabel}</span>
                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                </span>
              </a>
            );
          })}
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 bg-red-50 border border-red-200 rounded-lg text-sm text-red-900"
        >
          <p className="leading-snug">{errorMsg}</p>
          <div className="flex items-center gap-2 shrink-0">
            {searchProvider === 'tavily' && errorMsg.toLowerCase().includes('tavily') && (
              <button
                type="button"
                onClick={() => {
                  onChangeSearchProvider('all');
                  onDismissError();
                }}
                className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] rounded-md whitespace-nowrap shrink-0"
              >
                Switch to All Channels
              </button>
            )}
            {searchProvider === 'gemini_search' && tavilyConfigured && (
              <button
                type="button"
                onClick={() => {
                  onChangeSearchProvider('all');
                  onDismissError();
                }}
                className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] rounded-md whitespace-nowrap shrink-0"
              >
                Switch to All Channels
              </button>
            )}
            <button
              type="button"
              onClick={onDismissError}
              className="px-2.5 py-1.5 text-xs font-medium text-red-800 hover:bg-red-100 rounded-md whitespace-nowrap shrink-0"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
