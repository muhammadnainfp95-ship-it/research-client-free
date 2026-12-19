import { useEffect, useState, type FormEvent } from 'react';
import type { Campaign, SearchProvider } from '../types/agent.ts';
import { DEFAULT_YOUTUBE_COMMENT_STYLE } from '../utils/youtubeHelpers.ts';

interface CampaignSetupViewProps {
  campaign: Campaign;
  tavilyConfigured: boolean;
  exaConfigured?: boolean;
  firecrawlConfigured?: boolean;
  geminiConfigured: boolean;
  onSaveCampaign: (updated: Campaign) => Promise<void>;
}

export function CampaignSetupView({
  campaign,
  tavilyConfigured,
  exaConfigured = false,
  firecrawlConfigured = false,
  geminiConfigured,
  onSaveCampaign,
}: CampaignSetupViewProps) {
  const [name, setName] = useState(campaign.name);
  const [targetAudience, setTargetAudience] = useState(campaign.targetAudience);
  const [offerSummary, setOfferSummary] = useState(campaign.offerSummary);
  const [youtubeCommentStyle, setYoutubeCommentStyle] = useState(
    campaign.youtubeCommentStyle || DEFAULT_YOUTUBE_COMMENT_STYLE
  );
  const [senderName, setSenderName] = useState(campaign.senderName);
  const [searchProvider, setSearchProvider] = useState<SearchProvider>(campaign.searchProvider);
  const [autoDraft, setAutoDraft] = useState(campaign.autoDraft);
  const [isSaving, setIsSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [noticeIsError, setNoticeIsError] = useState(false);

  useEffect(() => {
    setName(campaign.name);
    setTargetAudience(campaign.targetAudience);
    setOfferSummary(campaign.offerSummary);
    setYoutubeCommentStyle(campaign.youtubeCommentStyle || DEFAULT_YOUTUBE_COMMENT_STYLE);
    setSenderName(campaign.senderName);
    setSearchProvider(campaign.searchProvider);
    setAutoDraft(campaign.autoDraft);
    setNotice('');
    setNoticeIsError(false);
  }, [campaign]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !targetAudience.trim() || !offerSummary.trim() || !senderName.trim()) {
      setNotice('All campaign fields are required.');
      setNoticeIsError(true);
      return;
    }
    setIsSaving(true);
    setNotice('');
    setNoticeIsError(false);
    try {
      await onSaveCampaign({
        ...campaign,
        name: name.trim(),
        targetAudience: targetAudience.trim(),
        offerSummary: offerSummary.trim(),
        youtubeCommentStyle: youtubeCommentStyle.trim() || DEFAULT_YOUTUBE_COMMENT_STYLE,
        senderName: senderName.trim(),
        searchProvider,
        autoDraft,
      });
      setNotice('Campaign settings saved.');
      setNoticeIsError(false);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to save settings.');
      setNoticeIsError(true);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="lg:col-span-2 bg-white border border-[#E2DFD7] rounded-xl p-6 space-y-5"
      >
        <div>
          <h2 className="font-display text-base font-semibold text-[#141517]">
            Campaign Strategy &amp; Agent Prompt
          </h2>
          <p className="text-xs text-zinc-600 mt-0.5">
            Define who your agent searches for and how it pitches your offer in outreach emails.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label htmlFor="setup-camp-name" className="block text-xs font-medium text-zinc-700">
              Campaign name
            </label>
            <input
              id="setup-camp-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={120}
              className="w-full h-10 px-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="setup-sender-name" className="block text-xs font-medium text-zinc-700">
              Sender sign-off name
            </label>
            <input
              id="setup-sender-name"
              type="text"
              value={senderName}
              onChange={(e) => setSenderName(e.target.value)}
              maxLength={100}
              className="w-full h-10 px-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="setup-target" className="block text-xs font-medium text-zinc-700">
            Target customer profile (ICP)
          </label>
          <input
            id="setup-target"
            type="text"
            value={targetAudience}
            onChange={(e) => setTargetAudience(e.target.value)}
            maxLength={300}
            className="w-full h-10 px-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white"
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="setup-offer" className="block text-xs font-medium text-zinc-700">
            Offer / value proposition
          </label>
          <textarea
            id="setup-offer"
            rows={4}
            value={offerSummary}
            onChange={(e) => setOfferSummary(e.target.value)}
            maxLength={800}
            className="w-full p-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white leading-relaxed"
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="setup-yt-style" className="block text-xs font-medium text-zinc-700">
              YouTube Comment Style &amp; Custom Template
            </label>
            <button
              type="button"
              onClick={() => setYoutubeCommentStyle(DEFAULT_YOUTUBE_COMMENT_STYLE)}
              className="text-[11px] font-medium text-[#0F766E] hover:underline"
            >
              Reset default
            </button>
          </div>
          <textarea
            id="setup-yt-style"
            rows={3}
            value={youtubeCommentStyle}
            onChange={(e) => setYoutubeCommentStyle(e.target.value)}
            placeholder="Describe how Gemini writes comments, or write an exact template with {name}, {company}, {channel}, {video}, {sender}, {offer}"
            maxLength={500}
            className="w-full p-3 text-xs sm:text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white leading-relaxed"
          />
          <p className="text-[11px] text-zinc-500 leading-relaxed">
            Use freeform tone/angle instructions for AI generation, or insert template placeholders (
            <span className="font-mono">{'{name}'}</span>,{' '}
            <span className="font-mono">{'{company}'}</span>,{' '}
            <span className="font-mono">{'{channel}'}</span>,{' '}
            <span className="font-mono">{'{video}'}</span>,{' '}
            <span className="font-mono">{'{sender}'}</span>,{' '}
            <span className="font-mono">{'{offer}'}</span>) for exact deterministic comments across manual and Autopilot outreach.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
          <div className="space-y-1.5">
            <label htmlFor="setup-engine" className="block text-xs font-medium text-zinc-700">
              Default search engine
            </label>
            <select
              id="setup-engine"
              value={searchProvider}
              onChange={(e) => setSearchProvider(e.target.value as SearchProvider)}
              className="w-full h-10 px-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E]"
            >
              <option value="all">All Channels (Web + YouTube)</option>
              <option value="web_only">Web Search Only (All Web Engines)</option>
              <option value="exa">Exa Web Search</option>
              <option value="firecrawl">Firecrawl Search &amp; Scrape</option>
              <option value="both">Tavily + Gemini Web Search</option>
              <option value="tavily">Tavily Web Search (Free tier)</option>
              <option value="gemini_search">Gemini Web Search (Free built-in)</option>
              <option value="youtube">YouTube Channels (Free)</option>
            </select>
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-zinc-700 cursor-pointer pt-4">
            <input
              type="checkbox"
              checked={autoDraft}
              onChange={(e) => setAutoDraft(e.target.checked)}
              className="w-4 h-4 rounded border-zinc-300 text-[#0F766E] focus:ring-[#0F766E]"
            />
            <span>Auto-draft personalized emails &amp; YT comments on discovery</span>
          </label>
        </div>

        <div className="flex items-center justify-between gap-4 pt-2 border-t border-[#E2DFD7]">
          <span className={`text-xs font-medium ${noticeIsError ? 'text-red-700' : 'text-[#0F766E]'}`}>
            {notice}
          </span>
          <button
            type="submit"
            disabled={isSaving}
            className="h-10 px-5 text-sm font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            {isSaving ? 'Saving...' : 'Save Settings'}
          </button>
        </div>
      </form>

      <div className="space-y-4 h-fit">
        <div className="bg-white border border-[#E2DFD7] rounded-xl p-6 space-y-4">
          <h3 className="font-display text-sm font-semibold text-[#141517]">
            Search &amp; AI Stack Configuration
          </h3>
          <div className="divide-y divide-[#E2DFD7] text-xs">
            <div className="py-3 flex items-center justify-between gap-2">
              <div>
                <p className="font-medium text-[#141517]">Exa Web Search</p>
                <p className="text-zinc-500">Semantic web &amp; contact search (EXA_API_KEY)</p>
              </div>
              <span className={exaConfigured ? 'font-medium text-emerald-700' : 'text-amber-700'}>
                {exaConfigured ? 'Configured' : 'Add Secret'}
              </span>
            </div>
            <div className="py-3 flex items-center justify-between gap-2">
              <div>
                <p className="font-medium text-[#141517]">Firecrawl Search &amp; Scrape</p>
                <p className="text-zinc-500">Web search &amp; markdown scraping (FIRECRAWL_API_KEY)</p>
              </div>
              <span
                className={firecrawlConfigured ? 'font-medium text-emerald-700' : 'text-amber-700'}
              >
                {firecrawlConfigured ? 'Configured' : 'Add Secret'}
              </span>
            </div>
            <div className="py-3 flex items-center justify-between gap-2">
              <div>
                <p className="font-medium text-[#141517]">Tavily Web Search</p>
                <p className="text-zinc-500">1,000 free searches / month</p>
              </div>
              <span className={tavilyConfigured ? 'font-medium text-emerald-700' : 'text-amber-700'}>
                {tavilyConfigured ? 'Configured' : 'Add Secret'}
              </span>
            </div>
            <div className="py-3 flex items-center justify-between gap-2">
              <div>
                <p className="font-medium text-[#141517]">Gemini Keyword &amp; Drafting AI</p>
                <p className="text-zinc-500">Gemini 4 Hydrogen + Google Search</p>
              </div>
              <span className={geminiConfigured ? 'font-medium text-emerald-700' : 'text-amber-700'}>
                {geminiConfigured ? 'Ready' : 'Add Secret'}
              </span>
            </div>
            <div className="py-3 flex items-center justify-between gap-2">
              <div>
                <p className="font-medium text-[#141517]">Gmail &amp; YouTube Outreach</p>
                <p className="text-zinc-500">Direct Gmail email send &amp; YouTube Data API comments</p>
              </div>
              <span className="font-medium text-zinc-700">Free</span>
            </div>
          </div>
          {(!exaConfigured || !firecrawlConfigured || !tavilyConfigured || !geminiConfigured) && (
            <p className="text-xs text-zinc-600 leading-relaxed bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg p-3">
              To activate your keys, add{' '}
              <span className="font-mono">GEMINI_API_KEY</span>,{' '}
              <span className="font-mono">EXA_API_KEY</span>,{' '}
              <span className="font-mono">FIRECRAWL_API_KEY</span>, or{' '}
              <span className="font-mono">TAVILY_API_KEY</span> in{' '}
              <span className="font-medium">Settings &gt; Secrets</span>.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
