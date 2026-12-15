export const GMAIL_SESSION_PREFS_KEY = 'prospectflow_gmail_session_prefs_v1';

// Google OAuth access tokens typically expire in 3600s (60 min).
// Track a 55-minute TTL fallback when expires_in is omitted (e.g., Firebase popup).
export const DEFAULT_GMAIL_TOKEN_TTL_MS = 55 * 60 * 1000;
export const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;
export const SILENT_REFRESH_COOLDOWN_MS = 2 * 60 * 1000;

export interface GmailSessionPrefs {
  keepSignedIn: boolean;
  emailHint: string;
}

export const DEFAULT_GMAIL_SESSION_PREFS: GmailSessionPrefs = {
  keepSignedIn: true,
  emailHint: '',
};

export function isGmailTokenFresh(
  expiresAtMs: number,
  nowMs: number = Date.now(),
  bufferMs: number = TOKEN_REFRESH_BUFFER_MS
): boolean {
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= 0) return false;
  return expiresAtMs - nowMs > Math.max(0, bufferMs);
}

export function getNextRefreshDelayMs(
  expiresAtMs: number,
  nowMs: number = Date.now(),
  bufferMs: number = TOKEN_REFRESH_BUFFER_MS
): number {
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= 0) {
    return 45 * 60 * 1000;
  }
  const targetMs = expiresAtMs - Math.max(0, bufferMs) - nowMs;
  // Minimum 30 seconds so timers never spin tightly
  return Math.max(30_000, targetMs);
}

export function shouldAttemptSilentRefresh(params: {
  keepSignedIn: boolean;
  hasUser: boolean;
  hasEmail: boolean;
  hasFreshToken: boolean;
  hasActiveUserGesture?: boolean;
  lastSilentFailureAtMs: number;
  nowMs?: number;
  cooldownMs?: number;
}): boolean {
  if (!params.hasActiveUserGesture) return false;
  if (!params.keepSignedIn) return false;
  if (!params.hasUser || !params.hasEmail) return false;
  if (params.hasFreshToken) return false;

  const now = params.nowMs ?? Date.now();
  const cooldown = params.cooldownMs ?? SILENT_REFRESH_COOLDOWN_MS;
  if (params.lastSilentFailureAtMs > 0 && now - params.lastSilentFailureAtMs < cooldown) {
    return false;
  }
  return true;
}

export function sanitizeEmailHint(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed.length > 200 || !trimmed.includes('@')) return '';
  return trimmed;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function readGmailSessionPrefs(storage?: StorageLike | null): GmailSessionPrefs {
  if (!storage) return { ...DEFAULT_GMAIL_SESSION_PREFS };
  try {
    const raw = storage.getItem(GMAIL_SESSION_PREFS_KEY);
    if (!raw) return { ...DEFAULT_GMAIL_SESSION_PREFS };
    const parsed = JSON.parse(raw) as Partial<GmailSessionPrefs>;
    return {
      keepSignedIn:
        typeof parsed.keepSignedIn === 'boolean' ? parsed.keepSignedIn : true,
      emailHint: sanitizeEmailHint(parsed.emailHint),
    };
  } catch {
    return { ...DEFAULT_GMAIL_SESSION_PREFS };
  }
}

export function writeGmailSessionPrefs(
  storage: StorageLike | null | undefined,
  prefs: GmailSessionPrefs
): GmailSessionPrefs {
  const clean: GmailSessionPrefs = {
    keepSignedIn: Boolean(prefs.keepSignedIn),
    emailHint: sanitizeEmailHint(prefs.emailHint),
  };
  if (!storage) return clean;
  try {
    // Strictly stores non-secret preference & email hint only — never OAuth tokens.
    storage.setItem(GMAIL_SESSION_PREFS_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage quota errors
  }
  return clean;
}
