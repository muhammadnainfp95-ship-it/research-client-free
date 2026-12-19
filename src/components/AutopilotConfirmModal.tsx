import { useEffect } from 'react';
import { Mail, PauseCircle, Play, ShieldCheck, Sparkles, X, Youtube } from 'lucide-react';
import type { Campaign } from '../types/agent.ts';
import { normalizeAutopilotConfig } from '../utils/autopilotLogic.ts';

interface AutopilotConfirmModalProps {
  open: boolean;
  campaign: Campaign;
  senderEmail: string;
  hasGmailToken: boolean;
  readyEmailCount: number;
  readyYouTubeCount: number;
  includeYouTubeInAutopilot?: boolean;
  autoPostYouTubeOnTick?: boolean;
  onCancel: () => void;
  onConfirmArm: () => void;
  onConnectGmail: () => void;
}

export function AutopilotConfirmModal({
  open,
  campaign,
  senderEmail,
  hasGmailToken,
  readyEmailCount,
  readyYouTubeCount,
  includeYouTubeInAutopilot = true,
  autoPostYouTubeOnTick = true,
  onCancel,
  onConfirmArm,
  onConnectGmail,
}: AutopilotConfirmModalProps) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onCancel]);

  if (!open) return null;

  const cfg = normalizeAutopilotConfig(campaign);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#141517]/55 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="arm-autopilot-title"
    >
      <div className="bg-white border border-[#E2DFD7] rounded-xl max-w-lg w-full p-6 space-y-5 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <h2
              id="arm-autopilot-title"
              className="font-display text-lg font-semibold text-[#141517]"
            >
              Confirm Autonomous Schedule
            </h2>
            <p className="text-xs text-zinc-600 leading-relaxed">
              Review your scheduled discovery, Gmail outreach, and automated YouTube commenting parameters before arming Autopilot for <span className="font-semibold text-[#141517]">{campaign.name}</span>.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close autopilot confirmation dialog"
            className="p-1.5 text-zinc-400 hover:text-[#141517] rounded-md"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg divide-y divide-[#E2DFD7] text-xs">
          <div className="p-3.5 flex items-center justify-between gap-3">
            <span className="text-zinc-600 flex items-center gap-2">
              <Sparkles className="w-3.5 h-3.5 text-teal-700" aria-hidden="true" />
              <span>
                {includeYouTubeInAutopilot
                  ? 'Gemini keyword rotation + Web & YouTube search'
                  : 'Gemini keyword rotation + Web email search'}
              </span>
            </span>
            <span className="font-mono font-semibold text-[#141517]">
              Every {cfg.keywordIntervalMinutes}m
            </span>
          </div>
          <div className="p-3.5 flex items-center justify-between gap-3">
            <span className="text-zinc-600 flex items-center gap-2">
              <Mail className="w-3.5 h-3.5 text-teal-700" aria-hidden="true" />
              <span>
                {autoPostYouTubeOnTick
                  ? 'Scheduled Gmail & YouTube comment dispatch'
                  : 'Scheduled Gmail email dispatch'}
              </span>
            </span>
            <span className="font-mono font-semibold text-[#141517]">
              {cfg.emailsPerBatch >= 100
                ? `All at once / ${cfg.emailIntervalMinutes}m`
                : `Up to ${cfg.emailsPerBatch} / ${cfg.emailIntervalMinutes}m`}
            </span>
          </div>
          <div className="p-3.5 flex items-center justify-between gap-3">
            <span className="text-zinc-600">Google account (Gmail &amp; YouTube)</span>
            <span className="font-mono text-[#141517] truncate max-w-[230px]">
              {hasGmailToken ? senderEmail || 'Connected Google' : 'Not connected yet'}
            </span>
          </div>
          <div className="p-3.5 flex items-center justify-between gap-3">
            <span className="text-zinc-600 flex items-center gap-2">
              <Youtube className="w-3.5 h-3.5 text-red-600" aria-hidden="true" />
              <span>Automated YouTube Comments</span>
            </span>
            <span className="font-mono text-[#141517] truncate max-w-[230px]">
              {autoPostYouTubeOnTick
                ? hasGmailToken
                  ? 'Auto-posting on latest videos'
                  : 'Needs Google connection'
                : 'Manual queue only'}
            </span>
          </div>
          <div className="p-3.5 flex items-center justify-between gap-3">
            <span className="text-zinc-600">Drafted leads ready in queue</span>
            <span className="font-mono font-semibold text-teal-700 tabular-nums">
              {readyEmailCount} email · {readyYouTubeCount} YT ready
            </span>
          </div>
        </div>

        <div className="flex items-start gap-2.5 text-xs text-zinc-600 bg-white border border-[#E2DFD7] rounded-lg p-3 leading-relaxed">
          <ShieldCheck className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" aria-hidden="true" />
          <p>
            While armed, Autopilot searches websites{includeYouTubeInAutopilot ? ' and YouTube channels' : ''}, drafts personalized emails{includeYouTubeInAutopilot ? ' + custom YouTube comments using your campaign style' : ''}, sends via Gmail{autoPostYouTubeOnTick ? ', and posts customized comments on each YouTube channel’s latest video' : ''}.
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
          <button
            type="button"
            onClick={onCancel}
            className="h-9 px-4 text-xs sm:text-sm font-medium text-zinc-700 bg-[#F5F4EF] hover:bg-[#EAE7DF] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            Cancel
          </button>

          {!hasGmailToken ? (
            <>
              <button
                type="button"
                onClick={onConfirmArm}
                className="h-9 px-3.5 text-xs font-medium text-zinc-800 bg-white border border-[#D6D3CB] hover:bg-[#FAF9F5] rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <PauseCircle className="w-3.5 h-3.5 text-amber-700" aria-hidden="true" />
                <span>Arm Discovery Only</span>
              </button>
              <button
                type="button"
                onClick={onConnectGmail}
                className="h-9 px-4 text-xs sm:text-sm font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Connect Google (Gmail &amp; YouTube)
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onConfirmArm}
              className="h-9 px-5 text-xs sm:text-sm font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Confirm &amp; Arm Autopilot</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
