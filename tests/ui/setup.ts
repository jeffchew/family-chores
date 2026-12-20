// Setup for the `ui` Vitest project (ADR 0039). Runs before every file in tests/ui/.
// Testing Library does not unmount rendered views on its own under Vitest, because Vitest does
// not expose test hooks as globals, so each file would see the previous file's leftovers.
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

afterEach(() => {
  cleanup();
  // Fake timers, spies and stubbed globals set by one test must never leak into the next.
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
