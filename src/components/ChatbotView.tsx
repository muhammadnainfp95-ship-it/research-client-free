import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Bot, Loader2, MessageSquarePlus, Send, Trash2, User as UserIcon } from 'lucide-react';
import type {
  Campaign,
  ChatbotModelId,
  ChatbotRoleId,
  ChatSession,
  Prospect,
} from '../types/agent.ts';

interface ChatbotViewProps {
  sessions: ChatSession[];
  activeSessionId: string;
  activeCampaign: Campaign;
  prospects: Prospect[];
  isSending: boolean;
  errorMsg: string;
  onDismissError: () => void;
  onSelectSession: (id: string) => void;
  onNewSession: () => void;
  onDeleteSession: (id: string) => void;
  onChangeSessionConfig: (updates: { roleId: ChatbotRoleId; model: ChatbotModelId }) => void;
  onSendMessage: (message: string, includeCampaignContext: boolean) => Promise<void>;
}

const ROLE_OPTIONS: Array<{ id: ChatbotRoleId; label: string; hint: string }> = [
  {
    id: 'strategist',
    label: 'Make & AI Strategist',
    hint: 'Plans Make.com scenarios, AI tool-calling flows, and automation audits.',
  },
  {
    id: 'copywriter',
    label: 'Outreach Copywriter',
    hint: 'Drafts and sharpens concise cold emails and Instagram DMs.',
  },
  {
    id: 'pricing_coach',
    label: 'Pricing & Sales Coach',
    hint: 'Scopes deliverables, handles prospect replies, and frames reasonable pricing.',
  },
];

const MODEL_OPTIONS: Array<{ id: ChatbotModelId; label: string }> = [
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (General)' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite (Fast)' },
];

const QUICK_PROMPTS = [
  'Suggest 3 Make.com automation offers I can pitch to prospects in this campaign.',
  'Draft a short follow-up email referencing my YouTube Lecture Comment AI Agent case study.',
  'How should I price a starter email + Instagram DM automation package reasonably?',
];

