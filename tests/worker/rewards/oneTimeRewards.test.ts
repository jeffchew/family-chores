// Integration tests for one-time purchase rewards and reward photos (ADR 0044, Issue #55).
// Permanent. Covers per-kid one-time enforcement, cancel/reject re-enabling, cross-day shop state,
// $10,000 price cap, Savings Goal integration, photo upload/validation/magic-bytes/size cap,
// versioned cache headers, and strict sibling isolation (ADR 0003).
import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { addDays, localDate } from '../../../src/worker/domain/recurrence';
import { adjustKidMoney } from '../../../src/worker/repositories/adjustments';
import { app, call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;
let seq = 0;

const nextId = (prefix: string): string => `${prefix}-${String((seq += 1)).padStart(6, '0')}`;

function sampleImage(kind: 'webp' | 'jpeg' | 'png' | 'gif', size = 64): Uint8Array {
  const data = new Uint8Array(size);
  const head: Record<'webp' | 'jpeg' | 'png' | 'gif', number[]> = {
    webp: [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50],
    jpeg: [0xff, 0xd8, 0xff, 0xe0],
    png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    gif: [0x47, 0x49, 0x46, 0x38, 0x39, 0x61],
  };
  data.set(head[kind]);
  return data;
}

async function fundKid(kidId: number, amountCents: number): Promise<void> {
  await adjustKidMoney(env.DB, {
    kidId,
    deltaCents: amountCents,
    reason: 'Allowance',
    note: null,
    category: null,
    clientId: nextId('fund'),
    actorId: parent.id,
    now: new Date(),
  });
}

async function createRewardViaApi(body: Record<string, unknown>): Promise<number> {
  const res = await call('POST', '/api/admin/rewards', { as: parent, body });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: number }).id;
}

beforeEach(async () => {
  await resetAuthTables();
  parent = await signedIn('parent', 'Pat');
  ava = await signedIn('kid', 'Ava');
  ben = await signedIn('kid', 'Ben');
});

