// Tests for the refresh helpers in src/web/useStaleRefresh.ts. Permanent.
//
// Why: screens that show someone else's changes (a parent waiting on approvals, a kid waiting on a
// decision) reload on a timer and when the app comes back online or into view. A reload must not
// run while a form is open or someone is typing, and must not poll a hidden or offline tab, or it
// would wipe unsaved edits and waste requests.
//
// How: the hooks only use React's useRef and useEffect, so React is replaced by a tiny harness
// that runs them like a mounted component would (effects on mount and when their inputs change,
// cleanup on unmount). `document`, `window` and `navigator` are fakes, and timers are fake.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const react = vi.hoisted(() => {
  interface Effect {
    deps: readonly unknown[] | undefined;
    cleanup: (() => void) | undefined;
  }
  const fresh = () => ({ refs: [] as { current: unknown }[], effects: [] as Effect[], cursor: 0 });
  // Each mounted component has its own slots. `current` is the one being rendered.
  const harness = { current: fresh() };
  const pending: (() => void)[] = [];
  return {
    harness,
    fresh,
    pending,
    useRef<T>(initial: T) {
      const state = harness.current;
      const i = state.cursor++;
      state.refs[i] ??= { current: initial };
      return state.refs[i] as { current: T };
    },
    useEffect(fn: () => void | (() => void), deps?: readonly unknown[]) {
      const state = harness.current;
      const i = state.cursor++;
      const previous = state.effects[i];
      const changed =
        !previous ||
        deps === undefined ||
        previous.deps === undefined ||
        deps.length !== previous.deps.length ||
        deps.some((d, n) => !Object.is(d, previous.deps?.[n]));
      if (!changed) return;
      pending.push(() => {
        previous?.cleanup?.();
        state.effects[i] = { deps, cleanup: fn() || undefined };
      });
      state.effects[i] = previous ?? { deps, cleanup: undefined };
    },
  };
});

vi.mock('react', () => ({ useRef: react.useRef, useEffect: react.useEffect }));

import {
  isBusyEditing,
  POLL_MS,
  STALE_AFTER_MS,
  triggerAppRefresh,
  useAppRefresh,
  usePolling,
} from '../../src/web/hooks/useStaleRefresh';

/** Runs a hook like a component render: hooks first, then the effects that need to run. */
function mount(hook: () => void) {
  const own = react.fresh();
  const render = () => {
    react.harness.current = own;
    own.cursor = 0;
    hook();
    for (const run of react.pending.splice(0)) run();
  };
  render();
  return {
    rerender: render,
    unmount: () => {
      for (const effect of own.effects) effect?.cleanup?.();
      own.effects = [];
      own.refs = [];
    },
  };
}

class FakeInput {}
class FakeTextArea {}
class FakeSelect {}
class FakeButton {}

let doc: {
  visibilityState: string;
  activeElement: unknown;
  open: Set<string>;
  querySelector: (selector: string) => unknown;
};
let online: boolean;

beforeEach(() => {
  vi.useFakeTimers();
  react.pending.length = 0;
  online = true;
  doc = {
    visibilityState: 'visible',
    activeElement: null,
    open: new Set(),
    querySelector: (selector) => (doc.open.has(selector) ? {} : null),
  };
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', {
    setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
    clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
  });
  vi.stubGlobal('navigator', {
    get onLine() {
      return online;
    },
  });
  vi.stubGlobal('HTMLInputElement', FakeInput);
  vi.stubGlobal('HTMLTextAreaElement', FakeTextArea);
  vi.stubGlobal('HTMLSelectElement', FakeSelect);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('timing constants', () => {
  it('reloads a tab that sat hidden for a minute, and polls every 45 seconds', () => {
    expect(STALE_AFTER_MS).toBe(60_000);
    expect(POLL_MS).toBe(45_000);
  });
});

describe('triggerAppRefresh and useAppRefresh', () => {
  it('does nothing when no screen is mounted', () => {
    expect(() => triggerAppRefresh()).not.toThrow();
  });

  it('tells every mounted screen, and stops telling one that unmounted', () => {
    const a = vi.fn();
    const b = vi.fn();
    const first = mount(() => useAppRefresh(a));
    const second = mount(() => useAppRefresh(b));

    triggerAppRefresh();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);

    second.unmount();
    triggerAppRefresh();
    expect(a).toHaveBeenCalledTimes(2);
    expect(b).toHaveBeenCalledTimes(1);
    first.unmount();
  });

  it('calls the latest callback after a re-render, without subscribing again', () => {
    const old = vi.fn();
    const latest = vi.fn();
    let current = old;
    const screen = mount(() => useAppRefresh(current));
    current = latest;
    screen.rerender();

    triggerAppRefresh();
    expect(old).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
    screen.unmount();
  });
});

describe('usePolling', () => {
  it('reloads every 45 seconds while the page is visible and online', () => {
    const onRefresh = vi.fn();
    const screen = mount(() => usePolling(onRefresh));
    vi.advanceTimersByTime(POLL_MS - 1);
    expect(onRefresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(POLL_MS * 2);
    expect(onRefresh).toHaveBeenCalledTimes(3);
    screen.unmount();
  });

  it('skips a tick while the page is hidden or the phone is offline', () => {
    const onRefresh = vi.fn();
    const screen = mount(() => usePolling(onRefresh));

    doc.visibilityState = 'hidden';
    vi.advanceTimersByTime(POLL_MS);
    expect(onRefresh).not.toHaveBeenCalled();

    doc.visibilityState = 'visible';
    online = false;
    vi.advanceTimersByTime(POLL_MS);
    expect(onRefresh).not.toHaveBeenCalled();

    online = true;
    vi.advanceTimersByTime(POLL_MS);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    screen.unmount();
  });

  it('also reloads when the whole app asks for a refresh', () => {
    const onRefresh = vi.fn();
    const screen = mount(() => usePolling(onRefresh));
    triggerAppRefresh();
    expect(onRefresh).toHaveBeenCalledTimes(1);
    screen.unmount();
  });

  it('uses the latest callback on the next tick', () => {
    const old = vi.fn();
    const latest = vi.fn();
    let current = old;
    const screen = mount(() => usePolling(current));
    current = latest;
    screen.rerender();
    vi.advanceTimersByTime(POLL_MS);
    expect(old).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
    screen.unmount();
  });

  it('stops polling and stops listening once the screen is gone', () => {
    const onRefresh = vi.fn();
    const screen = mount(() => usePolling(onRefresh));
    screen.unmount();
    vi.advanceTimersByTime(POLL_MS * 3);
    triggerAppRefresh();
    expect(onRefresh).not.toHaveBeenCalled();
  });
});

describe('isBusyEditing', () => {
  it('is false when nothing is open and nothing is focused', () => {
    expect(isBusyEditing()).toBe(false);
    doc.activeElement = new FakeButton();
    expect(isBusyEditing()).toBe(false);
  });

  it('is true while a modal is visible', () => {
    doc.open.add('.cds--modal.is-visible');
    expect(isBusyEditing()).toBe(true);
  });

  it('is true while a side panel is open', () => {
    doc.open.add('.cds--side-panel--open');
    expect(isBusyEditing()).toBe(true);
  });

  it.each([
    ['a text box', FakeInput],
    ['a text area', FakeTextArea],
    ['a drop-down', FakeSelect],
  ])('is true while someone is typing in %s', (_name, Field) => {
    doc.activeElement = new Field();
    expect(isBusyEditing()).toBe(true);
  });
});
