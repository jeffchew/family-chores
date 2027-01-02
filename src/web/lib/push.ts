// Capacitor Android push notification bridge (ADR 0028). Permanent.
//
// Why this file talks directly to `window.Capacitor.Plugins.PushNotifications`: ADR 0024 keeps
// Capacitor out of the root package.json so the web build stays light and independent of native
// tooling. Capacitor injects `window.Capacitor` into the Android WebView even when loading the
// live site via `server.url`, so this module registers FCM tokens, creates the Android channel
// and reacts to notification taps without adding any npm dependency to the root app.
//
// In an ordinary browser (or an older APK built before @capacitor/push-notifications was added),
// `isNativePushAvailable()` returns false and every function quietly no-ops.
import { api } from '../api';

// Matches ANDROID_PUSH_CHANNEL_ID in src/worker/services/push.ts so FCM notifications use this channel.
const CHANNEL_ID = 'family_chores_default';

// Local device preference: defaults to enabled ('true'). Only set to 'false' when the person
// explicitly switches notifications off in My settings.
const PREF_KEY = 'family-chores-push-enabled';

type PermissionState = 'prompt' | 'prompt-with-rationale' | 'granted' | 'denied';

interface ListenerHandle {
  remove(): Promise<void>;
}

// Minimal typed surface of @capacitor/push-notifications injected by Capacitor's Android bridge.
interface CapacitorPushPlugin {
  checkPermissions(): Promise<{ receive: PermissionState }>;
  requestPermissions(): Promise<{ receive: PermissionState }>;
  register(): Promise<void>;
  unregister?(): Promise<void>;
  createChannel?(channel: {
    id: string;
    name: string;
    description?: string;
    importance: 1 | 2 | 3 | 4 | 5;
    vibration?: boolean;
  }): Promise<void>;
  removeAllDeliveredNotifications?(): Promise<void>;
  addListener(
    eventName: 'registration',
    listener: (token: { value: string }) => void,
  ): Promise<ListenerHandle> | ListenerHandle;
  addListener(
    eventName: 'registrationError',
    listener: (error: { error: string }) => void,
  ): Promise<ListenerHandle> | ListenerHandle;
  addListener(
    eventName: 'pushNotificationReceived',
    listener: (notification: unknown) => void,
  ): Promise<ListenerHandle> | ListenerHandle;
  addListener(
    eventName: 'pushNotificationActionPerformed',
    listener: (action: unknown) => void,
  ): Promise<ListenerHandle> | ListenerHandle;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  isPluginAvailable?: (name: string) => boolean;
  Plugins?: {
    PushNotifications?: CapacitorPushPlugin;
  };
}

// Current push notification status on this phone, shown by MySettings.tsx.
export type PushStatus = 'unsupported' | 'disabled' | 'denied' | 'enabling' | 'enabled' | 'error';

export interface PushSnapshot {
  status: PushStatus;
  error: string | null;
}

let snapshot: PushSnapshot = { status: 'unsupported', error: null };
let currentToken: string | null = null;
// Monotonic counter bumped on enable/disable/sign-out so stale in-flight calls cannot overwrite
// a newer preference change or status.
let prefEpoch = 0;
const subscribers = new Set<() => void>();

/** Returns the native PushNotifications plugin when running inside the Capacitor Android APK. */
function getPlugin(): CapacitorPushPlugin | null {
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (!cap?.isNativePlatform?.()) return null;
  if (cap.isPluginAvailable && !cap.isPluginAvailable('PushNotifications')) return null;
  return cap.Plugins?.PushNotifications ?? null;
}

/** True when running inside an APK that includes @capacitor/push-notifications. */
export function isNativePushAvailable(): boolean {
  return getPlugin() !== null;
}

/** Reads the device's on/off notification preference. Defaults to true (ask right after sign-in). */
function loadPushPreference(): boolean {
  try {
    return localStorage.getItem(PREF_KEY) !== 'false';
  } catch {
    return true;
  }
}

