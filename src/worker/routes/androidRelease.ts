// Android APK release notification and signed download proxy. Permanent.
//
// Why this exists: Gmail blocks `.apk` attachments (even inside `.zip`), and this repository is
// private so raw GitHub Release URLs require a GitHub login. When `.github/workflows/android-apk.yml`
// publishes a release, it calls `POST /api/android/release-notify` with a shared bearer secret.
// The Worker signs a 30-day HMAC download URL and emails the household through the existing free
// Cloudflare `EMAIL` binding (`EMAIL_FROM`). When a phone taps the link, `GET /api/android/download`
// verifies the signature and streams the APK from the private GitHub Release (`GITHUB_REPO`).
import { Hono } from 'hono';
import type { AppContext } from '../bindings';
import { hmacHex, timingSafeEqual } from '../services/crypto';
import type { Mailer } from '../services/mailer';
import { nowSeconds } from '../middleware';

const GITHUB_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const DOWNLOAD_LINK_TTL_DAYS = 30;
const DOWNLOAD_LINK_TTL_SECONDS = DOWNLOAD_LINK_TTL_DAYS * 24 * 60 * 60;
const MAX_RECIPIENTS = 20;
const MAX_NOTES_LENGTH = 50_000;

const VERSION_NAME_RE = /^[0-9A-Za-z._-]+$/;
const APK_NAME_RE = /^[0-9A-Za-z._-]+\.apk$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+$/;
const HEX_64_RE = /^[0-9a-f]{64}$/;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const ALLOWED_ASSET_HOSTS = new Set([
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);
const MAX_ASSET_REDIRECTS = 2;
const GITHUB_API_TIMEOUT_MS = 15_000;
const ASSET_DOWNLOAD_TIMEOUT_MS = 30_000;

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Ensures redirect targets from GitHub Releases point only to trusted GitHub asset hosts over
 * standard HTTPS with no embedded credentials or non-default port.
 */
function isAllowedAssetUrl(location: string | null): location is string {
  if (!location) return false;
  let parsed: URL;
  try {
    parsed = new URL(location);
  } catch {
    return false;
  }
  return (
    parsed.protocol === 'https:' &&
    parsed.username === '' &&
    parsed.password === '' &&
    parsed.port === '' &&
    ALLOWED_ASSET_HOSTS.has(parsed.hostname.toLowerCase())
  );
}

/**
 * Bounds waiting for upstream response headers without leaving an abort timer attached to the
 * returned body stream, so a slow cellular APK download is never truncated mid-transfer.
 */
async function fetchWithHeaderTimeout(
  fetcher: Fetcher,
  url: string,
  init: Omit<RequestInit, 'signal'>,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Upstream request timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  try {
    return await fetcher(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Signs the query parameters for an APK download link so only links minted by the Worker work. */
export function signAndroidDownload(
  secret: string,
  assetId: number,
  assetName: string,
  exp: number,
): Promise<string> {
  return hmacHex(secret, `android-apk:${assetId}:${assetName}:${exp}`);
}

function readBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/);
  return match?.[1]?.trim() || null;
}

function parseRecipients(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_RECIPIENTS) return null;
  const unique = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') return null;
    const email = item.trim().toLowerCase();
    if (!email || email.length > 254 || !EMAIL_RE.test(email)) return null;
    unique.add(email);
  }
  return [...unique];
}

function isSafeApkName(value: unknown): value is string {
  return typeof value === 'string' && APK_NAME_RE.test(value) && !value.includes('..');
}

function isSafeVersionName(value: unknown): value is string {
  return typeof value === 'string' && VERSION_NAME_RE.test(value) && !value.includes('..');
}

