import test from 'node:test';
import assert from 'node:assert/strict';
import { QuotaCooldownTracker, sanitizeChatHistory } from './geminiHelpers';

test('sanitizeChatHistory drops trailing user turn from failed prior send', () => {
  const history = sanitizeChatHistory([
    { role: 'user', text: 'First question' },
    { role: 'model', text: 'First answer' },
    { role: 'user', text: 'Failed attempt question' },
  ]);

  assert.equal(history.length, 2);
  assert.equal(history[0].role, 'user');
  assert.equal(history[1].role, 'model');
  assert.equal(history[1].parts[0].text, 'First answer');
});

test('sanitizeChatHistory drops leading model turns and merges consecutive same-role messages', () => {
  const history = sanitizeChatHistory([
    { role: 'model', text: 'Orphan welcome' },
    { role: 'user', text: 'Part 1' },
    { role: 'user', text: 'Part 2' },
    { role: 'model', text: 'Reply A' },
    { role: 'model', text: 'Reply B' },
  ]);

  assert.equal(history.length, 2);
  assert.equal(history[0].role, 'user');
  assert.equal(history[0].parts[0].text, 'Part 1\n\nPart 2');
  assert.equal(history[1].role, 'model');
  assert.equal(history[1].parts[0].text, 'Reply A\n\nReply B');
});

test('sanitizeChatHistory returns empty array if only user messages exist', () => {
  const history = sanitizeChatHistory([{ role: 'user', text: 'Only user' }]);
  assert.deepEqual(history, []);
});

test('QuotaCooldownTracker respects TTL and expires cleanly', () => {
  const tracker = new QuotaCooldownTracker();
  assert.equal(tracker.isCoolingDown('primaryModel', 1000), false);

  tracker.trip('primaryModel', 300_000, 1000);
  assert.equal(tracker.isCoolingDown('primaryModel', 100_000), true);
  assert.equal(tracker.isCoolingDown('googleSearch', 100_000), false);
  assert.equal(tracker.isCoolingDown('primaryModel', 301_000), false);
});
