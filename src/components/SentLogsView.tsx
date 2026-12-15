import { Loader2, RefreshCw } from 'lucide-react';
import type { OutreachLog, Prospect } from '../types/agent.ts';

interface SentLogsViewProps {
  sentProspects: Prospect[];
  logs: OutreachLog[];
  hasGmailToken: boolean;
  isCheckingReplies: boolean;
  statusNote: string;
  onCheckReplies: () => void;
  onSelectProspect: (id: string) => void;
}

function formatSafeDate(iso?: string, fallback = '—'): string {
  if (!iso) return fallback;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toLocaleDateString() : fallback;
}

function formatSafeDateTime(iso?: string, fallback = 'Just now'): string {
  if (!iso) return fallback;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toLocaleString() : fallback;
}

export function SentLogsView({
  sentProspects,
  logs,
  hasGmailToken,
  isCheckingReplies,
  statusNote,
  onCheckReplies,
  onSelectProspect,
}: SentLogsViewProps) {
  return (
    <div className="space-y-6">
      <div className="bg-white border border-[#E2DFD7] rounded-xl overflow-hidden">
        <div className="p-4 border-b border-[#E2DFD7] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-[#141517]">
              Sent Outreach &amp; Reply Tracking
            </h2>
            <p className="text-xs text-zinc-600 mt-0.5">
              Monitor sent Gmail threads and sync inbound customer replies.
            </p>
          </div>

          <button
            type="button"
            onClick={onCheckReplies}
            disabled={isCheckingReplies || sentProspects.length === 0}
            className="h-9 px-4 text-xs font-semibold text-[#141517] bg-[#F5F4EF] hover:bg-[#EAE7DF] border border-[#D6D3CB] disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            {isCheckingReplies ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#0F766E]" aria-hidden="true" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5 text-[#0F766E]" aria-hidden="true" />
            )}
            <span>
              {isCheckingReplies
                ? 'Checking Gmail...'
                : hasGmailToken
                ? 'Check Replies in Gmail'
                : 'Reconnect & Check Replies'}
            </span>
          </button>
        </div>

        {statusNote && (
          <div className="px-4 py-2.5 bg-[#FAF9F5] border-b border-[#E2DFD7] text-xs text-zinc-700">
            {statusNote}
          </div>
        )}

        {sentProspects.length === 0 ? (
          <div className="py-12 px-6 text-center space-y-1.5">
            <h3 className="font-display text-sm font-semibold text-[#141517]">No sent outreach yet</h3>
            <p className="text-xs text-zinc-600">
              Send drafted emails from your Prospect Pipeline, Outreach Queue, or Autopilot to track them here.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#FAF9F5] border-b border-[#E2DFD7] text-xs font-medium text-zinc-500">
                  <th className="py-2.5 px-4">Company</th>
                  <th className="py-2.5 px-3">Recipient</th>
                  <th className="py-2.5 px-3">Subject</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-4 text-right">Sent Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2DFD7] text-sm">
                {sentProspects.map((p) => {
                  const hasEmailSent = p.status === 'sent' || p.status === 'replied';
                  const hasIgSent = p.instagramStatus === 'sent';
                  const hasFbSent = p.facebookStatus === 'sent';
                  const displayDate = p.sentAtIso || p.facebookSentAtIso || p.instagramSentAtIso;
                  const recipientLabel =
                    p.email ||
                    (p.facebookHandle
                      ? `fb/${p.facebookHandle}`
                      : p.facebookPsid
                      ? `PSID ${p.facebookPsid}`
                      : p.instagramHandle
                      ? `@${p.instagramHandle}`
                      : '—');
                  const statusParts: string[] = [];
                  if (hasEmailSent) statusParts.push('Email');
                  if (hasFbSent) statusParts.push('FB DM');
                  if (hasIgSent) statusParts.push('IG DM');
                  const statusLabel =
                    p.status === 'replied'
                      ? 'Replied'
                      : statusParts.length > 0
                      ? `${statusParts.join(' + ')} Sent`
                      : 'Sent';
                  return (
                    <tr key={p.id} className="h-12 hover:bg-[#FAF9F5]">
                      <td className="py-2.5 px-4">
                        <button
                          type="button"
                          onClick={() => onSelectProspect(p.id)}
                          className="font-medium text-[#141517] hover:text-[#0F766E] text-left"
                        >
                          {p.companyName}
                        </button>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-xs text-zinc-600">
                        {recipientLabel}
                      </td>
                      <td className="py-2.5 px-3 text-xs text-zinc-700 max-w-[260px] truncate">
                        {hasEmailSent
                          ? p.emailSubject
                          : hasFbSent
                          ? `FB DM: ${p.facebookMessage ?? ''}`
                          : hasIgSent
                          ? `IG DM: ${p.instagramMessage}`
                          : p.emailSubject}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`text-xs font-medium ${
                            p.status === 'replied' ? 'text-emerald-800 font-semibold' : 'text-emerald-700'
                          }`}
                        >
                          {statusLabel}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-xs text-zinc-500 tabular-nums whitespace-nowrap">
                        {formatSafeDate(displayDate)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {logs.length > 0 && (
        <div className="bg-white border border-[#E2DFD7] rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-[#E2DFD7] bg-[#FAF9F5]">
            <h3 className="font-display text-sm font-semibold text-[#141517]">Activity Ledger</h3>
          </div>
          <div className="divide-y divide-[#E2DFD7]">
            {logs.map((log) => (
              <div
                key={log.id}
                className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="text-[#141517] font-medium truncate">
                    {log.eventType === 'replied'
                      ? `Reply received from ${log.companyName}`
                      : log.eventType === 'fb_sent'
                      ? `Facebook Messenger sent to ${log.companyName}`
                      : log.eventType === 'ig_sent'
                      ? `Instagram DM sent to ${log.companyName}`
                      : log.eventType === 'failed'
                      ? `Send failed for ${log.companyName}`
                      : `Email sent to ${log.companyName}`}
                    <span className="text-zinc-500 font-mono"> · {log.recipientEmail}</span>
                  </div>
                  <p className="text-zinc-600 truncate">
                    {log.subject}
                    {log.note ? ` — ${log.note}` : ''}
                  </p>
                </div>
                <span className="font-mono text-zinc-400 tabular-nums shrink-0">
                  {formatSafeDateTime(log.createdAtIso)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
