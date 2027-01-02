// Tests for open-source template configuration: household timezone switching, API env propagation,
// sound choice discovery, and legacy sound key normalization. Permanent. Run by `npm test`.
import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/worker';
import type { AppEnv } from '../../../src/worker/bindings';
import type { Mailer } from '../../../src/worker/services/mailer';
import {
  DEFAULT_TIME_ZONE,
  getTimeZone,
  localDate,
  setTimeZone,
} from '../../../src/worker/domain/recurrence';
import { signAndroidDownload } from '../../../src/worker/routes/androidRelease';
import { LEGACY_SOUND_MAP } from '../../../src/web/lib/legacySounds';
import { buildSoundChoices, normalizeSoundKey } from '../../../src/web/lib/soundCatalog';
import { resetAuthTables, signedIn } from '../../helpers';

const silentMailer: Mailer = {
  async sendLoginCode() {},
  async sendAndroidRelease() {},
};

describe('household timezone configuration', () => {
  afterEach(() => {
    setTimeZone(DEFAULT_TIME_ZONE);
  });

  it('switches the active household timezone and falls back safely on invalid values', () => {
    expect(getTimeZone()).toBe('America/New_York');
    // 2026-06-15T05:30:00Z is June 14 in Los Angeles (UTC-7) and June 15 in Tokyo (UTC+9).
    const instant = new Date('2026-06-15T05:30:00Z');

    setTimeZone('America/Los_Angeles');
    expect(getTimeZone()).toBe('America/Los_Angeles');
    expect(localDate(instant)).toBe('2026-06-14');

    setTimeZone('Asia/Tokyo');
    expect(getTimeZone()).toBe('Asia/Tokyo');
    expect(localDate(instant)).toBe('2026-06-15');

    setTimeZone('Not/A_Real_Zone');
    expect(getTimeZone()).toBe('America/New_York');
  });

  it('propagates HOUSEHOLD_TIME_ZONE from Worker env into GET /api/me', async () => {
    await resetAuthTables();
    const kid = await signedIn('kid', 'Maya');
    const app = createApp(silentMailer);
    const ctx = createExecutionContext();
    const res = await app.fetch(
      new Request('http://localhost/api/me', {
        headers: { Cookie: kid.cookie, Origin: 'http://localhost' },
      }),
      { ...env, HOUSEHOLD_TIME_ZONE: 'America/Chicago' } as AppEnv,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ timeZone: 'America/Chicago' });
  });

  it('returns 503 for APK downloads when GITHUB_REPO is missing or malformed', async () => {
    const app = createApp(silentMailer);
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const sig = await signAndroidDownload(env.AUTH_SECRET, 42, 'family-chores-v1.0.apk', exp);
    const url = `http://localhost/api/android/download?asset=42&name=family-chores-v1.0.apk&exp=${exp}&sig=${sig}`;

    for (const badRepo of ['', 'not-a-repo', 'owner/repo/extra']) {
      const ctx = createExecutionContext();
      const res = await app.fetch(
        new Request(url, { headers: { Origin: 'http://localhost' } }),
        {
          ...env,
          GITHUB_RELEASE_TOKEN: 'test-token',
          GITHUB_REPO: badRepo,
        } as AppEnv,
        ctx,
      );
      await waitOnExecutionContext(ctx);
      expect(res.status).toBe(503);
    }
  });
});

describe('sound choices and custom MP3 discovery', () => {
  it('uses built-in synthesized chimes when no MP3 files are present', () => {
    const choices = buildSoundChoices([]);
    expect(choices.map((c) => c.key)).toEqual(['coin', 'treasure', 'fanfare', 'celebrate']);
    expect(choices.every((c) => c.url === undefined)).toBe(true);
  });

  it('wires direct overrides and custom-*.mp3 additions', () => {
    const choices = buildSoundChoices([
      'coin.mp3',
      'custom-applause.mp3',
      'custom-level-up.mp3',
      'ignored.mp3',
    ]);
    expect(choices).toEqual([
      { key: 'coin', label: 'Coin chime', url: '/sounds/coin.mp3' },
      { key: 'treasure', label: 'Treasure sparkle' },
      { key: 'fanfare', label: 'Victory fanfare' },
      { key: 'celebrate', label: 'Celebration' },
      { key: 'custom-applause', label: 'Applause', url: '/sounds/custom-applause.mp3' },
      { key: 'custom-level-up', label: 'Level up', url: '/sounds/custom-level-up.mp3' },
    ]);
  });

  // The legacy map is household data (empty in the public template), so these checks follow it.
  it('wires household legacy private MP3s to their built-in slots', () => {
    for (const { slot, legacyFile } of Object.values(LEGACY_SOUND_MAP)) {
      const choice = buildSoundChoices([legacyFile]).find((c) => c.key === slot);
      expect(choice?.url).toBe(`/sounds/${legacyFile}`);
    }
  });

  it('normalizes legacy sound keys to their canonical slots', () => {
    for (const [key, { slot }] of Object.entries(LEGACY_SOUND_MAP)) {
      expect(normalizeSoundKey(key)).toBe(slot);
    }
    expect(normalizeSoundKey('random')).toBe('random');
    expect(normalizeSoundKey('custom-applause')).toBe('custom-applause');
    expect(normalizeSoundKey(null)).toBeNull();
  });
});
