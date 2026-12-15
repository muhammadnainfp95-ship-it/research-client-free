import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_GMAIL_TOKEN_TTL_MS,
  getNextRefreshDelayMs,
  isGmailTokenFresh,
  readGmailSessionPrefs,
  sanitizeEmailHint,
  shouldAttemptSilentRefresh,
  TOKEN_REFRESH_BUFFER_MS,
  writeGmailSessionPrefs,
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

  // Never open an OAuth popup without an active user gesture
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

  // Disabled when user turns off keepSignedIn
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

  // Skipped when token is already fresh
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

  // Respects cooldown after recent failure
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

  // Retries once cooldown passes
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

test('readGmailSessionPrefs & writeGmailSessionPrefs persist preferences without secrets', () => {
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
});
