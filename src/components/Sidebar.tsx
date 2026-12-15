import {
  MailCheck,
  MessageSquareText,
  Plus,
  Send,
  Settings,
  Sparkles,
  Users,
  X,
  Zap,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type { Campaign } from '../types/agent.ts';
import { GoogleSignInButton } from './GoogleSignInButton.tsx';

export type WorkspaceView =
  | 'pipeline'
  | 'queue'
  | 'autopilot'
  | 'sent'
  | 'copilot'
  | 'match'
  | 'setup';

interface SidebarProps {
  activeView: WorkspaceView;
  onSelectView: (view: WorkspaceView) => void;
  campaigns: Campaign[];
  activeCampaignId: string;
  onSelectCampaign: (campaignId: string) => void;
  onOpenNewCampaign: () => void;
  autopilotEnabled: boolean;
  user: User | null;
  hasGmailToken: boolean;
  isSigningIn: boolean;
  isRestoringGmail: boolean;
  keepGmailSignedIn: boolean;
  onToggleKeepGmailSignedIn: (checked: boolean) => void;
  onSignIn: () => void;
  onSignOut: () => void;
  facebookConfigured: boolean;
  facebookConnected: boolean;
  facebookUserName: string;
  facebookPagesCount: number;
  isConnectingFacebook: boolean;
  onConnectFacebook: () => void;
  onDisconnectFacebook: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  counts: {
    pipeline: number;
    queue: number;
    sent: number;
    keywords: number;
  };
}

export function Sidebar({
  activeView,
  onSelectView,
  campaigns,
  activeCampaignId,
  onSelectCampaign,
  onOpenNewCampaign,
  autopilotEnabled,
  user,
  hasGmailToken,
  isSigningIn,
  isRestoringGmail,
  keepGmailSignedIn,
  onToggleKeepGmailSignedIn,
  onSignIn,
  onSignOut,
  facebookConfigured,
  facebookConnected,
  facebookUserName,
  facebookPagesCount,
  isConnectingFacebook,
  onConnectFacebook,
  onDisconnectFacebook,
  mobileOpen,
  onCloseMobile,
  counts,
}: SidebarProps) {
  const navItems: Array<{
    id: WorkspaceView;
    label: string;
    icon: typeof Users;
    count?: number;
    liveDot?: boolean;
  }> = [
    { id: 'pipeline', label: 'Prospect Pipeline', icon: Users, count: counts.pipeline },
    { id: 'queue', label: 'Outreach Queue', icon: Send, count: counts.queue },
    {
      id: 'autopilot',
      label: 'Autopilot',
      icon: Zap,
      count: counts.keywords,
      liveDot: autopilotEnabled,
    },
    { id: 'sent', label: 'Sent & Replies', icon: MailCheck, count: counts.sent },
    { id: 'copilot', label: 'AI Copilot', icon: MessageSquareText },
    { id: 'match', label: 'Smart Match', icon: Sparkles },
    { id: 'setup', label: 'Campaign Setup', icon: Settings },
  ];

  const sidebarBody = (
    <div className="flex flex-col h-full bg-[#141517] text-zinc-200 border-r border-[#26282C] w-[264px]">
      <div className="h-14 px-5 flex items-center justify-between border-b border-[#26282C] shrink-0">
        <a
          href="/"
          className="flex items-center gap-2.5 font-display text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0"
        >
          <span
            className="w-2.5 h-2.5 rounded-sm bg-[#2DD4BF] inline-block shrink-0"
            aria-hidden="true"
          />
          <span>ProspectFlow</span>
        </a>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation"
          className="lg:hidden p-1.5 text-zinc-400 hover:text-white rounded-md"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-4 border-b border-[#26282C] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="sidebar-campaign-select"
            className="text-[11px] font-medium uppercase tracking-wider text-zinc-400"
          >
            Active Campaign
          </label>
          <button
            type="button"
            onClick={onOpenNewCampaign}
            className="inline-flex items-center gap-1 text-xs font-medium text-[#2DD4BF] hover:text-teal-300 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            New
          </button>
        </div>
        <select
          id="sidebar-campaign-select"
          value={activeCampaignId}
          onChange={(e) => onSelectCampaign(e.target.value)}
          className="w-full h-9 px-2.5 text-sm font-medium text-white bg-[#1C1E22] border border-[#2C2F36] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2DD4BF]/25 focus:border-[#2DD4BF]"
        >
          {campaigns.map((c) => (
            <option key={c.id} value={c.id} className="bg-[#1C1E22] text-white">
              {c.name}
            </option>
          ))}
        </select>
      </div>

      <nav className="flex-1 p-3 space-y-1 overflow-y-auto" aria-label="Workspace navigation">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectView(item.id);
                onCloseMobile();
              }}
              className={`w-full flex items-center justify-between px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 border-l-2 ${
                isActive
                  ? 'bg-[#22252A] text-white border-[#2DD4BF]'
                  : 'text-zinc-400 border-transparent hover:bg-[#1C1E22] hover:text-zinc-100'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    isActive ? 'text-[#2DD4BF]' : 'text-zinc-400'
                  }`}
                  aria-hidden="true"
                />
                <span className="truncate">{item.label}</span>
                {item.liveDot && (
                  <span
                    className="w-1.5 h-1.5 rounded-full bg-[#2DD4BF] shrink-0"
                    title="Autopilot armed"
                  />
                )}
              </span>
              {typeof item.count === 'number' && (
                <span
                  className={`font-mono text-xs tabular-nums ${
                    isActive ? 'text-zinc-200' : 'text-zinc-500'
                  }`}
                >
                  {item.count}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="p-4 border-t border-[#26282C] space-y-3 bg-[#101113]">
        {user ? (
          <div className="space-y-2.5">
            <div className="space-y-0.5">
              <p className="text-xs font-medium text-white truncate">
                {user.displayName || user.email}
              </p>
              <p className="text-xs text-zinc-400 truncate">{user.email}</p>
            </div>
            {isRestoringGmail ? (
              <p className="text-xs text-[#2DD4BF] leading-relaxed">
                Restoring Gmail session...
              </p>
            ) : !hasGmailToken ? (
              <div className="space-y-2">
                <p className="text-xs text-amber-300/90 leading-relaxed">
                  Click below to refresh live Gmail sending for your signed-in account.
                </p>
                <GoogleSignInButton
                  onClick={onSignIn}
                  disabled={isSigningIn}
                  label={isSigningIn ? 'Connecting...' : 'Reconnect Gmail'}
                />
                <div className="flex items-center justify-end">
                  <button
                    type="button"
                    onClick={onSignOut}
                    className="text-xs text-zinc-400 hover:text-white underline underline-offset-2 whitespace-nowrap shrink-0"
                  >
                    Sign out
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between text-xs text-zinc-400 pt-1">
                <span className="font-medium text-emerald-400">Gmail connected</span>
                <button
                  type="button"
                  onClick={onSignOut}
                  className="text-zinc-400 hover:text-white underline underline-offset-2 whitespace-nowrap shrink-0"
                >
                  Sign out
                </button>
              </div>
            )}
            <label className="flex items-center gap-2 text-[11px] text-zinc-400 cursor-pointer select-none pt-0.5">
              <input
                type="checkbox"
                checked={keepGmailSignedIn}
                onChange={(e) => onToggleKeepGmailSignedIn(e.target.checked)}
                className="w-3.5 h-3.5 rounded border-zinc-600 bg-[#1C1E22] text-[#2DD4BF] focus:ring-[#2DD4BF]"
              />
              <span>Keep Gmail signed in</span>
            </label>
          </div>
        ) : (
          <div className="space-y-2.5">
            <p className="text-xs text-zinc-400 leading-relaxed">
              Sign in with Google to sync prospects and send automated outreach via Gmail.
            </p>
            <GoogleSignInButton
              onClick={onSignIn}
              disabled={isSigningIn}
              label={isSigningIn ? 'Signing in...' : 'Sign in with Google'}
            />
            <label className="flex items-center gap-2 text-[11px] text-zinc-400 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={keepGmailSignedIn}
                onChange={(e) => onToggleKeepGmailSignedIn(e.target.checked)}
                className="w-3.5 h-3.5 rounded border-zinc-600 bg-[#1C1E22] text-[#2DD4BF] focus:ring-[#2DD4BF]"
              />
              <span>Keep Gmail signed in</span>
            </label>
          </div>
        )}

        <div className="pt-2.5 border-t border-[#26282C] space-y-2">
          {facebookConnected ? (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-emerald-400 truncate">
                  FB: {facebookUserName || 'Connected'}
                </span>
                <button
                  type="button"
                  onClick={onDisconnectFacebook}
                  className="text-zinc-400 hover:text-white underline underline-offset-2 whitespace-nowrap shrink-0"
                >
                  Disconnect
                </button>
              </div>
              <p className="text-[11px] text-zinc-400">
                {facebookPagesCount > 0
                  ? `${facebookPagesCount} Messenger ${facebookPagesCount === 1 ? 'Page' : 'Pages'} linked`
                  : 'Connected (no Page linked)'}
              </p>
            </div>
          ) : (
            <div className="space-y-1.5">
              <button
                type="button"
                onClick={onConnectFacebook}
                disabled={isConnectingFacebook}
                className="w-full h-8 px-3 text-xs font-semibold text-white bg-[#1877F2] hover:bg-[#166FE5] disabled:opacity-50 rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <span>{isConnectingFacebook ? 'Connecting Facebook...' : 'Connect Facebook'}</span>
              </button>
              {!facebookConfigured && (
                <p className="text-[10px] text-zinc-500 leading-snug">
                  Set Meta App secrets in Settings for Page API DMs (m.me works anytime).
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block shrink-0">{sidebarBody}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-[#141517]/60"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-50 h-full">{sidebarBody}</aside>
        </div>
      )}
    </>
  );
}
