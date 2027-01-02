// Tests for push.ts, the Android notification bridge (ADR 0028). Capacitor is faked on `window`
// the way the APK injects it, and only the network is faked. The module keeps its state at module
// level, so every test loads a fresh copy.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.hoisted(() => vi.fn());

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  api: apiMock,
}));

type Listener = (arg?: unknown) => void;

interface FakePlugin {
  checkPermissions: ReturnType<typeof vi.fn>;
  requestPermissions: ReturnType<typeof vi.fn>;
  register: ReturnType<typeof vi.fn>;
  unregister: ReturnType<typeof vi.fn>;
  createChannel: ReturnType<typeof vi.fn>;
  removeAllDeliveredNotifications: ReturnType<typeof vi.fn>;
  addListener: ReturnType<typeof vi.fn>;
  /** Fires the listener the app attached for this event, as the native side would. */
  fire: (event: string, arg?: unknown) => void;
  handles: { remove: ReturnType<typeof vi.fn> }[];
  /** What addListener does by default: remember the listener and hand back a handle. */
  attach: (event: string, fn: Listener) => Promise<{ remove: ReturnType<typeof vi.fn> }>;
}

function makePlugin(over: Partial<FakePlugin> = {}): FakePlugin {
  const listeners = new Map<string, Listener>();
  const handles: FakePlugin['handles'] = [];
  const attach: FakePlugin['attach'] = async (event, fn) => {
    listeners.set(event, fn);
    const handle = { remove: vi.fn().mockResolvedValue(undefined) };
    handles.push(handle);
    return handle;
  };
  const plugin: FakePlugin = {
    checkPermissions: vi.fn().mockResolvedValue({ receive: 'granted' }),
    requestPermissions: vi.fn().mockResolvedValue({ receive: 'granted' }),
    register: vi.fn().mockResolvedValue(undefined),
    unregister: vi.fn().mockResolvedValue(undefined),
    createChannel: vi.fn().mockResolvedValue(undefined),
    removeAllDeliveredNotifications: vi.fn().mockResolvedValue(undefined),
    addListener: vi.fn(attach),
    attach,
    fire: (event, arg) => listeners.get(event)?.(arg),
    handles,
    ...over,
  };
  return plugin;
}

function installCapacitor(plugin: FakePlugin | undefined, extra: Record<string, unknown> = {}) {
  (window as unknown as { Capacitor?: unknown }).Capacitor = {
    isNativePlatform: () => true,
    isPluginAvailable: () => true,
    Plugins: { PushNotifications: plugin },
    ...extra,
  };
}

async function load() {
  vi.resetModules();
  return await import('../../../src/web/lib/push');
}

const PREF = 'family-chores-push-enabled';
const settle = () => new Promise((r) => setTimeout(r, 0));
const calls = (method: string) => apiMock.mock.calls.filter((c) => c[0] === method);

beforeEach(() => {
  apiMock.mockReset();
  apiMock.mockResolvedValue({ ok: true });
  localStorage.clear();
  delete (window as unknown as { Capacitor?: unknown }).Capacitor;
});

