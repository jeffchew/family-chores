// Tests for parent History & ledger routes: GET /api/admin/activity and GET /api/admin/ledger
// (spec 5.8, ADR 0005). Permanent.
//
// Why: parents use this view to audit all kids' decisions and money movements without switching
// into "View as kid". We protect role gating, input validation, activity completeness (including
// pending/rejected and excluding withdrawn/cancelled), transfer deduplication in All-kids mode vs.
// directional rows in single-kid mode, text search, pagination, and exact running balances in the
// settled ledger even when filters or pagination are active.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { rangeWindow } from '../../../src/worker/repositories/history';
import { addDays, localDate } from '../../../src/worker/domain/recurrence';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;

interface ActivityResponse {
  range: string;
  kidId: number | null;
  kids: { id: number; displayName: string; balanceCents: number; reservedCents: number }[];
  total: number;
  truncated: boolean;
  items: {
    key: string;
    kind: string;
    kidId: number;
    kidName: string;
    title: string;
    amountCents: number;
    status: string;
    at: number;
    kidComment: string | null;
    reviewComment: string | null;
    reviewerName: string | null;
    transferDirection?: string;
    otherKidName?: string;
  }[];
}

interface LedgerResponse {
  range: string;
  kidId: number | null;
  kids: { id: number; displayName: string; balanceCents: number; reservedCents: number }[];
  summary: {
    inCents: number;
    outCents: number;
    netCents: number;
    currentBalanceCents: number;
    reservedCents: number;
  };
  total: number;
  truncated: boolean;
  entries: {
    id: number;
    kidId: number;
    kidName: string;
    kind: string;
    deltaCents: number;
    balanceAfterCents: number | null;
    title: string;
    actorName: string;
    kidComment: string | null;
    note: string | null;
    createdAt: number;
  }[];
}

async function createDailyChore(
  title: string,
  valueCents: number,
  kids: Caller[],
  maxPerPeriod = 3,
) {
  const t = await call('POST', '/api/admin/templates', {
    as: parent,
    body: { title, description: '', valueCents, maxPerPeriod, category: 'household' },
  });
  expect(t.status).toBe(201);
  const { id: templateId } = (await t.json()) as { id: number };
  const a = await call('POST', '/api/admin/assignments', {
    as: parent,
    body: {
      templateId,
      kidIds: kids.map((k) => k.id),
      kind: 'recurring',
      cadence: { type: 'daily' },
    },
  });
  expect(a.status).toBe(201);
}

async function createReward(title: string, priceCents: number, kids: Caller[]) {
  const r = await call('POST', '/api/admin/rewards', {
    as: parent,
    body: {
      title,
      description: '',
      priceCents,
      dailyLimit: 5,
      kidIds: kids.map((k) => k.id),
    },
  });
  expect(r.status).toBe(201);
  return ((await r.json()) as { id: number }).id;
}

async function firstChoreId(who: Caller): Promise<number> {
  const res = await call('GET', '/api/me/chores', { as: who });
  const { chores } = (await res.json()) as { chores: { id: number }[] };
  if (!chores[0]) throw new Error('expected at least one chore');
  return chores[0].id;
}

