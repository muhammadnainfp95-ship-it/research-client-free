import { useEffect } from 'react';
import { Loader2, Mail, MessageSquare, X } from 'lucide-react';
import type { Prospect } from '../types/agent.ts';
import { extractYouTubeHandle } from '../utils/youtubeHelpers.ts';

interface SendConfirmationModalProps {
  prospects: Prospect[];
  youtubeProspects?: Prospect[];
  senderEmail: string;
  hasGmailToken: boolean;
  isSending: boolean;
  sendProgress: string;
  onCancel: () => void;
  onConfirmSend: () => void;
  onConnectGmail: () => void;
}

export function SendConfirmationModal({
  prospects,
  youtubeProspects = [],
  senderEmail,
  hasGmailToken,
  isSending,
  sendProgress,
  onCancel,
  onConfirmSend,
  onConnectGmail,
}: SendConfirmationModalProps) {
  const isOpen = prospects.length > 0 || youtubeProspects.length > 0;
  useEffect(() => {
    if (!isOpen || isSending) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isSending, onCancel]);

  if (!isOpen) return null;

  const emailIds = new Set(prospects.map((p) => p.id));
  const ytMap = new Map(youtubeProspects.map((p) => [p.id, p]));
  const combinedList: Prospect[] = [...prospects];
  for (const ytP of youtubeProspects) {
    if (!emailIds.has(ytP.id)) {
      combinedList.push(ytP);
    }
  }

  const emailCount = prospects.length;
  const ytCount = youtubeProspects.length;

  const summaryParts: string[] = [];
  if (emailCount > 0) summaryParts.push(`${emailCount} ${emailCount === 1 ? 'email' : 'emails'}`);
  if (ytCount > 0) summaryParts.push(`${ytCount} YT ${ytCount === 1 ? 'comment' : 'comments'}`);

  const confirmLabel = isSending
    ? 'Sending All at Once...'
    : emailCount > 0 && ytCount > 0
    ? `Send All (${emailCount} Emails + ${ytCount} YT Comments)`
    : emailCount === 1
    ? 'Send Email'
    : emailCount > 1
    ? `Send All ${emailCount} Emails at Once`
    : ytCount === 1
    ? 'Post YouTube Comment'
    : `Post All ${ytCount} YT Comments at Once`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#141517]/55 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-send-title"
    >
      <div className="bg-white border border-[#E2DFD7] rounded-xl max-w-xl w-full p-6 space-y-5 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 id="confirm-send-title" className="font-display text-lg font-semibold text-[#141517]">
              Confirm All-at-Once Outreach ({summaryParts.join(' · ')})
            </h2>
            <p className="text-sm text-zinc-600">
              {hasGmailToken
                ? `All ${summaryParts.join(' and ')} will dispatch simultaneously via ${
                    senderEmail || 'your Google account'
                  }.`
                : 'Connect your Google account with Gmail & YouTube permissions before sending.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isSending}
            aria-label="Close confirmation dialog"
            className="p-1.5 text-zinc-400 hover:text-[#141517] rounded-md"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-64 overflow-y-auto border border-[#E2DFD7] bg-[#FAF9F5] rounded-lg divide-y divide-[#E2DFD7]">
          {combinedList.map((p) => {
            const hasEmail = emailIds.has(p.id);
            const ytItem = ytMap.get(p.id);
            const ytHandle = ytItem?.youtubeHandle || extractYouTubeHandle(ytItem?.youtubeChannelUrl ?? '');
            return (
              <div key={p.id} className="p-3 space-y-1 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[#141517] truncate">{p.companyName}</span>
                  <span className="font-mono text-xs text-zinc-600 truncate">
                    {hasEmail ? p.email : ytHandle || ytItem?.youtubeChannelUrl || ''}
                  </span>
                </div>
                {hasEmail && (
                  <p className="text-xs text-zinc-600 truncate">
                    Email: <span className="text-[#141517]">{p.emailSubject}</span>
                  </p>
                )}
                {ytItem && (
                  <p className="text-xs text-red-700 truncate">
                    YT Comment ({ytHandle || 'channel'}):{' '}
                    <span className="text-[#141517]">{ytItem.youtubeComment}</span>
                  </p>
                )}
              </div>
            );
          })}
        </div>

        {sendProgress && (
          <p className="text-xs font-medium text-[#0F766E]">{sendProgress}</p>
        )}

        <div className="flex items-center justify-end gap-3 pt-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={isSending}
            className="h-10 px-4 text-sm font-medium text-[#141517] bg-[#F5F4EF] hover:bg-[#EAE7DF] border border-[#D6D3CB] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            Cancel
          </button>

          {hasGmailToken ? (
            <button
              type="button"
              onClick={onConfirmSend}
              disabled={isSending}
              className="h-10 px-5 text-sm font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 rounded-lg transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              {isSending ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : emailCount > 0 ? (
                <Mail className="w-4 h-4" aria-hidden="true" />
              ) : (
                <MessageSquare className="w-4 h-4" aria-hidden="true" />
              )}
              <span>{confirmLabel}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onConnectGmail}
              className="h-10 px-5 text-sm font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Connect Google to Send
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
