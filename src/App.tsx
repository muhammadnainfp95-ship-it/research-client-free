import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { Menu, Send, Zap } from 'lucide-react';
import type {
  Campaign,
  ChatbotModelId,
  ChatbotRoleId,
  ChatMessageItem,
  ChatSession,
  DiscoveredLead,
  DiscoverySource,
  FacebookPageSummary,
  FacebookThreadSummary,
  KnowledgeItem,
  KnowledgeMediaType,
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
  isValidEmail,
  normalizeInstagramHandle,
} from './utils/outreachLogic.ts';
import {
  extractFacebookHandleFromProspect,
  isValidPsid,
  normalizeFacebookHandle,
} from './utils/facebookHelpers.ts';
import {
  AUTOPILOT_LIMITS,
  consumeNextKeyword,
  isScheduleDue,
  matchFacebookThreadToProspect,
  mergeResearchedKeywords,
  normalizeAutopilotConfig,
  sanitizeKeywordList,
  selectScheduledEmailProspects,
  selectScheduledFacebookProspects,
} from './utils/autopilotLogic.ts';
import {
  isGmailTokenFresh,
  readGmailSessionPrefs,
  TOKEN_REFRESH_BUFFER_MS,
  writeGmailSessionPrefs,
} from './utils/gmailSessionLogic.ts';
import {
  auth,
  clearCachedGmailToken,
  createChatMessageDoc,
  createChatSessionDoc,
  createOutreachLogDoc,
  createProspectDoc,
  deleteChatSessionDoc,
  deleteKnowledgeItemDoc,
  deleteProspectDoc,
  ensureFreshGmailToken,
  fetchCampaignLogs,
  fetchCampaignProspects,
  fetchChatSessions,
  fetchKnowledgeItems,
  fetchUserCampaigns,
  getCachedGmailToken,
  getCachedGmailTokenExpiryMs,
  initFirebaseAuth,
  markProspectFacebookSentDoc,
  markProspectInstagramSentDoc,
  markProspectSentDoc,
  markProspectStatusDoc,
  saveKnowledgeItemDoc,
  saveNewCampaign,
  signInWithGoogleGmail,
  signOutGoogle,
  subscribeGmailTokenChanges,
  testFirestoreConnection,
  updateCampaignFields,
  updateChatSessionDoc,
  updateProspectDraftFields,
  upsertUserProfileDoc,
} from './lib/firebase.ts';
import {
  connectFacebookOAuthPopup,
  disconnectFacebookOAuth,
  fetchFacebookAuthStatus,
  fetchFacebookOAuthDiagnostics,
  fetchFacebookPageConversations,
  sendFacebookPageMessage,
  syncFacebookAppDomain,
  type FacebookOAuthDiagnostics,
} from './lib/facebookAuth.ts';
import { Sidebar, type WorkspaceView } from './components/Sidebar.tsx';
import { DiscoveryBar } from './components/DiscoveryBar.tsx';
import { ProspectTable } from './components/ProspectTable.tsx';
import { ProspectDrawer } from './components/ProspectDrawer.tsx';
import { SendConfirmationModal } from './components/SendConfirmationModal.tsx';
import { CampaignModal } from './components/CampaignModal.tsx';
import { AddProspectModal } from './components/AddProspectModal.tsx';
import { SentLogsView } from './components/SentLogsView.tsx';
import { CampaignSetupView } from './components/CampaignSetupView.tsx';
import { ChatbotView } from './components/ChatbotView.tsx';
import { SmartMatchView } from './components/SmartMatchView.tsx';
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

function createStarterKnowledgeItems(ownerId: string): KnowledgeItem[] {
  const nowIso = new Date().toISOString();
  return [
    {
      id: 'kb_yt_comment_agent',
      ownerId,
      title: 'YouTube Lecture Comment AI Agent (Make.com)',
      category: 'case_study',
      content:
        'Autonomous YouTube comment management pipeline built on Make.com + YouTube Data API v3. Monitors new lecture/video comments, isolates each thread by commentId, matches English, Urdu script, and Roman Urdu natively, auto-likes positive student feedback, and enforces strict zero-hallucination and spam/toxicity guardrails.',
      mediaType: 'text',
      mediaName: '',
      mediaMimeType: '',
      embedding: [],
      createdAtIso: nowIso,
    },
    {
      id: 'kb_make_automation_offer',
      ownerId,
      title: 'Messaging, Email & IG DM Automation Offer',
      category: 'offer',
      content:
        'Make & AI agent builder helping creators, educators, and small businesses automate customer messaging, Instagram DMs, comment-to-DM workflows, and recurring emails at a reasonable price.',
      mediaType: 'text',
      mediaName: '',
      mediaMimeType: '',
      embedding: [],
      createdAtIso: nowIso,
    },
  ];
}

