// Tests for the rewards shop API: /api/admin/rewards, /api/admin/kids/:id/shop, /api/me/rewards
// and the parent's kid preview (ADRs 0010 and 0011). Permanent.
//
// Why: the shop is a catalog parents edit and kids read. These tests pin the rules that matter
// before buying exists: input limits, only active kids can be offered a reward, an edit replaces
// the kid list, archive hides but never deletes, the shop switch is one flag per kid, and one kid
// can never see a reward offered only to their sibling.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { LEGACY_SOUND_MAP } from '../../../src/web/lib/legacySounds';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;

interface RewardJson {
  id: number;
  title: string;
  description: string;
  priceCents: number;
  dailyLimit: number;
  oneTime: boolean;
  icon: string | null;
  imageVersion: number | null;
  sound: string | null;
  kids: { id: number; name: string }[];
  purchasedBy?: { kidId: number; name: string; status: 'pending' | 'approved' }[];
}

// A valid create body. Tests override single fields.
function body(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: 'Game time',
    description: '30 minutes on the console',
    priceCents: 200,
    dailyLimit: 2,
    kidIds: [ava.id, ben.id],
    ...extra,
  };
}

// Creates a reward through the real API and returns its id.
async function create(extra: Record<string, unknown> = {}): Promise<number> {
  const res = await call('POST', '/api/admin/rewards', { as: parent, body: body(extra) });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: number }).id;
}

// Reads the parent's list.
async function list(): Promise<RewardJson[]> {
  const res = await call('GET', '/api/admin/rewards', { as: parent });
  return ((await res.json()) as { rewards: RewardJson[] }).rewards;
}

// A kid's own shop.
async function shop(kid: Caller): Promise<{ rewards: RewardJson[]; shopEnabled: boolean }> {
  const res = await call('GET', '/api/me/rewards', { as: kid });
  expect(res.status).toBe(200);
  return (await res.json()) as { rewards: RewardJson[]; shopEnabled: boolean };
}

