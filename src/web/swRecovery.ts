// Service worker update recovery helpers. Permanent.
//
// Why this exists: if an older build is still open when a newer deploy replaces hashed lazy chunks
// on Cloudflare, a plain `location.reload()` can reload straight back into the same old service
// worker unless any waiting worker is told to take over first. These helpers nudge the service
// worker to update/activate before reloading so error boundaries can recover in one tap.

const SW_SETTLE_TIMEOUT_MS = 1500;

let reloadInProgress = false;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function waitForWaiting(worker: ServiceWorker, timeoutMs: number): Promise<ServiceWorker | null> {
  if (worker.state === 'installed') return Promise.resolve(worker);
  if (worker.state === 'redundant' || worker.state === 'activated') return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: ServiceWorker | null) => {
      if (settled) return;
      settled = true;
      worker.removeEventListener('statechange', onStateChange);
      window.clearTimeout(timer);
      resolve(result);
    };
    const onStateChange = () => {
      if (worker.state === 'installed') finish(worker);
      else if (worker.state === 'redundant' || worker.state === 'activated') finish(null);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    worker.addEventListener('statechange', onStateChange);
  });
}

function activateWaiting(waiting: ServiceWorker, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      navigator.serviceWorker.removeEventListener('controllerchange', finish);
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(finish, timeoutMs);
    navigator.serviceWorker.addEventListener('controllerchange', finish);
    waiting.postMessage({ type: 'SKIP_WAITING' });
  });
}

/**
 * Best-effort background check for a newer service worker. Called when an error boundary catches a
 * failure so a newly deployed worker starts downloading before the person taps Reload.
 */
export async function checkForWaitingUpdate(): Promise<void> {
  if (!('serviceWorker' in navigator) || !navigator.onLine) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg || reg.waiting || reg.installing) return;
    await reg.update();
  } catch {
    // Offline or blocked service worker; nothing to do.
  }
}

/**
 * Activates any waiting (or newly discovered) service worker and reloads the page.
 * Always falls back to a normal reload within a short timeout so the button never hangs.
 */
export async function reloadWithLatestBuild(): Promise<void> {
  if (reloadInProgress) return;
  reloadInProgress = true;
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) {
        let waiting = reg.waiting;
        if (!waiting && navigator.onLine) {
          if (!reg.installing) {
            await Promise.race([reg.update().catch(() => {}), wait(SW_SETTLE_TIMEOUT_MS)]);
          }
          waiting = reg.waiting;
          if (!waiting && reg.installing) {
            waiting = await waitForWaiting(reg.installing, SW_SETTLE_TIMEOUT_MS);
          }
        }
        if (waiting) {
          await activateWaiting(waiting, SW_SETTLE_TIMEOUT_MS);
        }
      }
    }
  } catch {
    // Fall through to reload even if service worker APIs fail.
  }
  window.location.reload();
}
