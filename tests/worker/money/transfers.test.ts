// Tests for kid-to-kid transfers: the kid routes, the parent decision routes and both Home lists.
// Permanent.
//
// Why: ADR 0021 lets a kid ask to send money to the other kid, and a parent approves it. The rules
// to protect: the amount is reserved at once (I2, I3), a retry applies once, approval writes one
// debit and one credit together and never twice (I1, I4), a sibling never sees anything but the
// other kid's name, the recipient sees it only once approved, only a kid can send, and a decided
// transfer cannot be flipped.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { createReward } from '../../../src/worker/repositories/rewards';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;

// Gives a kid money through the parent adjustment route, the way a real household would.
async function fund(kid: Caller, cents: number): Promise<void> {
  const res = await call('POST', `/api/admin/kids/${kid.id}/adjustments`, {
    as: parent,
    body: {
      clientId: `fund-${kid.id}-${cents}`,
      direction: 'add',
      amountCents: cents,
      reason: 'x',
    },
  });
  expect(res.status).toBe(201);
}

// A valid Send money body with the given overrides.
function valid(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { toKidId: ben.id, amountCents: 300, clientId: 'client-send-01', ...over };
}

// The kid taps Send money.
function send(body: Record<string, unknown>, as: Caller = ava): Promise<Response> {
  return call('POST', '/api/me/transfers', { as, body });
}

// Sends a valid transfer and returns its id.
async function sendOk(over: Record<string, unknown> = {}): Promise<number> {
  const res = await send(valid(over));
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: number }).id;
}