describe('push: outside the Android app', () => {
  it('is unsupported in a plain browser, and every call does nothing', async () => {
    const push = await load();
    expect(push.isNativePushAvailable()).toBe(false);
    const stop = push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    expect(push.getPushSnapshot()).toEqual({ status: 'unsupported', error: null });
    await push.enablePushNotifications();
    await push.disablePushNotifications();
    await push.cleanupPushOnSignOut();
    stop();
    expect(push.getPushSnapshot().status).toBe('unsupported');
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('is unsupported on a native platform that is not Android with the plugin', async () => {
    installCapacitor(makePlugin(), { isNativePlatform: () => false });
    const push = await load();
    expect(push.isNativePushAvailable()).toBe(false);
  });

  it('is unsupported in an app built before the plugin was added', async () => {
    installCapacitor(makePlugin(), { isPluginAvailable: () => false });
    expect((await load()).isNativePushAvailable()).toBe(false);
    installCapacitor(undefined);
    expect((await load()).isNativePushAvailable()).toBe(false);
  });

  it('works when Capacitor does not say which plugins exist', async () => {
    installCapacitor(makePlugin(), { isPluginAvailable: undefined });
    expect((await load()).isNativePushAvailable()).toBe(true);
  });
});

describe('push: starting a session', () => {
  it('asks for permission if needed, sets up the channel, registers and uploads the token', async () => {
    const plugin = makePlugin({
      checkPermissions: vi.fn().mockResolvedValue({ receive: 'prompt' }),
    });
    installCapacitor(plugin);
    const push = await load();
    push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    await vi.waitFor(() => expect(plugin.register).toHaveBeenCalledTimes(1));
    expect(plugin.requestPermissions).toHaveBeenCalledTimes(1);
    expect(plugin.createChannel).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'family_chores_default', importance: 4 }),
    );

    plugin.fire('registration', { value: 'tok-1' });
    await vi.waitFor(() => expect(push.getPushSnapshot().status).toBe('enabled'));
    expect(apiMock).toHaveBeenCalledWith('PUT', '/api/me/push-token', { token: 'tok-1' });
    expect(localStorage.getItem(PREF)).toBe('true');
  });

  it('does not ask again when permission is already granted', async () => {
    const plugin = makePlugin();
    installCapacitor(plugin);
    const push = await load();
    push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    await vi.waitFor(() => expect(plugin.register).toHaveBeenCalled());
    expect(plugin.requestPermissions).not.toHaveBeenCalled();
  });

  it('also asks when the system wants to explain first', async () => {
    const plugin = makePlugin({
      checkPermissions: vi.fn().mockResolvedValue({ receive: 'prompt-with-rationale' }),
    });
    installCapacitor(plugin);
    const push = await load();
    push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    await vi.waitFor(() => expect(plugin.requestPermissions).toHaveBeenCalledTimes(1));
  });

  it('reports "denied" and does not register when the person says no', async () => {
    const plugin = makePlugin({
      checkPermissions: vi.fn().mockResolvedValue({ receive: 'prompt' }),
      requestPermissions: vi.fn().mockResolvedValue({ receive: 'denied' }),
    });
    installCapacitor(plugin);
    const push = await load();
    push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    await vi.waitFor(() => expect(push.getPushSnapshot().status).toBe('denied'));
    expect(plugin.register).not.toHaveBeenCalled();
    expect(plugin.createChannel).not.toHaveBeenCalled();
  });

  it('reports "denied" without asking when permission was refused earlier', async () => {
    const plugin = makePlugin({
      checkPermissions: vi.fn().mockResolvedValue({ receive: 'denied' }),
    });
    installCapacitor(plugin);
    const push = await load();
    push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    await vi.waitFor(() => expect(push.getPushSnapshot().status).toBe('denied'));
    expect(plugin.requestPermissions).not.toHaveBeenCalled();
  });

  it('stays "disabled" and asks for nothing when the person turned notifications off', async () => {
    localStorage.setItem(PREF, 'false');
    const plugin = makePlugin();
    installCapacitor(plugin);
    const push = await load();
    push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    await vi.waitFor(() => expect(push.getPushSnapshot().status).toBe('disabled'));
    expect(plugin.checkPermissions).not.toHaveBeenCalled();
    expect(plugin.register).not.toHaveBeenCalled();
    // A token that arrives anyway is not sent to the server.
    plugin.fire('registration', { value: 'tok-late' });
    await settle();
    expect(calls('PUT')).toHaveLength(0);
  });

  it('still works when the channel cannot be created', async () => {
    const plugin = makePlugin({ createChannel: vi.fn().mockRejectedValue(new Error('no')) });
    installCapacitor(plugin);
    const push = await load();
    push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    await vi.waitFor(() => expect(plugin.register).toHaveBeenCalledTimes(1));
  });

  it('works on a plugin with no channel support', async () => {
    const plugin = makePlugin({ createChannel: undefined });
    installCapacitor(plugin);
    const push = await load();
    push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    await vi.waitFor(() => expect(plugin.register).toHaveBeenCalledTimes(1));
  });

  it('reports an error, and a retry message, when the permission check itself fails', async () => {
    const plugin = makePlugin({
      checkPermissions: vi.fn().mockRejectedValue(new Error('boom')),
    });
    installCapacitor(plugin);
    const push = await load();
    push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    await vi.waitFor(() => expect(push.getPushSnapshot().status).toBe('error'));
    expect(push.getPushSnapshot().error).toMatch(/turn on notifications/);
  });

  it('reports an error when registering fails', async () => {
    const plugin = makePlugin({ register: vi.fn().mockRejectedValue(new Error('no fcm')) });
    installCapacitor(plugin);
    const push = await load();
    push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    await vi.waitFor(() => expect(push.getPushSnapshot().status).toBe('error'));
  });
});

