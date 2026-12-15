import { useEffect } from 'react';
import { Loader2, Mail, X } from 'lucide-react';
import type { Prospect } from '../types/agent.ts';

interface SendConfirmationModalProps {
  prospects: Prospect[];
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
  senderEmail,
  hasGmailToken,
  isSending,
  sendProgress,
  onCancel,
  onConfirmSend,
  onConnectGmail,
}: SendConfirmationModalProps) {
  const isOpen = prospects.length > 0;
  useEffect(() => {
    if (!isOpen || isSending) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isSending, onCancel]);

  if (!isOpen) return null;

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
              Confirm Gmail Outreach ({prospects.length} {prospects.length === 1 ? 'email' : 'emails'})
            </h2>
            <p className="text-sm text-zinc-600">
              {hasGmailToken
                ? `These messages will be sent directly from ${senderEmail || 'your Gmail account'}.`
                : 'Connect your Google account with Gmail permission before sending.'}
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
          {prospects.map((p) => (
            <div key={p.id} className="p-3 space-y-1 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-[#141517] truncate">{p.companyName}</span>
                <span className="font-mono text-xs text-zinc-600 truncate">{p.email}</span>
              </div>
              <p className="text-xs text-zinc-600 truncate">
                Subject: <span className="text-[#141517]">{p.emailSubject}</span>
              </p>
            </div>
          ))}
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
              ) : (
                <Mail className="w-4 h-4" aria-hidden="true" />
              )}
              <span>
                {isSending
                  ? 'Sending...'
                  : `Send ${prospects.length} ${prospects.length === 1 ? 'Email' : 'Emails'}`}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onConnectGmail}
              className="h-10 px-5 text-sm font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Connect Gmail to Send
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
