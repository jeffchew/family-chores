---
name: frontend-pwa-web-vitals
description: >-
  Frontend bundle size, Carbon SCSS/font trimming, Core Web Vitals (FCP/LCP/CLS/TBT),
  PWA offline/update safety, IndexedDB, and Android Capacitor UX guardrails.
  Use when editing src/web/**, vite.config.ts, index.html, public/**, or android-app/**.
---

# Frontend, PWA, Web Vitals & Android Guardrails

Apply these rules whenever modifying web UI, styles, assets, PWA configuration, offline storage, or the Android Capacitor shell.

## 1. CSS & Font Budgets (FCP / LCP / TBT)

- **Selective Carbon SCSS only:** Never import the full `@carbon/styles` barrel in `src/web/styles.scss`. Import only the specific `@carbon/styles/scss/components/<component>` modules used in `src/web/**`. When adopting a new Carbon component, add its single component `@use` line (alphabetized) and verify via E2E.
- **Theme zones & fonts:** Emit only the `g10` and `g100` zones in `@carbon/styles/scss/zone`, and keep `IBM-Plex-Mono: false` and `IBM-Plex-Serif: false` in `@carbon/styles/scss/fonts` unless a feature explicitly needs them.
- **Carbon tokens & `code_audit`:** Always use Carbon spacing/color/type tokens (no raw hex in SCSS, no inline `style={{ ... }}`), and run `carbon-mcp`'s `code_audit` on all modified `src/web/**` files.
- **Carbon `g10` light-mode surfaces & `:where()` specificity:** In `g10`, white cards/tiles (`--cds-layer-01`) on `--cds-background` rely on `:where(.app-root.cds--g10)` border/shadow rules (specificity `(0, 1, 0)`) so colored `border-inline-start` accent stripes still win cleanly by source order without `!important`. Keep stacked notification + tile wrappers as flex columns with Carbon `$spacing-*` `gap` so alerts and tiles never collide vertically.

## 2. Entry Bundle Splitting & Lazy Loading

- **Protect the entry boot graph:** Keep `SignIn`, `ParentHome`, and `KidScreens` (`Home`, `Chores`, `Shop`) synchronous so cold offline boot works for both parents and kids. Lazy-load (`React.lazy`) secondary management pages (`ParentHistory`, `Chores`, `Rewards`, `ChallengesAndBadges`, `People`, `AppSettings`, `MySettings`), `Investments`, heavy modals (`AvatarCropModal` / `react-easy-crop`, `GrowthComparisonModal`), charting (`echarts` / `@carbon/echarts-theme`), `AssistantModal` (`@carbon/ai-chat`), and full `AchievementsSection`.
- **Never leak a heavy module into the boot graph:** If a lightweight entry screen needs a small banner or helper from a lazy view (such as `KidHomeHabitsBanner`), extract the small piece into its own module instead of statically importing from the heavy file.
- **Tab-scoped loading & fetching:** In multi-tab views (`KidInsights`, `ParentInsights`), lazy-load heavy tab panels individually and gate each tab's API fetch on being mounted/active so opening tab N never fetches data or downloads ECharts for other tabs.

## 3. PWA Update Safety & Zero Blank Screens

- **Precache full entry boot graph:** Keep `collectEntryBootAssets` in `vite.config.ts` active so every static JS and CSS chunk referenced by `index.html` and its transitive static imports is included in `sw.js`.
- **Error boundaries on every lazy boundary:** Wrap every `React.lazy` view or modal in `LazyViewErrorBoundary` + `Suspense` so stale post-deploy chunks or offline clicks show a clean recovery UI instead of a blank screen.
- **In-place refresh:** Never remount `<Content>` via a `key` prop to refresh data. Use `triggerAppRefresh()` and `useAppRefresh` / `usePolling` (`src/web/useStaleRefresh.ts`) so mounted screens refresh in place without losing scroll position, focus, or local UI state.
- **Avoid redundant child fetches:** Before adding a `useEffect` fetch to an embedded tile or banner, check whether the parent screen (`KidScreens`, `ParentHome`) already fetches that data in its primary balance/dashboard payload and pass it down as props (for example, `KidHomeInterestTile` receives ready interest from `KidScreens`'s `/balance` response instead of polling `/savings`).
- **Async effect cleanup & preview isolation:** When a view legitimately fetches inside `useEffect`, guard state updates with a `let cancelled = false` cleanup flag instead of suppressing `react-hooks/set-state-in-effect`. When a parent caches balance/header state across previewed kids, track which `previewId` the cached data belongs to so switching kids never flashes another kid's badges or banners.
- **Mutation hardening & dismissible alerts:** Guard mutation buttons against double-taps with an in-flight flag + `disabled` state; on `409` conflicts (such as `nothing_to_redeem` or `not_pending`), clear stale UI and invoke `onClaimed()` / `onChanged()` so parent payloads refresh; give action/mutation `InlineNotification` alerts an `onClose` handler that clears local state (reserve `hideCloseButton` for persistent offline/load-failure notices).

## 4. Media, Icons & IndexedDB

- **WebP artwork & revalidating cache:** Ship raster illustrations (`public/badges/*`) as WebP (not uncompressed PNG) at appropriate 2x dimensions (e.g., 256×256) and keep the Workbox `badge-artwork` runtime cache on `StaleWhileRevalidate` with `maxAgeSeconds` so updates propagate cleanly without query-string hacks.
- **Installable PWA icons:** Maintain PNG manifest icons (`icon-192.png`, `icon-512.png`, `icon-maskable-512.png`) and `apple-touch-icon.png` alongside `icon.svg` in `public/`, `index.html`, and `vite.config.ts`.
- **IndexedDB write discipline:** Keep `readStore.put` eviction pruning in `src/web/offlineStore.ts` throttled rather than cursor-scanning the entire store on every read cache write.

## 5. Android / Capacitor & Navigation UX

- **Back-button navigation:** Preserve the History API (`pushState`/`popstate`) handling in `src/web/App.tsx` so Android's hardware/gesture Back button and browser Back step out of overlays, previews, and sub-views instead of exiting the app.
- **Theme & splash parity:** Keep `<meta name="theme-color">`, Capacitor `SystemBars.setStyle`, Android `styles.xml` (`Theme.SplashScreen` `windowSplashScreenBackground`, `windowSplashScreenAnimatedIcon`, `postSplashScreenTheme`), and `android-app/capacitor.config.json` `android.backgroundColor` synchronized with the active Carbon theme (`g10` `#f4f4f4` / `g100` `#161616`).

## Verification

1. Run `carbon-mcp`'s `code_audit` tool on all modified `.tsx`, `.ts`, and `.scss` files under `src/web/**`.
2. Run `npm run check` and `npm run build`. Inspect Vite's build output to confirm `index-*.js`, `index-*.css`, and the Workbox precache size did not regress unexpectedly.
3. Run relevant Playwright E2E specs (`npx playwright test e2e/pwa-recovery.spec.ts e2e/accessibility.spec.ts` or the full `npx playwright test` suite for shell/styling changes).
