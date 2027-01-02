// Tests for UpdatePrompt.tsx: the "new version is ready" toast and the update checks that decide
// when it can appear. The service worker is faked, because happy-dom has none.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sw = vi.hoisted(() => ({
  updateServiceWorker: vi.fn(),
  needInitially: false,
  setNeedRefresh: undefined as undefined | ((v: boolean) => void),
  options: undefined as undefined | { onRegisteredSW?: (url: string, reg?: unknown) => void },
}));

vi.mock('virtual:pwa-register/react', async () => {
  const { useState } = await import('react');
  return {
    useRegisterSW: (options: typeof sw.options) => {
      const [needRefresh, setNeedRefresh] = useState(sw.needInitially);
      sw.setNeedRefresh = setNeedRefresh;
      sw.options = options;
      return {
        needRefresh: [needRefresh, setNeedRefresh],
        updateServiceWorker: sw.updateServiceWorker,
      };
    },
  };
});

import { UpdatePrompt } from '../../../src/web/components/UpdatePrompt';

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;

interface FakeRegistration {
  update: ReturnType<typeof vi.fn>;
  installing: unknown;
}

function setOnline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });
}

function setVisibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

/** Mounts the prompt and has the service worker report its registration, as the real one does. */
function mountRegistered(reg: FakeRegistration | undefined = makeRegistration()) {
  const view = render(<UpdatePrompt />);
  act(() => sw.options?.onRegisteredSW?.('/sw.js', reg));
  return { ...view, reg };
}

function makeRegistration(): FakeRegistration {
  return { update: vi.fn().mockResolvedValue(undefined), installing: null };
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  sw.updateServiceWorker.mockReset();
  sw.needInitially = false;
  sw.options = undefined;
  vi.useFakeTimers({
    toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
  });
  vi.setSystemTime(new Date('2026-12-24T12:00:00Z'));
  setOnline(true);
  setVisibility('visible');
});

afterEach(() => {
  delete (navigator as { onLine?: boolean }).onLine;
  delete (document as { visibilityState?: string }).visibilityState;
});

describe('UpdatePrompt: the toast', () => {
  it('shows nothing until a new build has been downloaded', () => {
    render(<UpdatePrompt />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
  });

  it('appears when a new build is ready', () => {
    render(<UpdatePrompt />);
    act(() => sw.setNeedRefresh?.(true));
    expect(screen.getByRole('status')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Update' })).toBeTruthy();
  });

  it('swaps to the new build, and reloads, when Update is chosen', () => {
    sw.needInitially = true;
    render(<UpdatePrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    expect(sw.updateServiceWorker).toHaveBeenCalledTimes(1);
    expect(sw.updateServiceWorker).toHaveBeenCalledWith(true);
  });

  it('goes away, without updating, when it is dismissed', () => {
    sw.needInitially = true;
    render(<UpdatePrompt />);
    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(screen.queryByRole('status')).toBeNull();
    expect(sw.updateServiceWorker).not.toHaveBeenCalled();
  });
});

describe('UpdatePrompt: asking for a newer build', () => {
  it('asks every hour while the app is on screen', async () => {
    const { reg } = mountRegistered();
    await advance(HOUR);
    expect(reg.update).toHaveBeenCalledTimes(1);
    await advance(HOUR);
    expect(reg.update).toHaveBeenCalledTimes(2);
  });

  it('does not ask before the first hour', async () => {
    const { reg } = mountRegistered();
    await advance(HOUR - 1000);
    expect(reg.update).not.toHaveBeenCalled();
  });

  it('skips the hourly ask while the app is hidden', async () => {
    const { reg } = mountRegistered();
    setVisibility('hidden');
    await advance(HOUR);
    expect(reg.update).not.toHaveBeenCalled();
  });

  it('skips the hourly ask while offline', async () => {
    const { reg } = mountRegistered();
    setOnline(false);
    await advance(HOUR);
    expect(reg.update).not.toHaveBeenCalled();
  });

  it('skips the ask while a build is already being installed', async () => {
    const reg = makeRegistration();
    reg.installing = {};
    mountRegistered(reg);
    await advance(HOUR);
    expect(reg.update).not.toHaveBeenCalled();
  });

  it('asks when the app comes back to the foreground after a while', async () => {
    const { reg } = mountRegistered();
    await advance(5 * MINUTE);
    setVisibility('hidden');
    setVisibility('visible');
    expect(reg.update).toHaveBeenCalledTimes(1);
  });

  it('does not ask when the app comes back within a minute of the last check', async () => {
    const { reg } = mountRegistered();
    await advance(30 * 1000);
    setVisibility('hidden');
    setVisibility('visible');
    expect(reg.update).not.toHaveBeenCalled();
  });

  it('does not ask when the app goes to the background', async () => {
    const { reg } = mountRegistered();
    await advance(5 * MINUTE);
    setVisibility('hidden');
    expect(reg.update).not.toHaveBeenCalled();
  });

  it('asks when the connection returns', async () => {
    const { reg } = mountRegistered();
    await advance(5 * MINUTE);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(reg.update).toHaveBeenCalledTimes(1);
  });

  it('asks the moment the connection returns when the app was opened offline', () => {
    setOnline(false);
    const { reg } = mountRegistered();
    setOnline(true);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(reg.update).toHaveBeenCalledTimes(1);
  });

  it('does not ask twice while the first ask is still running', async () => {
    const reg = makeRegistration();
    let finish: () => void = () => {};
    reg.update.mockReturnValue(new Promise<void>((r) => (finish = r)));
    mountRegistered(reg);
    await advance(5 * MINUTE);
    act(() => {
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('online'));
    });
    expect(reg.update).toHaveBeenCalledTimes(1);
    await act(async () => finish());
  });

  it('tries again at the next chance after a failed ask, without waiting out the minute', async () => {
    const reg = makeRegistration();
    reg.update.mockRejectedValueOnce(new Error('flaky signal'));
    mountRegistered(reg);
    await advance(5 * MINUTE);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(reg.update).toHaveBeenCalledTimes(1);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(reg.update).toHaveBeenCalledTimes(2);
  });

  it('waits out the minute after a successful ask', async () => {
    const { reg } = mountRegistered();
    await advance(5 * MINUTE);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(reg.update).toHaveBeenCalledTimes(1);
    await advance(61 * 1000);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(reg.update).toHaveBeenCalledTimes(2);
  });

  it('checks nothing when the service worker reports no registration', async () => {
    render(<UpdatePrompt />);
    act(() => sw.options?.onRegisteredSW?.('/sw.js', undefined));
    await advance(HOUR);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    // Nothing to assert on but the absence of a crash: there is no registration to ask.
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('stops asking once the app is closed', async () => {
    const { reg, unmount } = mountRegistered();
    unmount();
    await advance(HOUR);
    act(() => {
      window.dispatchEvent(new Event('online'));
      setVisibility('visible');
    });
    expect(reg.update).not.toHaveBeenCalled();
  });
});