describe('one-time purchase rewards (ADR 0044)', () => {
  it('creates and edits one-time rewards and supports prices up to $10,000.00', async () => {
    const id = await createRewardViaApi({
      title: 'Mountain Bike',
      priceCents: 1_000_000,
      oneTime: true,
      dailyLimit: 5, // normalized to 1 for one-time rewards
      icon: 'bicycle',
      kidIds: [ava.id, ben.id],
    });

    const got = await call('GET', `/api/admin/rewards/${id}`, { as: parent });
    expect(got.status).toBe(200);
    const { reward } = (await got.json()) as {
      reward: {
        oneTime: boolean;
        dailyLimit: number;
        priceCents: number;
        imageVersion: number | null;
        purchasedBy: unknown[];
      };
    };
    expect(reward).toMatchObject({
      oneTime: true,
      dailyLimit: 1,
      priceCents: 1_000_000,
      imageVersion: null,
      purchasedBy: [],
    });

    // Editing back to repeatable restores dailyLimit.
    const edit = await call('PUT', `/api/admin/rewards/${id}`, {
      as: parent,
      body: {
        title: 'Mountain Bike',
        priceCents: 50_000,
        oneTime: false,
        dailyLimit: 3,
        icon: 'bicycle',
        kidIds: [ava.id],
      },
    });
    expect(edit.status).toBe(200);
    const after = (await (
      await call('GET', `/api/admin/rewards/${id}`, { as: parent })
    ).json()) as {
      reward: { oneTime: boolean; dailyLimit: number; priceCents: number };
    };
    expect(after.reward).toMatchObject({ oneTime: false, dailyLimit: 3, priceCents: 50_000 });
  });

  it('enforces one-time purchases per kid across days, re-enabling on cancel or reject', async () => {
    await fundKid(ava.id, 20_000);
    await fundKid(ben.id, 20_000);

    const id = await createRewardViaApi({
      title: 'LEGO Castle',
      priceCents: 5000,
      oneTime: true,
      kidIds: [ava.id, ben.id],
    });

    const today = localDate(new Date());
    const yesterday = addDays(today, -1);

    // 1. Ava requests the one-time reward on yesterday's date.
    const req1 = await call('POST', `/api/me/rewards/${id}/request`, {
      as: ava,
      body: { clientId: nextId('buy'), date: yesterday },
    });
    expect(req1.status).toBe(201);
    const { id: redemption1 } = (await req1.json()) as { id: number };

    // 2. Duplicate request by Ava on today's date while pending is blocked with 409 already_purchased.
    const dupPending = await call('POST', `/api/me/rewards/${id}/request`, {
      as: ava,
      body: { clientId: nextId('buy') },
    });
    expect(dupPending.status).toBe(409);
    expect(((await dupPending.json()) as { error: string }).error).toBe('already_purchased');

    // 3. Today's shop for Ava still shows the one-time reward as pending (across days).
    const avaShopPending = (await (await call('GET', '/api/me/rewards', { as: ava })).json()) as {
      pending: { id: number; rewardId: number }[];
      bought: { rewardId: number; count: number }[];
      rewards: Record<string, unknown>[];
    };
    expect(avaShopPending.pending).toMatchObject([{ id: redemption1, rewardId: id }]);
    expect(avaShopPending.bought).toEqual([]);
    // Sibling isolation: kid payload never includes purchasedBy or kids.
    expect(avaShopPending.rewards[0]).not.toHaveProperty('purchasedBy');
    expect(avaShopPending.rewards[0]).not.toHaveProperty('kids');

    // 4. Parent catalog shows Ava as pending.
    const adminPending = (await (
      await call('GET', '/api/admin/rewards', { as: parent })
    ).json()) as {
      rewards: { id: number; purchasedBy: { kidId: number; name: string; status: string }[] }[];
    };
    expect(adminPending.rewards[0]?.purchasedBy).toEqual([
      { kidId: ava.id, name: 'Ava', status: 'pending' },
    ]);

    // 5. Ben (same reward) is unaffected and can still request it (per-kid limit, ADR 0003).
    const benReq = await call('POST', `/api/me/rewards/${id}/request`, {
      as: ben,
      body: { clientId: nextId('buy') },
    });
    expect(benReq.status).toBe(201);

    // 6. Ava cancels her pending request -> she can request again.
    expect(
      (await call('POST', `/api/me/redemptions/${redemption1}/cancel`, { as: ava })).status,
    ).toBe(200);
    const req2 = await call('POST', `/api/me/rewards/${id}/request`, {
      as: ava,
      body: { clientId: nextId('buy') },
    });
    expect(req2.status).toBe(201);
    const { id: redemption2 } = (await req2.json()) as { id: number };

    // 7. Parent rejects Ava's second request -> she can request again.
    expect(
      (
        await call('POST', `/api/admin/redemptions/${redemption2}/reject`, {
          as: parent,
          body: { comment: 'Wait until Friday' },
        })
      ).status,
    ).toBe(200);
    const req3 = await call('POST', `/api/me/rewards/${id}/request`, {
      as: ava,
      body: { clientId: nextId('buy'), date: yesterday },
    });
    expect(req3.status).toBe(201);
    const { id: redemption3 } = (await req3.json()) as { id: number };

    // 8. Parent approves Ava's third request -> permanently blocked for Ava on any day.
    expect(
      (
        await call('POST', `/api/admin/redemptions/${redemption3}/approve`, {
          as: parent,
          body: {},
        })
      ).status,
    ).toBe(200);

    const dupApproved = await call('POST', `/api/me/rewards/${id}/request`, {
      as: ava,
      body: { clientId: nextId('buy') },
    });
    expect(dupApproved.status).toBe(409);
    expect(((await dupApproved.json()) as { error: string }).error).toBe('already_purchased');

    // 9. Today's shop for Ava keeps the approved one-time reward in `bought` (Received tab) across days.
    const avaShopBought = (await (await call('GET', '/api/me/rewards', { as: ava })).json()) as {
      pending: unknown[];
      bought: { rewardId: number; count: number }[];
    };
    expect(avaShopBought.pending).toEqual([]);
    expect(avaShopBought.bought).toMatchObject([{ rewardId: id, count: 1 }]);

    // 10. Parent catalog shows Ava approved and Ben pending.
    const adminFinal = (await (await call('GET', '/api/admin/rewards', { as: parent })).json()) as {
      rewards: { purchasedBy: { kidId: number; name: string; status: string }[] }[];
    };
    expect(adminFinal.rewards[0]?.purchasedBy).toEqual([
      { kidId: ava.id, name: 'Ava', status: 'approved' },
      { kidId: ben.id, name: 'Ben', status: 'pending' },
    ]);
  });

  it('prevents creating a new Savings Goal for an already-claimed one-time reward and exposes photo/oneTime on goals', async () => {
    await fundKid(ava.id, 10_000);
    const id = await createRewardViaApi({
      title: 'Nintendo Switch',
      priceCents: 30_000,
      oneTime: true,
      icon: 'game-console',
      kidIds: [ava.id],
    });
    const up = await call('PUT', `/api/admin/rewards/${id}/image`, {
      as: parent,
      bytes: { data: sampleImage('webp'), type: 'image/webp' },
    });
    expect(up.status).toBe(200);
    const { imageVersion } = (await up.json()) as { imageVersion: number };

    // Ava creates a goal for this one-time reward -> goal and nudge expose oneTime & imageVersion.
    const goalRes = await call('POST', '/api/me/goal', {
      as: ava,
      body: {
        kind: 'reward',
        rewardId: id,
        targetDate: addDays(localDate(new Date()), 90),
        clientId: nextId('goal'),
      },
    });
    expect(goalRes.status).toBe(201);
    const { id: goalId } = (await goalRes.json()) as { id: number };

    const goalPayload = (await (await call('GET', '/api/me/goal', { as: ava })).json()) as {
      goal: { reward: { id: number; oneTime: boolean; imageVersion: number | null } };
    };
    expect(goalPayload.goal.reward).toMatchObject({ id, oneTime: true, imageVersion });

    const nudge = (await (await call('GET', '/api/me/goal/nudge', { as: ava })).json()) as {
      rewardId: number;
      rewardIcon: string;
      rewardImageVersion: number;
      rewardOneTime: boolean;
    };
    expect(nudge).toMatchObject({
      rewardId: id,
      rewardIcon: 'game-console',
      rewardImageVersion: imageVersion,
      rewardOneTime: true,
    });

    // Cancel that goal, buy the reward (after funding enough), and verify a new goal is refused.
    expect((await call('POST', `/api/me/goal/${goalId}/cancel`, { as: ava })).status).toBe(200);
    await fundKid(ava.id, 30_000);
    const buy = await call('POST', `/api/me/rewards/${id}/request`, {
      as: ava,
      body: { clientId: nextId('buy') },
    });
    expect(buy.status).toBe(201);

    const blockedGoal = await call('POST', '/api/me/goal', {
      as: ava,
      body: {
        kind: 'reward',
        rewardId: id,
        targetDate: addDays(localDate(new Date()), 90),
        clientId: nextId('goal'),
      },
    });
    expect(blockedGoal.status).toBe(409);
    expect(((await blockedGoal.json()) as { error: string }).error).toBe('reward_unavailable');
  });
});

