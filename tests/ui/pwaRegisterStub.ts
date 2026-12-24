// Stand-in for the `virtual:pwa-register/react` module that vite-plugin-pwa generates at build time.
// Only the `ui` Vitest project resolves to this file (vitest.config.ts), so `UpdatePrompt.tsx` can be
// imported in a test. Tests replace it with `vi.mock('virtual:pwa-register/react', ...)`.
export function useRegisterSW(): never {
  throw new Error('useRegisterSW is only available through vi.mock in tests');
}
