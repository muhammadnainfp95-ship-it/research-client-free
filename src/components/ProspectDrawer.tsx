import { useEffect, useState } from 'react';
import {
  ExternalLink,
  Globe,
  Loader2,
  Mail,
  Search,
  Send,
  Sparkles,
  Trash2,
  X,
  Youtube,
} from 'lucide-react';
import type { Prospect } from '../types/agent.ts';
import { isValidEmail, toSafeExternalHref } from '../utils/outreachLogic.ts';
import {
  buildYouTubeChannelVideosUrl,
  buildYouTubeWatchUrl,
  extractYouTubeChannelFromProspect,
  extractYouTubeHandle,
  extractYouTubeVideoId,
  hasUnresolvedTemplateTokens,
  normalizeYouTubeChannelUrl,
} from '../utils/youtubeHelpers.ts';

interface ProspectDrawerProps {
  prospect: Prospect;
  isDrafting: boolean;
  isEnriching?: boolean;
  isFindingEmail?: boolean;
  isFindingYouTubeVideo?: boolean;
  isRegeneratingYouTubeComment?: boolean;
  isPostingYouTube?: boolean;
  hasGoogleToken?: boolean;
  youtubeCommentStyle?: string;
  onClose: () => void;
  onSaveDraft: (updated: Prospect) => Promise<void> | void;
  onGenerateAiDraft: (prospect: Prospect) => Promise<void>;
  onEnrichFromWebsite?: (prospect: Prospect) => Promise<void>;
  onFindEmail?: (prospect: Prospect) => Promise<void>;
  onRequestSend: (prospect: Prospect) => void;
  onFindLatestYouTubeVideo?: (
    prospect: Prospect
  ) => Promise<{ videoId: string; videoUrl: string; videoTitle: string } | null>;
  onRegenerateYouTubeComment?: (
    prospect: Prospect,
    customPrompt: string,
    videoTitle?: string
  ) => Promise<string | null>;
  onPostYouTubeComment?: (
    prospect: Prospect,
    videoIdOverride?: string,
    videoTitle?: string
  ) => Promise<void>;
  onConnectGoogle?: () => void;
  onDelete: (prospect: Prospect) => void;
}

