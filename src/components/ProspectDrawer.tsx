import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Globe,
  Instagram,
  Loader2,
  Mail,
  MessageCircle,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  FacebookPageSummary,
  FacebookThreadSummary,
  Prospect,
} from '../types/agent.ts';
import {
  buildInstagramDmUrl,
  buildInstagramProfileUrl,
  isValidEmail,
  normalizeInstagramHandle,
  toSafeExternalHref,
} from '../utils/outreachLogic.ts';
import {
  buildFacebookDmUrl,
  buildFacebookPageUrl,
  extractFacebookHandleFromProspect,
  isValidPsid,
  normalizeFacebookHandle,
} from '../utils/facebookHelpers.ts';

interface ProspectDrawerProps {
  prospect: Prospect;
  isDrafting: boolean;
  isEnriching?: boolean;
  isFindingEmail?: boolean;
  onClose: () => void;
  onSaveDraft: (updated: Prospect) => Promise<void> | void;
  onGenerateAiDraft: (prospect: Prospect) => Promise<void>;
  onEnrichFromWebsite?: (prospect: Prospect) => Promise<void>;
  onFindEmail?: (prospect: Prospect) => Promise<void>;
  onRequestSend: (prospect: Prospect) => void;
  onMarkInstagramSent?: (prospect: Prospect) => Promise<void> | void;
  onMarkFacebookSent?: (prospect: Prospect) => Promise<void> | void;
  onSendFacebookApi?: (prospect: Prospect, pageId: string, psid: string) => Promise<void>;
  facebookConnected?: boolean;
  facebookPages?: FacebookPageSummary[];
  selectedFacebookPageId?: string;
  onSelectFacebookPageId?: (pageId: string) => void;
  facebookThreads?: FacebookThreadSummary[];
  isLoadingFacebookThreads?: boolean;
  isSendingFacebookApi?: boolean;
  onLoadFacebookThreads?: (pageId: string) => Promise<void>;
  onConnectFacebook?: () => void;
  onDelete: (prospect: Prospect) => void;
}

