import { useEffect, useState, type FormEvent } from 'react';
import {
  Clock,
  ExternalLink,
  Loader2,
  Mail,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Trash2,
  Youtube,
  Zap,
} from 'lucide-react';
import type { Campaign, OutreachLog, Prospect } from '../types/agent.ts';
import {
  AUTOPILOT_LIMITS,
  formatRemainingDuration,
  getNextRunRemainingMs,
  normalizeAutopilotConfig,
} from '../utils/autopilotLogic.ts';
import {
  buildYouTubeChannelVideosUrl,
  buildYouTubeWatchUrl,
  DEFAULT_YOUTUBE_COMMENT_STYLE,
  extractYouTubeChannelFromProspect,
  extractYouTubeHandle,
  extractYouTubeVideoId,
} from '../utils/youtubeHelpers.ts';

interface AutopilotViewProps {
  campaign: Campaign;
  geminiConfigured: boolean;
  hasGmailToken: boolean;
  isRestoringGmail?: boolean;
  senderEmail: string;
  readyEmailCount: number;
  readyYouTubeProspects: Prospect[];
  includeYouTubeInAutopilot: boolean;
  autoPostYouTubeOnTick: boolean;
  prioritizeFrequentCreators: boolean;
  isPostingYouTubeBatch?: boolean;
  postingYouTubeProspectId?: string | null;
  isResearchingKeywords: boolean;
  isRunningCycle: boolean;
  autopilotStatusText: string;
  keywordRationale: string;
  logs: OutreachLog[];
  onChangeIncludeYouTube: (checked: boolean) => void;
  onChangeAutoPostYouTube: (checked: boolean) => void;
  onChangePrioritizeFrequentCreators: (checked: boolean) => void;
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
    youtubeCommentStyle: string;
  }) => Promise<void>;
  onRequestArmAutopilot: () => void;
  onPauseAutopilot: () => Promise<void>;
  onRunFullCycleNow: () => Promise<void>;
  onConnectGmail: () => void;
  onRunYouTubeBatchNow: () => Promise<void>;
  onPostSingleYouTubeComment: (prospect: Prospect) => Promise<void>;
  onRemoveYouTubeComment?: (prospect: Prospect) => Promise<void> | void;
  onInspectProspect?: (prospectId: string) => void;
}

