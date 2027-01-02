// Tests for kid ad-hoc bonus requests: POST /api/me/bonus-requests, POST /api/me/bonus-requests/:id/cancel,
// POST /api/admin/kids/:id/bonus-requests, POST /api/admin/kids/:id/bonus-requests/:bonusRequestId/cancel,
// POST /api/admin/bonus-requests/:id/approve and /reject. Permanent.
import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/worker';
import type { Mailer } from '../../../src/worker/services/mailer';
import type { PushMessage, PushSender } from '../../../src/worker/services/push';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let otherParent: Caller;
let ava: Caller;
let ben: Caller;

// Reads a kid's cached balance and ledger sum so tests pin invariant I1.
async function balances(kidId: number): Promise<{ cached: number; ledger: number }> {
  const user = await env.DB.prepare('SELECT balance_cents FROM users WHERE id = ?')
    .bind(kidId)
    .first<{ balance_cents: number }>();
  const sum = await env.DB.prepare(
    'SELECT COALESCE(SUM(delta_cents), 0) AS total FROM point_ledger WHERE kid_id = ?',
  )
    .bind(kidId)
    .first<{ total: number }>();
  return { cached: user?.balance_cents ?? 0, ledger: sum?.total ?? 0 };
}

describe('bonus requests', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    otherParent = await signedIn('parent', 'Sam');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  it('lets a kid request a bonus, shows it on both Home screens, and pays on approve', async () => {
    const res = await call('POST', '/api/me/bonus-requests', {
      as: ava,
      body: {
        clientId: 'bonus-req-0001',
        amountCents: 275,
        comment: '  Found 11 quarters in the couch  ',
      },
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { id: number; replay: boolean };
    expect(created.replay).toBe(false);

    // Balance is untouched until a parent approves.
    expect(await balances(ava.id)).toEqual({ cached: 0, ledger: 0 });

    // Parent Home lists the pending bonus request under Ava, and not under Ben.
    const adminHome = (await (await call('GET', '/api/admin/home', { as: parent })).json()) as {
      kids: {
        id: number;
        pendingBonusRequests: {
          id: number;
          amountCents: number;
          comment: string;
          requestedByName: string | null;
        }[];
      }[];
    };
    const avaAdmin = adminHome.kids.find((k) => k.id === ava.id);
    const benAdmin = adminHome.kids.find((k) => k.id === ben.id);
    expect(avaAdmin?.pendingBonusRequests).toEqual([
      expect.objectContaining({
        id: created.id,
        amountCents: 275,
        comment: 'Found 11 quarters in the couch',
        requestedByName: null,
      }),
    ]);
    expect(benAdmin?.pendingBonusRequests).toEqual([]);

    // Kid Home lists the pending request for Ava and hides it from Ben.
    const avaHome = (await (await call('GET', '/api/me/home', { as: ava })).json()) as {
      bonusRequests: {
        id: number;
        status: string;
        amountCents: number;
        comment: string;
        reviewComment: string | null;
        reviewerName: string | null;
      }[];
    };
    expect(avaHome.bonusRequests).toEqual([
      expect.objectContaining({
        id: created.id,
        status: 'pending',
        amountCents: 275,
        comment: 'Found 11 quarters in the couch',
        reviewComment: null,
        reviewerName: null,
      }),
    ]);
    const benHome = (await (await call('GET', '/api/me/home', { as: ben })).json()) as {
      bonusRequests: unknown[];
    };
    expect(benHome.bonusRequests).toEqual([]);

    // Parent approves it -> credits ledger and balance atomically.
    const approve = await call('POST', `/api/admin/bonus-requests/${created.id}/approve`, {
      as: parent,
      body: { comment: 'Nice find!' },
    });
    expect(approve.status).toBe(200);
    expect(await approve.json()).toEqual({ ok: true, amountCents: 275, autoSavedCents: 0 });
    expect(await balances(ava.id)).toEqual({ cached: 275, ledger: 275 });

    // Ledger records type 'adjustment' with ref_type 'bonus_request'.
    const ledgerRow = await env.DB.prepare(
      `SELECT delta_cents, type, ref_type, ref_id, reason, note, actor_id
       FROM point_ledger WHERE kid_id = ?`,
    )
      .bind(ava.id)
      .first();
    expect(ledgerRow).toEqual({
      delta_cents: 275,
      type: 'adjustment',
      ref_type: 'bonus_request',
      ref_id: created.id,
      reason: 'Bonus request',
      note: 'Found 11 quarters in the couch',
      actor_id: parent.id,
    });

    // Approving again is refused (409) and never pays twice.
    const approveAgain = await call('POST', `/api/admin/bonus-requests/${created.id}/approve`, {
      as: parent,
      body: {},
    });
    expect(approveAgain.status).toBe(409);
    expect(await approveAgain.json()).toEqual({ error: 'not_pending' });
    expect(await balances(ava.id)).toEqual({ cached: 275, ledger: 275 });

    // Kid Home shows it approved with the parent's name and note.
    const avaHomeAfter = (await (await call('GET', '/api/me/home', { as: ava })).json()) as {
      bonusRequests: {
        status: string;
        reviewComment: string | null;
        reviewerName: string | null;
      }[];
    };
    expect(avaHomeAfter.bonusRequests).toEqual([
      expect.objectContaining({
        status: 'approved',
        reviewComment: 'Nice find!',
        reviewerName: 'Pat',
      }),
    ]);
  });

  it('pays once when two bonus approvals arrive at the same moment', async () => {
    const createRes = await call('POST', '/api/me/bonus-requests', {
      as: ava,
      body: {
        clientId: 'bonus-concurrent-01',
        amountCents: 150,
        comment: 'Helped fold laundry',
      },
    });
    expect(createRes.status).toBe(201);
    const { id } = (await createRes.json()) as { id: number };

    const results = await Promise.all([
      call('POST', `/api/admin/bonus-requests/${id}/approve`, { as: parent, body: {} }),
      call('POST', `/api/admin/bonus-requests/${id}/approve`, { as: parent, body: {} }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await balances(ava.id)).toEqual({ cached: 150, ledger: 150 });
  });

  it('is idempotent on clientId replay and validates inputs', async () => {
    const first = await call('POST', '/api/me/bonus-requests', {
      as: ava,
      body: { clientId: 'bonus-replay-01', amountCents: 100, comment: 'Found a dollar coin' },
    });
    expect(first.status).toBe(201);
    const { id } = (await first.json()) as { id: number };

    const replay = await call('POST', '/api/me/bonus-requests', {
      as: ava,
      body: { clientId: 'bonus-replay-01', amountCents: 100, comment: 'Found a dollar coin' },
    });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ id, replay: true });

    // Reusing the clientId for a different kid or amount returns 409 client_id_conflict, not 404.
    const otherKid = await call('POST', '/api/me/bonus-requests', {
      as: ben,
      body: { clientId: 'bonus-replay-01', amountCents: 100, comment: 'Different kid' },
    });
    expect(otherKid.status).toBe(409);
    expect(await otherKid.json()).toEqual({ error: 'client_id_conflict' });

    const otherAmount = await call('POST', '/api/me/bonus-requests', {
      as: ava,
      body: { clientId: 'bonus-replay-01', amountCents: 200, comment: 'Different amount' },
    });
    expect(otherAmount.status).toBe(409);
    expect(await otherAmount.json()).toEqual({ error: 'client_id_conflict' });

    // Invalid bodies: missing/blank comment, zero/negative/oversized amount, short clientId.
    for (const badBody of [
      { clientId: 'bonus-bad-0001', amountCents: 100, comment: '' },
      { clientId: 'bonus-bad-0002', amountCents: 100, comment: '   ' },
      { clientId: 'bonus-bad-0003', amountCents: 100 },
      { clientId: 'bonus-bad-0004', amountCents: 0, comment: 'Coins' },
      { clientId: 'bonus-bad-0005', amountCents: -50, comment: 'Coins' },
      { clientId: 'bonus-bad-0006', amountCents: 100_001, comment: 'Coins' },
      { clientId: 'short', amountCents: 100, comment: 'Coins' },
      { clientId: 'bonus-bad-0007', amountCents: 100, comment: 'a'.repeat(501) },
    ]) {
      const res = await call('POST', '/api/me/bonus-requests', { as: ava, body: badBody });
      expect(res.status).toBe(400);
    }

    // A parent calling kid-only /api/me/bonus-requests gets 404.
    const parentAsKid = await call('POST', '/api/me/bonus-requests', {
      as: parent,
      body: { clientId: 'bonus-parent-01', amountCents: 100, comment: 'Coins' },
    });
    expect(parentAsKid.status).toBe(404);
  });

  it('lets a parent reject a bonus request with a note and pays nothing', async () => {
    const res = await call('POST', '/api/me/bonus-requests', {
      as: ava,
      body: { clientId: 'bonus-rej-0001', amountCents: 500, comment: 'Found $5' },
    });
    const { id } = (await res.json()) as { id: number };

    const reject = await call('POST', `/api/admin/bonus-requests/${id}/reject`, {
      as: parent,
      body: { comment: 'That was Monopoly money' },
    });
    expect(reject.status).toBe(200);
    expect(await balances(ava.id)).toEqual({ cached: 0, ledger: 0 });

    // Rejecting or approving again returns 409 not_pending.
    expect(
      (await call('POST', `/api/admin/bonus-requests/${id}/approve`, { as: parent, body: {} }))
        .status,
    ).toBe(409);

    const avaHome = (await (await call('GET', '/api/me/home', { as: ava })).json()) as {
      bonusRequests: {
        status: string;
        reviewComment: string | null;
        reviewerName: string | null;
      }[];
    };
    expect(avaHome.bonusRequests).toEqual([
      expect.objectContaining({
        status: 'rejected',
        reviewComment: 'That was Monopoly money',
        reviewerName: 'Pat',
      }),
    ]);

    // Decided items older than 30 days drop off Kid Home.
    await env.DB.prepare('UPDATE bonus_requests SET reviewed_at = ? WHERE id = ?')
      .bind(Math.floor(Date.now() / 1000) - 31 * 24 * 60 * 60, id)
      .run();
    const olderHome = (await (await call('GET', '/api/me/home', { as: ava })).json()) as {
      bonusRequests: unknown[];
    };
    expect(olderHome.bonusRequests).toEqual([]);
  });

  it('lets a kid cancel their own pending bonus request, but not a sibling or decided one', async () => {
    const res = await call('POST', '/api/me/bonus-requests', {
      as: ava,
      body: { clientId: 'bonus-can-0001', amountCents: 75, comment: 'Three quarters' },
    });
    const { id } = (await res.json()) as { id: number };

    // Sibling cannot cancel Ava's request (404).
    const siblingCancel = await call('POST', `/api/me/bonus-requests/${id}/cancel`, { as: ben });
    expect(siblingCancel.status).toBe(404);

    // Ava cancels her own request.
    const cancel = await call('POST', `/api/me/bonus-requests/${id}/cancel`, { as: ava });
    expect(cancel.status).toBe(200);

    // Gone from both Kid Home and Parent Home.
    const avaHome = (await (await call('GET', '/api/me/home', { as: ava })).json()) as {
      bonusRequests: unknown[];
    };
    expect(avaHome.bonusRequests).toEqual([]);

    // Cancelling again or approving after cancel returns 409 not_pending.
    expect((await call('POST', `/api/me/bonus-requests/${id}/cancel`, { as: ava })).status).toBe(
      409,
    );
    expect(
      (await call('POST', `/api/admin/bonus-requests/${id}/approve`, { as: parent, body: {} }))
        .status,
    ).toBe(409);
  });

  it('supports View as kid preview twins and stamps requested_by (ADR 0022)', async () => {
    const res = await call('POST', `/api/admin/kids/${ava.id}/bonus-requests`, {
      as: parent,
      body: { clientId: 'bonus-prev-001', amountCents: 150, comment: 'Six quarters' },
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: number };

    const adminHome = (await (await call('GET', '/api/admin/home', { as: parent })).json()) as {
      kids: {
        id: number;
        pendingBonusRequests: { id: number; requestedByName: string | null }[];
      }[];
    };
    expect(adminHome.kids.find((k) => k.id === ava.id)?.pendingBonusRequests).toEqual([
      expect.objectContaining({ id, requestedByName: 'Pat' }),
    ]);

    // Wrong kid id on cancel gives 404.
    const wrongKid = await call('POST', `/api/admin/kids/${ben.id}/bonus-requests/${id}/cancel`, {
      as: parent,
    });
    expect(wrongKid.status).toBe(404);

    // Preview cancel works for the right kid.
    const okCancel = await call('POST', `/api/admin/kids/${ava.id}/bonus-requests/${id}/cancel`, {
      as: parent,
    });
    expect(okCancel.status).toBe(200);

    // Non-kid id returns 404.
    const nonKid = await call('POST', `/api/admin/kids/${parent.id}/bonus-requests`, {
      as: parent,
      body: { clientId: 'bonus-prev-002', amountCents: 100, comment: 'Test' },
    });
    expect(nonKid.status).toBe(404);
  });

  it('dispatches push notifications on bonus request and parent decision', async () => {
    const sent: { token: string; message: PushMessage }[] = [];
    const push: PushSender = {
      async send(token, message) {
        sent.push({ token, message });
        return 'sent';
      },
    };
    const silentMailer: Mailer = {
      async sendLoginCode() {},
      async sendAndroidRelease() {},
    };
    const pushApp = createApp(silentMailer, push);

    const pushCall = async (method: string, path: string, as: Caller, body?: unknown) => {
      const headers: Record<string, string> = { Cookie: as.cookie, Origin: 'http://localhost' };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const ctx = createExecutionContext();
      const res = await pushApp.fetch(
        new Request(`http://localhost${path}`, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
        env,
        ctx,
      );
      await waitOnExecutionContext(ctx);
      return res;
    };

    // Register push tokens for both parents and Ava.
    await pushCall('PUT', '/api/me/push-token', parent, { token: 'token-parent-pat-001' });
    await pushCall('PUT', '/api/me/push-token', otherParent, { token: 'token-parent-sam-001' });
    await pushCall('PUT', '/api/me/push-token', ava, { token: 'token-kid-ava-00001' });

    // Kid requests a bonus -> both parents notified.
    const reqRes = await pushCall('POST', '/api/me/bonus-requests', ava, {
      clientId: 'bonus-push-0001',
      amountCents: 125,
      comment: 'Five quarters',
    });
    expect(reqRes.status).toBe(201);
    const { id } = (await reqRes.json()) as { id: number };
    expect(sent).toHaveLength(2);
    expect(sent.map((s) => s.token).sort()).toEqual([
      'token-parent-pat-001',
      'token-parent-sam-001',
    ]);
    expect(sent[0]?.message).toEqual({
      title: 'Ava requested a bonus',
      body: '$1.25 · Five quarters',
      data: { type: 'bonus_requested', target: 'home' },
    });

    // Replay does not send duplicate push.
    sent.length = 0;
    await pushCall('POST', '/api/me/bonus-requests', ava, {
      clientId: 'bonus-push-0001',
      amountCents: 125,
      comment: 'Five quarters',
    });
    expect(sent).toHaveLength(0);

    // Parent approves -> kid notified.
    await pushCall('POST', `/api/admin/bonus-requests/${id}/approve`, parent, {
      comment: 'Good job',
    });
    expect(sent).toEqual([
      {
        token: 'token-kid-ava-00001',
        message: {
          title: 'Bonus approved',
          body: '+$1.25 · Five quarters · Good job',
          data: { type: 'bonus_approved', target: 'home' },
        },
      },
    ]);

    // View as kid preview request excludes the acting parent from push.
    sent.length = 0;
    const prevRes = await pushCall('POST', `/api/admin/kids/${ava.id}/bonus-requests`, parent, {
      clientId: 'bonus-push-0002',
      amountCents: 50,
      comment: 'Two quarters',
    });
    const { id: id2 } = (await prevRes.json()) as { id: number };
    expect(sent.map((s) => s.token)).toEqual(['token-parent-sam-001']);

    // Parent rejects -> kid notified.
    sent.length = 0;
    await pushCall('POST', `/api/admin/bonus-requests/${id2}/reject`, parent, {
      comment: 'Not real coins',
    });
    expect(sent).toEqual([
      {
        token: 'token-kid-ava-00001',
        message: {
          title: 'Bonus not approved',
          body: '$0.50 · Not real coins',
          data: { type: 'bonus_rejected', target: 'home' },
        },
      },
    ]);
  });

  it('supports Adjust & approve on bonus requests and records an automatic audit note (#27)', async () => {
    const req = await call('POST', '/api/me/bonus-requests', {
      as: ava,
      body: {
        clientId: 'bonus-adj-0001',
        amountCents: 6500,
        category: 'coins_cash',
        comment: 'Coins',
      },
    });
    expect(req.status).toBe(201);
    const { id } = (await req.json()) as { id: number };

    // Zero or out-of-range amountCents returns 400.
    expect(
      (
        await call('POST', `/api/admin/bonus-requests/${id}/approve`, {
          as: parent,
          body: { amountCents: 0 },
        })
      ).status,
    ).toBe(400);

    // Parent fixes $65.00 -> $0.65 in one tap without rejecting.
    const approve = await call('POST', `/api/admin/bonus-requests/${id}/approve`, {
      as: parent,
      body: { amountCents: 65, comment: 'Cents, not dollars' },
    });
    expect(approve.status).toBe(200);
    expect(await approve.json()).toEqual({ ok: true, amountCents: 65, autoSavedCents: 0 });
    expect(await balances(ava.id)).toEqual({ cached: 65, ledger: 65 });

    const avaHome = (await (await call('GET', '/api/me/home', { as: ava })).json()) as {
      bonusRequests: { status: string; amountCents: number; reviewComment: string | null }[];
    };
    expect(avaHome.bonusRequests[0]).toMatchObject({
      status: 'approved',
      amountCents: 65,
      reviewComment: 'Adjusted from $65.00 to $0.65 · Cents, not dollars',
    });
  });

  it('lists only pending bonus requests on /api/me/chores and parent preview chores, scoped per kid', async () => {
    const pendingRes = await call('POST', '/api/me/bonus-requests', {
      as: ava,
      body: {
        clientId: 'bonus-chores-0001',
        amountCents: 150,
        category: 'extra_help',
        comment: 'Helped unpack groceries',
      },
    });
    expect(pendingRes.status).toBe(201);
    const { id: pendingId } = (await pendingRes.json()) as { id: number };

    const approvedRes = await call('POST', '/api/me/bonus-requests', {
      as: ava,
      body: {
        clientId: 'bonus-chores-0002',
        amountCents: 100,
        comment: 'Already paid',
      },
    });
    const { id: approvedId } = (await approvedRes.json()) as { id: number };
    await call('POST', `/api/admin/bonus-requests/${approvedId}/approve`, {
      as: parent,
      body: {},
    });

    const cancelledRes = await call('POST', '/api/me/bonus-requests', {
      as: ava,
      body: {
        clientId: 'bonus-chores-0003',
        amountCents: 75,
        comment: 'Changed mind',
      },
    });
    const { id: cancelledId } = (await cancelledRes.json()) as { id: number };
    await call('POST', `/api/me/bonus-requests/${cancelledId}/cancel`, { as: ava });

    // Kid's own /api/me/chores returns only Ava's pending bonus request.
    const avaChores = (await (await call('GET', '/api/me/chores', { as: ava })).json()) as {
      pendingBonusRequests: {
        id: number;
        status: string;
        amountCents: number;
        category: string | null;
        comment: string;
      }[];
    };
    expect(avaChores.pendingBonusRequests).toEqual([
      expect.objectContaining({
        id: pendingId,
        status: 'pending',
        amountCents: 150,
        category: 'extra_help',
        comment: 'Helped unpack groceries',
      }),
    ]);

    // Sibling and parent never see Ava's pending bonus request on /api/me/chores.
    const benChores = (await (await call('GET', '/api/me/chores', { as: ben })).json()) as {
      pendingBonusRequests: unknown[];
    };
    expect(benChores.pendingBonusRequests).toEqual([]);
    const parentChores = (await (await call('GET', '/api/me/chores', { as: parent })).json()) as {
      pendingBonusRequests: unknown[];
    };
    expect(parentChores.pendingBonusRequests).toEqual([]);

    // Parent preview route returns the same pending bonus request for Ava.
    const previewChores = (await (
      await call('GET', `/api/admin/kids/${ava.id}/chores`, { as: parent })
    ).json()) as {
      pendingBonusRequests: { id: number; status: string; amountCents: number; comment: string }[];
    };
    expect(previewChores.pendingBonusRequests).toEqual([
      expect.objectContaining({
        id: pendingId,
        status: 'pending',
        amountCents: 150,
        comment: 'Helped unpack groceries',
      }),
    ]);
  });

  it('suggests cent corrections only for whole-dollar typos >= $10 (#29)', async () => {
    const { suggestCentsFromDollarsTypo } = await import('../../../src/web/lib/format');
    expect(suggestCentsFromDollarsTypo(6500)).toBe(65);
    expect(suggestCentsFromDollarsTypo(1500)).toBe(15);
    expect(suggestCentsFromDollarsTypo(8500)).toBe(85);
    expect(suggestCentsFromDollarsTypo(1000)).toBe(10);
    expect(suggestCentsFromDollarsTypo(900)).toBeNull();
    expect(suggestCentsFromDollarsTypo(1250)).toBeNull();
    expect(suggestCentsFromDollarsTypo(100_000)).toBeNull();
  });
});
