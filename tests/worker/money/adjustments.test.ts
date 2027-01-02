// Tests for ad-hoc add and deduct money: the parent route and the kid's Home list. Permanent.
//
// Why: ADR 0020 lets a parent add or take money at any time (spec 5.6). The rules to protect:
// a reason is mandatory, a deduct never takes more than the kid has available (balance minus
// reserved), a retry applies once, the ledger and the cached balance move together, a sibling is
// never touched, only a parent can do it, and the adjustment shows on the kid's Home history.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { createReward } from '../../../src/worker/repositories/rewards';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;

// The parent taps Add or Deduct for a kid, with a clientId the device would have made up.
function adjust(
  kidId: number,
  body: Record<string, unknown>,
  as: Caller = parent,
): Promise<Response> {
  return call('POST', `/api/admin/kids/${kidId}/adjustments`, { as, body });
}

// A valid body with the given overrides.
function valid(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    clientId: 'client-adjust-01',
    direction: 'add',
    amountCents: 500,
    reason: 'Bonus',
    ...over,
  };
}

// The kid's cached balance and reserved total.
async function money(kidId: number): Promise<{ balance: number; reserved: number }> {
  const row = await env.DB.prepare('SELECT balance_cents, reserved_cents FROM users WHERE id = ?')
    .bind(kidId)
    .first<{ balance_cents: number; reserved_cents: number }>();
  return { balance: row?.balance_cents ?? 0, reserved: row?.reserved_cents ?? 0 };
}

// The sum of the kid's ledger rows, to compare with the cache (invariant I1).
async function ledgerSum(kidId: number): Promise<number> {
  const row = await env.DB.prepare(
    'SELECT COALESCE(SUM(delta_cents), 0) AS total FROM point_ledger WHERE kid_id = ?',
  )
    .bind(kidId)
    .first<{ total: number }>();
  return row?.total ?? 0;
}

// Reads the error code out of a failed answer.
async function errorOf(res: Response): Promise<string> {
  return ((await res.json()) as { error: string }).error;
}

