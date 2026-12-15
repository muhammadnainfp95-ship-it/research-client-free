export interface RawChatHistoryEntry {
  role?: unknown;
  text?: unknown;
}

export interface NormalizedChatHistoryTurn {
  role: 'user' | 'model';
  parts: Array<{ text: string }>;
}

/**
 * Normalizes chat history into strictly alternating user/model turns
 * suitable for Gemini `chats.create({ history })` before sending a new user turn.
 * Ensures the returned history starts with 'user' and ends with 'model' (if non-empty)
 * so orphaned user turns from prior failed requests never produce invalid consecutive user turns.
 */
export function sanitizeChatHistory(
  rawHistory: RawChatHistoryEntry[],
  maxEntries = 20,
  maxTextLen = 4000
): NormalizedChatHistoryTurn[] {
  if (!Array.isArray(rawHistory) || rawHistory.length === 0) return [];

  const cleaned: Array<{ role: 'user' | 'model'; text: string }> = [];
  for (const item of rawHistory.slice(-Math.max(1, maxEntries))) {
    const rawText = typeof item?.text === 'string' ? item.text.trim().slice(0, maxTextLen) : '';
    if (!rawText) continue;
    const role: 'user' | 'model' = item?.role === 'model' ? 'model' : 'user';

    const prev = cleaned[cleaned.length - 1];
    if (prev && prev.role === role) {
      // Collapse consecutive same-role messages (e.g. failed user attempt followed by retry)
      prev.text = `${prev.text}\n\n${rawText}`.slice(0, maxTextLen);
    } else {
      cleaned.push({ role, text: rawText });
    }
  }

  // Gemini requires history to start with a user turn
  while (cleaned.length > 0 && cleaned[0].role !== 'user') {
    cleaned.shift();
  }

  // Right before chat.sendMessage(newUserMsg), history must end on 'model' (or be empty)
  while (cleaned.length > 0 && cleaned[cleaned.length - 1].role === 'user') {
    cleaned.pop();
  }

  return cleaned.map((entry) => ({
    role: entry.role,
    parts: [{ text: entry.text }],
  }));
}

export type CooldownBucket = 'primaryModel' | 'googleSearch';

export class QuotaCooldownTracker {
  private readonly untilByKey = new Map<CooldownBucket, number>();

  isCoolingDown(key: CooldownBucket, nowMs = Date.now()): boolean {
    const until = this.untilByKey.get(key) ?? 0;
    return until > nowMs;
  }

  trip(key: CooldownBucket, ttlMs: number, nowMs = Date.now()): void {
    const nextUntil = nowMs + Math.max(0, ttlMs);
    const current = this.untilByKey.get(key) ?? 0;
    if (nextUntil > current) {
      this.untilByKey.set(key, nextUntil);
    }
  }

  clear(key: CooldownBucket): void {
    this.untilByKey.delete(key);
  }
}
