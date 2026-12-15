import { useEffect } from 'react';
import { Mail, MessageCircle, PauseCircle, Play, ShieldCheck, Sparkles, X } from 'lucide-react';
import type { Campaign } from '../types/agent.ts';
import { normalizeAutopilotConfig } from '../utils/autopilotLogic.ts';

interface AutopilotConfirmModalProps {
  open: boolean;
  campaign: Campaign;
  senderEmail: string;
  hasGmailToken: boolean;
  readyEmailCount: number;
  facebookConnected?: boolean;
  facebookPageName?: string;
  readyFacebookCount?: number;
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
  facebookConnected = false,
  facebookPageName = '',
  readyFacebookCount = 0,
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
              Review your scheduled discovery, Gmail outreach, and Facebook Messenger dispatch parameters before arming Autopilot for <span className="font-semibold text-[#141517]">{campaign.name}</span>.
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
              <span>Gemini keyword rotation + Web &amp; Facebook search</span>
            </span>
            <span className="font-mono font-semibold text-[#141517]">
              Every {cfg.keywordIntervalMinutes}m
            </span>
          </div>
          <div className="p-3.5 flex items-center justify-between gap-3">
            <span className="text-zinc-600 flex items-center gap-2">
              <Mail className="w-3.5 h-3.5 text-teal-700" aria-hidden="true" />
              <span>Scheduled Gmail &amp; Facebook Page API outreach</span>
            </span>
            <span className="font-mono font-semibold text-[#141517]">
              Up to {cfg.emailsPerBatch} / {cfg.emailIntervalMinutes}m
            </span>
          </div>
          <div className="p-3.5 flex items-center justify-between gap-3">
            <span className="text-zinc-600">Gmail sender</span>
            <span className="font-mono text-[#141517] truncate max-w-[230px]">
              {hasGmailToken ? senderEmail || 'Connected Gmail' : 'Not connected yet'}
            </span>
          </div>
          <div className="p-3.5 flex items-center justify-between gap-3">
            <span className="text-zinc-600 flex items-center gap-2">
              <MessageCircle className="w-3.5 h-3.5 text-[#1877F2]" aria-hidden="true" />
              <span>Facebook Page Messenger</span>
            </span>
            <span className="font-mono text-[#141517] truncate max-w-[230px]">
              {facebookConnected
                ? facebookPageName || 'Connected Page'
                : 'Not connected (m.me queue active)'}
            </span>
          </div>
          <div className="p-3.5 flex items-center justify-between gap-3">
            <span className="text-zinc-600">Drafted leads ready in queue</span>
            <span className="font-mono font-semibold text-teal-700 tabular-nums">
              {readyEmailCount} email · {readyFacebookCount} FB
            </span>
          </div>
        </div>

        <div className="flex items-start gap-2.5 text-xs text-zinc-600 bg-white border border-[#E2DFD7] rounded-lg p-3 leading-relaxed">
          <ShieldCheck className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" aria-hidden="true" />
          <p>
            While armed, Autopilot searches websites &amp; Facebook Pages, drafts email + Messenger outreach, auto-sends Gmail &amp; PSID-matched Page API messages, and queues cold <span className="font-mono">m.me</span> links for 1-click send.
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

          {!hasGmailToken && !facebookConnected ? (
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
                Connect Gmail First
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