function createDefaultChatSession(ownerId: string): ChatSession {
  return {
    id: makeId('chat'),
    ownerId,
    title: 'Make & AI Strategy Chat',
    roleId: 'strategist',
    model: 'gemini-4-hydrogen',
    updatedAtIso: new Date().toISOString(),
    messages: [],
  };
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
  const [gmailToken, setGmailToken] = useState<string | null>(null);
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

  const [facebookConfigured, setFacebookConfigured] = useState(false);
  const [facebookConnected, setFacebookConnected] = useState(false);
  const [facebookUserName, setFacebookUserName] = useState('');
  const [facebookPages, setFacebookPages] = useState<FacebookPageSummary[]>([]);
  const [selectedFacebookPageId, setSelectedFacebookPageId] = useState('');
  const [facebookThreads, setFacebookThreads] = useState<FacebookThreadSummary[]>([]);
  const [facebookPagesError, setFacebookPagesError] = useState('');
  const [facebookDiagnostics, setFacebookDiagnostics] = useState<FacebookOAuthDiagnostics | null>(
    null
  );
  const [isCheckingFacebookDomain, setIsCheckingFacebookDomain] = useState(false);
  const [isSyncingFacebookDomain, setIsSyncingFacebookDomain] = useState(false);
  const [facebookDomainMessage, setFacebookDomainMessage] = useState('');
  const [isConnectingFacebook, setIsConnectingFacebook] = useState(false);
  const [isLoadingFacebookThreads, setIsLoadingFacebookThreads] = useState(false);
  const [isSyncingAutopilotFb, setIsSyncingAutopilotFb] = useState(false);
  const [isSendingFacebookApi, setIsSendingFacebookApi] = useState(false);

  const [campaigns, setCampaigns] = useState<Campaign[]>([initialDemo.campaign]);
  const [activeCampaignId, setActiveCampaignId] = useState<string>(initialDemo.campaign.id);
  const [prospects, setProspects] = useState<Prospect[]>(initialDemo.prospects);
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

  const [initialChat] = useState<ChatSession>(() => createDefaultChatSession('local_preview'));
  const [chatSessions, setChatSessions] = useState<ChatSession[]>([initialChat]);
  const [activeChatSessionId, setActiveChatSessionId] = useState<string>(initialChat.id);
  const [isChatSending, setIsChatSending] = useState(false);
  const [chatError, setChatError] = useState('');

  const [knowledgeItems, setKnowledgeItems] = useState<KnowledgeItem[]>(() =>
    createStarterKnowledgeItems('local_preview')
  );
  const [prospectEmbeddings, setProspectEmbeddings] = useState<Record<string, number[]>>({});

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
          facebookOAuthConfigured?: boolean;
        }) => {
          setTavilyConfigured(Boolean(data.tavilyConfigured));
          setExaConfigured(Boolean(data.exaConfigured));
          setFirecrawlConfigured(Boolean(data.firecrawlConfigured));
          setGeminiConfigured(Boolean(data.geminiConfigured));
          setFacebookConfigured(Boolean(data.facebookOAuthConfigured));
        }
      )
      .catch(() => {
        // Ignore transient health check error
      });

    fetchFacebookAuthStatus()
      .then((fb) => {
        setFacebookConfigured(fb.configured);
        setFacebookConnected(fb.connected);
        setFacebookUserName(fb.user?.name ?? '');
        setFacebookPages(fb.pages);
        setFacebookPagesError(fb.pagesError ?? '');
        if (fb.pages.length > 0) {
          setSelectedFacebookPageId(fb.pages[0].id);
        }
        if (fb.configured && !fb.connected) {
          void fetchFacebookOAuthDiagnostics()
            .then((diag) => setFacebookDiagnostics(diag))
            .catch(() => {});
        }
      })
      .catch(() => {
        // Ignore transient status error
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
        const extMigParsed = parsed as { unifiedDefaultMigrated?: boolean };
        if (Array.isArray(parsed.campaigns) && parsed.campaigns.length > 0) {
          const nextCampaigns = parsed.campaigns.map((c) =>
            withNormalizedAutopilot(
              extMigParsed.unifiedDefaultMigrated ? c : { ...c, searchProvider: 'all' as const }
            )
          );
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
              facebookHandle: p.facebookHandle ?? '',
              facebookMessage: p.facebookMessage ?? '',
              facebookStatus: p.facebookStatus ?? 'none',
              facebookSentAtIso: p.facebookSentAtIso ?? '',
              facebookPsid: p.facebookPsid ?? '',
            }))
          );
        }
        if (Array.isArray(parsed.logs)) {
          setLogs(parsed.logs);
        }
        const extParsed = parsed as {
          chatSessions?: ChatSession[];
          knowledgeItems?: KnowledgeItem[];
        };
        if (Array.isArray(extParsed.chatSessions) && extParsed.chatSessions.length > 0) {
          setChatSessions(extParsed.chatSessions);
          setActiveChatSessionId(extParsed.chatSessions[0].id);
        }
        if (Array.isArray(extParsed.knowledgeItems) && extParsed.knowledgeItems.length > 0) {
          setKnowledgeItems(extParsed.knowledgeItems);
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

  // Clear expired in-memory Gmail OAuth token cleanly so UI prompts user-initiated reconnect
  useEffect(() => {
    if (!gmailToken || gmailTokenExpiresAtMs <= 0) return;
    const msUntilStale = gmailTokenExpiresAtMs - TOKEN_REFRESH_BUFFER_MS - Date.now();
    if (msUntilStale <= 0) {
      clearCachedGmailToken();
      return;
    }
    const timerId = window.setTimeout(() => {
      clearCachedGmailToken();
    }, msUntilStale);
    return () => {
      window.clearTimeout(timerId);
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
          chatSessions,
          knowledgeItems,
          unifiedDefaultMigrated: true,
        })
      );
    } catch {
      // Ignore storage quota issues
    }
  }, [
    authInitialized,
    user,
    campaigns,
    activeCampaignId,
    prospects,
    logs,
    chatSessions,
    knowledgeItems,
  ]);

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
          });
          await saveNewCampaign(starterCampaign);
          userCampaigns = [starterCampaign];
        }

        const normalizedCampaigns = userCampaigns.map((c) => withNormalizedAutopilot(c));
        setCampaigns(normalizedCampaigns);
        const targetId =
          preferredCampaignId && normalizedCampaigns.some((c) => c.id === preferredCampaignId)
            ? preferredCampaignId
            : normalizedCampaigns[0].id;
        setActiveCampaignId(targetId);

        const [loadedProspects, loadedLogs, loadedChats, loadedKb] = await Promise.all([
          fetchCampaignProspects(uid, targetId),
          fetchCampaignLogs(uid, targetId),
          fetchChatSessions(uid),
          fetchKnowledgeItems(uid),
        ]);
        setProspects(loadedProspects);
        setLogs(loadedLogs);

        if (loadedChats.length > 0) {
          setChatSessions(loadedChats);
          setActiveChatSessionId(loadedChats[0].id);
        } else {
          const starterChat = createDefaultChatSession(uid);
          await createChatSessionDoc(starterChat);
          setChatSessions([starterChat]);
          setActiveChatSessionId(starterChat.id);
        }

        if (loadedKb.length > 0) {
          setKnowledgeItems(loadedKb);
        } else {
          const starterKb = createStarterKnowledgeItems(uid).map((item) => ({
            ...item,
            id: `${item.id}_${uid.slice(0, 6)}`,
          }));
          for (const item of starterKb) {
            await saveKnowledgeItemDoc(item);
          }
          setKnowledgeItems(starterKb);
        }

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
      const result = await signInWithGoogleGmail({ emailHint: hint });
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
    const defaultChat = createDefaultChatSession('local_preview');
    setChatSessions([defaultChat]);
    setActiveChatSessionId(defaultChat.id);
    setKnowledgeItems(createStarterKnowledgeItems('local_preview'));
    setProspectEmbeddings({});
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

  const handleCreateCampaign = async (input: {
    name: string;
    targetAudience: string;
    offerSummary: string;
    senderName: string;
    searchProvider: SearchProvider;
    autoDraft: boolean;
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
    includeFacebook = false
  ): Promise<{
    subject: string;
    body: string;
    instagramMessage: string;
    facebookMessage: string;
  }> => {
    const allowFb = !emailOnly || includeFacebook;
    const res = await fetch('/api/agent/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        companyName: prospect.companyName,
        contactName: prospect.contactName,
        contactRole: prospect.contactRole,
        website: prospect.website,
        instagramHandle: emailOnly ? '' : prospect.instagramHandle,
        facebookHandle: allowFb ? extractFacebookHandleFromProspect(prospect) : '',
        fitReason: prospect.fitReason,
        offerSummary: campaignContext.offerSummary,
        senderName: campaignContext.senderName,
        emailOnly,
        includeFacebook,
      }),
    });

    const data = (await res.json()) as {
      subject?: string;
      body?: string;
      instagramMessage?: string;
      facebookMessage?: string;
      message?: string;
    };
    if (!res.ok) {
      throw new Error(data.message || 'Failed to generate AI draft.');
    }
    return {
      subject: data.subject ?? '',
      body: data.body ?? '',
      instagramMessage: emailOnly ? '' : data.instagramMessage ?? '',
      facebookMessage: allowFb ? data.facebookMessage ?? '' : '',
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
      const draft = await requestAiDraft(prospect);
      const nextIgMsg = draft.instagramMessage || prospect.instagramMessage;
      const cleanHandle = normalizeInstagramHandle(prospect.instagramHandle);
      const nextIgStatus: Prospect['instagramStatus'] =
        prospect.instagramStatus === 'sent'
          ? 'sent'
          : cleanHandle && nextIgMsg
          ? 'drafted'
          : 'none';

      const nextFbMsg = draft.facebookMessage || prospect.facebookMessage || '';
      const cleanFbHandle = extractFacebookHandleFromProspect(prospect);
      const nextFbStatus: NonNullable<Prospect['facebookStatus']> =
        prospect.facebookStatus === 'sent'
          ? 'sent'
          : (cleanFbHandle || prospect.facebookPsid) && nextFbMsg
          ? 'drafted'
          : 'none';

      const updated: Prospect = {
        ...prospect,
        instagramHandle: cleanHandle,
        facebookHandle: cleanFbHandle,
        emailSubject: draft.subject,
        emailBody: draft.body,
        instagramMessage: nextIgMsg,
        instagramStatus: nextIgStatus,
        facebookMessage: nextFbMsg,
        facebookStatus: nextFbStatus,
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
        }),
      });
      const data = (await res.json()) as {
        email?: string;
        instagramHandle?: string;
        facebookHandle?: string;
        contactName?: string;
        contactRole?: string;
        location?: string;
        fitReason?: string;
        emailSubject?: string;
        emailBody?: string;
        instagramMessage?: string;
        facebookMessage?: string;
        message?: string;
      };
      if (!res.ok) {
        throw new Error(data.message || 'Unable to scan website with Gemini.');
      }

      const nextEmail = data.email && isValidEmail(data.email) ? data.email : prospect.email;
      const foundIg = normalizeInstagramHandle(data.instagramHandle ?? '');
      const nextIgHandle = foundIg || normalizeInstagramHandle(prospect.instagramHandle);
      const foundFb = normalizeFacebookHandle(data.facebookHandle ?? '');
      const nextFbHandle = foundFb || extractFacebookHandleFromProspect(prospect);
      const nextSubject = data.emailSubject || prospect.emailSubject;
      const nextBody = data.emailBody || prospect.emailBody;
      const nextIgMessage = data.instagramMessage || prospect.instagramMessage;
      const nextFbMessage = data.facebookMessage || prospect.facebookMessage || '';
      const nextIgStatus: Prospect['instagramStatus'] =
        prospect.instagramStatus === 'sent'
          ? 'sent'
          : nextIgHandle && nextIgMessage
          ? 'drafted'
          : 'none';
      const nextFbStatus: NonNullable<Prospect['facebookStatus']> =
        prospect.facebookStatus === 'sent'
          ? 'sent'
          : (nextFbHandle || prospect.facebookPsid) && nextFbMessage
          ? 'drafted'
          : 'none';

      const updated: Prospect = {
        ...prospect,
        email: nextEmail,
        instagramHandle: nextIgHandle,
        facebookHandle: nextFbHandle,
        contactName: data.contactName || prospect.contactName,
        contactRole: data.contactRole || prospect.contactRole,
        location: data.location || prospect.location,
        fitReason: data.fitReason || prospect.fitReason,
        emailSubject: nextSubject,
        emailBody: nextBody,
        instagramMessage: nextIgMessage,
        instagramStatus: nextIgStatus,
        facebookMessage: nextFbMessage,
        facebookStatus: nextFbStatus,
        status:
          prospect.status === 'discovered' && nextSubject && nextBody
            ? 'drafted'
            : prospect.status,
      };
      await handleSaveProspectDraft(updated);

      const foundBits: string[] = [];
      if (data.email && isValidEmail(data.email)) foundBits.push(data.email);
      if (foundIg) foundBits.push(`@${foundIg}`);
      if (foundFb) foundBits.push(`fb/${foundFb}`);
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
          const draft = await requestAiDraft(target);
          const nextIgMsg = draft.instagramMessage || target.instagramMessage;
          const cleanHandle = normalizeInstagramHandle(target.instagramHandle);
          const nextIgStatus: Prospect['instagramStatus'] =
            target.instagramStatus === 'sent'
              ? 'sent'
              : cleanHandle && nextIgMsg
              ? 'drafted'
              : 'none';
          const nextFbMsg = draft.facebookMessage || target.facebookMessage || '';
          const cleanFbHandle = extractFacebookHandleFromProspect(target);
          const nextFbStatus: NonNullable<Prospect['facebookStatus']> =
            target.facebookStatus === 'sent'
              ? 'sent'
              : (cleanFbHandle || target.facebookPsid) && nextFbMsg
              ? 'drafted'
              : 'none';

          const updated: Prospect = {
            ...target,
            instagramHandle: cleanHandle,
            facebookHandle: cleanFbHandle,
            emailSubject: draft.subject,
            emailBody: draft.body,
            instagramMessage: nextIgMsg,
            instagramStatus: nextIgStatus,
            facebookMessage: nextFbMsg,
            facebookStatus: nextFbStatus,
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
  ): Promise<{ email: string; instagramHandle: string; foundOnUrl: string }> => {
    const res = await fetch('/api/agent/find-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        companyName: prospect.companyName,
        contactName: prospect.contactName,
        website: prospect.website,
        sourceUrl: prospect.sourceUrl,
        instagramHandle: prospect.instagramHandle,
      }),
    });
    const data = (await res.json()) as {
      email?: string;
      instagramHandle?: string;
      foundOnUrl?: string;
      message?: string;
    };
    if (!res.ok) {
      throw new Error(data.message || 'Failed to search for prospect email.');
    }
    return {
      email: data.email && isValidEmail(data.email) ? data.email.toLowerCase() : '',
      instagramHandle: normalizeInstagramHandle(data.instagramHandle ?? ''),
      foundOnUrl: data.foundOnUrl ?? '',
    };
  };

  const handleFindSingleEmail = async (prospect: Prospect) => {
    setFindingEmailId(prospect.id);
    setGlobalNotice('');
    try {
      const result = await requestFindEmail(prospect);
      const nextEmail = result.email || prospect.email;
      const nextIg = result.instagramHandle || normalizeInstagramHandle(prospect.instagramHandle);
      if (nextEmail !== prospect.email || nextIg !== prospect.instagramHandle) {
        const updated: Prospect = {
          ...prospect,
          email: nextEmail,
          instagramHandle: nextIg,
          instagramStatus:
            prospect.instagramStatus === 'sent'
              ? 'sent'
              : nextIg && prospect.instagramMessage
              ? 'drafted'
              : prospect.instagramStatus,
        };
        await handleSaveProspectDraft(updated);
      }

      if (result.email) {
        setGlobalNotice(`Found email ${result.email} for ${prospect.companyName}.`);
      } else if (result.instagramHandle && !prospect.instagramHandle) {
        setGlobalNotice(
          `No public email found for ${prospect.companyName}, but found Instagram @${result.instagramHandle}.`
        );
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
          const nextIg = result.instagramHandle || normalizeInstagramHandle(target.instagramHandle);
          if (result.email || nextIg !== target.instagramHandle) {
            const updated: Prospect = {
              ...target,
              email: result.email || target.email,
              instagramHandle: nextIg,
              instagramStatus:
                target.instagramStatus === 'sent'
                  ? 'sent'
                  : nextIg && target.instagramMessage
                  ? 'drafted'
                  : target.instagramStatus,
            };
            await handleSaveProspectDraft(updated);
            if (result.email) foundCount += 1;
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
      includeFacebook?: boolean;
      skipCampaignSave?: boolean;
    }
  ): Promise<{ prospects: Prospect[]; error?: string }> => {
    const effectiveTarget = (options?.overrideAudience ?? campaignToRun.targetAudience).trim();
    if (!effectiveTarget) return { prospects: [] };

    const effectiveProvider = options?.overrideProvider ?? campaignToRun.searchProvider;
    const emailOnly = Boolean(options?.emailOnly || effectiveProvider === 'web_only');
    const includeFacebook = Boolean(options?.includeFacebook);
    const allowFb = !emailOnly || includeFacebook;

    const campaignToPersist: Campaign = {
      ...campaignToRun,
      targetAudience: effectiveTarget,
    };

    setDiscoveryError('');
    setGlobalNotice('');
    setDiscoverySources([]);
    setIsDiscovering(true);
    setDiscoveryProgress(
      effectiveProvider === 'web_only' && includeFacebook
        ? `Searching web engines & Facebook Pages for "${effectiveTarget}"...`
        : effectiveProvider === 'web_only'
        ? `Searching web engines (Exa, Firecrawl, Tavily & Gemini) for "${effectiveTarget}"...`
        : effectiveProvider === 'all'
        ? `Searching YouTube, Instagram, Facebook & web engines for "${effectiveTarget}"...`
        : effectiveProvider === 'exa'
        ? 'Searching the web via Exa...'
        : effectiveProvider === 'firecrawl'
        ? 'Searching & scraping the web via Firecrawl...'
        : effectiveProvider === 'youtube'
        ? 'Searching YouTube for channels & contact details...'
        : effectiveProvider === 'instagram'
        ? 'Searching Instagram for creators, @handles & collab emails...'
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
          includeFacebook,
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
          facebookUsed?: boolean;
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
        const igHandle = emailOnly ? '' : normalizeInstagramHandle(lead.instagramHandle ?? '');
        const fbHandle = allowFb
          ? normalizeFacebookHandle(lead.facebookHandle || lead.website || lead.sourceUrl)
          : '';
        let emailSubject = lead.emailSubject?.trim() ?? '';
        let emailBody = lead.emailBody?.trim() ?? '';
        let instagramMessage = emailOnly ? '' : lead.instagramMessage?.trim() ?? '';
        let facebookMessage = allowFb ? lead.facebookMessage?.trim() ?? '' : '';
        let status: Prospect['status'] =
          emailSubject && emailBody ? 'drafted' : 'discovered';

        if (
          campaignToPersist.autoDraft &&
          (!emailSubject || !emailBody || (allowFb && fbHandle && !facebookMessage))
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
                instagramHandle: igHandle,
                instagramMessage: '',
                instagramStatus: 'none',
                instagramSentAtIso: '',
                facebookHandle: fbHandle,
                facebookMessage: '',
                facebookStatus: 'none',
                facebookSentAtIso: '',
                facebookPsid: '',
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
              includeFacebook
            );
            emailSubject = emailSubject || draft.subject;
            emailBody = emailBody || draft.body;
            instagramMessage = emailOnly ? '' : instagramMessage || draft.instagramMessage;
            facebookMessage = allowFb ? facebookMessage || draft.facebookMessage : '';
            status = emailSubject && emailBody ? 'drafted' : 'discovered';
          } catch {
            // Keep prospect even if draft fails
          }
        }

        const instagramStatus: Prospect['instagramStatus'] =
          !emailOnly && igHandle && instagramMessage ? 'drafted' : 'none';
        const facebookStatus: NonNullable<Prospect['facebookStatus']> =
          allowFb && fbHandle && facebookMessage ? 'drafted' : 'none';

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
          facebookHandle: fbHandle,
          facebookMessage,
          facebookStatus,
          facebookSentAtIso: '',
          facebookPsid: '',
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
            ? `${countLabel} via ${includeFacebook ? 'Web + FB Search' : 'Web Search'} (${data.searchMeta.activeChannels.join(', ')}).`
            : `${countLabel} via ${includeFacebook ? 'Web + FB Search' : 'Web Search'}.`
          : data.searchMeta?.provider === 'all'
          ? data.searchMeta.activeChannels && data.searchMeta.activeChannels.length > 0
            ? `${countLabel} across ${data.searchMeta.activeChannels.join(', ')}.`
            : `${countLabel} across all discovery channels.`
          : data.searchMeta?.provider === 'youtube'
          ? `${countLabel} from YouTube channels.`
          : data.searchMeta?.provider === 'instagram'
          ? `${countLabel} from Instagram influencer discovery.`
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
    await runDiscoveryCore(activeCampaign, campaignProspects, user);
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
    explicitKeyword?: string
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
        setAutopilotStatusText('Researching fresh web keywords with Gemini...');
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
    setAutopilotStatusText(`Searching web & Facebook Pages for "${nextKeyword}"...`);

    const { prospects: addedProspects, error: stepError } = await runDiscoveryCore(
      updatedCampaign,
      existingProspectsForCamp,
      currentUser,
      {
        overrideAudience: nextKeyword,
        overrideProvider: 'web_only',
        emailOnly: true,
        includeFacebook: true,
        skipCampaignSave: true,
      }
    );

    if (stepError) {
      setAutopilotStatusText(`Web + FB search "${nextKeyword}" error: ${stepError}`);
    } else {
      setAutopilotStatusText(
        `Web + FB search "${nextKeyword}" added ${addedProspects.length} ${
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
    token: string | null
  ): Promise<Campaign> => {
    const camp = withNormalizedAutopilot(campaignInput);
    const cfg = normalizeAutopilotConfig(camp);
    const candidates = selectScheduledEmailProspects(
      campProspects,
      camp.id,
      cfg.emailsPerBatch
    );
    if (candidates.length === 0) {
      return camp;
    }

    const hint = currentUser?.email || gmailPrefsRef.current.emailHint || undefined;
    let activeToken =
      token && isGmailTokenFresh(getCachedGmailTokenExpiryMs())
        ? token
        : await ensureFreshGmailToken({
            interactiveFallback: false,
            emailHint: hint,
          });
    if (!activeToken) {
      setAutopilotStatusText(
        `Email batch paused (${candidates.length} ready) — reconnect Google & Gmail.`
      );
      return camp;
    }

    let sentCount = 0;
    for (const target of candidates) {
      setAutopilotStatusText(`Sending scheduled email to ${target.email}...`);
      const postSend = (bearer: string) =>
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

      const res = await postSend(activeToken);
      if (res.status === 401 || res.status === 403) {
        clearCachedGmailToken();
      }

      const payload = (await res.json()) as {
        id?: string;
        threadId?: string;
        message?: string;
      };

      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          setAutopilotStatusText('Gmail session expired — reconnect Google to resume sending.');
        } else {
          setAutopilotStatusText(payload.message || `Email send failed for ${target.email}`);
        }
        break;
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
      sentCount += 1;
    }

    if (sentCount > 0) {
      const updatedCamp: Campaign = {
        ...camp,
        lastEmailRunAtIso: new Date().toISOString(),
      };
      await updateCampaignLocalAndCloud(updatedCamp, currentUser);
      setAutopilotStatusText(
        `Dispatched ${sentCount} scheduled ${sentCount === 1 ? 'email' : 'emails'} via Gmail.`
      );
      return updatedCamp;
    }

    return camp;
  };

  const runScheduledFacebookBatch = async (
    campaignInput: Campaign,
    campProspects: Prospect[],
    currentUser: User | null,
    fbConnected: boolean,
    fbPageId: string
  ): Promise<{
    campaign: Campaign;
    sentCount: number;
    coldQueueCount: number;
    prospects: Prospect[];
  }> => {
    const camp = withNormalizedAutopilot(campaignInput);
    const cfg = normalizeAutopilotConfig(camp);
    let workingProspects = [...campProspects];
    const allFbCandidates = selectScheduledFacebookProspects(
      workingProspects,
      camp.id,
      AUTOPILOT_LIMITS.maxQueueSize,
      false
    );

    if (allFbCandidates.length === 0) {
      return { campaign: camp, sentCount: 0, coldQueueCount: 0, prospects: workingProspects };
    }

    if (!fbConnected || !fbPageId) {
      return {
        campaign: camp,
        sentCount: 0,
        coldQueueCount: allFbCandidates.length,
        prospects: workingProspects,
      };
    }

    setIsSyncingAutopilotFb(true);
    try {
      try {
        const convData = await fetchFacebookPageConversations(fbPageId);
        setFacebookThreads(convData.threads);

        if (convData.threads.length > 0) {
          const matchedPsids = new Map<string, string>();
          for (const candidate of workingProspects) {
            if (
              candidate.campaignId !== camp.id ||
              candidate.status === 'archived' ||
              candidate.facebookStatus === 'sent' ||
              isValidPsid(candidate.facebookPsid ?? '')
            ) {
              continue;
            }
            const matched = matchFacebookThreadToProspect(candidate, convData.threads);
            if (matched) {
              matchedPsids.set(candidate.id, matched.psid);
            }
          }

          if (matchedPsids.size > 0) {
            const updatedList: Prospect[] = [];
            for (const p of workingProspects) {
              const newPsid = matchedPsids.get(p.id);
              if (!newPsid) {
                updatedList.push(p);
                continue;
              }
              const nextP: Prospect = { ...p, facebookPsid: newPsid };
              updatedList.push(nextP);
              if (currentUser) {
                await updateProspectDraftFields(nextP);
              }
            }
            workingProspects = updatedList;
            setProspects((prev) =>
              prev.map((p) => {
                const newPsid = matchedPsids.get(p.id);
                return newPsid ? { ...p, facebookPsid: newPsid } : p;
              })
            );
          }
        }
      } catch (syncErr) {
        setAutopilotStatusText(
          syncErr instanceof Error
            ? `Facebook Inbox sync warning: ${syncErr.message}`
            : 'Facebook Inbox sync failed.'
        );
      }

      const apiCandidates = selectScheduledFacebookProspects(
        workingProspects,
        camp.id,
        cfg.emailsPerBatch,
        true
      );
      let sentCount = 0;

      for (const target of apiCandidates) {
        const psid = (target.facebookPsid ?? '').replace(/\D/g, '');
        const msg = (target.facebookMessage ?? '').trim();
        if (!isValidPsid(psid) || !msg) continue;

        setAutopilotStatusText(`Sending scheduled Facebook Messenger DM to ${target.companyName}...`);
        try {
          const sent = await sendFacebookPageMessage({
            pageId: fbPageId,
            psid,
            message: msg,
          });
          const sentAtIso = new Date().toISOString();

          workingProspects = workingProspects.map((p) =>
            p.id === target.id
              ? { ...p, facebookPsid: psid, facebookStatus: 'sent', facebookSentAtIso: sentAtIso }
              : p
          );
          setProspects((prev) =>
            prev.map((p) =>
              p.id === target.id
                ? { ...p, facebookPsid: psid, facebookStatus: 'sent', facebookSentAtIso: sentAtIso }
                : p
            )
          );

          const logEntry: OutreachLog = {
            id: makeId('log'),
            ownerId: currentUser?.uid ?? 'local_preview',
            campaignId: camp.id,
            prospectId: target.id,
            companyName: target.companyName,
            recipientEmail: `PSID ${psid}`,
            subject: `Facebook Page (${sent.pageName})`,
            gmailMessageId: sent.messageId,
            gmailThreadId: '',
            eventType: 'fb_sent',
            note: 'Scheduled Autopilot Facebook dispatch',
            createdAtIso: sentAtIso,
          };

          if (currentUser) {
            await markProspectFacebookSentDoc({
              campaignId: camp.id,
              prospectId: target.id,
              facebookSentAtIso: sentAtIso,
              facebookPsid: psid,
            });
            await createOutreachLogDoc(logEntry);
          }
          setLogs((prev) => [logEntry, ...prev]);
          sentCount += 1;
        } catch (sendErr) {
          setAutopilotStatusText(
            sendErr instanceof Error
              ? `Facebook DM failed for ${target.companyName}: ${sendErr.message}`
              : `Facebook DM failed for ${target.companyName}`
          );
          break;
        }
      }

      const remainingCold = selectScheduledFacebookProspects(
        workingProspects,
        camp.id,
        AUTOPILOT_LIMITS.maxQueueSize,
        false
      ).filter((p) => !isValidPsid(p.facebookPsid ?? '')).length;

      let updatedCamp = camp;
      if (sentCount > 0) {
        updatedCamp = {
          ...camp,
          lastEmailRunAtIso: new Date().toISOString(),
        };
        await updateCampaignLocalAndCloud(updatedCamp, currentUser);
      }

      if (sentCount > 0 || remainingCold > 0) {
        const parts: string[] = [];
        if (sentCount > 0) {
          parts.push(`Sent ${sentCount} Facebook Page API ${sentCount === 1 ? 'DM' : 'DMs'}`);
        }
        if (remainingCold > 0) {
          parts.push(`${remainingCold} cold m.me ${remainingCold === 1 ? 'lead' : 'leads'} queued below`);
        }
        setAutopilotStatusText(parts.join(' · ') + '.');
      }

      return {
        campaign: updatedCamp,
        sentCount,
        coldQueueCount: remainingCold,
        prospects: workingProspects,
      };
    } finally {
      setIsSyncingAutopilotFb(false);
    }
  };

  const handleSyncAndSendAutopilotFacebook = async () => {
    const activeFbPageId = selectedFacebookPageId || facebookPages[0]?.id || '';
    if (!facebookConnected || !activeFbPageId) {
      setGlobalNotice('Connect a Facebook Page with messaging permissions first.');
      return;
    }
    await runScheduledFacebookBatch(
      activeCampaign,
      campaignProspects,
      user,
      facebookConnected,
      activeFbPageId
    );
  };

  const handleExecuteKeywordNow = async (keyword: string) => {
    if (autopilotBusyRef.current) return;
    autopilotBusyRef.current = true;
    setIsRunningAutopilotCycle(true);
    try {
      await runKeywordStep(activeCampaign, campaignProspects, user, keyword);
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
        user
      );
      const mergedCampProspects = [...addedProspects, ...campaignProspects];
      const afterEmailCamp = await runScheduledEmailBatch(
        afterKeywordCamp,
        mergedCampProspects,
        user,
        gmailToken
      );
      const activeFbPageId = selectedFacebookPageId || facebookPages[0]?.id || '';
      await runScheduledFacebookBatch(
        afterEmailCamp,
        mergedCampProspects,
        user,
        facebookConnected,
        activeFbPageId
      );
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
    facebookHandle: string;
    website: string;
    location: string;
    fitReason: string;
  }) => {
    const ownerId = user?.uid ?? 'local_preview';
    const cleanFbHandle =
      normalizeFacebookHandle(input.facebookHandle) || normalizeFacebookHandle(input.website);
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
      sourceUrl: input.website,
      sourceEngine: cleanFbHandle && !input.website ? 'facebook' : 'sample',
      status: 'discovered',
      emailSubject: '',
      emailBody: '',
      gmailMessageId: '',
      gmailThreadId: '',
      sentAtIso: '',
      replySnippet: '',
      instagramHandle: normalizeInstagramHandle(input.instagramHandle),
      instagramMessage: '',
      instagramStatus: 'none',
      instagramSentAtIso: '',
      facebookHandle: cleanFbHandle,
      facebookMessage: '',
      facebookStatus: 'none',
      facebookSentAtIso: '',
      facebookPsid: '',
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
        facebookHandle: p.facebookHandle ?? '',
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
        facebookHandle: template?.facebookHandle ?? u.facebookHandle ?? '',
        facebookMessage: template?.facebookMessage ?? '',
        facebookStatus: template?.facebookStatus ?? 'none',
        facebookSentAtIso: template?.facebookSentAtIso ?? '',
        facebookPsid: template?.facebookPsid ?? '',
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
    setProspectEmbeddings((prev) => {
      if (!(prospect.id in prev)) return prev;
      const next = { ...prev };
      delete next[prospect.id];
      return next;
    });
    if (activeProspectId === prospect.id) {
      setActiveProspectId(null);
    }
    if (user) {
      await deleteProspectDoc(prospect.campaignId, prospect.id);
    }
  };

  const handleConnectFacebook = async () => {
    setIsConnectingFacebook(true);
    setGlobalNotice('');
    try {
      if (!facebookConfigured) {
        const latest = await fetchFacebookAuthStatus();
        setFacebookConfigured(latest.configured);
        if (!latest.configured) {
          setGlobalNotice(
            'Configure FACEBOOK_CLIENT_ID and FACEBOOK_CLIENT_SECRET in Settings > Secrets, and add this app /auth/callback URL to your Meta App Valid OAuth Redirect URIs.'
          );
          return;
        }
      }
      const status = await connectFacebookOAuthPopup();
      setFacebookConfigured(status.configured);
      setFacebookConnected(status.connected);
      setFacebookUserName(status.user?.name ?? '');
      setFacebookPages(status.pages);
      setFacebookPagesError(status.pagesError ?? '');
      if (status.pages.length > 0) {
        setSelectedFacebookPageId(status.pages[0].id);
      }
      setGlobalNotice(
        status.pages.length > 0
          ? `Connected Facebook (${status.user?.name ?? 'Account'}) with ${status.pages.length} Messenger ${
              status.pages.length === 1 ? 'Page' : 'Pages'
            }.`
          : status.pagesError
          ? `Connected Facebook (${status.user?.name ?? 'Account'}), but ${status.pagesError}`
          : `Connected Facebook (${status.user?.name ?? 'Account'}). Grant Page access if you want to send via Page API.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Facebook connection failed.';
      try {
        const diag = await fetchFacebookOAuthDiagnostics();
        setFacebookDiagnostics(diag);
        if (diag.domainRegistered === false) {
          setGlobalNotice(
            `${msg} Meta App #${diag.appId} is missing "${diag.expectedDomain}" in App Domains (currently: ${
              diag.metaAppDomains.join(', ') || 'empty'
            }). Use the Meta App setup card in Autopilot to copy or sync it.`
          );
          return;
        }
      } catch {
        // Ignore diagnostic fallback error
      }
      setGlobalNotice(msg);
    } finally {
      setIsConnectingFacebook(false);
    }
  };

  const handleRefreshFacebookDiagnostics = async () => {
    setIsCheckingFacebookDomain(true);
    setFacebookDomainMessage('');
    try {
      const diag = await fetchFacebookOAuthDiagnostics();
      setFacebookDiagnostics(diag);
      if (diag.domainRegistered === true) {
        setFacebookDomainMessage(
          `Verified: Meta App #${diag.appId} includes ${diag.expectedDomain}. Make sure Valid OAuth Redirect URIs also includes ${diag.oauthCallbackUri}, then click Connect Facebook.`
        );
      } else if (diag.domainRegistered === false) {
        setFacebookDomainMessage(
          `Meta App #${diag.appId} still does not list ${diag.expectedDomain} in App Domains.`
        );
      }
    } catch (err) {
      setFacebookDomainMessage(
        err instanceof Error ? err.message : 'Unable to check Meta App settings.'
      );
    } finally {
      setIsCheckingFacebookDomain(false);
    }
  };

  const handleSyncFacebookDomain = async () => {
    setIsSyncingFacebookDomain(true);
    setFacebookDomainMessage('');
    try {
      const result = await syncFacebookAppDomain();
      const refreshed = await fetchFacebookOAuthDiagnostics().catch(() => null);
      if (refreshed) {
        setFacebookDiagnostics(refreshed);
      }
      setFacebookDomainMessage(
        `Synced ${result.metaAppDomains.join(', ')} to Meta App Domains! Now verify Valid OAuth Redirect URIs includes ${
          refreshed?.oauthCallbackUri || facebookDiagnostics?.oauthCallbackUri || '/auth/callback'
        } and click Connect Facebook.`
      );
    } catch (err) {
      setFacebookDomainMessage(
        err instanceof Error ? err.message : 'Unable to sync App Domain via Meta API.'
      );
    } finally {
      setIsSyncingFacebookDomain(false);
    }
  };

  const handleDisconnectFacebook = async () => {
    setGlobalNotice('');
    try {
      await disconnectFacebookOAuth();
      setFacebookConnected(false);
      setFacebookUserName('');
      setFacebookPages([]);
      setFacebookPagesError('');
      setSelectedFacebookPageId('');
      setFacebookThreads([]);
      setGlobalNotice('Disconnected Facebook account.');
    } catch (err) {
      setGlobalNotice(err instanceof Error ? err.message : 'Failed to disconnect Facebook.');
    }
  };

  const handleLoadFacebookThreads = async (pageId: string) => {
    setIsLoadingFacebookThreads(true);
    setGlobalNotice('');
    try {
      const data = await fetchFacebookPageConversations(pageId);
      setFacebookThreads(data.threads);
      if (data.threads.length === 0) {
        setGlobalNotice(
          `No recent Messenger conversations found on "${data.pageName}". Anyone who messages your Page appears here with a PSID.`
        );
      }
    } catch (err) {
      setGlobalNotice(
        err instanceof Error ? err.message : 'Unable to load Facebook Page conversations.'
      );
    } finally {
      setIsLoadingFacebookThreads(false);
    }
  };

  const handleMarkFacebookSent = async (prospect: Prospect) => {
    const cleanHandle = extractFacebookHandleFromProspect(prospect);
    const cleanPsid = (prospect.facebookPsid ?? '').replace(/\D/g, '');
    if (!cleanHandle && !isValidPsid(cleanPsid)) return;
    const nowIso = new Date().toISOString();

    setProspects((prev) =>
      prev.map((p) =>
        p.id === prospect.id
          ? {
              ...p,
              facebookHandle: cleanHandle,
              facebookPsid: cleanPsid,
              facebookStatus: 'sent',
              facebookSentAtIso: nowIso,
            }
          : p
      )
    );

    const targetLabel = cleanHandle ? `fb/${cleanHandle}` : `PSID ${cleanPsid}`;
    const logEntry: OutreachLog = {
      id: makeId('log'),
      ownerId: user?.uid ?? 'local_preview',
      campaignId: activeCampaign.id,
      prospectId: prospect.id,
      companyName: prospect.companyName,
      recipientEmail: targetLabel,
      subject: 'Facebook Messenger',
      gmailMessageId: '',
      gmailThreadId: '',
      eventType: 'fb_sent',
      note: (prospect.facebookMessage ?? '').slice(0, 120) || `Sent Facebook DM to ${targetLabel}`,
      createdAtIso: nowIso,
    };

    if (user) {
      await markProspectFacebookSentDoc({
        campaignId: activeCampaign.id,
        prospectId: prospect.id,
        facebookSentAtIso: nowIso,
        facebookPsid: cleanPsid,
      });
      await createOutreachLogDoc(logEntry);
    }

    setLogs((prev) => [logEntry, ...prev]);
    setGlobalNotice(`Logged Facebook Messenger DM to ${targetLabel} for ${prospect.companyName}.`);
  };

  const handleSendFacebookApi = async (prospect: Prospect, pageId: string, psid: string) => {
    const message = (prospect.facebookMessage ?? '').trim();
    if (!message || !isValidPsid(psid) || !pageId) return;

    setIsSendingFacebookApi(true);
    setGlobalNotice('');
    try {
      const sent = await sendFacebookPageMessage({ pageId, psid, message });
      const nowIso = new Date().toISOString();

      setProspects((prev) =>
        prev.map((p) =>
          p.id === prospect.id
            ? {
                ...p,
                facebookPsid: psid,
                facebookStatus: 'sent',
                facebookSentAtIso: nowIso,
              }
            : p
        )
      );

      const logEntry: OutreachLog = {
        id: makeId('log'),
        ownerId: user?.uid ?? 'local_preview',
        campaignId: activeCampaign.id,
        prospectId: prospect.id,
        companyName: prospect.companyName,
        recipientEmail: `PSID ${psid}`,
        subject: `Facebook Page (${sent.pageName})`,
        gmailMessageId: sent.messageId,
        gmailThreadId: '',
        eventType: 'fb_sent',
        note: message.slice(0, 120),
        createdAtIso: nowIso,
      };

      if (user) {
        await markProspectFacebookSentDoc({
          campaignId: activeCampaign.id,
          prospectId: prospect.id,
          facebookSentAtIso: nowIso,
          facebookPsid: psid,
        });
        await createOutreachLogDoc(logEntry);
      }

      setLogs((prev) => [logEntry, ...prev]);
      setGlobalNotice(
        `Sent direct Facebook Messenger message to ${prospect.companyName} via ${sent.pageName}.`
      );
    } catch (err) {
      setGlobalNotice(
        err instanceof Error ? err.message : 'Failed to send Facebook Messenger message.'
      );
      throw err;
    } finally {
      setIsSendingFacebookApi(false);
    }
  };

  const handleMarkInstagramSent = async (prospect: Prospect) => {
    const cleanHandle = normalizeInstagramHandle(prospect.instagramHandle);
    if (!cleanHandle) return;
    const nowIso = new Date().toISOString();

    setProspects((prev) =>
      prev.map((p) =>
        p.id === prospect.id
          ? {
              ...p,
              instagramHandle: cleanHandle,
              instagramStatus: 'sent',
              instagramSentAtIso: nowIso,
            }
          : p
      )
    );

    const logEntry: OutreachLog = {
      id: makeId('log'),
      ownerId: user?.uid ?? 'local_preview',
      campaignId: activeCampaign.id,
      prospectId: prospect.id,
      companyName: prospect.companyName,
      recipientEmail: `@${cleanHandle}`,
      subject: 'Instagram DM',
      gmailMessageId: '',
      gmailThreadId: '',
      eventType: 'ig_sent',
      note: prospect.instagramMessage.slice(0, 120) || `Sent DM to @${cleanHandle}`,
      createdAtIso: nowIso,
    };

    if (user) {
      await markProspectInstagramSentDoc({
        campaignId: activeCampaign.id,
        prospectId: prospect.id,
        instagramSentAtIso: nowIso,
      });
      await createOutreachLogDoc(logEntry);
    }

    setLogs((prev) => [logEntry, ...prev]);
    setGlobalNotice(`Logged Instagram DM to @${cleanHandle} for ${prospect.companyName}.`);
  };

  const handleConfirmSendEmails = async () => {
    const hint = user?.email || gmailPrefs.emailHint || undefined;
    let token = await ensureFreshGmailToken({
      interactiveFallback: true,
      emailHint: hint,
    });
    if (!token) {
      setGlobalNotice('Connect your Google account with Gmail access before sending.');
      return;
    }

    const activeUser = user ?? auth.currentUser;
    if (activeUser && !user) {
      setUser(activeUser);
    }

    const targetCampaignId = activeCampaign.id;
    const targetSenderName = activeCampaign.senderName;
    const targets = [...pendingSendProspects];
    if (targets.length === 0) return;

    setIsSendingGmail(true);
    setGlobalNotice('');
    let sentCount = 0;

    try {
      for (let i = 0; i < targets.length; i += 1) {
        const target = targets[i];
        setSendProgress(`Sending email ${i + 1} of ${targets.length} to ${target.email}...`);

        const postSend = (bearer: string) =>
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

        const res = await postSend(token);
        if (res.status === 401 || res.status === 403) {
          clearCachedGmailToken();
          throw new Error('Gmail session expired — click Reconnect Gmail and try again.');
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

        // Progressive removal so partial batch failure retries never double-send completed recipients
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
          note: 'Sent via Gmail outreach agent',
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
        sentCount += 1;
      }

      setGlobalNotice(`Sent ${sentCount} ${sentCount === 1 ? 'email' : 'emails'} via Gmail.`);
    } catch (err) {
      setGlobalNotice(err instanceof Error ? err.message : 'Gmail sending stopped with an error.');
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
      if (res.status === 401 || res.status === 403) {
        clearCachedGmailToken();
        throw new Error('Gmail session expired — click Reconnect Gmail and try again.');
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
    () =>
      campaignProspects.filter(
        (p) =>
          (p.status === 'drafted' || p.status === 'queued') &&
          isValidEmail(p.email) &&
          Boolean(p.emailSubject.trim()) &&
          Boolean(p.emailBody.trim())
      ),
    [campaignProspects]
  );

  const sentProspects = useMemo(
    () =>
      campaignProspects.filter(
        (p) =>
          p.status === 'sent' ||
          p.status === 'replied' ||
          p.instagramStatus === 'sent' ||
          p.facebookStatus === 'sent'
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

  const readyFacebookProspects = useMemo(
    () =>
      selectScheduledFacebookProspects(
        campaignProspects,
        activeCampaign.id,
        AUTOPILOT_LIMITS.maxQueueSize,
        false
      ),
    [campaignProspects, activeCampaign.id]
  );

  const selectedFacebookPage = useMemo(
    () =>
      facebookPages.find((pg) => pg.id === (selectedFacebookPageId || facebookPages[0]?.id)) ??
      null,
    [facebookPages, selectedFacebookPageId]
  );

  // Live refs for the interval scheduler so timers always see fresh state without re-creating intervals
  const autopilotBusyRef = useRef(false);
  const latestSchedulerRef = useRef({
    activeCampaign,
    campaignProspects,
    user,
    gmailToken,
    facebookConnected,
    selectedFacebookPageId: selectedFacebookPageId || facebookPages[0]?.id || '',
    runKeywordStep,
    runScheduledEmailBatch,
    runScheduledFacebookBatch,
  });
  latestSchedulerRef.current = {
    activeCampaign,
    campaignProspects,
    user,
    gmailToken,
    facebookConnected,
    selectedFacebookPageId: selectedFacebookPageId || facebookPages[0]?.id || '',
    runKeywordStep,
    runScheduledEmailBatch,
    runScheduledFacebookBatch,
  };

  useEffect(() => {
    if (!activeCampaign.autopilotEnabled) return;

    const tick = async () => {
      if (autopilotBusyRef.current) return;
      const snap = latestSchedulerRef.current;
      let workingCampaign = withNormalizedAutopilot(snap.activeCampaign);
      const cfg = normalizeAutopilotConfig(workingCampaign);
      if (!cfg.autopilotEnabled) return;

      const nowMs = Date.now();
      const keywordDue = isScheduleDue(cfg.lastKeywordAtIso, cfg.keywordIntervalMinutes, nowMs);
      const emailDue = isScheduleDue(cfg.lastEmailRunAtIso, cfg.emailIntervalMinutes, nowMs);
      if (!keywordDue && !emailDue) return;

      if (!keywordDue && emailDue) {
        const emailCandidates = selectScheduledEmailProspects(
          snap.campaignProspects,
          workingCampaign.id,
          cfg.emailsPerBatch
        );
        const fbCandidates = selectScheduledFacebookProspects(
          snap.campaignProspects,
          workingCampaign.id,
          cfg.emailsPerBatch,
          false
        );
        const canRunEmail =
          emailCandidates.length > 0 &&
          Boolean(snap.gmailToken && isGmailTokenFresh(getCachedGmailTokenExpiryMs()));
        const canRunFb =
          fbCandidates.length > 0 &&
          snap.facebookConnected &&
          Boolean(snap.selectedFacebookPageId);

        if (emailCandidates.length === 0 && fbCandidates.length === 0) return;
        if (!canRunEmail && !canRunFb) {
          if (emailCandidates.length > 0) {
            const pausedMsg = `Outreach batch paused (${emailCandidates.length} email ready) — reconnect Google & Gmail.`;
            setAutopilotStatusText((prev) => (prev === pausedMsg ? prev : pausedMsg));
          }
          return;
        }
      }

      autopilotBusyRef.current = true;
      setIsRunningAutopilotCycle(true);
      try {
        let workingProspects = snap.campaignProspects;

        if (keywordDue) {
          const stepRes = await snap.runKeywordStep(
            workingCampaign,
            workingProspects,
            snap.user
          );
          workingCampaign = stepRes.campaign;
          workingProspects = [...stepRes.addedProspects, ...workingProspects];
        }

        if (emailDue) {
          const afterEmailCamp = await snap.runScheduledEmailBatch(
            workingCampaign,
            workingProspects,
            snap.user,
            snap.gmailToken
          );
          await snap.runScheduledFacebookBatch(
            afterEmailCamp,
            workingProspects,
            snap.user,
            snap.facebookConnected,
            snap.selectedFacebookPageId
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
    }, 2000);
    const intervalId = window.setInterval(() => {
      void tick();
    }, 15_000);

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
    copilot: 'AI Copilot',
    match: 'Smart Match',
    setup: 'Campaign Setup',
  };

  const resolvedChatSession = useMemo(
    () => chatSessions.find((s) => s.id === activeChatSessionId) ?? chatSessions[0],
    [chatSessions, activeChatSessionId]
  );

  const handleNewChatSession = async () => {
    const ownerId = user?.uid ?? 'local_preview';
    const next = createDefaultChatSession(ownerId);
    setChatSessions((prev) => [next, ...prev]);
    setActiveChatSessionId(next.id);
    setChatError('');
    if (user) {
      await createChatSessionDoc(next);
    }
  };

  const handleDeleteChatSession = async (sessionId: string) => {
    const remaining = chatSessions.filter((s) => s.id !== sessionId);
    if (remaining.length === 0) {
      const fresh = createDefaultChatSession(user?.uid ?? 'local_preview');
      setChatSessions([fresh]);
      setActiveChatSessionId(fresh.id);
      if (user) {
        await createChatSessionDoc(fresh);
      }
    } else {
      setChatSessions(remaining);
      if (activeChatSessionId === sessionId) {
        setActiveChatSessionId(remaining[0].id);
      }
    }
    if (user) {
      await deleteChatSessionDoc(sessionId);
    }
  };

  const handleChangeChatConfig = async (updates: {
    roleId: ChatbotRoleId;
    model: ChatbotModelId;
  }) => {
    if (!resolvedChatSession) return;
    setChatSessions((prev) =>
      prev.map((s) =>
        s.id === resolvedChatSession.id
          ? { ...s, roleId: updates.roleId, model: updates.model, updatedAtIso: new Date().toISOString() }
          : s
      )
    );
    if (user) {
      await updateChatSessionDoc(resolvedChatSession.id, user.uid, {
        title: resolvedChatSession.title,
        roleId: updates.roleId,
        model: updates.model,
      });
    }
  };

  const handleSendChatMessage = async (text: string, includeCampaignContext: boolean) => {
    if (!resolvedChatSession) return;
    const ownerId = user?.uid ?? 'local_preview';
    const sessionId = resolvedChatSession.id;
    const nowIso = new Date().toISOString();

    const userMsg: ChatMessageItem = {
      id: makeId('msg'),
      role: 'user',
      text,
      createdAtIso: nowIso,
    };

    const nextTitle =
      resolvedChatSession.messages.length === 0
        ? text.slice(0, 48).trim() || resolvedChatSession.title
        : resolvedChatSession.title;

    setChatSessions((prev) =>
      prev.map((s) =>
        s.id === sessionId
          ? {
              ...s,
              title: nextTitle,
              updatedAtIso: nowIso,
              messages: [...s.messages, userMsg],
            }
          : s
      )
    );
    setChatError('');
    setIsChatSending(true);

    try {
      if (user) {
        await updateChatSessionDoc(sessionId, ownerId, {
          title: nextTitle,
          roleId: resolvedChatSession.roleId,
          model: resolvedChatSession.model,
        });
        await createChatMessageDoc({ ownerId, sessionId, message: userMsg });
      }

      const campaignContext = includeCampaignContext
        ? [
            `Campaign: ${activeCampaign.name}`,
            `Target ICP: ${activeCampaign.targetAudience}`,
            `Offer: ${activeCampaign.offerSummary}`,
            `Prospects in pipeline (${campaignProspects.length}): ${campaignProspects
              .slice(0, 6)
              .map((p) => `${p.companyName} (${p.contactRole || 'Contact'}, ${p.status})`)
              .join('; ')}`,
          ].join('\n')
        : '';

      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          roleId: resolvedChatSession.roleId,
          model: resolvedChatSession.model,
          history: resolvedChatSession.messages.map((m) => ({ role: m.role, text: m.text })),
          campaignContext,
        }),
      });

      const data = (await res.json()) as {
        reply?: string;
        model?: ChatbotModelId;
        message?: string;
      };
      if (!res.ok || !data.reply) {
        throw new Error(data.message || 'Chat request failed.');
      }

      const assistantMsg: ChatMessageItem = {
        id: makeId('msg'),
        role: 'model',
        text: data.reply,
        model: data.model ?? resolvedChatSession.model,
        createdAtIso: new Date().toISOString(),
      };

      setChatSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId
            ? {
                ...s,
                updatedAtIso: assistantMsg.createdAtIso,
                messages: [...s.messages, assistantMsg],
              }
            : s
        )
      );

      if (user) {
        await createChatMessageDoc({ ownerId, sessionId, message: assistantMsg });
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to send message.');
    } finally {
      setIsChatSending(false);
    }
  };

  const handleAddKnowledgeItem = async (input: {
    title: string;
    category: KnowledgeItem['category'];
    content: string;
    mediaType: KnowledgeMediaType;
    mediaName?: string;
    mediaMimeType?: string;
    mediaBase64?: string;
  }) => {
    const res = await fetch('/api/match/embed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: `${input.title}\n${input.content}`,
        media:
          input.mediaBase64 && input.mediaMimeType
            ? { data: input.mediaBase64, mimeType: input.mediaMimeType }
            : undefined,
      }),
    });

    const data = (await res.json()) as { embedding?: number[]; message?: string };
    if (!res.ok || !Array.isArray(data.embedding)) {
      throw new Error(data.message || 'Failed to compute Gemini embedding.');
    }

    const ownerId = user?.uid ?? 'local_preview';
    const newItem: KnowledgeItem = {
      id: makeId('kb'),
      ownerId,
      title: input.title,
      category: input.category,
      content: input.content,
      mediaType: input.mediaType,
      mediaName: input.mediaName ?? '',
      mediaMimeType: input.mediaMimeType ?? '',
      embedding: data.embedding,
      createdAtIso: new Date().toISOString(),
    };

    if (user) {
      await saveKnowledgeItemDoc(newItem);
    }
    setKnowledgeItems((prev) => [newItem, ...prev]);
  };

  const handleDeleteKnowledgeItem = async (itemId: string) => {
    setKnowledgeItems((prev) => prev.filter((k) => k.id !== itemId));
    if (user) {
      await deleteKnowledgeItemDoc(itemId);
    }
  };

  const handleOpenBatchSend = (subset?: Prospect[]) => {
    const candidates = (subset ?? campaignProspects.filter((p) => selectedIds.includes(p.id))).filter(
      (p) =>
        isValidEmail(p.email) &&
        Boolean(p.emailSubject.trim()) &&
        Boolean(p.emailBody.trim()) &&
        p.status !== 'sent' &&
        p.status !== 'replied'
    );
    if (candidates.length === 0) {
      setGlobalNotice('Select drafted prospects with valid email addresses to send via Gmail.');
      return;
    }
    setPendingSendProspects(candidates);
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
        facebookConfigured={facebookConfigured}
        facebookConnected={facebookConnected}
        facebookUserName={facebookUserName}
        facebookPagesCount={facebookPages.length}
        isConnectingFacebook={isConnectingFacebook}
        onConnectFacebook={() => void handleConnectFacebook()}
        onDisconnectFacebook={() => void handleDisconnectFacebook()}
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
              onClick={() => handleOpenBatchSend(queueProspects)}
              disabled={queueProspects.length === 0}
              className="h-9 px-4 text-xs sm:text-sm font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-40 disabled:cursor-not-allowed rounded-lg transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Send Queued ({queueProspects.length})</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-[1360px] w-full mx-auto space-y-6">
          {!user && authInitialized && (
            <div className="bg-white border border-[#E2DFD7] rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="text-xs sm:text-sm text-zinc-600">
                Preview workspace active. Sign in with Google to save campaigns to cloud storage and send scheduled or manual outreach emails from your Gmail.
              </p>
              <button
                type="button"
                onClick={() => void handleGoogleSignIn()}
                disabled={isSigningIn}
                className="h-8 px-3.5 text-xs font-semibold text-[#0F766E] bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                {isSigningIn ? 'Connecting...' : 'Connect Google & Gmail'}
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
                <div className="flex items-baseline gap-2">
                  <p className="font-mono text-2xl font-semibold text-[#141517] tabular-nums">
                    {metrics.total}
                  </p>
                  {metrics.instagramFound > 0 && (
                    <span className="font-mono text-xs text-zinc-500 tabular-nums">
                      {metrics.instagramFound} with IG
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
                <div className="flex items-baseline gap-2">
                  <p className="font-mono text-2xl font-semibold text-emerald-700 tabular-nums">
                    {metrics.sent}
                  </p>
                  {(metrics.instagramSent > 0 || (metrics.facebookSent ?? 0) > 0) && (
                    <span className="font-mono text-xs text-emerald-700 tabular-nums">
                      {[
                        metrics.instagramSent > 0 ? `+ ${metrics.instagramSent} IG` : '',
                        (metrics.facebookSent ?? 0) > 0 ? `+ ${metrics.facebookSent} FB` : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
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
                    const defaultIgPrompt =
                      'Fitness coaches and nutrition creators on Instagram';
                    const currentAudience = activeCampaign.targetAudience.trim();
                    const isDefaultPrompt =
                      !currentAudience ||
                      currentAudience.startsWith(defaultWebPrefix) ||
                      currentAudience === defaultYtPrompt ||
                      currentAudience === defaultIgPrompt;

                    let nextAudience = activeCampaign.targetAudience;
                    if (isDefaultPrompt) {
                      nextAudience =
                        provider === 'youtube'
                          ? defaultYtPrompt
                          : provider === 'instagram'
                          ? defaultIgPrompt
                          : fullDefaultWebPrompt;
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
                    onBatchSend={() => handleOpenBatchSend()}
                    onLoadSampleLeads={() => void handleLoadSampleLeads()}
                    isLoading={isLoadingData}
                    isDraftingBatch={isDraftingBatch}
                    isFindingEmailsBatch={isFindingEmailsBatch}
                    isSplitOpen={Boolean(activeProspect)}
                    showStatusTabs={activeView === 'pipeline'}
                    emptyTitle={
                      activeView === 'queue'
                        ? 'No emails queued to send yet'
                        : 'No prospects in this campaign yet'
                    }
                    emptyDescription={
                      activeView === 'queue'
                        ? 'Draft outreach emails and confirm a recipient email address for prospects in your pipeline to queue them here.'
                        : 'Enter a keyword above and click Find All Prospects to search YouTube, Instagram, Facebook, and web engines all at once, or load sample leads to test the workflow.'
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
                      onClose={() => setActiveProspectId(null)}
                      onSaveDraft={handleSaveProspectDraft}
                      onGenerateAiDraft={handleGenerateSingleDraft}
                      onEnrichFromWebsite={handleEnrichProspect}
                      onFindEmail={handleFindSingleEmail}
                      onRequestSend={(p) => setPendingSendProspects([p])}
                      onMarkInstagramSent={(p) => void handleMarkInstagramSent(p)}
                      onMarkFacebookSent={(p) => void handleMarkFacebookSent(p)}
                      onSendFacebookApi={handleSendFacebookApi}
                      facebookConnected={facebookConnected}
                      facebookPages={facebookPages}
                      selectedFacebookPageId={selectedFacebookPageId}
                      onSelectFacebookPageId={setSelectedFacebookPageId}
                      facebookThreads={facebookThreads}
                      isLoadingFacebookThreads={isLoadingFacebookThreads}
                      isSendingFacebookApi={isSendingFacebookApi}
                      onLoadFacebookThreads={handleLoadFacebookThreads}
                      onConnectFacebook={() => void handleConnectFacebook()}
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
              facebookConnected={facebookConnected}
              facebookUserName={facebookUserName}
              facebookPages={facebookPages}
              selectedFacebookPageId={selectedFacebookPageId}
              readyFacebookProspects={readyFacebookProspects}
              isConnectingFacebook={isConnectingFacebook}
              isSyncingFacebook={isSyncingAutopilotFb}
              isSendingFacebookApi={isSendingFacebookApi}
              facebookDiagnostics={facebookDiagnostics}
              isCheckingFacebookDomain={isCheckingFacebookDomain}
              isSyncingFacebookDomain={isSyncingFacebookDomain}
              facebookDomainMessage={facebookDomainMessage}
              isResearchingKeywords={isResearchingKeywords}
              isRunningCycle={isRunningAutopilotCycle || isDiscovering}
              autopilotStatusText={
                autopilotStatusText ||
                (facebookConnected && facebookPages.length === 0 && facebookPagesError
                  ? facebookPagesError
                  : '')
              }
              keywordRationale={keywordRationale}
              logs={campaignLogs}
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
              onConnectFacebook={() => void handleConnectFacebook()}
              onSelectFacebookPageId={setSelectedFacebookPageId}
              onSyncAndSendFacebook={handleSyncAndSendAutopilotFacebook}
              onSendFacebookApi={handleSendFacebookApi}
              onMarkFacebookSent={handleMarkFacebookSent}
              onRefreshFacebookDiagnostics={handleRefreshFacebookDiagnostics}
              onSyncFacebookDomain={handleSyncFacebookDomain}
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

          {activeView === 'copilot' && (
            <ChatbotView
              sessions={chatSessions}
              activeSessionId={resolvedChatSession?.id ?? ''}
              activeCampaign={activeCampaign}
              prospects={campaignProspects}
              isSending={isChatSending}
              errorMsg={chatError}
              onDismissError={() => setChatError('')}
              onSelectSession={setActiveChatSessionId}
              onNewSession={() => void handleNewChatSession()}
              onDeleteSession={(id) => void handleDeleteChatSession(id)}
              onChangeSessionConfig={(updates) => void handleChangeChatConfig(updates)}
              onSendMessage={handleSendChatMessage}
            />
          )}

          {activeView === 'match' && (
            <SmartMatchView
              prospects={campaignProspects}
              knowledgeItems={knowledgeItems}
              prospectEmbeddings={prospectEmbeddings}
              onCacheProspectEmbeddings={(updates) =>
                setProspectEmbeddings((prev) => {
                  const next = { ...prev };
                  for (const u of updates) {
                    next[u.id] = u.embedding;
                  }
                  return next;
                })
              }
              onAddKnowledgeItem={handleAddKnowledgeItem}
              onDeleteKnowledgeItem={handleDeleteKnowledgeItem}
              onInspectProspect={(prospectId) => {
                setActiveProspectId(prospectId);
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
        senderEmail={user?.email ?? ''}
        hasGmailToken={Boolean(gmailToken)}
        isSending={isSendingGmail}
        sendProgress={sendProgress}
        onCancel={() => {
          if (!isSendingGmail) setPendingSendProspects([]);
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
        facebookConnected={facebookConnected}
        facebookPageName={selectedFacebookPage?.name || facebookUserName}
        readyFacebookCount={readyFacebookProspects.length}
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