describe('push: the token', () => {
  it('ignores a registration with no token', async () => {
    const plugin = makePlugin();
    installCapacitor(plugin);
    const push = await load();
    push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    await vi.waitFor(() => expect(plugin.register).toHaveBeenCalled());
    plugin.fire('registration', { value: '' });
    plugin.fire('registration', undefined);
    await settle();
    expect(calls('PUT')).toHaveLength(0);
  });

  it('reports an error and does not remember "on" when the server does not accept the token', async () => {
    const plugin = makePlugin();
    installCapacitor(plugin);
    apiMock.mockRejectedValue(new Error('500'));
    const push = await load();
    push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    await vi.waitFor(() => expect(plugin.register).toHaveBeenCalled());
    plugin.fire('registration', { value: 'tok-1' });
    await vi.waitFor(() => expect(push.getPushSnapshot().status).toBe('error'));
    expect(push.getPushSnapshot().error).toMatch(/save notification settings/);
    expect(localStorage.getItem(PREF)).toBeNull();
  });

  it('sends a token that arrived while registering once registering is done', async () => {
    const plugin = makePlugin();
    plugin.register.mockImplementation(async () => plugin.fire('registration', { value: 'tok-2' }));
    installCapacitor(plugin);
    const push = await load();
    push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    await vi.waitFor(() => expect(push.getPushSnapshot().status).toBe('enabled'));
    expect(calls('PUT').every((c) => (c[2] as { token: string }).token === 'tok-2')).toBe(true);
    expect(calls('PUT').length).toBeGreaterThan(0);
  });

  it('does not let a slow upload from before sign-out mark the next person as enabled', async () => {
    const plugin = makePlugin();
    installCapacitor(plugin);
    let finish: () => void = () => {};
    apiMock.mockImplementation(() => new Promise((r) => (finish = () => r({ ok: true }))));
    const push = await load();
    push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    await vi.waitFor(() => expect(plugin.register).toHaveBeenCalled());
    plugin.fire('registration', { value: 'tok-old' });
    await vi.waitFor(() => expect(calls('PUT')).toHaveLength(1));
    await push.cleanupPushOnSignOut();
    finish();
    await settle();
    expect(push.getPushSnapshot().status).not.toBe('enabled');
    expect(localStorage.getItem(PREF)).toBeNull();
  });
});

describe('push: events from the phone', () => {
  const start = async (plugin: FakePlugin) => {
    installCapacitor(plugin);
    const push = await load();
    const onReceived = vi.fn();
    const onTapped = vi.fn();
    const stop = push.startPushSession({ onReceived, onTapped });
    await vi.waitFor(() => expect(plugin.addListener).toHaveBeenCalledTimes(4));
    return { push, onReceived, onTapped, stop };
  };

  it('reports an alert that arrives while the app is open', async () => {
    const plugin = makePlugin();
    const { onReceived, onTapped } = await start(plugin);
    plugin.fire('pushNotificationReceived', {});
    expect(onReceived).toHaveBeenCalledTimes(1);
    expect(onTapped).not.toHaveBeenCalled();
  });

  it('reports a tap, and clears the delivered alerts from the tray', async () => {
    const plugin = makePlugin();
    const { onReceived, onTapped } = await start(plugin);
    plugin.fire('pushNotificationActionPerformed', {});
    expect(onTapped).toHaveBeenCalledTimes(1);
    expect(plugin.removeAllDeliveredNotifications).toHaveBeenCalledTimes(1);
    expect(onReceived).not.toHaveBeenCalled();
  });

  it('still reports a tap when the tray cannot be cleared, or the plugin cannot do it', async () => {
    const plugin = makePlugin({
      removeAllDeliveredNotifications: vi.fn().mockRejectedValue(new Error('no')),
    });
    const first = await start(plugin);
    plugin.fire('pushNotificationActionPerformed', {});
    await settle();
    expect(first.onTapped).toHaveBeenCalledTimes(1);

    const bare = makePlugin({ removeAllDeliveredNotifications: undefined });
    const second = await start(bare);
    bare.fire('pushNotificationActionPerformed', {});
    expect(second.onTapped).toHaveBeenCalledTimes(1);
  });

  it('reports a registration error from the phone', async () => {
    const plugin = makePlugin();
    const { push } = await start(plugin);
    plugin.fire('registrationError', { error: 'SERVICE_NOT_AVAILABLE' });
    expect(push.getPushSnapshot()).toEqual({
      status: 'error',
      error: 'Could not connect to notifications on this phone.',
    });
  });

  it('stops listening, and ignores late events, once the session ends', async () => {
    const plugin = makePlugin();
    const { push, onReceived, onTapped, stop } = await start(plugin);
    await vi.waitFor(() => expect(plugin.register).toHaveBeenCalled());
    stop();
    expect(plugin.handles).toHaveLength(4);
    for (const h of plugin.handles) expect(h.remove).toHaveBeenCalledTimes(1);
    plugin.fire('pushNotificationReceived', {});
    plugin.fire('pushNotificationActionPerformed', {});
    plugin.fire('registrationError', {});
    plugin.fire('registration', { value: 'tok-late' });
    await settle();
    expect(onReceived).not.toHaveBeenCalled();
    expect(onTapped).not.toHaveBeenCalled();
    expect(calls('PUT')).toHaveLength(0);
    expect(push.getPushSnapshot().status).not.toBe('error');
  });

  it('removes listeners it attached when the session ended before they were all in place', async () => {
    const plugin = makePlugin();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    plugin.addListener.mockImplementation(async (event: string, fn: Listener) => {
      await gate;
      return plugin.attach(event, fn);
    });
    installCapacitor(plugin);
    const push = await load();
    const stop = push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    stop();
    release();
    await vi.waitFor(() => expect(plugin.handles).toHaveLength(4));
    await settle();
    for (const h of plugin.handles) expect(h.remove).toHaveBeenCalledTimes(1);
    expect(plugin.register).not.toHaveBeenCalled();
  });

  it('reports an error, and removes what it attached, when a listener cannot be added', async () => {
    const plugin = makePlugin();
    plugin.addListener.mockImplementation(async (event: string, fn: Listener) => {
      if (event === 'pushNotificationReceived') throw new Error('no bridge');
      return plugin.attach(event, fn);
    });
    installCapacitor(plugin);
    const push = await load();
    push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    await vi.waitFor(() => expect(push.getPushSnapshot().status).toBe('error'));
    expect(plugin.handles).toHaveLength(2);
    for (const h of plugin.handles) expect(h.remove).toHaveBeenCalled();
    expect(plugin.register).not.toHaveBeenCalled();
  });

  it('takes a listener handle that is returned directly, not as a promise', async () => {
    const plugin = makePlugin();
    const handle = { remove: vi.fn().mockResolvedValue(undefined) };
    plugin.addListener.mockImplementation(() => handle);
    installCapacitor(plugin);
    const push = await load();
    const stop = push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    await vi.waitFor(() => expect(plugin.register).toHaveBeenCalled());
    stop();
    expect(handle.remove).toHaveBeenCalledTimes(4);
  });
});

