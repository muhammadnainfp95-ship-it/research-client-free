import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type {
  Campaign,
  ChatbotModelId,
  ChatbotRoleId,
  ChatMessageItem,
  ChatSession,
  KnowledgeItem,
  OutreachLog,
  Prospect,
  ProspectStatus,
} from '../types/agent.ts';
import {
  BLUEPRINT_LIMITS,
  clampString,
  sanitizeCampaignInput,
  sanitizeProspectInput,
} from '../utils/outreachLogic.ts';
import { normalizeAutopilotConfig } from '../utils/autopilotLogic.ts';
import {
  DEFAULT_GMAIL_TOKEN_TTL_MS,
  isGmailTokenFresh,
  sanitizeEmailHint,
} from '../utils/gmailSessionLogic.ts';

export const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.readonly',
] as const;

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
void setPersistence(auth, browserLocalPersistence).catch(() => {
  // Fallback to Firebase Auth default persistence if browser storage is restricted
});

function buildGmailProvider(emailHint?: string): GoogleAuthProvider {
  const googleProvider = new GoogleAuthProvider();
  for (const scope of GMAIL_SCOPES) {
    googleProvider.addScope(scope);
  }
  const cleanHint = sanitizeEmailHint(emailHint || auth.currentUser?.email || '');
  const customParams: Record<string, string> = {
    include_granted_scopes: 'true',
  };
  if (cleanHint) {
    customParams.login_hint = cleanHint;
  }
  googleProvider.setCustomParameters(customParams);
  return googleProvider;
}

// Cache OAuth access token strictly in memory (never localStorage/sessionStorage)
let isSigningIn = false;
let cachedAccessToken: string | null = null;
let cachedTokenExpiresAtMs = 0;
const tokenListeners = new Set<(token: string | null, expiresAtMs: number) => void>();
const authSubscribers = new Set<(state: { user: User | null; accessToken: string | null }) => void>();

function updateInMemoryToken(token: string | null, ttlMs: number = DEFAULT_GMAIL_TOKEN_TTL_MS): void {
  cachedAccessToken = token;
  cachedTokenExpiresAtMs = token ? Date.now() + Math.max(60_000, ttlMs) : 0;
  for (const listener of tokenListeners) {
    listener(cachedAccessToken, cachedTokenExpiresAtMs);
  }
}

export const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
} as const;

export type OperationTypeValue = (typeof OperationType)[keyof typeof OperationType];

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationTypeValue;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationTypeValue,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testFirestoreConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Firestore appears offline. Check firebase-applet-config.json.');
      return false;
    }
    return true;
  }
}

export function initFirebaseAuth(
  onAuthChange: (state: { user: User | null; accessToken: string | null }) => void
): () => void {
  authSubscribers.add(onAuthChange);
  const unsub = onAuthStateChanged(auth, (user) => {
    if (!user) {
      updateInMemoryToken(null, 0);
      onAuthChange({ user: null, accessToken: null });
      return;
    }
    if (!isSigningIn) {
      onAuthChange({ user, accessToken: cachedAccessToken });
    }
  });
  return () => {
    authSubscribers.delete(onAuthChange);
    unsub();
  };
}

export function subscribeGmailTokenChanges(
  listener: (token: string | null, expiresAtMs: number) => void
): () => void {
  tokenListeners.add(listener);
  return () => {
    tokenListeners.delete(listener);
  };
}

export async function signInWithGoogleGmail(options?: {
  emailHint?: string;
}): Promise<{
  user: User;
  accessToken: string;
}> {
  try {
    isSigningIn = true;
    const scopedProvider = buildGmailProvider(options?.emailHint);
    const result = await signInWithPopup(auth, scopedProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Could not obtain Gmail access token from Google sign-in.');
    }
    updateInMemoryToken(credential.accessToken, DEFAULT_GMAIL_TOKEN_TTL_MS);
    isSigningIn = false;
    for (const listener of authSubscribers) {
      listener({ user: result.user, accessToken: credential.accessToken });
    }
    return { user: result.user, accessToken: credential.accessToken };
  } finally {
    isSigningIn = false;
  }
}