export function createAndroidReleaseRoutes(
  mailer: Mailer,
  fetcher: Fetcher = (input, init) => fetch(input, init),
): Hono<AppContext> {
  const routes = new Hono<AppContext>();

  // Called by `.github/workflows/android-apk.yml` after publishing a GitHub Release.
  // Authenticated with a shared bearer secret (`RELEASE_NOTIFY_SECRET`), never a user session.
  routes.post('/release-notify', async (c) => {
    const secret = c.env.RELEASE_NOTIFY_SECRET?.trim();
    const token = readBearerToken(c.req.header('Authorization'));
    if (!secret || !token || !(await timingSafeEqual(token, secret))) {
      return c.json({ error: 'unauthorized' }, 401);
    }

    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body !== 'object') {
      return c.json({ error: 'invalid_input' }, 400);
    }

    const { versionName, versionCode, assetId, assetName, notesMarkdown } = body;
    const recipients = parseRecipients(body.recipients);
    if (
      !isSafeVersionName(versionName) ||
      typeof versionCode !== 'number' ||
      !Number.isSafeInteger(versionCode) ||
      versionCode < 1 ||
      typeof assetId !== 'number' ||
      !Number.isSafeInteger(assetId) ||
      assetId < 1 ||
      !isSafeApkName(assetName) ||
      typeof notesMarkdown !== 'string' ||
      notesMarkdown.trim().length === 0 ||
      notesMarkdown.length > MAX_NOTES_LENGTH ||
      !recipients
    ) {
      return c.json({ error: 'invalid_input' }, 400);
    }

    const authSecret = c.env.AUTH_SECRET;
    if (!authSecret) throw new Error('AUTH_SECRET is not set');

    const exp = nowSeconds() + DOWNLOAD_LINK_TTL_SECONDS;
    const sig = await signAndroidDownload(authSecret, assetId, assetName, exp);
    const origin = new URL(c.req.url).origin;
    const downloadUrl =
      `${origin}/api/android/download` +
      `?asset=${assetId}&name=${encodeURIComponent(assetName)}&exp=${exp}&sig=${sig}`;

    const results = await Promise.allSettled(
      recipients.map((email) =>
        mailer.sendAndroidRelease(email, {
          versionName,
          versionCode,
          assetName,
          downloadUrl,
          notesMarkdown,
          expiresInDays: DOWNLOAD_LINK_TTL_DAYS,
        }),
      ),
    );

    const sent: string[] = [];
    const failed: { email: string; error: string }[] = [];
    results.forEach((result, i) => {
      const email = recipients[i]!;
      if (result.status === 'fulfilled') {
        sent.push(email);
      } else {
        const reason =
          result.reason instanceof Error ? result.reason.message : String(result.reason);
        console.error('android release email failed', email, reason);
        failed.push({ email, error: reason });
      }
    });

    if (failed.length > 0) {
      return c.json({ ok: false, sent, failed }, 502);
    }
    return c.json({ ok: true, sent, failed: [] });
  });

  // One-tap APK download link from the release email. Verified by HMAC signature and expiry so
  // phones can download the APK without needing a GitHub account.
  routes.get('/download', async (c) => {
    const assetParam = c.req.query('asset') ?? '';
    const nameParam = c.req.query('name') ?? '';
    const expParam = c.req.query('exp') ?? '';
    const sigParam = c.req.query('sig') ?? '';

    if (
      !/^\d+$/.test(assetParam) ||
      !isSafeApkName(nameParam) ||
      !/^\d+$/.test(expParam) ||
      !HEX_64_RE.test(sigParam)
    ) {
      return c.json({ error: 'invalid_link' }, 403);
    }

    const assetId = Number(assetParam);
    const exp = Number(expParam);
    if (!Number.isSafeInteger(assetId) || assetId < 1 || !Number.isSafeInteger(exp)) {
      return c.json({ error: 'invalid_link' }, 403);
    }

    const authSecret = c.env.AUTH_SECRET;
    if (!authSecret) throw new Error('AUTH_SECRET is not set');

    const expectedSig = await signAndroidDownload(authSecret, assetId, nameParam, exp);
    if (!(await timingSafeEqual(sigParam, expectedSig))) {
      return c.json({ error: 'invalid_link' }, 403);
    }
    if (exp <= nowSeconds()) {
      return c.json({ error: 'link_expired' }, 410);
    }

    const ghToken = c.env.GITHUB_RELEASE_TOKEN?.trim();
    const ghRepo = c.env.GITHUB_REPO?.trim();
    if (!ghToken || !ghRepo || !GITHUB_REPO_RE.test(ghRepo)) {
      return c.json({ error: 'downloads_unavailable' }, 503);
    }

    // Request the binary stream from GitHub Releases API with `redirect: 'manual'` so the GitHub
    // Authorization header is never forwarded to GitHub's pre-signed object storage URL.
    let assetRes: Response;
    try {
      assetRes = await fetchWithHeaderTimeout(
        fetcher,
        `https://api.github.com/repos/${ghRepo}/releases/assets/${assetId}`,
        {
          headers: {
            Authorization: `Bearer ${ghToken}`,
            Accept: 'application/octet-stream',
            'User-Agent': 'family-chores-worker',
            'X-GitHub-Api-Version': '2022-11-28',
          },
          redirect: 'manual',
        },
        GITHUB_API_TIMEOUT_MS,
      );
    } catch (err) {
      console.error(
        JSON.stringify({
          event: 'android_download_upstream_error',
          stage: 'github_api',
          assetId,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      return c.json({ error: 'upstream_error' }, 502);
    }

    let redirects = 0;
    while (REDIRECT_STATUSES.has(assetRes.status) && redirects < MAX_ASSET_REDIRECTS) {
      const location = assetRes.headers.get('Location');
      await assetRes.body?.cancel().catch(() => {});
      if (!isAllowedAssetUrl(location)) {
        let host: string | null = null;
        if (location) {
          try {
            host = new URL(location).hostname;
          } catch {
            host = 'invalid_url';
          }
        }
        console.error(
          JSON.stringify({
            event: 'android_download_invalid_redirect',
            assetId,
            status: assetRes.status,
            host,
          }),
        );
        return c.json({ error: 'upstream_error' }, 502);
      }
      redirects += 1;
      try {
        assetRes = await fetchWithHeaderTimeout(
          fetcher,
          location,
          {
            headers: { 'User-Agent': 'family-chores-worker' },
            redirect: 'manual',
          },
          ASSET_DOWNLOAD_TIMEOUT_MS,
        );
      } catch (err) {
        console.error(
          JSON.stringify({
            event: 'android_download_upstream_error',
            stage: 'asset_fetch',
            assetId,
            hop: redirects,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
        return c.json({ error: 'upstream_error' }, 502);
      }
    }

    if (REDIRECT_STATUSES.has(assetRes.status)) {
      await assetRes.body?.cancel().catch(() => {});
      console.error(
        JSON.stringify({
          event: 'android_download_too_many_redirects',
          assetId,
          status: assetRes.status,
          redirects,
        }),
      );
      return c.json({ error: 'upstream_error' }, 502);
    }

    if (assetRes.status === 404) {
      await assetRes.body?.cancel().catch(() => {});
      return c.json({ error: 'not_found' }, 404);
    }
    if (!assetRes.ok) {
      await assetRes.body?.cancel().catch(() => {});
      console.error(
        JSON.stringify({
          event: 'android_download_upstream_status',
          assetId,
          status: assetRes.status,
        }),
      );
      return c.json({ error: 'upstream_error' }, 502);
    }

    const headers = new Headers();
    headers.set('Content-Type', 'application/vnd.android.package-archive');
    headers.set('Content-Disposition', `attachment; filename="${nameParam}"`);
    headers.set('Cache-Control', 'private, no-store');
    headers.set('X-Content-Type-Options', 'nosniff');
    const contentLength = assetRes.headers.get('Content-Length');
    if (contentLength) headers.set('Content-Length', contentLength);

    return new Response(assetRes.body, { status: 200, headers });
  });

  return routes;
}
