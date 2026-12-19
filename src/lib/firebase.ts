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
  isGoogleTokenUsable,
  readGmailSessionPrefs,
  readPersistedGoogleSession,
  sanitizeEmailHint,
  SILENT_REFRESH_COOLDOWN_MS,
  writePersistedGoogleSession,
} from '../utils/gmailSessionLogic.ts';

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number | string;
  error?: string;
}

interface GoogleAccountsWindow extends Window {
  google?: {
    accounts?: {
      oauth2?: {
        initTokenClient: (config: {
          client_id: string;
          scope: string;
          hint?: string;
          prompt?: string;
          callback: (resp: GoogleTokenResponse) => void;
          error_callback?: (err: { type?: string; message?: string }) => void;
        }) => {
          requestAccessToken: (overrideConfig?: { prompt?: string; hint?: string }) => void;
        };
      };
    };
  };
}

export const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/youtube.force-ssl',
] as const;

export const GOOGLE_OUTREACH_SCOPES = GMAIL_SCOPES;

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
const persistenceReady = setPersistence(auth, browserLocalPersistence).catch(() => {
  // Fallback to Firebase Auth default persistence if browser storage is restricted
});

function buildGmailProvider(emailHint?: string, forceConsent = false): GoogleAuthProvider {
  const googleProvider = new GoogleAuthProvider();
  for (const scope of GMAIL_SCOPES) {
    googleProvider.addScope(scope);
  }
  const cleanHint = sanitizeEmailHint(emailHint || auth.currentUser?.email || '');
  const customParams: Record<string, string> = {
    include_granted_scopes: 'true',
  };
  if (forceConsent) {
    customParams.prompt = 'consent';
  }
  if (cleanHint) {
    customParams.login_hint = cleanHint;
  }
  googleProvider.setCustomParameters(customParams);
  return googleProvider;
}

function getBrowserLocalStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

let isSigningIn = false;
let cachedAccessToken: string | null = null;
let cachedTokenExpiresAtMs = 0;
let lastSilentRefreshAttemptAtMs = 0;
let inFlightSilentRefresh: Promise<string | null> | null = null;
const tokenListeners = new Set<(token: string | null, expiresAtMs: number) => void>();
const authSubscribers = new Set<(state: { user: User | null; accessToken: string | null }) => void>();

// Restore still-valid OAuth session immediately on load when "Keep Google signed in" is enabled
(() => {
  const storage = getBrowserLocalStorage();
  const prefs = readGmailSessionPrefs(storage);
  if (!prefs.keepSignedIn) return;
  const restored = readPersistedGoogleSession(storage, prefs.emailHint || undefined);
  if (restored) {
    cachedAccessToken = restored.accessToken;
    cachedTokenExpiresAtMs = restored.expiresAtMs;
  }
})();

