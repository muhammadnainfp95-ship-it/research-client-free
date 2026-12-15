import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface FacebookManagedPage {
  id: string;
  name: string;
  category: string;
  link: string;
  accessToken: string;
}

export interface FacebookOAuthSession {
  sessionId: string;
  userId: string;
  userName: string;
  userAccessToken: string;
  pages: FacebookManagedPage[];
  pagesError?: string;
  expiresAt: number;
}

interface PendingOAuthState {
  nonceHash: string;
  expiresAt: number;
}

const STATE_TTL_MS = 10 * 60_000;
const SESSION_TTL_MS = 24 * 60 * 60_000;
const MAX_PENDING_STATES = 500;
const MAX_SESSIONS = 500;
const SESSION_STORE_PATH = path.join(os.tmpdir(), 'prospectflow-fb-oauth-sessions.json');

interface GlobalOAuthStore {
  __prospectFlowPendingOAuthStates?: Map<string, PendingOAuthState>;
  __prospectFlowFacebookSessions?: Map<string, FacebookOAuthSession>;
  __prospectFlowFacebookSessionsHydrated?: boolean;
}

const g = globalThis as unknown as GlobalOAuthStore;
const pendingStates = (g.__prospectFlowPendingOAuthStates ??= new Map<string, PendingOAuthState>());
const sessions = (g.__prospectFlowFacebookSessions ??= new Map<string, FacebookOAuthSession>());

function hydrateSessionsFromTmp(): void {
  if (g.__prospectFlowFacebookSessionsHydrated) return;
  g.__prospectFlowFacebookSessionsHydrated = true;
  try {
    if (!fs.existsSync(SESSION_STORE_PATH)) return;
    const raw = fs.readFileSync(SESSION_STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return;
    const now = Date.now();
    for (const item of parsed) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as FacebookOAuthSession).sessionId === 'string' &&
        typeof (item as FacebookOAuthSession).expiresAt === 'number' &&
        (item as FacebookOAuthSession).expiresAt > now
      ) {
        sessions.set((item as FacebookOAuthSession).sessionId, item as FacebookOAuthSession);
      }
    }
  } catch {
    // Ignore unreadable or corrupt tmp session cache
  }
}

function persistSessionsToTmp(): void {
  try {
    const active = Array.from(sessions.values()).filter((s) => s.expiresAt > Date.now());
    fs.writeFileSync(SESSION_STORE_PATH, JSON.stringify(active), {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch {
    // Ignore tmp disk write failure
  }
}

hydrateSessionsFromTmp();

function pruneExpiredStates(now = Date.now()): void {
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) {
      pendingStates.delete(key);
    }
  }
  while (pendingStates.size > MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }
}

function pruneExpiredSessions(now = Date.now()): boolean {
  let removed = false;
  for (const [key, entry] of sessions.entries()) {
    if (entry.expiresAt <= now) {
      sessions.delete(key);
      removed = true;
    }
  }
  while (sessions.size > MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (!oldestKey) break;
    sessions.delete(oldestKey);
    removed = true;
  }
  return removed;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function getAppUrl(envAppUrl = process.env['APP_URL']): string {
  const raw = (envAppUrl ?? '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return raw;
  } catch {
    return '';
  }
}

export function isAllowedRequestOrigin(
  originHeader: string | undefined,
  appUrl: string
): boolean {
  if (!originHeader || !appUrl) return false;
  try {
    const reqOrigin = new URL(originHeader).origin;
    const expectedOrigin = new URL(appUrl).origin;
    return reqOrigin === expectedOrigin;
  } catch {
    return false;
  }
}

export function createOAuthState(): { state: string; rawNonce: string } {
  pruneExpiredStates();
  const state = randomBytes(32).toString('hex');
  const rawNonce = randomBytes(32).toString('hex');
  pendingStates.set(state, {
    nonceHash: sha256Hex(rawNonce),
    expiresAt: Date.now() + STATE_TTL_MS,
  });
  return { state, rawNonce };
}

export function consumeOAuthState(
  state: unknown,
  rawNonce: unknown,
  now = Date.now()
): boolean {
  if (typeof state !== 'string' || typeof rawNonce !== 'string' || !state || !rawNonce) {
    return false;
  }
  const entry = pendingStates.get(state);
  // Single-use: always delete immediately before comparing
  pendingStates.delete(state);
  if (!entry || entry.expiresAt <= now) {
    return false;
  }
  const candidateHashBuf = Buffer.from(sha256Hex(rawNonce), 'hex');
  const expectedHashBuf = Buffer.from(entry.nonceHash, 'hex');
  if (candidateHashBuf.length !== expectedHashBuf.length) {
    return false;
  }
  return timingSafeEqual(candidateHashBuf, expectedHashBuf);
}

export function createOAuthSession(input: {
  userId: string;
  userName: string;
  userAccessToken: string;
  pages: FacebookManagedPage[];
  pagesError?: string;
  ttlMs?: number;
}): FacebookOAuthSession {
  hydrateSessionsFromTmp();
  pruneExpiredSessions();
  const sessionId = randomBytes(32).toString('hex');
  const session: FacebookOAuthSession = {
    sessionId,
    userId: input.userId,
    userName: input.userName,
    userAccessToken: input.userAccessToken,
    pages: input.pages,
    pagesError: input.pagesError,
    expiresAt: Date.now() + (input.ttlMs ?? SESSION_TTL_MS),
  };
  sessions.set(sessionId, session);
  persistSessionsToTmp();
  return session;
}

export function getOAuthSession(
  sessionId: unknown,
  now = Date.now()
): FacebookOAuthSession | null {
  hydrateSessionsFromTmp();
  if (typeof sessionId !== 'string' || !sessionId) return null;
  const session = sessions.get(sessionId);
  if (!session) return null;
  if (session.expiresAt <= now) {
    sessions.delete(sessionId);
    persistSessionsToTmp();
    return null;
  }
  return session;
}

export function deleteOAuthSession(sessionId: unknown): void {
  hydrateSessionsFromTmp();
  if (typeof sessionId === 'string' && sessionId) {
    sessions.delete(sessionId);
    persistSessionsToTmp();
  }
}

export function renderOAuthCallbackHtml(payload: {
  type: 'OAUTH_AUTH_SUCCESS' | 'OAUTH_AUTH_ERROR';
  error?: string;
}): string {
  const safePayloadJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const isSuccess = payload.type === 'OAUTH_AUTH_SUCCESS';
  const heading = isSuccess ? 'Facebook connected' : 'Facebook authorization failed';
  const detail = isSuccess
    ? 'You can close this window and return to ProspectFlow.'
    : (payload.error || 'Please close this window and try again.')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${heading}</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; background: #F5F4EF; color: #141517; margin: 0; display: grid; place-items: center; min-height: 100vh; padding: 24px; }
      .card { background: #fff; border: 1px solid #E2DFD7; border-radius: 12px; padding: 24px; max-width: 440px; text-align: center; }
      h1 { font-size: 18px; margin: 0 0 8px; }
      p { font-size: 14px; color: #52525b; margin: 0; line-height: 1.5; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>${heading}</h1>
      <p>${detail}</p>
    </div>
    <script>
      (function () {
        var data = ${safePayloadJson};
        var posted = false;
        try {
          if (window.opener && !window.opener.closed) {
            window.opener.postMessage(data, window.location.origin);
            posted = true;
          }
        } catch (e) {}
        if (${isSuccess ? 'true' : 'false'} || posted) {
          setTimeout(function () {
            try { window.close(); } catch (e) {}
          }, 150);
        }
      })();
    </script>
  </body>
</html>`;
}