export async function ensureFreshGmailToken(options?: {
  interactiveFallback?: boolean;
  emailHint?: string;
}): Promise<string | null> {
  if (cachedAccessToken && isGmailTokenFresh(cachedTokenExpiresAtMs)) {
    return cachedAccessToken;
  }

  if (options?.interactiveFallback) {
    try {
      const result = await signInWithGoogleGmail({ emailHint: options.emailHint });
      return result.accessToken;
    } catch {
      return cachedAccessToken;
    }
  }

  return null;
}

export function clearCachedGmailToken(): void {
  updateInMemoryToken(null, 0);
}

export function getCachedGmailToken(): string | null {
  return cachedAccessToken;
}

export function getCachedGmailTokenExpiryMs(): number {
  return cachedTokenExpiresAtMs;
}

export async function signOutGoogle(): Promise<void> {
  updateInMemoryToken(null, 0);
  await signOut(auth);
}

// Firestore Campaign & Prospect Operations

export async function fetchUserCampaigns(uid: string): Promise<Campaign[]> {
  const path = 'campaigns';
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', uid),
      orderBy('updatedAt', 'desc'),
      limit(20)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId ?? uid),
        name: String(data.name ?? ''),
        targetAudience: String(data.targetAudience ?? ''),
        offerSummary: String(data.offerSummary ?? ''),
        senderName: String(data.senderName ?? ''),
        searchProvider:
          data.searchProvider === 'all'
            ? 'all'
            : data.searchProvider === 'web_only'
            ? 'web_only'
            : data.searchProvider === 'exa'
            ? 'exa'
            : data.searchProvider === 'firecrawl'
            ? 'firecrawl'
            : data.searchProvider === 'gemini_search'
            ? 'gemini_search'
            : data.searchProvider === 'both'
            ? 'both'
            : data.searchProvider === 'youtube'
            ? 'youtube'
            : data.searchProvider === 'instagram'
            ? 'instagram'
            : 'tavily',
        autoDraft: Boolean(data.autoDraft),
        ...normalizeAutopilotConfig({
          autopilotEnabled: data.autopilotEnabled,
          keywordIntervalMinutes: data.keywordIntervalMinutes,
          emailIntervalMinutes: data.emailIntervalMinutes,
          emailsPerBatch: data.emailsPerBatch,
          keywordQueue: data.keywordQueue,
          usedKeywords: data.usedKeywords,
          lastKeywordAtIso: data.lastKeywordAtIso,
          lastEmailRunAtIso: data.lastEmailRunAtIso,
        }),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveNewCampaign(campaign: Campaign): Promise<void> {
  const path = `campaigns/${campaign.id}`;
  const clean = sanitizeCampaignInput(campaign);
  try {
    await setDoc(doc(db, 'campaigns', campaign.id), {
      ...clean,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateCampaignFields(
  campaign: Campaign,
  ownerId: string
): Promise<void> {
  const path = `campaigns/${campaign.id}`;
  const clean = sanitizeCampaignInput({ ...campaign, ownerId });
  try {
    await updateDoc(doc(db, 'campaigns', campaign.id), {
      name: clean.name,
      targetAudience: clean.targetAudience,
      offerSummary: clean.offerSummary,
      senderName: clean.senderName,
      searchProvider: clean.searchProvider,
      autoDraft: clean.autoDraft,
      autopilotEnabled: clean.autopilotEnabled,
      keywordIntervalMinutes: clean.keywordIntervalMinutes,
      emailIntervalMinutes: clean.emailIntervalMinutes,
      emailsPerBatch: clean.emailsPerBatch,
      keywordQueue: clean.keywordQueue,
      usedKeywords: clean.usedKeywords,
      lastKeywordAtIso: clean.lastKeywordAtIso,
      lastEmailRunAtIso: clean.lastEmailRunAtIso,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function fetchCampaignProspects(uid: string, campaignId: string): Promise<Prospect[]> {
  const path = `campaigns/${campaignId}/prospects`;
  try {
    const q = query(
      collection(db, 'campaigns', campaignId, 'prospects'),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId ?? uid),
        campaignId: String(data.campaignId ?? campaignId),
        companyName: String(data.companyName ?? ''),
        contactName: String(data.contactName ?? ''),
        contactRole: String(data.contactRole ?? ''),
        email: String(data.email ?? ''),
        website: String(data.website ?? ''),
        location: String(data.location ?? ''),
        fitReason: String(data.fitReason ?? ''),
        sourceUrl: String(data.sourceUrl ?? ''),
        sourceEngine:
          data.sourceEngine === 'gemini_search' ||
          data.sourceEngine === 'gemini_tavily' ||
          data.sourceEngine === 'exa' ||
          data.sourceEngine === 'firecrawl' ||
          data.sourceEngine === 'youtube' ||
          data.sourceEngine === 'instagram' ||
          data.sourceEngine === 'facebook' ||
          data.sourceEngine === 'sample'
            ? data.sourceEngine
            : 'tavily',
        status: (data.status as ProspectStatus) ?? 'discovered',
        emailSubject: String(data.emailSubject ?? ''),
        emailBody: String(data.emailBody ?? ''),
        gmailMessageId: String(data.gmailMessageId ?? ''),
        gmailThreadId: String(data.gmailThreadId ?? ''),
        sentAtIso: String(data.sentAtIso ?? ''),
        replySnippet: String(data.replySnippet ?? ''),
        instagramHandle: String(data.instagramHandle ?? ''),
        instagramMessage: String(data.instagramMessage ?? ''),
        instagramStatus:
          data.instagramStatus === 'sent' || data.instagramStatus === 'drafted'
            ? data.instagramStatus
            : 'none',
        instagramSentAtIso: String(data.instagramSentAtIso ?? ''),
        facebookHandle: String(data.facebookHandle ?? ''),
        facebookMessage: String(data.facebookMessage ?? ''),
        facebookStatus:
          data.facebookStatus === 'sent' || data.facebookStatus === 'drafted'
            ? data.facebookStatus
            : 'none',
        facebookSentAtIso: String(data.facebookSentAtIso ?? ''),
        facebookPsid: String(data.facebookPsid ?? ''),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createProspectDoc(prospect: Prospect): Promise<void> {
  const path = `campaigns/${prospect.campaignId}/prospects/${prospect.id}`;
  const clean = sanitizeProspectInput(prospect);
  try {
    await setDoc(doc(db, 'campaigns', prospect.campaignId, 'prospects', prospect.id), {
      ...clean,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateProspectDraftFields(prospect: Prospect): Promise<void> {
  const path = `campaigns/${prospect.campaignId}/prospects/${prospect.id}`;
  const clean = sanitizeProspectInput(prospect);
  try {
    await updateDoc(doc(db, 'campaigns', prospect.campaignId, 'prospects', prospect.id), {
      companyName: clean.companyName,
      contactName: clean.contactName,
      contactRole: clean.contactRole,
      email: clean.email,
      website: clean.website,
      location: clean.location,
      fitReason: clean.fitReason,
      emailSubject: clean.emailSubject,
      emailBody: clean.emailBody,
      status: clean.status,
      instagramHandle: clean.instagramHandle,
      instagramMessage: clean.instagramMessage,
      instagramStatus: clean.instagramStatus,
      instagramSentAtIso: clean.instagramSentAtIso,
      facebookHandle: clean.facebookHandle,
      facebookMessage: clean.facebookMessage,
      facebookStatus: clean.facebookStatus,
      facebookSentAtIso: clean.facebookSentAtIso,
      facebookPsid: clean.facebookPsid,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function markProspectSentDoc(params: {
  campaignId: string;
  prospectId: string;
  gmailMessageId: string;
  gmailThreadId: string;
  sentAtIso: string;
}): Promise<void> {
  const path = `campaigns/${params.campaignId}/prospects/${params.prospectId}`;
  try {
    await updateDoc(doc(db, 'campaigns', params.campaignId, 'prospects', params.prospectId), {
      status: 'sent',
      gmailMessageId: clampString(params.gmailMessageId, BLUEPRINT_LIMITS.gmailId),
      gmailThreadId: clampString(params.gmailThreadId, BLUEPRINT_LIMITS.gmailId),
      sentAtIso: clampString(params.sentAtIso, BLUEPRINT_LIMITS.sentAtIso),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function markProspectInstagramSentDoc(params: {
  campaignId: string;
  prospectId: string;
  instagramSentAtIso: string;
}): Promise<void> {
  const path = `campaigns/${params.campaignId}/prospects/${params.prospectId}`;
  try {
    await updateDoc(doc(db, 'campaigns', params.campaignId, 'prospects', params.prospectId), {
      instagramStatus: 'sent',
      instagramSentAtIso: clampString(params.instagramSentAtIso, BLUEPRINT_LIMITS.sentAtIso),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function markProspectFacebookSentDoc(params: {
  campaignId: string;
  prospectId: string;
  facebookSentAtIso: string;
  facebookPsid?: string;
}): Promise<void> {
  const path = `campaigns/${params.campaignId}/prospects/${params.prospectId}`;
  try {
    const payload: Record<string, unknown> = {
      facebookStatus: 'sent',
      facebookSentAtIso: clampString(params.facebookSentAtIso, BLUEPRINT_LIMITS.sentAtIso),
      updatedAt: serverTimestamp(),
    };
    if (params.facebookPsid !== undefined) {
      payload.facebookPsid = clampString(params.facebookPsid, BLUEPRINT_LIMITS.facebookPsid).replace(/\D/g, '');
    }
    await updateDoc(doc(db, 'campaigns', params.campaignId, 'prospects', params.prospectId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function markProspectStatusDoc(params: {
  campaignId: string;
  prospectId: string;
  status: 'replied' | 'bounced' | 'archived';
  replySnippet?: string;
}): Promise<void> {
  const path = `campaigns/${params.campaignId}/prospects/${params.prospectId}`;
  try {
    await updateDoc(doc(db, 'campaigns', params.campaignId, 'prospects', params.prospectId), {
      status: params.status,
      replySnippet: clampString(params.replySnippet ?? '', BLUEPRINT_LIMITS.replySnippet),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteProspectDoc(campaignId: string, prospectId: string): Promise<void> {
  const path = `campaigns/${campaignId}/prospects/${prospectId}`;
  try {
    await deleteDoc(doc(db, 'campaigns', campaignId, 'prospects', prospectId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function fetchCampaignLogs(uid: string, campaignId: string): Promise<OutreachLog[]> {
  const path = `campaigns/${campaignId}/outreachLogs`;
  try {
    const q = query(
      collection(db, 'campaigns', campaignId, 'outreachLogs'),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      const createdAtTs = data.createdAt as { toDate?: () => Date } | undefined;
      return {
        id: d.id,
        ownerId: String(data.ownerId ?? uid),
        campaignId: String(data.campaignId ?? campaignId),
        prospectId: String(data.prospectId ?? ''),
        companyName: String(data.companyName ?? ''),
        recipientEmail: String(data.recipientEmail ?? ''),
        subject: String(data.subject ?? ''),
        gmailMessageId: String(data.gmailMessageId ?? ''),
        gmailThreadId: String(data.gmailThreadId ?? ''),
        eventType:
          data.eventType === 'replied' ||
          data.eventType === 'failed' ||
          data.eventType === 'ig_sent' ||
          data.eventType === 'fb_sent'
            ? data.eventType
            : 'sent',
        note: String(data.note ?? ''),
        createdAtIso: createdAtTs?.toDate ? createdAtTs.toDate().toISOString() : '',
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createOutreachLogDoc(log: OutreachLog): Promise<void> {
  const path = `campaigns/${log.campaignId}/outreachLogs/${log.id}`;
  try {
    await setDoc(doc(db, 'campaigns', log.campaignId, 'outreachLogs', log.id), {
      ownerId: clampString(log.ownerId, BLUEPRINT_LIMITS.id),
      campaignId: clampString(log.campaignId, BLUEPRINT_LIMITS.id),
      prospectId: clampString(log.prospectId, BLUEPRINT_LIMITS.id),
      companyName: clampString(log.companyName, BLUEPRINT_LIMITS.companyName) || 'Unknown',
      recipientEmail: clampString(log.recipientEmail, BLUEPRINT_LIMITS.email) || 'unknown@example.com',
      subject: clampString(log.subject, BLUEPRINT_LIMITS.emailSubject) || 'Outreach email',
      gmailMessageId: clampString(log.gmailMessageId, BLUEPRINT_LIMITS.gmailId),
      gmailThreadId: clampString(log.gmailThreadId, BLUEPRINT_LIMITS.gmailId),
      eventType: log.eventType,
      note: clampString(log.note, BLUEPRINT_LIMITS.logNote),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

// User Profile Persistence
export async function upsertUserProfileDoc(user: User): Promise<void> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const existingSnap = await getDoc(ref);
    if (!existingSnap.exists()) {
      await setDoc(ref, {
        uid: clampString(user.uid, BLUEPRINT_LIMITS.id),
        displayName: clampString(user.displayName ?? '', 120),
        email: clampString(user.email ?? '', BLUEPRINT_LIMITS.email),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        displayName: clampString(user.displayName ?? '', 120),
        email: clampString(user.email ?? '', BLUEPRINT_LIMITS.email),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// Multi-Turn Gemini Chatbot Persistence
export async function fetchChatSessions(uid: string): Promise<ChatSession[]> {
  const path = 'chatSessions';
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', uid),
      orderBy('updatedAt', 'desc'),
      limit(20)
    );
    const snap = await getDocs(q);
    const sessions = await Promise.all(
      snap.docs.map(async (d) => {
        const data = d.data();
        const messages = await fetchChatMessages(uid, d.id);
        const updatedAtTs = data.updatedAt as { toDate?: () => Date } | undefined;
        return {
          id: d.id,
          ownerId: String(data.ownerId ?? uid),
          title: String(data.title ?? 'New Strategy Chat'),
          roleId:
            data.roleId === 'copywriter' || data.roleId === 'pricing_coach'
              ? (data.roleId as ChatbotRoleId)
              : 'strategist',
          model:
            data.model === 'gemini-3.5-flash-lite'
              ? ('gemini-3.5-flash-lite' as ChatbotModelId)
              : 'gemini-4-hydrogen',
          updatedAtIso: updatedAtTs?.toDate ? updatedAtTs.toDate().toISOString() : '',
          messages,
        } satisfies ChatSession;
      })
    );
    return sessions;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchChatMessages(uid: string, sessionId: string): Promise<ChatMessageItem[]> {
  const path = `chatSessions/${sessionId}/messages`;
  try {
    const q = query(
      collection(db, 'chatSessions', sessionId, 'messages'),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'asc'),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      const createdAtTs = data.createdAt as { toDate?: () => Date } | undefined;
      return {
        id: d.id,
        role: data.role === 'model' ? 'model' : 'user',
        text: String(data.text ?? ''),
        model:
          data.model === 'gemini-3.5-flash-lite'
            ? 'gemini-3.5-flash-lite'
            : data.model === 'gemini-4-hydrogen'
            ? 'gemini-4-hydrogen'
            : undefined,
        createdAtIso: createdAtTs?.toDate ? createdAtTs.toDate().toISOString() : '',
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createChatSessionDoc(session: Omit<ChatSession, 'messages'>): Promise<void> {
  const path = `chatSessions/${session.id}`;
  try {
    await setDoc(doc(db, 'chatSessions', session.id), {
      ownerId: clampString(session.ownerId, BLUEPRINT_LIMITS.id),
      title: clampString(session.title, 140) || 'New Chat',
      roleId: session.roleId,
      model: session.model,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateChatSessionDoc(
  sessionId: string,
  ownerId: string,
  updates: { title: string; roleId: ChatbotRoleId; model: ChatbotModelId }
): Promise<void> {
  const path = `chatSessions/${sessionId}`;
  try {
    await updateDoc(doc(db, 'chatSessions', sessionId), {
      title: clampString(updates.title, 140) || 'New Chat',
      roleId: updates.roleId,
      model: updates.model,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function createChatMessageDoc(params: {
  ownerId: string;
  sessionId: string;
  message: ChatMessageItem;
}): Promise<void> {
  const path = `chatSessions/${params.sessionId}/messages/${params.message.id}`;
  try {
    await setDoc(doc(db, 'chatSessions', params.sessionId, 'messages', params.message.id), {
      ownerId: clampString(params.ownerId, BLUEPRINT_LIMITS.id),
      sessionId: clampString(params.sessionId, BLUEPRINT_LIMITS.id),
      role: params.message.role,
      text: clampString(params.message.text, 8000) || ' ',
      model: clampString(params.message.model ?? '', 64),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteChatSessionDoc(sessionId: string): Promise<void> {
  const path = `chatSessions/${sessionId}`;
  try {
    await deleteDoc(doc(db, 'chatSessions', sessionId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// Smart Match Knowledge Library Persistence
export async function fetchKnowledgeItems(uid: string): Promise<KnowledgeItem[]> {
  const path = 'knowledgeItems';
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', uid),
      orderBy('updatedAt', 'desc'),
      limit(30)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      const createdAtTs = data.createdAt as { toDate?: () => Date } | undefined;
      return {
        id: d.id,
        ownerId: String(data.ownerId ?? uid),
        title: String(data.title ?? ''),
        category:
          data.category === 'case_study' ||
          data.category === 'offer' ||
          data.category === 'play' ||
          data.category === 'asset'
            ? data.category
            : 'offer',
        content: String(data.content ?? ''),
        mediaType:
          data.mediaType === 'image' || data.mediaType === 'audio' ? data.mediaType : 'text',
        mediaName: String(data.mediaName ?? ''),
        mediaMimeType: String(data.mediaMimeType ?? ''),
        embedding: Array.isArray(data.embedding)
          ? (data.embedding as unknown[]).filter((n): n is number => typeof n === 'number')
          : [],
        createdAtIso: createdAtTs?.toDate ? createdAtTs.toDate().toISOString() : '',
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveKnowledgeItemDoc(item: KnowledgeItem): Promise<void> {
  const path = `knowledgeItems/${item.id}`;
  try {
    await setDoc(doc(db, 'knowledgeItems', item.id), {
      ownerId: clampString(item.ownerId, BLUEPRINT_LIMITS.id),
      title: clampString(item.title, 140) || 'Untitled Brief',
      category: item.category,
      content: clampString(item.content, 4000) || 'Brief',
      mediaType: item.mediaType,
      mediaName: clampString(item.mediaName ?? '', 160),
      mediaMimeType: clampString(item.mediaMimeType ?? '', 64),
      embedding: item.embedding.slice(0, 4096),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteKnowledgeItemDoc(itemId: string): Promise<void> {
  const path = `knowledgeItems/${itemId}`;
  try {
    await deleteDoc(doc(db, 'knowledgeItems', itemId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