describe('ad-hoc adjustments', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  describe('adding money', () => {
    it('writes the adjustment and a matching ledger row, and answers 201', async () => {
      const res = await adjust(ava.id, valid({ note: '  great week  ' }));
      expect(res.status).toBe(201);
      expect(await money(ava.id)).toEqual({ balance: 500, reserved: 0 });
      const ledger = await env.DB.prepare(
        `SELECT kid_id, delta_cents, type, ref_type, reason, note, actor_id FROM point_ledger`,
      ).first();
      expect(ledger).toEqual({
        kid_id: ava.id,
        delta_cents: 500,
        type: 'adjustment',
        ref_type: 'adjustment',
        reason: 'Bonus',
        note: 'great week',
        actor_id: parent.id,
      });
      const { id } = (await res.json()) as { id: number };
      const ref = await env.DB.prepare('SELECT ref_id FROM point_ledger').first<{
        ref_id: number;
      }>();
      expect(ref?.ref_id).toBe(id);
    });

    it('keeps the cached balance equal to the ledger sum', async () => {
      await adjust(ava.id, valid({ clientId: 'client-sum-0001', amountCents: 700 }));
      await adjust(
        ava.id,
        valid({ clientId: 'client-sum-0002', direction: 'deduct', amountCents: 250 }),
      );
      expect((await money(ava.id)).balance).toBe(450);
      expect(await ledgerSum(ava.id)).toBe(450);
    });

    it('does not touch a sibling', async () => {
      await adjust(ava.id, valid());
      expect(await money(ben.id)).toEqual({ balance: 0, reserved: 0 });
      expect(await ledgerSum(ben.id)).toBe(0);
    });
  });

  describe('taking money away', () => {
    it('writes a negative ledger row', async () => {
      await adjust(ava.id, valid({ clientId: 'client-fund-0001', amountCents: 1000 }));
      const res = await adjust(
        ava.id,
        valid({ clientId: 'client-take-0001', direction: 'deduct', amountCents: 400 }),
      );
      expect(res.status).toBe(201);
      expect(await money(ava.id)).toEqual({ balance: 600, reserved: 0 });
    });

    it('may take exactly everything that is available', async () => {
      await adjust(ava.id, valid({ clientId: 'client-fund-0002', amountCents: 300 }));
      const res = await adjust(
        ava.id,
        valid({ clientId: 'client-take-0002', direction: 'deduct', amountCents: 300 }),
      );
      expect(res.status).toBe(201);
      expect((await money(ava.id)).balance).toBe(0);
    });

    it('refuses more than the kid has, with 409 insufficient and no change', async () => {
      await adjust(ava.id, valid({ clientId: 'client-fund-0003', amountCents: 300 }));
      const res = await adjust(
        ava.id,
        valid({ clientId: 'client-take-0003', direction: 'deduct', amountCents: 301 }),
      );
      expect(res.status).toBe(409);
      expect(await errorOf(res)).toBe('insufficient');
      expect(await money(ava.id)).toEqual({ balance: 300, reserved: 0 });
      expect(await ledgerSum(ava.id)).toBe(300);
    });

    it('cannot take money a pending purchase has reserved', async () => {
      await adjust(ava.id, valid({ clientId: 'client-fund-0004', amountCents: 500 }));
      const rewardId = await createReward(env.DB, {
        title: 'Game time',
        description: '',
        priceCents: 300,
        dailyLimit: 1,
        icon: null,
        kidIds: [ava.id],
        now: 1,
      });
      const bought = await call('POST', `/api/me/rewards/${rewardId}/request`, {
        as: ava,
        body: { clientId: 'client-buy-00001' },
      });
      expect(bought.status).toBe(201);
      // 500 balance, 300 reserved: only 200 is available.
      const tooMuch = await adjust(
        ava.id,
        valid({ clientId: 'client-take-0004', direction: 'deduct', amountCents: 201 }),
      );
      expect(tooMuch.status).toBe(409);
      const fits = await adjust(
        ava.id,
        valid({ clientId: 'client-take-0005', direction: 'deduct', amountCents: 200 }),
      );
      expect(fits.status).toBe(201);
      expect(await money(ava.id)).toEqual({ balance: 300, reserved: 300 });
    });

    it('never leaves a balance below zero', async () => {
      const res = await adjust(
        ava.id,
        valid({ clientId: 'client-take-0006', direction: 'deduct', amountCents: 1 }),
      );
      expect(res.status).toBe(409);
      expect((await money(ava.id)).balance).toBe(0);
    });
  });

  describe('a retried tap', () => {
    it('applies once and answers 200 the second time', async () => {
      expect((await adjust(ava.id, valid())).status).toBe(201);
      const again = await adjust(ava.id, valid());
      expect(again.status).toBe(200);
      expect(((await again.json()) as { replay: boolean }).replay).toBe(true);
      expect(await money(ava.id)).toEqual({ balance: 500, reserved: 0 });
      const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM adjustments').first<{
        n: number;
      }>();
      expect(count?.n).toBe(1);
    });

    it('returns 409 client_id_conflict when a clientId is reused for another kid or amount', async () => {
      expect((await adjust(ava.id, valid())).status).toBe(201);
      const otherKid = await adjust(ben.id, valid());
      expect(otherKid.status).toBe(409);
      expect(await otherKid.json()).toEqual({ error: 'client_id_conflict' });
      expect(await money(ben.id)).toEqual({ balance: 0, reserved: 0 });

      const otherAmount = await adjust(ava.id, valid({ amountCents: 600 }));
      expect(otherAmount.status).toBe(409);
      expect(await otherAmount.json()).toEqual({ error: 'client_id_conflict' });
      expect(await money(ava.id)).toEqual({ balance: 500, reserved: 0 });
    });
  });

  describe('input checks', () => {
    it('requires a reason', async () => {
      expect((await adjust(ava.id, valid({ reason: '' }))).status).toBe(400);
      expect((await adjust(ava.id, valid({ reason: '   ' }))).status).toBe(400);
      const noReason: Record<string, unknown> = valid();
      delete noReason.reason;
      expect((await adjust(ava.id, noReason)).status).toBe(400);
      expect(await ledgerSum(ava.id)).toBe(0);
    });

    it('rejects a reason or note that is too long', async () => {
      expect((await adjust(ava.id, valid({ reason: 'x'.repeat(101) }))).status).toBe(400);
      expect((await adjust(ava.id, valid({ note: 'x'.repeat(501) }))).status).toBe(400);
    });

    it('rejects a bad amount', async () => {
      for (const amountCents of [0, -5, 1.5, 100_001, '500', null]) {
        expect((await adjust(ava.id, valid({ amountCents }))).status).toBe(400);
      }
    });

    it('rejects a bad direction or clientId', async () => {
      expect((await adjust(ava.id, valid({ direction: 'up' }))).status).toBe(400);
      expect((await adjust(ava.id, valid({ clientId: 'short' }))).status).toBe(400);
      expect((await adjust(ava.id, valid({ clientId: 'x'.repeat(65) }))).status).toBe(400);
    });

    it('answers 400 for a bad kid id and a missing body', async () => {
      expect((await adjust(0, valid())).status).toBe(400);
      const res = await call('POST', `/api/admin/kids/${ava.id}/adjustments`, { as: parent });
      expect(res.status).toBe(400);
    });

    it('answers 404 for an unknown kid, a parent id and a deactivated kid', async () => {
      expect((await adjust(999999, valid())).status).toBe(404);
      expect((await adjust(parent.id, valid())).status).toBe(404);
      await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(ben.id).run();
      expect((await adjust(ben.id, valid())).status).toBe(404);
    });
  });

  describe('who may adjust', () => {
    it('refuses a kid, even for their own id', async () => {
      expect((await adjust(ava.id, valid(), ava)).status).toBe(403);
      expect(await money(ava.id)).toEqual({ balance: 0, reserved: 0 });
    });
  });

  describe('append-only ledger', () => {
    it('never rewrites or removes an earlier ledger row', async () => {
      await adjust(ava.id, valid({ clientId: 'client-log-00001' }));
      const before = await env.DB.prepare('SELECT * FROM point_ledger').all();
      await adjust(
        ava.id,
        valid({ clientId: 'client-log-00002', direction: 'deduct', amountCents: 100 }),
      );
      const after = await env.DB.prepare('SELECT * FROM point_ledger ORDER BY id').all();
      expect(after.results.slice(0, before.results.length)).toEqual(before.results);
      expect(after.results).toHaveLength(2);
    });
  });

  describe("on the kid's Home", () => {
    it('lists adjustments newest first, with the reason, note and sign', async () => {
      await adjust(ava.id, valid({ clientId: 'client-home-0001', note: 'Cleaned the car' }));
      await adjust(
        ava.id,
        valid({
          clientId: 'client-home-0002',
          direction: 'deduct',
          amountCents: 100,
          reason: 'Broke a cup',
        }),
      );
      const res = await call('GET', '/api/me/home', { as: ava });
      const { adjustments } = (await res.json()) as {
        adjustments: { deltaCents: number; reason: string; note: string | null; at: number }[];
      };
      expect(adjustments.map((a) => [a.deltaCents, a.reason, a.note])).toEqual([
        [-100, 'Broke a cup', null],
        [500, 'Bonus', 'Cleaned the car'],
      ]);
    });

    it("never shows a sibling's adjustments", async () => {
      await adjust(ben.id, valid());
      const res = await call('GET', '/api/me/home', { as: ava });
      expect(((await res.json()) as { adjustments: unknown[] }).adjustments).toEqual([]);
    });

    it('leaves out adjustments older than 30 days', async () => {
      await adjust(ava.id, valid());
      const old = Math.floor(Date.now() / 1000) - 31 * 24 * 60 * 60;
      await env.DB.prepare('UPDATE adjustments SET created_at = ?').bind(old).run();
      const res = await call('GET', '/api/me/home', { as: ava });
      expect(((await res.json()) as { adjustments: unknown[] }).adjustments).toEqual([]);
    });

    it('shows in the parent "View as kid" Home too', async () => {
      await adjust(ava.id, valid());
      const res = await call('GET', `/api/admin/kids/${ava.id}/home`, { as: parent });
      expect(((await res.json()) as { adjustments: unknown[] }).adjustments).toHaveLength(1);
    });
  });
});
