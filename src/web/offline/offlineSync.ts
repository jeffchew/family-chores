// Glue between the offline queue (offlineQueue.ts), where it is kept (offlineStore.ts) and the
// API (api.ts). Permanent.
//
// Why it exists: two places need the queue. MyChores.tsx adds a tap when there is no signal, and
// App.tsx replays the queue when the app opens and when the connection comes back. They share one
// replay path and one way to tell the open screen what happened, so a refusal is reported once
// and the chore list reloads once.

import { api, ApiError, getCurrentUserId, getSessionEpoch, SUBMIT_TIMEOUT_MS } from '../api';
import {
  createRefusalInbox,
  flushQueue,
  outcomeFromStatus,
  refusedMessage,
  type FlushResult,
  type QueuedSubmit,
  type SendOutcome,
} from './offlineQueue';
import { queueStore } from './offlineStore';

// Screens that want to hear about a replay (the chore list reloads and reports refusals).
const listeners = new Set<() => void>();

// Refusals nobody has been told about yet, scoped by userId. A replay can finish before the chore
// list is on screen (it runs when the app opens), so messages wait here until that same person's
// screen collects them, and are cleared on sign-out or 401.
const unreported = createRefusalInbox();

/** Calls `listener` after every replay that sent or refused something. Returns the way to stop. */
export function onQueueSynced(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Hands over the signed-in person's refusal messages not shown yet, and forgets them. */
export function takeRefusals(): string[] {
  return unreported.take(getCurrentUserId());
}

/** Drops any pending refusal messages. Called on sign-out and 401 so nothing leaks across users. */
export function clearRefusals(): void {
  unreported.clear();
}

/**
 * Saves a tap that could not be sent. The caller has already decided it is a kid's own "I did it":
 * nothing else is ever queued. Falls back to doing nothing when storage is blocked, and says so
 * by returning false, so the screen can show an error instead of a promise it cannot keep.
 */
export async function queueSubmit(entry: Omit<QueuedSubmit, 'seq' | 'userId'>): Promise<boolean> {
  const userId = getCurrentUserId();
  if (userId === null) return false;
  try {
    await queueStore.add({ ...entry, userId });
    return true;
  } catch {
    return false;
  }
}

/** The signed-in person's taps that are still waiting, oldest first. Empty when storage fails. */
export async function waitingSubmits(): Promise<QueuedSubmit[]> {
  const userId = getCurrentUserId();
  if (userId === null) return [];
  return queueStore.list(userId).catch(() => []);
}

/**
 * Sends one saved tap to the Worker and says how it went. The same clientId goes out every time,
 * so a tap whose first answer was lost is recognised and not counted twice (spec 5.5).
 */
async function sendEntry(entry: QueuedSubmit): Promise<SendOutcome> {
  try {
    await api(
      'POST',
      `/api/me/chores/${entry.choreId}/submit`,
      {
        clientId: entry.clientId,
        comment: entry.comment ?? undefined,
        tierLabel: entry.tierLabel ?? undefined,
      },
      { timeoutMs: SUBMIT_TIMEOUT_MS },
    );
    return { kind: 'sent' };
  } catch (e) {
    if (e instanceof ApiError) return outcomeFromStatus(e.status, e.code);
    // No answer (still offline or timed out) or anything unexpected: keep the tap and try again later.
    return { kind: 'retry' };
  }
}

/**
 * Replays the signed-in person's saved taps in order. Called when the app opens, when the
 * connection comes back and after a sign-in. Tells the open screens when something was settled.
 */
export async function syncQueue(): Promise<void> {
  const userId = getCurrentUserId();
  if (userId === null) return;
  const epoch = getSessionEpoch();
  let result: FlushResult;
  try {
    result = await flushQueue(queueStore, userId, sendEntry);
  } catch {
    // Storage failed mid-replay. Nothing was lost: unsent taps are still saved.
    return;
  }
  // If the session changed while replaying, do not record refusals or notify the new screen.
  if (getSessionEpoch() !== epoch || getCurrentUserId() !== userId) return;
  if (result.signedOut) {
    clearRefusals();
    return;
  }
  if (result.sent.length === 0 && result.refused.length === 0) return;
  unreported.add(
    userId,
    result.refused.map((r) => refusedMessage(r.entry.title, r.code)),
  );
  listeners.forEach((l) => l());
}
