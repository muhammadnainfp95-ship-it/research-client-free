import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_GMAIL_TOKEN_TTL_MS,
  getNextRefreshDelayMs,
  isGmailTokenFresh,
  isGoogleTokenUsable,
  readGmailSessionPrefs,
  readPersistedGoogleSession,
  sanitizeEmailHint,
  shouldAttemptSilentRefresh,
  TOKEN_REFRESH_BUFFER_MS,
  writeGmailSessionPrefs,
  writePersistedGoogleSession,
  type StorageLike,
} from './gmailSessionLogic.ts';

function createMemoryStorage(): StorageLike & { store: Record<string, string> } {
  const store: Record<string, string> = {};
  return {
    store,
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => {
      store[k] = v;
    },
    removeItem: (k) => {
      delete store[k];
    },
  };
}

test('isGmailTokenFresh accounts for buffer window', () => {
  const now = 1_700_000_000_000;
  assert.equal(isGmailTokenFresh(0, now), false);
  assert.equal(isGmailTokenFresh(now + 4 * 60_000, now, TOKEN_REFRESH_BUFFER_MS), false);
  assert.equal(isGmailTokenFresh(now + 6 * 60_000, now, TOKEN_REFRESH_BUFFER_MS), true);
  assert.equal(
    isGmailTokenFresh(now + DEFAULT_GMAIL_TOKEN_TTL_MS, now, TOKEN_REFRESH_BUFFER_MS),
    true
  );
  assert.equal(isGoogleTokenUsable(now + 2 * 60_000, now), true);
  assert.equal(isGoogleTokenUsable(now + 5_000, now), false);
});

test('getNextRefreshDelayMs schedules 5 minutes before expiry with 30s floor', () => {
  const now = 1_700_000_000_000;
  assert.equal(
    getNextRefreshDelayMs(now + 55 * 60_000, now, 5 * 60_000),
    50 * 60_000
  );
  assert.equal(
    getNextRefreshDelayMs(now + 2 * 60_000, now, 5 * 60_000),
    30_000
  );
});

test('shouldAttemptSilentRefresh requires user gesture and respects keepSignedIn, fresh token, and cooldown', () => {
  const now = 1_700_000_000_000;

  assert.equal(
    shouldAttemptSilentRefresh({
      keepSignedIn: true,
      hasUser: true,
      hasEmail: true,
      hasFreshToken: false,
      hasActiveUserGesture: false,
      lastSilentFailureAtMs: 0,
      nowMs: now,
    }),
    false
  );

  assert.equal(
    shouldAttemptSilentRefresh({
      keepSignedIn: true,
      hasUser: true,
      hasEmail: true,
      hasFreshToken: false,
      hasActiveUserGesture: true,
      lastSilentFailureAtMs: 0,
      nowMs: now,
    }),
    true
  );

  assert.equal(
    shouldAttemptSilentRefresh({
      keepSignedIn: false,
      hasUser: true,
      hasEmail: true,
      hasFreshToken: false,
      hasActiveUserGesture: true,
      lastSilentFailureAtMs: 0,
      nowMs: now,
    }),
    false
  );

  assert.equal(
    shouldAttemptSilentRefresh({
      keepSignedIn: true,
      hasUser: true,
      hasEmail: true,
      hasFreshToken: true,
      hasActiveUserGesture: true,
      lastSilentFailureAtMs: 0,
      nowMs: now,
    }),
    false
  );

  assert.equal(
    shouldAttemptSilentRefresh({
      keepSignedIn: true,
      hasUser: true,
      hasEmail: true,
      hasFreshToken: false,
      hasActiveUserGesture: true,
      lastSilentFailureAtMs: now - 30_000,
      nowMs: now,
      cooldownMs: 120_000,
    }),
    false
  );

  assert.equal(
    shouldAttemptSilentRefresh({
      keepSignedIn: true,
      hasUser: true,
      hasEmail: true,
      hasFreshToken: false,
      hasActiveUserGesture: true,
      lastSilentFailureAtMs: now - 130_000,
      nowMs: now,
      cooldownMs: 120_000,
    }),
    true
  );
});

test('readGmailSessionPrefs & persisted Google token session persist cleanly', () => {
  const storage = createMemoryStorage();
  const initial = readGmailSessionPrefs(storage);
  assert.deepEqual(initial, { keepSignedIn: true, emailHint: '' });

  writeGmailSessionPrefs(storage, {
    keepSignedIn: true,
    emailHint: '  Founder@Example.COM ',
  });

  const saved = readGmailSessionPrefs(storage);
  assert.deepEqual(saved, { keepSignedIn: true, emailHint: 'founder@example.com' });
  assert.equal(sanitizeEmailHint('not-an-email'), '');

  const now = 1_700_000_000_000;
  writePersistedGoogleSession(storage, {
    accessToken: 'ya29.test-token',
    expiresAtMs: now + 30 * 60_000,
    emailHint: 'Founder@Example.com',
  });
  const restored = readPersistedGoogleSession(storage, 'founder@example.com', now);
  assert.equal(restored?.accessToken, 'ya29.test-token');
  assert.equal(readPersistedGoogleSession(storage, 'other@example.com', now), null);

  writePersistedGoogleSession(storage, null);
  assert.equal(readPersistedGoogleSession(storage, 'founder@example.com', now), null);
});
