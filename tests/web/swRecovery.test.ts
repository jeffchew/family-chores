// Tests for the service worker update recovery in src/web/swRecovery.ts. Permanent.
//
// Why: after a deploy, an old tab can fail to load a lazy chunk that no longer exists. The error
// screen's Reload button has to get the new service worker running before it reloads, or the page
// comes straight back to the same old build. It must also never hang: whatever the service worker
// does (or fails to do) the page reloads within a short time.
//
// How: the module runs in workerd with `window`, `navigator` and the service worker objects
// replaced by fakes, and fake timers for the settle limit. The module keeps a "reload already in
// progress" flag, so every test loads a fresh copy.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type SwModule = typeof import('../../src/web/offline/swRecovery');

const SETTLE_MS = 1500;

type WorkerState = 'installing' | 'installed' | 'activating' | 'activated' | 'redundant';

class FakeWorker extends EventTarget {
  postMessage = vi.fn();
  constructor(public state: WorkerState) {
    super();
  }
  moveTo(state: WorkerState): void {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}

interface FakeRegistration {
  waiting: FakeWorker | null;
  installing: FakeWorker | null;
  update: ReturnType<typeof vi.fn>;
}

let reload: ReturnType<typeof vi.fn>;
let container: EventTarget;
let registration: FakeRegistration | undefined;
let getRegistration: ReturnType<typeof vi.fn>;
let online: boolean;

function makeRegistration(overrides: Partial<FakeRegistration> = {}): FakeRegistration {
  return { waiting: null, installing: null, update: vi.fn(() => Promise.resolve()), ...overrides };
}

/** Installs the fake browser. Pass `false` for a browser with no service workers. */
function stubBrowser(serviceWorker = true): void {
  reload = vi.fn();
  container = new EventTarget();
  getRegistration = vi.fn(() => Promise.resolve(registration));
  vi.stubGlobal('window', {
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    location: { reload },
  });
  vi.stubGlobal('navigator', {
    get onLine() {
      return online;
    },
    ...(serviceWorker
      ? {
          serviceWorker: {
            getRegistration,
            addEventListener: container.addEventListener.bind(container),
            removeEventListener: container.removeEventListener.bind(container),
          },
        }
      : {}),
  });
}

async function loadModule(): Promise<SwModule> {
  vi.resetModules();
  return import('../../src/web/offline/swRecovery');
}

beforeEach(() => {
  vi.useFakeTimers();
  online = true;
  registration = undefined;
  stubBrowser();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('checkForWaitingUpdate', () => {
  it('does nothing in a browser with no service workers', async () => {
    stubBrowser(false);
    const { checkForWaitingUpdate } = await loadModule();
    await checkForWaitingUpdate();
    expect(getRegistration).not.toHaveBeenCalled();
  });

  it('does nothing while offline', async () => {
    online = false;
    registration = makeRegistration();
    const { checkForWaitingUpdate } = await loadModule();
    await checkForWaitingUpdate();
    expect(getRegistration).not.toHaveBeenCalled();
    expect(registration.update).not.toHaveBeenCalled();
  });

  it('asks the browser to look for a new service worker', async () => {
    registration = makeRegistration();
    const { checkForWaitingUpdate } = await loadModule();
    await checkForWaitingUpdate();
    expect(registration.update).toHaveBeenCalledTimes(1);
  });

  it('does nothing when no service worker is registered', async () => {
    const { checkForWaitingUpdate } = await loadModule();
    await expect(checkForWaitingUpdate()).resolves.toBeUndefined();
  });

  it.each([
    ['one is already waiting', { waiting: new FakeWorker('installed') }],
    ['one is already installing', { installing: new FakeWorker('installing') }],
  ])('does not check again when %s', async (_name, overrides) => {
    registration = makeRegistration(overrides);
    const { checkForWaitingUpdate } = await loadModule();
    await checkForWaitingUpdate();
    expect(registration.update).not.toHaveBeenCalled();
  });

  it('swallows a failed check', async () => {
    registration = makeRegistration({ update: vi.fn(() => Promise.reject(new Error('offline'))) });
    const { checkForWaitingUpdate } = await loadModule();
    await expect(checkForWaitingUpdate()).resolves.toBeUndefined();

    getRegistration.mockRejectedValueOnce(new Error('blocked'));
    await expect(checkForWaitingUpdate()).resolves.toBeUndefined();
  });
});

describe('reloadWithLatestBuild', () => {
  it('reloads straight away when the browser has no service workers', async () => {
    stubBrowser(false);
    const { reloadWithLatestBuild } = await loadModule();
    await reloadWithLatestBuild();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads when no service worker is registered', async () => {
    const { reloadWithLatestBuild } = await loadModule();
    await reloadWithLatestBuild();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads even when the service worker APIs throw', async () => {
    getRegistration.mockRejectedValueOnce(new Error('blocked'));
    const { reloadWithLatestBuild } = await loadModule();
    await reloadWithLatestBuild();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('tells a waiting worker to take over, and reloads once it has', async () => {
    const waiting = new FakeWorker('installed');
    registration = makeRegistration({ waiting });
    const { reloadWithLatestBuild } = await loadModule();

    const done = reloadWithLatestBuild();
    await vi.advanceTimersByTimeAsync(0);
    expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(reload).not.toHaveBeenCalled();

    container.dispatchEvent(new Event('controllerchange'));
    await done;
    expect(reload).toHaveBeenCalledTimes(1);
    expect(registration.update).not.toHaveBeenCalled();
  });

  it('reloads anyway when the waiting worker never takes over', async () => {
    registration = makeRegistration({ waiting: new FakeWorker('installed') });
    const { reloadWithLatestBuild } = await loadModule();
    const done = reloadWithLatestBuild();
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('looks for an update first when nothing is waiting, then activates what it finds', async () => {
    const found = new FakeWorker('installed');
    registration = makeRegistration();
    registration.update.mockImplementation(() => {
      if (registration) registration.waiting = found;
      return Promise.resolve();
    });
    const { reloadWithLatestBuild } = await loadModule();
    const done = reloadWithLatestBuild();
    await vi.advanceTimersByTimeAsync(0);
    expect(found.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    container.dispatchEvent(new Event('controllerchange'));
    await done;
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not wait longer than the limit for a slow update check', async () => {
    registration = makeRegistration({ update: vi.fn(() => new Promise<void>(() => {})) });
    const { reloadWithLatestBuild } = await loadModule();
    const done = reloadWithLatestBuild();
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    await done;
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('carries on when the update check fails', async () => {
    registration = makeRegistration({ update: vi.fn(() => Promise.reject(new Error('offline'))) });
    const { reloadWithLatestBuild } = await loadModule();
    await reloadWithLatestBuild();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('skips the update check while offline', async () => {
    online = false;
    registration = makeRegistration();
    const { reloadWithLatestBuild } = await loadModule();
    await reloadWithLatestBuild();
    expect(registration.update).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('waits for a worker that is still installing, then activates it', async () => {
    const installing = new FakeWorker('installing');
    registration = makeRegistration({ installing });
    const { reloadWithLatestBuild } = await loadModule();
    const done = reloadWithLatestBuild();
    await vi.advanceTimersByTimeAsync(0);
    expect(registration.update).not.toHaveBeenCalled();
    expect(installing.postMessage).not.toHaveBeenCalled();

    installing.moveTo('installed');
    await vi.advanceTimersByTimeAsync(0);
    expect(installing.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    container.dispatchEvent(new Event('controllerchange'));
    await done;
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('activates a worker that has already finished installing', async () => {
    const installing = new FakeWorker('installed');
    registration = makeRegistration({ installing });
    const { reloadWithLatestBuild } = await loadModule();
    const done = reloadWithLatestBuild();
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    await done;
    expect(installing.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
  });

  it.each(['redundant', 'activated'] as const)(
    'reloads without activating a worker that turns %s',
    async (state) => {
      const installing = new FakeWorker('installing');
      registration = makeRegistration({ installing });
      const { reloadWithLatestBuild } = await loadModule();
      const done = reloadWithLatestBuild();
      await vi.advanceTimersByTimeAsync(0);
      installing.moveTo(state);
      await done;
      expect(installing.postMessage).not.toHaveBeenCalled();
      expect(reload).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['redundant', 'activated'] as const)(
    'reloads without activating a worker that is already %s',
    async (state) => {
      registration = makeRegistration({ installing: new FakeWorker(state) });
      const { reloadWithLatestBuild } = await loadModule();
      await reloadWithLatestBuild();
      expect(registration.installing?.postMessage).not.toHaveBeenCalled();
      expect(reload).toHaveBeenCalledTimes(1);
    },
  );

  it('gives up on an installing worker after the limit and reloads', async () => {
    const installing = new FakeWorker('installing');
    registration = makeRegistration({ installing });
    const { reloadWithLatestBuild } = await loadModule();
    const done = reloadWithLatestBuild();
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    await done;
    expect(installing.postMessage).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('ignores a second tap while the first reload is under way', async () => {
    registration = makeRegistration({ waiting: new FakeWorker('installed') });
    const { reloadWithLatestBuild } = await loadModule();
    const first = reloadWithLatestBuild();
    await reloadWithLatestBuild();
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    await first;
    expect(reload).toHaveBeenCalledTimes(1);
    expect(registration.waiting?.postMessage).toHaveBeenCalledTimes(1);
  });
});
