// The offline "I did it" queue: what is kept, and how it is replayed. Permanent.
//
// Why it exists: a kid who taps "I did it" with no signal should not lose the tap (spec section 6,
// AC7). The tap is saved on the device with a client-made id and sent when the connection is
// back. The Worker already applies a clientId once (spec 5.5), so a resend after a lost answer is
// harmless, and this file only has to send in order, keep what could not be sent yet, and report
// what the Worker refused.
//
// Only a kid's own "I did it" is ever queued. Anything that moves points stays online only.
//
// Written without browser types on purpose: the storage and the sending are passed in
// (offlineStore.ts holds the IndexedDB version), so tests/offlineQueue.test.ts can run this same
// replay code against the real API with an in-memory store.

// One saved tap.
export interface QueuedSubmit {
  // Order of arrival, given by the store. Replay goes in this order.
  seq: number;
  // Whose tap it is. An entry is only ever sent while that same person is signed in.
  userId: number;
  choreId: number;
  // Kept so a refusal can name the chore without another request.
  title: string;
  // Made on the device once per tap. The Worker applies one clientId once.
  clientId: string;
  comment: string | null;
  // Selected tier label for tiered chores (Issue #31), or null/undefined for flat-price chores.
  tierLabel?: string | null;
  // Device clock, epoch ms. For display only: the Worker's receive time is the one that counts.
  queuedAt: number;
}

// Where entries are kept. IndexedDB in the app, a plain array in tests.
export interface QueueStore {
  list(userId: number): Promise<QueuedSubmit[]>;
  add(entry: Omit<QueuedSubmit, 'seq'>): Promise<void>;
  remove(seq: number): Promise<void>;
}

// What happened when one entry was sent.
export type SendOutcome =
  // The Worker recorded it, or had already recorded it (a replay).
  | { kind: 'sent' }
  // The Worker answered and said no. It will never succeed, so the entry is dropped and reported.
  | { kind: 'refused'; code: string }
  // No answer, or a server error. Keep the entry and stop, so order is kept.
  | { kind: 'retry' }
  // The session is gone. Keep the entry and stop. It is sent after the next sign-in.
  | { kind: 'signed_out' };

// What a replay did, for the screen to report.
export interface FlushResult {
  sent: QueuedSubmit[];
  refused: { entry: QueuedSubmit; code: string }[];
  // Entries still waiting after this pass.
  remaining: number;
  // True when the Worker answered 401 and replay stopped because the session is gone.
  signedOut: boolean;
}

/**
 * True when an HTTP status means "try again later" rather than a final refusal from the Worker:
 * 5xx (server or database hiccup), 408 (request timeout), and 429 (rate limited). Shared by the
 * offline queue and live idempotent writes (`isDefiniteRefusal` in `api.ts`) so both keep the
 * entry or `clientId` on transient failures instead of dropping or duplicating a write.
 */
export function isRetryableStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}

/**
 * Turns the Worker's answer to a replayed tap into what to do with the entry. Used by the app
 * and by the tests so both agree. `code` is the `{ error }` string of a refusal, if there was one.
 * Retryable statuses (5xx, 408, 429) are treated like no answer so the kid's tap is not lost.
 */
export function outcomeFromStatus(status: number, code: string | null): SendOutcome {
  if (status >= 200 && status < 300) return { kind: 'sent' };
  if (status === 401) return { kind: 'signed_out' };
  if (isRetryableStatus(status)) return { kind: 'retry' };
  return { kind: 'refused', code: code ?? 'unknown' };
}

// People whose queue is being replayed right now, so two triggers at once (the "online" event
// and a screen opening) do not send the same entries twice side by side.
const flushing = new Set<number>();
// People for whom another flush was requested while a pass was already running.
const rerunRequested = new Set<number>();

/**
 * Sends a person's saved taps in order and removes each one the Worker has settled. Stops at the
 * first one that could not be reached, because a later tap must not overtake an earlier one.
 * Safe to call from several places: an overlapping call schedules a follow-up pass on the active
 * flush and returns at once so the same entry is never sent twice side by side.
 */
export async function flushQueue(
  store: QueueStore,
  userId: number,
  send: (entry: QueuedSubmit) => Promise<SendOutcome>,
): Promise<FlushResult> {
  const result: FlushResult = { sent: [], refused: [], remaining: 0, signedOut: false };
  if (flushing.has(userId)) {
    rerunRequested.add(userId);
    return result;
  }
  flushing.add(userId);
  try {
    while (true) {
      rerunRequested.delete(userId);
      const entries = await store.list(userId);
      if (entries.length === 0) {
        result.remaining = 0;
        if (!rerunRequested.has(userId)) return result;
        continue;
      }
      for (const [i, entry] of entries.entries()) {
        const outcome = await send(entry);
        if (outcome.kind === 'retry' || outcome.kind === 'signed_out') {
          const remaining = await store.list(userId).catch(() => entries.slice(i));
          result.remaining = remaining.length;
          result.signedOut = outcome.kind === 'signed_out';
          return result;
        }
        // Removed only after the answer. A crash in between sends it again, which the Worker
        // answers as a replay, so the tap still counts once.
        await store.remove(entry.seq);
        if (outcome.kind === 'sent') result.sent.push(entry);
        else result.refused.push({ entry, code: outcome.code });
      }
    }
  } finally {
    flushing.delete(userId);
    rerunRequested.delete(userId);
  }
}

/**
 * What to tell the kid about a tap the Worker would not record. `cap_reached` is worded as the
 * spec has it (section 6): "not recorded: limit reached".
 */
export function refusedMessage(title: string, code: string): string {
  if (code === 'cap_reached') return `"${title}" was not recorded: limit reached.`;
  if (code === 'not_open') return `"${title}" was not recorded: it was no longer open.`;
  if (code === 'note_required') return `"${title}" was not recorded: a note is required.`;
  if (code === 'tier_required' || code === 'invalid_tier') {
    return `"${title}" was not recorded: pick a current size option.`;
  }
  return `"${title}" was not recorded.`;
}

/**
 * Holds refusal messages from offline queue replays until a screen collects them, scoped by
 * userId so one person's refused chore titles can never be shown to another on a shared device.
 */
export interface RefusalInbox {
  add(userId: number, messages: readonly string[]): void;
  take(userId: number | null): string[];
  clear(): void;
}

export function createRefusalInbox(): RefusalInbox {
  const byUser = new Map<number, string[]>();
  return {
    add(userId, messages) {
      if (messages.length === 0) return;
      const existing = byUser.get(userId);
      if (existing) existing.push(...messages);
      else byUser.set(userId, [...messages]);
    },
    take(userId) {
      if (userId === null) return [];
      const out = byUser.get(userId) ?? [];
      byUser.delete(userId);
      return out;
    },
    clear() {
      byUser.clear();
    },
  };
}
