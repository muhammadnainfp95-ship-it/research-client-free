import { ExternalLink, Mail, Search, Sparkles } from 'lucide-react';
import type { Prospect } from '../types/agent.ts';
import { getSendableEmailProspects, isValidEmail, toSafeExternalHref } from '../utils/outreachLogic.ts';
import {
  extractYouTubeChannelFromProspect,
  extractYouTubeHandle,
  filterSendableYouTubeProspects,
} from '../utils/youtubeHelpers.ts';

interface ProspectTableProps {
  prospects: Prospect[];
  selectedIds: string[];
  activeProspectId: string | null;
  searchQuery: string;
  onChangeSearchQuery: (q: string) => void;
  statusFilter: string;
  onChangeStatusFilter: (status: string) => void;
  onToggleSelect: (id: string) => void;
  onToggleSelectAll: () => void;
  onSelectProspect: (id: string) => void;
  onBatchFindEmails?: () => void;
  onBatchDraft: () => void;
  onBatchSend: () => void;
  onBatchSendAllReady?: () => void;
  onLoadSampleLeads: () => void;
  isLoading: boolean;
  isDraftingBatch: boolean;
  isFindingEmailsBatch?: boolean;
  isSplitOpen?: boolean;
  showStatusTabs?: boolean;
  campaignReadyEmailCount?: number;
  campaignReadyYouTubeCount?: number;
  emptyTitle?: string;
  emptyDescription?: string;
}

const STATUS_LABELS: Record<Prospect['status'], string> = {
  discovered: 'Discovered',
  drafted: 'Draft ready',
  queued: 'Queued',
  sent: 'Sent',
  replied: 'Replied',
  bounced: 'Bounced',
  archived: 'Archived',
};

const STATUS_TEXT_CLASS: Record<Prospect['status'], string> = {
  discovered: 'text-zinc-600',
  drafted: 'text-amber-700',
  queued: 'text-[#0F766E]',
  sent: 'text-emerald-700',
  replied: 'text-emerald-800 font-semibold',
  bounced: 'text-red-700',
  archived: 'text-zinc-400',
};