describe('rewards', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  describe('create and read', () => {
    it('creates a reward with its kids and reads it back', async () => {
      const id = await create({ icon: 'game-console' });
      const rewards = await list();
      expect(rewards).toHaveLength(1);
      expect(rewards[0]).toMatchObject({
        id,
        title: 'Game time',
        priceCents: 200,
        dailyLimit: 2,
        icon: 'game-console',
      });
      expect(rewards[0]!.kids.map((k) => k.name)).toEqual(['Ava', 'Ben']);
      const one = await call('GET', `/api/admin/rewards/${id}`, { as: parent });
      expect(one.status).toBe(200);
    });

    it('applies defaults: no description, a limit of 1, no icon and no sound', async () => {
      await create({ description: undefined, dailyLimit: undefined });
      expect(await list()).toMatchObject([
        { description: '', dailyLimit: 1, icon: null, sound: null },
      ]);
    });

    it('stores a sound, replaces it on edit, and a kid sees it on their own shop', async () => {
      const id = await create({ sound: 'coin' });
      const read = async () => (await list()).find((r) => r.id === id)?.sound;
      expect(await read()).toBe('coin');
      expect((await shop(ava)).rewards[0]?.sound).toBe('coin');

      const put = (extra: Record<string, unknown>) =>
        call('PUT', `/api/admin/rewards/${id}`, { as: parent, body: body(extra) });
      expect((await put({ sound: 'treasure' })).status).toBe(200);
      expect(await read()).toBe('treasure');
      // Built-in sounds, custom-* MP3 keys, household legacy aliases, and "random" are accepted.
      for (const key of [
        'fanfare',
        'celebrate',
        'custom-applause',
        ...Object.keys(LEGACY_SOUND_MAP),
        'random',
      ]) {
        expect((await put({ sound: key })).status).toBe(200);
        expect(await read()).toBe(key);
      }
      // PUT replaces the whole reward, so a body with no sound, or null, clears it.
      expect((await put({ sound: null })).status).toBe(200);
      expect(await read()).toBeNull();
    });

    it('lists rewards A to Z', async () => {
      await create({ title: 'Movie night' });
      await create({ title: 'ice cream' });
      await create({ title: 'Game time' });
      expect((await list()).map((r) => r.title)).toEqual(['Game time', 'ice cream', 'Movie night']);
    });

    it('returns 404 for an unknown reward and 400 for a bad id', async () => {
      expect((await call('GET', '/api/admin/rewards/999', { as: parent })).status).toBe(404);
      expect((await call('GET', '/api/admin/rewards/abc', { as: parent })).status).toBe(400);
    });
  });

  describe('validation', () => {
    const bad: [string, Record<string, unknown>][] = [
      ['an empty title', { title: '   ' }],
      ['a long title', { title: 'x'.repeat(81) }],
      ['a long description', { description: 'x'.repeat(501) }],
      ['a free reward', { priceCents: 0 }],
      ['a fractional price', { priceCents: 1.5 }],
      ['an enormous price', { priceCents: 1_000_001 }],
      ['a price as text', { priceCents: '200' }],
      ['a non-boolean oneTime flag', { oneTime: 'yes' }],
      ['a zero daily limit', { dailyLimit: 0 }],
      ['a daily limit above 50', { dailyLimit: 51 }],
      ['an icon with capitals', { icon: 'Game' }],
      ['an icon that is too long', { icon: 'a'.repeat(41) }],
      ['an unknown sound', { sound: 'airhorn' }],
      ['a sound as a number', { sound: 1 }],
      ['no kids', { kidIds: [] }],
      ['kid ids as text', { kidIds: ['1'] }],
    ];
    for (const [name, extra] of bad) {
      it(`rejects ${name}`, async () => {
        const res = await call('POST', '/api/admin/rewards', { as: parent, body: body(extra) });
        expect(res.status).toBe(400);
        expect(await list()).toHaveLength(0);
      });
    }

    it('rejects a body that is not an object', async () => {
      const res = await call('POST', '/api/admin/rewards', { as: parent, body: [] });
      expect(res.status).toBe(400);
    });

    it('refuses a parent id as a kid', async () => {
      const res = await call('POST', '/api/admin/rewards', {
        as: parent,
        body: body({ kidIds: [parent.id] }),
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_kid');
    });

    it('refuses a deactivated kid', async () => {
      await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(ben.id).run();
      const res = await call('POST', '/api/admin/rewards', { as: parent, body: body() });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_kid');
    });
  });

  describe('edit and archive', () => {
    it('replaces the details and the kid list', async () => {
      const id = await create();
      const res = await call('PUT', `/api/admin/rewards/${id}`, {
        as: parent,
        body: body({ title: 'Movie night', priceCents: 500, dailyLimit: 1, kidIds: [ben.id] }),
      });
      expect(res.status).toBe(200);
      const [reward] = await list();
      expect(reward).toMatchObject({ title: 'Movie night', priceCents: 500, dailyLimit: 1 });
      expect(reward!.kids.map((k) => k.name)).toEqual(['Ben']);
      expect((await shop(ava)).rewards).toHaveLength(0);
      expect((await shop(ben)).rewards).toHaveLength(1);
    });

    it('returns 404 when editing an unknown or archived reward', async () => {
      const id = await create();
      await call('POST', `/api/admin/rewards/${id}/archive`, { as: parent });
      expect(
        (await call('PUT', `/api/admin/rewards/${id}`, { as: parent, body: body() })).status,
      ).toBe(404);
      expect(
        (await call('PUT', '/api/admin/rewards/999', { as: parent, body: body() })).status,
      ).toBe(404);
    });

    it('rejects an invalid edit without changing the reward', async () => {
      const id = await create();
      const res = await call('PUT', `/api/admin/rewards/${id}`, {
        as: parent,
        body: body({ priceCents: 0 }),
      });
      expect(res.status).toBe(400);
      expect((await list())[0]!.priceCents).toBe(200);
    });

    it('archives a reward: hidden from both lists but still in the database', async () => {
      const id = await create();
      const res = await call('POST', `/api/admin/rewards/${id}/archive`, { as: parent });
      expect(res.status).toBe(200);
      expect(await list()).toHaveLength(0);
      expect((await shop(ava)).rewards).toHaveLength(0);
      const row = await env.DB.prepare('SELECT archived FROM rewards WHERE id = ?')
        .bind(id)
        .first<{ archived: number }>();
      expect(row?.archived).toBe(1);
    });

    it('returns 404 when archiving twice or an unknown id', async () => {
      const id = await create();
      await call('POST', `/api/admin/rewards/${id}/archive`, { as: parent });
      expect((await call('POST', `/api/admin/rewards/${id}/archive`, { as: parent })).status).toBe(
        404,
      );
      expect((await call('POST', '/api/admin/rewards/999/archive', { as: parent })).status).toBe(
        404,
      );
    });
  });

  describe('the per-kid shop switch (ADR 0011)', () => {
    // The shop flag for one kid, as the parent's list reports it.
    async function shops(): Promise<{ kidId: number; name: string; enabled: boolean }[]> {
      const res = await call('GET', '/api/admin/rewards', { as: parent });
      return ((await res.json()) as { shops: { kidId: number; name: string; enabled: boolean }[] })
        .shops;
    }

    it('is open for every active kid by default and the parent list reports it', async () => {
      expect(await shops()).toEqual([
        { kidId: ava.id, name: 'Ava', enabled: true },
        { kidId: ben.id, name: 'Ben', enabled: true },
      ]);
    });

    it('closes and reopens one kid, for the kid and for the preview', async () => {
      await create();
      const close = await call('PUT', `/api/admin/kids/${ava.id}/shop`, {
        as: parent,
        body: { enabled: false },
      });
      expect(close.status).toBe(200);
      expect(await close.json()).toEqual({ shopEnabled: false });
      expect((await shop(ava)).shopEnabled).toBe(false);
      const preview = await call('GET', `/api/admin/kids/${ava.id}/rewards`, { as: parent });
      expect(((await preview.json()) as { shopEnabled: boolean }).shopEnabled).toBe(false);

      await call('PUT', `/api/admin/kids/${ava.id}/shop`, { as: parent, body: { enabled: true } });
      expect((await shop(ava)).shopEnabled).toBe(true);
    });

    it('leaves the sibling shop open when one kid is closed', async () => {
      await call('PUT', `/api/admin/kids/${ava.id}/shop`, { as: parent, body: { enabled: false } });
      expect((await shop(ava)).shopEnabled).toBe(false);
      expect((await shop(ben)).shopEnabled).toBe(true);
      expect((await shops()).map((s) => s.enabled)).toEqual([false, true]);
    });

    it('keeps the rewards when a shop is closed', async () => {
      await create();
      await call('PUT', `/api/admin/kids/${ava.id}/shop`, { as: parent, body: { enabled: false } });
      expect(await list()).toHaveLength(1);
      expect((await shop(ava)).rewards).toHaveLength(1);
    });

    it('rejects anything but a boolean', async () => {
      for (const bodyValue of [{ enabled: 'no' }, { enabled: 0 }, {}, []]) {
        const res = await call('PUT', `/api/admin/kids/${ava.id}/shop`, {
          as: parent,
          body: bodyValue,
        });
        expect(res.status).toBe(400);
      }
    });

    it('returns 404 for a parent, an unknown kid or a deactivated kid', async () => {
      await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(ben.id).run();
      for (const id of [parent.id, 999, ben.id]) {
        const res = await call('PUT', `/api/admin/kids/${id}/shop`, {
          as: parent,
          body: { enabled: false },
        });
        expect(res.status, `kid ${id}`).toBe(404);
      }
      expect((await shops()).map((s) => s.kidId)).toEqual([ava.id]);
    });
  });

  describe('what a kid sees', () => {
    it('shows only rewards offered to that kid (sibling isolation)', async () => {
      await create({ title: 'For Ava', kidIds: [ava.id] });
      await create({ title: 'For Ben', kidIds: [ben.id] });
      await create({ title: 'For both' });
      expect((await shop(ava)).rewards.map((r) => r.title)).toEqual(['For Ava', 'For both']);
      expect((await shop(ben)).rewards.map((r) => r.title)).toEqual(['For Ben', 'For both']);
    });

    it('does not tell a kid which other kids may buy a reward', async () => {
      await create();
      const [reward] = (await shop(ava)).rewards;
      expect(reward).not.toHaveProperty('kids');
    });

    it('gives a parent an empty shop of their own', async () => {
      await create();
      const res = await call('GET', '/api/me/rewards', { as: parent });
      expect(await res.json()).toEqual({
        rewards: [],
        shopEnabled: true,
        availableCents: 0,
        pending: [],
        bought: [],
        reservedCents: 0,
      });
    });

    it('lets a parent preview one kid, and only a real active kid', async () => {
      await create({ title: 'For Ava', kidIds: [ava.id] });
      const res = await call('GET', `/api/admin/kids/${ava.id}/rewards`, { as: parent });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { rewards: unknown[] }).rewards).toHaveLength(1);
      const ben404 = await call('GET', `/api/admin/kids/${ben.id}/rewards`, { as: parent });
      expect(((await ben404.json()) as { rewards: unknown[] }).rewards).toHaveLength(0);
      expect(
        (await call('GET', `/api/admin/kids/${parent.id}/rewards`, { as: parent })).status,
      ).toBe(404);
      expect((await call('GET', '/api/admin/kids/999/rewards', { as: parent })).status).toBe(404);
    });
  });

  describe('who may call', () => {
    it('keeps every admin reward route away from kids', async () => {
      const id = await create();
      const calls: [string, string, unknown?][] = [
        ['GET', '/api/admin/rewards'],
        ['GET', `/api/admin/rewards/${id}`],
        ['POST', '/api/admin/rewards', body()],
        ['PUT', `/api/admin/rewards/${id}`, body()],
        ['POST', `/api/admin/rewards/${id}/archive`],
        ['PUT', `/api/admin/kids/${ava.id}/shop`, { enabled: false }],
        ['GET', `/api/admin/kids/${ava.id}/rewards`],
      ];
      for (const [method, path, payload] of calls) {
        const res = await call(method, path, { as: ava, body: payload });
        expect(res.status, `${method} ${path}`).toBe(403);
      }
      expect((await shop(ava)).shopEnabled).toBe(true);
    });

    it('requires sign-in for the kid shop', async () => {
      expect((await call('GET', '/api/me/rewards')).status).toBe(401);
    });
  });
});