function updateInMemoryToken(
  token: string | null,
  ttlMs: number = DEFAULT_GMAIL_TOKEN_TTL_MS,
  explicitEmailHint?: string
): void {
  const nextExpiry = token ? Date.now() + Math.max(60_000, ttlMs) : 0;
  cachedAccessToken = token;
  cachedTokenExpiresAtMs = nextExpiry;

  const storage = getBrowserLocalStorage();
  const prefs = readGmailSessionPrefs(storage);
  const emailHint = sanitizeEmailHint(
    explicitEmailHint || auth.currentUser?.email || prefs.emailHint || ''
  );

  if (token && prefs.keepSignedIn) {
    writePersistedGoogleSession(storage, {
      accessToken: token,
      expiresAtMs: nextExpiry,
      emailHint,
    });
  } else {
    writePersistedGoogleSession(storage, null);
  }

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

export async function trySilentGoogleTokenRefresh(
  emailHint?: string,
  options?: { ignoreCooldown?: boolean; userInitiated?: boolean }
): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  const storage = getBrowserLocalStorage();
  const prefs = readGmailSessionPrefs(storage);
  const now = Date.now();
  const usableCached = isGoogleTokenUsable(cachedTokenExpiresAtMs, now)
    ? cachedAccessToken
    : null;

  // GIS initTokenClient().requestAccessToken() always opens a browser popup
  // (no hidden iframe mode). Never invoke it without a direct user click,
  // or browsers block it and log "[GSI_LOGGER]: Failed to open popup window".
  if (!options?.userInitiated) {
    return usableCached;
  }

  if (!prefs.keepSignedIn) return usableCached;

  const cleanHint = sanitizeEmailHint(
    emailHint || auth.currentUser?.email || prefs.emailHint || ''
  );
  if (!cleanHint) return usableCached;

  if (
    !options?.ignoreCooldown &&
    lastSilentRefreshAttemptAtMs > 0 &&
    now - lastSilentRefreshAttemptAtMs < SILENT_REFRESH_COOLDOWN_MS
  ) {
    return usableCached;
  }

  if (inFlightSilentRefresh) {
    return inFlightSilentRefresh;
  }

  const clientId = (firebaseConfig as { oAuthClientId?: string }).oAuthClientId;
  const oauth2 = (window as GoogleAccountsWindow).google?.accounts?.oauth2;
  if (!clientId || !oauth2?.initTokenClient) {
    return isGoogleTokenUsable(cachedTokenExpiresAtMs, now) ? cachedAccessToken : null;
  }

  lastSilentRefreshAttemptAtMs = now;

  inFlightSilentRefresh = new Promise<string | null>((resolve) => {
    let settled = false;
    const finish = (token: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      inFlightSilentRefresh = null;
      resolve(token);
    };

    const timeoutId = window.setTimeout(() => {
      finish(isGoogleTokenUsable(cachedTokenExpiresAtMs) ? cachedAccessToken : null);
    }, 6000);

    try {
      const client = oauth2.initTokenClient({
        client_id: clientId,
        scope: GMAIL_SCOPES.join(' '),
        hint: cleanHint,
        prompt: '',
        callback: (resp) => {
          if (resp?.access_token && !resp.error) {
            const parsedSec = Number(resp.expires_in);
            const ttlMs =
              Number.isFinite(parsedSec) && parsedSec > 120
                ? parsedSec * 1000
                : DEFAULT_GMAIL_TOKEN_TTL_MS;
            updateInMemoryToken(resp.access_token, ttlMs, cleanHint);
            finish(resp.access_token);
            return;
          }
          finish(isGoogleTokenUsable(cachedTokenExpiresAtMs) ? cachedAccessToken : null);
        },
        error_callback: () => {
          finish(isGoogleTokenUsable(cachedTokenExpiresAtMs) ? cachedAccessToken : null);
        },
      });
      client.requestAccessToken({ prompt: '', hint: cleanHint });
    } catch {
      finish(isGoogleTokenUsable(cachedTokenExpiresAtMs) ? cachedAccessToken : null);
    }
  });

  return inFlightSilentRefresh;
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

    const storage = getBrowserLocalStorage();
    const prefs = readGmailSessionPrefs(storage);
    if (prefs.keepSignedIn && (!cachedAccessToken || !isGoogleTokenUsable(cachedTokenExpiresAtMs))) {
      const restored = readPersistedGoogleSession(storage, user.email ?? prefs.emailHint);
      if (restored) {
        cachedAccessToken = restored.accessToken;
        cachedTokenExpiresAtMs = restored.expiresAtMs;
      }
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
  forceConsent?: boolean;
}): Promise<{
  user: User;
  accessToken: string;
}> {
  try {
    isSigningIn = true;
    await persistenceReady;
    const scopedProvider = buildGmailProvider(options?.emailHint, Boolean(options?.forceConsent));
    const result = await signInWithPopup(auth, scopedProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Could not obtain Google access token from Google sign-in.');
    }
    updateInMemoryToken(
      credential.accessToken,
      DEFAULT_GMAIL_TOKEN_TTL_MS,
      result.user.email ?? options?.emailHint
    );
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
  forceConsent?: boolean;
}): Promise<string | null> {
  if (!options?.forceConsent && cachedAccessToken && isGmailTokenFresh(cachedTokenExpiresAtMs)) {
    return cachedAccessToken;
  }

  const hint = options?.emailHint || auth.currentUser?.email || undefined;
  if (!options?.forceConsent && options?.interactiveFallback) {
    const silentlyRefreshed = await trySilentGoogleTokenRefresh(hint, {
      userInitiated: true,
    });
    if (silentlyRefreshed) {
      return silentlyRefreshed;
    }
    if (cachedAccessToken && isGoogleTokenUsable(cachedTokenExpiresAtMs)) {
      return cachedAccessToken;
    }
  } else if (cachedAccessToken && isGoogleTokenUsable(cachedTokenExpiresAtMs)) {
    return cachedAccessToken;
  }

  if (options?.interactiveFallback) {
    try {
      const result = await signInWithGoogleGmail({
        emailHint: hint,
        forceConsent: options.forceConsent,
      });
      return result.accessToken;
    } catch {
      return isGoogleTokenUsable(cachedTokenExpiresAtMs) ? cachedAccessToken : null;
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
        youtubeCommentStyle: String(data.youtubeCommentStyle ?? ''),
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
      youtubeCommentStyle: clean.youtubeCommentStyle,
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
      limit(500)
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
        youtubeChannelUrl: String(data.youtubeChannelUrl ?? ''),
        youtubeHandle: String(data.youtubeHandle ?? ''),
        youtubeComment: String(data.youtubeComment ?? ''),
        youtubeStatus:
          data.youtubeStatus === 'commented' || data.youtubeStatus === 'drafted'
            ? data.youtubeStatus
            : 'none',
        youtubeCommentedAtIso: String(data.youtubeCommentedAtIso ?? ''),
        youtubeVideoId: String(data.youtubeVideoId ?? ''),
        youtubeCommentId: String(data.youtubeCommentId ?? ''),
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
      youtubeChannelUrl: clean.youtubeChannelUrl,
      youtubeHandle: clean.youtubeHandle,
      youtubeComment: clean.youtubeComment,
      youtubeStatus: clean.youtubeStatus,
      youtubeCommentedAtIso: clean.youtubeCommentedAtIso,
      youtubeVideoId: clean.youtubeVideoId,
      youtubeCommentId: clean.youtubeCommentId,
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

export async function markProspectYouTubeCommentedDoc(params: {
  campaignId: string;
  prospectId: string;
  youtubeCommentedAtIso: string;
  youtubeVideoId?: string;
  youtubeCommentId?: string;
  youtubeChannelUrl?: string;
  youtubeHandle?: string;
  youtubeComment?: string;
}): Promise<void> {
  const path = `campaigns/${params.campaignId}/prospects/${params.prospectId}`;
  try {
    const payload: Record<string, unknown> = {
      youtubeStatus: 'commented',
      youtubeCommentedAtIso: clampString(params.youtubeCommentedAtIso, BLUEPRINT_LIMITS.sentAtIso),
      updatedAt: serverTimestamp(),
    };
    if (params.youtubeVideoId !== undefined) {
      payload.youtubeVideoId = clampString(params.youtubeVideoId, BLUEPRINT_LIMITS.youtubeVideoId);
    }
    if (params.youtubeCommentId !== undefined) {
      payload.youtubeCommentId = clampString(params.youtubeCommentId, BLUEPRINT_LIMITS.youtubeCommentId);
    }
    if (params.youtubeChannelUrl !== undefined) {
      payload.youtubeChannelUrl = clampString(
        params.youtubeChannelUrl,
        BLUEPRINT_LIMITS.youtubeChannelUrl
      );
    }
    if (params.youtubeHandle !== undefined) {
      payload.youtubeHandle = clampString(params.youtubeHandle, BLUEPRINT_LIMITS.youtubeHandle);
    }
    if (params.youtubeComment !== undefined) {
      payload.youtubeComment = clampString(params.youtubeComment, BLUEPRINT_LIMITS.youtubeComment);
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
          data.eventType === 'yt_commented'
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

