import { useEffect, useState, type FormEvent } from 'react';
import {
  Check,
  Clock,
  Copy,
  ExternalLink,
  Loader2,
  Mail,
  MessageCircle,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import type { Campaign, FacebookPageSummary, OutreachLog, Prospect } from '../types/agent.ts';
import type { FacebookOAuthDiagnostics } from '../lib/facebookAuth.ts';
import {
  AUTOPILOT_LIMITS,
  formatRemainingDuration,
  getNextRunRemainingMs,
  normalizeAutopilotConfig,
} from '../utils/autopilotLogic.ts';
import {
  buildFacebookDmUrl,
  extractFacebookHandleFromProspect,
  isValidPsid,
} from '../utils/facebookHelpers.ts';

interface AutopilotViewProps {
  campaign: Campaign;
  geminiConfigured: boolean;
  hasGmailToken: boolean;
  isRestoringGmail?: boolean;
  senderEmail: string;
  readyEmailCount: number;
  facebookConnected?: boolean;
  facebookUserName?: string;
  facebookPages?: FacebookPageSummary[];
  selectedFacebookPageId?: string;
  readyFacebookProspects?: Prospect[];
  isConnectingFacebook?: boolean;
  isSyncingFacebook?: boolean;
  isSendingFacebookApi?: boolean;
  facebookDiagnostics?: FacebookOAuthDiagnostics | null;
  isCheckingFacebookDomain?: boolean;
  isSyncingFacebookDomain?: boolean;
  facebookDomainMessage?: string;
  isResearchingKeywords: boolean;
  isRunningCycle: boolean;
  autopilotStatusText: string;
  keywordRationale: string;
  logs: OutreachLog[];
  onResearchKeywords: (seedTopic: string, mixDiverse: boolean) => Promise<void>;
  onAddManualKeyword: (keyword: string) => Promise<void>;
  onRemoveKeyword: (keyword: string) => Promise<void>;
  onClearKeywords: () => Promise<void>;
  onExecuteKeywordNow: (keyword: string) => Promise<void>;
  onUpdateSchedule: (updates: {
    keywordIntervalMinutes: number;
    emailIntervalMinutes: number;
    emailsPerBatch: number;
    autoDraft: boolean;
  }) => Promise<void>;
  onRequestArmAutopilot: () => void;
  onPauseAutopilot: () => Promise<void>;
  onRunFullCycleNow: () => Promise<void>;
  onConnectGmail: () => void;
  onConnectFacebook?: () => void;
  onSelectFacebookPageId?: (pageId: string) => void;
  onSyncAndSendFacebook?: () => Promise<void>;
  onSendFacebookApi?: (prospect: Prospect, pageId: string, psid: string) => Promise<void>;
  onMarkFacebookSent?: (prospect: Prospect) => Promise<void>;
  onRefreshFacebookDiagnostics?: () => Promise<void>;
  onSyncFacebookDomain?: () => Promise<void>;
  onInspectProspect?: (prospectId: string) => void;
}

export function AutopilotView({
  campaign,
  geminiConfigured,
  hasGmailToken,
  isRestoringGmail = false,
  senderEmail,
  readyEmailCount,
  facebookConnected = false,
  facebookUserName = '',
  facebookPages = [],
  selectedFacebookPageId = '',
  readyFacebookProspects = [],
  isConnectingFacebook = false,
  isSyncingFacebook = false,
  isSendingFacebookApi = false,
  facebookDiagnostics = null,
  isCheckingFacebookDomain = false,
  isSyncingFacebookDomain = false,
  facebookDomainMessage = '',
  isResearchingKeywords,
  isRunningCycle,
  autopilotStatusText,
  keywordRationale,
  logs,
  onResearchKeywords,
  onAddManualKeyword,
  onRemoveKeyword,
  onClearKeywords,
  onExecuteKeywordNow,
  onUpdateSchedule,
  onRequestArmAutopilot,
  onPauseAutopilot,
  onRunFullCycleNow,
  onConnectGmail,
  onConnectFacebook,
  onSelectFacebookPageId,
  onSyncAndSendFacebook,
  onSendFacebookApi,
  onMarkFacebookSent,
  onRefreshFacebookDiagnostics,
  onSyncFacebookDomain,
  onInspectProspect,
}: AutopilotViewProps) {
  const cfg = normalizeAutopilotConfig(campaign);

  const [seedTopic, setSeedTopic] = useState('');
  const [mixDiverse, setMixDiverse] = useState(true);
  const [manualKeyword, setManualKeyword] = useState('');
  const [keywordInterval, setKeywordInterval] = useState(cfg.keywordIntervalMinutes);
  const [emailInterval, setEmailInterval] = useState(cfg.emailIntervalMinutes);
  const [emailsPerBatch, setEmailsPerBatch] = useState(cfg.emailsPerBatch);
  const [autoDraft, setAutoDraft] = useState(campaign.autoDraft);
  const [isSavingSchedule, setIsSavingSchedule] = useState(false);
  const [scheduleNotice, setScheduleNotice] = useState('');
  const [scheduleError, setScheduleError] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [copiedFbId, setCopiedFbId] = useState<string | null>(null);
  const [copiedMetaField, setCopiedMetaField] = useState<string | null>(null);

  const copyMetaValue = (field: string, value: string) => {
    if (!value || !navigator.clipboard) return;
    void navigator.clipboard.writeText(value).catch(() => {});
    setCopiedMetaField(field);
    window.setTimeout(() => setCopiedMetaField((prev) => (prev === field ? null : prev)), 1800);
  };

  const activeFbPageId = selectedFacebookPageId || facebookPages[0]?.id || '';
  const activeFbPage = facebookPages.find((p) => p.id === activeFbPageId);
  const psidReadyCount = readyFacebookProspects.filter((p) =>
    isValidPsid(p.facebookPsid ?? '')
  ).length;

  useEffect(() => {
    setKeywordInterval(cfg.keywordIntervalMinutes);
    setEmailInterval(cfg.emailIntervalMinutes);
    setEmailsPerBatch(cfg.emailsPerBatch);
    setAutoDraft(campaign.autoDraft);
  }, [
    campaign.id,
    campaign.autoDraft,
    cfg.keywordIntervalMinutes,
    cfg.emailIntervalMinutes,
    cfg.emailsPerBatch,
  ]);

  useEffect(() => {
    if (!cfg.autopilotEnabled) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [cfg.autopilotEnabled]);

  const keywordRemainingMs = cfg.autopilotEnabled
    ? getNextRunRemainingMs(cfg.lastKeywordAtIso, cfg.keywordIntervalMinutes, nowMs)
    : cfg.keywordIntervalMinutes * 60_000;
  const emailRemainingMs = cfg.autopilotEnabled
    ? getNextRunRemainingMs(cfg.lastEmailRunAtIso, cfg.emailIntervalMinutes, nowMs)
    : cfg.emailIntervalMinutes * 60_000;

  const handleResearchSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await onResearchKeywords(seedTopic.trim(), mixDiverse);
  };

  const handleManualAdd = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = manualKeyword.trim();
    if (trimmed.length < 2) return;
    setManualKeyword('');
    await onAddManualKeyword(trimmed);
  };

  const handleSaveScheduleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setIsSavingSchedule(true);
    setScheduleNotice('');
    setScheduleError('');
    try {
      await onUpdateSchedule({
        keywordIntervalMinutes: keywordInterval,
        emailIntervalMinutes: emailInterval,
        emailsPerBatch,
        autoDraft,
      });
      setScheduleNotice('Schedule cadence saved.');
    } catch (err) {
      setScheduleError(err instanceof Error ? err.message : 'Unable to save schedule.');
    } finally {
      setIsSavingSchedule(false);
    }
  };

  const recentAutoLogs = logs.slice(0, 6);

  return (
    <div className="space-y-6">
      {/* Autopilot Command Header */}
      <section
        aria-label="Autopilot command center"
        className="bg-white border border-[#E2DFD7] rounded-xl p-5 sm:p-6 space-y-5"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-start gap-2.5">
              <span
                className={`inline-block w-2 h-2 mt-2 rounded-full shrink-0 ${
                  cfg.autopilotEnabled ? 'bg-teal-600' : 'bg-zinc-300'
                }`}
                aria-hidden="true"
              />
              <h2 className="font-display text-lg font-semibold text-[#141517]">
                Autonomous Web, Facebook &amp; Email Scheduler
              </h2>
            </div>
            <p className="text-xs sm:text-sm text-zinc-600 max-w-2xl leading-relaxed">
              Autopilot runs in <span className="font-semibold text-[#141517]">Web Search + Facebook + Email</span> mode: Gemini rotates niches every {cfg.keywordIntervalMinutes}m across web engines and Facebook Pages, drafts outreach emails &amp; Messenger DMs, and dispatches scheduled Gmail &amp; Page API messages automatically.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => void onRunFullCycleNow()}
              disabled={isRunningCycle}
              className="h-10 px-4 text-xs sm:text-sm font-medium text-[#141517] bg-[#FAF9F5] hover:bg-[#EFECE4] border border-[#D6D3CB] rounded-lg transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              {isRunningCycle ? (
                <Loader2 className="w-4 h-4 animate-spin text-teal-700" aria-hidden="true" />
              ) : (
                <Zap className="w-4 h-4 text-teal-700" aria-hidden="true" />
              )}
              <span>{isRunningCycle ? 'Running Cycle...' : 'Run Full Cycle Now'}</span>
            </button>

            {cfg.autopilotEnabled ? (
              <button
                type="button"
                onClick={() => void onPauseAutopilot()}
                className="h-10 px-5 text-xs sm:text-sm font-semibold text-white bg-[#141517] hover:bg-zinc-800 rounded-lg transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
              >
                <Pause className="w-4 h-4" aria-hidden="true" />
                <span>Pause Autopilot</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onRequestArmAutopilot}
                className="h-10 px-5 text-xs sm:text-sm font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
              >
                <Play className="w-4 h-4" aria-hidden="true" />
                <span>Arm Autopilot</span>
              </button>
            )}
          </div>
        </div>

        {/* Cadence Telemetry Ledger */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-[#E2DFD7] border border-[#E2DFD7] rounded-lg overflow-hidden">
          <div className="bg-[#FAF9F5] p-4 space-y-1">
            <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              Autopilot State
            </p>
            <p
              className={`font-display text-base font-semibold ${
                cfg.autopilotEnabled ? 'text-teal-800' : 'text-zinc-700'
              }`}
            >
              {cfg.autopilotEnabled ? 'Armed & Scheduled' : 'Standby'}
            </p>
            <p className="text-[11px] text-zinc-500 truncate">
              {autopilotStatusText || (cfg.autopilotEnabled ? 'Monitoring timers' : 'Click Arm Autopilot to start')}
            </p>
          </div>

          <div className="bg-[#FAF9F5] p-4 space-y-1">
            <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              Next Keyword Search
            </p>
            <p className="font-mono text-base font-semibold text-[#141517] tabular-nums">
              {cfg.autopilotEnabled
                ? formatRemainingDuration(keywordRemainingMs)
                : `Every ${cfg.keywordIntervalMinutes}m`}
            </p>
            <p className="text-[11px] text-zinc-500 font-mono truncate">
              {cfg.keywordQueue.length} queued · {cfg.usedKeywords.length} run
            </p>
          </div>

          <div className="bg-[#FAF9F5] p-4 space-y-1">
            <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              Next Outreach Dispatch
            </p>
            <p className="font-mono text-base font-semibold text-[#141517] tabular-nums">
              {cfg.autopilotEnabled
                ? hasGmailToken || (facebookConnected && Boolean(activeFbPageId))
                  ? formatRemainingDuration(emailRemainingMs)
                  : 'Auth paused'
                : `Up to ${cfg.emailsPerBatch} / ${cfg.emailIntervalMinutes}m`}
            </p>
            <p className="text-[11px] text-zinc-500 font-mono truncate">
              {readyEmailCount} email · {readyFacebookProspects.length} FB ready
            </p>
          </div>

          <div className="bg-[#FAF9F5] p-4 space-y-1">
            <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              Channels &amp; Auth
            </p>
            <div className="text-[11px] text-zinc-600 truncate">
              {hasGmailToken ? (
                <span className="text-emerald-700 font-medium">
                  Gmail: {senderEmail || 'Connected'}
                </span>
              ) : isRestoringGmail ? (
                <span className="text-teal-700 font-medium">
                  Restoring Gmail session...
                </span>
              ) : (
                <button
                  type="button"
                  onClick={onConnectGmail}
                  className="text-teal-700 hover:underline font-medium"
                >
                  Connect Gmail for auto-send
                </button>
              )}
            </div>
            <div className="text-[11px] text-zinc-600 truncate">
              {facebookConnected ? (
                <span className="text-[#1877F2] font-medium">
                  FB: {activeFbPage?.name || facebookUserName || 'Connected'}
                </span>
              ) : onConnectFacebook ? (
                <button
                  type="button"
                  onClick={onConnectFacebook}
                  disabled={isConnectingFacebook}
                  className="text-[#1877F2] hover:underline font-medium disabled:opacity-50"
                >
                  {isConnectingFacebook ? 'Connecting Facebook...' : 'Connect Facebook Page'}
                </button>
              ) : (
                <span className="text-zinc-500">
                  Gemini: {geminiConfigured ? 'Ready' : 'Missing Secret'}
                </span>
              )}
            </div>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Gemini Keyword Research & Queue */}
        <section
          aria-label="Gemini keyword research and queue"
          className="lg:col-span-7 bg-white border border-[#E2DFD7] rounded-xl p-5 sm:p-6 space-y-5 h-fit"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-base font-semibold text-[#141517]">
                Gemini Keyword Research Queue
              </h3>
              <p className="text-xs text-zinc-600 mt-0.5">
                Auto-refills with Gemini when empty. Each scheduled tick pops the top keyword, searches official websites &amp; Facebook Pages (no YouTube/IG), and drafts both email + Facebook DM.
              </p>
            </div>
            {cfg.keywordQueue.length > 0 && (
              <button
                type="button"
                onClick={() => void onClearKeywords()}
                className="text-xs font-medium text-zinc-500 hover:text-red-700 whitespace-nowrap shrink-0"
              >
                Clear queue
              </button>
            )}
          </div>

          <form onSubmit={(e) => void handleResearchSubmit(e)} className="space-y-3">
            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <Sparkles
                  className="w-4 h-4 text-teal-700 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <label htmlFor="autopilot-seed-topic" className="sr-only">
                  Focus topic for Gemini keyword research
                </label>
                <input
                  id="autopilot-seed-topic"
                  type="text"
                  value={seedTopic}
                  onChange={(e) => setSeedTopic(e.target.value)}
                  placeholder="Optional niche focus (leave blank for mixed B2B industries: clinics, SaaS, Shopify, agencies...)"
                  maxLength={160}
                  className="w-full h-10 pl-9 pr-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white"
                />
              </div>
              <button
                type="submit"
                disabled={isResearchingKeywords || !geminiConfigured}
                className="h-10 px-4 text-xs sm:text-sm font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 rounded-lg transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
              >
                {isResearchingKeywords ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    <span>Researching...</span>
                  </>
                ) : (
                  <>
                    <RefreshCw className="w-4 h-4" aria-hidden="true" />
                    <span>Research Keywords (Gemini)</span>
                  </>
                )}
              </button>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-zinc-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={mixDiverse}
                onChange={(e) => setMixDiverse(e.target.checked)}
                className="w-3.5 h-3.5 rounded border-[#D6D3CB] text-[#0F766E] focus:ring-teal-700/20"
              />
              <span>
                Mix diverse industries across niches (not just coffee or the current campaign ICP)
              </span>
            </label>
            {keywordRationale && (
              <p className="text-xs text-teal-900 bg-teal-50/70 border border-teal-200 rounded-lg px-3 py-2 leading-relaxed">
                {keywordRationale}
              </p>
            )}
          </form>

          <form onSubmit={(e) => void handleManualAdd(e)} className="flex gap-2">
            <label htmlFor="autopilot-manual-keyword" className="sr-only">
              Add keyword manually
            </label>
            <input
              id="autopilot-manual-keyword"
              type="text"
              value={manualKeyword}
              onChange={(e) => setManualKeyword(e.target.value)}
              placeholder="Or type a keyword manually and press Add..."
              maxLength={AUTOPILOT_LIMITS.maxKeywordLength}
              className="flex-1 h-9 px-3 text-xs sm:text-sm bg-white border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E]"
            />
            <button
              type="submit"
              disabled={manualKeyword.trim().length < 2}
              className="h-9 px-3.5 text-xs font-medium text-[#141517] bg-[#F5F4EF] hover:bg-[#EAE7DF] disabled:opacity-40 border border-[#D6D3CB] rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Add</span>
            </button>
          </form>

          {cfg.keywordQueue.length === 0 ? (
            <div className="bg-[#FAF9F5] border border-dashed border-[#D6D3CB] rounded-lg p-6 text-center space-y-1.5">
              <p className="text-sm font-semibold text-[#141517]">Keyword queue is empty</p>
              <p className="text-xs text-zinc-600 max-w-md mx-auto">
                Click <span className="font-semibold">Research Keywords (Gemini)</span> to generate 8 fresh niches, or arm Autopilot and Gemini will research keywords automatically on the first hourly tick.
              </p>
            </div>
          ) : (
            <div className="border border-[#E2DFD7] rounded-lg divide-y divide-[#E2DFD7] max-h-[340px] overflow-y-auto">
              {cfg.keywordQueue.map((kw, idx) => (
                <div
                  key={kw}
                  className="px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-[#FAF9F5]"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="font-mono text-[11px] text-zinc-400 w-6 shrink-0 tabular-nums">
                      #{idx + 1}
                    </span>
                    <span className="text-sm font-medium text-[#141517] truncate">{kw}</span>
                    {idx === 0 && (
                      <span className="text-[11px] font-semibold text-teal-800 bg-teal-50 border border-teal-200 px-1.5 py-0.5 rounded shrink-0">
                        Next
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void onExecuteKeywordNow(kw)}
                      disabled={isRunningCycle}
                      className="px-2.5 py-1 text-xs font-medium text-teal-800 hover:bg-teal-50 rounded-md transition-colors inline-flex items-center gap-1 whitespace-nowrap shrink-0 disabled:opacity-50"
                    >
                      <Search className="w-3 h-3" aria-hidden="true" />
                      <span>Run Now</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void onRemoveKeyword(kw)}
                      aria-label={`Remove keyword ${kw}`}
                      className="p-1 text-zinc-400 hover:text-red-700 rounded"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {cfg.usedKeywords.length > 0 && (
            <div className="pt-2 border-t border-[#E2DFD7] space-y-2">
              <p className="text-xs font-medium text-zinc-500">
                Executed keyword history (excluded from future Gemini research)
              </p>
              <div className="flex flex-wrap gap-1.5">
                {cfg.usedKeywords.slice(0, 12).map((kw) => (
                  <span
                    key={kw}
                    className="text-[11px] font-mono text-zinc-600 bg-[#FAF9F5] border border-[#E2DFD7] px-2 py-0.5 rounded"
                  >
                    {kw}
                  </span>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Right: Schedule Configuration + Recent Ledger */}
        <div className="lg:col-span-5 space-y-6">
          <form
            onSubmit={(e) => void handleSaveScheduleSubmit(e)}
            className="bg-white border border-[#E2DFD7] rounded-xl p-5 sm:p-6 space-y-4"
          >
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-teal-700" aria-hidden="true" />
              <h3 className="font-display text-base font-semibold text-[#141517]">
                Cadence &amp; Send Caps
              </h3>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="autopilot-keyword-interval"
                className="block text-xs font-medium text-zinc-700"
              >
                Keyword rotation &amp; discovery cadence
              </label>
              <select
                id="autopilot-keyword-interval"
                value={keywordInterval}
                onChange={(e) => setKeywordInterval(Number(e.target.value))}
                className="w-full h-9 px-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E]"
              >
                <option value={15}>Every 15 minutes</option>
                <option value={30}>Every 30 minutes</option>
                <option value={60}>Every 1 hour (Hourly default)</option>
                <option value={120}>Every 2 hours</option>
                <option value={240}>Every 4 hours</option>
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label
                  htmlFor="autopilot-email-interval"
                  className="block text-xs font-medium text-zinc-700"
                >
                  Gmail send schedule
                </label>
                <select
                  id="autopilot-email-interval"
                  value={emailInterval}
                  onChange={(e) => setEmailInterval(Number(e.target.value))}
                  className="w-full h-9 px-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E]"
                >
                  <option value={15}>Every 15 min</option>
                  <option value={30}>Every 30 min</option>
                  <option value={60}>Every 1 hour</option>
                  <option value={120}>Every 2 hours</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="autopilot-batch-cap"
                  className="block text-xs font-medium text-zinc-700"
                >
                  Emails per scheduled run
                </label>
                <select
                  id="autopilot-batch-cap"
                  value={emailsPerBatch}
                  onChange={(e) => setEmailsPerBatch(Number(e.target.value))}
                  className="w-full h-9 px-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E]"
                >
                  {[1, 2, 3, 4, 5, 8, 10].map((n) => (
                    <option key={n} value={n}>
                      Up to {n} {n === 1 ? 'email' : 'emails'}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <label className="inline-flex items-start gap-2 text-xs text-zinc-700 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={autoDraft}
                onChange={(e) => setAutoDraft(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded border-zinc-300 text-[#0F766E] focus:ring-[#0F766E]"
              />
              <span>
                Auto-draft personalized outreach email &amp; Facebook Messenger DM after each scheduled search
              </span>
            </label>

            <div className="flex items-center justify-between gap-3 pt-2 border-t border-[#E2DFD7]">
              <span className={`text-xs ${scheduleError ? 'text-red-700' : 'text-teal-800'}`}>
                {scheduleError || scheduleNotice}
              </span>
              <button
                type="submit"
                disabled={isSavingSchedule}
                className="h-9 px-4 text-xs font-semibold text-white bg-[#141517] hover:bg-zinc-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                {isSavingSchedule ? 'Saving...' : 'Save Schedule'}
              </button>
            </div>
          </form>

          {/* Facebook Messenger Autopilot Queue */}
          <section
            aria-label="Autopilot Facebook Messenger queue"
            className="bg-white border border-[#E2DFD7] rounded-xl p-5 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <MessageCircle className="w-4 h-4 text-[#1877F2]" aria-hidden="true" />
                <h3 className="font-display text-sm font-semibold text-[#141517]">
                  Facebook Messenger Queue ({readyFacebookProspects.length})
                </h3>
              </div>
              {facebookConnected && facebookPages.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Autopilot sending Facebook Page"
                    value={activeFbPageId}
                    onChange={(e) => onSelectFacebookPageId?.(e.target.value)}
                    className="h-8 px-2 text-xs bg-[#FAF9F5] border border-[#E2DFD7] rounded-md max-w-[160px]"
                  >
                    {facebookPages.map((pg) => (
                      <option key={pg.id} value={pg.id}>
                        {pg.name}
                      </option>
                    ))}
                  </select>
                  {onSyncAndSendFacebook && (
                    <button
                      type="button"
                      onClick={() => void onSyncAndSendFacebook()}
                      disabled={isSyncingFacebook || isSendingFacebookApi || !activeFbPageId}
                      className="h-8 px-2.5 text-xs font-semibold text-white bg-[#1877F2] hover:bg-[#166FE5] disabled:opacity-50 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      {isSyncingFacebook || isSendingFacebookApi ? (
                        <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <Send className="w-3 h-3" aria-hidden="true" />
                      )}
                      <span>Sync &amp; Auto-Send ({psidReadyCount})</span>
                    </button>
                  )}
                </div>
              ) : (
                onConnectFacebook && (
                  <button
                    type="button"
                    onClick={onConnectFacebook}
                    disabled={isConnectingFacebook}
                    className="h-8 px-3 text-xs font-semibold text-white bg-[#1877F2] hover:bg-[#166FE5] disabled:opacity-50 rounded-md whitespace-nowrap shrink-0"
                  >
                    {isConnectingFacebook ? 'Connecting...' : 'Connect Facebook'}
                  </button>
                )
              )}
            </div>

            {!facebookConnected && facebookDiagnostics?.configured && (
              <div className="bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg p-3 space-y-2 text-[11px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[#141517]">
                    Meta App #{facebookDiagnostics.appId}
                    {facebookDiagnostics.appName ? ` (${facebookDiagnostics.appName})` : ''}
                  </span>
                  <span
                    className={`font-semibold px-1.5 py-0.5 rounded border ${
                      facebookDiagnostics.domainRegistered === true
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : facebookDiagnostics.domainRegistered === false
                        ? 'bg-amber-50 text-amber-800 border-amber-200'
                        : 'bg-zinc-100 text-zinc-700 border-zinc-200'
                    }`}
                  >
                    {facebookDiagnostics.domainRegistered === true
                      ? 'App Domain Saved'
                      : facebookDiagnostics.domainRegistered === false
                      ? 'App Domain Missing in Meta'
                      : 'Verify in Meta'}
                  </span>
                </div>

                {facebookDiagnostics.domainRegistered === false && (
                  <p className="text-amber-900 leading-relaxed">
                    Meta currently reports{' '}
                    <span className="font-mono">
                      {facebookDiagnostics.metaAppDomains.length > 0
                        ? facebookDiagnostics.metaAppDomains.join(', ')
                        : '(empty)'}
                    </span>{' '}
                    in App Domains. Copy the values below into Meta App Dashboard (press Enter after pasting in App Domains, and add Platform → Website first), or enable{' '}
                    <span className="font-semibold">Allow API Access to app settings</span> under{' '}
                    <span className="font-semibold">App settings → Advanced → Security</span> and click Sync.
                  </p>
                )}

                {facebookDiagnostics.graphCheckError && (
                  <p className="text-zinc-600 leading-relaxed">
                    Meta check: {facebookDiagnostics.graphCheckError}
                  </p>
                )}

                <div className="space-y-1.5">
                  {[
                    {
                      key: 'domain',
                      label: 'App Domain (Basic)',
                      value: facebookDiagnostics.expectedDomain,
                    },
                    {
                      key: 'site',
                      label: 'Website Site URL',
                      value: facebookDiagnostics.siteUrl,
                    },
                    {
                      key: 'callback',
                      label: 'Valid OAuth Redirect URI',
                      value: facebookDiagnostics.oauthCallbackUri,
                    },
                  ]
                    .filter((item) => Boolean(item.value))
                    .map((item) => (
                      <div key={item.key} className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="text-zinc-500 block text-[10px]">{item.label}</span>
                          <span className="font-mono text-[10px] text-[#141517] break-all">
                            {item.value}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => copyMetaValue(item.key, item.value)}
                          className="h-6 px-2 text-[10px] font-medium text-[#141517] bg-white hover:bg-[#EFECE4] border border-[#D6D3CB] rounded inline-flex items-center gap-1 shrink-0"
                        >
                          {copiedMetaField === item.key ? (
                            <Check className="w-2.5 h-2.5 text-emerald-700" aria-hidden="true" />
                          ) : (
                            <Copy className="w-2.5 h-2.5" aria-hidden="true" />
                          )}
                          <span>{copiedMetaField === item.key ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>
                    ))}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {onSyncFacebookDomain && facebookDiagnostics.domainRegistered !== true && (
                    <button
                      type="button"
                      onClick={() => void onSyncFacebookDomain()}
                      disabled={isSyncingFacebookDomain}
                      className="h-7 px-2.5 text-[11px] font-semibold text-white bg-[#141517] hover:bg-zinc-800 disabled:opacity-50 rounded inline-flex items-center gap-1.5"
                    >
                      {isSyncingFacebookDomain && (
                        <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                      )}
                      <span>Sync App Domain via Meta API</span>
                    </button>
                  )}
                  {onRefreshFacebookDiagnostics && (
                    <button
                      type="button"
                      onClick={() => void onRefreshFacebookDiagnostics()}
                      disabled={isCheckingFacebookDomain}
                      className="h-7 px-2.5 text-[11px] font-medium text-[#141517] bg-white hover:bg-[#F5F4EF] border border-[#D6D3CB] rounded inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`w-3 h-3 ${isCheckingFacebookDomain ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>Re-check Meta</span>
                    </button>
                  )}
                </div>

                {facebookDomainMessage && (
                  <p className="text-[11px] text-teal-900 bg-teal-50/70 border border-teal-200 rounded px-2.5 py-1.5 leading-relaxed">
                    {facebookDomainMessage}
                  </p>
                )}
              </div>
            )}

            {readyFacebookProspects.length === 0 ? (
              <p className="text-xs text-zinc-500 leading-relaxed">
                Prospects with a Facebook Page or PSID and a drafted Messenger DM will appear here. Run a cycle above to discover web &amp; Facebook leads.
              </p>
            ) : (
              <div className="divide-y divide-[#E2DFD7] border border-[#E2DFD7] rounded-lg max-h-[260px] overflow-y-auto">
                {readyFacebookProspects.map((p) => {
                  const fbHandle = extractFacebookHandleFromProspect(p);
                  const cleanPsid = (p.facebookPsid ?? '').replace(/\D/g, '');
                  const hasPsid = isValidPsid(cleanPsid);
                  const dmUrl = buildFacebookDmUrl(fbHandle);
                  const canApiSend = facebookConnected && Boolean(activeFbPageId) && hasPsid;
                  return (
                    <div key={p.id} className="p-3 space-y-1.5 hover:bg-[#FAF9F5]">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => onInspectProspect?.(p.id)}
                            className="text-xs font-semibold text-[#141517] hover:text-[#0F766E] truncate block text-left"
                          >
                            {p.companyName}
                          </button>
                          <p className="text-[11px] font-mono text-zinc-500 truncate">
                            {fbHandle ? `fb/${fbHandle}` : ''}
                            {fbHandle && hasPsid ? ' · ' : ''}
                            {hasPsid ? `PSID ${cleanPsid}` : ''}
                          </p>
                        </div>
                        <span
                          className={`text-[10px] font-semibold px-1.5 py-0.5 rounded shrink-0 ${
                            hasPsid
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-blue-50 text-[#1877F2] border border-blue-200'
                          }`}
                        >
                          {hasPsid ? 'Page API' : 'm.me'}
                        </span>
                      </div>

                      <p className="text-[11px] text-zinc-600 line-clamp-2 leading-relaxed">
                        {p.facebookMessage}
                      </p>

                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {canApiSend && onSendFacebookApi && (
                          <button
                            type="button"
                            onClick={() => void onSendFacebookApi(p, activeFbPageId, cleanPsid)}
                            disabled={isSendingFacebookApi}
                            className="h-7 px-2.5 text-[11px] font-semibold text-white bg-[#1877F2] hover:bg-[#166FE5] rounded inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            <Send className="w-3 h-3" aria-hidden="true" />
                            <span>Send via API</span>
                          </button>
                        )}
                        {dmUrl && (
                          <a
                            href={dmUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => {
                              const msg = (p.facebookMessage ?? '').trim();
                              if (msg && navigator.clipboard) {
                                void navigator.clipboard.writeText(msg).catch(() => {});
                                setCopiedFbId(p.id);
                                window.setTimeout(() => setCopiedFbId(null), 2000);
                              }
                            }}
                            className="h-7 px-2.5 text-[11px] font-medium text-[#141517] bg-white hover:bg-[#F5F4EF] border border-[#D6D3CB] rounded inline-flex items-center gap-1"
                          >
                            {copiedFbId === p.id ? (
                              <Check className="w-3 h-3 text-emerald-700" aria-hidden="true" />
                            ) : (
                              <ExternalLink className="w-3 h-3 text-[#1877F2]" aria-hidden="true" />
                            )}
                            <span>{copiedFbId === p.id ? 'Copied & Open' : 'Copy & Open m.me'}</span>
                          </a>
                        )}
                        {onMarkFacebookSent && (
                          <button
                            type="button"
                            onClick={() => void onMarkFacebookSent(p)}
                            className="h-7 px-2.5 text-[11px] font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded"
                          >
                            Mark Sent
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <div className="bg-white border border-[#E2DFD7] rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-[#141517]">
                Recent Outreach Activity
              </h3>
              <Mail className="w-4 h-4 text-zinc-400" aria-hidden="true" />
            </div>
            {recentAutoLogs.length === 0 ? (
              <p className="text-xs text-zinc-500 leading-relaxed">
                Scheduled sends and replies will appear here as Autopilot runs.
              </p>
            ) : (
              <div className="divide-y divide-[#E2DFD7] text-xs">
                {recentAutoLogs.map((log) => {
                  const parsedMs = log.createdAtIso ? Date.parse(log.createdAtIso) : NaN;
                  const formattedTime = Number.isFinite(parsedMs)
                    ? new Date(parsedMs).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : 'Just now';
                  return (
                    <div key={log.id} className="py-2.5 first:pt-0 last:pb-0 space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-[#141517] truncate">
                          {log.companyName}
                        </span>
                        <span className="font-mono text-[11px] text-zinc-400 shrink-0 tabular-nums">
                          {formattedTime}
                        </span>
                      </div>
                      <p className="text-zinc-600 truncate">
                        <span className="font-mono text-[11px]">{log.recipientEmail}</span>
                        {log.note ? ` — ${log.note}` : ''}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