export function AutopilotView({
  campaign,
  geminiConfigured,
  hasGmailToken,
  isRestoringGmail = false,
  senderEmail,
  readyEmailCount,
  readyYouTubeProspects,
  includeYouTubeInAutopilot,
  autoPostYouTubeOnTick,
  prioritizeFrequentCreators,
  isPostingYouTubeBatch = false,
  postingYouTubeProspectId = null,
  isResearchingKeywords,
  isRunningCycle,
  autopilotStatusText,
  keywordRationale,
  logs,
  onChangeIncludeYouTube,
  onChangeAutoPostYouTube,
  onChangePrioritizeFrequentCreators,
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
  onRunYouTubeBatchNow,
  onPostSingleYouTubeComment,
  onRemoveYouTubeComment,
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
  const [youtubeCommentStyle, setYoutubeCommentStyle] = useState(
    campaign.youtubeCommentStyle || DEFAULT_YOUTUBE_COMMENT_STYLE
  );
  const [isSavingSchedule, setIsSavingSchedule] = useState(false);
  const [scheduleNotice, setScheduleNotice] = useState('');
  const [scheduleError, setScheduleError] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setKeywordInterval(cfg.keywordIntervalMinutes);
    setEmailInterval(cfg.emailIntervalMinutes);
    setEmailsPerBatch(cfg.emailsPerBatch);
    setAutoDraft(campaign.autoDraft);
    setYoutubeCommentStyle(campaign.youtubeCommentStyle || DEFAULT_YOUTUBE_COMMENT_STYLE);
  }, [
    campaign.id,
    campaign.autoDraft,
    campaign.youtubeCommentStyle,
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
        youtubeCommentStyle: youtubeCommentStyle.trim() || DEFAULT_YOUTUBE_COMMENT_STYLE,
      });
      setScheduleNotice('Schedule & YouTube comment style saved.');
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
                Autonomous Web, YouTube &amp; Email Scheduler
              </h2>
            </div>
            <p className="text-xs sm:text-sm text-zinc-600 max-w-2xl leading-relaxed">
              Autopilot runs in{' '}
              <span className="font-semibold text-[#141517]">
                {includeYouTubeInAutopilot
                  ? 'Web Search + YouTube Channels + Email'
                  : 'Web Search & Email Only'}
              </span>{' '}
              mode: Gemini rotates niches every {cfg.keywordIntervalMinutes}m, discovers businesses and
              YouTube channels, drafts personalized emails + custom comments, and posts on your
              schedule.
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
              {autopilotStatusText ||
                (cfg.autopilotEnabled ? 'Monitoring timers' : 'Click Arm Autopilot to start')}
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
                ? hasGmailToken
                  ? formatRemainingDuration(emailRemainingMs)
                  : 'Auth paused'
                : cfg.emailsPerBatch >= 100
                ? `All at once / ${cfg.emailIntervalMinutes}m`
                : `Up to ${cfg.emailsPerBatch} / ${cfg.emailIntervalMinutes}m`}
            </p>
            <p className="text-[11px] text-zinc-500 font-mono truncate">
              {readyEmailCount} email · {readyYouTubeProspects.length} YT ready
            </p>
          </div>

          <div className="bg-[#FAF9F5] p-4 space-y-1">
            <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              Google (Gmail &amp; YouTube)
            </p>
            <div className="text-[11px] text-zinc-600 truncate">
              {hasGmailToken ? (
                <span className="text-emerald-700 font-medium">
                  Connected: {senderEmail || 'Google Ready'}
                </span>
              ) : isRestoringGmail ? (
                <span className="text-teal-700 font-medium">Restoring Google session...</span>
              ) : (
                <button
                  type="button"
                  onClick={onConnectGmail}
                  className="text-teal-700 hover:underline font-medium"
                >
                  Connect Google (Gmail &amp; YouTube)
                </button>
              )}
            </div>
            <p className="text-[11px] text-zinc-500 truncate">
              Gemini: {geminiConfigured ? 'Ready' : 'Missing Secret'}
            </p>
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
                Auto-refills with Gemini when empty. Each scheduled tick pops the top keyword, searches official websites{includeYouTubeInAutopilot ? ' & YouTube channels' : ''}, and drafts emails{includeYouTubeInAutopilot ? ' + custom YouTube comments' : ''}.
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
                  placeholder="Optional niche focus (leave blank for mixed B2B industries & creators...)"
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
                Mix diverse industries across varied business niches &amp; creators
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
                Click <span className="font-semibold">Research Keywords (Gemini)</span> to generate 8 fresh niches, or arm Autopilot and Gemini will research keywords automatically on the first scheduled tick.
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

        {/* Right: Schedule Configuration + YouTube Comment Queue + Recent Ledger */}
        <div className="lg:col-span-5 space-y-6">
          <form
            onSubmit={(e) => void handleSaveScheduleSubmit(e)}
            className="bg-white border border-[#E2DFD7] rounded-xl p-5 sm:p-6 space-y-4"
          >
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-teal-700" aria-hidden="true" />
              <h3 className="font-display text-base font-semibold text-[#141517]">
                Cadence, Channels &amp; Custom Comments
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
                <option value={5}>Every 5 minutes (Default)</option>
                <option value={15}>Every 15 minutes</option>
                <option value={30}>Every 30 minutes</option>
                <option value={60}>Every 1 hour</option>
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
                  Outreach send schedule
                </label>
                <select
                  id="autopilot-email-interval"
                  value={emailInterval}
                  onChange={(e) => setEmailInterval(Number(e.target.value))}
                  className="w-full h-9 px-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E]"
                >
                  <option value={5}>Every 5 min (Default)</option>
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
                  Max sends per scheduled run
                </label>
                <select
                  id="autopilot-batch-cap"
                  value={emailsPerBatch}
                  onChange={(e) => setEmailsPerBatch(Number(e.target.value))}
                  className="w-full h-9 px-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E]"
                >
                  <option value={100}>All at once (Up to 100)</option>
                  {[1, 2, 5, 10, 25, 50].map((n) => (
                    <option key={n} value={n}>
                      Up to {n} per channel
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-2 pt-1">
              <label className="flex items-start gap-2 text-xs text-zinc-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeYouTubeInAutopilot}
                  onChange={(e) => onChangeIncludeYouTube(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded border-zinc-300 text-[#0F766E] focus:ring-[#0F766E]"
                />
                <span>
                  Discover <span className="font-semibold">YouTube channels</span> alongside websites
                  during Autopilot keyword runs
                </span>
              </label>

              <label className="flex items-start gap-2 text-xs text-zinc-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoPostYouTubeOnTick}
                  onChange={(e) => onChangeAutoPostYouTube(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded border-zinc-300 text-[#0F766E] focus:ring-[#0F766E]"
                />
                <span>
                  Automatically post custom YouTube comments on latest videos for every lead with a
                  YouTube channel
                </span>
              </label>

              <label className="flex items-start gap-2 text-xs text-zinc-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={prioritizeFrequentCreators}
                  onChange={(e) => onChangePrioritizeFrequentCreators(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded border-zinc-300 text-[#0F766E] focus:ring-[#0F766E]"
                />
                <span>
                  Target creators who <span className="font-semibold">frequently upload videos</span> (prioritizes weekly+ YouTube channels &amp; skips inactive channels)
                </span>
              </label>

              <label className="flex items-start gap-2 text-xs text-zinc-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoDraft}
                  onChange={(e) => setAutoDraft(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded border-zinc-300 text-[#0F766E] focus:ring-[#0F766E]"
                />
                <span>
                  Auto-draft personalized emails &amp; customized YouTube comments after each search
                </span>
              </label>
            </div>

            <div className="space-y-1.5 pt-1">
              <label
                htmlFor="autopilot-yt-style"
                className="block text-xs font-medium text-zinc-700"
              >
                YouTube comment customization prompt or template
              </label>
              <textarea
                id="autopilot-yt-style"
                rows={3}
                value={youtubeCommentStyle}
                onChange={(e) => setYoutubeCommentStyle(e.target.value)}
                placeholder="Instructions or tokens: {name}, {company}, {channel}, {video}, {sender}, {offer}"
                maxLength={500}
                className="w-full p-2.5 text-xs bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white leading-relaxed"
              />
              <p className="text-[11px] text-zinc-500">
                Supports AI directives or tokens:{' '}
                <span className="font-mono">{'{name}'}</span>,{' '}
                <span className="font-mono">{'{channel}'}</span>,{' '}
                <span className="font-mono">{'{video}'}</span>,{' '}
                <span className="font-mono">{'{sender}'}</span>,{' '}
                <span className="font-mono">{'{offer}'}</span>
              </p>
            </div>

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

          {/* YouTube Channel Comment Queue */}
          <section
            aria-label="Autopilot YouTube comment queue"
            className="bg-white border border-[#E2DFD7] rounded-xl p-5 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Youtube className="w-4 h-4 text-red-600" aria-hidden="true" />
                <h3 className="font-display text-sm font-semibold text-[#141517]">
                  YouTube Comment Queue ({readyYouTubeProspects.length})
                </h3>
              </div>

              {hasGmailToken ? (
                <button
                  type="button"
                  onClick={() => void onRunYouTubeBatchNow()}
                  disabled={
                    isPostingYouTubeBatch ||
                    isRunningCycle ||
                    readyYouTubeProspects.length === 0
                  }
                  className="h-8 px-3 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  {isPostingYouTubeBatch ? (
                    <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                  ) : (
                    <Send className="w-3 h-3" aria-hidden="true" />
                  )}
                  <span>
                    {isPostingYouTubeBatch
                      ? 'Posting All Comments...'
                      : `Post All Comments (${readyYouTubeProspects.length})`}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onConnectGmail}
                  className="h-8 px-3 text-xs font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] rounded-md whitespace-nowrap shrink-0"
                >
                  Connect Google for YouTube
                </button>
              )}
            </div>

            {readyYouTubeProspects.length === 0 ? (
              <p className="text-xs text-zinc-500 leading-relaxed">
                Every prospect with a YouTube channel and drafted comment appears here. Run a discovery cycle above to populate YouTube &amp; web leads automatically.
              </p>
            ) : (
              <div className="divide-y divide-[#E2DFD7] border border-[#E2DFD7] rounded-lg max-h-[280px] overflow-y-auto">
                {readyYouTubeProspects.map((p) => {
                  const ytChannelUrl = extractYouTubeChannelFromProspect(p);
                  const ytHandle = p.youtubeHandle || extractYouTubeHandle(ytChannelUrl);
                  const videoId = extractYouTubeVideoId(p.youtubeVideoId ?? '');
                  const openUrl =
                    buildYouTubeWatchUrl(videoId) ||
                    buildYouTubeChannelVideosUrl(ytChannelUrl) ||
                    ytChannelUrl;
                  const isThisPosting = postingYouTubeProspectId === p.id;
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
                            {ytHandle || ytChannelUrl}
                            {videoId ? ` · video ${videoId}` : ' · latest video'}
                          </p>
                        </div>
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 shrink-0">
                          YT Draft
                        </span>
                      </div>

                      <p className="text-[11px] text-zinc-600 line-clamp-2 leading-relaxed">
                        {p.youtubeComment}
                      </p>

                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {hasGmailToken && (
                          <button
                            type="button"
                            onClick={() => void onPostSingleYouTubeComment(p)}
                            disabled={isThisPosting || isPostingYouTubeBatch}
                            className="h-7 px-2.5 text-[11px] font-semibold text-white bg-red-600 hover:bg-red-700 rounded inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            {isThisPosting ? (
                              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                            ) : (
                              <Send className="w-3 h-3" aria-hidden="true" />
                            )}
                            <span>{isThisPosting ? 'Posting...' : 'Post Comment'}</span>
                          </button>
                        )}
                        {openUrl && (
                          <a
                            href={openUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="h-7 px-2.5 text-[11px] font-medium text-[#141517] bg-white hover:bg-[#F5F4EF] border border-[#D6D3CB] rounded inline-flex items-center gap-1"
                          >
                            <ExternalLink className="w-3 h-3 text-red-600" aria-hidden="true" />
                            <span>Watch</span>
                          </a>
                        )}
                        {onRemoveYouTubeComment && (
                          <button
                            type="button"
                            onClick={() => void onRemoveYouTubeComment(p)}
                            aria-label={`Remove YouTube comment for ${p.companyName}`}
                            className="h-7 px-2.5 text-[11px] font-medium text-zinc-600 hover:text-red-700 bg-white hover:bg-red-50 border border-[#D6D3CB] rounded inline-flex items-center gap-1"
                          >
                            <Trash2 className="w-3 h-3" aria-hidden="true" />
                            <span>Remove</span>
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
                Scheduled emails and YouTube comments will appear here as Autopilot runs.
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