describe('push: the switch in My settings', () => {
  const startAndRegister = async (plugin: FakePlugin) => {
    installCapacitor(plugin);
    const push = await load();
    push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    await vi.waitFor(() => expect(plugin.register).toHaveBeenCalled());
    plugin.fire('registration', { value: 'tok-1' });
    await vi.waitFor(() => expect(push.getPushSnapshot().status).toBe('enabled'));
    return push;
  };

  it('turns off: deletes this phone\u2019s token on the server first, then remembers and unregisters', async () => {
    const plugin = makePlugin();
    const push = await startAndRegister(plugin);
    await push.disablePushNotifications();
    expect(apiMock).toHaveBeenCalledWith('DELETE', '/api/me/push-token', { token: 'tok-1' });
    expect(localStorage.getItem(PREF)).toBe('false');
    expect(plugin.unregister).toHaveBeenCalledTimes(1);
    expect(push.getPushSnapshot()).toEqual({ status: 'disabled', error: null });
  });

  it('turns off with no token body when the phone never got one', async () => {
    const plugin = makePlugin();
    installCapacitor(plugin);
    const push = await load();
    await push.disablePushNotifications();
    expect(apiMock).toHaveBeenCalledWith('DELETE', '/api/me/push-token', undefined);
    expect(push.getPushSnapshot().status).toBe('disabled');
  });

  it('stays on, and says so, when the server cannot delete the token', async () => {
    const plugin = makePlugin();
    const push = await startAndRegister(plugin);
    apiMock.mockRejectedValueOnce(new Error('offline'));
    await push.disablePushNotifications();
    expect(push.getPushSnapshot().status).toBe('error');
    expect(push.getPushSnapshot().error).toMatch(/turn off notifications/);
    expect(localStorage.getItem(PREF)).toBe('true');
    expect(plugin.unregister).not.toHaveBeenCalled();
  });

  it('is off even when unregistering from the phone fails', async () => {
    const plugin = makePlugin();
    const push = await startAndRegister(plugin);
    plugin.unregister.mockRejectedValue(new Error('no'));
    await push.disablePushNotifications();
    expect(push.getPushSnapshot().status).toBe('disabled');
    expect(localStorage.getItem(PREF)).toBe('false');
  });

  it('is off on a plugin that cannot unregister', async () => {
    const plugin = makePlugin({ unregister: undefined });
    const push = await startAndRegister(plugin);
    await push.disablePushNotifications();
    expect(push.getPushSnapshot().status).toBe('disabled');
  });

  it('turns back on after being off: the new token is sent even before "on" is remembered', async () => {
    localStorage.setItem(PREF, 'false');
    const plugin = makePlugin();
    installCapacitor(plugin);
    const push = await load();
    push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    await vi.waitFor(() => expect(push.getPushSnapshot().status).toBe('disabled'));

    plugin.register.mockImplementation(async () => plugin.fire('registration', { value: 'tok-3' }));
    await push.enablePushNotifications();
    await vi.waitFor(() => expect(push.getPushSnapshot().status).toBe('enabled'));
    expect(apiMock).toHaveBeenCalledWith('PUT', '/api/me/push-token', { token: 'tok-3' });
    expect(localStorage.getItem(PREF)).toBe('true');
  });

  it('shows "enabling" while it works', async () => {
    const plugin = makePlugin();
    installCapacitor(plugin);
    let release: (v: { receive: string }) => void = () => {};
    plugin.checkPermissions.mockReturnValue(new Promise((r) => (release = r)));
    const push = await load();
    const pending = push.enablePushNotifications();
    expect(push.getPushSnapshot().status).toBe('enabling');
    release({ receive: 'granted' });
    await pending;
  });

  it('lets only the latest of two overlapping attempts finish', async () => {
    const plugin = makePlugin();
    installCapacitor(plugin);
    let releaseFirst: (v: { receive: string }) => void = () => {};
    plugin.checkPermissions
      .mockReturnValueOnce(new Promise((r) => (releaseFirst = r)))
      .mockResolvedValue({ receive: 'granted' });
    const push = await load();
    const first = push.enablePushNotifications();
    await push.enablePushNotifications();
    releaseFirst({ receive: 'granted' });
    await first;
    expect(plugin.register).toHaveBeenCalledTimes(1);
  });

  it('does not let a late "enable" overwrite a later "disable"', async () => {
    const plugin = makePlugin();
    installCapacitor(plugin);
    let releaseCheck: (v: { receive: string }) => void = () => {};
    plugin.checkPermissions.mockReturnValue(new Promise((r) => (releaseCheck = r)));
    const push = await load();
    const enabling = push.enablePushNotifications();
    await push.disablePushNotifications();
    releaseCheck({ receive: 'granted' });
    await enabling;
    expect(push.getPushSnapshot().status).toBe('disabled');
    expect(plugin.register).not.toHaveBeenCalled();
  });
});