export function ProspectTable({
  prospects,
  selectedIds,
  activeProspectId,
  searchQuery,
  onChangeSearchQuery,
  statusFilter,
  onChangeStatusFilter,
  onToggleSelect,
  onToggleSelectAll,
  onSelectProspect,
  onBatchFindEmails,
  onBatchDraft,
  onBatchSend,
  onBatchSendAllReady,
  onLoadSampleLeads,
  isLoading,
  isDraftingBatch,
  isFindingEmailsBatch = false,
  isSplitOpen = false,
  showStatusTabs = true,
  campaignReadyEmailCount,
  campaignReadyYouTubeCount,
  emptyTitle = 'No prospects in this view yet',
  emptyDescription = 'Run the customer discovery agent above to search the web for matching businesses, or load sample leads to test the workflow.',
}: ProspectTableProps) {
  const allSelected =
    prospects.length > 0 && prospects.every((p) => selectedIds.includes(p.id));

  const selectedProspects = prospects.filter((p) => selectedIds.includes(p.id));
  const selectedMissingEmailCount = selectedProspects.filter((p) => !isValidEmail(p.email)).length;
  const sendableSelectedCount = getSendableEmailProspects(selectedProspects).length;
  const sendableAllCount =
    campaignReadyEmailCount ?? getSendableEmailProspects(prospects).length;
  const ytReadyAllCount =
    campaignReadyYouTubeCount ?? filterSendableYouTubeProspects(prospects).length;
  const ytReadySelectedCount = filterSendableYouTubeProspects(selectedProspects).length;
  const combinedReadyAllCount = sendableAllCount + ytReadyAllCount;
  const combinedReadySelectedCount = sendableSelectedCount + ytReadySelectedCount;

  const filterOptions = [
    { id: 'all', label: 'All' },
    { id: 'discovered', label: 'Discovered' },
    { id: 'drafted', label: 'Draft ready' },
    { id: 'youtube', label: 'YouTube' },
    { id: 'sent', label: 'Sent' },
    { id: 'replied', label: 'Replied' },
  ];

  return (
    <div className="bg-white border border-[#E2DFD7] rounded-xl overflow-hidden">
      <div className="p-4 border-b border-[#E2DFD7] flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-full sm:w-64">
            <Search
              className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onChangeSearchQuery(e.target.value)}
              placeholder="Filter companies or emails..."
              aria-label="Filter prospects"
              className="w-full h-9 pl-9 pr-3 text-sm text-[#141517] bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white"
            />
          </div>

          {showStatusTabs && (
            <div
              className="flex flex-wrap items-center gap-1 p-1 bg-[#F5F4EF] border border-[#E2DFD7] rounded-lg max-w-full"
              role="tablist"
              aria-label="Filter prospects by status"
            >
              {filterOptions.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={statusFilter === tab.id}
                  onClick={() => onChangeStatusFilter(tab.id)}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    statusFilter === tab.id
                      ? 'bg-white text-[#141517] shadow-sm border border-[#E2DFD7]'
                      : 'text-zinc-600 hover:text-[#141517]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onBatchSendAllReady && combinedReadyAllCount > 0 && selectedProspects.length === 0 && (
            <button
              type="button"
              onClick={onBatchSendAllReady}
              className="h-9 px-3.5 text-xs font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Mail className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {sendableAllCount > 0 && ytReadyAllCount > 0
                  ? `Send All Ready (${sendableAllCount}E · ${ytReadyAllCount}YT)`
                  : sendableAllCount > 0
                  ? `Send All Ready (${sendableAllCount})`
                  : `Post All YT Ready (${ytReadyAllCount})`}
              </span>
            </button>
          )}

          {selectedProspects.length > 0 && (
            <>
              <span className="font-mono text-xs text-zinc-600 tabular-nums mr-1">
                {selectedProspects.length} selected
              </span>
              {onBatchFindEmails && selectedMissingEmailCount > 0 && (
                <button
                  type="button"
                  onClick={onBatchFindEmails}
                  disabled={isFindingEmailsBatch || isDraftingBatch}
                  className="h-9 px-3 text-xs font-medium text-[#0F766E] bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
                >
                  <Search className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {isFindingEmailsBatch
                      ? 'Finding emails...'
                      : `Find Emails (${selectedMissingEmailCount})`}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={onBatchDraft}
                disabled={isDraftingBatch || isFindingEmailsBatch}
                className="h-9 px-3 text-xs font-medium text-[#141517] bg-[#F5F4EF] hover:bg-[#EAE7DF] border border-[#D6D3CB] rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5 text-[#0F766E]" aria-hidden="true" />
                <span>{isDraftingBatch ? 'Drafting...' : 'Draft Emails'}</span>
              </button>
              <button
                type="button"
                onClick={onBatchSend}
                disabled={combinedReadySelectedCount === 0}
                className="h-9 px-3.5 text-xs font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Mail className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  {sendableSelectedCount > 0 && ytReadySelectedCount > 0
                    ? `Send Selected (${sendableSelectedCount}E · ${ytReadySelectedCount}YT)`
                    : sendableSelectedCount > 0
                    ? `Send Selected (${sendableSelectedCount})`
                    : `Post YT Selected (${ytReadySelectedCount})`}
                </span>
              </button>
            </>
          )}
        </div>
      </div>

      {isLoading ? (
        <div className="divide-y divide-[#E2DFD7]" aria-busy="true" aria-label="Loading prospects">
          {[1, 2, 3, 4].map((row) => (
            <div key={row} className="h-12 px-4 flex items-center gap-4 animate-pulse">
              <div className="w-4 h-4 bg-[#EAE7DF] rounded" />
              <div className="h-3.5 w-40 bg-[#EAE7DF] rounded" />
              <div className="h-3.5 w-48 bg-[#F5F4EF] rounded" />
              <div className="h-3.5 w-24 bg-[#F5F4EF] rounded ml-auto" />
            </div>
          ))}
        </div>
      ) : prospects.length === 0 ? (
        <div className="py-14 px-6 text-center space-y-3">
          <h3 className="font-display text-base font-semibold text-[#141517]">{emptyTitle}</h3>
          <p className="text-sm text-zinc-600 max-w-md mx-auto">{emptyDescription}</p>
          <div className="pt-2">
            <button
              type="button"
              onClick={onLoadSampleLeads}
              className="px-4 py-2 text-sm font-medium text-[#141517] bg-[#F5F4EF] hover:bg-[#EAE7DF] border border-[#D6D3CB] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Load Sample Leads
            </button>
          </div>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className={`w-full text-left border-collapse ${isSplitOpen ? 'table-fixed' : ''}`}>
            <thead>
              <tr className="bg-[#FAF9F5] border-b border-[#E2DFD7] text-xs font-medium text-zinc-500">
                <th className={`w-10 py-2.5 ${isSplitOpen ? 'px-2.5' : 'px-4'}`}>
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={onToggleSelectAll}
                    aria-label="Select all visible prospects"
                    className="w-4 h-4 rounded border-zinc-300 text-[#0F766E] focus:ring-[#0F766E]"
                  />
                </th>
                <th className={`py-2.5 px-2.5 ${isSplitOpen ? 'w-[30%]' : ''}`}>Company</th>
                <th className={`py-2.5 px-2.5 ${isSplitOpen ? 'w-[34%]' : ''}`}>Contact & Email</th>
                {!isSplitOpen && (
                  <th className="py-2.5 px-3 hidden md:table-cell">Match Reason</th>
                )}
                <th className={`py-2.5 px-2.5 ${isSplitOpen ? 'w-[84px]' : ''}`}>Status</th>
                <th className={`py-2.5 ${isSplitOpen ? 'px-2.5 w-[96px]' : 'px-4'} text-right`}>
                  Action
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2DFD7] text-sm">
              {prospects.map((p) => {
                const isSelected = selectedIds.includes(p.id);
                const isActive = activeProspectId === p.id;
                const emailOk = isValidEmail(p.email);
                return (
                  <tr
                    key={p.id}
                    className={`h-12 transition-colors ${
                      isActive ? 'bg-teal-50/60' : 'hover:bg-[#FAF9F5]'
                    }`}
                  >
                    <td className={`py-2.5 ${isSplitOpen ? 'px-2.5' : 'px-4'}`}>
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => onToggleSelect(p.id)}
                        aria-label={`Select ${p.companyName}`}
                        className="w-4 h-4 rounded border-zinc-300 text-[#0F766E] focus:ring-[#0F766E]"
                      />
                    </td>
                    <td className="py-2.5 px-2.5 max-w-[220px]">
                      <button
                        type="button"
                        onClick={() => onSelectProspect(p.id)}
                        className="text-left group block w-full min-w-0"
                      >
                        <div className="font-medium text-[#141517] group-hover:text-[#0F766E] truncate">
                          {p.companyName}
                        </div>
                        <div className="text-xs text-zinc-500 truncate flex items-center gap-1.5">
                          <span className="truncate">{p.location || 'Web prospect'}</span>
                          <span aria-hidden="true">·</span>
                          <span className="shrink-0">
                            {p.sourceEngine === 'youtube'
                              ? 'YouTube'
                              : p.sourceEngine === 'exa'
                              ? 'Exa'
                              : p.sourceEngine === 'firecrawl'
                              ? 'Firecrawl'
                              : p.sourceEngine === 'gemini_tavily'
                              ? 'Tavily + Gemini'
                              : p.sourceEngine === 'tavily'
                              ? 'Tavily'
                              : p.sourceEngine === 'gemini_search'
                              ? 'Google Search'
                              : 'Web'}
                          </span>
                        </div>
                      </button>
                    </td>
                    <td className="py-2.5 px-2.5 max-w-[240px]">
                      <div className="text-[#141517] truncate">
                        {p.contactName || 'Team / General'}
                        {p.contactRole ? ` · ${p.contactRole}` : ''}
                      </div>
                      <div
                        className={`text-xs font-mono ${
                          isSplitOpen ? 'space-y-0.5' : 'flex items-center gap-2 truncate'
                        }`}
                      >
                        {(() => {
                          const ytChannelUrl = extractYouTubeChannelFromProspect(p);
                          const ytHandle =
                            p.youtubeHandle || extractYouTubeHandle(ytChannelUrl);
                          return (
                            <>
                              <div
                                className={
                                  emailOk ? 'text-zinc-600 truncate' : 'text-amber-700 truncate'
                                }
                              >
                                {p.email ||
                                  (ytHandle
                                    ? 'No email'
                                    : 'No email found yet')}
                              </div>
                              {ytHandle && (
                                <div
                                  className={`truncate ${
                                    p.youtubeStatus === 'commented'
                                      ? 'text-emerald-700'
                                      : 'text-red-600'
                                  }`}
                                >
                                  yt:{ytHandle}
                                  {p.youtubeStatus === 'commented' ? ' ✓' : ''}
                                </div>
                              )}
                            </>
                          );
                        })()}
                      </div>
                    </td>
                    {!isSplitOpen && (
                      <td className="py-2.5 px-3 max-w-[280px] hidden md:table-cell">
                        <p className="text-xs text-zinc-600 line-clamp-2">{p.fitReason}</p>
                      </td>
                    )}
                    <td className="py-2.5 px-2.5 whitespace-nowrap">
                      <span className={`text-xs font-medium ${STATUS_TEXT_CLASS[p.status]}`}>
                        {STATUS_LABELS[p.status]}
                      </span>
                    </td>
                    <td
                      className={`py-2.5 ${isSplitOpen ? 'px-2.5' : 'px-4'} text-right whitespace-nowrap`}
                    >
                      <div className="inline-flex items-center justify-end gap-1">
                        {(() => {
                          const safeWebsiteHref = toSafeExternalHref(p.website);
                          if (!safeWebsiteHref) return null;
                          return (
                            <a
                              href={safeWebsiteHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={`Visit ${p.companyName} website`}
                              className="p-1 text-zinc-400 hover:text-[#141517] rounded-md"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          );
                        })()}
                        <button
                          type="button"
                          onClick={() => onSelectProspect(p.id)}
                          className="px-2.5 py-1 text-xs font-medium text-[#0F766E] hover:bg-teal-50 rounded-md transition-colors whitespace-nowrap shrink-0"
                        >
                          {p.status === 'discovered' ? 'Draft' : 'Inspect'}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