describe('reward photos (ADR 0044)', () => {
  it('uploads, serves with versioned cache headers, replaces, removes, and propagates imageVersion to Home and History', async () => {
    await fundKid(ava.id, 5000);
    const id = await createRewardViaApi({
      title: 'Skateboard',
      priceCents: 2000,
      oneTime: true,
      icon: 'star',
      kidIds: [ava.id],
    });

    // No photo yet -> 404.
    expect((await call('GET', `/api/me/rewards/${id}/image`, { as: parent })).status).toBe(404);
    expect((await call('GET', `/api/admin/rewards/${id}/image`, { as: parent })).status).toBe(404);

    // Upload WebP photo.
    const webp = sampleImage('webp');
    const up1 = await call('PUT', `/api/admin/rewards/${id}/image`, {
      as: parent,
      bytes: { data: webp, type: 'image/webp' },
    });
    expect(up1.status).toBe(200);
    const { imageVersion: v1 } = (await up1.json()) as { imageVersion: number };
    expect(v1).toBeGreaterThan(0);

    // Unversioned GET -> private, no-store.
    const unversioned = await call('GET', `/api/me/rewards/${id}/image`, { as: ava });
    expect(unversioned.status).toBe(200);
    expect(unversioned.headers.get('Content-Type')).toBe('image/webp');
    expect(unversioned.headers.get('Cache-Control')).toBe('private, no-store');
    expect(unversioned.headers.get('Vary')).toBe('Cookie');
    expect(unversioned.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(new Uint8Array(await unversioned.arrayBuffer())).toEqual(webp);

    // Versioned GET -> private, immutable.
    const versioned = await call('GET', `/api/me/rewards/${id}/image?v=${v1}`, { as: ava });
    expect(versioned.status).toBe(200);
    expect(versioned.headers.get('Cache-Control')).toBe('private, max-age=31536000, immutable');

    // Back-to-back replacement produces strictly greater imageVersion and updates Content-Type.
    const png = sampleImage('png');
    const up2 = await call('PUT', `/api/admin/rewards/${id}/image`, {
      as: parent,
      bytes: { data: png, type: 'image/png' },
    });
    expect(up2.status).toBe(200);
    const { imageVersion: v2 } = (await up2.json()) as { imageVersion: number };
    expect(v2).toBeGreaterThan(v1);

    // Stale ?v=v1 returns private, no-store.
    const stale = await call('GET', `/api/me/rewards/${id}/image?v=${v1}`, { as: ava });
    expect(stale.headers.get('Cache-Control')).toBe('private, no-store');
    expect(stale.headers.get('Content-Type')).toBe('image/png');

    // Request and approve the reward -> verify imageVersion & rewardId flow to Home and Parent History.
    const req = await call('POST', `/api/me/rewards/${id}/request`, {
      as: ava,
      body: { clientId: nextId('buy') },
    });
    expect(req.status).toBe(201);
    const { id: redemptionId } = (await req.json()) as { id: number };

    const adminHome = (await (await call('GET', '/api/admin/home', { as: parent })).json()) as {
      kids: { pendingRedemptions: { rewardId: number; imageVersion: number | null }[] }[];
    };
    const avaCard = adminHome.kids.find((k) => k.pendingRedemptions.length > 0);
    expect(avaCard?.pendingRedemptions[0]).toMatchObject({ rewardId: id, imageVersion: v2 });

    const kidHome = (await (await call('GET', '/api/me/home', { as: ava })).json()) as {
      purchases: { rewardId: number; imageVersion: number | null }[];
    };
    expect(kidHome.purchases[0]).toMatchObject({ rewardId: id, imageVersion: v2 });

    expect(
      (
        await call('POST', `/api/admin/redemptions/${redemptionId}/approve`, {
          as: parent,
          body: {},
        })
      ).status,
    ).toBe(200);

    const activity = (await (
      await call('GET', '/api/admin/activity?days=7&kind=reward', { as: parent })
    ).json()) as { items: { rewardId: number; imageVersion: number | null }[] };
    expect(activity.items[0]).toMatchObject({ rewardId: id, imageVersion: v2 });

    const ledger = (await (
      await call('GET', '/api/admin/ledger?days=7&kind=reward', { as: parent })
    ).json()) as { entries: { rewardId: number; imageVersion: number | null }[] };
    expect(ledger.entries[0]).toMatchObject({ rewardId: id, imageVersion: v2 });

    // Removing photo reverts imageVersion to null and GET returns 404.
    expect((await call('DELETE', `/api/admin/rewards/${id}/image`, { as: parent })).status).toBe(
      200,
    );
    expect((await call('GET', `/api/me/rewards/${id}/image`, { as: parent })).status).toBe(404);
    const after = (await (
      await call('GET', `/api/admin/rewards/${id}`, { as: parent })
    ).json()) as {
      reward: { imageVersion: number | null };
    };
    expect(after.reward.imageVersion).toBeNull();
  });

  it('enforces sibling isolation on kid photo access, keeping access to own archived purchases', async () => {
    await fundKid(ava.id, 5000);
    const id = await createRewardViaApi({
      title: 'Ava Only Prize',
      priceCents: 1000,
      oneTime: true,
      kidIds: [ava.id],
    });
    expect(
      (
        await call('PUT', `/api/admin/rewards/${id}/image`, {
          as: parent,
          bytes: { data: sampleImage('jpeg'), type: 'image/jpeg' },
        })
      ).status,
    ).toBe(200);

    // Ben is not assigned to this reward -> 404 (ADR 0003).
    expect((await call('GET', `/api/me/rewards/${id}/image`, { as: ben })).status).toBe(404);
    // Kid cannot upload or delete photos -> 403.
    expect(
      (
        await call('PUT', `/api/admin/rewards/${id}/image`, {
          as: ava,
          bytes: { data: sampleImage('webp'), type: 'image/webp' },
        })
      ).status,
    ).toBe(403);
    expect((await call('DELETE', `/api/admin/rewards/${id}/image`, { as: ava })).status).toBe(403);

    // Ava buys it, parent archives it -> Ava and parent can still view its photo in history, Ben still 404.
    expect(
      (
        await call('POST', `/api/me/rewards/${id}/request`, {
          as: ava,
          body: { clientId: nextId('buy') },
        })
      ).status,
    ).toBe(201);
    expect((await call('POST', `/api/admin/rewards/${id}/archive`, { as: parent })).status).toBe(
      200,
    );

    expect((await call('GET', `/api/me/rewards/${id}/image`, { as: ava })).status).toBe(200);
    expect((await call('GET', `/api/me/rewards/${id}/image`, { as: parent })).status).toBe(200);
    expect((await call('GET', `/api/me/rewards/${id}/image`, { as: ben })).status).toBe(404);

    // Cannot upload or delete photo on an archived reward.
    expect(
      (
        await call('PUT', `/api/admin/rewards/${id}/image`, {
          as: parent,
          bytes: { data: sampleImage('webp'), type: 'image/webp' },
        })
      ).status,
    ).toBe(404);
    expect((await call('DELETE', `/api/admin/rewards/${id}/image`, { as: parent })).status).toBe(
      404,
    );
  });

  it('validates magic bytes, rejects empty or >100 KB bodies, and bounds streamed uploads', async () => {
    const id = await createRewardViaApi({
      title: 'Camera',
      priceCents: 4000,
      kidIds: [ava.id],
    });
    const path = `/api/admin/rewards/${id}/image`;

    expect(
      (
        await call('PUT', path, {
          as: parent,
          bytes: { data: sampleImage('gif'), type: 'image/webp' },
        })
      ).status,
    ).toBe(415);
    expect(
      (
        await call('PUT', path, {
          as: parent,
          bytes: { data: new TextEncoder().encode('<svg/>'), type: 'image/png' },
        })
      ).status,
    ).toBe(415);
    expect(
      (
        await call('PUT', path, {
          as: parent,
          bytes: { data: new Uint8Array(0), type: 'image/webp' },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('PUT', path, {
          as: parent,
          bytes: { data: sampleImage('webp', 100 * 1024 + 1), type: 'image/webp' },
        })
      ).status,
    ).toBe(413);
    expect(
      (
        await call('PUT', path, {
          as: parent,
          bytes: { data: sampleImage('webp', 100 * 1024), type: 'image/webp' },
        })
      ).status,
    ).toBe(200);

    // Streamed upload without Content-Length stops before exhausting the stream.
    let emitted = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (emitted >= 12) {
          controller.close();
          return;
        }
        controller.enqueue(
          emitted === 0 ? sampleImage('webp', 16 * 1024) : new Uint8Array(16 * 1024),
        );
        emitted += 1;
      },
    });
    const ctx = createExecutionContext();
    const res = await app.fetch(
      new Request(`http://localhost${path}`, {
        method: 'PUT',
        headers: {
          Cookie: parent.cookie,
          Origin: 'http://localhost',
          'Content-Type': 'image/webp',
        },
        body: stream,
      }),
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(413);
    expect(emitted).toBeLessThan(12);
  });
});