export function ProspectDrawer({
  prospect,
  isDrafting,
  isEnriching = false,
  isFindingEmail = false,
  isFindingYouTubeVideo = false,
  isRegeneratingYouTubeComment = false,
  isPostingYouTube = false,
  hasGoogleToken = false,
  youtubeCommentStyle = '',
  onClose,
  onSaveDraft,
  onGenerateAiDraft,
  onEnrichFromWebsite,
  onFindEmail,
  onRequestSend,
  onFindLatestYouTubeVideo,
  onRegenerateYouTubeComment,
  onPostYouTubeComment,
  onConnectGoogle,
  onDelete,
}: ProspectDrawerProps) {
  const resolveInitialTab = (p: Prospect): 'email' | 'youtube' => {
    if (!isValidEmail(p.email) && (extractYouTubeChannelFromProspect(p) || p.sourceEngine === 'youtube')) {
      return 'youtube';
    }
    return 'email';
  };

  const [channelTab, setChannelTab] = useState<'email' | 'youtube'>(() =>
    resolveInitialTab(prospect)
  );
  const [contactName, setContactName] = useState(prospect.contactName);
  const [contactRole, setContactRole] = useState(prospect.contactRole);
  const [email, setEmail] = useState(prospect.email);
  const [youtubeChannelUrl, setYoutubeChannelUrl] = useState(
    extractYouTubeChannelFromProspect(prospect)
  );
  const [youtubeVideoInput, setYoutubeVideoInput] = useState(prospect.youtubeVideoId ?? '');
  const [resolvedVideoTitle, setResolvedVideoTitle] = useState('');
  const [customYtPrompt, setCustomYtPrompt] = useState('');
  const [emailSubject, setEmailSubject] = useState(prospect.emailSubject);
  const [emailBody, setEmailBody] = useState(prospect.emailBody);
  const [youtubeComment, setYoutubeComment] = useState(prospect.youtubeComment ?? '');
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  useEffect(() => {
    setChannelTab(resolveInitialTab(prospect));
    setResolvedVideoTitle('');
    setCustomYtPrompt('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prospect.id]);

  useEffect(() => {
    setContactName(prospect.contactName);
    setContactRole(prospect.contactRole);
    setEmail(prospect.email);
    setYoutubeChannelUrl(extractYouTubeChannelFromProspect(prospect));
    setYoutubeVideoInput(prospect.youtubeVideoId ?? '');
    setEmailSubject(prospect.emailSubject);
    setEmailBody(prospect.emailBody);
    setYoutubeComment(prospect.youtubeComment ?? '');
    setSaveError('');
  }, [prospect]);

  const emailIsValid = isValidEmail(email);

  const normalizedYtChannelUrl =
    normalizeYouTubeChannelUrl(youtubeChannelUrl) ||
    normalizeYouTubeChannelUrl(prospect.website) ||
    normalizeYouTubeChannelUrl(prospect.sourceUrl);
  const cleanYtHandle =
    extractYouTubeHandle(normalizedYtChannelUrl || youtubeChannelUrl) ||
    prospect.youtubeHandle ||
    '';
  const resolvedVideoId = extractYouTubeVideoId(youtubeVideoInput);
  const ytTargetUrl =
    buildYouTubeWatchUrl(resolvedVideoId) ||
    buildYouTubeChannelVideosUrl(normalizedYtChannelUrl) ||
    normalizedYtChannelUrl;

  const safeWebsiteHref = toSafeExternalHref(prospect.website);
  const safeSourceHref = toSafeExternalHref(prospect.sourceUrl);

  const canSendEmail =
    emailIsValid &&
    Boolean(emailSubject.trim()) &&
    Boolean(emailBody.trim()) &&
    prospect.status !== 'archived';

  const canPostYouTube =
    (Boolean(normalizedYtChannelUrl) || Boolean(resolvedVideoId)) &&
    youtubeComment.trim().length >= 5 &&
    !hasUnresolvedTemplateTokens(youtubeComment) &&
    prospect.status !== 'archived';

  const buildMergedProspect = (nextStatus?: Prospect['status']): Prospect => {
    const targetStatus =
      nextStatus ??
      (prospect.status === 'discovered' && emailSubject.trim() && emailBody.trim()
        ? 'drafted'
        : prospect.status);

    const trimmedComment = youtubeComment.trim();
    const nextYtStatus =
      prospect.youtubeStatus === 'commented'
        ? 'commented'
        : (normalizedYtChannelUrl || resolvedVideoId) &&
          trimmedComment.length >= 5 &&
          !hasUnresolvedTemplateTokens(trimmedComment)
        ? 'drafted'
        : 'none';

    return {
      ...prospect,
      contactName: contactName.trim(),
      contactRole: contactRole.trim(),
      email: email.trim(),
      instagramHandle: prospect.instagramHandle,
      youtubeChannelUrl: normalizedYtChannelUrl,
      youtubeHandle: cleanYtHandle,
      youtubeVideoId: resolvedVideoId,
      youtubeComment: trimmedComment,
      youtubeStatus: nextYtStatus,
      youtubeCommentedAtIso: prospect.youtubeCommentedAtIso ?? '',
      youtubeCommentId: prospect.youtubeCommentId ?? '',
      emailSubject: emailSubject.trim(),
      emailBody: emailBody.trim(),
      instagramMessage: prospect.instagramMessage,
      instagramStatus: prospect.instagramStatus,
      status: targetStatus,
    };
  };

  const handleSave = async (nextStatus?: Prospect['status']) => {
    setIsSaving(true);
    setSaveError('');
    try {
      await onSaveDraft(buildMergedProspect(nextStatus));
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save draft changes.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleSendClick = async () => {
    const merged = buildMergedProspect(
      prospect.status === 'discovered' ? 'drafted' : prospect.status
    );
    setIsSaving(true);
    setSaveError('');
    try {
      await onSaveDraft(merged);
      onRequestSend(merged);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save draft before sending.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleFindLatestVideoClick = async () => {
    if (!onFindLatestYouTubeVideo) return;
    const merged = buildMergedProspect();
    setSaveError('');
    const info = await onFindLatestYouTubeVideo(merged);
    if (info) {
      setYoutubeVideoInput(info.videoId);
      setResolvedVideoTitle(info.videoTitle);
    }
  };

  const handleCustomizeRegenerateClick = async () => {
    if (!onRegenerateYouTubeComment) return;
    const merged = buildMergedProspect();
    setSaveError('');
    const regenerated = await onRegenerateYouTubeComment(
      merged,
      customYtPrompt.trim(),
      resolvedVideoTitle || undefined
    );
    if (regenerated) {
      setYoutubeComment(regenerated);
    }
  };

  const handlePostYouTubeClick = async () => {
    if (!onPostYouTubeComment) return;
    const merged = buildMergedProspect();
    setIsSaving(true);
    setSaveError('');
    try {
      await onSaveDraft(merged);
      await onPostYouTubeComment(
        merged,
        resolvedVideoId || undefined,
        resolvedVideoTitle || undefined
      );
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to post YouTube comment.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <aside
      aria-label={`Prospect details for ${prospect.companyName}`}
      className="bg-white border border-[#E2DFD7] rounded-xl p-4 flex flex-col gap-3 h-fit"
    >
      <div className="flex items-start justify-between gap-3 border-b border-[#E2DFD7] pb-4">
        <div className="min-w-0">
          <h2 className="font-display text-base font-semibold text-[#141517] truncate">
            {prospect.companyName}
          </h2>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-500 mt-1">
            <span>{prospect.location || 'Web prospect'}</span>
            {safeWebsiteHref && (
              <>
                <span aria-hidden="true">·</span>
                <a
                  href={safeWebsiteHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#0F766E] hover:underline inline-flex items-center gap-1"
                >
                  <span>
                    {prospect.website.includes('youtube.com') ? 'YouTube Channel' : 'Website'}
                  </span>
                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                </a>
              </>
            )}
            {normalizedYtChannelUrl && !prospect.website.includes('youtube.com') && (
              <>
                <span aria-hidden="true">·</span>
                <a
                  href={normalizedYtChannelUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-red-600 hover:underline inline-flex items-center gap-1"
                >
                  <span>{cleanYtHandle || 'YouTube'}</span>
                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                </a>
              </>
            )}
            {safeSourceHref &&
              prospect.sourceUrl.replace(/\/+$/, '') !== prospect.website.replace(/\/+$/, '') && (
                <>
                  <span aria-hidden="true">·</span>
                  <a
                    href={safeSourceHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-zinc-600 hover:underline"
                  >
                    {prospect.sourceUrl.includes('youtube.com') ? 'YouTube Channel' : 'Source page'}
                  </a>
                </>
              )}
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label={`Close ${prospect.companyName} details`}
          className="p-1.5 text-zinc-400 hover:text-[#141517] rounded-md shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {prospect.fitReason && (
        <div className="text-xs text-zinc-600 bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg p-3 leading-relaxed">
          <span className="font-semibold text-[#141517]">Why they match: </span>
          {prospect.fitReason}
        </div>
      )}

      {prospect.replySnippet && (
        <div className="text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg p-3 leading-relaxed">
          <span className="font-semibold">Latest reply: </span>
          {prospect.replySnippet}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <label htmlFor="drawer-contact-name" className="block text-xs font-medium text-zinc-700">
            Contact name
          </label>
          <input
            id="drawer-contact-name"
            type="text"
            value={contactName}
            onChange={(e) => setContactName(e.target.value)}
            placeholder="e.g. Hannah Lin"
            className="w-full h-9 px-3 text-sm bg-white border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E]"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="drawer-contact-role" className="block text-xs font-medium text-zinc-700">
            Role
          </label>
          <input
            id="drawer-contact-role"
            type="text"
            value={contactRole}
            onChange={(e) => setContactRole(e.target.value)}
            placeholder="e.g. Founder"
            className="w-full h-9 px-3 text-sm bg-white border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E]"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="drawer-contact-email" className="block text-xs font-medium text-zinc-700">
              Recipient email
            </label>
            {onFindEmail && (
              <button
                type="button"
                onClick={() => void onFindEmail(prospect)}
                disabled={isFindingEmail || isEnriching || isDrafting}
                className="text-xs font-medium text-[#0F766E] hover:underline inline-flex items-center gap-1 whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                {isFindingEmail ? (
                  <>
                    <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                    <span>Finding...</span>
                  </>
                ) : (
                  <span>{emailIsValid ? 'Re-scan email' : 'Find email'}</span>
                )}
              </button>
            )}
          </div>
          <input
            id="drawer-contact-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="founder@company.com"
            className={`w-full h-9 px-3 text-sm font-mono bg-white border rounded-lg focus:outline-none focus:ring-2 ${
              email && !emailIsValid
                ? 'border-red-300 focus:ring-red-500/20 focus:border-red-500'
                : 'border-[#E2DFD7] focus:ring-teal-700/20 focus:border-[#0F766E]'
            }`}
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="drawer-youtube-channel" className="block text-xs font-medium text-zinc-700">
            YouTube Channel URL or @handle
          </label>
          <input
            id="drawer-youtube-channel"
            type="text"
            value={youtubeChannelUrl}
            onChange={(e) => setYoutubeChannelUrl(e.target.value)}
            placeholder="https://youtube.com/@channelhandle or @channelhandle"
            className="w-full h-9 px-3 text-sm font-mono bg-white border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E]"
          />
        </div>
      </div>

      <div className="pt-2 border-t border-[#E2DFD7] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            className="inline-flex items-center gap-1 p-1 bg-[#F5F4EF] border border-[#E2DFD7] rounded-lg overflow-x-auto max-w-full"
            role="tablist"
            aria-label="Outreach channel"
          >
            <button
              type="button"
              role="tab"
              aria-selected={channelTab === 'email'}
              onClick={() => setChannelTab('email')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                channelTab === 'email'
                  ? 'bg-white text-[#141517] shadow-sm border border-[#E2DFD7]'
                  : 'text-zinc-600 hover:text-[#141517]'
              }`}
            >
              <Mail className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Email</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={channelTab === 'youtube'}
              onClick={() => setChannelTab('youtube')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                channelTab === 'youtube'
                  ? 'bg-white text-[#141517] shadow-sm border border-[#E2DFD7]'
                  : 'text-zinc-600 hover:text-[#141517]'
              }`}
            >
              <Youtube className="w-3.5 h-3.5 text-red-600" aria-hidden="true" />
              <span>YouTube Comment</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            {prospect.website && onEnrichFromWebsite && (
              <button
                type="button"
                onClick={() => void onEnrichFromWebsite(prospect)}
                disabled={isEnriching || isDrafting || isFindingEmail}
                className="h-8 px-2.5 text-xs font-medium text-[#141517] bg-[#F5F4EF] hover:bg-[#EAE7DF] border border-[#D6D3CB] rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                {isEnriching ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Globe className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>{isEnriching ? 'Scanning...' : 'Scan Site'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                onGenerateAiDraft({
                  ...prospect,
                  contactName,
                  contactRole,
                  email,
                  youtubeChannelUrl: normalizedYtChannelUrl,
                  youtubeHandle: cleanYtHandle,
                })
              }
              disabled={isDrafting || isEnriching || isFindingEmail}
              className="h-8 px-3 text-xs font-medium text-[#0F766E] bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              {isDrafting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>{isDrafting ? 'Drafting...' : 'Draft All with AI'}</span>
            </button>
          </div>
        </div>

        {channelTab === 'email' ? (
          <>
            {!emailIsValid && (
              <p className="text-xs text-amber-700">
                Enter a valid business email address before sending via Gmail.
              </p>
            )}
            <div className="space-y-1">
              <label htmlFor="drawer-email-subject" className="block text-xs font-medium text-zinc-700">
                Subject
              </label>
              <input
                id="drawer-email-subject"
                type="text"
                value={emailSubject}
                onChange={(e) => setEmailSubject(e.target.value)}
                placeholder="Quick question about your team"
                maxLength={200}
                className="w-full h-9 px-3 text-sm bg-white border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E]"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="drawer-email-body" className="block text-xs font-medium text-zinc-700">
                Message
              </label>
              <textarea
                id="drawer-email-body"
                rows={6}
                value={emailBody}
                onChange={(e) => setEmailBody(e.target.value)}
                placeholder="Write or generate a personalized outreach message..."
                maxLength={4000}
                className="w-full p-3 text-sm bg-white border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] resize-y leading-relaxed"
              />
            </div>
          </>
        ) : (
          <div className="space-y-3">
            {!normalizedYtChannelUrl && !resolvedVideoId && (
              <p className="text-xs text-amber-700">
                Add a YouTube channel URL/@handle above (or paste a video URL below) to target their latest upload.
              </p>
            )}

            <div className="bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="drawer-yt-video-id"
                  className="text-xs font-semibold text-[#141517]"
                >
                  Target YouTube Video (URL or ID)
                </label>
                {onFindLatestYouTubeVideo && normalizedYtChannelUrl && (
                  <button
                    type="button"
                    onClick={() => void handleFindLatestVideoClick()}
                    disabled={isFindingYouTubeVideo || isPostingYouTube}
                    className="h-7 px-2.5 text-[11px] font-medium text-[#141517] bg-white hover:bg-[#F5F4EF] border border-[#D6D3CB] rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    {isFindingYouTubeVideo ? (
                      <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                    ) : (
                      <Search className="w-3 h-3 text-red-600" aria-hidden="true" />
                    )}
                    <span>{isFindingYouTubeVideo ? 'Finding...' : 'Find Latest Video'}</span>
                  </button>
                )}
              </div>

              <input
                id="drawer-yt-video-id"
                type="text"
                value={youtubeVideoInput}
                onChange={(e) => setYoutubeVideoInput(e.target.value)}
                placeholder="Auto-resolves latest channel video on post, or paste watch URL / ID"
                maxLength={240}
                className="w-full h-8 px-2.5 text-xs font-mono bg-white border border-[#E2DFD7] rounded-md focus:outline-none focus:border-[#0F766E]"
              />

              {(resolvedVideoTitle || resolvedVideoId) && (
                <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-600">
                  <span className="truncate">
                    {resolvedVideoTitle ? `Video: ${resolvedVideoTitle}` : `Video ID: ${resolvedVideoId}`}
                  </span>
                  {resolvedVideoId && (
                    <a
                      href={buildYouTubeWatchUrl(resolvedVideoId)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-red-600 hover:underline inline-flex items-center gap-1 shrink-0"
                    >
                      <span>Watch</span>
                      <ExternalLink className="w-2.5 h-2.5" aria-hidden="true" />
                    </a>
                  )}
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="drawer-yt-custom-prompt" className="block text-xs font-medium text-zinc-700">
                Customize comment angle / instruction (optional)
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  id="drawer-yt-custom-prompt"
                  type="text"
                  value={customYtPrompt}
                  onChange={(e) => setCustomYtPrompt(e.target.value)}
                  placeholder={
                    youtubeCommentStyle
                      ? `Campaign default: ${youtubeCommentStyle.slice(0, 68)}...`
                      : 'e.g. Mention {video} and ask about their workflow automation setup'
                  }
                  maxLength={320}
                  className="flex-1 h-8 px-2.5 text-xs bg-[#FAF9F5] border border-[#E2DFD7] rounded-md focus:outline-none focus:border-[#0F766E] focus:bg-white"
                />
                {onRegenerateYouTubeComment && (
                  <button
                    type="button"
                    onClick={() => void handleCustomizeRegenerateClick()}
                    disabled={
                      isRegeneratingYouTubeComment ||
                      isDrafting ||
                      (!normalizedYtChannelUrl && !prospect.website)
                    }
                    className="h-8 px-3 text-xs font-medium text-[#0F766E] bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-md inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    {isRegeneratingYouTubeComment ? (
                      <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                    ) : (
                      <Sparkles className="w-3 h-3" aria-hidden="true" />
                    )}
                    <span>
                      {isRegeneratingYouTubeComment
                        ? 'Customizing...'
                        : 'Customize & Regenerate'}
                    </span>
                  </button>
                )}
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="drawer-yt-comment" className="block text-xs font-medium text-zinc-700">
                  Customized YouTube Comment
                </label>
                {prospect.youtubeStatus === 'commented' && (
                  <span className="text-xs font-medium text-emerald-700">
                    Comment posted on YouTube
                  </span>
                )}
              </div>
              <textarea
                id="drawer-yt-comment"
                rows={4}
                value={youtubeComment}
                onChange={(e) => setYoutubeComment(e.target.value)}
                placeholder="Write or customize your YouTube video comment..."
                maxLength={1000}
                className="w-full p-3 text-sm bg-white border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] resize-y leading-relaxed"
              />
            </div>

            {!hasGoogleToken && onConnectGoogle && (
              <div className="flex items-center justify-between gap-2 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-900">
                <span>Connect Google with YouTube permissions to post directly via API.</span>
                <button
                  type="button"
                  onClick={onConnectGoogle}
                  className="font-semibold text-[#0F766E] hover:underline whitespace-nowrap shrink-0"
                >
                  Connect Google
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              {onPostYouTubeComment && (
                <button
                  type="button"
                  onClick={() => void handlePostYouTubeClick()}
                  disabled={!canPostYouTube || isPostingYouTube || isSaving}
                  className="h-9 px-3.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  {isPostingYouTube ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Send className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {isPostingYouTube ? 'Posting Comment...' : 'Post Comment via YouTube'}
                  </span>
                </button>
              )}

              {ytTargetUrl && (
                <a
                  href={ytTargetUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="h-9 px-3 text-xs font-medium text-[#141517] bg-[#F5F4EF] hover:bg-[#EAE7DF] border border-[#D6D3CB] rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <span>Watch Video</span>
                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                </a>
              )}
            </div>
          </div>
        )}
      </div>

      {saveError && (
        <p
          role="alert"
          className="text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg p-2.5"
        >
          {saveError}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#E2DFD7]">
        <button
          type="button"
          onClick={() => onDelete(prospect)}
          aria-label={`Remove ${prospect.companyName}`}
          className="h-9 px-3 text-xs font-medium text-red-700 hover:bg-red-50 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Remove</span>
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={isSaving}
            className="h-9 px-3.5 text-xs font-medium text-[#141517] bg-[#F5F4EF] hover:bg-[#EAE7DF] border border-[#D6D3CB] rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            {isSaving ? 'Saving...' : 'Save Draft'}
          </button>

          {channelTab === 'email' && (
            <button
              type="button"
              onClick={() => void handleSendClick()}
              disabled={!canSendEmail || isSaving}
              className="h-9 px-4 text-xs font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Send via Gmail</span>
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
