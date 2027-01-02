// Tests for Android APK release notification emails and HMAC-signed APK downloads. Permanent.
// Run by `npm test`.
import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../../src/worker';
import type { AppEnv } from '../../../src/worker/bindings';
import type { AndroidReleaseEmail, Mailer } from '../../../src/worker/services/mailer';
import { silentPushSender } from '../../../src/worker/services/push';
import { signAndroidDownload, type Fetcher } from '../../../src/worker/routes/androidRelease';
import { timingSafeEqual } from '../../../src/worker/services/crypto';

const NOTIFY_SECRET = 'test-release-notify-secret';
const GH_TOKEN = 'test-github-release-token';
const GH_REPO = 'example-family/family-chores';

function testEnv(overrides: Partial<AppEnv> = {}): AppEnv {
  return {
    ...env,
    RELEASE_NOTIFY_SECRET: NOTIFY_SECRET,
    GITHUB_RELEASE_TOKEN: GH_TOKEN,
    GITHUB_REPO: GH_REPO,
    ...overrides,
  };
}

function createHarness(
  opts: {
    failEmails?: Set<string>;
    fetcher?: Fetcher;
  } = {},
) {
  const sent: { email: string; release: AndroidReleaseEmail }[] = [];
  const mailer: Mailer = {
    async sendLoginCode() {},
    async sendAndroidRelease(email, release) {
      if (opts.failEmails?.has(email)) throw new Error('E_RECIPIENT_PLAN_RESTRICTED');
      sent.push({ email, release });
    },
  };
  const app = createApp(mailer, silentPushSender, opts.fetcher);

  async function req(
    method: string,
    path: string,
    reqOpts: {
      body?: unknown;
      headers?: Record<string, string>;
      envOverrides?: Partial<AppEnv>;
    } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Origin: 'http://localhost',
      ...reqOpts.headers,
    };
    let body: BodyInit | undefined;
    if (reqOpts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(reqOpts.body);
    }
    const ctx = createExecutionContext();
    const res = await app.fetch(
      new Request(`http://localhost${path}`, { method, headers, body }),
      testEnv(reqOpts.envOverrides),
      ctx,
    );
    await waitOnExecutionContext(ctx);
    return res;
  }

  return { sent, req };
}

describe('timingSafeEqual', () => {
  it('compares strings of equal and differing lengths accurately', async () => {
    expect(await timingSafeEqual('secret-value', 'secret-value')).toBe(true);
    expect(await timingSafeEqual('', '')).toBe(true);
    expect(await timingSafeEqual('secret-value', 'secret-valuX')).toBe(false);
    expect(await timingSafeEqual('short', 'much-longer-secret')).toBe(false);
    expect(await timingSafeEqual('', 'non-empty')).toBe(false);
  });
});

describe('POST /api/android/release-notify', () => {
  const validPayload = {
    versionName: '1.1',
    versionCode: 2,
    assetId: 987654,
    assetName: 'family-chores-v1.1.apk',
    notesMarkdown: '## Android APK changes\n\n- **pwa:** add push notifications',
    recipients: ['Parent@example.test', 'kid1@example.test', 'kid2@example.test'],
  };

  it('rejects requests without the bearer secret or with the wrong secret', async () => {
    const { req } = createHarness();
    const noHeader = await req('POST', '/api/android/release-notify', { body: validPayload });
    expect(noHeader.status).toBe(401);

    const wrong = await req('POST', '/api/android/release-notify', {
      body: validPayload,
      headers: { Authorization: 'Bearer wrong-secret' },
    });
    expect(wrong.status).toBe(401);

    const wrongLen = await req('POST', '/api/android/release-notify', {
      body: validPayload,
      headers: { Authorization: 'Bearer x' },
    });
    expect(wrongLen.status).toBe(401);
  });

  it('returns JSON 500 when AUTH_SECRET is missing', async () => {
    const { req } = createHarness();
    const res = await req('POST', '/api/android/release-notify', {
      body: validPayload,
      headers: { Authorization: `Bearer ${NOTIFY_SECRET}` },
      envOverrides: { AUTH_SECRET: '' },
    });
    expect(res.status).toBe(500);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(await res.json()).toEqual({ error: 'internal_error' });
  });

  it('rejects invalid payloads', async () => {
    const { req } = createHarness();
    const badApk = await req('POST', '/api/android/release-notify', {
      body: { ...validPayload, assetName: '../evil.apk' },
      headers: { Authorization: `Bearer ${NOTIFY_SECRET}` },
    });
    expect(badApk.status).toBe(400);

    const emptyRecipients = await req('POST', '/api/android/release-notify', {
      body: { ...validPayload, recipients: [] },
      headers: { Authorization: `Bearer ${NOTIFY_SECRET}` },
    });
    expect(emptyRecipients.status).toBe(400);
  });

  it('emails every recipient with release notes and a working signed download URL', async () => {
    const { sent, req } = createHarness();
    const res = await req('POST', '/api/android/release-notify', {
      body: validPayload,
      headers: { Authorization: `Bearer ${NOTIFY_SECRET}` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      sent: ['parent@example.test', 'kid1@example.test', 'kid2@example.test'],
      failed: [],
    });

    expect(sent).toHaveLength(3);
    expect(sent.map((x) => x.email)).toEqual([
      'parent@example.test',
      'kid1@example.test',
      'kid2@example.test',
    ]);
    const url = new URL(sent[0]!.release.downloadUrl);
    expect(url.pathname).toBe('/api/android/download');
    expect(url.searchParams.get('asset')).toBe('987654');
    expect(url.searchParams.get('name')).toBe('family-chores-v1.1.apk');
    expect(url.searchParams.get('sig')).toMatch(/^[0-9a-f]{64}$/);
    expect(sent[0]!.release.notesMarkdown).toContain('add push notifications');
  });

  it('returns 502 with per-recipient details if any email fails to send', async () => {
    const { req } = createHarness({ failEmails: new Set(['kid2@example.test']) });
    const res = await req('POST', '/api/android/release-notify', {
      body: validPayload,
      headers: { Authorization: `Bearer ${NOTIFY_SECRET}` },
    });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      ok: false,
      sent: ['parent@example.test', 'kid1@example.test'],
      failed: [{ email: 'kid2@example.test', error: 'E_RECIPIENT_PLAN_RESTRICTED' }],
    });
  });
});

