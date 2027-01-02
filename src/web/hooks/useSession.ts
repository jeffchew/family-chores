// Session lifecycle hook for App.tsx: initial `/api/me` boot, `/api/health` check, sign-out with
// local cache cleanup (ADR 0023, ADR 0026), and instant demo persona switching (ADR 0037).
// Permanent.
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, isOutage, setCurrentUser, type DemoPersonaKey, type Me } from '../api';
import { setHouseholdTimeZone } from '../lib/format';
import { cleanupPushOnSignOut } from '../lib/push';
import { clearReads } from '../offline/offlineStore';
import { clearRefusals } from '../offline/offlineSync';
import type { ApiStatus } from '../views/settings/AppSettings';

// null = signed out, undefined = still finding out.
export type Session = Me | null | undefined;

/** Deletes Workbox private image caches (avatars & reward photos, vite.config.ts). */
async function clearAvatarCache(): Promise<void> {
  if (!('caches' in window)) return;
  try {
    await Promise.all([caches.delete('avatars'), caches.delete('reward-images')]);
  } catch {
    // Cache Storage can be blocked in private mode; nothing to wipe.
  }
}

/**
 * Wipes everything this device kept for the signed-in person: in-memory user/epoch/cache flag,
 * pending offline-queue refusals, native push registration, IndexedDB saved answers and cached
 * profile pictures (ADR 0023, ADR 0026). Called on sign-out and on a 401 boot so a shared
 * device never leaks one person's data to the next.
 */
export async function clearLocalSessionData(): Promise<void> {
  // Invalidate the session synchronously first so any in-flight GET or queue replay sees the new
  // epoch and cannot write stale data back into IndexedDB or flip `servedFromCache`.
  setCurrentUser(null);
  clearRefusals();
  await cleanupPushOnSignOut();
  await clearReads();
  await clearAvatarCache();
}

export function useSession(onResetNavigation: () => void) {
  const [me, setMe] = useState<Session>(undefined);
  const [status, setStatus] = useState<ApiStatus>('checking');
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const signingOut = useRef(false);
  const [switchingDemo, setSwitchingDemo] = useState(false);
  const [demoSwitchError, setDemoSwitchError] = useState<string | null>(null);
  const switchingDemoRef = useRef(false);

  // Records who is signed in, so saved answers are filed under them, then shows the app.
  function signedIn(person: Me) {
    if (person.timeZone) setHouseholdTimeZone(person.timeZone);
    setCurrentUser(person.id);
    setMe(person);
  }

  useEffect(() => {
    let cancelled = false;
    // A 401 means signed out. The sign-in screen is the safe default. With no signal, GET /api/me
    // is answered from the copy saved on this device, so a signed-in person still opens the app.
    api<Me>('GET', '/api/me')
      .then((person) => {
        if (!cancelled) signedIn(person);
      })
      .catch(async (e: unknown) => {
        if (cancelled) return;
        // A refusal means the session is gone, so saved answers and cached avatars belong to
        // nobody now. Finish wiping before showing sign-in so nothing leaks across accounts.
        if (e instanceof ApiError && e.status === 401) {
          await clearLocalSessionData();
          if (cancelled) return;
        }
        setMe(null);
      });
    fetch('/api/health')
      .then((res) => {
        if (!cancelled) setStatus(res.ok ? 'online' : 'offline');
      })
      .catch(() => {
        if (!cancelled) setStatus('offline');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Instant demo persona switch (ADR 0037). Swaps the session cookie on the server, wipes local
  // IndexedDB and image caches, resets shell navigation to Home, and loads the new persona.
  async function switchDemoUser(persona: DemoPersonaKey) {
    if (switchingDemoRef.current) return;
    switchingDemoRef.current = true;
    setSwitchingDemo(true);
    setDemoSwitchError(null);
    try {
      await api('POST', '/api/me/demo-switch', { persona });
      await clearLocalSessionData();
      const nextMe = await api<Me>('GET', '/api/me');
      setSignOutError(null);
      onResetNavigation();
      signedIn(nextMe);
    } catch (e: unknown) {
      setDemoSwitchError(
        !navigator.onLine || isOutage(e)
          ? 'You need a connection to switch demo users. Reconnect and try again.'
          : 'Something went wrong. Try again.',
      );
    } finally {
      switchingDemoRef.current = false;
      setSwitchingDemo(false);
    }
  }

  // Ends the session on the server, then shows sign-in. The screen only resets after the server
  // confirms (or returns 401 because the session already ended).
  async function signOut() {
    if (signingOut.current) return;
    signingOut.current = true;
    setSignOutError(null);
    try {
      try {
        await api('POST', '/api/me/logout');
      } catch (e: unknown) {
        if (!(e instanceof ApiError && e.status === 401)) {
          setSignOutError(
            !navigator.onLine || isOutage(e)
              ? 'You need a connection to sign out. Reconnect and try again.'
              : 'Something went wrong. Try again.',
          );
          return;
        }
      }
      await clearLocalSessionData();
      setSignOutError(null);
      onResetNavigation();
      setMe(null);
    } finally {
      signingOut.current = false;
    }
  }

  return {
    me,
    setMe,
    status,
    signOutError,
    setSignOutError,
    switchingDemo,
    demoSwitchError,
    setDemoSwitchError,
    signedIn,
    signOut,
    switchDemoUser,
  };
}
