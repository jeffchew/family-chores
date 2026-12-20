// Vitest config used only by Stryker mutation testing (`npm run test:mutation`, ADR 0040).
// It is the `ui` project from vitest.config.ts on its own. Stryker re-runs the tests once per
// mutant, and the `worker` project (workerd plus a D1 database) is too slow and heavy for that.
// Keep `environment`, `include` and `setupFiles` in step with the `ui` project there.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'ui',
    environment: 'happy-dom',
    include: ['tests/ui/**/*.test.tsx'],
    setupFiles: ['./tests/ui/setup.ts'],
  },
});