export function ChatbotView({
  sessions,
  activeSessionId,
  activeCampaign,
  prospects,
  isSending,
  errorMsg,
  onDismissError,
  onSelectSession,
  onNewSession,
  onDeleteSession,
  onChangeSessionConfig,
  onSendMessage,
}: ChatbotViewProps) {
  const [inputText, setInputText] = useState('');
  const [includeContext, setIncludeContext] = useState(true);
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? sessions[0] ?? null;
  const activeRole =
    ROLE_OPTIONS.find((r) => r.id === activeSession?.roleId) ?? ROLE_OPTIONS[0];

  useEffect(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    if ((activeSession?.messages.length ?? 0) === 0 && !isSending) return;
    el.scrollTop = el.scrollHeight;
  }, [activeSession?.id, activeSession?.messages.length, isSending]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = inputText.trim();
    if (!trimmed || isSending) return;
    setInputText('');
    await onSendMessage(trimmed, includeContext);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <section
        aria-label="Conversation threads"
        className="lg:col-span-4 bg-white border border-[#E2DFD7] rounded-xl p-4 flex flex-col gap-4 h-fit"
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-sm font-semibold text-[#141517]">
              AI Copilot Threads
            </h2>
            <p className="text-xs text-zinc-500">Multi-turn Gemini conversations</p>
          </div>
          <button
            type="button"
            onClick={onNewSession}
            className="h-8 px-3 text-xs font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <MessageSquarePlus className="w-3.5 h-3.5" aria-hidden="true" />
            <span>New Chat</span>
          </button>
        </div>

        <div className="space-y-1.5 max-h-[340px] overflow-y-auto">
          {sessions.map((session) => {
            const isSelected = activeSession?.id === session.id;
            const roleLabel =
              ROLE_OPTIONS.find((r) => r.id === session.roleId)?.label ?? 'Strategist';
            return (
              <div
                key={session.id}
                className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 transition-colors ${
                  isSelected
                    ? 'bg-teal-50/70 border-teal-200'
                    : 'bg-[#FAF9F5] border-[#E2DFD7] hover:bg-[#F5F4EF]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectSession(session.id)}
                  className="flex-1 min-w-0 text-left"
                >
                  <p className="text-xs font-semibold text-[#141517] truncate">{session.title}</p>
                  <p className="text-[11px] text-zinc-500 truncate">
                    {roleLabel} · {session.messages.length} msgs
                  </p>
                </button>
                {sessions.length > 1 && (
                  <button
                    type="button"
                    onClick={() => onDeleteSession(session.id)}
                    aria-label={`Delete chat ${session.title}`}
                    className="p-1 text-zinc-400 hover:text-red-600 rounded shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {activeSession && (
          <div className="pt-3 border-t border-[#E2DFD7] space-y-3">
            <div className="space-y-1">
              <label htmlFor="chat-role-select" className="block text-xs font-medium text-zinc-700">
                Assistant role
              </label>
              <select
                id="chat-role-select"
                value={activeSession.roleId}
                onChange={(e) =>
                  onChangeSessionConfig({
                    roleId: e.target.value as ChatbotRoleId,
                    model: activeSession.model,
                  })
                }
                className="w-full h-9 px-2.5 text-xs bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E]"
              >
                {ROLE_OPTIONS.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-zinc-500 leading-relaxed">{activeRole.hint}</p>
            </div>

            <div className="space-y-1">
              <label htmlFor="chat-model-select" className="block text-xs font-medium text-zinc-700">
                Gemini model
              </label>
              <select
                id="chat-model-select"
                value={activeSession.model}
                onChange={(e) =>
                  onChangeSessionConfig({
                    roleId: activeSession.roleId,
                    model: e.target.value as ChatbotModelId,
                  })
                }
                className="w-full h-9 px-2.5 text-xs bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E]"
              >
                {MODEL_OPTIONS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            <label className="inline-flex items-start gap-2 text-xs text-zinc-700 cursor-pointer">
              <input
                type="checkbox"
                checked={includeContext}
                onChange={(e) => setIncludeContext(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded border-zinc-300 text-[#0F766E] focus:ring-[#0F766E]"
              />
              <span>
                Share active campaign &amp; {prospects.length} pipeline prospects as context
              </span>
            </label>
          </div>
        )}
      </section>

      <section
        aria-label="Gemini chat thread"
        className="lg:col-span-8 bg-white border border-[#E2DFD7] rounded-xl flex flex-col min-h-[540px] max-h-[680px]"
      >
        <div className="px-5 py-3.5 border-b border-[#E2DFD7] flex items-center justify-between gap-3 bg-[#FAF9F5]/60">
          <div className="min-w-0">
            <h2 className="font-display text-sm font-semibold text-[#141517] truncate">
              {activeSession?.title || 'AI Copilot'}
            </h2>
            <p className="text-xs text-zinc-500 truncate">
              Role: {activeRole.label} · Campaign: {activeCampaign.name}
            </p>
          </div>
        </div>

        <div ref={messagesContainerRef} className="flex-1 overflow-y-auto p-5 space-y-4">
          {(!activeSession || activeSession.messages.length === 0) && (
            <div className="space-y-4 py-4">
              <div className="bg-[#FAF9F5] border border-[#E2DFD7] rounded-xl p-4 space-y-1.5">
                <p className="text-sm font-semibold text-[#141517]">
                  Ask your Make &amp; AI Outreach Copilot
                </p>
                <p className="text-xs text-zinc-600 leading-relaxed">
                  Brainstorm Make.com workflows, refine cold email or Instagram DM copy, or prep for client replies with full multi-turn conversation memory.
                </p>
              </div>
              <div className="space-y-2">
                <p className="text-xs font-medium text-zinc-500">Suggested prompts</p>
                <div className="grid grid-cols-1 gap-2">
                  {QUICK_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => void onSendMessage(prompt, includeContext)}
                      disabled={isSending}
                      className="text-left text-xs text-zinc-700 bg-white hover:bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg px-3.5 py-2.5 transition-colors disabled:opacity-50"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {activeSession?.messages.map((msg) => {
            const isUser = msg.role === 'user';
            return (
              <div
                key={msg.id}
                className={`flex items-start gap-3 ${isUser ? 'justify-end' : 'justify-start'}`}
              >
                {!isUser && (
                  <div className="w-7 h-7 rounded-lg bg-teal-50 text-[#0F766E] border border-teal-200 flex items-center justify-center shrink-0 mt-0.5">
                    <Bot className="w-4 h-4" aria-hidden="true" />
                  </div>
                )}
                <div
                  className={`max-w-[85%] rounded-xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap ${
                    isUser
                      ? 'bg-[#0F766E] text-white'
                      : 'bg-[#FAF9F5] border border-[#E2DFD7] text-[#141517]'
                  }`}
                >
                  <p>{msg.text}</p>
                  {msg.model && !isUser && (
                    <p className="mt-1.5 text-[11px] text-zinc-400 font-mono">{msg.model}</p>
                  )}
                </div>
                {isUser && (
                  <div className="w-7 h-7 rounded-lg bg-[#141517] text-white flex items-center justify-center shrink-0 mt-0.5">
                    <UserIcon className="w-4 h-4" aria-hidden="true" />
                  </div>
                )}
              </div>
            );
          })}

          {isSending && (
            <div className="flex items-center gap-2.5 text-xs text-zinc-500">
              <Loader2 className="w-4 h-4 animate-spin text-[#0F766E]" aria-hidden="true" />
              <span>Gemini is thinking...</span>
            </div>
          )}
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="mx-5 mb-3 px-3.5 py-2.5 bg-red-50 border border-red-200 rounded-lg flex items-center justify-between gap-2 text-xs text-red-800"
          >
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={onDismissError}
              className="font-medium underline whitespace-nowrap shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="p-4 border-t border-[#E2DFD7]">
          <div className="flex items-end gap-2">
            <label htmlFor="copilot-chat-input" className="sr-only">
              Message Gemini Copilot
            </label>
            <textarea
              id="copilot-chat-input"
              rows={2}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSubmit(e);
                }
              }}
              placeholder="Ask about outreach angles, Make.com workflows, or prospect strategy..."
              maxLength={4000}
              className="flex-1 px-3 py-2 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white resize-none"
            />
            <button
              type="submit"
              disabled={isSending || !inputText.trim()}
              aria-label="Send chat message"
              className="h-10 px-4 text-xs font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-40 disabled:cursor-not-allowed rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Send</span>
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
