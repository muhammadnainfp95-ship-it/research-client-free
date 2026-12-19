import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { Menu, Send, Zap } from 'lucide-react';
import type {
  Campaign,
  DiscoveredLead,
  DiscoverySource,
  OutreachLog,
  Prospect,
  SearchProvider,
} from './types/agent.ts';
import {
  computePipelineMetrics,
  createSampleCampaignAndProspects,
  DEFAULT_AUTOMATION_OFFER,
  deduplicateLeads,
  filterProspects,
  getSendableEmailProspects,
  isValidEmail,
  runWithConcurrency,
} from './utils/outreachLogic.ts';
import {
  clearProspectYouTubeComment,
  DEFAULT_YOUTUBE_COMMENT_STYLE,
  extractYouTubeChannelFromProspect,
  extractYouTubeHandle,
  extractYouTubeVideoId,
  filterSendableYouTubeProspects,
  hasUnresolvedTemplateTokens,
  isNonSendableYouTubeReason,
  isYouTubeCommentSendable,
  normalizeYouTubeChannelUrl,
} from './utils/youtubeHelpers.ts';
import {
  AUTOPILOT_LIMITS,
  consumeNextKeyword,
  evaluateAutopilotTickPlan,
  formatCombinedDispatchStatus,
  mergeResearchedKeywords,
  normalizeAutopilotConfig,
  sanitizeKeywordList,
  selectScheduledEmailProspects,
  selectScheduledYouTubeProspects,
} from './utils/autopilotLogic.ts';
import {
  isGmailTokenFresh,
  isGoogleTokenUsable,
  readGmailSessionPrefs,
  writeGmailSessionPrefs,
  writePersistedGoogleSession,
} from './utils/gmailSessionLogic.ts';
import {
  auth,
  clearCachedGmailToken,
  createOutreachLogDoc,
  createProspectDoc,
  deleteProspectDoc,
  ensureFreshGmailToken,
  fetchCampaignLogs,
  fetchCampaignProspects,
  fetchUserCampaigns,
  getCachedGmailToken,
  getCachedGmailTokenExpiryMs,
  initFirebaseAuth,
  markProspectSentDoc,
  markProspectStatusDoc,
  markProspectYouTubeCommentedDoc,
  saveNewCampaign,
  signInWithGoogleGmail,
  signOutGoogle,
  subscribeGmailTokenChanges,
  testFirestoreConnection,
  updateCampaignFields,
  updateProspectDraftFields,
  upsertUserProfileDoc,
} from './lib/firebase.ts';
import { Sidebar, type WorkspaceView } from './components/Sidebar.tsx';
import { DiscoveryBar } from './components/DiscoveryBar.tsx';
import { ProspectTable } from './components/ProspectTable.tsx';
import { ProspectDrawer } from './components/ProspectDrawer.tsx';
import { SendConfirmationModal } from './components/SendConfirmationModal.tsx';
import { CampaignModal } from './components/CampaignModal.tsx';
import { AddProspectModal } from './components/AddProspectModal.tsx';
import { SentLogsView } from './components/SentLogsView.tsx';
import { CampaignSetupView } from './components/CampaignSetupView.tsx';
import { AutopilotView } from './components/AutopilotView.tsx';
import { AutopilotConfirmModal } from './components/AutopilotConfirmModal.tsx';

const LOCAL_STORAGE_KEY = 'prospectflow_preview_state_v1';