/** Saves the device's on/off notification preference. */
function savePushPreference(enabled: boolean): void {
  try {
    localStorage.setItem(PREF_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage blocks; the current session still respects the choice.
  }
}

/** Updates module status and notifies subscribed React components (MySettings). */
function setSnapshot(next: PushSnapshot): void {
  snapshot = next;
  for (const fn of subscribers) fn();
}

/** Returns the latest push status snapshot for UI display. */
export function getPushSnapshot(): PushSnapshot {
  return snapshot;
}

/** Subscribes to push status changes; returns an unsubscribe function. */
export function subscribePushSnapshot(listener: () => void): () => void {
  subscribers.add(listener);
  return () => subscribers.delete(listener);
}

/** Ensures the Android notification channel exists so alerts appear with sound and banner. */
async function ensureChannel(plugin: CapacitorPushPlugin): Promise<void> {
  if (!plugin.createChannel) return;
  try {
    await plugin.createChannel({
      id: CHANNEL_ID,
      name: 'Family Chores',
      description: 'Chore, reward, and money updates',
      // 4 = IMPORTANCE_HIGH (heads-up notification with sound on Android 8+).
      importance: 4,
      vibration: true,
    });
  } catch {
    // Non-fatal: Android falls back to the default channel if channel creation fails.
  }
}

/** Sends a freshly received FCM registration token to the Worker for the current session. */
async function uploadToken(token: string, expectedEpoch?: number): Promise<void> {
  currentToken = token;
  if (expectedEpoch !== undefined && expectedEpoch !== prefEpoch) return;
  // Allow upload when the user is actively turning notifications back on even before the
  // persisted preference flips to true (which only happens once the server accepts the token).
  if (!loadPushPreference() && snapshot.status !== 'enabling') return;
  const epoch = prefEpoch;
  try {
    await api('PUT', '/api/me/push-token', { token });
    if (epoch !== prefEpoch) return;
    savePushPreference(true);
    setSnapshot({ status: 'enabled', error: null });
  } catch {
    if (epoch !== prefEpoch) return;
    setSnapshot({ status: 'error', error: 'Could not save notification settings. Try again.' });
  }
}

/**
 * Checks/requests Android notification permission and registers with FCM if granted.
 * Called automatically when the APK opens after sign-in, and when toggled on in My settings.
 */
export async function enablePushNotifications(): Promise<void> {
  const plugin = getPlugin();
  if (!plugin) {
    setSnapshot({ status: 'unsupported', error: null });
    return;
  }
  const epoch = ++prefEpoch;
  setSnapshot({ status: 'enabling', error: null });
  try {
    let perm = await plugin.checkPermissions();
    if (epoch !== prefEpoch) return;
    if (perm.receive === 'prompt' || perm.receive === 'prompt-with-rationale') {
      perm = await plugin.requestPermissions();
      if (epoch !== prefEpoch) return;
    }
    if (perm.receive !== 'granted') {
      setSnapshot({ status: 'denied', error: null });
      return;
    }
    await ensureChannel(plugin);
    if (epoch !== prefEpoch) return;
    await plugin.register();
    if (epoch !== prefEpoch) return;
    // If FCM already handed us a token earlier in this session, make sure the server has it.
    if (currentToken) {
      await uploadToken(currentToken, epoch);
    }
  } catch {
    if (epoch !== prefEpoch) return;
    setSnapshot({ status: 'error', error: 'Could not turn on notifications. Try again.' });
  }
}

/**
 * Turns off push notifications on this device: deletes the session's token on the Worker,
 * remembers the preference once the server succeeds, and unregisters from FCM on Android.
 */
export async function disablePushNotifications(): Promise<void> {
  const plugin = getPlugin();
  if (!plugin) {
    setSnapshot({ status: 'unsupported', error: null });
    return;
  }
  const epoch = ++prefEpoch;
  try {
    await api('DELETE', '/api/me/push-token', currentToken ? { token: currentToken } : undefined);
    if (epoch !== prefEpoch) return;
    savePushPreference(false);
    currentToken = null;
    if (plugin.unregister) {
      await plugin.unregister().catch(() => {});
    }
    if (epoch !== prefEpoch) return;
    setSnapshot({ status: 'disabled', error: null });
  } catch {
    if (epoch !== prefEpoch) return;
    setSnapshot({ status: 'error', error: 'Could not turn off notifications. Try again.' });
  }
}

/**
 * Best-effort native cleanup during sign-out. The server-side /api/me/logout already deletes the
 * session's token in D1, so failures here never block signing out.
 */
export async function cleanupPushOnSignOut(): Promise<void> {
  prefEpoch += 1;
  currentToken = null;
  const plugin = getPlugin();
  if (!plugin) return;
  try {
    if (plugin.unregister) await plugin.unregister();
  } catch {
    // Ignore: the server session is already revoked.
  }
}

/**
 * Starts the native push listeners for a signed-in person and immediately prompts/registers
 * unless they switched notifications off in My settings (ADR 0028).
 *
 * @returns A cleanup function that detaches all native listeners on unmount or sign-out.
 */
export function startPushSession(callbacks: {
  onReceived: () => void;
  onTapped: () => void;
}): () => void {
  const plugin = getPlugin();
  if (!plugin) {
    setSnapshot({ status: 'unsupported', error: null });
    return () => {};
  }

  let active = true;
  const handles: ListenerHandle[] = [];

  async function attach() {
    if (!plugin) return;
    const created: ListenerHandle[] = [];
    try {
      created.push(
        await Promise.resolve(
          plugin.addListener('registration', (token) => {
            if (!active || !token?.value) return;
            void uploadToken(token.value);
          }),
        ),
      );
      created.push(
        await Promise.resolve(
          plugin.addListener('registrationError', () => {
            if (!active) return;
            setSnapshot({
              status: 'error',
              error: 'Could not connect to notifications on this phone.',
            });
          }),
        ),
      );
      created.push(
        await Promise.resolve(
          plugin.addListener('pushNotificationReceived', () => {
            if (!active) return;
            callbacks.onReceived();
          }),
        ),
      );
      created.push(
        await Promise.resolve(
          plugin.addListener('pushNotificationActionPerformed', () => {
            if (!active) return;
            if (plugin.removeAllDeliveredNotifications) {
              void plugin.removeAllDeliveredNotifications().catch(() => {});
            }
            callbacks.onTapped();
          }),
        ),
      );
      if (!active) {
        await Promise.all(created.map((h) => h.remove().catch(() => {})));
        return;
      }
      handles.push(...created);
    } catch (err) {
      await Promise.all(created.map((h) => h.remove().catch(() => {})));
      throw err;
    }

    if (loadPushPreference()) {
      await enablePushNotifications();
    } else {
      setSnapshot({ status: 'disabled', error: null });
    }
  }

  void attach().catch(() => {
    if (!active) return;
    setSnapshot({
      status: 'error',
      error: 'Could not connect to notifications on this phone.',
    });
  });

  return () => {
    active = false;
    for (const h of handles) {
      void h.remove().catch(() => {});
    }
    handles.length = 0;
  };
}