describe('push: sign-out on a shared phone', () => {
  it('unregisters from the phone and forgets the token, so the next person never sends it', async () => {
    const plugin = makePlugin();
    installCapacitor(plugin);
    const push = await load();
    const stop = push.startPushSession({ onReceived: vi.fn(), onTapped: vi.fn() });
    await vi.waitFor(() => expect(plugin.register).toHaveBeenCalled());
    plugin.fire('registration', { value: 'tok-first-person' });
    await vi.waitFor(() => expect(push.getPushSnapshot().status).toBe('enabled'));

    stop();
    await push.cleanupPushOnSignOut();
    expect(plugin.unregister).toHaveBeenCalledTimes(1);

    apiMock.mockClear();
    await push.enablePushNotifications();
    expect(plugin.register).toHaveBeenCalledTimes(2);
    expect(calls('PUT')).toHaveLength(0);
  });

  it('never blocks sign-out, even when the phone refuses to unregister', async () => {
    const plugin = makePlugin({ unregister: vi.fn().mockRejectedValue(new Error('no')) });
    installCapacitor(plugin);
    const push = await load();
    await expect(push.cleanupPushOnSignOut()).resolves.toBeUndefined();
  });

  it('is fine on a plugin that cannot unregister', async () => {
    installCapacitor(makePlugin({ unregister: undefined }));
    const push = await load();
    await expect(push.cleanupPushOnSignOut()).resolves.toBeUndefined();
  });
});

describe('push: watching the status', () => {
  it('tells subscribers when the status changes, and stops after they unsubscribe', async () => {
    installCapacitor(makePlugin());
    const push = await load();
    const seen: string[] = [];
    const off = push.subscribePushSnapshot(() => seen.push(push.getPushSnapshot().status));
    await push.disablePushNotifications();
    expect(seen).toEqual(['disabled']);
    off();
    await push.enablePushNotifications();
    expect(seen).toEqual(['disabled']);
  });
});