export function ProspectDrawer({
  prospect,
  isDrafting,
  isEnriching = false,
  isFindingEmail = false,
  onClose,
  onSaveDraft,
  onGenerateAiDraft,
  onEnrichFromWebsite,
  onFindEmail,
  onRequestSend,
  onMarkInstagramSent,
  onMarkFacebookSent,
  onSendFacebookApi,
  facebookConnected = false,
  facebookPages = [],
  selectedFacebookPageId = '',
  onSelectFacebookPageId,
  facebookThreads = [],
  isLoadingFacebookThreads = false,
  isSendingFacebookApi = false,
  onLoadFacebookThreads,
  onConnectFacebook,
  onDelete,
}: ProspectDrawerProps) {
  const resolveInitialTab = (p: Prospect): 'email' | 'instagram' | 'facebook' => {
    if (!isValidEmail(p.email)) {
      if (extractFacebookHandleFromProspect(p) || p.facebookPsid || p.sourceEngine === 'facebook') {
        return 'facebook';
      }
      if (normalizeInstagramHandle(p.instagramHandle)) {
        return 'instagram';
      }
    }
    return 'email';
  };

  const [channelTab, setChannelTab] = useState<'email' | 'instagram' | 'facebook'>(() =>
    resolveInitialTab(prospect)
  );
  const [contactName, setContactName] = useState(prospect.contactName);
  const [contactRole, setContactRole] = useState(prospect.contactRole);
  const [email, setEmail] = useState(prospect.email);
  const [instagramHandle, setInstagramHandle] = useState(prospect.instagramHandle);
  const [facebookHandle, setFacebookHandle] = useState(
    extractFacebookHandleFromProspect(prospect)
  );
  const [facebookPsid, setFacebookPsid] = useState(prospect.facebookPsid ?? '');
  const [emailSubject, setEmailSubject] = useState(prospect.emailSubject);
  const [emailBody, setEmailBody] = useState(prospect.emailBody);
  const [instagramMessage, setInstagramMessage] = useState(prospect.instagramMessage);
  const [facebookMessage, setFacebookMessage] = useState(prospect.facebookMessage ?? '');
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [copiedIg, setCopiedIg] = useState(false);
  const [copiedFb, setCopiedFb] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Choose initial tab only when switching to a different prospect ID
  useEffect(() => {
    setChannelTab(resolveInitialTab(prospect));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prospect.id]);

  // Synchronize editable fields when prospect object updates
  useEffect(() => {
    setContactName(prospect.contactName);
    setContactRole(prospect.contactRole);
    setEmail(prospect.email);
    setInstagramHandle(prospect.instagramHandle);
    setFacebookHandle(extractFacebookHandleFromProspect(prospect));
    setFacebookPsid(prospect.facebookPsid ?? '');
    setEmailSubject(prospect.emailSubject);
    setEmailBody(prospect.emailBody);
    setInstagramMessage(prospect.instagramMessage);
    setFacebookMessage(prospect.facebookMessage ?? '');
    setSaveError('');
    setCopiedIg(false);
    setCopiedFb(false);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [prospect]);

  const emailIsValid = isValidEmail(email);
  const cleanIgHandle = normalizeInstagramHandle(instagramHandle);
  const igDmUrl = buildInstagramDmUrl(cleanIgHandle);
  const igProfileUrl = buildInstagramProfileUrl(cleanIgHandle);

  const cleanFbHandle = normalizeFacebookHandle(facebookHandle);
  const fbDmUrl = buildFacebookDmUrl(cleanFbHandle);
  const fbPageUrl = buildFacebookPageUrl(cleanFbHandle);
  const cleanFbPsid = facebookPsid.replace(/\D/g, '');
  const psidIsValid = isValidPsid(cleanFbPsid);
  const activeFbPageId = selectedFacebookPageId || facebookPages[0]?.id || '';

  const safeWebsiteHref = toSafeExternalHref(prospect.website);
  const safeSourceHref = toSafeExternalHref(prospect.sourceUrl);

  const canSendEmail =
    emailIsValid &&
    Boolean(emailSubject.trim()) &&
    Boolean(emailBody.trim()) &&
    prospect.status !== 'archived';

  const canMessageIg =
    Boolean(cleanIgHandle) &&
    Boolean(instagramMessage.trim()) &&
    prospect.status !== 'archived';

  const canMessageFb =
    (Boolean(cleanFbHandle) || psidIsValid) &&
    Boolean(facebookMessage.trim()) &&
    prospect.status !== 'archived';

  const canSendFbApi =
    facebookConnected &&
    Boolean(activeFbPageId) &&
    psidIsValid &&
    Boolean(facebookMessage.trim()) &&
    prospect.status !== 'archived';

  const buildMergedProspect = (nextStatus?: Prospect['status']): Prospect => {
    const targetStatus =
      nextStatus ??
      (prospect.status === 'discovered' && emailSubject.trim() && emailBody.trim()
        ? 'drafted'
        : prospect.status);

    const nextIgStatus =
      prospect.instagramStatus === 'sent'
        ? 'sent'
        : cleanIgHandle && instagramMessage.trim()
        ? 'drafted'
        : 'none';

    const nextFbStatus =
      prospect.facebookStatus === 'sent'
        ? 'sent'
        : (cleanFbHandle || cleanFbPsid) && facebookMessage.trim()
        ? 'drafted'
        : 'none';

    return {
      ...prospect,
      contactName: contactName.trim(),
      contactRole: contactRole.trim(),
      email: email.trim(),
      instagramHandle: cleanIgHandle,
      facebookHandle: cleanFbHandle,
      facebookPsid: cleanFbPsid,
      emailSubject: emailSubject.trim(),
      emailBody: emailBody.trim(),
      instagramMessage: instagramMessage.trim(),
      instagramStatus: nextIgStatus,
      facebookMessage: facebookMessage.trim(),
      facebookStatus: nextFbStatus,
      facebookSentAtIso: prospect.facebookSentAtIso ?? '',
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

  const triggerCopyFeedback = (channel: 'ig' | 'fb') => {
    if (channel === 'ig') {
      setCopiedIg(true);
      setCopiedFb(false);
    } else {
      setCopiedFb(true);
      setCopiedIg(false);
    }
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedIg(false);
      setCopiedFb(false);
      copyTimerRef.current = null;
    }, 3000);
  };

  const handleCopyIgMessage = async () => {
    if (!instagramMessage.trim()) return;
    try {
      await navigator.clipboard.writeText(instagramMessage.trim());
      triggerCopyFeedback('ig');
    } catch {
      // Clipboard may be restricted in some preview contexts
    }
  };

  const handleCopyFbMessage = async () => {
    if (!facebookMessage.trim()) return;
    try {
      await navigator.clipboard.writeText(facebookMessage.trim());
      triggerCopyFeedback('fb');
    } catch {
      // Clipboard may be restricted in some preview contexts
    }
  };

  const handleMarkIgSentClick = async () => {
    if (!onMarkInstagramSent) return;
    const merged = buildMergedProspect();
    setIsSaving(true);
    setSaveError('');
    try {
      await onSaveDraft(merged);
      await onMarkInstagramSent(merged);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to mark Instagram DM sent.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleMarkFbSentClick = async () => {
    if (!onMarkFacebookSent) return;
    const merged = buildMergedProspect();
    setIsSaving(true);
    setSaveError('');
    try {
      await onSaveDraft(merged);
      await onMarkFacebookSent(merged);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to mark Facebook DM sent.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleSendFbApiClick = async () => {
    if (!onSendFacebookApi || !activeFbPageId || !psidIsValid) return;
    const merged = buildMergedProspect();
    setIsSaving(true);
    setSaveError('');
    try {
      await onSaveDraft(merged);
      await onSendFacebookApi(merged, activeFbPageId, cleanFbPsid);
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : 'Unable to send Facebook Messenger message.'
      );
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
                    {prospect.website.includes('youtube.com')
                      ? 'YouTube Channel'
                      : prospect.website.includes('instagram.com')
                      ? 'Instagram Profile'
                      : prospect.website.includes('facebook.com') || prospect.website.includes('fb.com')
                      ? 'Facebook Page'
                      : 'Website'}
                  </span>
                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                </a>
              </>
            )}
            {igProfileUrl && (
              <>
                <span aria-hidden="true">·</span>
                <a
                  href={igProfileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#0F766E] hover:underline inline-flex items-center gap-1"
                >
                  <span>@{cleanIgHandle}</span>
                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                </a>
              </>
            )}
            {fbPageUrl && !prospect.website.includes('facebook.com') && (
              <>
                <span aria-hidden="true">·</span>
                <a
                  href={fbPageUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#1877F2] hover:underline inline-flex items-center gap-1"
                >
                  <span>fb/{cleanFbHandle}</span>
                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                </a>
              </>
            )}
            {safeSourceHref &&
              prospect.sourceUrl.replace(/\/+$/, '') !== prospect.website.replace(/\/+$/, '') &&
              !(
                cleanIgHandle &&
                normalizeInstagramHandle(prospect.sourceUrl) === cleanIgHandle &&
                prospect.website.includes('instagram.com')
              ) && (
                <>
                  <span aria-hidden="true">·</span>
                  <a
                    href={safeSourceHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-zinc-600 hover:underline"
                  >
                    {prospect.sourceUrl.includes('youtube.com')
                      ? 'YouTube Channel'
                      : prospect.sourceUrl.includes('instagram.com')
                      ? /\/reel\//i.test(prospect.sourceUrl)
                        ? 'Instagram Reel'
                        : /\/(p|tv)\//i.test(prospect.sourceUrl)
                        ? 'Instagram Post'
                        : 'Instagram Profile'
                      : prospect.sourceUrl.includes('facebook.com') ||
                        prospect.sourceUrl.includes('fb.com')
                      ? 'Facebook Page'
                      : 'Source page'}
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
          <label htmlFor="drawer-instagram-handle" className="block text-xs font-medium text-zinc-700">
            Instagram handle
          </label>
          <input
            id="drawer-instagram-handle"
            type="text"
            value={instagramHandle}
            onChange={(e) => setInstagramHandle(e.target.value)}
            placeholder="@companyhandle"
            className="w-full h-9 px-3 text-sm font-mono bg-white border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E]"
          />
        </div>
      </div>

      <div className="space-y-1">
        <label htmlFor="drawer-facebook-handle" className="block text-xs font-medium text-zinc-700">
          Facebook Page slug or URL
        </label>
        <input
          id="drawer-facebook-handle"
          type="text"
          value={facebookHandle}
          onChange={(e) => setFacebookHandle(e.target.value)}
          placeholder="https://facebook.com/companypage or page slug"
          className="w-full h-9 px-3 text-sm font-mono bg-white border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E]"
        />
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
              aria-selected={channelTab === 'instagram'}
              onClick={() => setChannelTab('instagram')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                channelTab === 'instagram'
                  ? 'bg-white text-[#141517] shadow-sm border border-[#E2DFD7]'
                  : 'text-zinc-600 hover:text-[#141517]'
              }`}
            >
              <Instagram className="w-3.5 h-3.5" aria-hidden="true" />
              <span>IG DM</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={channelTab === 'facebook'}
              onClick={() => setChannelTab('facebook')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                channelTab === 'facebook'
                  ? 'bg-white text-[#141517] shadow-sm border border-[#E2DFD7]'
                  : 'text-zinc-600 hover:text-[#141517]'
              }`}
            >
              <MessageCircle className="w-3.5 h-3.5 text-[#1877F2]" aria-hidden="true" />
              <span>Facebook DM</span>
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
                  instagramHandle: cleanIgHandle,
                  facebookHandle: cleanFbHandle,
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
              <span>{isDrafting ? 'Drafting...' : 'Draft with AI'}</span>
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
        ) : channelTab === 'instagram' ? (
          <div className="space-y-3">
            {!cleanIgHandle && (
              <p className="text-xs text-amber-700">
                Add an Instagram handle above (or click Scan Site) to open their DM thread.
              </p>
            )}
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="drawer-ig-message" className="block text-xs font-medium text-zinc-700">
                  Instagram DM
                </label>
                {prospect.instagramStatus === 'sent' && (
                  <span className="text-xs font-medium text-emerald-700">
                    DM marked sent
                  </span>
                )}
              </div>
              <textarea
                id="drawer-ig-message"
                rows={4}
                value={instagramMessage}
                onChange={(e) => setInstagramMessage(e.target.value)}
                placeholder="Write or generate a short, conversational Instagram DM..."
                maxLength={1000}
                className="w-full p-3 text-sm bg-white border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] resize-y leading-relaxed"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {igDmUrl ? (
                <a
                  href={igDmUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => void handleCopyIgMessage()}
                  className={`h-9 px-3.5 text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                    canMessageIg
                      ? 'text-white bg-[#0F766E] hover:bg-[#115E59]'
                      : 'text-[#141517] bg-[#F5F4EF] hover:bg-[#EAE7DF]'
                  }`}
                >
                  {copiedIg ? (
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>{copiedIg ? 'Copied — Opening IG DM' : 'Copy & Open IG DM'}</span>
                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                </a>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleCopyIgMessage()}
                  disabled={!instagramMessage.trim()}
                  className="h-9 px-3.5 text-xs font-medium text-[#141517] bg-[#F5F4EF] hover:bg-[#EAE7DF] disabled:opacity-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{copiedIg ? 'Copied DM' : 'Copy DM'}</span>
                </button>
              )}

              {onMarkInstagramSent && (
                <button
                  type="button"
                  onClick={() => void handleMarkIgSentClick()}
                  disabled={!canMessageIg || isSaving || prospect.instagramStatus === 'sent'}
                  className="h-9 px-3.5 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  {prospect.instagramStatus === 'sent' ? 'Sent on Instagram' : 'Mark DM Sent'}
                </button>
              )}
            </div>

            <p className="text-[11px] text-zinc-500 leading-relaxed">
              Instagram blocks free APIs from auto-sending unsolicited cold DMs. Copy & Open IG DM copies your tailored message and opens their direct thread so you can send in one paste.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {!cleanFbHandle && !psidIsValid && (
              <p className="text-xs text-amber-700">
                Add a Facebook Page slug/URL above or link a Page Inbox recipient PSID below.
              </p>
            )}

            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="drawer-fb-message" className="block text-xs font-medium text-zinc-700">
                  Facebook Messenger DM
                </label>
                {prospect.facebookStatus === 'sent' && (
                  <span className="text-xs font-medium text-emerald-700">
                    Facebook DM sent
                  </span>
                )}
              </div>
              <textarea
                id="drawer-fb-message"
                rows={4}
                value={facebookMessage}
                onChange={(e) => setFacebookMessage(e.target.value)}
                placeholder="Write or generate a short Facebook Messenger message..."
                maxLength={1000}
                className="w-full p-3 text-sm bg-white border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] resize-y leading-relaxed"
              />
            </div>

            <div className="bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#141517]">
                  Direct Page Messenger API
                </span>
                {facebookConnected ? (
                  <span className="text-[11px] font-medium text-emerald-700">
                    Connected ({facebookPages.length} {facebookPages.length === 1 ? 'Page' : 'Pages'})
                  </span>
                ) : (
                  onConnectFacebook && (
                    <button
                      type="button"
                      onClick={onConnectFacebook}
                      className="text-xs font-semibold text-[#1877F2] hover:underline"
                    >
                      Connect Facebook
                    </button>
                  )
                )}
              </div>

              {facebookConnected && facebookPages.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Sending Facebook Page"
                    value={activeFbPageId}
                    onChange={(e) => onSelectFacebookPageId?.(e.target.value)}
                    className="flex-1 min-w-[160px] h-8 px-2.5 text-xs bg-white border border-[#E2DFD7] rounded-md focus:outline-none focus:border-[#0F766E]"
                  >
                    {facebookPages.map((pg) => (
                      <option key={pg.id} value={pg.id}>
                        {pg.name}
                      </option>
                    ))}
                  </select>
                  {onLoadFacebookThreads && (
                    <button
                      type="button"
                      onClick={() => void onLoadFacebookThreads(activeFbPageId)}
                      disabled={isLoadingFacebookThreads || !activeFbPageId}
                      className="h-8 px-2.5 text-xs font-medium text-[#141517] bg-white hover:bg-[#F5F4EF] border border-[#D6D3CB] rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
                    >
                      {isLoadingFacebookThreads ? (
                        <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <RefreshCw className="w-3 h-3" aria-hidden="true" />
                      )}
                      <span>Load Page Inbox</span>
                    </button>
                  )}
                </div>
              )}

              {facebookConnected && facebookThreads.length > 0 && (
                <div className="space-y-1">
                  <p className="text-[11px] text-zinc-500">
                    Click a Messenger conversation to link its PSID to {prospect.companyName}:
                  </p>
                  <div className="max-h-32 overflow-y-auto divide-y divide-[#E2DFD7] border border-[#E2DFD7] rounded-md bg-white">
                    {facebookThreads.map((t) => {
                      const active = cleanFbPsid === t.psid;
                      return (
                        <button
                          key={t.conversationId || t.psid}
                          type="button"
                          onClick={() => setFacebookPsid(t.psid)}
                          className={`w-full text-left px-2.5 py-1.5 text-xs transition-colors ${
                            active ? 'bg-teal-50 text-[#0F766E]' : 'hover:bg-[#FAF9F5]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium truncate">{t.participantName}</span>
                            <span className="font-mono text-[10px] text-zinc-400 shrink-0">
                              {t.psid}
                            </span>
                          </div>
                          {t.snippet && (
                            <p className="text-[11px] text-zinc-500 truncate">{t.snippet}</p>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={facebookPsid}
                  onChange={(e) => setFacebookPsid(e.target.value)}
                  placeholder="Recipient PSID (from inbox)"
                  aria-label="Facebook Messenger PSID"
                  maxLength={64}
                  className="flex-1 min-w-[160px] h-8 px-2.5 text-xs font-mono bg-white border border-[#E2DFD7] rounded-md focus:outline-none focus:border-[#0F766E]"
                />
                {onSendFacebookApi && (
                  <button
                    type="button"
                    onClick={() => void handleSendFbApiClick()}
                    disabled={!canSendFbApi || isSendingFacebookApi || isSaving}
                    className="h-8 px-3 text-xs font-semibold text-white bg-[#1877F2] hover:bg-[#166FE5] disabled:opacity-50 disabled:cursor-not-allowed rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    {isSendingFacebookApi ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Send className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>
                      {isSendingFacebookApi ? 'Sending...' : 'Send via Page API'}
                    </span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {fbDmUrl ? (
                <a
                  href={fbDmUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => void handleCopyFbMessage()}
                  className={`h-9 px-3.5 text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                    canMessageFb
                      ? 'text-white bg-[#0F766E] hover:bg-[#115E59]'
                      : 'text-[#141517] bg-[#F5F4EF] hover:bg-[#EAE7DF]'
                  }`}
                >
                  {copiedFb ? (
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {copiedFb ? 'Copied — Opening m.me' : 'Copy & Open Messenger'}
                  </span>
                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                </a>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleCopyFbMessage()}
                  disabled={!facebookMessage.trim()}
                  className="h-9 px-3.5 text-xs font-medium text-[#141517] bg-[#F5F4EF] hover:bg-[#EAE7DF] disabled:opacity-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{copiedFb ? 'Copied FB DM' : 'Copy FB DM'}</span>
                </button>
              )}

              {onMarkFacebookSent && (
                <button
                  type="button"
                  onClick={() => void handleMarkFbSentClick()}
                  disabled={!canMessageFb || isSaving || prospect.facebookStatus === 'sent'}
                  className="h-9 px-3.5 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  {prospect.facebookStatus === 'sent' ? 'Sent on Facebook' : 'Mark FB Sent'}
                </button>
              )}
            </div>

            <p className="text-[11px] text-zinc-500 leading-relaxed">
              Direct Page API messaging sends immediately to any PSID from your connected Page Inbox. For cold discovered facebook.com Pages without prior messages, Copy &amp; Open Messenger launches their m.me thread in one click.
            </p>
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
