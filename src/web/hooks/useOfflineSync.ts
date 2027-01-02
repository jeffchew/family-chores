// Online/offline connection tracking, cached-read flag, and stale-tab refresh hook. Permanent.
//
// Why a hook: keeps `App.tsx` focused on the shell layout while centralizing the browser network
// listeners, visibility-based stale reload, and offline queue replay triggers (ADR 0023).
import { useEffect, useState } from 'react';
import { isServedFromCache, onServedFromCacheChange } from '../api';
import { isBusyEditing, STALE_AFTER_MS, triggerAppRefresh } from './useStaleRefresh';
import { syncQueue } from '../offline/offlineSync';

export function useOfflineSync(signedIn: boolean): { offline: boolean; fromCache: boolean } {
  const [offline, setOffline] = useState(() => !navigator.onLine);
  const [fromCache, setFromCache] = useState(isServedFromCache);

  // Follows the connection and where answers came from. When the connection returns, send any
  // taps saved while it was down and, if old answers are on screen, load fresh ones.
  useEffect(() => {
    const stopCache = onServedFromCacheChange(() => setFromCache(isServedFromCache()));
    const goOffline = () => setOffline(true);
    const goOnline = () => {
      setOffline(false);
      void syncQueue();
      if (isServedFromCache()) triggerAppRefresh();
    };
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);
    return () => {
      stopCache();
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
    };
  }, []);

  // Coming back to a tab that sat hidden for a while reloads the screen, so it does not show old
  // answers. Skipped while a dialog is open or someone is typing, so nothing they entered is lost.
  useEffect(() => {
    let hiddenAt: number | null = null;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      const wasHiddenFor = hiddenAt === null ? 0 : Date.now() - hiddenAt;
      hiddenAt = null;
      if (wasHiddenFor < STALE_AFTER_MS || !navigator.onLine || isBusyEditing()) return;
      void syncQueue();
      triggerAppRefresh();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // Once someone is signed in, send any taps left from an earlier visit.
  useEffect(() => {
    if (signedIn) void syncQueue();
  }, [signedIn]);

  return { offline, fromCache };
}