function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`;
}

function withNormalizedAutopilot(c: Campaign): Campaign {
  return { ...c, ...normalizeAutopilotConfig(c) };
}

export default function App() {
  const initialDemo = useMemo(() => {
    const base = createSampleCampaignAndProspects('local_preview');
    return {
      campaign: withNormalizedAutopilot(base.campaign),
      prospects: base.prospects,
    };
  }, []);

  const [user, setUser] = useState<User | null>(null);
  const [gmailToken, setGmailToken] = useState<string | null>(() => getCachedGmailToken());
  const [gmailTokenExpiresAtMs, setGmailTokenExpiresAtMs] = useState<number>(() =>
    getCachedGmailTokenExpiryMs()
  );
  const [gmailPrefs, setGmailPrefs] = useState(() =>
    readGmailSessionPrefs(typeof window !== 'undefined' ? window.localStorage : null)
  );
  const [authInitialized, setAuthInitialized] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const gmailPrefsRef = useRef(gmailPrefs);
  gmailPrefsRef.current = gmailPrefs;

  const [tavilyConfigured, setTavilyConfigured] = useState(false);
  const [exaConfigured, setExaConfigured] = useState(false);
  const [firecrawlConfigured, setFirecrawlConfigured] = useState(false);
  const [geminiConfigured, setGeminiConfigured] = useState(true);

  const [includeYouTubeInAutopilot, setIncludeYouTubeInAutopilot] = useState(true);
  const [autoPostYouTubeOnTick, setAutoPostYouTubeOnTick] = useState(true);
  const [autoPostYouTubeAfterDiscovery, setAutoPostYouTubeAfterDiscovery] = useState(true);
  const [prioritizeFrequentCreators, setPrioritizeFrequentCreators] = useState<boolean>(() => {
    try {
      const saved =
        typeof window !== 'undefined'
          ? window.localStorage.getItem('prospectflow_prioritize_frequent_creators')
          : null;
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const prioritizeFrequentCreatorsRef = useRef(prioritizeFrequentCreators);
  prioritizeFrequentCreatorsRef.current = prioritizeFrequentCreators;
  useEffect(() => {
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(
          'prospectflow_prioritize_frequent_creators',
          String(prioritizeFrequentCreators)
        );
      }
    } catch {
      // Ignore storage errors
    }
  }, [prioritizeFrequentCreators]);
  const [isFindingYouTubeVideo, setIsFindingYouTubeVideo] = useState(false);
  const [isRegeneratingYouTubeComment, setIsRegeneratingYouTubeComment] = useState(false);
  const [postingYouTubeId, setPostingYouTubeId] = useState<string | null>(null);
  const [isPostingYouTubeBatch, setIsPostingYouTubeBatch] = useState(false);

  const [campaigns, setCampaigns] = useState<Campaign[]>([initialDemo.campaign]);
  const [activeCampaignId, setActiveCampaignId] = useState<string>(initialDemo.campaign.id);
  const [prospects, setProspects] = useState<Prospect[]>(initialDemo.prospects);
  const prospectsRef = useRef(prospects);
  prospectsRef.current = prospects;
  const [logs, setLogs] = useState<OutreachLog[]>([]);
  const [isLoadingData, setIsLoadingData] = useState(false);

  const [activeView, setActiveView] = useState<WorkspaceView>('pipeline');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [activeProspectId, setActiveProspectId] = useState<string | null>(null);

  const [isDiscovering, setIsDiscovering] = useState(false);
  const [manualChannelLock, setManualChannelLock] = useState(false);
  const [discoveryProgress, setDiscoveryProgress] = useState('');
  const [discoverySources, setDiscoverySources] = useState<DiscoverySource[]>([]);
  const [discoveryError, setDiscoveryError] = useState('');

  const [draftingId, setDraftingId] = useState<string | null>(null);
  const [enrichingId, setEnrichingId] = useState<string | null>(null);
  const [findingEmailId, setFindingEmailId] = useState<string | null>(null);
  const [isDraftingBatch, setIsDraftingBatch] = useState(false);
  const [isFindingEmailsBatch, setIsFindingEmailsBatch] = useState(false);

  const [pendingSendProspects, setPendingSendProspects] = useState<Prospect[]>([]);
  const [pendingYouTubeCommentProspects, setPendingYouTubeCommentProspects] = useState<Prospect[]>([]);
  const [isSendingGmail, setIsSendingGmail] = useState(false);
  const [sendProgress, setSendProgress] = useState('');

  const [isCheckingReplies, setIsCheckingReplies] = useState(false);
  const [replyStatusNote, setReplyStatusNote] = useState('');

  const [showNewCampaignModal, setShowNewCampaignModal] = useState(false);
  const [showAddProspectModal, setShowAddProspectModal] = useState(false);
  const [showAutopilotConfirmModal, setShowAutopilotConfirmModal] = useState(false);
  const [globalNotice, setGlobalNotice] = useState('');

  const [isResearchingKeywords, setIsResearchingKeywords] = useState(false);
  const [isRunningAutopilotCycle, setIsRunningAutopilotCycle] = useState(false);
  const [autopilotStatusText, setAutopilotStatusText] = useState('');
  const [keywordRationale, setKeywordRationale] = useState('');

  const activeCampaign = useMemo(
    () =>
      withNormalizedAutopilot(
        campaigns.find((c) => c.id === activeCampaignId) ?? campaigns[0] ?? initialDemo.campaign
      ),
    [campaigns, activeCampaignId, initialDemo.campaign]
  );

  // Restore local preview data on mount before auth resolves
  useEffect(() => {
    void testFirestoreConnection();

    fetch('/api/health')
      .then((res) => res.json())
      .then(
        (data: {
          tavilyConfigured?: boolean;
          exaConfigured?: boolean;
          firecrawlConfigured?: boolean;
          geminiConfigured?: boolean;
        }) => {
          setTavilyConfigured(Boolean(data.tavilyConfigured));
          setExaConfigured(Boolean(data.exaConfigured));
          setFirecrawlConfigured(Boolean(data.firecrawlConfigured));
          setGeminiConfigured(Boolean(data.geminiConfigured));
        }
      )
      .catch(() => {
        // Ignore transient health check error
      });

    try {
      const saved = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as {
          campaigns?: Campaign[];
          activeCampaignId?: string;
          prospects?: Prospect[];
          logs?: OutreachLog[];
        };
        const extMigParsed = parsed as {
          unifiedDefaultMigrated?: boolean;
          schedule5mMigrated?: boolean;
        };
        if (Array.isArray(parsed.campaigns) && parsed.campaigns.length > 0) {
          const nextCampaigns = parsed.campaigns.map((c) => {
            const migratedProvider: SearchProvider =
              !extMigParsed.unifiedDefaultMigrated || c.searchProvider === 'instagram'
                ? 'all'
                : c.searchProvider;
            const migratedSchedule = !extMigParsed.schedule5mMigrated
              ? {
                  keywordIntervalMinutes: 5,
                  emailIntervalMinutes: 5,
                  emailsPerBatch: AUTOPILOT_LIMITS.allAtOnceBatchSize,
                }
              : {};
            return withNormalizedAutopilot({
              ...c,
              ...migratedSchedule,
              searchProvider: migratedProvider,
            });
          });
          setCampaigns(nextCampaigns);
          setActiveCampaignId(parsed.activeCampaignId || nextCampaigns[0].id);
        }
        if (Array.isArray(parsed.prospects)) {
          setProspects(
            parsed.prospects.map((p) => ({
              ...p,
              instagramHandle: p.instagramHandle ?? '',
              instagramMessage: p.instagramMessage ?? '',
              instagramStatus: p.instagramStatus ?? 'none',
              instagramSentAtIso: p.instagramSentAtIso ?? '',
              youtubeChannelUrl: p.youtubeChannelUrl ?? '',
              youtubeHandle: p.youtubeHandle ?? '',
              youtubeComment: p.youtubeComment ?? '',
              youtubeStatus: p.youtubeStatus ?? 'none',
              youtubeCommentedAtIso: p.youtubeCommentedAtIso ?? '',
              youtubeVideoId: p.youtubeVideoId ?? '',
              youtubeCommentId: p.youtubeCommentId ?? '',
            }))
          );
        }
        if (Array.isArray(parsed.logs)) {
          setLogs(parsed.logs);
        }
      }
    } catch {
      // Ignore malformed local state
    }

    const unsubToken = subscribeGmailTokenChanges((nextToken, expiresAtMs) => {
      setGmailToken(nextToken);
      setGmailTokenExpiresAtMs(expiresAtMs);
    });

    const unsubscribeAuth = initFirebaseAuth(({ user: nextUser, accessToken }) => {
      setUser(nextUser);
      const currentToken = accessToken ?? getCachedGmailToken();
      setGmailToken(currentToken);
      setGmailTokenExpiresAtMs(getCachedGmailTokenExpiryMs());
      setAuthInitialized(true);

      const prefs = gmailPrefsRef.current;
      if (nextUser?.email && prefs.keepSignedIn && nextUser.email !== prefs.emailHint) {
        const nextPrefs = writeGmailSessionPrefs(window.localStorage, {
          keepSignedIn: prefs.keepSignedIn,
          emailHint: nextUser.email,
        });
        setGmailPrefs(nextPrefs);
      }

    });

    return () => {
      unsubscribeAuth();
      unsubToken();
    };
  }, []);

  // Clear expired Google OAuth tokens cleanly without triggering blocked background popups
  useEffect(() => {
    if (!gmailToken || !gmailTokenExpiresAtMs) return;

    if (!isGoogleTokenUsable(gmailTokenExpiresAtMs)) {
      clearCachedGmailToken();
      return;
    }

    const msUntilHardExpiry = Math.max(1_000, gmailTokenExpiresAtMs - Date.now());
    const expiryTimerId = window.setTimeout(() => {
      if (!isGoogleTokenUsable(getCachedGmailTokenExpiryMs())) {
        clearCachedGmailToken();
      }
    }, msUntilHardExpiry);

    return () => {
      window.clearTimeout(expiryTimerId);
    };
  }, [gmailToken, gmailTokenExpiresAtMs]);

  // Persist preview mode state to localStorage when signed out
  useEffect(() => {
    if (!authInitialized || user) return;
    try {
      localStorage.setItem(
        LOCAL_STORAGE_KEY,
        JSON.stringify({
          campaigns,
          activeCampaignId,
          prospects,
          logs,
          unifiedDefaultMigrated: true,
          schedule5mMigrated: true,
        })
      );
    } catch {
      // Ignore storage quota issues
    }
  }, [authInitialized, user, campaigns, activeCampaignId, prospects, logs]);

  const loadedCloudUidRef = useRef<string | null>(null);

  // Load Firestore data when authenticated (dep-free callback avoids stale closures & redundant re-fetches)
  const loadCloudWorkspace = useCallback(
    async (currentUser: User, preferredCampaignId?: string) => {
      const uid = currentUser.uid;
      setIsLoadingData(true);
      try {
        await upsertUserProfileDoc(currentUser);

        let userCampaigns = await fetchUserCampaigns(uid);
        if (userCampaigns.length === 0) {
          const starterCampaign = withNormalizedAutopilot({
            id: makeId('camp'),
            ownerId: uid,
            name: 'Make & AI Automation Outreach',
            targetAudience:
              'Independent specialty coffee roasters in Portland and Seattle handling wholesale emails and DMs manually',
            offerSummary: DEFAULT_AUTOMATION_OFFER,
            senderName: authDisplayNameFallback(currentUser),
            searchProvider: 'all',
            autoDraft: true,
            youtubeCommentStyle: DEFAULT_YOUTUBE_COMMENT_STYLE,
          });
          await saveNewCampaign(starterCampaign);
          userCampaigns = [starterCampaign];
        }

        const cloud5mFlagKey = `prospectflow_cloud_5m_migrated_${uid}`;
        let needs5mMigration = false;
        try {
          needs5mMigration = !window.localStorage.getItem(cloud5mFlagKey);
        } catch {
          needs5mMigration = false;
        }

        const normalizedCampaigns = userCampaigns.map((c) =>
          withNormalizedAutopilot({
            ...c,
            searchProvider: c.searchProvider === 'instagram' ? 'all' : c.searchProvider,
            ...(needs5mMigration
              ? {
                  keywordIntervalMinutes: 5,
                  emailIntervalMinutes: 5,
                  emailsPerBatch: AUTOPILOT_LIMITS.allAtOnceBatchSize,
                }
              : {}),
          })
        );
        if (needs5mMigration) {
          try {
            window.localStorage.setItem(cloud5mFlagKey, '1');
          } catch {
            // Ignore storage errors
          }
          void Promise.all(
            normalizedCampaigns.map((camp) => updateCampaignFields(camp, uid).catch(() => {}))
          );
        }
        setCampaigns(normalizedCampaigns);
        const targetId =
          preferredCampaignId && normalizedCampaigns.some((c) => c.id === preferredCampaignId)
            ? preferredCampaignId
            : normalizedCampaigns[0].id;
        setActiveCampaignId(targetId);

        const [loadedProspects, loadedLogs] = await Promise.all([
          fetchCampaignProspects(uid, targetId),
          fetchCampaignLogs(uid, targetId),
        ]);
        setProspects(loadedProspects);
        setLogs(loadedLogs);

        setSelectedIds([]);
        setActiveProspectId(null);
      } catch (err) {
        if (loadedCloudUidRef.current === uid) {
          loadedCloudUidRef.current = null;
        }
        setGlobalNotice(
          err instanceof Error ? err.message : 'Unable to load workspace from Firestore.'
        );
      } finally {
        setIsLoadingData(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!authInitialized) return;
    if (!user) {
      loadedCloudUidRef.current = null;
      return;
    }
    if (loadedCloudUidRef.current === user.uid) return;
    loadedCloudUidRef.current = user.uid;
    void loadCloudWorkspace(user);
  }, [authInitialized, user, loadCloudWorkspace]);

  const handleSelectCampaign = async (campaignId: string) => {
    setActiveCampaignId(campaignId);
    setSearchQuery('');
    setStatusFilter('all');
    setSelectedIds([]);
    setActiveProspectId(null);
    setManualChannelLock(false);
    setAutopilotStatusText('');
    setKeywordRationale('');

    if (user) {
      setIsLoadingData(true);
      try {
        const [loadedProspects, loadedLogs] = await Promise.all([
          fetchCampaignProspects(user.uid, campaignId),
          fetchCampaignLogs(user.uid, campaignId),
        ]);
        setProspects(loadedProspects);
        setLogs(loadedLogs);
      } finally {
        setIsLoadingData(false);
      }
    }
  };

  const handleGoogleSignIn = async () => {
    setIsSigningIn(true);
    setGlobalNotice('');
    try {
      const hint = user?.email || gmailPrefs.emailHint || undefined;
      const result = await signInWithGoogleGmail({
        emailHint: hint,
        forceConsent: Boolean(user),
      });
      setUser(result.user);
      setGmailToken(result.accessToken);
      setGmailTokenExpiresAtMs(getCachedGmailTokenExpiryMs());
      if (gmailPrefs.keepSignedIn && result.user.email) {
        const nextPrefs = writeGmailSessionPrefs(window.localStorage, {
          keepSignedIn: true,
          emailHint: result.user.email,
        });
        setGmailPrefs(nextPrefs);
      }
    } catch (err) {
      setGlobalNotice(err instanceof Error ? err.message : 'Google sign-in cancelled or failed.');
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleToggleKeepGmailSignedIn = (checked: boolean) => {
    const nextPrefs = writeGmailSessionPrefs(window.localStorage, {
      keepSignedIn: checked,
      emailHint: checked ? (user?.email ?? gmailPrefs.emailHint) : '',
    });
    if (!checked) {
      writePersistedGoogleSession(window.localStorage, null);
    }
    setGmailPrefs(nextPrefs);
  };

  const handleSignOut = async () => {
    loadedCloudUidRef.current = null;
    await signOutGoogle();
    const nextPrefs = writeGmailSessionPrefs(window.localStorage, {
      keepSignedIn: gmailPrefs.keepSignedIn,
      emailHint: '',
    });
    setGmailPrefs(nextPrefs);
    setUser(null);
    setGmailToken(null);
    setGmailTokenExpiresAtMs(0);
    const demo = createSampleCampaignAndProspects('local_preview');
    const normDemo = withNormalizedAutopilot(demo.campaign);
    setCampaigns([normDemo]);
    setActiveCampaignId(normDemo.id);
    setProspects(demo.prospects);
    setLogs([]);
    setSelectedIds([]);
    setActiveProspectId(null);
  };

  const updateCampaignLocalAndCloud = useCallback(
    async (updated: Campaign, explicitUser?: User | null) => {
      const normalized = withNormalizedAutopilot(updated);
      setCampaigns((prev) => prev.map((c) => (c.id === normalized.id ? normalized : c)));
      const authUser = explicitUser === undefined ? user : explicitUser;
      if (authUser) {
        await updateCampaignFields(normalized, authUser.uid);
      }
    },
    [user]
  );

  const removeNonSendableYouTubeComments = useCallback(
    async (badIds: string[]) => {
      if (badIds.length === 0) return;
      const badSet = new Set(badIds);
      const authUser = user ?? auth.currentUser;
      const toPersist: Prospect[] = [];

      for (const p of prospectsRef.current) {
        if (!badSet.has(p.id) || p.status === 'archived') continue;
        const cleared = clearProspectYouTubeComment(p);
        if (
          cleared.youtubeComment !== p.youtubeComment ||
          cleared.youtubeStatus !== p.youtubeStatus ||
          cleared.youtubeVideoId !== p.youtubeVideoId
        ) {
          toPersist.push(cleared);
        }
      }

      if (toPersist.length > 0) {
        setProspects((prev) =>
          prev.map((p) => {
            if (!badSet.has(p.id) || p.status === 'archived') return p;
            return clearProspectYouTubeComment(p);
          })
        );
      }
      setPendingYouTubeCommentProspects((prev) => prev.filter((p) => !badSet.has(p.id)));
      if (authUser && toPersist.length > 0) {
        const cloudTargets = toPersist.filter(
          (item) => !item.id.startsWith('sample_') && item.ownerId === authUser.uid
        );
        if (cloudTargets.length > 0) {
          await Promise.all(
            cloudTargets.map((item) => updateProspectDraftFields(item).catch(() => {}))
          );
        }
      }
    },
    [user]
  );

  const handleRemoveYouTubeComment = useCallback(
    async (prospect: Prospect) => {
      await removeNonSendableYouTubeComments([prospect.id]);
      setGlobalNotice(`Removed YouTube comment from queue for ${prospect.companyName}.`);
    },
    [removeNonSendableYouTubeComments]
  );

  const handleCreateCampaign = async (input: {
    name: string;
    targetAudience: string;
    offerSummary: string;
    senderName: string;
    searchProvider: SearchProvider;
    autoDraft: boolean;
    youtubeCommentStyle: string;
  }) => {
    const ownerId = user?.uid ?? 'local_preview';
    const newCamp = withNormalizedAutopilot({
      id: makeId('camp'),
      ownerId,
      ...input,
    });

    if (user) {
      await saveNewCampaign(newCamp);
    }
    setCampaigns((prev) => [newCamp, ...prev]);
    setActiveCampaignId(newCamp.id);
    if (user) {
      setProspects([]);
      setLogs([]);
    }
    setSearchQuery('');
    setStatusFilter('all');
    setSelectedIds([]);
    setActiveProspectId(null);
    setManualChannelLock(false);
  };

  const requestAiDraft = async (
    prospect: Prospect,
    campaignContext: Campaign = activeCampaign,
    emailOnly = false,
    includeYouTube = true,
    customCommentPrompt = '',
    videoTitle = ''
  ): Promise<{
    subject: string;
    body: string;
    instagramMessage: string;
    youtubeComment: string;
  }> => {
    const ytChannelUrl = extractYouTubeChannelFromProspect(prospect);
    const allowYt = (!emailOnly || includeYouTube) && Boolean(ytChannelUrl);
    const res = await fetch('/api/agent/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        companyName: prospect.companyName,
        contactName: prospect.contactName,
        contactRole: prospect.contactRole,
        website: prospect.website,
        instagramHandle: emailOnly ? '' : prospect.instagramHandle,
        youtubeChannelUrl: allowYt ? ytChannelUrl : '',
        youtubeCommentStyle:
          campaignContext.youtubeCommentStyle || DEFAULT_YOUTUBE_COMMENT_STYLE,
        customCommentPrompt,
        videoTitle,
        fitReason: prospect.fitReason,
        offerSummary: campaignContext.offerSummary,
        senderName: campaignContext.senderName,
        emailOnly,
        includeYouTube: allowYt,
      }),
    });

    const data = (await res.json()) as {
      subject?: string;
      body?: string;
      instagramMessage?: string;
      youtubeComment?: string;
      message?: string;
    };
    if (!res.ok) {
      throw new Error(data.message || 'Failed to generate AI draft.');
    }
    return {
      subject: data.subject ?? '',
      body: data.body ?? '',
      instagramMessage: emailOnly ? '' : data.instagramMessage ?? '',
      youtubeComment: allowYt ? data.youtubeComment ?? '' : '',
    };
  };

  const handleSaveProspectDraft = async (updated: Prospect) => {
    setProspects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    if (user) {
      await updateProspectDraftFields(updated);
    }
  };

  const handleGenerateSingleDraft = async (prospect: Prospect) => {
    setDraftingId(prospect.id);
    setDiscoveryError('');
    try {
      const draft = await requestAiDraft(prospect, activeCampaign, false, true);
      const ytChannelUrl = extractYouTubeChannelFromProspect(prospect);
      const ytHandle = prospect.youtubeHandle || extractYouTubeHandle(ytChannelUrl);
      const candidateYtComment = (draft.youtubeComment || prospect.youtubeComment || '').trim();
      const nextYtComment =
        candidateYtComment.length >= 5 && !hasUnresolvedTemplateTokens(candidateYtComment)
          ? candidateYtComment
          : '';
      const nextYtStatus: NonNullable<Prospect['youtubeStatus']> =
        prospect.youtubeStatus === 'commented'
          ? 'commented'
          : ytChannelUrl && nextYtComment
          ? 'drafted'
          : 'none';

      const updated: Prospect = {
        ...prospect,
        youtubeChannelUrl: ytChannelUrl,
        youtubeHandle: ytHandle,
        emailSubject: draft.subject,
        emailBody: draft.body,
        youtubeComment: nextYtComment,
        youtubeStatus: nextYtStatus,
        status: prospect.status === 'discovered' ? 'drafted' : prospect.status,
      };
      await handleSaveProspectDraft(updated);
    } catch (err) {
      setGlobalNotice(err instanceof Error ? err.message : 'Could not draft outreach message.');
    } finally {
      setDraftingId(null);
    }
  };

  const handleEnrichProspect = async (prospect: Prospect) => {
    if (!prospect.website) {
      setGlobalNotice('Add a website URL before scanning with Gemini.');
      return;
    }
    setEnrichingId(prospect.id);
    setGlobalNotice('');
    try {
      const res = await fetch('/api/agent/enrich', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: prospect.companyName,
          website: prospect.website,
          offerSummary: activeCampaign.offerSummary,
          senderName: activeCampaign.senderName,
          youtubeCommentStyle:
            activeCampaign.youtubeCommentStyle || DEFAULT_YOUTUBE_COMMENT_STYLE,
        }),
      });
      const data = (await res.json()) as {
        email?: string;
        youtubeChannelUrl?: string;
        youtubeHandle?: string;
        contactName?: string;
        contactRole?: string;
        location?: string;
        fitReason?: string;
        emailSubject?: string;
        emailBody?: string;
        youtubeComment?: string;
        message?: string;
      };
      if (!res.ok) {
        throw new Error(data.message || 'Unable to scan website with Gemini.');
      }

      const nextEmail = data.email && isValidEmail(data.email) ? data.email : prospect.email;
      const foundYtUrl = normalizeYouTubeChannelUrl(data.youtubeChannelUrl ?? '');
      const nextYtUrl = foundYtUrl || extractYouTubeChannelFromProspect(prospect);
      const nextYtHandle =
        extractYouTubeHandle(nextYtUrl) ||
        data.youtubeHandle ||
        prospect.youtubeHandle ||
        '';
      const nextSubject = data.emailSubject || prospect.emailSubject;
      const nextBody = data.emailBody || prospect.emailBody;
      const candidateYtComment = (data.youtubeComment || prospect.youtubeComment || '').trim();
      const nextYtComment =
        candidateYtComment.length >= 5 && !hasUnresolvedTemplateTokens(candidateYtComment)
          ? candidateYtComment
          : '';
      const nextYtStatus: NonNullable<Prospect['youtubeStatus']> =
        prospect.youtubeStatus === 'commented'
          ? 'commented'
          : nextYtUrl && nextYtComment
          ? 'drafted'
          : 'none';

      const updated: Prospect = {
        ...prospect,
        email: nextEmail,
        youtubeChannelUrl: nextYtUrl,
        youtubeHandle: nextYtHandle,
        contactName: data.contactName || prospect.contactName,
        contactRole: data.contactRole || prospect.contactRole,
        location: data.location || prospect.location,
        fitReason: data.fitReason || prospect.fitReason,
        emailSubject: nextSubject,
        emailBody: nextBody,
        youtubeComment: nextYtComment,
        youtubeStatus: nextYtStatus,
        status:
          prospect.status === 'discovered' && nextSubject && nextBody
            ? 'drafted'
            : prospect.status,
      };
      await handleSaveProspectDraft(updated);

      const foundBits: string[] = [];
      if (data.email && isValidEmail(data.email)) foundBits.push(data.email);
      if (foundYtUrl) foundBits.push(nextYtHandle || 'YouTube');
      setGlobalNotice(
        foundBits.length > 0
          ? `Gemini scanned ${prospect.companyName} and found ${foundBits.join(' & ')}.`
          : `Gemini scanned ${prospect.companyName}'s website and refreshed the outreach drafts.`
      );
    } catch (err) {
      setGlobalNotice(err instanceof Error ? err.message : 'Website scan failed.');
    } finally {
      setEnrichingId(null);
    }
  };

  const handleBatchDraft = async () => {
    const targets = prospects.filter(
      (p) => selectedIds.includes(p.id) && p.status !== 'archived'
    );
    if (targets.length === 0) return;

    setIsDraftingBatch(true);
    setGlobalNotice('');
    let draftedCount = 0;
    let lastError = '';
    try {
      for (const target of targets) {
        try {
          const draft = await requestAiDraft(target, activeCampaign, false, true);
          const ytChannelUrl = extractYouTubeChannelFromProspect(target);
          const ytHandle = target.youtubeHandle || extractYouTubeHandle(ytChannelUrl);
          const candidateYtComment = (draft.youtubeComment || target.youtubeComment || '').trim();
          const nextYtComment =
            candidateYtComment.length >= 5 && !hasUnresolvedTemplateTokens(candidateYtComment)
              ? candidateYtComment
              : '';
          const nextYtStatus: NonNullable<Prospect['youtubeStatus']> =
            target.youtubeStatus === 'commented'
              ? 'commented'
              : ytChannelUrl && nextYtComment
              ? 'drafted'
              : 'none';

          const updated: Prospect = {
            ...target,
            youtubeChannelUrl: ytChannelUrl,
            youtubeHandle: ytHandle,
            emailSubject: draft.subject,
            emailBody: draft.body,
            youtubeComment: nextYtComment,
            youtubeStatus: nextYtStatus,
            status: target.status === 'discovered' ? 'drafted' : target.status,
          };
          await handleSaveProspectDraft(updated);
          draftedCount += 1;
        } catch (err) {
          lastError = err instanceof Error ? err.message : 'Draft failed.';
        }
      }
      if (lastError) {
        setGlobalNotice(
          `Drafted ${draftedCount} of ${targets.length} prospects (${lastError}).`
        );
      }
    } finally {
      setIsDraftingBatch(false);
    }
  };

  const requestFindEmail = async (
    prospect: Prospect
  ): Promise<{ email: string; foundOnUrl: string }> => {
    const res = await fetch('/api/agent/find-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        companyName: prospect.companyName,
        contactName: prospect.contactName,
        website: prospect.website,
        sourceUrl: prospect.sourceUrl,
      }),
    });
    const data = (await res.json()) as {
      email?: string;
      foundOnUrl?: string;
      message?: string;
    };
    if (!res.ok) {
      throw new Error(data.message || 'Failed to search for prospect email.');
    }
    return {
      email: data.email && isValidEmail(data.email) ? data.email.toLowerCase() : '',
      foundOnUrl: data.foundOnUrl ?? '',
    };
  };

  const handleFindSingleEmail = async (prospect: Prospect) => {
    setFindingEmailId(prospect.id);
    setGlobalNotice('');
    try {
      const result = await requestFindEmail(prospect);
      const nextEmail = result.email || prospect.email;
      if (nextEmail !== prospect.email) {
        const nextStatus =
          prospect.status === 'discovered' &&
          isValidEmail(nextEmail) &&
          prospect.emailSubject.trim() &&
          prospect.emailBody.trim()
            ? 'drafted'
            : prospect.status;
        const updated: Prospect = {
          ...prospect,
          email: nextEmail,
          status: nextStatus,
        };
        await handleSaveProspectDraft(updated);
      }

      if (result.email) {
        setGlobalNotice(`Found email ${result.email} for ${prospect.companyName}.`);
      } else {
        setGlobalNotice(
          `No public email was listed on ${prospect.companyName}'s channel, website, or web results.`
        );
      }
    } catch (err) {
      setGlobalNotice(err instanceof Error ? err.message : 'Email search failed.');
    } finally {
      setFindingEmailId(null);
    }
  };

  const handleBatchFindEmails = async () => {
    const targets = prospects.filter(
      (p) => selectedIds.includes(p.id) && !isValidEmail(p.email) && p.status !== 'archived'
    );
    if (targets.length === 0) return;

    setIsFindingEmailsBatch(true);
    setGlobalNotice('');
    let foundCount = 0;
    let failCount = 0;
    let lastError = '';

    try {
      for (const target of targets) {
        try {
          const result = await requestFindEmail(target);
          if (result.email) {
            const nextEmail = result.email;
            const nextStatus =
              target.status === 'discovered' &&
              isValidEmail(nextEmail) &&
              target.emailSubject.trim() &&
              target.emailBody.trim()
                ? 'drafted'
                : target.status;
            const updated: Prospect = {
              ...target,
              email: nextEmail,
              status: nextStatus,
            };
            await handleSaveProspectDraft(updated);
            foundCount += 1;
          }
        } catch (err) {
          failCount += 1;
          lastError = err instanceof Error ? err.message : 'Email search failed.';
        }
      }
      if (failCount > 0 && foundCount === 0) {
        setGlobalNotice(`Email search failed: ${lastError}`);
      } else {
        setGlobalNotice(
          foundCount > 0
            ? `Found public emails for ${foundCount} of ${targets.length} selected prospects.${failCount > 0 ? ` (${failCount} skipped)` : ''}`
            : `Checked ${targets.length} selected prospects — no new public emails were listed online.`
        );
      }
    } finally {
      setIsFindingEmailsBatch(false);
    }
  };

  const runDiscoveryCore = async (
    campaignToRun: Campaign,
    existingProspectsForCamp: Prospect[],
    currentUser: User | null,
    options?: {
      overrideAudience?: string;
      overrideProvider?: SearchProvider;
      emailOnly?: boolean;
      includeYouTube?: boolean;
      skipCampaignSave?: boolean;
    }
  ): Promise<{ prospects: Prospect[]; error?: string }> => {
    const effectiveTarget = (options?.overrideAudience ?? campaignToRun.targetAudience).trim();
    if (!effectiveTarget) return { prospects: [] };

    const effectiveProvider = options?.overrideProvider ?? campaignToRun.searchProvider;
    const emailOnly = Boolean(options?.emailOnly || effectiveProvider === 'web_only');
    const includeYouTube =
      options?.includeYouTube !== undefined
        ? options.includeYouTube
        : effectiveProvider === 'all' || effectiveProvider === 'youtube';
    const allowYt = !emailOnly || includeYouTube;

    const campaignToPersist: Campaign = {
      ...campaignToRun,
      targetAudience: effectiveTarget,
    };

    setDiscoveryError('');
    setGlobalNotice('');
    setDiscoverySources([]);
    setIsDiscovering(true);
    setDiscoveryProgress(
      effectiveProvider === 'web_only' && includeYouTube
        ? `Searching web engines & YouTube channels for "${effectiveTarget}"...`
        : effectiveProvider === 'web_only'
        ? `Searching web engines (Exa, Firecrawl, Tavily & Gemini) for "${effectiveTarget}"...`
        : effectiveProvider === 'all'
        ? `Searching YouTube & web engines for "${effectiveTarget}"...`
        : effectiveProvider === 'exa'
        ? 'Searching the web via Exa...'
        : effectiveProvider === 'firecrawl'
        ? 'Searching & scraping the web via Firecrawl...'
        : effectiveProvider === 'youtube'
        ? 'Searching YouTube for channels & contact details...'
        : effectiveProvider === 'both'
        ? 'Searching the web via Tavily + Gemini Web Search...'
        : effectiveProvider === 'tavily'
        ? 'Searching the web via Tavily...'
        : 'Searching the web via Gemini Google Search...'
    );

    try {
      if (currentUser && !options?.skipCampaignSave) {
        await updateCampaignFields(campaignToPersist, currentUser.uid);
      }

      const res = await fetch('/api/agent/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetAudience: effectiveTarget,
          offerSummary: campaignToPersist.offerSummary,
          senderName: campaignToPersist.senderName,
          includeDrafts: campaignToPersist.autoDraft,
          emailOnly,
          includeYouTube,
          prioritizeFrequentCreators: prioritizeFrequentCreatorsRef.current,
          youtubeCommentStyle:
            campaignToPersist.youtubeCommentStyle || DEFAULT_YOUTUBE_COMMENT_STYLE,
          searchProvider: effectiveProvider,
          maxLeads: effectiveProvider === 'all' ? 12 : effectiveProvider === 'web_only' ? 10 : 6,
        }),
      });

      const data = (await res.json()) as {
        leads?: DiscoveredLead[];
        message?: string;
        error?: string;
        searchMeta?: {
          provider?: string;
          fallbackFrom?: string;
          geminiSearchUsed?: boolean;
          geminiUrlContextUsed?: boolean;
          tavilyUsed?: boolean;
          youtubeUsed?: boolean;
          activeChannels?: string[];
          sources?: DiscoverySource[];
        };
      };

      if (!res.ok) {
        throw new Error(data.message || 'Customer discovery failed.');
      }

      setDiscoverySources(data.searchMeta?.sources ?? []);

      const incoming = data.leads ?? [];
      const uniqueLeads = deduplicateLeads(existingProspectsForCamp, incoming);

      if (uniqueLeads.length === 0) {
        setDiscoveryProgress('Search finished — no new unique leads found for this query.');
        return { prospects: [] };
      }

      const ownerId = currentUser?.uid ?? 'local_preview';
      const createdProspects: Prospect[] = [];

      for (let i = 0; i < uniqueLeads.length; i += 1) {
        const lead = uniqueLeads[i];
        const ytChannelUrl = allowYt
          ? normalizeYouTubeChannelUrl(
              lead.youtubeChannelUrl || lead.youtubeHandle || lead.website || lead.sourceUrl
            )
          : '';
        const ytHandle = ytChannelUrl ? extractYouTubeHandle(ytChannelUrl) : '';
        let emailSubject = lead.emailSubject?.trim() ?? '';
        let emailBody = lead.emailBody?.trim() ?? '';
        let youtubeComment = allowYt ? lead.youtubeComment?.trim() ?? '' : '';
        if (hasUnresolvedTemplateTokens(youtubeComment) || youtubeComment.length < 5) {
          youtubeComment = '';
        }
        let status: Prospect['status'] =
          emailSubject && emailBody ? 'drafted' : 'discovered';

        if (
          campaignToPersist.autoDraft &&
          (!emailSubject || !emailBody || (allowYt && ytChannelUrl && !youtubeComment))
        ) {
          setDiscoveryProgress(
            `Found ${uniqueLeads.length} prospects · Drafting outreach ${i + 1} of ${uniqueLeads.length}...`
          );
          try {
            const draft = await requestAiDraft(
              {
                id: 'temp',
                ownerId,
                campaignId: campaignToPersist.id,
                ...lead,
                instagramHandle: '',
                instagramMessage: '',
                instagramStatus: 'none',
                instagramSentAtIso: '',
                youtubeChannelUrl: ytChannelUrl,
                youtubeHandle: ytHandle,
                youtubeComment: '',
                youtubeStatus: 'none',
                youtubeCommentedAtIso: '',
                youtubeVideoId: '',
                youtubeCommentId: '',
                status: 'discovered',
                emailSubject: '',
                emailBody: '',
                gmailMessageId: '',
                gmailThreadId: '',
                sentAtIso: '',
                replySnippet: '',
              },
              campaignToPersist,
              emailOnly,
              allowYt
            );
            emailSubject = emailSubject || draft.subject;
            emailBody = emailBody || draft.body;
            const candidateYt = allowYt ? youtubeComment || draft.youtubeComment.trim() : '';
            youtubeComment =
              candidateYt.length >= 5 && !hasUnresolvedTemplateTokens(candidateYt)
                ? candidateYt
                : '';
            status = emailSubject && emailBody ? 'drafted' : 'discovered';
          } catch {
            // Keep prospect even if draft fails
          }
        }

        const igHandle = '';
        const instagramMessage = '';
        const instagramStatus: Prospect['instagramStatus'] = 'none';
        const youtubeStatus: NonNullable<Prospect['youtubeStatus']> =
          allowYt && ytChannelUrl && youtubeComment ? 'drafted' : 'none';

        const prospect: Prospect = {
          id: makeId('lead'),
          ownerId,
          campaignId: campaignToPersist.id,
          companyName: lead.companyName,
          contactName: lead.contactName,
          contactRole: lead.contactRole,
          email: lead.email,
          website: lead.website,
          location: lead.location,
          fitReason: lead.fitReason,
          sourceUrl: lead.sourceUrl,
          sourceEngine: lead.sourceEngine,
          status,
          emailSubject,
          emailBody,
          gmailMessageId: '',
          gmailThreadId: '',
          sentAtIso: '',
          replySnippet: '',
          instagramHandle: igHandle,
          instagramMessage,
          instagramStatus,
          instagramSentAtIso: '',
          youtubeChannelUrl: ytChannelUrl,
          youtubeHandle: ytHandle,
          youtubeComment,
          youtubeStatus,
          youtubeCommentedAtIso: '',
          youtubeVideoId: allowYt ? extractYouTubeVideoId(lead.youtubeVideoId ?? '') : '',
          youtubeCommentId: '',
        };

        if (currentUser) {
          await createProspectDoc(prospect);
        }
        createdProspects.push(prospect);
      }

      setProspects((prev) => [...createdProspects, ...prev]);
      const countLabel = `Added ${createdProspects.length} new ${
        createdProspects.length === 1 ? 'prospect' : 'prospects'
      }`;
      setDiscoveryProgress(
        data.searchMeta?.provider === 'web_only'
          ? data.searchMeta.activeChannels && data.searchMeta.activeChannels.length > 0
            ? `${countLabel} via ${includeYouTube ? 'Web + YouTube Search' : 'Web Search'} (${data.searchMeta.activeChannels.join(', ')}).`
            : `${countLabel} via ${includeYouTube ? 'Web + YouTube Search' : 'Web Search'}.`
          : data.searchMeta?.provider === 'all'
          ? data.searchMeta.activeChannels && data.searchMeta.activeChannels.length > 0
            ? `${countLabel} across ${data.searchMeta.activeChannels.join(', ')}.`
            : `${countLabel} across all discovery channels.`
          : data.searchMeta?.provider === 'youtube'
          ? `${countLabel} from YouTube channels.`
          : data.searchMeta?.fallbackFrom === 'gemini_search'
          ? `${countLabel} via Tavily Web Search (Gemini Search quota reached).`
          : data.searchMeta?.provider === 'both'
          ? data.searchMeta.geminiSearchUsed
            ? `${countLabel} via Tavily + Gemini Google Search.`
            : data.searchMeta.geminiUrlContextUsed
            ? `${countLabel} via Tavily + Gemini Live Site Scan.`
            : `${countLabel} via Tavily Web Search.`
          : data.searchMeta?.geminiSearchUsed
          ? `${countLabel} via Gemini Google Search.`
          : `${countLabel}.`
      );
      return { prospects: createdProspects };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Discovery failed.';
      setDiscoveryError(msg);
      setDiscoveryProgress('');
      return { prospects: [], error: msg };
    } finally {
      setIsDiscovering(false);
    }
  };

  const handleRunDiscovery = async () => {
    if (isDiscovering) return;
    const { prospects: addedProspects } = await runDiscoveryCore(
      activeCampaign,
      campaignProspects,
      user
    );
    if (!autoPostYouTubeAfterDiscovery || addedProspects.length === 0) return;

    const ytLeads = addedProspects.filter((p) => Boolean(extractYouTubeChannelFromProspect(p)));
    if (ytLeads.length === 0) return;

    const result = await runScheduledYouTubeBatch(
      activeCampaign,
      addedProspects,
      user,
      gmailToken,
      { force: true, interactive: false, skipCampaignTimestampUpdate: true }
    );
    if (result.commentedCount > 0) {
      setGlobalNotice(
        `Automatically posted ${result.commentedCount} custom YouTube ${
          result.commentedCount === 1 ? 'comment' : 'comments'
        } on newly discovered channels.`
      );
    } else if (!gmailToken) {
      setGlobalNotice(
        `Found ${ytLeads.length} YouTube ${
          ytLeads.length === 1 ? 'channel' : 'channels'
        } with custom comments ready — click Sign in with Google to auto-post comments.`
      );
    }
  };

  // --- Gemini Keyword Research & Autopilot Scheduler ---
  const researchKeywordsForCampaign = async (
    seedTopic: string,
    targetCampaign: Campaign = activeCampaign,
    currentUser: User | null = user,
    webOnly = false,
    mixDiverse = true
  ): Promise<{ queue: string[]; rationale: string }> => {
    const camp = withNormalizedAutopilot(targetCampaign);
    const cfg = normalizeAutopilotConfig(camp);
    setIsResearchingKeywords(true);
    try {
      const res = await fetch('/api/agent/research-keywords', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetAudience: camp.targetAudience,
          offerSummary: camp.offerSummary,
          seedTopic,
          existingKeywords: [...cfg.keywordQueue, ...cfg.usedKeywords],
          count: 8,
          webOnly,
          mixDiverse,
          prioritizeFrequentCreators: prioritizeFrequentCreatorsRef.current,
        }),
      });
      const data = (await res.json()) as {
        keywords?: string[];
        rationale?: string;
        message?: string;
      };
      if (!res.ok) {
        throw new Error(data.message || 'Gemini keyword research failed.');
      }
      const nextQueue = mergeResearchedKeywords(
        cfg.keywordQueue,
        cfg.usedKeywords,
        data.keywords ?? [],
        camp.targetAudience
      );
      const updatedCamp: Campaign = {
        ...camp,
        keywordQueue: nextQueue,
      };
      await updateCampaignLocalAndCloud(updatedCamp, currentUser);
      const rationale = data.rationale ?? '';
      if (rationale) setKeywordRationale(rationale);
      return { queue: nextQueue, rationale };
    } finally {
      setIsResearchingKeywords(false);
    }
  };

  const handleResearchKeywords = async (seedTopic: string, mixDiverse = true) => {
    setGlobalNotice('');
    try {
      const { queue } = await researchKeywordsForCampaign(
        seedTopic,
        activeCampaign,
        user,
        true,
        mixDiverse
      );
      setAutopilotStatusText(
        mixDiverse
          ? `Gemini queued ${queue.length} mixed-industry web keywords.`
          : `Gemini queued ${queue.length} web-search keywords.`
      );
    } catch (err) {
      setGlobalNotice(err instanceof Error ? err.message : 'Unable to research keywords.');
    }
  };

  const handleQuickSuggestKeyword = async () => {
    setGlobalNotice('');
    const camp = withNormalizedAutopilot(activeCampaign);
    const cfg = normalizeAutopilotConfig(camp);
    try {
      let queue = cfg.keywordQueue;
      if (queue.length === 0) {
        const res = await researchKeywordsForCampaign('', camp, user, false, true);
        queue = res.queue;
      }
      const { nextKeyword, nextQueue, nextUsed } = consumeNextKeyword(queue, cfg.usedKeywords);
      if (!nextKeyword) {
        setGlobalNotice('No new keywords returned by Gemini.');
        return;
      }
      await updateCampaignLocalAndCloud({
        ...camp,
        targetAudience: nextKeyword,
        searchProvider: manualChannelLock ? camp.searchProvider : 'all',
        keywordQueue: nextQueue,
        usedKeywords: nextUsed,
      });
      setGlobalNotice(`Inserted Gemini keyword "${nextKeyword}" — click Find All Prospects to run.`);
    } catch (err) {
      setGlobalNotice(err instanceof Error ? err.message : 'Unable to suggest keyword.');
    }
  };

  const handleAddManualKeyword = async (keyword: string) => {
    const camp = withNormalizedAutopilot(activeCampaign);
    const cfg = normalizeAutopilotConfig(camp);
    const nextQueue = sanitizeKeywordList(
      [...cfg.keywordQueue, keyword],
      AUTOPILOT_LIMITS.maxQueueSize
    );
    await updateCampaignLocalAndCloud({
      ...camp,
      keywordQueue: nextQueue,
    });
  };

  const handleRemoveKeyword = async (keyword: string) => {
    const camp = withNormalizedAutopilot(activeCampaign);
    const cfg = normalizeAutopilotConfig(camp);
    await updateCampaignLocalAndCloud({
      ...camp,
      keywordQueue: cfg.keywordQueue.filter((k) => k.toLowerCase() !== keyword.toLowerCase()),
    });
  };

  const handleClearKeywords = async () => {
    const camp = withNormalizedAutopilot(activeCampaign);
    await updateCampaignLocalAndCloud({
      ...camp,
      keywordQueue: [],
    });
  };

  const runKeywordStep = async (
    campaignInput: Campaign,
    existingProspectsForCamp: Prospect[],
    currentUser: User | null,
    explicitKeyword?: string,
    includeYouTube = includeYouTubeInAutopilot
  ): Promise<{ campaign: Campaign; addedProspects: Prospect[] }> => {
    let camp = withNormalizedAutopilot(campaignInput);
    let cfg = normalizeAutopilotConfig(camp);
    let nextKeyword = explicitKeyword?.trim() ?? '';
    let remainingQueue = cfg.keywordQueue;
    let nextUsed = cfg.usedKeywords;

    if (nextKeyword) {
      remainingQueue = cfg.keywordQueue.filter(
        (k) => k.toLowerCase() !== nextKeyword.toLowerCase()
      );
      nextUsed = sanitizeKeywordList(
        [nextKeyword, ...cfg.usedKeywords],
        AUTOPILOT_LIMITS.maxUsedSize
      );
    } else {
      if (remainingQueue.length === 0 && geminiConfigured) {
        setAutopilotStatusText('Researching fresh web & creator keywords with Gemini...');
        try {
          const researched = await researchKeywordsForCampaign('', camp, currentUser, true, true);
          remainingQueue = researched.queue;
          camp = { ...camp, keywordQueue: remainingQueue };
          cfg = normalizeAutopilotConfig(camp);
        } catch (err) {
          setAutopilotStatusText(
            err instanceof Error
              ? `Keyword research skipped: ${err.message}`
              : 'Keyword research skipped'
          );
        }
      }

      const consumed = consumeNextKeyword(remainingQueue, nextUsed);
      if (consumed.nextKeyword) {
        nextKeyword = consumed.nextKeyword;
        remainingQueue = consumed.nextQueue;
        nextUsed = consumed.nextUsed;
      } else {
        nextKeyword = camp.targetAudience;
      }
    }

    const nowIso = new Date().toISOString();
    const updatedCampaign: Campaign = {
      ...camp,
      targetAudience: nextKeyword,
      keywordQueue: remainingQueue,
      usedKeywords: nextUsed,
      lastKeywordAtIso: nowIso,
    };

    await updateCampaignLocalAndCloud(updatedCampaign, currentUser);
    setAutopilotStatusText(
      includeYouTube
        ? `Searching web engines & YouTube channels for "${nextKeyword}"...`
        : `Searching web engines for "${nextKeyword}"...`
    );

    const { prospects: addedProspects, error: stepError } = await runDiscoveryCore(
      updatedCampaign,
      existingProspectsForCamp,
      currentUser,
      {
        overrideAudience: nextKeyword,
        overrideProvider: 'web_only',
        emailOnly: true,
        includeYouTube,
        skipCampaignSave: true,
      }
    );

    const labelPrefix = includeYouTube ? 'Web + YouTube search' : 'Web search';
    if (stepError) {
      setAutopilotStatusText(`${labelPrefix} "${nextKeyword}" error: ${stepError}`);
    } else {
      setAutopilotStatusText(
        `${labelPrefix} "${nextKeyword}" added ${addedProspects.length} ${
          addedProspects.length === 1 ? 'lead' : 'leads'
        }.`
      );
    }

    return { campaign: updatedCampaign, addedProspects };
  };

  const runScheduledEmailBatch = async (
    campaignInput: Campaign,
    campProspects: Prospect[],
    currentUser: User | null,
    token: string | null,
    options?: { skipCampaignTimestampUpdate?: boolean }
  ): Promise<{ campaign: Campaign; sentCount: number; firstError: string }> => {
    const camp = withNormalizedAutopilot(campaignInput);
    const cfg = normalizeAutopilotConfig(camp);
    const candidates = selectScheduledEmailProspects(
      campProspects,
      camp.id,
      cfg.emailsPerBatch
    );
    if (candidates.length === 0) {
      return { campaign: camp, sentCount: 0, firstError: '' };
    }

    const hint = currentUser?.email || gmailPrefsRef.current.emailHint || undefined;
    const activeToken =
      token && isGoogleTokenUsable(getCachedGmailTokenExpiryMs())
        ? token
        : await ensureFreshGmailToken({
            interactiveFallback: false,
            emailHint: hint,
          });
    if (!activeToken) {
      const pauseMsg = `Email batch paused (${candidates.length} ready) — reconnect Google (Gmail & YouTube).`;
      if (!options?.skipCampaignTimestampUpdate) {
        setAutopilotStatusText(pauseMsg);
      }
      return { campaign: camp, sentCount: 0, firstError: pauseMsg };
    }

    let currentBearerToken: string = activeToken;

    if (!options?.skipCampaignTimestampUpdate) {
      setAutopilotStatusText(
        `Sending ${candidates.length} scheduled ${
          candidates.length === 1 ? 'email' : 'emails'
        } all at once via Gmail...`
      );
    }

    let sentCount = 0;
    let firstError = '';
    const settled = await runWithConcurrency(candidates, 6, async (target) => {
      const sendReq = (bearer: string) =>
        fetch('/api/gmail/send', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${bearer}`,
          },
          body: JSON.stringify({
            to: target.email,
            subject: target.emailSubject,
            body: target.emailBody,
            fromName: camp.senderName,
          }),
        });

      const res = await sendReq(currentBearerToken);
      if (res.status === 401) {
        clearCachedGmailToken();
      }

      const payload = (await res.json()) as {
        id?: string;
        threadId?: string;
        message?: string;
      };

      if (!res.ok) {
        throw new Error(
          res.status === 401
            ? 'Google token expired — click Reconnect Google to resume sending.'
            : payload.message || `Email send failed for ${target.email}`
        );
      }

      const sentAtIso = new Date().toISOString();
      const messageId = payload.id ?? '';
      const threadId = payload.threadId ?? '';

      setProspects((prev) =>
        prev.map((p) =>
          p.id === target.id
            ? {
                ...p,
                status: 'sent',
                gmailMessageId: messageId,
                gmailThreadId: threadId,
                sentAtIso,
              }
            : p
        )
      );

      const logEntry: OutreachLog = {
        id: makeId('log'),
        ownerId: currentUser?.uid ?? 'local_preview',
        campaignId: camp.id,
        prospectId: target.id,
        companyName: target.companyName,
        recipientEmail: target.email,
        subject: target.emailSubject,
        gmailMessageId: messageId,
        gmailThreadId: threadId,
        eventType: 'sent',
        note: 'Scheduled Autopilot dispatch',
        createdAtIso: sentAtIso,
      };

      if (currentUser) {
        await markProspectSentDoc({
          campaignId: camp.id,
          prospectId: target.id,
          gmailMessageId: messageId,
          gmailThreadId: threadId,
          sentAtIso,
        });
        await createOutreachLogDoc(logEntry);
      }

      setLogs((prev) => [logEntry, ...prev]);
      return target.id;
    });

    for (const r of settled) {
      if (r.status === 'fulfilled') {
        sentCount += 1;
      } else if (!firstError) {
        firstError = r.reason instanceof Error ? r.reason.message : 'Email send failed.';
      }
    }

    if (sentCount > 0) {
      if (!options?.skipCampaignTimestampUpdate) {
        const updatedCamp: Campaign = {
          ...camp,
          lastEmailRunAtIso: new Date().toISOString(),
        };
        await updateCampaignLocalAndCloud(updatedCamp, currentUser);
        setAutopilotStatusText(
          `Sent ${sentCount} scheduled ${sentCount === 1 ? 'email' : 'emails'} all at once via Gmail.`
        );
        return { campaign: updatedCamp, sentCount, firstError };
      }
      return { campaign: camp, sentCount, firstError };
    }

    if (firstError && !options?.skipCampaignTimestampUpdate) {
      setAutopilotStatusText(firstError);
    }
    return { campaign: camp, sentCount: 0, firstError };
  };

  const postSingleYouTubeCommentCore = async (
    target: Prospect,
    campaignInput: Campaign,
    currentUser: User | null,
    bearerToken: string,
    videoIdOverride?: string,
    videoTitle?: string
  ): Promise<Prospect> => {
    const channelUrl = extractYouTubeChannelFromProspect(target);
    const commentText = (target.youtubeComment ?? '').trim();
    const hint = currentUser?.email || gmailPrefsRef.current.emailHint || undefined;
    const postCommentReq = (bearer: string) =>
      fetch('/api/youtube/comment', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bearer}`,
        },
        body: JSON.stringify({
          channelUrl,
          videoId: videoIdOverride || target.youtubeVideoId || '',
          videoTitle: videoTitle || '',
          commentText,
        }),
      });

    const res = await postCommentReq(bearerToken);

    const payload = (await res.json()) as {
      error?: string;
      message?: string;
      nonSendable?: boolean;
      commentId?: string;
      videoId?: string;
      videoTitle?: string;
      commentedAtIso?: string;
    };

    if (!res.ok) {
      if (res.status === 401 || payload.error === 'YOUTUBE_AUTH_REQUIRED') {
        clearCachedGmailToken();
      }
      if (
        payload.nonSendable ||
        isNonSendableYouTubeReason(payload.error || payload.message || '')
      ) {
        void removeNonSendableYouTubeComments([target.id]);
      }
      throw new Error(
        payload.message || `YouTube comment failed for ${target.companyName}`
      );
    }

    const commentedAtIso = payload.commentedAtIso || new Date().toISOString();
    const resolvedVid = payload.videoId || videoIdOverride || target.youtubeVideoId || '';
    const commentId = payload.commentId || '';
    const ytHandle = target.youtubeHandle || extractYouTubeHandle(channelUrl);

    const updatedProspect: Prospect = {
      ...target,
      youtubeChannelUrl: channelUrl,
      youtubeHandle: ytHandle,
      youtubeVideoId: resolvedVid,
      youtubeCommentId: commentId,
      youtubeStatus: 'commented',
      youtubeCommentedAtIso: commentedAtIso,
    };

    setProspects((prev) =>
      prev.map((p) => (p.id === target.id ? updatedProspect : p))
    );

    const logEntry: OutreachLog = {
      id: makeId('log'),
      ownerId: currentUser?.uid ?? 'local_preview',
      campaignId: campaignInput.id,
      prospectId: target.id,
      companyName: target.companyName,
      recipientEmail: ytHandle || channelUrl,
      subject: payload.videoTitle
        ? `YouTube Comment (${payload.videoTitle})`
        : resolvedVid
        ? `YouTube Video (${resolvedVid})`
        : 'YouTube Comment',
      gmailMessageId: commentId,
      gmailThreadId: resolvedVid,
      eventType: 'yt_commented',
      note: commentText.slice(0, 120),
      createdAtIso: commentedAtIso,
    };

    if (currentUser) {
      await markProspectYouTubeCommentedDoc({
        campaignId: campaignInput.id,
        prospectId: target.id,
        youtubeCommentedAtIso: commentedAtIso,
        youtubeVideoId: resolvedVid,
        youtubeCommentId: commentId,
        youtubeChannelUrl: channelUrl,
        youtubeHandle: ytHandle,
        youtubeComment: commentText,
      });
      await createOutreachLogDoc(logEntry);
    }
    setLogs((prev) => [logEntry, ...prev]);

    return updatedProspect;
  };

  const runScheduledYouTubeBatch = async (
    campaignInput: Campaign,
    campProspects: Prospect[],
    currentUser: User | null,
    token: string | null,
    options?: {
      force?: boolean;
      interactive?: boolean;
      skipCampaignTimestampUpdate?: boolean;
    }
  ): Promise<{
    campaign: Campaign;
    commentedCount: number;
    firstError: string;
    prospects: Prospect[];
  }> => {
    const camp = withNormalizedAutopilot(campaignInput);
    const cfg = normalizeAutopilotConfig(camp);

    const candidates = selectScheduledYouTubeProspects(
      campProspects,
      camp.id,
      options?.force ? AUTOPILOT_LIMITS.allAtOnceBatchSize : cfg.emailsPerBatch
    );

    if (candidates.length === 0) {
      return { campaign: camp, commentedCount: 0, firstError: '', prospects: campProspects };
    }

    const hint = currentUser?.email || gmailPrefsRef.current.emailHint || undefined;
    const activeToken =
      token && isGoogleTokenUsable(getCachedGmailTokenExpiryMs())
        ? token
        : await ensureFreshGmailToken({
            interactiveFallback: Boolean(options?.interactive),
            emailHint: hint,
          });

    if (!activeToken) {
      const pauseMsg = `YouTube commenting paused (${candidates.length} ready) — connect Google (Gmail & YouTube).`;
      if (!options?.skipCampaignTimestampUpdate) {
        setAutopilotStatusText(pauseMsg);
      }
      return { campaign: camp, commentedCount: 0, firstError: pauseMsg, prospects: campProspects };
    }

    let commentedCount = 0;
    let firstError = '';
    const updatedMap = new Map<string, Prospect>();

    if (!options?.skipCampaignTimestampUpdate) {
      setAutopilotStatusText(
        `Posting custom YouTube comments on ${candidates.length} ${
          candidates.length === 1 ? 'channel' : 'channels'
        } automatically...`
      );
    }

    const settled = await runWithConcurrency(candidates, 4, async (target) => {
      setPostingYouTubeId(target.id);
      try {
        const updated = await postSingleYouTubeCommentCore(
          target,
          camp,
          currentUser,
          activeToken
        );
        return updated;
      } finally {
        setPostingYouTubeId((prev) => (prev === target.id ? null : prev));
      }
    });

    for (const r of settled) {
      if (r.status === 'fulfilled') {
        commentedCount += 1;
        updatedMap.set(r.value.id, r.value);
      } else if (!firstError) {
        firstError = r.reason instanceof Error ? r.reason.message : 'YouTube comment failed.';
      }
    }

    const updatedList =
      updatedMap.size > 0
        ? campProspects.map((p) => updatedMap.get(p.id) ?? p)
        : campProspects;

    let updatedCamp = camp;
    if (commentedCount > 0) {
      if (!options?.skipCampaignTimestampUpdate) {
        updatedCamp = {
          ...camp,
          lastEmailRunAtIso: new Date().toISOString(),
        };
        await updateCampaignLocalAndCloud(updatedCamp, currentUser);
        setAutopilotStatusText(
          `Posted ${commentedCount} custom YouTube ${
            commentedCount === 1 ? 'comment' : 'comments'
          } automatically.`
        );
      }
    } else if (firstError && !options?.skipCampaignTimestampUpdate) {
      setAutopilotStatusText(firstError);
    }

    return {
      campaign: updatedCamp,
      commentedCount,
      firstError,
      prospects: updatedList,
    };
  };

  const runScheduledDispatchAllAtOnce = async (params: {
    campaign: Campaign;
    prospects: Prospect[];
    currentUser: User | null;
    token: string | null;
    includeYouTubeComments: boolean;
    interactive?: boolean;
  }): Promise<{
    campaign: Campaign;
    sentCount: number;
    commentedCount: number;
    firstError: string;
  }> => {
    const camp = withNormalizedAutopilot(params.campaign);
    const cfg = normalizeAutopilotConfig(camp);
    const emailCandidates = selectScheduledEmailProspects(
      params.prospects,
      camp.id,
      cfg.emailsPerBatch
    );
    const ytCandidates = params.includeYouTubeComments
      ? selectScheduledYouTubeProspects(
          params.prospects,
          camp.id,
          cfg.emailsPerBatch >= 100 ? AUTOPILOT_LIMITS.allAtOnceBatchSize : cfg.emailsPerBatch
        )
      : [];

    if (emailCandidates.length === 0 && ytCandidates.length === 0) {
      return { campaign: camp, sentCount: 0, commentedCount: 0, firstError: '' };
    }

    const hint = params.currentUser?.email || gmailPrefsRef.current.emailHint || undefined;
    const resolvedToken =
      params.token && isGoogleTokenUsable(getCachedGmailTokenExpiryMs())
        ? params.token
        : await ensureFreshGmailToken({
            interactiveFallback: Boolean(params.interactive),
            emailHint: hint,
          });

    if (!resolvedToken) {
      const pausedMsg = `Outreach batch paused (${emailCandidates.length} email · ${ytCandidates.length} YT ready) — reconnect Google (Gmail & YouTube).`;
      setAutopilotStatusText(pausedMsg);
      return { campaign: camp, sentCount: 0, commentedCount: 0, firstError: pausedMsg };
    }

    setAutopilotStatusText(
      `Dispatching ${emailCandidates.length} ${
        emailCandidates.length === 1 ? 'email' : 'emails'
      }${
        ytCandidates.length > 0
          ? ` & ${ytCandidates.length} YouTube ${
              ytCandidates.length === 1 ? 'comment' : 'comments'
            }`
          : ''
      } automatically...`
    );

    const [emailResult, ytResult] = await Promise.all([
      runScheduledEmailBatch(camp, params.prospects, params.currentUser, resolvedToken, {
        skipCampaignTimestampUpdate: true,
      }),
      ytCandidates.length > 0
        ? runScheduledYouTubeBatch(camp, params.prospects, params.currentUser, resolvedToken, {
            force: cfg.emailsPerBatch >= 100,
            interactive: Boolean(params.interactive),
            skipCampaignTimestampUpdate: true,
          })
        : Promise.resolve({
            campaign: camp,
            commentedCount: 0,
            firstError: '',
            prospects: params.prospects,
          }),
    ]);

    const sentCount = emailResult.sentCount;
    const commentedCount = ytResult.commentedCount;
    const firstError = emailResult.firstError || ytResult.firstError;

    let updatedCamp = camp;
    if (sentCount > 0 || commentedCount > 0) {
      updatedCamp = {
        ...camp,
        lastEmailRunAtIso: new Date().toISOString(),
      };
      await updateCampaignLocalAndCloud(updatedCamp, params.currentUser);
    }

    const summary = formatCombinedDispatchStatus({
      sentCount,
      commentedCount,
      firstError,
    });
    if (summary) {
      setAutopilotStatusText(summary);
    }

    return {
      campaign: updatedCamp,
      sentCount,
      commentedCount,
      firstError,
    };
  };

  const handleRunYouTubeBatchNow = async () => {
    setIsPostingYouTubeBatch(true);
    setGlobalNotice('');
    try {
      const result = await runScheduledYouTubeBatch(
        activeCampaign,
        campaignProspects,
        user,
        gmailToken,
        { force: true, interactive: true, skipCampaignTimestampUpdate: true }
      );
      if (result.commentedCount > 0) {
        setGlobalNotice(
          `Posted ${result.commentedCount} custom YouTube ${
            result.commentedCount === 1 ? 'comment' : 'comments'
          } all at once.`
        );
      } else if (readyYouTubeProspects.length > 0) {
        setGlobalNotice(
          result.firstError ||
            autopilotStatusText ||
            'Reconnect Google (Gmail & YouTube) or enable YouTube Data API v3 to post comments.'
        );
      }
    } catch (err) {
      setGlobalNotice(
        err instanceof Error ? err.message : 'Unable to post YouTube comment batch.'
      );
    } finally {
      setIsPostingYouTubeBatch(false);
    }
  };

  const handleExecuteKeywordNow = async (keyword: string) => {
    if (autopilotBusyRef.current) return;
    autopilotBusyRef.current = true;
    setIsRunningAutopilotCycle(true);
    try {
      const { campaign: afterKeywordCamp, addedProspects } = await runKeywordStep(
        activeCampaign,
        campaignProspects,
        user,
        keyword,
        includeYouTubeInAutopilot
      );
      if (autoPostYouTubeOnTick && addedProspects.length > 0) {
        await runScheduledYouTubeBatch(
          afterKeywordCamp,
          addedProspects,
          user,
          gmailToken,
          { force: true, interactive: false, skipCampaignTimestampUpdate: true }
        );
      }
    } finally {
      autopilotBusyRef.current = false;
      setIsRunningAutopilotCycle(false);
    }
  };

  const handleRunFullCycleNow = async () => {
    if (autopilotBusyRef.current) return;
    autopilotBusyRef.current = true;
    setIsRunningAutopilotCycle(true);
    try {
      const { campaign: afterKeywordCamp, addedProspects } = await runKeywordStep(
        activeCampaign,
        campaignProspects,
        user,
        undefined,
        includeYouTubeInAutopilot
      );
      const mergedCampProspects = [...addedProspects, ...campaignProspects];
      await runScheduledDispatchAllAtOnce({
        campaign: afterKeywordCamp,
        prospects: mergedCampProspects,
        currentUser: user,
        token: gmailToken,
        includeYouTubeComments: autoPostYouTubeOnTick,
        interactive: true,
      });
    } catch (err) {
      setAutopilotStatusText(err instanceof Error ? err.message : 'Autopilot cycle error.');
    } finally {
      autopilotBusyRef.current = false;
      setIsRunningAutopilotCycle(false);
    }
  };

  const handleUpdateAutopilotSchedule = async (updates: {
    keywordIntervalMinutes: number;
    emailIntervalMinutes: number;
    emailsPerBatch: number;
    autoDraft: boolean;
    youtubeCommentStyle: string;
  }) => {
    await updateCampaignLocalAndCloud({
      ...activeCampaign,
      ...updates,
    });
  };

  const handleConfirmArmAutopilot = async () => {
    setShowAutopilotConfirmModal(false);
    const updated: Campaign = {
      ...activeCampaign,
      autopilotEnabled: true,
    };
    await updateCampaignLocalAndCloud(updated);
    setAutopilotStatusText('Autopilot armed — running initial cycle check...');
  };

  const handlePauseAutopilot = async () => {
    await updateCampaignLocalAndCloud({
      ...activeCampaign,
      autopilotEnabled: false,
    });
    setAutopilotStatusText('Autopilot paused.');
  };

  const handleAddManualProspect = async (input: {
    companyName: string;
    contactName: string;
    contactRole: string;
    email: string;
    instagramHandle: string;
    youtubeChannelUrl: string;
    website: string;
    location: string;
    fitReason: string;
  }) => {
    const ownerId = user?.uid ?? 'local_preview';
    const cleanYtUrl =
      normalizeYouTubeChannelUrl(input.youtubeChannelUrl) ||
      normalizeYouTubeChannelUrl(input.website);
    const cleanYtHandle = extractYouTubeHandle(cleanYtUrl || input.youtubeChannelUrl);
    const newProspect: Prospect = {
      id: makeId('lead'),
      ownerId,
      campaignId: activeCampaign.id,
      companyName: input.companyName,
      contactName: input.contactName,
      contactRole: input.contactRole,
      email: input.email,
      website: input.website,
      location: input.location,
      fitReason: input.fitReason || 'Manually added lead',
      sourceUrl: input.website || cleanYtUrl,
      sourceEngine: cleanYtUrl && !input.website ? 'youtube' : 'sample',
      status: 'discovered',
      emailSubject: '',
      emailBody: '',
      gmailMessageId: '',
      gmailThreadId: '',
      sentAtIso: '',
      replySnippet: '',
      instagramHandle: '',
      instagramMessage: '',
      instagramStatus: 'none',
      instagramSentAtIso: '',
      youtubeChannelUrl: cleanYtUrl,
      youtubeHandle: cleanYtHandle,
      youtubeComment: '',
      youtubeStatus: 'none',
      youtubeCommentedAtIso: '',
      youtubeVideoId: '',
      youtubeCommentId: '',
    };

    if (user) {
      await createProspectDoc(newProspect);
    }
    setProspects((prev) => [newProspect, ...prev]);
    setActiveProspectId(newProspect.id);
  };

  const handleLoadSampleLeads = async () => {
    const ownerId = user?.uid ?? 'local_preview';
    const sample = createSampleCampaignAndProspects(ownerId);
    const unique = deduplicateLeads(
      prospects.filter((p) => p.campaignId === activeCampaign.id),
      sample.prospects.map((p) => ({
        companyName: p.companyName,
        contactName: p.contactName,
        contactRole: p.contactRole,
        email: p.email,
        instagramHandle: p.instagramHandle,
        youtubeChannelUrl: p.youtubeChannelUrl ?? '',
        youtubeHandle: p.youtubeHandle ?? '',
        youtubeComment: p.youtubeComment ?? '',
        website: p.website,
        location: p.location,
        fitReason: p.fitReason,
        sourceUrl: p.sourceUrl,
        sourceEngine: 'sample',
      }))
    );

    if (unique.length === 0) {
      setGlobalNotice('Sample leads are already loaded in this campaign.');
      return;
    }

    const toCreate: Prospect[] = unique.map((u, idx) => {
      const template = sample.prospects[idx];
      return {
        id: makeId('sample'),
        ownerId,
        campaignId: activeCampaign.id,
        companyName: u.companyName,
        contactName: u.contactName,
        contactRole: u.contactRole,
        email: u.email,
        website: u.website,
        location: u.location,
        fitReason: u.fitReason,
        sourceUrl: u.sourceUrl,
        sourceEngine: 'sample',
        status: template?.status ?? 'discovered',
        emailSubject: template?.emailSubject ?? '',
        emailBody: template?.emailBody ?? '',
        gmailMessageId: template?.gmailMessageId ?? '',
        gmailThreadId: template?.gmailThreadId ?? '',
        sentAtIso: template?.sentAtIso ?? '',
        replySnippet: '',
        instagramHandle: template?.instagramHandle ?? u.instagramHandle ?? '',
        instagramMessage: template?.instagramMessage ?? '',
        instagramStatus: template?.instagramStatus ?? 'none',
        instagramSentAtIso: template?.instagramSentAtIso ?? '',
        youtubeChannelUrl: template?.youtubeChannelUrl ?? u.youtubeChannelUrl ?? '',
        youtubeHandle: template?.youtubeHandle ?? u.youtubeHandle ?? '',
        youtubeComment: template?.youtubeComment ?? u.youtubeComment ?? '',
        youtubeStatus: template?.youtubeStatus ?? 'none',
        youtubeCommentedAtIso: template?.youtubeCommentedAtIso ?? '',
        youtubeVideoId: template?.youtubeVideoId ?? '',
        youtubeCommentId: template?.youtubeCommentId ?? '',
      };
    });

    if (user) {
      for (const p of toCreate) {
        await createProspectDoc(p);
      }
    }
    setProspects((prev) => [...toCreate, ...prev]);
  };

  const handleDeleteProspect = async (prospect: Prospect) => {
    setProspects((prev) => prev.filter((p) => p.id !== prospect.id));
    setSelectedIds((prev) => prev.filter((id) => id !== prospect.id));
    setPendingSendProspects((prev) => prev.filter((p) => p.id !== prospect.id));
    setPendingYouTubeCommentProspects((prev) => prev.filter((p) => p.id !== prospect.id));
    if (activeProspectId === prospect.id) {
      setActiveProspectId(null);
    }
    if (user) {
      await deleteProspectDoc(prospect.campaignId, prospect.id);
    }
  };

  const handleFindLatestYouTubeVideo = async (
    prospect: Prospect
  ): Promise<{ videoId: string; videoUrl: string; videoTitle: string } | null> => {
    const channelUrl = extractYouTubeChannelFromProspect(prospect);
    if (!channelUrl) {
      setGlobalNotice('Add a YouTube channel URL or @handle first.');
      return null;
    }
    setIsFindingYouTubeVideo(true);
    setGlobalNotice('');
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (gmailToken && isGmailTokenFresh(getCachedGmailTokenExpiryMs())) {
        headers.Authorization = `Bearer ${gmailToken}`;
      }
      const res = await fetch('/api/youtube/latest-video', {
        method: 'POST',
        headers,
        body: JSON.stringify({ channelUrl }),
      });
      const data = (await res.json()) as {
        videoId?: string;
        videoUrl?: string;
        videoTitle?: string;
        message?: string;
      };
      if (!res.ok || !data.videoId) {
        throw new Error(data.message || 'Could not resolve latest video for this channel.');
      }
      const updated: Prospect = {
        ...prospect,
        youtubeChannelUrl: channelUrl,
        youtubeHandle: prospect.youtubeHandle || extractYouTubeHandle(channelUrl),
        youtubeVideoId: data.videoId,
      };
      await handleSaveProspectDraft(updated);
      setGlobalNotice(
        data.videoTitle
          ? `Found latest video for ${prospect.companyName}: "${data.videoTitle}"`
          : `Found latest video (${data.videoId}) for ${prospect.companyName}.`
      );
      return {
        videoId: data.videoId,
        videoUrl: data.videoUrl ?? '',
        videoTitle: data.videoTitle ?? '',
      };
    } catch (err) {
      setGlobalNotice(
        err instanceof Error ? err.message : 'Unable to find latest YouTube video.'
      );
      return null;
    } finally {
      setIsFindingYouTubeVideo(false);
    }
  };

  const handleRegenerateYouTubeComment = async (
    prospect: Prospect,
    customPrompt: string,
    videoTitle?: string
  ): Promise<string | null> => {
    setIsRegeneratingYouTubeComment(true);
    setGlobalNotice('');
    try {
      const draft = await requestAiDraft(
        prospect,
        activeCampaign,
        false,
        true,
        customPrompt,
        videoTitle ?? ''
      );
      const nextComment = draft.youtubeComment || prospect.youtubeComment || '';
      const channelUrl = extractYouTubeChannelFromProspect(prospect);
      const updated: Prospect = {
        ...prospect,
        youtubeChannelUrl: channelUrl,
        youtubeHandle: prospect.youtubeHandle || extractYouTubeHandle(channelUrl),
        youtubeComment: nextComment,
        youtubeStatus:
          prospect.youtubeStatus === 'commented'
            ? 'commented'
            : channelUrl && nextComment
            ? 'drafted'
            : 'none',
      };
      await handleSaveProspectDraft(updated);
      return nextComment;
    } catch (err) {
      setGlobalNotice(
        err instanceof Error ? err.message : 'Could not customize YouTube comment.'
      );
      return null;
    } finally {
      setIsRegeneratingYouTubeComment(false);
    }
  };

  const handlePostYouTubeComment = async (
    prospect: Prospect,
    videoIdOverride?: string,
    videoTitle?: string
  ) => {
    const hint = user?.email || gmailPrefs.emailHint || undefined;
    const token = await ensureFreshGmailToken({
      interactiveFallback: true,
      emailHint: hint,
    });
    if (!token) {
      setGlobalNotice('Connect your Google account with YouTube access before posting comments.');
      return;
    }
    const activeUser = user ?? auth.currentUser;
    if (activeUser && !user) {
      setUser(activeUser);
    }

    setPostingYouTubeId(prospect.id);
    setGlobalNotice('');
    try {
      const updated = await postSingleYouTubeCommentCore(
        prospect,
        activeCampaign,
        activeUser,
        token,
        videoIdOverride,
        videoTitle
      );
      setGlobalNotice(
        `Posted YouTube comment on ${prospect.companyName}${
          updated.youtubeVideoId ? ` (video ${updated.youtubeVideoId})` : ''
        }.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to post YouTube comment.';
      setGlobalNotice(msg);
      throw err;
    } finally {
      setPostingYouTubeId(null);
    }
  };

  const handleConfirmSendEmails = async () => {
    const hint = user?.email || gmailPrefs.emailHint || undefined;
    const token = await ensureFreshGmailToken({
      interactiveFallback: true,
      emailHint: hint,
    });
    if (!token) {
      setGlobalNotice('Connect your Google account with Gmail & YouTube access before sending.');
      return;
    }

    const activeUser = user ?? auth.currentUser;
    if (activeUser && !user) {
      setUser(activeUser);
    }

    const targetCampaignId = activeCampaign.id;
    const targetSenderName = activeCampaign.senderName;
    const emailTargets = [...pendingSendProspects];
    const ytTargets = [...pendingYouTubeCommentProspects];
    if (emailTargets.length === 0 && ytTargets.length === 0) return;

    setIsSendingGmail(true);
    setGlobalNotice('');
    const totalOps = emailTargets.length + ytTargets.length;
    setSendProgress(
      `Dispatching ${emailTargets.length} ${emailTargets.length === 1 ? 'email' : 'emails'}${
        ytTargets.length > 0
          ? ` & ${ytTargets.length} YT ${ytTargets.length === 1 ? 'comment' : 'comments'}`
          : ''
      } all at once...`
    );
    let completedCount = 0;
    let sentCount = 0;
    let commentedCount = 0;
    let firstError = '';

    const bumpProgress = () => {
      completedCount += 1;
      setSendProgress(`Sending all at once (${completedCount}/${totalOps})...`);
    };

    try {
      const [emailSettled, ytSettled] = await Promise.all([
        emailTargets.length > 0
          ? runWithConcurrency(emailTargets, 6, async (target) => {
              const sendBatchReq = (bearer: string) =>
                fetch('/api/gmail/send', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${bearer}`,
                  },
                  body: JSON.stringify({
                    to: target.email,
                    subject: target.emailSubject,
                    body: target.emailBody,
                    fromName: targetSenderName,
                  }),
                });

              const res = await sendBatchReq(token);
              if (res.status === 401) {
                clearCachedGmailToken();
                throw new Error('Google session expired — click Reconnect Google and try again.');
              }

              const payload = (await res.json()) as {
                id?: string;
                threadId?: string;
                message?: string;
              };

              if (!res.ok) {
                throw new Error(payload.message || `Failed to send to ${target.email}`);
              }

              const sentAtIso = new Date().toISOString();
              const messageId = payload.id ?? '';
              const threadId = payload.threadId ?? '';

              setProspects((prev) =>
                prev.map((p) =>
                  p.id === target.id
                    ? {
                        ...p,
                        status: 'sent',
                        gmailMessageId: messageId,
                        gmailThreadId: threadId,
                        sentAtIso,
                      }
                    : p
                )
              );

              setPendingSendProspects((prev) => prev.filter((p) => p.id !== target.id));
              setSelectedIds((prev) => prev.filter((id) => id !== target.id));

              const logEntry: OutreachLog = {
                id: makeId('log'),
                ownerId: activeUser?.uid ?? 'local_preview',
                campaignId: target.campaignId || targetCampaignId,
                prospectId: target.id,
                companyName: target.companyName,
                recipientEmail: target.email,
                subject: target.emailSubject,
                gmailMessageId: messageId,
                gmailThreadId: threadId,
                eventType: 'sent',
                note: 'Sent all at once via Gmail outreach agent',
                createdAtIso: sentAtIso,
              };

              if (activeUser) {
                await markProspectSentDoc({
                  campaignId: target.campaignId || targetCampaignId,
                  prospectId: target.id,
                  gmailMessageId: messageId,
                  gmailThreadId: threadId,
                  sentAtIso,
                });
                await createOutreachLogDoc(logEntry);
              }

              setLogs((prev) => [logEntry, ...prev]);
              bumpProgress();
              return target.id;
            })
          : Promise.resolve([]),
        ytTargets.length > 0
          ? runWithConcurrency(ytTargets, 4, async (target) => {
              setPostingYouTubeId(target.id);
              try {
                const updated = await postSingleYouTubeCommentCore(
                  target,
                  activeCampaign,
                  activeUser ?? null,
                  token
                );
                setPendingYouTubeCommentProspects((prev) =>
                  prev.filter((p) => p.id !== target.id)
                );
                setSelectedIds((prev) => prev.filter((id) => id !== target.id));
                bumpProgress();
                return updated.id;
              } finally {
                setPostingYouTubeId((prev) => (prev === target.id ? null : prev));
              }
            })
          : Promise.resolve([]),
      ]);

      for (const r of emailSettled) {
        if (r.status === 'fulfilled') {
          sentCount += 1;
        } else {
          bumpProgress();
          if (!firstError) {
            firstError = r.reason instanceof Error ? r.reason.message : 'Gmail send error.';
          }
        }
      }

      for (const r of ytSettled) {
        if (r.status === 'fulfilled') {
          commentedCount += 1;
        } else {
          bumpProgress();
          if (!firstError) {
            firstError = r.reason instanceof Error ? r.reason.message : 'YouTube comment error.';
          }
        }
      }

      if (firstError && sentCount === 0 && commentedCount === 0) {
        throw new Error(firstError);
      }

      const parts: string[] = [];
      if (sentCount > 0) parts.push(`sent ${sentCount} ${sentCount === 1 ? 'email' : 'emails'}`);
      if (commentedCount > 0) {
        parts.push(
          `posted ${commentedCount} YouTube ${commentedCount === 1 ? 'comment' : 'comments'}`
        );
      }
      const summary = parts.length > 0 ? `Successfully ${parts.join(' and ')} all at once.` : '';
      setGlobalNotice(firstError ? `${summary} (${firstError})`.trim() : summary);
    } catch (err) {
      setGlobalNotice(err instanceof Error ? err.message : 'Batch outreach stopped with an error.');
    } finally {
      setIsSendingGmail(false);
      setSendProgress('');
    }
  };

  const handleCheckReplies = async () => {
    const targetCampaignId = activeCampaign.id;
    const sentWithThreads = campaignProspects.filter(
      (p) => p.status === 'sent' && p.gmailThreadId && !p.gmailThreadId.startsWith('demo-')
    );
    if (sentWithThreads.length === 0) {
      setReplyStatusNote('No live Gmail threads to check yet.');
      return;
    }

    const targetsById = new Map(sentWithThreads.map((p) => [p.id, p]));
    const hint = user?.email || gmailPrefs.emailHint || undefined;
    let token = await ensureFreshGmailToken({
      interactiveFallback: true,
      emailHint: hint,
    });
    if (!token) {
      setReplyStatusNote('Connect Google & Gmail to sync live thread replies.');
      return;
    }

    const activeUser = user ?? auth.currentUser;
    if (activeUser && !user) {
      setUser(activeUser);
    }

    setIsCheckingReplies(true);
    setReplyStatusNote('');
    try {
      const postCheck = (bearer: string) =>
        fetch('/api/gmail/check-replies', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${bearer}`,
          },
          body: JSON.stringify({
            threads: sentWithThreads.map((p) => ({
              prospectId: p.id,
              threadId: p.gmailThreadId,
            })),
          }),
        });

      const res = await postCheck(token);
      if (res.status === 401) {
        clearCachedGmailToken();
        throw new Error('Google session expired — click Reconnect Google and try again.');
      }

      const data = (await res.json()) as {
        updates?: Array<{ prospectId: string; hasReply: boolean; replySnippet: string }>;
        message?: string;
      };

      if (!res.ok) {
        throw new Error(data.message || 'Reply check failed.');
      }

      const updates = data.updates ?? [];
      if (updates.length === 0) {
        setReplyStatusNote('Checked Gmail threads — no new replies yet.');
        return;
      }

      for (const u of updates) {
        const match = targetsById.get(u.prospectId);
        if (!match) continue;

        setProspects((prev) =>
          prev.map((p) =>
            p.id === u.prospectId ? { ...p, status: 'replied', replySnippet: u.replySnippet } : p
          )
        );

        const logEntry: OutreachLog = {
          id: makeId('log'),
          ownerId: activeUser?.uid ?? 'local_preview',
          campaignId: match.campaignId || targetCampaignId,
          prospectId: match.id,
          companyName: match.companyName,
          recipientEmail: match.email,
          subject: match.emailSubject,
          gmailMessageId: match.gmailMessageId,
          gmailThreadId: match.gmailThreadId,
          eventType: 'replied',
          note: u.replySnippet,
          createdAtIso: new Date().toISOString(),
        };

        if (activeUser) {
          await markProspectStatusDoc({
            campaignId: match.campaignId || targetCampaignId,
            prospectId: match.id,
            status: 'replied',
            replySnippet: u.replySnippet,
          });
          await createOutreachLogDoc(logEntry);
        }
        setLogs((prev) => [logEntry, ...prev]);
      }

      setReplyStatusNote(
        `Found ${updates.length} new customer ${updates.length === 1 ? 'reply' : 'replies'}.`
      );
    } catch (err) {
      setReplyStatusNote(err instanceof Error ? err.message : 'Unable to check replies.');
    } finally {
      setIsCheckingReplies(false);
    }
  };

  const campaignProspects = useMemo(
    () => prospects.filter((p) => p.campaignId === activeCampaign.id),
    [prospects, activeCampaign.id]
  );

  const campaignLogs = useMemo(
    () => logs.filter((l) => l.campaignId === activeCampaign.id),
    [logs, activeCampaign.id]
  );

  const metrics = useMemo(() => computePipelineMetrics(campaignProspects), [campaignProspects]);

  const queueProspects = useMemo(
    () => getSendableEmailProspects(campaignProspects),
    [campaignProspects]
  );

  const sentProspects = useMemo(
    () =>
      campaignProspects.filter(
        (p) =>
          p.status === 'sent' ||
          p.status === 'replied' ||
          p.youtubeStatus === 'commented'
      ),
    [campaignProspects]
  );

  const visibleTableProspects = useMemo(() => {
    const baseList = activeView === 'queue' ? queueProspects : campaignProspects;
    return filterProspects(baseList, searchQuery, activeView === 'queue' ? 'all' : statusFilter);
  }, [activeView, queueProspects, campaignProspects, searchQuery, statusFilter]);

  const activeProspect = useMemo(
    () => campaignProspects.find((p) => p.id === activeProspectId) ?? null,
    [campaignProspects, activeProspectId]
  );

  const prepareYouTubeTargets = useCallback(
    (pool: Prospect[], camp: Campaign = activeCampaign): Prospect[] =>
      filterSendableYouTubeProspects(pool, camp.id).slice(
        0,
        AUTOPILOT_LIMITS.allAtOnceBatchSize
      ),
    [activeCampaign]
  );

  const readyYouTubeProspects = useMemo(
    () => prepareYouTubeTargets(campaignProspects, activeCampaign),
    [prepareYouTubeTargets, campaignProspects, activeCampaign]
  );

  // Syntactic auto-prune: clear any stale or unresolved-token YouTube drafts immediately
  useEffect(() => {
    const badSyntacticIds = campaignProspects
      .filter((p) => {
        if (p.status === 'archived') return false;
        if (p.youtubeStatus === 'commented') return false;
        const hasDraftFlag = p.youtubeStatus === 'drafted';
        const hasCommentText = (p.youtubeComment ?? '').trim().length > 0;
        if (!hasDraftFlag && !hasCommentText) return false;
        return !isYouTubeCommentSendable(p);
      })
      .map((p) => p.id);
    if (badSyntacticIds.length > 0) {
      void removeNonSendableYouTubeComments(badSyntacticIds);
    }
  }, [campaignProspects, removeNonSendableYouTubeComments]);

  // Proactive live prune: remove YouTube comments whose latest video doesn't exist or has comments disabled
  const checkedYouTubePruneRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const unverified = filterSendableYouTubeProspects(campaignProspects).filter((p) => {
      if (p.id.startsWith('sample_')) return false;
      const ytUrl = extractYouTubeChannelFromProspect(p);
      const cacheKey = `${p.id}:${ytUrl}:${p.youtubeVideoId || ''}`;
      return !checkedYouTubePruneRef.current.has(cacheKey);
    });
    if (unverified.length === 0) return;

    const batch = unverified.slice(0, 10);
    for (const p of batch) {
      const ytUrl = extractYouTubeChannelFromProspect(p);
      checkedYouTubePruneRef.current.add(`${p.id}:${ytUrl}:${p.youtubeVideoId || ''}`);
    }

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (gmailToken && isGmailTokenFresh(getCachedGmailTokenExpiryMs())) {
            headers.Authorization = `Bearer ${gmailToken}`;
          }
          const res = await fetch('/api/youtube/prune-non-sendable', {
            method: 'POST',
            headers,
            body: JSON.stringify({
              items: batch.map((p) => ({
                id: p.id,
                prospectId: p.id,
                channelUrl: extractYouTubeChannelFromProspect(p),
                videoId: p.youtubeVideoId || '',
                commentText: p.youtubeComment || '',
              })),
            }),
          });
          if (!res.ok) return;
          const data = (await res.json()) as {
            results?: Array<{
              id?: string;
              prospectId?: string;
              sendable: boolean;
              videoId?: string;
            }>;
          };
          const results = data.results ?? [];
          const badIds = results
            .filter((r) => !r.sendable)
            .map((r) => r.id || r.prospectId || '')
            .filter(Boolean);
          if (badIds.length > 0) {
            await removeNonSendableYouTubeComments(badIds);
          }
          const resolvedVideoMap = new Map(
            results
              .filter((r) => r.sendable && r.videoId && (r.id || r.prospectId))
              .map((r) => [(r.id || r.prospectId)!, r.videoId!])
          );
          if (resolvedVideoMap.size > 0) {
            const authUser = user ?? auth.currentUser;
            const toPersistVideo: Prospect[] = [];
            for (const p of prospectsRef.current) {
              if (p.status === 'archived') continue;
              const nextVid = resolvedVideoMap.get(p.id);
              if (!nextVid || p.youtubeVideoId === nextVid) continue;
              const ytUrl = extractYouTubeChannelFromProspect(p);
              checkedYouTubePruneRef.current.add(`${p.id}:${ytUrl}:${nextVid}`);
              toPersistVideo.push({ ...p, youtubeVideoId: nextVid });
            }
            if (toPersistVideo.length > 0) {
              setProspects((prev) =>
                prev.map((p) => {
                  if (p.status === 'archived') return p;
                  const nextVid = resolvedVideoMap.get(p.id);
                  if (!nextVid || p.youtubeVideoId === nextVid) return p;
                  return { ...p, youtubeVideoId: nextVid };
                })
              );
              if (authUser) {
                const cloudTargets = toPersistVideo.filter(
                  (item) => !item.id.startsWith('sample_') && item.ownerId === authUser.uid
                );
                if (cloudTargets.length > 0) {
                  await Promise.all(
                    cloudTargets.map((item) => updateProspectDraftFields(item).catch(() => {}))
                  );
                }
              }
            }
          }
        } catch {
          // Ignore transient network errors during background prune
        }
      })();
    }, 500);

    return () => window.clearTimeout(timer);
  }, [campaignProspects, gmailToken, user, removeNonSendableYouTubeComments]);

  // Live refs for the interval scheduler so timers always see fresh state without re-creating intervals
  const autopilotBusyRef = useRef(false);
  const latestSchedulerRef = useRef({
    activeCampaign,
    campaignProspects,
    user,
    gmailToken,
    includeYouTubeInAutopilot,
    autoPostYouTubeOnTick,
    runKeywordStep,
    runScheduledDispatchAllAtOnce,
    runScheduledYouTubeBatch,
  });
  latestSchedulerRef.current = {
    activeCampaign,
    campaignProspects,
    user,
    gmailToken,
    includeYouTubeInAutopilot,
    autoPostYouTubeOnTick,
    runKeywordStep,
    runScheduledDispatchAllAtOnce,
    runScheduledYouTubeBatch,
  };

  useEffect(() => {
    if (!activeCampaign.autopilotEnabled) return;

    const tick = async () => {
      if (autopilotBusyRef.current) return;
      const snap = latestSchedulerRef.current;
      let workingCampaign = withNormalizedAutopilot(snap.activeCampaign);
      const cfg = normalizeAutopilotConfig(workingCampaign);
      if (!cfg.autopilotEnabled) return;

      const plan = evaluateAutopilotTickPlan({
        autopilotEnabled: cfg.autopilotEnabled,
        lastKeywordAtIso: cfg.lastKeywordAtIso,
        lastEmailRunAtIso: cfg.lastEmailRunAtIso,
        keywordIntervalMinutes: cfg.keywordIntervalMinutes,
        emailIntervalMinutes: cfg.emailIntervalMinutes,
        nowMs: Date.now(),
      });
      if (!plan.shouldRunKeyword && !plan.shouldRunDispatch) return;

      let freshToken =
        snap.gmailToken && isGoogleTokenUsable(getCachedGmailTokenExpiryMs())
          ? snap.gmailToken
          : getCachedGmailToken();
      if (!freshToken || !isGoogleTokenUsable(getCachedGmailTokenExpiryMs())) {
        const hint = snap.user?.email || gmailPrefsRef.current.emailHint || undefined;
        freshToken = await ensureFreshGmailToken({
          interactiveFallback: false,
          emailHint: hint,
        });
      }

      if (!plan.shouldRunKeyword && plan.shouldRunDispatch) {
        const emailCandidates = selectScheduledEmailProspects(
          snap.campaignProspects,
          workingCampaign.id,
          cfg.emailsPerBatch
        );
        const ytCandidates = snap.autoPostYouTubeOnTick
          ? selectScheduledYouTubeProspects(
              snap.campaignProspects,
              workingCampaign.id,
              cfg.emailsPerBatch >= 100 ? AUTOPILOT_LIMITS.allAtOnceBatchSize : cfg.emailsPerBatch
            )
          : [];

        if (emailCandidates.length === 0 && ytCandidates.length === 0) return;
        if (!freshToken) {
          const pausedMsg = `Outreach batch paused (${emailCandidates.length} email · ${ytCandidates.length} YT ready) — reconnect Google (Gmail & YouTube).`;
          setAutopilotStatusText((prev) => (prev === pausedMsg ? prev : pausedMsg));
          return;
        }
      }

      autopilotBusyRef.current = true;
      setIsRunningAutopilotCycle(true);
      try {
        let workingProspects = snap.campaignProspects;
        let addedCount = 0;
        let addedProspects: Prospect[] = [];

        if (plan.shouldRunKeyword) {
          const stepRes = await snap.runKeywordStep(
            workingCampaign,
            workingProspects,
            snap.user,
            undefined,
            snap.includeYouTubeInAutopilot
          );
          workingCampaign = stepRes.campaign;
          addedProspects = stepRes.addedProspects;
          addedCount = addedProspects.length;
          workingProspects = [...addedProspects, ...workingProspects];
        }

        const shouldDispatchNow = plan.shouldRunKeyword
          ? plan.shouldDispatchAfterKeyword(Date.now(), addedCount)
          : plan.shouldRunDispatch;

        if (shouldDispatchNow) {
          const latestToken =
            freshToken && isGoogleTokenUsable(getCachedGmailTokenExpiryMs())
              ? freshToken
              : getCachedGmailToken();
          await snap.runScheduledDispatchAllAtOnce({
            campaign: workingCampaign,
            prospects: workingProspects,
            currentUser: snap.user,
            token: latestToken,
            includeYouTubeComments: snap.autoPostYouTubeOnTick,
            interactive: false,
          });
        } else if (plan.shouldRunKeyword && snap.autoPostYouTubeOnTick && addedProspects.length > 0) {
          await snap.runScheduledYouTubeBatch(
            workingCampaign,
            addedProspects,
            snap.user,
            freshToken,
            { force: true, interactive: false, skipCampaignTimestampUpdate: true }
          );
        }
      } catch (err) {
        setAutopilotStatusText(err instanceof Error ? err.message : 'Scheduled tick error.');
      } finally {
        autopilotBusyRef.current = false;
        setIsRunningAutopilotCycle(false);
      }
    };

    const initialTimer = window.setTimeout(() => {
      void tick();
    }, 800);
    const intervalId = window.setInterval(() => {
      void tick();
    }, 10_000);

    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalId);
    };
  }, [activeCampaign.id, activeCampaign.autopilotEnabled]);

  const viewTitles: Record<WorkspaceView, string> = {
    pipeline: 'Prospect Pipeline',
    queue: 'Outreach Queue',
    autopilot: 'Autopilot',
    sent: 'Sent & Replies',
    setup: 'Campaign Setup',
  };

  const handleOpenBatchSend = async (emailSubset?: Prospect[], ytSubset?: Prospect[]) => {
    const selectedPool = campaignProspects.filter((p) => selectedIds.includes(p.id));
    const emailPool = emailSubset ?? selectedPool;
    const ytPool = ytSubset ?? emailSubset ?? selectedPool;

    const emailCandidates = getSendableEmailProspects(emailPool);
    let ytCandidates = prepareYouTubeTargets(ytPool, activeCampaign);

    const unverifiedYt = ytCandidates.filter((p) => {
      if (p.id.startsWith('sample_')) return false;
      const ytUrl = extractYouTubeChannelFromProspect(p);
      return !checkedYouTubePruneRef.current.has(`${p.id}:${ytUrl}:${p.youtubeVideoId || ''}`);
    });

    if (unverifiedYt.length > 0) {
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (gmailToken && isGmailTokenFresh(getCachedGmailTokenExpiryMs())) {
          headers.Authorization = `Bearer ${gmailToken}`;
        }
        const res = await fetch('/api/youtube/prune-non-sendable', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            items: unverifiedYt.map((p) => ({
              id: p.id,
              prospectId: p.id,
              channelUrl: extractYouTubeChannelFromProspect(p),
              videoId: p.youtubeVideoId || '',
              commentText: p.youtubeComment || '',
            })),
          }),
        });
        if (res.ok) {
          const data = (await res.json()) as {
            results?: Array<{ id?: string; prospectId?: string; sendable: boolean; videoId?: string }>;
          };
          const badSet = new Set(
            (data.results ?? [])
              .filter((r) => !r.sendable)
              .map((r) => r.id || r.prospectId || '')
              .filter(Boolean)
          );
          if (badSet.size > 0) {
            void removeNonSendableYouTubeComments(Array.from(badSet));
            ytCandidates = ytCandidates.filter((p) => !badSet.has(p.id));
          }
          for (const r of data.results ?? []) {
            const rid = r.id || r.prospectId || '';
            if (r.sendable && rid) {
              const matched = unverifiedYt.find((p) => p.id === rid);
              if (matched) {
                const ytUrl = extractYouTubeChannelFromProspect(matched);
                checkedYouTubePruneRef.current.add(
                  `${matched.id}:${ytUrl}:${matched.youtubeVideoId || ''}`
                );
              }
            }
          }
        }
      } catch {
        // Proceed with client-validated candidates if network check is unavailable
      }
    }

    if (emailCandidates.length === 0 && ytCandidates.length === 0) {
      setGlobalNotice(
        'No drafted emails or sendable YouTube comments found in this selection.'
      );
      return;
    }
    setPendingSendProspects(emailCandidates);
    setPendingYouTubeCommentProspects(ytCandidates);
  };

  return (
    <div className="min-h-screen bg-[#F5F4EF] text-[#141517] flex">
      <Sidebar
        activeView={activeView}
        onSelectView={setActiveView}
        campaigns={campaigns}
        activeCampaignId={activeCampaign.id}
        onSelectCampaign={(id) => void handleSelectCampaign(id)}
        onOpenNewCampaign={() => setShowNewCampaignModal(true)}
        autopilotEnabled={Boolean(activeCampaign.autopilotEnabled)}
        user={user}
        hasGmailToken={Boolean(gmailToken)}
        isSigningIn={isSigningIn}
        isRestoringGmail={false}
        keepGmailSignedIn={gmailPrefs.keepSignedIn}
        onToggleKeepGmailSignedIn={handleToggleKeepGmailSignedIn}
        onSignIn={() => void handleGoogleSignIn()}
        onSignOut={() => void handleSignOut()}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
        counts={{
          pipeline: campaignProspects.length,
          queue: queueProspects.length,
          sent: sentProspects.length,
          keywords: activeCampaign.keywordQueue?.length ?? 0,
        }}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 px-4 sm:px-6 bg-white/95 backdrop-blur-sm border-b border-[#E2DFD7] flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden p-2 -ml-1 text-zinc-600 hover:text-[#141517] rounded-md"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-zinc-500 hidden md:inline">Campaigns</span>
              <span className="text-zinc-300 hidden md:inline" aria-hidden="true">
                /
              </span>
              <span className="font-medium text-zinc-700 truncate max-w-[200px] hidden sm:inline">
                {activeCampaign.name}
              </span>
              <span className="text-zinc-300 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <h1 className="font-display font-semibold text-[#141517] truncate">
                {viewTitles[activeView]}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setActiveView('autopilot')}
              className={`h-9 px-3 text-xs font-medium rounded-lg border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                activeCampaign.autopilotEnabled
                  ? 'bg-teal-50 border-teal-300 text-teal-900 hover:bg-teal-100'
                  : 'bg-[#FAF9F5] border-[#E2DFD7] text-zinc-700 hover:bg-[#EFECE4]'
              }`}
            >
              <Zap
                className={`w-3.5 h-3.5 ${
                  activeCampaign.autopilotEnabled ? 'text-[#0F766E]' : 'text-zinc-500'
                }`}
                aria-hidden="true"
              />
              <span className="hidden sm:inline">
                {activeCampaign.autopilotEnabled ? 'Autopilot: Armed' : 'Autopilot'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => handleOpenBatchSend(campaignProspects, campaignProspects)}
              disabled={queueProspects.length === 0 && readyYouTubeProspects.length === 0}
              className="h-9 px-4 text-xs sm:text-sm font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-40 disabled:cursor-not-allowed rounded-lg transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {queueProspects.length > 0 && readyYouTubeProspects.length > 0
                  ? `Send All (${queueProspects.length}E · ${readyYouTubeProspects.length}YT)`
                  : queueProspects.length > 0
                  ? `Send All Queued (${queueProspects.length})`
                  : `Post All YT (${readyYouTubeProspects.length})`}
              </span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-[1360px] w-full mx-auto space-y-6">
          {!user && authInitialized && (
            <div className="bg-white border border-[#E2DFD7] rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="text-xs sm:text-sm text-zinc-600">
                Preview workspace active. Sign in with Google to save campaigns to cloud storage, send scheduled or manual outreach emails from your Gmail, and post YouTube comments.
              </p>
              <button
                type="button"
                onClick={() => void handleGoogleSignIn()}
                disabled={isSigningIn}
                className="h-8 px-3.5 text-xs font-semibold text-[#0F766E] bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                {isSigningIn ? 'Connecting...' : 'Connect Google (Gmail & YouTube)'}
              </button>
            </div>
          )}

          {globalNotice && (
            <div
              role="status"
              className="bg-white border border-[#E2DFD7] rounded-xl px-4 py-3 flex items-center justify-between gap-3 text-sm text-[#141517]"
            >
              <span>{globalNotice}</span>
              <button
                type="button"
                onClick={() => setGlobalNotice('')}
                className="text-xs font-medium text-zinc-500 hover:text-[#141517] whitespace-nowrap shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {(activeView === 'pipeline' ||
            activeView === 'queue' ||
            activeView === 'sent' ||
            activeView === 'autopilot') && (
            <section
              aria-label="Campaign metrics"
              className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-[#E2DFD7] border border-[#E2DFD7] rounded-xl overflow-hidden"
            >
              <div className="bg-white p-4 sm:p-5 space-y-1">
                <p className="text-xs font-medium text-zinc-500">Discovered Prospects</p>
                <div className="flex flex-wrap items-baseline gap-2">
                  <p className="font-mono text-2xl font-semibold text-[#141517] tabular-nums">
                    {metrics.total}
                  </p>
                  {metrics.youtubeFound > 0 && (
                    <span className="font-mono text-xs text-zinc-500 tabular-nums">
                      {`${metrics.youtubeFound} YT`}
                    </span>
                  )}
                </div>
              </div>
              <div className="bg-white p-4 sm:p-5 space-y-1">
                <p className="text-xs font-medium text-zinc-500">Ready to Send</p>
                <p className="font-mono text-2xl font-semibold text-[#0F766E] tabular-nums">
                  {metrics.readyToSend}
                </p>
              </div>
              <div className="bg-white p-4 sm:p-5 space-y-1">
                <p className="text-xs font-medium text-zinc-500">Emails Sent</p>
                <div className="flex flex-wrap items-baseline gap-2">
                  <p className="font-mono text-2xl font-semibold text-emerald-700 tabular-nums">
                    {metrics.sent}
                  </p>
                  {metrics.youtubeCommented > 0 && (
                    <span className="font-mono text-xs text-emerald-700 tabular-nums">
                      {`+ ${metrics.youtubeCommented} YT`}
                    </span>
                  )}
                </div>
              </div>
              <div className="bg-white p-4 sm:p-5 space-y-1">
                <p className="text-xs font-medium text-zinc-500">Customer Replies</p>
                <div className="flex items-baseline gap-2">
                  <p className="font-mono text-2xl font-semibold text-[#141517] tabular-nums">
                    {metrics.replied}
                  </p>
                  <span className="font-mono text-xs text-zinc-500 tabular-nums">
                    {metrics.replyRatePct}% rate
                  </span>
                </div>
              </div>
            </section>
          )}

          {(activeView === 'pipeline' || activeView === 'queue') && (
            <>
              {activeView === 'pipeline' && (
                <DiscoveryBar
                  targetAudience={activeCampaign.targetAudience}
                  onChangeTargetAudience={(val) =>
                    setCampaigns((prev) =>
                      prev.map((c) =>
                        c.id === activeCampaign.id
                          ? {
                              ...c,
                              targetAudience: val,
                              searchProvider:
                                !manualChannelLock && val.trim() !== c.targetAudience.trim()
                                  ? 'all'
                                  : c.searchProvider,
                            }
                          : c
                      )
                    )
                  }
                  searchProvider={activeCampaign.searchProvider}
                  onChangeSearchProvider={(provider) => {
                    setManualChannelLock(provider !== 'all');
                    const defaultWebPrefix =
                      'Independent specialty coffee roasters in Portland and Seattle';
                    const fullDefaultWebPrompt =
                      'Independent specialty coffee roasters in Portland and Seattle handling wholesale emails and DMs manually';
                    const defaultYtPrompt =
                      'Tech reviewers, fitness creators, and coding educators on YouTube';
                    const currentAudience = activeCampaign.targetAudience.trim();
                    const isDefaultPrompt =
                      !currentAudience ||
                      currentAudience.startsWith(defaultWebPrefix) ||
                      currentAudience === defaultYtPrompt;

                    let nextAudience = activeCampaign.targetAudience;
                    if (isDefaultPrompt) {
                      nextAudience =
                        provider === 'youtube' ? defaultYtPrompt : fullDefaultWebPrompt;
                    }
                    void updateCampaignLocalAndCloud({
                      ...activeCampaign,
                      searchProvider: provider,
                      targetAudience: nextAudience,
                    });
                  }}
                  autoDraft={activeCampaign.autoDraft}
                  onChangeAutoDraft={(checked) =>
                    void updateCampaignLocalAndCloud({
                      ...activeCampaign,
                      autoDraft: checked,
                    })
                  }
                  autoPostYouTube={autoPostYouTubeAfterDiscovery}
                  onChangeAutoPostYouTube={setAutoPostYouTubeAfterDiscovery}
                  prioritizeFrequentCreators={prioritizeFrequentCreators}
                  onChangePrioritizeFrequentCreators={setPrioritizeFrequentCreators}
                  hasGoogleToken={Boolean(gmailToken)}
                  tavilyConfigured={tavilyConfigured}
                  exaConfigured={exaConfigured}
                  firecrawlConfigured={firecrawlConfigured}
                  geminiConfigured={geminiConfigured}
                  isDiscovering={isDiscovering}
                  isResearchingKeywords={isResearchingKeywords}
                  discoveryProgress={discoveryProgress}
                  sources={discoverySources}
                  errorMsg={discoveryError}
                  onDismissError={() => setDiscoveryError('')}
                  onRunDiscovery={() => void handleRunDiscovery()}
                  onOpenAddProspect={() => setShowAddProspectModal(true)}
                  onQuickResearchKeyword={() => void handleQuickSuggestKeyword()}
                />
              )}

              <div
                className={`grid gap-6 ${
                  activeProspect ? 'grid-cols-1 xl:grid-cols-12' : 'grid-cols-1'
                }`}
              >
                <div className={activeProspect ? 'xl:col-span-7 min-w-0' : 'min-w-0'}>
                  <ProspectTable
                    prospects={visibleTableProspects}
                    selectedIds={selectedIds}
                    activeProspectId={activeProspectId}
                    searchQuery={searchQuery}
                    onChangeSearchQuery={setSearchQuery}
                    statusFilter={statusFilter}
                    onChangeStatusFilter={setStatusFilter}
                    onToggleSelect={(id) =>
                      setSelectedIds((prev) =>
                        prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
                      )
                    }
                    onToggleSelectAll={() => {
                      const visibleIds = visibleTableProspects.map((p) => p.id);
                      const allIn =
                        visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id));
                      setSelectedIds(allIn ? [] : visibleIds);
                    }}
                    onSelectProspect={(id) =>
                      setActiveProspectId((prev) => (prev === id ? null : id))
                    }
                    onBatchFindEmails={() => void handleBatchFindEmails()}
                    onBatchDraft={() => void handleBatchDraft()}
                    onBatchSend={() => {
                      const visibleSelected = visibleTableProspects.filter((p) =>
                        selectedIds.includes(p.id)
                      );
                      handleOpenBatchSend(visibleSelected, visibleSelected);
                    }}
                    onBatchSendAllReady={() =>
                      handleOpenBatchSend(campaignProspects, campaignProspects)
                    }
                    onLoadSampleLeads={() => void handleLoadSampleLeads()}
                    isLoading={isLoadingData}
                    isDraftingBatch={isDraftingBatch}
                    isFindingEmailsBatch={isFindingEmailsBatch}
                    isSplitOpen={Boolean(activeProspect)}
                    showStatusTabs={activeView === 'pipeline'}
                    campaignReadyEmailCount={queueProspects.length}
                    campaignReadyYouTubeCount={readyYouTubeProspects.length}
                    emptyTitle={
                      activeView === 'queue'
                        ? 'No emails queued to send yet'
                        : 'No prospects in this campaign yet'
                    }
                    emptyDescription={
                      activeView === 'queue'
                        ? 'Draft outreach emails and confirm a recipient email address for prospects in your pipeline to queue them here.'
                        : 'Enter a keyword above and click Find All Prospects to search Web and YouTube channels all at once, or load sample leads to test the workflow.'
                    }
                  />
                </div>

                {activeProspect && (
                  <div className="xl:col-span-5 min-w-0 xl:sticky xl:top-[4.5rem] xl:max-h-[calc(100vh-5.5rem)] xl:overflow-y-auto">
                    <ProspectDrawer
                      prospect={activeProspect}
                      isDrafting={draftingId === activeProspect.id}
                      isEnriching={enrichingId === activeProspect.id}
                      isFindingEmail={findingEmailId === activeProspect.id}
                      isFindingYouTubeVideo={isFindingYouTubeVideo}
                      isRegeneratingYouTubeComment={isRegeneratingYouTubeComment}
                      isPostingYouTube={postingYouTubeId === activeProspect.id}
                      hasGoogleToken={Boolean(gmailToken)}
                      youtubeCommentStyle={
                        activeCampaign.youtubeCommentStyle || DEFAULT_YOUTUBE_COMMENT_STYLE
                      }
                      onClose={() => setActiveProspectId(null)}
                      onSaveDraft={handleSaveProspectDraft}
                      onGenerateAiDraft={handleGenerateSingleDraft}
                      onEnrichFromWebsite={handleEnrichProspect}
                      onFindEmail={handleFindSingleEmail}
                      onRequestSend={(p) => {
                        setPendingSendProspects([p]);
                        setPendingYouTubeCommentProspects(prepareYouTubeTargets([p], activeCampaign));
                      }}
                      onFindLatestYouTubeVideo={handleFindLatestYouTubeVideo}
                      onRegenerateYouTubeComment={handleRegenerateYouTubeComment}
                      onPostYouTubeComment={handlePostYouTubeComment}
                      onConnectGoogle={() => void handleGoogleSignIn()}
                      onDelete={(p) => void handleDeleteProspect(p)}
                    />
                  </div>
                )}
              </div>
            </>
          )}

          {activeView === 'autopilot' && (
            <AutopilotView
              campaign={activeCampaign}
              geminiConfigured={geminiConfigured}
              hasGmailToken={Boolean(gmailToken)}
              isRestoringGmail={false}
              senderEmail={user?.email ?? ''}
              readyEmailCount={queueProspects.length}
              readyYouTubeProspects={readyYouTubeProspects}
              includeYouTubeInAutopilot={includeYouTubeInAutopilot}
              autoPostYouTubeOnTick={autoPostYouTubeOnTick}
              prioritizeFrequentCreators={prioritizeFrequentCreators}
              isPostingYouTubeBatch={isPostingYouTubeBatch}
              postingYouTubeProspectId={postingYouTubeId}
              isResearchingKeywords={isResearchingKeywords}
              isRunningCycle={isRunningAutopilotCycle || isDiscovering}
              autopilotStatusText={autopilotStatusText}
              keywordRationale={keywordRationale}
              logs={campaignLogs}
              onChangeIncludeYouTube={setIncludeYouTubeInAutopilot}
              onChangeAutoPostYouTube={setAutoPostYouTubeOnTick}
              onChangePrioritizeFrequentCreators={setPrioritizeFrequentCreators}
              onResearchKeywords={handleResearchKeywords}
              onAddManualKeyword={handleAddManualKeyword}
              onRemoveKeyword={handleRemoveKeyword}
              onClearKeywords={handleClearKeywords}
              onExecuteKeywordNow={handleExecuteKeywordNow}
              onUpdateSchedule={handleUpdateAutopilotSchedule}
              onRequestArmAutopilot={() => setShowAutopilotConfirmModal(true)}
              onPauseAutopilot={handlePauseAutopilot}
              onRunFullCycleNow={handleRunFullCycleNow}
              onConnectGmail={() => void handleGoogleSignIn()}
              onRunYouTubeBatchNow={handleRunYouTubeBatchNow}
              onPostSingleYouTubeComment={(p) => handlePostYouTubeComment(p)}
              onRemoveYouTubeComment={handleRemoveYouTubeComment}
              onInspectProspect={(prospectId) => {
                setActiveProspectId(prospectId);
                setActiveView('pipeline');
              }}
            />
          )}

          {activeView === 'sent' && (
            <SentLogsView
              sentProspects={sentProspects}
              logs={campaignLogs}
              hasGmailToken={Boolean(gmailToken)}
              isCheckingReplies={isCheckingReplies}
              statusNote={replyStatusNote}
              onCheckReplies={() => void handleCheckReplies()}
              onSelectProspect={(id) => {
                setActiveProspectId(id);
                setActiveView('pipeline');
              }}
            />
          )}

          {activeView === 'setup' && (
            <CampaignSetupView
              campaign={activeCampaign}
              tavilyConfigured={tavilyConfigured}
              exaConfigured={exaConfigured}
              firecrawlConfigured={firecrawlConfigured}
              geminiConfigured={geminiConfigured}
              onSaveCampaign={updateCampaignLocalAndCloud}
            />
          )}
        </main>
      </div>

      <SendConfirmationModal
        prospects={pendingSendProspects}
        youtubeProspects={pendingYouTubeCommentProspects}
        senderEmail={user?.email ?? ''}
        hasGmailToken={Boolean(gmailToken)}
        isSending={isSendingGmail}
        sendProgress={sendProgress}
        onCancel={() => {
          if (!isSendingGmail) {
            setPendingSendProspects([]);
            setPendingYouTubeCommentProspects([]);
          }
        }}
        onConfirmSend={() => void handleConfirmSendEmails()}
        onConnectGmail={() => void handleGoogleSignIn()}
      />

      <AutopilotConfirmModal
        open={showAutopilotConfirmModal}
        campaign={activeCampaign}
        senderEmail={user?.email ?? ''}
        hasGmailToken={Boolean(gmailToken)}
        readyEmailCount={queueProspects.length}
        readyYouTubeCount={readyYouTubeProspects.length}
        includeYouTubeInAutopilot={includeYouTubeInAutopilot}
        autoPostYouTubeOnTick={autoPostYouTubeOnTick}
        onCancel={() => setShowAutopilotConfirmModal(false)}
        onConfirmArm={() => void handleConfirmArmAutopilot()}
        onConnectGmail={() => void handleGoogleSignIn()}
      />

      <CampaignModal
        open={showNewCampaignModal}
        onClose={() => setShowNewCampaignModal(false)}
        onCreate={handleCreateCampaign}
      />

      <AddProspectModal
        open={showAddProspectModal}
        onClose={() => setShowAddProspectModal(false)}
        onAdd={handleAddManualProspect}
      />
    </div>
  );
}

function authDisplayNameFallback(u: User | null): string {
  if (!u) return 'Alex Rivera';
  return u.displayName || u.email?.split('@')[0] || 'Founder';
}
