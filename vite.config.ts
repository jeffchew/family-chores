// Build configuration for the web app and the Worker. Permanent. Used by `vite build`
// (via scripts/build.js) and by the dev server.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, normalize, posix, resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { cloudflare } from '@cloudflare/vite-plugin';
import { VitePWA } from 'vite-plugin-pwa';

// Matches static ES module imports/re-exports (`import ... from "./x.js"`, `import "./x.js"`,
// `export ... from "./x.js"`) while skipping dynamic `import("./lazy.js")` calls.
const STATIC_IMPORT_RE =
  /(?:^|[;{}()\s])(?:import|export)\s*(?:[^"'`(\n;]+?\bfrom\s*)?["'](\.\/[^"']+\.js)["']/g;

/**
 * Collects every built `/assets/*` JS and CSS file required to boot `index.html`, including
 * shared chunks Vite/Rolldown splits out from the entry bundle. Keeps lazy-loaded views
 * (`AssistantModal`, `ParentInsights`, `KidInsights`) out of the precache while guaranteeing
 * an active service worker can always boot offline or after a newer deploy replaces server files.
 */
function collectEntryBootAssets(globDirectory: string): string[] {
  const indexPath = resolve(globDirectory, 'index.html');
  const html = readFileSync(indexPath, 'utf8');
  const found = new Set<string>();
  const queue: string[] = [];

  for (const match of html.matchAll(
    /<(?:script|link)\b[^>]*(?:src|href)=["']\/(assets\/[^"']+)["']/g,
  )) {
    const rel = match[1];
    if (rel && !found.has(rel)) {
      found.add(rel);
      queue.push(rel);
    }
  }

  while (queue.length > 0) {
    const rel = queue.shift()!;
    const abs = resolve(globDirectory, rel);
    if (!existsSync(abs)) {
      throw new Error(`PWA precache: boot asset "${rel}" referenced by index.html is missing`);
    }
    if (!rel.endsWith('.js')) continue;
    const code = readFileSync(abs, 'utf8');
    for (const match of code.matchAll(STATIC_IMPORT_RE)) {
      const spec = match[1];
      if (!spec) continue;
      const dep = posix.normalize(posix.join(posix.dirname(rel), spec));
      if (!found.has(dep)) {
        found.add(dep);
        queue.push(dep);
      }
    }
  }

  if (found.size === 0) {
    throw new Error(`PWA precache: found no boot assets in ${normalize(dirname(indexPath))}`);
  }
  return [...found].sort();
}

/**
 * Lists `.mp3` files present in `public/sounds/` at build/dev time so `src/web/lib/sounds.ts` plays
 * custom household MP3s when present and falls back to built-in Web Audio synthesized chimes with
 * zero wasted network requests when `public/sounds/` has no MP3 files.
 */
function collectCustomSoundFiles(): string[] {
  const dir = resolve('public', 'sounds');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => /^[a-z0-9-]+\.mp3$/i.test(file))
    .sort();
}

export default defineConfig({
  define: {
    __CUSTOM_SOUND_FILES__: JSON.stringify(collectCustomSoundFiles()),
  },
  plugins: [
    // React support (JSX transform, fast refresh in dev).
    react(),
    // Builds the Worker (src/worker) together with the web app, using wrangler.toml for
    // bindings. The environment comes from CLOUDFLARE_ENV, set by scripts/build.js.
    cloudflare(),
    // Makes the app installable and generates the service worker (offline caching, docs/architecture.md section 7).
    // prompt: a new version downloads in the background, then src/web/components/UpdatePrompt.tsx shows a toast
    // and the person taps Update to switch to it. A silent update left open apps on an old build.
    VitePWA({
      registerType: 'prompt',
      // Static files to precache along with the built bundles.
      // The reward sounds (public/sounds) are listed so they play offline too.
      includeAssets: ['icon.svg', 'icon-192.png', 'apple-touch-icon.png', 'sounds/*.mp3'],
      // Expand workbox.globPatterns right before generateSW runs so every static entry chunk
      // referenced by the built index.html (and its transitive static imports) is precached.
      // Without this, Vite's split shared chunks miss the precache and break boot after a deploy.
      integration: {
        beforeBuildServiceWorker(options) {
          const globDir = options.workbox.globDirectory;
          if (!globDir) return;
          const bootAssets = collectEntryBootAssets(globDir);
          options.workbox.globPatterns = ['index.html', 'assets/workbox-window*.js', ...bootAssets];
        },
      },
      // Web app manifest. Chrome needs a name, start_url, display mode and icon to offer install.
      manifest: {
        name: 'Family Chores',
        short_name: 'Chores',
        description: 'Household chores and rewards',
        start_url: '/',
        display: 'standalone',
        // Matches Carbon's g100 theme (src/web/App.tsx) so the splash screen does not flash white.
        background_color: '#161616',
        theme_color: '#161616',
        // PNG sizes satisfy iOS/Android install prompts and maskable adaptive icons, while the
        // SVG stays available for sharp scaling on desktop browsers.
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          {
            src: '/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
          { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
        ],
      },
      workbox: {
        // Replaced at build time by integration.beforeBuildServiceWorker with the exact entry boot
        // graph (index.html, its CSS, and every statically imported JS chunk) plus workbox-window.
        // Lazy-loaded views (AssistantModal, ParentInsights, KidInsights) stay excluded so offline
        // installs stay fast and well within Workbox's 2 MiB per-file limit (ADR 0029, ADR 0031).
        globPatterns: ['index.html', 'assets/index-*.{js,css}', 'assets/workbox-window*.js'],
        // Never serve index.html for /api paths, or the service worker would hide real API 404s
        // and errors behind the app shell.
        navigateFallbackDenylist: [/^\/api\//],
        // Profile images (ADR 0026) are kept for offline use. Their URLs carry the person's id and
        // a version (see avatarUrl in src/web/api.ts), so a copy is never shown for the wrong
        // person or after the picture changed. Everything else under /api is left to the app's own
        // saved answers (ADR 0023). App.tsx deletes this cache on sign-out.
        runtimeCaching: [
          {
            urlPattern: ({ url }) =>
              /^\/api\/(me|admin\/people\/\d+|profiles\/\d+)\/avatar$/.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'avatars',
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 50 },
            },
          },
          {
            urlPattern: ({ url }) =>
              /^\/api\/me\/rewards\/\d+\/image$/.test(url.pathname) && url.searchParams.has('v'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'reward-images',
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 100 },
            },
          },
          {
            urlPattern: ({ url }) => /^\/badges\/[^/]+\.(png|svg|webp)$/.test(url.pathname),
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'badge-artwork',
              cacheableResponse: { statuses: [200] },
              expiration: {
                maxEntries: 120,
                maxAgeSeconds: 30 * 24 * 60 * 60,
              },
            },
          },
        ],
      },
    }),
  ],
});
