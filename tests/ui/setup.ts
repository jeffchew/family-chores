// Setup for the `ui` Vitest project (ADR 0039). Runs before every file in tests/ui/.
// Testing Library does not unmount rendered views on its own under Vitest, because Vitest does
// not expose test hooks as globals, so each file would see the previous file's leftovers.
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// Node 25+ defines a non-functional global `localStorage` unless `--localstorage-file` is passed,
// which shadows happy-dom's implementation. Replace it once with a standard in-memory Storage so
// UI tests work across Node 24 and Node 25+.
function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(String(key)) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(String(key));
    },
    setItem(key: string, value: string) {
      store.set(String(key), String(value));
    },
  };
}

if (typeof globalThis.localStorage?.clear !== 'function') {
  Object.defineProperty(globalThis, 'localStorage', {
    value: createMemoryStorage(),
    configurable: true,
    writable: true,
  });
}

afterEach(() => {
  cleanup();
  // Fake timers, spies and stubbed globals set by one test must never leak into the next.
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