describe('parent history & ledger routes', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  it('refuses anonymous callers and kids, and validates query parameters', async () => {
    expect((await call('GET', '/api/admin/activity')).status).toBe(401);
    expect((await call('GET', '/api/admin/ledger')).status).toBe(401);
    expect((await call('GET', '/api/admin/activity', { as: ava })).status).toBe(403);
    expect((await call('GET', '/api/admin/ledger', { as: ben })).status).toBe(403);

    expect((await call('GET', '/api/admin/activity?days=14', { as: parent })).status).toBe(400);
    expect((await call('GET', '/api/admin/activity?kind=bogus', { as: parent })).status).toBe(400);
    expect((await call('GET', '/api/admin/activity?status=bogus', { as: parent })).status).toBe(
      400,
    );
    expect((await call('GET', '/api/admin/activity?kidId=abc', { as: parent })).status).toBe(400);
    expect((await call('GET', '/api/admin/ledger?limit=0', { as: parent })).status).toBe(400);
    expect((await call('GET', '/api/admin/ledger?limit=101', { as: parent })).status).toBe(400);
    expect((await call('GET', '/api/admin/ledger?offset=-1', { as: parent })).status).toBe(400);
    expect(
      (await call('GET', `/api/admin/ledger?q=${'x'.repeat(101)}`, { as: parent })).status,
    ).toBe(400);
  });

  it('returns unified household activity with filters, search, transfer deduplication, and excludes undo/cancelled', async () => {
    await createDailyChore('Walk the dog', 300, [ava, ben], 3);
    const rewardId = await createReward('Ice cream cone', 150, [ava]);

    // 1. Ava submits chore -> approved (+300).
    const avaChore = await firstChoreId(ava);
    const s1 = (await (
      await call('POST', `/api/me/chores/${avaChore}/submit`, {
        as: ava,
        body: { clientId: 'hist-sub-01', comment: 'Walked around the block' },
      })
    ).json()) as { id: number };
    expect(
      (
        await call('POST', `/api/admin/submissions/${s1.id}/approve`, {
          as: parent,
          body: { comment: 'Great job!' },
        })
      ).status,
    ).toBe(200);

    // 2. Ava submits chore -> rejected with note.
    const s2 = (await (
      await call('POST', `/api/me/chores/${avaChore}/submit`, {
        as: ava,
        body: { clientId: 'hist-sub-02' },
      })
    ).json()) as { id: number };
    expect(
      (
        await call('POST', `/api/admin/submissions/${s2.id}/reject`, {
          as: parent,
          body: { comment: 'Forgot leash cleanup' },
        })
      ).status,
    ).toBe(200);

    // 3. Ava submits chore -> withdraws (Undo): must NOT show up in activity.
    const s3 = (await (
      await call('POST', `/api/me/chores/${avaChore}/submit`, {
        as: ava,
        body: { clientId: 'hist-sub-03' },
      })
    ).json()) as { id: number };
    expect((await call('POST', `/api/me/submissions/${s3.id}/withdraw`, { as: ava })).status).toBe(
      200,
    );

    // 4. Parent adds adjustment to Ava (+500).
    expect(
      (
        await call('POST', `/api/admin/kids/${ava.id}/adjustments`, {
          as: parent,
          body: {
            clientId: 'hist-adj-01',
            direction: 'add',
            amountCents: 500,
            category: 'bonus',
            reason: 'Birthday surprise',
            note: 'From grandparents',
          },
        })
      ).status,
    ).toBe(201);

    // 5. Ava requests reward -> approved (-150), and a second request -> cancelled (excluded).
    const r1 = (await (
      await call('POST', `/api/me/rewards/${rewardId}/request`, {
        as: ava,
        body: { clientId: 'hist-rew-01', comment: 'Chocolate swirl' },
      })
    ).json()) as { id: number };
    expect(
      (await call('POST', `/api/admin/redemptions/${r1.id}/approve`, { as: parent, body: {} }))
        .status,
    ).toBe(200);

    const r2 = (await (
      await call('POST', `/api/me/rewards/${rewardId}/request`, {
        as: ava,
        body: { clientId: 'hist-rew-02' },
      })
    ).json()) as { id: number };
    expect((await call('POST', `/api/me/redemptions/${r2.id}/cancel`, { as: ava })).status).toBe(
      200,
    );

    // 6. Ava transfers $1.00 to Ben -> approved.
    const t1 = (await (
      await call('POST', '/api/me/transfers', {
        as: ava,
        body: {
          clientId: 'hist-tr-01',
          toKidId: ben.id,
          amountCents: 100,
          comment: 'For sharing lego',
        },
      })
    ).json()) as { id: number };
    expect(
      (await call('POST', `/api/admin/transfers/${t1.id}/approve`, { as: parent, body: {} }))
        .status,
    ).toBe(200);

    // 7. Ben requests a bonus (stays pending).
    expect(
      (
        await call('POST', '/api/me/bonus-requests', {
          as: ben,
          body: {
            clientId: 'hist-bon-01',
            amountCents: 225,
            category: 'coins_cash',
            comment: 'Cashing in quarters',
          },
        })
      ).status,
    ).toBe(201);

    // All kids view: 6 active items (approved chore, rejected chore, adjustment, approved reward,
    // 1 deduplicated transfer "Ava → Ben", pending bonus). Withdrawn chore & cancelled reward excluded.
    const allRes = await call('GET', '/api/admin/activity?days=30', { as: parent });
    expect(allRes.status).toBe(200);
    const all = (await allRes.json()) as ActivityResponse;
    expect(all.total).toBe(6);
    expect(all.kids.map((k) => k.displayName)).toEqual(['Ava', 'Ben']);
    const transferInAll = all.items.filter((i) => i.kind === 'transfer');
    expect(transferInAll).toHaveLength(1);
    expect(transferInAll[0]).toMatchObject({
      title: 'Ava → Ben',
      amountCents: 100,
      transferDirection: 'between',
    });

    // Single-kid view for Ben shows his pending bonus AND the incoming approved transfer from Ava.
    const benRes = await call('GET', `/api/admin/activity?days=30&kidId=${ben.id}`, {
      as: parent,
    });
    const benAct = (await benRes.json()) as ActivityResponse;
    expect(benAct.total).toBe(2);
    expect(benAct.items.find((i) => i.kind === 'transfer')).toMatchObject({
      title: 'Received from Ava',
      amountCents: 100,
      transferDirection: 'received',
    });

    // Single-kid view for Ava shows outgoing transfer as negative "Sent to Ben".
    const avaRes = await call('GET', `/api/admin/activity?days=30&kidId=${ava.id}&kind=transfer`, {
      as: parent,
    });
    const avaTr = (await avaRes.json()) as ActivityResponse;
    expect(avaTr.total).toBe(1);
    expect(avaTr.items[0]).toMatchObject({
      title: 'Sent to Ben',
      amountCents: -100,
      transferDirection: 'sent',
    });

    // Status filter: rejected returns only the rejected chore.
    const rejRes = await call('GET', '/api/admin/activity?days=30&status=rejected', { as: parent });
    const rej = (await rejRes.json()) as ActivityResponse;
    expect(rej.total).toBe(1);
    expect(rej.items[0]).toMatchObject({
      kind: 'chore',
      status: 'rejected',
      reviewComment: 'Forgot leash cleanup',
      reviewerName: 'Pat',
    });

    // Search across title, reason, kid comment, and parent note.
    const searchNote = (await (
      await call('GET', '/api/admin/activity?days=30&q=grandparents', { as: parent })
    ).json()) as ActivityResponse;
    expect(searchNote.total).toBe(1);
    expect(searchNote.items[0]?.title).toBe('Birthday surprise');

    const searchComment = (await (
      await call('GET', '/api/admin/activity?days=30&q=quarters', { as: parent })
    ).json()) as ActivityResponse;
    expect(searchComment.total).toBe(1);
    expect(searchComment.items[0]?.kind).toBe('bonus');

    // Pagination slices accurately.
    const page1 = (await (
      await call('GET', '/api/admin/activity?days=30&limit=2&offset=0', { as: parent })
    ).json()) as ActivityResponse;
    const page2 = (await (
      await call('GET', '/api/admin/activity?days=30&limit=2&offset=2', { as: parent })
    ).json()) as ActivityResponse;
    expect(page1.total).toBe(6);
    expect(page1.items).toHaveLength(2);
    expect(page2.items).toHaveLength(2);
    expect(page1.items[0]?.key).not.toBe(page2.items[0]?.key);
  });

  it('computes exact running balances in the ledger across filters, pagination, and >30-day windows', async () => {
    await createDailyChore('Clean room', 400, [ava], 3);
    const rewardId = await createReward('Sticker pack', 150, [ava]);
    const choreId = await firstChoreId(ava);

    // 1. Old chore approved 45 days ago (+400 -> balance 400).
    const sOld = (await (
      await call('POST', `/api/me/chores/${choreId}/submit`, {
        as: ava,
        body: { clientId: 'led-sub-old' },
      })
    ).json()) as { id: number };
    expect(
      (await call('POST', `/api/admin/submissions/${sOld.id}/approve`, { as: parent })).status,
    ).toBe(200);
    const oldEpoch = Math.floor(Date.now() / 1000) - 45 * 86_400;
    await env.DB.prepare('UPDATE point_ledger SET created_at = ? WHERE ref_type = ? AND ref_id = ?')
      .bind(oldEpoch, 'chore_submission', sOld.id)
      .run();

    // 2. Recent adjustment (+200 -> balance 600).
    expect(
      (
        await call('POST', `/api/admin/kids/${ava.id}/adjustments`, {
          as: parent,
          body: {
            clientId: 'led-adj-01',
            direction: 'add',
            amountCents: 200,
            category: 'coins_cash',
            reason: 'Piggy bank deposit',
          },
        })
      ).status,
    ).toBe(201);

    // 3. Recent reward approved (-150 -> balance 450).
    const r1 = (await (
      await call('POST', `/api/me/rewards/${rewardId}/request`, {
        as: ava,
        body: { clientId: 'led-rew-01' },
      })
    ).json()) as { id: number };
    expect(
      (await call('POST', `/api/admin/redemptions/${r1.id}/approve`, { as: parent })).status,
    ).toBe(200);

    // 4. Pending reward reserves 150 (must NOT appear in ledger, must appear in summary.reservedCents).
    expect(
      (
        await call('POST', `/api/me/rewards/${rewardId}/request`, {
          as: ava,
          body: { clientId: 'led-rew-pending' },
        })
      ).status,
    ).toBe(201);

    // 30-day window for Ava: sees only the 2 recent entries, with exact running balances (450, 600).
    const recent = (await (
      await call('GET', `/api/admin/ledger?days=30&kidId=${ava.id}`, { as: parent })
    ).json()) as LedgerResponse;
    expect(recent.total).toBe(2);
    expect(recent.summary).toEqual({
      inCents: 200,
      outCents: 150,
      netCents: 50,
      currentBalanceCents: 450,
      reservedCents: 150,
    });
    expect(
      recent.entries.map((e) => ({
        kind: e.kind,
        delta: e.deltaCents,
        after: e.balanceAfterCents,
      })),
    ).toEqual([
      { kind: 'reward', delta: -150, after: 450 },
      { kind: 'adjustment', delta: 200, after: 600 },
    ]);

    // All-time window includes the 45-day-old chore (+400 -> balance 400).
    const allTime = (await (
      await call('GET', `/api/admin/ledger?days=all&kidId=${ava.id}`, { as: parent })
    ).json()) as LedgerResponse;
    expect(allTime.total).toBe(3);
    expect(
      allTime.entries.map((e) => ({
        kind: e.kind,
        delta: e.deltaCents,
        after: e.balanceAfterCents,
      })),
    ).toEqual([
      { kind: 'reward', delta: -150, after: 450 },
      { kind: 'adjustment', delta: 200, after: 600 },
      { kind: 'chore', delta: 400, after: 400 },
    ]);

    // Filtering by kind='adjustment' preserves its exact running balance (600, not 450!).
    const adjOnly = (await (
      await call('GET', `/api/admin/ledger?days=all&kidId=${ava.id}&kind=adjustment`, {
        as: parent,
      })
    ).json()) as LedgerResponse;
    expect(adjOnly.total).toBe(1);
    expect(adjOnly.entries[0]).toMatchObject({
      title: 'Piggy bank deposit',
      deltaCents: 200,
      balanceAfterCents: 600,
    });

    // All-kids ledger omits running balance (null) since entries interleave multiple kids.
    const allKids = (await (
      await call('GET', '/api/admin/ledger?days=all', { as: parent })
    ).json()) as LedgerResponse;
    expect(allKids.total).toBe(3);
    expect(allKids.entries.every((e) => e.balanceAfterCents === null)).toBe(true);
  });

  it('computes exact America/New_York midnight boundaries for Today and Yesterday, including DST', () => {
    // Normal EST morning (2026-12-14 09:30 AM EST = 14:30 UTC).
    const estMorning = new Date('2026-12-14T14:30:00.000Z');
    expect(rangeWindow('1', estMorning)).toEqual({
      startEpoch: Date.UTC(2026, 11, 14, 5, 0, 0) / 1000,
      endEpoch: Date.UTC(2026, 11, 15, 5, 0, 0) / 1000,
    });
    expect(rangeWindow('yesterday', estMorning)).toEqual({
      startEpoch: Date.UTC(2026, 11, 13, 5, 0, 0) / 1000,
      endEpoch: Date.UTC(2026, 11, 14, 5, 0, 0) / 1000,
    });

    // Late EST evening (2026-12-14 11:30 PM EST = 2026-12-15 04:30 UTC) stays on Dec 14 NY.
    const estLateEvening = new Date('2026-12-15T04:30:00.000Z');
    expect(rangeWindow('1', estLateEvening)).toEqual({
      startEpoch: Date.UTC(2026, 11, 14, 5, 0, 0) / 1000,
      endEpoch: Date.UTC(2026, 11, 15, 5, 0, 0) / 1000,
    });
    expect(rangeWindow('yesterday', estLateEvening)).toEqual({
      startEpoch: Date.UTC(2026, 11, 13, 5, 0, 0) / 1000,
      endEpoch: Date.UTC(2026, 11, 14, 5, 0, 0) / 1000,
    });

    // Spring-forward day (2026-03-08) is 23 hours long in America/New_York.
    const springForward = rangeWindow('1', new Date('2026-03-08T15:00:00.000Z'));
    expect(springForward.endEpoch! - springForward.startEpoch!).toBe(23 * 3600);

    // Fall-back day (2026-11-01) is 25 hours long in America/New_York.
    const fallBack = rangeWindow('1', new Date('2026-11-01T15:00:00.000Z'));
    expect(fallBack.endEpoch! - fallBack.startEpoch!).toBe(25 * 3600);
  });

  it('filters Today (12am–now) and Yesterday (12am–12am) cleanly without bleeding across midnight, with exact running balances', async () => {
    const now = new Date();
    const todayWin = rangeWindow('1', now);
    const yesterdayWin = rangeWindow('yesterday', now);
    const todayStart = todayWin.startEpoch!;
    const yesterdayStart = yesterdayWin.startEpoch!;

    const addBackdatedAdj = async (
      clientId: string,
      reason: string,
      amountCents: number,
      epochSec: number,
    ) => {
      expect(
        (
          await call('POST', `/api/admin/kids/${ava.id}/adjustments`, {
            as: parent,
            body: {
              clientId,
              direction: 'add',
              amountCents,
              category: 'bonus',
              reason,
            },
          })
        ).status,
      ).toBe(201);
      await env.DB.prepare('UPDATE adjustments SET created_at = ? WHERE reason = ?')
        .bind(epochSec, reason)
        .run();
      await env.DB.prepare(
        `UPDATE point_ledger SET created_at = ?
         WHERE ref_type = 'adjustment'
           AND ref_id = (SELECT id FROM adjustments WHERE reason = ?)`,
      )
        .bind(epochSec, reason)
        .run();
    };

    // 1. 11:59:59 PM two days ago (+100 -> balance 100). Excluded from Today & Yesterday.
    await addBackdatedAdj('win-adj-1', 'Two days ago 11:59pm', 100, yesterdayStart - 1);
    // 2. 12:00:00 AM yesterday (+200 -> balance 300). Included in Yesterday only.
    await addBackdatedAdj('win-adj-2', 'Yesterday 12:00am', 200, yesterdayStart);
    // 3. 11:59:59 PM yesterday (+300 -> balance 600). Within last 24h, but MUST stay in Yesterday only.
    await addBackdatedAdj('win-adj-3', 'Yesterday 11:59pm', 300, todayStart - 1);
    // 4. 12:00:00 AM today (+400 -> balance 1000). Included in Today only.
    await addBackdatedAdj('win-adj-4', 'Today 12:00am', 400, todayStart);
    // 5. Right now (+125 -> balance 1125). Included in Today only.
    expect(
      (
        await call('POST', `/api/admin/kids/${ava.id}/adjustments`, {
          as: parent,
          body: {
            clientId: 'win-adj-5',
            direction: 'add',
            amountCents: 125,
            category: 'bonus',
            reason: 'Happened today',
          },
        })
      ).status,
    ).toBe(201);

    // Today (days=1): only today's two entries (12:00am + now), NOT yesterday 11:59pm.
    const actToday = (await (
      await call('GET', '/api/admin/activity?days=1', { as: parent })
    ).json()) as ActivityResponse;
    expect(actToday.range).toBe('1');
    expect(actToday.total).toBe(2);
    expect(actToday.items.map((i) => i.title)).toEqual(['Happened today', 'Today 12:00am']);

    const ledToday = (await (
      await call('GET', `/api/admin/ledger?days=1&kidId=${ava.id}`, { as: parent })
    ).json()) as LedgerResponse;
    expect(ledToday.range).toBe('1');
    expect(ledToday.total).toBe(2);
    expect(
      ledToday.entries.map((e) => ({
        title: e.title,
        delta: e.deltaCents,
        after: e.balanceAfterCents,
      })),
    ).toEqual([
      { title: 'Happened today', delta: 125, after: 1125 },
      { title: 'Today 12:00am', delta: 400, after: 1000 },
    ]);
    expect(ledToday.summary).toMatchObject({
      inCents: 525,
      outCents: 0,
      netCents: 525,
      currentBalanceCents: 1125,
    });

    // Yesterday (days=yesterday): strictly yesterday's 12:00am–11:59:59pm entries, with exact
    // historical running balances (600 and 300, NOT polluted by today's +525).
    const actYesterday = (await (
      await call('GET', '/api/admin/activity?days=yesterday', { as: parent })
    ).json()) as ActivityResponse;
    expect(actYesterday.range).toBe('yesterday');
    expect(actYesterday.total).toBe(2);
    expect(actYesterday.items.map((i) => i.title)).toEqual([
      'Yesterday 11:59pm',
      'Yesterday 12:00am',
    ]);

    const ledYesterday = (await (
      await call('GET', `/api/admin/ledger?days=yesterday&kidId=${ava.id}`, { as: parent })
    ).json()) as LedgerResponse;
    expect(ledYesterday.range).toBe('yesterday');
    expect(ledYesterday.total).toBe(2);
    expect(
      ledYesterday.entries.map((e) => ({
        title: e.title,
        delta: e.deltaCents,
        after: e.balanceAfterCents,
      })),
    ).toEqual([
      { title: 'Yesterday 11:59pm', delta: 300, after: 600 },
      { title: 'Yesterday 12:00am', delta: 200, after: 300 },
    ]);
    expect(ledYesterday.summary).toMatchObject({
      inCents: 500,
      outCents: 0,
      netCents: 500,
      currentBalanceCents: 1125,
    });

    // 7-day window includes all 5 entries.
    const actWeek = (await (
      await call('GET', '/api/admin/activity?days=7', { as: parent })
    ).json()) as ActivityResponse;
    expect(actWeek.total).toBe(5);
  });

  it('can match a late chore by the day it is for (basis=chore_day) instead of when it was sent', async () => {
    await createDailyChore('Feed the cat', 250, [ava], 1);
    // The app starts an assignment today, so backdate it to give yesterday a chore to send late.
    const today = localDate(new Date());
    const yesterday = addDays(today, -1);
    await env.DB.prepare('UPDATE chore_assignments SET starts_on = ?')
      .bind(addDays(today, -10))
      .run();

    const listed = await call('GET', `/api/me/chores?date=${yesterday}`, { as: ava });
    const { chores } = (await listed.json()) as { chores: { id: number }[] };
    const choreId = chores[0]?.id;
    if (choreId === undefined) throw new Error('expected a chore for yesterday');
    const sent = await call('POST', `/api/me/chores/${choreId}/submit`, {
      as: ava,
      body: { clientId: 'late-hist-01' },
    });
    expect(sent.status).toBe(201);
    const { id: subId } = (await sent.json()) as { id: number };
    expect(
      (await call('POST', `/api/admin/submissions/${subId}/approve`, { as: parent })).status,
    ).toBe(200);

    // An unrelated row dated today, which chore-day mode must leave out.
    expect(
      (
        await call('POST', `/api/admin/kids/${ava.id}/adjustments`, {
          as: parent,
          body: {
            clientId: 'late-hist-adj',
            direction: 'add',
            amountCents: 100,
            category: 'bonus',
            reason: 'Same-day bonus',
          },
        })
      ).status,
    ).toBe(201);

    const get = async (qs: string): Promise<ActivityResponse> =>
      (await (
        await call('GET', `/api/admin/activity?${qs}`, { as: parent })
      ).json()) as ActivityResponse;

    // By when it happened, the late send sits under today, not yesterday.
    expect((await get('days=yesterday')).total).toBe(0);
    expect((await get('days=1&kind=chore')).total).toBe(1);

    // By the day it is for, it sits under yesterday, and today shows no chore.
    const forYesterday = await get('days=yesterday&basis=chore_day');
    expect(forYesterday.total).toBe(1);
    expect(forYesterday.items[0]).toMatchObject({
      kind: 'chore',
      title: 'Feed the cat',
      status: 'approved',
    });
    expect((await get('days=1&basis=chore_day')).total).toBe(0);

    // Chore-day mode returns chores only, so the same-day bonus is left out even on a wide range.
    const wide = await get('days=7&basis=chore_day');
    expect(wide.total).toBe(1);
    expect(wide.items.every((i) => i.kind === 'chore')).toBe(true);

    expect((await call('GET', '/api/admin/activity?basis=bogus', { as: parent })).status).toBe(400);
  });
});