describe('GET /api/android/download', () => {
  it('rejects missing, tampered, or expired signatures', async () => {
    const { req } = createHarness();
    const missing = await req('GET', '/api/android/download');
    expect(missing.status).toBe(403);

    const futureExp = Math.floor(Date.now() / 1000) + 3600;
    const validSig = await signAndroidDownload(
      env.AUTH_SECRET,
      123,
      'family-chores-v1.1.apk',
      futureExp,
    );
    const tampered = await req(
      'GET',
      `/api/android/download?asset=124&name=family-chores-v1.1.apk&exp=${futureExp}&sig=${validSig}`,
    );
    expect(tampered.status).toBe(403);

    const pastExp = Math.floor(Date.now() / 1000) - 10;
    const expiredSig = await signAndroidDownload(
      env.AUTH_SECRET,
      123,
      'family-chores-v1.1.apk',
      pastExp,
    );
    const expired = await req(
      'GET',
      `/api/android/download?asset=123&name=family-chores-v1.1.apk&exp=${pastExp}&sig=${expiredSig}`,
    );
    expect(expired.status).toBe(410);
  });

  it('returns JSON 500 when AUTH_SECRET is missing', async () => {
    const { req } = createHarness();
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const sig = 'a'.repeat(64);
    const res = await req(
      'GET',
      `/api/android/download?asset=555&name=family-chores-v1.1.apk&exp=${exp}&sig=${sig}`,
      { envOverrides: { AUTH_SECRET: '' } },
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal_error' });
  });

  it('proxies the private GitHub release asset without leaking the GitHub token to object storage', async () => {
    const calls: {
      url: string;
      headers: Headers;
      redirect?: RequestInit['redirect'];
      hasSignal: boolean;
    }[] = [];
    const apkBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]); // ZIP/APK magic header

    const fetcher: Fetcher = async (url, init) => {
      const headers = new Headers(init?.headers);
      calls.push({ url, headers, redirect: init?.redirect, hasSignal: init?.signal != null });
      if (url.startsWith('https://api.github.com/')) {
        return new Response(null, {
          status: 302,
          headers: {
            Location: 'https://objects.githubusercontent.com/signed-apk-download',
          },
        });
      }
      return new Response(apkBytes, {
        status: 200,
        headers: { 'Content-Length': String(apkBytes.byteLength) },
      });
    };

    const { req } = createHarness({ fetcher });
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const sig = await signAndroidDownload(env.AUTH_SECRET, 555, 'family-chores-v1.1.apk', exp);

    const res = await req(
      'GET',
      `/api/android/download?asset=555&name=family-chores-v1.1.apk&exp=${exp}&sig=${sig}`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/vnd.android.package-archive');
    expect(res.headers.get('Content-Disposition')).toBe(
      'attachment; filename="family-chores-v1.1.apk"',
    );
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(apkBytes);

    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe(`https://api.github.com/repos/${GH_REPO}/releases/assets/555`);
    expect(calls[0]!.headers.get('Authorization')).toBe(`Bearer ${GH_TOKEN}`);
    expect(calls[0]!.headers.get('Accept')).toBe('application/octet-stream');
    expect(calls[0]!.redirect).toBe('manual');
    expect(calls[0]!.hasSignal).toBe(true);

    expect(calls[1]!.url).toBe('https://objects.githubusercontent.com/signed-apk-download');
    expect(calls[1]!.headers.get('Authorization')).toBeNull();
    expect(calls[1]!.redirect).toBe('manual');
    expect(calls[1]!.hasSignal).toBe(true);
  });

  it('accepts release-assets.githubusercontent.com redirects and rejects untrusted redirect hosts', async () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const sig = await signAndroidDownload(env.AUTH_SECRET, 555, 'family-chores-v1.1.apk', exp);
    const path = `/api/android/download?asset=555&name=family-chores-v1.1.apk&exp=${exp}&sig=${sig}`;

    // Allowed host: release-assets.githubusercontent.com
    const okHarness = createHarness({
      fetcher: async (url) =>
        url.startsWith('https://api.github.com/')
          ? new Response(null, {
              status: 302,
              headers: { Location: 'https://release-assets.githubusercontent.com/asset.apk?sig=1' },
            })
          : new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
    });
    expect((await okHarness.req('GET', path)).status).toBe(200);

    // Untrusted redirect locations must never be fetched.
    const badLocations = [
      'https://evil.example/payload.apk',
      'http://objects.githubusercontent.com/insecure.apk',
      'https://user:pass@objects.githubusercontent.com/creds.apk',
      'https://objects.githubusercontent.com:8443/port.apk',
      'https://objects.githubusercontent.com.evil.example/spoof.apk',
      'not-a-valid-url',
    ];
    for (const badLocation of badLocations) {
      const fetchedUrls: string[] = [];
      const badHarness = createHarness({
        fetcher: async (url) => {
          fetchedUrls.push(url);
          return new Response(null, { status: 302, headers: { Location: badLocation } });
        },
      });
      const res = await badHarness.req('GET', path);
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: 'upstream_error' });
      expect(fetchedUrls).toHaveLength(1);
    }
  });

  it('caps redirect hops and maps upstream fetch errors to 502', async () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const sig = await signAndroidDownload(env.AUTH_SECRET, 555, 'family-chores-v1.1.apk', exp);
    const path = `/api/android/download?asset=555&name=family-chores-v1.1.apk&exp=${exp}&sig=${sig}`;

    let hops = 0;
    const loopHarness = createHarness({
      fetcher: async () => {
        hops += 1;
        return new Response(null, {
          status: 302,
          headers: { Location: `https://objects.githubusercontent.com/hop-${hops}` },
        });
      },
    });
    const loopRes = await loopHarness.req('GET', path);
    expect(loopRes.status).toBe(502);
    expect(hops).toBe(3); // 1 initial GitHub API fetch + 2 bounded redirects

    const timeoutHarness = createHarness({
      fetcher: async () => {
        throw new Error('The operation was aborted due to timeout');
      },
    });
    const timeoutRes = await timeoutHarness.req('GET', path);
    expect(timeoutRes.status).toBe(502);
    expect(timeoutRes.headers.get('Cache-Control')).toBe('no-store');
    expect(timeoutRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(await timeoutRes.json()).toEqual({ error: 'upstream_error' });

    // Once upstream headers arrive, the timeout timer is cleared so a slow download body can
    // continue streaming without getting aborted mid-transfer.
    let assetSignal: AbortSignal | undefined;
    const streamHarness = createHarness({
      fetcher: async (url, init) => {
        if (url.startsWith('https://api.github.com/')) {
          return new Response(null, {
            status: 302,
            headers: { Location: 'https://objects.githubusercontent.com/slow.apk' },
          });
        }
        assetSignal = init?.signal ?? undefined;
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
      },
    });
    const streamRes = await streamHarness.req('GET', path);
    expect(streamRes.status).toBe(200);
    expect(assetSignal).toBeDefined();
    expect(assetSignal?.aborted).toBe(false);
    expect(new Uint8Array(await streamRes.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it('returns 503 when GITHUB_RELEASE_TOKEN is not configured', async () => {
    const { req } = createHarness();
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const sig = await signAndroidDownload(env.AUTH_SECRET, 555, 'family-chores-v1.1.apk', exp);
    const res = await req(
      'GET',
      `/api/android/download?asset=555&name=family-chores-v1.1.apk&exp=${exp}&sig=${sig}`,
      { envOverrides: { GITHUB_RELEASE_TOKEN: '' } },
    );
    expect(res.status).toBe(503);
  });
});
