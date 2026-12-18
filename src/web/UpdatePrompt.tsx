// The "new version available" toast. Permanent.
// Why it exists: the app is a PWA, so a service worker keeps the old build on the device until a new
// one takes over. With a silent update the owner and the kids kept seeing an old screen after a
// deploy. This asks the person instead: when a new build has been downloaded it shows a toast, and
// the Update button swaps to the new build and reloads the page (architecture section 7).
// Run by: App.tsx, which shows it on every screen, signed in or not.
// The service worker is registered here (vite.config.ts uses registerType 'prompt'). It is asked for
// a newer build every hour, and also whenever the app comes back to the foreground or the device
// goes back online. A phone freezes a backgrounded app's timers, so the hourly check alone never
// fired and the person had to kill the app to hear about a deploy.

import { useEffect, useState } from 'react';
import { ActionableNotification } from '@carbon/react';
import { useRegisterSW } from 'virtual:pwa-register/react';

// How often an open app asks for a newer build.
const CHECK_EVERY_MS = 60 * 60 * 1000;
// Checks closer together than this are skipped, so quickly switching apps does not hit the server.
const MIN_GAP_MS = 60 * 1000;

export function UpdatePrompt() {
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>(null);
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, reg) {
      if (reg) setRegistration(reg);
    },
  });

  useEffect(() => {
    if (!registration) return;
    // If the app opened online, register() already checked for an update; if it opened offline
    // from cache, leave lastCheck at 0 so coming online checks right away instead of waiting a minute.
    let lastCheck = navigator.onLine ? Date.now() : 0;
    let inFlight = false;

    const check = () => {
      if (!navigator.onLine || registration.installing || inFlight) return;
      if (Date.now() - lastCheck < MIN_GAP_MS) return;
      inFlight = true;
      // Only advance lastCheck on success so a failed check (e.g. flaky signal right after waking)
      // does not block the next foreground or online retry for a full minute.
      registration
        .update()
        .then(() => {
          lastCheck = Date.now();
        })
        .catch(() => {})
        .finally(() => {
          inFlight = false;
        });
    };

    const checkIfVisible = () => {
      if (document.visibilityState === 'visible') check();
    };

    const id = window.setInterval(checkIfVisible, CHECK_EVERY_MS);
    document.addEventListener('visibilitychange', checkIfVisible);
    window.addEventListener('online', check);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', checkIfVisible);
      window.removeEventListener('online', check);
    };
  }, [registration]);

  if (!needRefresh) return null;
  return (
    <ActionableNotification
      className="update-toast"
      // Inline layout: the Update button sits at the end of the row. The default (toast) layout
      // stacks a tall pill button under the text, which overlapped the close icon in a wide toast.
      inline
      kind="info"
      lowContrast
      role="status"
      title="A new version is ready."
      subtitle="Update to get the latest changes."
      actionButtonLabel="Update"
      // Switches to the new build and reloads. The old saved files are dropped by the new worker.
      onActionButtonClick={() => void updateServiceWorker(true)}
      onClose={() => {
        setNeedRefresh(false);
        return true;
      }}
    />
  );
}
