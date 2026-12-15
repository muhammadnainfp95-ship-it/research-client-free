import { useEffect, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import type { SearchProvider } from '../types/agent.ts';
import { DEFAULT_AUTOMATION_OFFER } from '../utils/outreachLogic.ts';

interface CampaignModalProps {
  open: boolean;
  onClose: () => void;
  onCreate: (input: {
    name: string;
    targetAudience: string;
    offerSummary: string;
    senderName: string;
    searchProvider: SearchProvider;
    autoDraft: boolean;
  }) => Promise<void>;
}

export function CampaignModal({ open, onClose, onCreate }: CampaignModalProps) {
  const [name, setName] = useState('');
  const [targetAudience, setTargetAudience] = useState('');
  const [offerSummary, setOfferSummary] = useState(DEFAULT_AUTOMATION_OFFER);
  const [senderName, setSenderName] = useState('');
  const [searchProvider, setSearchProvider] = useState<SearchProvider>('all');
  const [autoDraft, setAutoDraft] = useState(true);
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName('');
    setTargetAudience('');
    setOfferSummary(DEFAULT_AUTOMATION_OFFER);
    setSenderName('');
    setSearchProvider('all');
    setAutoDraft(true);
    setError('');
  }, [open]);

  useEffect(() => {
    if (!open || isSubmitting) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, isSubmitting, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !targetAudience.trim() || !offerSummary.trim() || !senderName.trim()) {
      setError('Please complete all required campaign fields before creating.');
      return;
    }
    setError('');
    setIsSubmitting(true);
    try {
      await onCreate({
        name: name.trim(),
        targetAudience: targetAudience.trim(),
        offerSummary: offerSummary.trim(),
        senderName: senderName.trim(),
        searchProvider,
        autoDraft,
      });
      setName('');
      setTargetAudience('');
      setOfferSummary(DEFAULT_AUTOMATION_OFFER);
      setSenderName('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create campaign');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#141517]/55 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-campaign-title"
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="bg-white border border-[#E2DFD7] rounded-xl max-w-lg w-full p-6 space-y-4 shadow-xl"
      >
        <div className="flex items-center justify-between gap-4">
          <h2 id="new-campaign-title" className="font-display text-lg font-semibold text-[#141517]">
            New Outreach Campaign
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close new campaign modal"
            className="p-1.5 text-zinc-400 hover:text-[#141517] rounded-md"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-1">
          <label htmlFor="new-camp-name" className="block text-xs font-medium text-zinc-700">
            Campaign name
          </label>
          <input
            id="new-camp-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Boutique Dental Clinics — Texas"
            maxLength={120}
            className="w-full h-9 px-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="new-camp-icp" className="block text-xs font-medium text-zinc-700">
            Target customer profile
          </label>
          <input
            id="new-camp-icp"
            type="text"
            value={targetAudience}
            onChange={(e) => setTargetAudience(e.target.value)}
            placeholder="e.g. Boutique clinics or agencies handling bookings, DMs, and emails manually"
            maxLength={300}
            className="w-full h-9 px-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="new-camp-offer" className="block text-xs font-medium text-zinc-700">
            Your offer / pitch
          </label>
          <textarea
            id="new-camp-offer"
            rows={3}
            value={offerSummary}
            onChange={(e) => setOfferSummary(e.target.value)}
            placeholder="Describe how you automate their messaging, emailing, and systems..."
            maxLength={800}
            className="w-full p-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="new-camp-sender" className="block text-xs font-medium text-zinc-700">
              Sender sign-off name
            </label>
            <input
              id="new-camp-sender"
              type="text"
              value={senderName}
              onChange={(e) => setSenderName(e.target.value)}
              placeholder="e.g. Alex Rivera"
              maxLength={100}
              className="w-full h-9 px-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="new-camp-engine" className="block text-xs font-medium text-zinc-700">
              Web search engine
            </label>
            <select
              id="new-camp-engine"
              value={searchProvider}
              onChange={(e) => setSearchProvider(e.target.value as SearchProvider)}
              className="w-full h-9 px-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E]"
            >
              <option value="all">All Channels (YT + IG + FB + Web)</option>
              <option value="web_only">Web Search Only (All Web Engines)</option>
              <option value="exa">Exa Web Search</option>
              <option value="firecrawl">Firecrawl Search &amp; Scrape</option>
              <option value="both">Tavily + Gemini Web Search</option>
              <option value="tavily">Tavily Web Search</option>
              <option value="gemini_search">Gemini Web Search</option>
              <option value="youtube">YouTube Channels (Free)</option>
              <option value="instagram">Instagram Influencers (Free)</option>
            </select>
          </div>
        </div>

        <label className="inline-flex items-center gap-2 text-xs text-zinc-600 cursor-pointer">
          <input
            type="checkbox"
            checked={autoDraft}
            onChange={(e) => setAutoDraft(e.target.checked)}
            className="w-4 h-4 rounded border-zinc-300 text-[#0F766E] focus:ring-[#0F766E]"
          />
          <span>Auto-draft personalized emails after discovery</span>
        </label>

        {error && (
          <p
            role="alert"
            className="text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg p-2.5"
          >
            {error}
          </p>
        )}

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-4 text-sm font-medium text-[#141517] bg-[#F5F4EF] hover:bg-[#EAE7DF] border border-[#D6D3CB] rounded-lg"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSubmitting}
            className="h-9 px-5 text-sm font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 rounded-lg"
          >
            {isSubmitting ? 'Creating...' : 'Create Campaign'}
          </button>
        </div>
      </form>
    </div>
  );
}
