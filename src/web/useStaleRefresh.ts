import { useEffect, useRef } from 'react';

/** How long the app can sit hidden before coming back reloads it. */
export const STALE_AFTER_MS = 60_000;

/** How often a live screen reads again while it is on screen. */
export const POLL_MS = 45_000;

// Mounted screens subscribed to app-level refresh events (reconnect, tab resume, push).
const refreshListeners = new Set<() => void>();

/**
 * Notifies mounted screens to reload their data in place, preserving DOM, scroll position, and
 * local UI state (such as selected kid or open filters) instead of unmounting `<Content>`.
 */
export function triggerAppRefresh(): void {
  for (const listener of refreshListeners) listener();
}

/**
 * Subscribes a screen's reload callback to app-level refresh signals (coming back online from
 * cached answers, returning to a stale tab, or receiving a push notification).
 */
export function useAppRefresh(onRefresh: () => void): void {
  const latest = useRef(onRefresh);
  useEffect(() => {
    latest.current = onRefresh;
  }, [onRefresh]);

  useEffect(() => {
    const listener = () => latest.current();
    refreshListeners.add(listener);
    return () => {
      refreshListeners.delete(listener);
    };
  }, []);
}

/**
 * True while a dialog or side panel is open or someone is typing, so a refresh does not wipe what
 * they are doing. The chore and reward forms are side panels (ChorePanel, RewardPanel), and they
 * hold unsaved edits that a disruptive reload could overwrite.
 */
export function isBusyEditing(): boolean {
  if (document.querySelector('.cds--modal.is-visible')) return true;
  if (document.querySelector('.cds--side-panel--open')) return true;
  const el = document.activeElement;
  return (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  );
}

/**
 * Calls `onRefresh` every `POLL_MS` while the page is visible and online, and also whenever
 * `triggerAppRefresh()` fires. For screens where someone else's change matters soon (a parent
 * waiting on approvals, a kid waiting on a decision). `onRefresh` should reload without clearing
 * what is on screen.
 */
export function usePolling(onRefresh: () => void): void {
  const latest = useRef(onRefresh);
  useEffect(() => {
    latest.current = onRefresh;
  }, [onRefresh]);

  useAppRefresh(onRefresh);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) return;
      latest.current();
    }, POLL_MS);
    return () => window.clearInterval(id);
  }, []);
}