// The parent decides a transfer.
function decide(id: number, action: 'approve' | 'reject', body?: unknown): Promise<Response> {
  return call('POST', `/api/admin/transfers/${id}/${action}`, { as: parent, body });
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

// The transfer list a kid sees on Home.
async function homeTransfers(kid: Caller): Promise<Record<string, unknown>[]> {
  const res = await call('GET', '/api/me/home', { as: kid });
  return ((await res.json()) as { transfers: Record<string, unknown>[] }).transfers;
}

describe('kid-to-kid transfers', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
    await fund(ava, 1000);
  });

  describe('recipients', () => {
    it('lists the other kids with an id and a name only', async () => {
      const res = await call('GET', '/api/me/transfer-recipients', { as: ava });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ recipients: [{ id: ben.id, displayName: 'Ben' }] });
    });

    it('answers 404 to a parent', async () => {
      const res = await call('GET', '/api/me/transfer-recipients', { as: parent });
      expect(res.status).toBe(404);
    });
  });

  describe('sending', () => {
    it('answers 201, reserves the amount and moves no money yet', async () => {
      const res = await send(valid({ comment: '  for the game  ' }));
      expect(res.status).toBe(201);
      expect(await money(ava.id)).toEqual({ balance: 1000, reserved: 300 });
      expect(await money(ben.id)).toEqual({ balance: 0, reserved: 0 });
      const row = await env.DB.prepare('SELECT status, comment FROM transfers').first();
      expect(row).toEqual({ status: 'pending', comment: 'for the game' });
    });

    it('applies a double tap once and answers the replay with 200', async () => {
      const first = await send(valid());
      const again = await send(valid());
      expect(first.status).toBe(201);
      expect(again.status).toBe(200);
      expect(await again.json()).toMatchObject({ replay: true, approved: false });
      expect(await money(ava.id)).toEqual({ balance: 1000, reserved: 300 });
      const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM transfers').first<{
        n: number;
      }>();
      expect(count?.n).toBe(1);
    });

    it('returns 409 client_id_conflict when a clientId is reused for a different sender or amount', async () => {
      await fund(ben, 1000);
      expect((await send(valid())).status).toBe(201);

      const otherAmount = await send(valid({ amountCents: 400 }));
      expect(otherAmount.status).toBe(409);
      expect(await errorOf(otherAmount)).toBe('client_id_conflict');

      const otherSender = await send(valid({ toKidId: ava.id }), ben);
      expect(otherSender.status).toBe(409);
      expect(await errorOf(otherSender)).toBe('client_id_conflict');
    });

    it('refuses when available money is too low, counting what is already reserved', async () => {
      await sendOk({ amountCents: 800, clientId: 'client-send-big' });
      const res = await send(valid({ amountCents: 300, clientId: 'client-send-02' }));
      expect(res.status).toBe(409);
      expect(await errorOf(res)).toBe('insufficient');
      expect(await money(ava.id)).toEqual({ balance: 1000, reserved: 800 });
    });

    it('lets a kid send exactly all the money they have', async () => {
      expect((await send(valid({ amountCents: 1000 }))).status).toBe(201);
      expect(await money(ava.id)).toEqual({ balance: 1000, reserved: 1000 });
    });

    it('refuses to send to yourself', async () => {
      const res = await send(valid({ toKidId: ava.id }));
      expect(res.status).toBe(404);
      expect(await money(ava.id)).toEqual({ balance: 1000, reserved: 0 });
    });

    it('answers 404 for a parent or a made-up recipient', async () => {
      expect((await send(valid({ toKidId: parent.id }))).status).toBe(404);
      expect((await send(valid({ toKidId: 999999, clientId: 'client-send-03' }))).status).toBe(404);
    });

    it('answers 404 for a deactivated recipient', async () => {
      await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(ben.id).run();
      expect((await send(valid())).status).toBe(404);
    });

    it('answers 404 to a parent, even one previewing a kid', async () => {
      expect((await send(valid(), parent)).status).toBe(404);
    });

    it('rejects a bad body with 400', async () => {
      for (const bad of [
        valid({ amountCents: 0 }),
        valid({ amountCents: -5 }),
        valid({ amountCents: 1.5 }),
        valid({ amountCents: 100_001 }),
        valid({ toKidId: 'ben' }),
        valid({ clientId: 'short' }),
        valid({ comment: 'x'.repeat(501) }),
        valid({ comment: 5 }),
      ]) {
        expect((await send(bad)).status).toBe(400);
      }
      expect(await money(ava.id)).toEqual({ balance: 1000, reserved: 0 });
    });

    it('needs a signed-in kid', async () => {
      const res = await call('POST', '/api/me/transfers', { body: valid() });
      expect(res.status).toBe(401);
    });
  });

  describe('cancelling', () => {
    it('frees the reserved money', async () => {
      const id = await sendOk();
      const res = await call('POST', `/api/me/transfers/${id}/cancel`, { as: ava });
      expect(res.status).toBe(200);
      expect(await money(ava.id)).toEqual({ balance: 1000, reserved: 0 });
      expect(await homeTransfers(ava)).toEqual([]);
    });

    it("answers 404 for the recipient's or a parent's cancel", async () => {
      const id = await sendOk();
      expect((await call('POST', `/api/me/transfers/${id}/cancel`, { as: ben })).status).toBe(404);
      expect((await call('POST', `/api/me/transfers/${id}/cancel`, { as: parent })).status).toBe(
        404,
      );
      expect(await money(ava.id)).toEqual({ balance: 1000, reserved: 300 });
    });

    it('answers 409 not_pending after a parent has decided', async () => {
      const id = await sendOk();
      await decide(id, 'approve');
      const res = await call('POST', `/api/me/transfers/${id}/cancel`, { as: ava });
      expect(res.status).toBe(409);
      expect(await errorOf(res)).toBe('not_pending');
    });
  });

  describe('approving', () => {
    it('writes one debit and one credit and keeps the cache in step', async () => {
      const id = await sendOk({ comment: 'thanks for lunch' });
      const res = await decide(id, 'approve', { comment: 'nice' });
      expect(res.status).toBe(200);
      expect(await money(ava.id)).toEqual({ balance: 700, reserved: 0 });
      expect(await money(ben.id)).toEqual({ balance: 300, reserved: 0 });
      expect(await ledgerSum(ava.id)).toBe(700);
      expect(await ledgerSum(ben.id)).toBe(300);
      const { results } = await env.DB.prepare(
        `SELECT kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id
         FROM point_ledger WHERE ref_type LIKE 'transfer_%' ORDER BY ref_type`,
      ).all();
      expect(results).toEqual([
        {
          kid_id: ben.id,
          delta_cents: 300,
          type: 'adjustment',
          ref_type: 'transfer_in',
          ref_id: id,
          reason: 'Transfer',
          note: 'thanks for lunch',
          actor_id: parent.id,
        },
        {
          kid_id: ava.id,
          delta_cents: -300,
          type: 'adjustment',
          ref_type: 'transfer_out',
          ref_id: id,
          reason: 'Transfer',
          note: 'thanks for lunch',
          actor_id: parent.id,
        },
      ]);
    });

    it('pays once even when approved twice at the same time', async () => {
      const id = await sendOk();
      const [a, b] = await Promise.all([decide(id, 'approve'), decide(id, 'approve')]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      expect(await money(ava.id)).toEqual({ balance: 700, reserved: 0 });
      expect(await money(ben.id)).toEqual({ balance: 300, reserved: 0 });
    });

    it('is blocked when the sender no longer has the money, and stays pending', async () => {
      const id = await sendOk({ amountCents: 800 });
      // A parent takes money away; available (1000 - 800) allows 200, the balance drops to 500.
      const take = await call('POST', `/api/admin/kids/${ava.id}/adjustments`, {
        as: parent,
        body: { clientId: 'take-away-01', direction: 'deduct', amountCents: 200, reason: 'x' },
      });
      expect(take.status).toBe(201);
      await env.DB.prepare('UPDATE users SET balance_cents = 500 WHERE id = ?').bind(ava.id).run();
      const res = await decide(id, 'approve');
      expect(res.status).toBe(409);
      expect(await errorOf(res)).toBe('insufficient');
      expect(await money(ben.id)).toEqual({ balance: 0, reserved: 0 });
      const row = await env.DB.prepare('SELECT status FROM transfers').first();
      expect(row).toEqual({ status: 'pending' });
      // The parent can still refuse it.
      expect((await decide(id, 'reject')).status).toBe(200);
    });

    it('is blocked when the recipient is no longer an active kid', async () => {
      const id = await sendOk();
      await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(ben.id).run();
      const res = await decide(id, 'approve');
      expect(res.status).toBe(409);
      expect(await errorOf(res)).toBe('recipient_unavailable');
      expect(await money(ava.id)).toEqual({ balance: 1000, reserved: 300 });
    });

    it('answers 404 for an unknown id and 400 for a bad body', async () => {
      expect((await decide(999999, 'approve')).status).toBe(404);
      const id = await sendOk();
      expect((await decide(id, 'approve', { comment: 'x'.repeat(501) })).status).toBe(400);
    });
  });

  describe('rejecting', () => {
    it('releases the reservation and moves nothing', async () => {
      const id = await sendOk();
      const res = await decide(id, 'reject', { comment: 'not this week' });
      expect(res.status).toBe(200);
      expect(await money(ava.id)).toEqual({ balance: 1000, reserved: 0 });
      expect(await money(ben.id)).toEqual({ balance: 0, reserved: 0 });
      const count = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM point_ledger WHERE ref_type LIKE 'transfer_%'`,
      ).first<{ n: number }>();
      expect(count?.n).toBe(0);
    });

    it('cannot flip a decided transfer', async () => {
      const id = await sendOk();
      await decide(id, 'approve');
      const res = await decide(id, 'reject');
      expect(res.status).toBe(409);
      expect(await errorOf(res)).toBe('not_pending');
      expect(await money(ava.id)).toEqual({ balance: 700, reserved: 0 });
    });
  });

  describe('reserved money', () => {
    it('adds pending purchases and pending transfers together', async () => {
      const reward = await createReward(env.DB, {
        title: 'Movie',
        description: '',
        priceCents: 400,
        icon: null,
        dailyLimit: 1,
        kidIds: [ava.id],
        now: Math.floor(Date.now() / 1000),
      });
      const buy = await call('POST', `/api/me/rewards/${reward}/request`, {
        as: ava,
        body: { clientId: 'client-buy-0001' },
      });
      expect(buy.status).toBe(201);
      const id = await sendOk({ amountCents: 500 });
      expect(await money(ava.id)).toEqual({ balance: 1000, reserved: 900 });
      await call('POST', `/api/me/transfers/${id}/cancel`, { as: ava });
      expect(await money(ava.id)).toEqual({ balance: 1000, reserved: 400 });
    });

    it('makes a purchase fail when a transfer holds the money', async () => {
      const reward = await createReward(env.DB, {
        title: 'Movie',
        description: '',
        priceCents: 400,
        icon: null,
        dailyLimit: 1,
        kidIds: [ava.id],
        now: Math.floor(Date.now() / 1000),
      });
      await sendOk({ amountCents: 800 });
      const buy = await call('POST', `/api/me/rewards/${reward}/request`, {
        as: ava,
        body: { clientId: 'client-buy-0002' },
      });
      expect(buy.status).toBe(409);
      expect(await errorOf(buy)).toBe('insufficient');
    });
  });

  describe('what each side sees', () => {
    it('shows the sender the waiting transfer, without the recipient, until it is approved', async () => {
      await sendOk({ comment: 'hi' });
      expect(await homeTransfers(ava)).toMatchObject([
        { direction: 'sent', status: 'pending', otherName: 'Ben', amountCents: 300, comment: 'hi' },
      ]);
      expect(await homeTransfers(ben)).toEqual([]);
    });

    it('shows the recipient an approved transfer with the sender name and comment only', async () => {
      const id = await sendOk({ comment: 'hi' });
      await decide(id, 'approve', { comment: 'parent only note' });
      const seen = await homeTransfers(ben);
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({
        direction: 'received',
        status: 'approved',
        otherName: 'Ava',
        amountCents: 300,
        comment: 'hi',
        reviewComment: null,
      });
      // The recipient never gets the sender's balance or any other private field.
      expect(JSON.stringify(seen)).not.toMatch(/balance|reserved|\b1000\b|\b700\b/);
      expect(await homeTransfers(ava)).toMatchObject([
        { direction: 'sent', status: 'approved', reviewComment: 'parent only note' },
      ]);
    });

    it('never shows a refused or cancelled transfer to the recipient', async () => {
      const rejected = await sendOk({ clientId: 'client-send-r1' });
      await decide(rejected, 'reject');
      const cancelled = await sendOk({ clientId: 'client-send-c1' });
      await call('POST', `/api/me/transfers/${cancelled}/cancel`, { as: ava });
      expect(await homeTransfers(ben)).toEqual([]);
      // The sender sees the refusal but not the cancelled one.
      expect(await homeTransfers(ava)).toMatchObject([{ status: 'rejected' }]);
    });

    it('lists waiting transfers on the parent Home under the sender', async () => {
      await sendOk({ comment: 'hi' });
      const res = await call('GET', '/api/admin/home', { as: parent });
      const { kids } = (await res.json()) as {
        kids: { id: number; pendingTransfers: Record<string, unknown>[] }[];
      };
      expect(kids.find((k) => k.id === ava.id)?.pendingTransfers).toMatchObject([
        { kidName: 'Ava', toKidName: 'Ben', amountCents: 300, comment: 'hi' },
      ]);
      expect(kids.find((k) => k.id === ben.id)?.pendingTransfers).toEqual([]);
    });

    it('gives a parent previewing a kid the same lists as the kid', async () => {
      const id = await sendOk();
      await decide(id, 'approve');
      const res = await call('GET', `/api/admin/kids/${ava.id}/home`, { as: parent });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { transfers: unknown[] };
      expect(body.transfers).toHaveLength(1);
    });
  });

  describe("a parent previewing the kid's view (ADR 0022)", () => {
    // The parent taps Send money inside "View as kid".
    function sendAs(kid: Caller, body: Record<string, unknown>): Promise<Response> {
      return call('POST', `/api/admin/kids/${kid.id}/transfers`, { as: parent, body });
    }

    it('lists the recipients for the previewed kid, as the kid sees them', async () => {
      const res = await call('GET', `/api/admin/kids/${ava.id}/transfer-recipients`, {
        as: parent,
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ recipients: [{ id: ben.id, displayName: 'Ben' }] });
    });

    it('sends for the kid: still pending, still reserved, stamped with the parent', async () => {
      const res = await sendAs(ava, valid({ comment: 'from preview' }));
      expect(res.status).toBe(201);
      expect(await money(ava.id)).toEqual({ balance: 1000, reserved: 300 });
      expect(await money(ben.id)).toEqual({ balance: 0, reserved: 0 });
      const row = await env.DB.prepare(
        'SELECT from_kid_id, to_kid_id, status, requested_by FROM transfers',
      ).first();
      expect(row).toEqual({
        from_kid_id: ava.id,
        to_kid_id: ben.id,
        status: 'pending',
        requested_by: parent.id,
      });
      // The kid's own send leaves requested_by empty.
      await sendOk({ clientId: 'client-send-own1' });
      const own = await env.DB.prepare(
        "SELECT requested_by FROM transfers WHERE client_id = 'client-send-own1'",
      ).first();
      expect(own).toEqual({ requested_by: null });
    });

    it('applies a retry once and answers it with 200', async () => {
      expect((await sendAs(ava, valid())).status).toBe(201);
      expect((await sendAs(ava, valid())).status).toBe(200);
      const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM transfers').first<{
        n: number;
      }>();
      expect(count?.n).toBe(1);
    });

    it('holds the same rules as the kid: not enough money, itself, bad input', async () => {
      const poor = await sendAs(ava, valid({ amountCents: 5000 }));
      expect(poor.status).toBe(409);
      expect(await errorOf(poor)).toBe('insufficient');
      expect((await sendAs(ava, valid({ toKidId: ava.id }))).status).toBeGreaterThanOrEqual(400);
      expect((await sendAs(ava, valid({ amountCents: 0 }))).status).toBe(400);
      expect(await money(ava.id)).toEqual({ balance: 1000, reserved: 0 });
    });

    it('still needs a parent to approve, then moves the money once', async () => {
      const res = await sendAs(ava, valid());
      const { id } = (await res.json()) as { id: number };
      expect((await decide(id, 'approve')).status).toBe(200);
      expect(await money(ava.id)).toEqual({ balance: 700, reserved: 0 });
      expect(await money(ben.id)).toEqual({ balance: 300, reserved: 0 });
      expect(await ledgerSum(ava.id)).toBe(700);
    });

    it('cancels a pending transfer of the kid, and a second cancel answers 409', async () => {
      const id = await sendOk();
      const url = `/api/admin/kids/${ava.id}/transfers/${id}/cancel`;
      expect((await call('POST', url, { as: parent, body: {} })).status).toBe(200);
      expect(await money(ava.id)).toEqual({ balance: 1000, reserved: 0 });
      const again = await call('POST', url, { as: parent, body: {} });
      expect(again.status).toBe(409);
      expect(await errorOf(again)).toBe('not_pending');
    });

    it("answers 404 for the recipient's id, a parent id or an unknown kid", async () => {
      const id = await sendOk();
      // Ben did not send it, so it is not his to cancel.
      const wrong = await call('POST', `/api/admin/kids/${ben.id}/transfers/${id}/cancel`, {
        as: parent,
        body: {},
      });
      expect(wrong.status).toBe(404);
      for (const kidId of [parent.id, 999999]) {
        expect((await sendAs({ ...ava, id: kidId }, valid())).status).toBe(404);
        const recipients = await call('GET', `/api/admin/kids/${kidId}/transfer-recipients`, {
          as: parent,
        });
        expect(recipients.status).toBe(404);
        const cancel = await call('POST', `/api/admin/kids/${kidId}/transfers/${id}/cancel`, {
          as: parent,
          body: {},
        });
        expect(cancel.status).toBe(404);
      }
      expect(await money(ava.id)).toEqual({ balance: 1000, reserved: 300 });
    });

    it('is closed to kids and anonymous callers', async () => {
      const asKid = await call('POST', `/api/admin/kids/${ava.id}/transfers`, {
        as: ava,
        body: valid(),
      });
      expect(asKid.status).toBe(403);
      const anon = await call('POST', `/api/admin/kids/${ava.id}/transfers`, { body: valid() });
      expect(anon.status).toBe(401);
      const list = await call('GET', `/api/admin/kids/${ava.id}/transfer-recipients`, { as: ben });
      expect(list.status).toBe(403);
      expect(await money(ava.id)).toEqual({ balance: 1000, reserved: 0 });
    });
  });
});

describe('transfers without approval (household switch)', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
    await fund(ava, 1000);
    // app_meta is not cleared by resetAuthTables, so put the switch back to off.
    await call('PATCH', '/api/admin/settings', {
      as: parent,
      body: { autoApproveTransfers: false },
    });
  });

  function setSwitch(on: boolean, as: Caller = parent): Promise<Response> {
    return call('PATCH', '/api/admin/settings', { as, body: { autoApproveTransfers: on } });
  }

  it('is off by default, and a parent can read and change it', async () => {
    const before = await call('GET', '/api/admin/settings', { as: parent });
    expect(await before.json()).toEqual({ autoApproveTransfers: false });
    expect((await setSwitch(true)).status).toBe(200);
    const after = await call('GET', '/api/admin/settings', { as: parent });
    expect(await after.json()).toEqual({ autoApproveTransfers: true });
  });

  it('refuses a kid and a body that is not a boolean', async () => {
    expect((await setSwitch(true, ava)).status).toBe(403);
    const bad = await call('PATCH', '/api/admin/settings', {
      as: parent,
      body: { autoApproveTransfers: 'yes' },
    });
    expect(bad.status).toBe(400);
  });

  it('keeps a transfer pending while the switch is off', async () => {
    const res = await send(valid());
    expect(((await res.json()) as { approved: boolean }).approved).toBe(false);
    expect(await money(ava.id)).toEqual({ balance: 1000, reserved: 300 });
  });

  it('moves the money at once while the switch is on', async () => {
    await setSwitch(true);
    const res = await send(valid());
    expect(res.status).toBe(201);
    expect(((await res.json()) as { approved: boolean }).approved).toBe(true);
    expect(await money(ava.id)).toEqual({ balance: 700, reserved: 0 });
    expect(await money(ben.id)).toEqual({ balance: 300, reserved: 0 });
    expect(await ledgerSum(ava.id)).toBe(700);
    expect(await ledgerSum(ben.id)).toBe(300);
    const row = await env.DB.prepare('SELECT status, reviewed_by FROM transfers').first();
    expect(row).toEqual({ status: 'approved', reviewed_by: null });
  });

  it('does not pay twice when the same tap is retried and reports approved: true on replay', async () => {
    await setSwitch(true);
    const first = await send(valid());
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { id: number; replay: boolean; approved: boolean };
    expect(firstBody).toMatchObject({ replay: false, approved: true });

    const again = await send(valid());
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ id: firstBody.id, replay: true, approved: true });
    expect(await money(ava.id)).toEqual({ balance: 700, reserved: 0 });
    expect(await money(ben.id)).toEqual({ balance: 300, reserved: 0 });

    // Even if the household switch is turned off afterwards, replaying the auto-approved transfer
    // still reports its actual approval state.
    await setSwitch(false);
    const afterToggle = await send(valid());
    expect(afterToggle.status).toBe(200);
    expect(await afterToggle.json()).toEqual({ id: firstBody.id, replay: true, approved: true });
  });

  it('auto-approves atomically under concurrent duplicate taps with the same clientId', async () => {
    await setSwitch(true);
    const [a, b] = await Promise.all([send(valid()), send(valid())]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    const bodies = (await Promise.all([a.json(), b.json()])) as {
      id: number;
      replay: boolean;
      approved: boolean;
    }[];
    expect(bodies[0]?.id).toBe(bodies[1]?.id);
    expect(bodies.map((x) => x.replay).sort()).toEqual([false, true]);
    expect(bodies.every((x) => x.approved)).toBe(true);
    expect(await money(ava.id)).toEqual({ balance: 700, reserved: 0 });
    expect(await money(ben.id)).toEqual({ balance: 300, reserved: 0 });
    expect(await ledgerSum(ava.id)).toBe(700);
    expect(await ledgerSum(ben.id)).toBe(300);
  });

  it('reports approved: true on replay of a transfer that a parent already approved', async () => {
    const id = await sendOk();
    expect((await decide(id, 'approve')).status).toBe(200);
    const replay = await send(valid());
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ id, replay: true, approved: true });
    expect(await money(ava.id)).toEqual({ balance: 700, reserved: 0 });
    expect(await money(ben.id)).toEqual({ balance: 300, reserved: 0 });
  });

  it('still refuses a send that is more than the kid has', async () => {
    await setSwitch(true);
    const res = await send(valid({ amountCents: 5000 }));
    expect(res.status).toBe(409);
    expect(await money(ben.id)).toEqual({ balance: 0, reserved: 0 });
  });

  it('leaves a transfer that was already waiting for a parent', async () => {
    const id = await sendOk();
    await setSwitch(true);
    expect(await money(ben.id)).toEqual({ balance: 0, reserved: 0 });
    expect((await decide(id, 'approve')).status).toBe(200);
  });
});
