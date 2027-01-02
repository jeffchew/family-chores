// Direct tests for the read-only queries behind the Gemini household assistant
// (src/worker/repositories/chatQueries.ts). Permanent. Run by `npm test`.
//
// Why: the assistant answers money questions ("how much did Ava earn in March?") from these
// queries, so a wrong date window, status filter or total gives the family a wrong dollar figure.
// They also enforce sibling isolation (ADR 0003): a kid actor must only ever see their own rows,
// whatever kidId the model asks for. tests/chatInsights.test.ts and tests/investments.test.ts reach
// these functions only through the chat route or the investment path, so every filter, date
// window and role rule is pinned down here against a real local D1.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../../../src/worker/actor';
import {
  getChatContextSummary,
  listChoresAndRewardsForChat,
  nyDayStartEpoch,
  queryAdjustmentsAndBonuses,
  queryChoreCompletions,
  queryInvestments,
  queryLedger,
  queryRedemptions,
  queryTransfers,
} from '../../../src/worker/repositories/chatQueries';
import { SAVINGS_INTEREST_CAP_CENTS } from '../../../src/worker/domain/savings';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;
let cy: Caller;
let parentActor: Actor;
let avaActor: Actor;
let benActor: Actor;
let dishesId: number;
let bedId: number;
let iceCreamId: number;
let movieId: number;
// Makes every client_id and ledger ref_id unique within a test.
let seq = 0;

/** Epoch seconds for an hour of a household (New York) calendar day. */
const at = (day: string, hour = 12): number => nyDayStartEpoch(day)! + hour * 3600;
const mar = (d: number, hour = 12): number => at(`2026-03-${String(d).padStart(2, '0')}`, hour);

const actorOf = (caller: Caller, role: Actor['role'], displayName: string): Actor => ({
  id: caller.id,
  role,
  displayName,
});

async function createChore(title: string, valueCents: number): Promise<number> {
  const res = await call('POST', '/api/admin/chores', {
    as: parent,
    body: {
      title,
      valueCents,
      maxPerPeriod: 1,
      kind: 'recurring',
      cadence: { type: 'daily' },
      kidIds: [ava.id, ben.id],
    },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: number }).id;
}

async function createReward(title: string, priceCents: number, kidIds: number[]): Promise<number> {
  const res = await call('POST', '/api/admin/rewards', {
    as: parent,
    body: { title, description: '', priceCents, dailyLimit: 5, kidIds },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: number }).id;
}

/** Inserts one chore submission straight into the database. `tag` is stored as the kid comment. */
async function seedSubmission(p: {
  templateId: number;
  kidId: number;
  status: 'pending' | 'approved' | 'rejected';
  at: number;
  cents?: number | null;
  tier?: string | null;
  withdrawn?: boolean;
  tag: string;
}): Promise<void> {
  const assignment = await env.DB.prepare(
    'SELECT id FROM chore_assignments WHERE template_id = ? AND kid_id = ?',
  )
    .bind(p.templateId, p.kidId)
    .first<{ id: number }>();
  seq += 1;
  await env.DB.prepare(
    `INSERT INTO chore_occurrences (assignment_id, kid_id, period_key, due_on, status, created_at)
     VALUES (?, ?, ?, '2026-03-01', 'done', ?)`,
  )
    .bind(assignment!.id, p.kidId, `p-${seq}`, p.at)
    .run();
  const occ = await env.DB.prepare('SELECT id FROM chore_occurrences WHERE period_key = ?')
    .bind(`p-${seq}`)
    .first<{ id: number }>();
  await env.DB.prepare(
    `INSERT INTO chore_submissions
       (occurrence_id, kid_id, seq, client_id, submitted_at, status, reviewed_by, reviewed_at,
        cents_awarded, tier_label, withdrawn_at, kid_comment)
     VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      occ!.id,
      p.kidId,
      `c-${seq}`,
      p.at,
      p.status,
      p.status === 'pending' ? null : parent.id,
      p.status === 'pending' ? null : p.at + 60,
      p.cents ?? null,
      p.tier ?? null,
      p.withdrawn ? p.at + 120 : null,
      p.tag,
    )
    .run();
}

async function seedTransfer(p: {
  from: Caller;
  to: Caller;
  cents: number;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  at: number;
  tag: string;
  reviewComment?: string;
}): Promise<void> {
  seq += 1;
  await env.DB.prepare(
    `INSERT INTO transfers
       (from_kid_id, to_kid_id, amount_cents, status, comment, review_comment, client_id,
        requested_at, reviewed_by, reviewed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      p.from.id,
      p.to.id,
      p.cents,
      p.status,
      p.tag,
      p.reviewComment ?? null,
      `t-${seq}`,
      p.at,
      p.status === 'pending' ? null : parent.id,
      p.status === 'pending' ? null : p.at + 3600,
    )
    .run();
}

async function seedLedger(p: {
  kid: Caller;
  cents: number;
  type: 'chore' | 'redemption' | 'adjustment' | 'refund';
  refType: string;
  at: number;
  tag: string;
}): Promise<void> {
  seq += 1;
  await env.DB.prepare(
    `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      p.kid.id,
      p.cents,
      p.type,
      p.refType,
      seq,
      p.type === 'adjustment' ? 'because' : null,
      p.tag,
      parent.id,
      p.at,
    )
    .run();
}

async function seedRedemption(p: {
  rewardId: number;
  kid: Caller;
  cents: number;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  at: number;
  tag: string;
}): Promise<void> {
  seq += 1;
  const day = new Date((p.at - 4 * 3600) * 1000).toISOString().slice(0, 10);
  await env.DB.prepare(
    `INSERT INTO reward_redemptions
       (reward_id, kid_id, cost_cents_snapshot, status, requested_at, requested_on, client_id,
        kid_comment, reviewed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      p.rewardId,
      p.kid.id,
      p.cents,
      p.status,
      p.at,
      day,
      `r-${seq}`,
      p.tag,
      p.status === 'pending' ? null : p.at + 60,
    )
    .run();
}

const tags = (items: { kidComment?: string | null; comment?: string | null }[]): string[] =>
  items.map((i) => (i.kidComment ?? i.comment) as string);

beforeEach(async () => {
  await resetAuthTables();
  seq = 0;
  parent = await signedIn('parent', 'Pat');
  ava = await signedIn('kid', 'Ava');
  ben = await signedIn('kid', 'Ben');
  cy = await signedIn('kid', 'Cy');
  parentActor = actorOf(parent, 'parent', 'Pat');
  avaActor = actorOf(ava, 'kid', 'Ava');
  benActor = actorOf(ben, 'kid', 'Ben');
  dishesId = await createChore('Wash Dishes', 100);
  bedId = await createChore('Make Bed', 25);
  iceCreamId = await createReward('Ice Cream', 50, [ava.id, ben.id]);
  movieId = await createReward('Movie Night', 200, [ava.id]);
});

describe('nyDayStartEpoch', () => {
  it('returns local midnight as a UTC second, across winter, summer and DST changes', () => {
    expect(nyDayStartEpoch('2026-01-15')).toBe(Date.UTC(2026, 0, 15, 5) / 1000); // EST, UTC-5
    expect(nyDayStartEpoch('2026-07-15')).toBe(Date.UTC(2026, 6, 15, 4) / 1000); // EDT, UTC-4
    // Spring forward is at 2am on 8 March, so midnight that day is still EST and the next is EDT.
    expect(nyDayStartEpoch('2026-03-08')).toBe(Date.UTC(2026, 2, 8, 5) / 1000);
    expect(nyDayStartEpoch('2026-03-09')).toBe(Date.UTC(2026, 2, 9, 4) / 1000);
    // Fall back is at 2am on 1 November, so midnight that day is still EDT and the next is EST.
    expect(nyDayStartEpoch('2026-11-01')).toBe(Date.UTC(2026, 10, 1, 4) / 1000);
    expect(nyDayStartEpoch('2026-11-02')).toBe(Date.UTC(2026, 10, 2, 5) / 1000);
  });

  it('honours an explicit time zone, including one ahead of UTC', () => {
    expect(nyDayStartEpoch('2026-01-15', 'Asia/Tokyo')).toBe(Date.UTC(2026, 0, 14, 15) / 1000);
    expect(nyDayStartEpoch('2026-01-15', 'UTC')).toBe(Date.UTC(2026, 0, 15) / 1000);
  });

  it('returns null for anything that is not YYYY-MM-DD', () => {
    for (const bad of ['', 'nope', '2026-1-5', '15/01/2026', '2026-01-15T00:00:00Z']) {
      expect(nyDayStartEpoch(bad)).toBeNull();
    }
  });
});

describe('getChatContextSummary', () => {
  it('gives a kid only their own row, with spendable, reserved, savings and investing money', async () => {
    await env.DB.prepare(
      'UPDATE users SET balance_cents = 900, reserved_cents = 250, savings_cents = 400 WHERE id = ?',
    )
      .bind(ava.id)
      .run();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO investments (kid_id, principal_cents, duration_days, bonus_bps, bonus_cents,
           maturity_cents, status, created_by, created_at, matures_at)
         VALUES (?, 300, 30, 1000, 30, 330, 'active', ?, 1, 2)`,
      ).bind(ava.id, parent.id),
      env.DB.prepare(
        `INSERT INTO investments (kid_id, principal_cents, duration_days, bonus_bps, bonus_cents,
           maturity_cents, status, created_by, created_at, matures_at, resolved_at)
         VALUES (?, 700, 30, 1000, 70, 770, 'redeemed', ?, 1, 2, 2)`,
      ).bind(ava.id, parent.id),
    ]);

    expect(await getChatContextSummary(env.DB, avaActor)).toEqual([
      {
        id: ava.id,
        displayName: 'Ava',
        role: 'kid',
        active: true,
        balanceCents: 900,
        reservedCents: 250,
        availableCents: 650,
        savingsCents: 400,
        // Only the active vault counts as currently invested.
        investingCents: 300,
        shopOpen: true,
      },
    ]);
  });

  it('never shows a negative available balance when more is reserved than held', async () => {
    await env.DB.prepare('UPDATE users SET balance_cents = 100, reserved_cents = 400 WHERE id = ?')
      .bind(ben.id)
      .run();
    const [row] = await getChatContextSummary(env.DB, benActor);
    expect(row!.availableCents).toBe(0);
    const summary = await getChatContextSummary(env.DB, parentActor);
    expect(summary.find((m) => m.id === ben.id)!.availableCents).toBe(0);
  });

  it('returns nothing for a kid whose row no longer exists', async () => {
    expect(
      await getChatContextSummary(env.DB, { id: 987_654, role: 'kid', displayName: 'Ghost' }),
    ).toEqual([]);
  });

  it('lets a parent see the household: parents first, then kids by name, savings only for kids', async () => {
    await env.DB.prepare('UPDATE users SET savings_cents = 120 WHERE id = ?').bind(ben.id).run();
    await env.DB.prepare('UPDATE users SET savings_cents = 77, active = 0 WHERE id = ?')
      .bind(parent.id)
      .run();
    await env.DB.prepare(
      `INSERT INTO investments (kid_id, principal_cents, duration_days, bonus_bps, bonus_cents,
         maturity_cents, status, created_by, created_at, matures_at)
       VALUES (?, 500, 30, 1000, 50, 550, 'active', ?, 1, 2)`,
    )
      .bind(ben.id, parent.id)
      .run();

    const summary = await getChatContextSummary(env.DB, parentActor);
    expect(summary.map((m) => m.displayName)).toEqual(['Pat', 'Ava', 'Ben', 'Cy']);
    expect(summary[0]).toMatchObject({ role: 'parent', active: false, savingsCents: 0 });
    expect(summary.find((m) => m.displayName === 'Ben')).toMatchObject({
      savingsCents: 120,
      investingCents: 500,
    });
    expect(summary.find((m) => m.displayName === 'Ava')).toMatchObject({ investingCents: 0 });
  });
});

describe('queryChoreCompletions', () => {
  beforeEach(async () => {
    await seedSubmission({
      templateId: dishesId,
      kidId: ava.id,
      status: 'approved',
      at: mar(10),
      cents: 100,
      tier: 'Large',
      tag: 'a-dish',
    });
    await seedSubmission({
      templateId: dishesId,
      kidId: ava.id,
      status: 'approved',
      at: mar(11),
      cents: 100,
      withdrawn: true,
      tag: 'a-withdrawn',
    });
    await seedSubmission({
      templateId: bedId,
      kidId: ava.id,
      status: 'approved',
      at: mar(12),
      cents: 25,
      tag: 'a-bed',
    });
    await seedSubmission({
      templateId: bedId,
      kidId: ava.id,
      status: 'pending',
      at: mar(13),
      tag: 'a-pending',
    });
    await seedSubmission({
      templateId: bedId,
      kidId: ava.id,
      status: 'rejected',
      at: mar(14),
      tag: 'a-rejected',
    });
    await seedSubmission({
      templateId: dishesId,
      kidId: ben.id,
      status: 'approved',
      at: mar(12, 15),
      cents: 50,
      tag: 'b-dish',
    });
  });

  it('defaults to approved work, newest first, with money totals and a per-chore breakdown', async () => {
    const res = await queryChoreCompletions(env.DB, parentActor);
    expect(tags(res.items)).toEqual(['b-dish', 'a-bed', 'a-dish']);
    expect(res).toMatchObject({ totalCount: 3, totalAwardedCents: 175, truncated: false });
    expect(res.byChore).toEqual([
      { choreTitle: 'Wash Dishes', count: 2, awardedCents: 150 },
      { choreTitle: 'Make Bed', count: 1, awardedCents: 25 },
    ]);
    // The tier is part of the title the assistant reads, and the kid is named.
    expect(res.items.find((i) => i.kidComment === 'a-dish')).toMatchObject({
      kidName: 'Ava',
      choreTitle: 'Wash Dishes (Large)',
      awardedCents: 100,
    });
  });

  it('never counts a withdrawn submission, whatever the status filter', async () => {
    const all = await queryChoreCompletions(env.DB, parentActor, { status: 'all' });
    expect(tags(all.items)).not.toContain('a-withdrawn');
    expect(all.totalCount).toBe(5);
  });

  it('filters by status and only reports awarded money for approved work', async () => {
    const pending = await queryChoreCompletions(env.DB, parentActor, { status: 'pending' });
    expect(tags(pending.items)).toEqual(['a-pending']);
    expect(pending).toMatchObject({ totalAwardedCents: 0 });
    expect(pending.items[0]!.awardedCents).toBeNull();

    const rejected = await queryChoreCompletions(env.DB, parentActor, { status: 'rejected' });
    expect(tags(rejected.items)).toEqual(['a-rejected']);

    const all = await queryChoreCompletions(env.DB, parentActor, { status: 'all' });
    expect(all.totalAwardedCents).toBe(175);
  });

  it('narrows to one kid for a parent, and returns nothing for an unknown kid', async () => {
    const benOnly = await queryChoreCompletions(env.DB, parentActor, { kidId: ben.id });
    expect(tags(benOnly.items)).toEqual(['b-dish']);
    const nobody = await queryChoreCompletions(env.DB, parentActor, { kidId: 987_654 });
    expect(nobody).toMatchObject({ totalCount: 0, totalAwardedCents: 0, items: [] });
    // A parent id is not a kid, so it cannot be used to read a "kid" history either.
    const notAKid = await queryChoreCompletions(env.DB, parentActor, { kidId: parent.id });
    expect(notAKid.totalCount).toBe(0);
  });

  it('ignores kidId for a kid actor, so a kid can never read a sibling', async () => {
    const res = await queryChoreCompletions(env.DB, benActor, { kidId: ava.id, status: 'all' });
    expect(tags(res.items)).toEqual(['b-dish']);
  });

  it('applies inclusive local-day date windows, and ignores dates that cannot be parsed', async () => {
    const day = (filter: { fromDate?: string; toDate?: string }) =>
      queryChoreCompletions(env.DB, parentActor, { status: 'all', ...filter }).then((r) =>
        tags(r.items).sort(),
      );
    expect(await day({ fromDate: '2026-03-12', toDate: '2026-03-12' })).toEqual([
      'a-bed',
      'b-dish',
    ]);
    expect(await day({ toDate: '2026-03-11' })).toEqual(['a-dish']);
    expect(await day({ fromDate: '2026-03-13' })).toEqual(['a-pending', 'a-rejected']);
    expect(await day({ fromDate: 'garbage', toDate: 'garbage' })).toHaveLength(5);
  });

  it('matches the chore title case-insensitively and ignores a blank needle', async () => {
    const dish = await queryChoreCompletions(env.DB, parentActor, {
      choreTitleContains: '  DISH ',
    });
    expect(tags(dish.items)).toEqual(['b-dish', 'a-dish']);
    expect(dish.totalAwardedCents).toBe(150);
    const blank = await queryChoreCompletions(env.DB, parentActor, { choreTitleContains: '   ' });
    expect(blank.totalCount).toBe(3);
    const none = await queryChoreCompletions(env.DB, parentActor, { choreTitleContains: 'zzz' });
    expect(none.totalCount).toBe(0);
  });

  it('caps the rows returned but still reports the true count and total', async () => {
    const one = await queryChoreCompletions(env.DB, parentActor, { limit: 1 });
    expect(one.items).toHaveLength(1);
    expect(one).toMatchObject({ totalCount: 3, totalAwardedCents: 175, truncated: true });
    // A limit below 1 is raised to 1 and a non-number falls back to the default.
    expect((await queryChoreCompletions(env.DB, parentActor, { limit: 0 })).items).toHaveLength(1);
    expect(
      (await queryChoreCompletions(env.DB, parentActor, { limit: Number.NaN })).items,
    ).toHaveLength(3);
  });
});

describe('queryTransfers', () => {
  beforeEach(async () => {
    await seedTransfer({
      from: ava,
      to: ben,
      cents: 100,
      status: 'approved',
      at: mar(10),
      tag: 'a>b approved',
      reviewComment: 'for ava only',
    });
    await seedTransfer({
      from: ava,
      to: ben,
      cents: 50,
      status: 'pending',
      at: mar(12),
      tag: 'a>b pending',
    });
    await seedTransfer({
      from: ben,
      to: ava,
      cents: 75,
      status: 'approved',
      at: mar(11),
      tag: 'b>a approved',
      reviewComment: 'for ben only',
    });
    await seedTransfer({
      from: ava,
      to: cy,
      cents: 30,
      status: 'rejected',
      at: mar(13),
      tag: 'a>c rejected',
    });
    await seedTransfer({
      from: cy,
      to: ben,
      cents: 20,
      status: 'approved',
      at: mar(14),
      tag: 'c>b approved',
    });
  });

  const comments = (res: { items: { comment: string | null }[] }) =>
    res.items.map((i) => i.comment);

  it('shows a kid what they sent (any status) and what they received once approved', async () => {
    const res = await queryTransfers(env.DB, avaActor);
    expect(comments(res)).toEqual(['a>c rejected', 'a>b pending', 'b>a approved', 'a>b approved']);
    // Only approved transfers add up as money moved.
    expect(res).toMatchObject({ totalCount: 4, totalApprovedCents: 175, truncated: false });
  });

  it("hides the sender's private review comment from the recipient", async () => {
    const forAva = await queryTransfers(env.DB, avaActor);
    expect(forAva.items.find((i) => i.comment === 'b>a approved')!.reviewComment).toBeNull();
    expect(forAva.items.find((i) => i.comment === 'a>b approved')!.reviewComment).toBe(
      'for ava only',
    );
    const forBen = await queryTransfers(env.DB, benActor);
    expect(forBen.items.find((i) => i.comment === 'a>b approved')!.reviewComment).toBeNull();
    expect(forBen.items.find((i) => i.comment === 'b>a approved')!.reviewComment).toBe(
      'for ben only',
    );
  });

  it('does not show a kid a pending transfer sent to them, or a transfer between other kids', async () => {
    const forBen = await queryTransfers(env.DB, benActor);
    expect(comments(forBen)).toEqual(['c>b approved', 'b>a approved', 'a>b approved']);
    const forCy = await queryTransfers(env.DB, actorOf(cy, 'kid', 'Cy'));
    expect(comments(forCy)).toEqual(['c>b approved']);
  });

  it('applies status and date filters to a kid view', async () => {
    const approved = await queryTransfers(env.DB, avaActor, { status: 'approved' });
    expect(comments(approved)).toEqual(['b>a approved', 'a>b approved']);
    const window = await queryTransfers(env.DB, avaActor, {
      fromDate: '2026-03-11',
      toDate: '2026-03-12',
    });
    expect(comments(window)).toEqual(['a>b pending', 'b>a approved']);
    const fromOnly = await queryTransfers(env.DB, avaActor, { fromDate: '2026-03-13' });
    expect(comments(fromOnly)).toEqual(['a>c rejected']);
    const toOnly = await queryTransfers(env.DB, avaActor, { toDate: '2026-03-10' });
    expect(comments(toOnly)).toEqual(['a>b approved']);
  });

  it('lets a parent see every transfer in the household', async () => {
    const res = await queryTransfers(env.DB, parentActor);
    expect(res.totalCount).toBe(5);
    expect(res.totalApprovedCents).toBe(195);
    expect(res.items[0]).toMatchObject({
      fromKidName: 'Cy',
      toKidName: 'Ben',
      amountCents: 20,
      status: 'approved',
    });
  });

  it('lets a parent filter by sender, by recipient, and by either direction between two kids', async () => {
    const from = await queryTransfers(env.DB, parentActor, { fromKidId: ava.id });
    expect(comments(from)).toEqual(['a>c rejected', 'a>b pending', 'a>b approved']);

    const fromTo = await queryTransfers(env.DB, parentActor, {
      fromKidId: ava.id,
      toKidId: ben.id,
    });
    expect(comments(fromTo)).toEqual(['a>b pending', 'a>b approved']);

    const toOnly = await queryTransfers(env.DB, parentActor, { toKidId: ben.id });
    expect(comments(toOnly)).toEqual(['c>b approved', 'a>b pending', 'a>b approved']);

    const between = await queryTransfers(env.DB, parentActor, { betweenKidIds: [ava.id, ben.id] });
    expect(comments(between)).toEqual(['a>b pending', 'b>a approved', 'a>b approved']);
    expect(between.totalApprovedCents).toBe(175);

    // The pair filter wins over a sender filter, and a repeated id can never match a transfer.
    const pairWins = await queryTransfers(env.DB, parentActor, {
      fromKidId: cy.id,
      betweenKidIds: [ava.id, ben.id],
    });
    expect(pairWins.totalCount).toBe(3);
    const samePair = await queryTransfers(env.DB, parentActor, { betweenKidIds: [ava.id, ava.id] });
    expect(samePair.totalCount).toBe(0);
  });

  it('combines parent filters with status and dates, and handles odd sender ids', async () => {
    const pending = await queryTransfers(env.DB, parentActor, { status: 'pending' });
    expect(comments(pending)).toEqual(['a>b pending']);
    const window = await queryTransfers(env.DB, parentActor, {
      fromDate: '2026-03-12',
      toDate: '2026-03-13',
    });
    expect(comments(window)).toEqual(['a>c rejected', 'a>b pending']);
    // A sender id that is not a whole number is ignored, so the whole household is searched.
    expect((await queryTransfers(env.DB, parentActor, { fromKidId: 1.5 })).totalCount).toBe(5);
    expect((await queryTransfers(env.DB, parentActor, { fromKidId: 987_654 })).totalCount).toBe(0);
  });

  it('caps the rows but still reports the true count', async () => {
    const res = await queryTransfers(env.DB, parentActor, { limit: 2 });
    expect(res.items).toHaveLength(2);
    expect(res).toMatchObject({ totalCount: 5, truncated: true });
  });

  it('returns an empty answer for a parent when the household has no kids', async () => {
    await resetAuthTables();
    const lonely = await signedIn('parent', 'Solo');
    const res = await queryTransfers(env.DB, actorOf(lonely, 'parent', 'Solo'));
    expect(res).toEqual({ totalCount: 0, totalApprovedCents: 0, truncated: false, items: [] });
  });
});

describe('queryLedger', () => {
  beforeEach(async () => {
    await seedLedger({
      kid: ava,
      cents: 100,
      type: 'chore',
      refType: 'chore_submission',
      at: mar(10),
      tag: 'earn',
    });
    await seedLedger({
      kid: ava,
      cents: -40,
      type: 'redemption',
      refType: 'redemption',
      at: mar(11),
      tag: 'spend',
    });
    await seedLedger({
      kid: ava,
      cents: 10,
      type: 'adjustment',
      refType: 'adjustment',
      at: mar(12),
      tag: 'adjust',
    });
    await seedLedger({
      kid: ava,
      cents: 40,
      type: 'refund',
      refType: 'redemption_refund',
      at: mar(13),
      tag: 'refund',
    });
    // Moving money into a Time Vault or Savings is saving, not spending.
    await seedLedger({
      kid: ava,
      cents: -500,
      type: 'redemption',
      refType: 'investment_buy',
      at: mar(14),
      tag: 'vault-in',
    });
    await seedLedger({
      kid: ava,
      cents: -200,
      type: 'adjustment',
      refType: 'savings_deposit',
      at: mar(15),
      tag: 'save-in',
    });
    // The Time Vault bonus is genuinely earned.
    await seedLedger({
      kid: ava,
      cents: 50,
      type: 'adjustment',
      refType: 'investment_bonus',
      at: mar(16),
      tag: 'vault-bonus',
    });
    await seedLedger({
      kid: ben,
      cents: 25,
      type: 'chore',
      refType: 'chore_submission',
      at: mar(12, 15),
      tag: 'ben-earn',
    });
  });

  const notes = (res: { items: { note: string | null }[] }) => res.items.map((i) => i.note);

  it('totals net, earned and spent, leaving internal vault and savings moves out of earned and spent', async () => {
    const res = await queryLedger(env.DB, parentActor);
    expect(res.totalCount).toBe(8);
    // 100 - 40 + 10 + 40 - 500 - 200 + 50 + 25
    expect(res.netCents).toBe(-515);
    expect(res.totalEarnedCents).toBe(225);
    expect(res.totalSpentCents).toBe(40);
  });

  it('lists newest first with the kid name, reason and local date', async () => {
    const res = await queryLedger(env.DB, parentActor, { kidId: ava.id });
    expect(notes(res)[0]).toBe('vault-bonus');
    expect(res.items.at(-1)).toMatchObject({
      kidName: 'Ava',
      deltaCents: 100,
      type: 'chore',
      refType: 'chore_submission',
      reason: null,
      date: '2026-03-10',
    });
    expect(res.items.find((i) => i.note === 'adjust')!.reason).toBe('because');
  });

  it('filters by ledger type', async () => {
    expect(notes(await queryLedger(env.DB, parentActor, { type: 'chore' })).sort()).toEqual([
      'ben-earn',
      'earn',
    ]);
    expect(notes(await queryLedger(env.DB, parentActor, { type: 'redemption' }))).toEqual([
      'vault-in',
      'spend',
    ]);
    expect(notes(await queryLedger(env.DB, parentActor, { type: 'refund' }))).toEqual(['refund']);
    expect((await queryLedger(env.DB, parentActor, { type: 'all' })).totalCount).toBe(8);
  });

  it('applies local-day windows, including the last second of a day and a DST day', async () => {
    const win = await queryLedger(env.DB, parentActor, {
      kidId: ava.id,
      fromDate: '2026-03-11',
      toDate: '2026-03-12',
    });
    expect(notes(win)).toEqual(['adjust', 'spend']);
    expect(
      notes(await queryLedger(env.DB, parentActor, { kidId: ava.id, toDate: '2026-03-10' })),
    ).toEqual(['earn']);
    expect(
      notes(await queryLedger(env.DB, parentActor, { kidId: ava.id, fromDate: '2026-03-16' })),
    ).toEqual(['vault-bonus']);

    // 23:59:59 local on 14 March is inside toDate 14 March, and midnight 15 March is outside it.
    await seedLedger({
      kid: ben,
      cents: 5,
      type: 'chore',
      refType: 'edge',
      at: nyDayStartEpoch('2026-03-15')! - 1,
      tag: 'last-second',
    });
    await seedLedger({
      kid: ben,
      cents: 6,
      type: 'chore',
      refType: 'edge2',
      at: nyDayStartEpoch('2026-03-15')!,
      tag: 'midnight',
    });
    const edge = await queryLedger(env.DB, parentActor, {
      kidId: ben.id,
      fromDate: '2026-03-14',
      toDate: '2026-03-14',
    });
    expect(notes(edge)).toEqual(['last-second']);

    // Spring-forward day is only 23 hours long, so its last second is one hour earlier in UTC.
    await seedLedger({
      kid: ben,
      cents: 7,
      type: 'chore',
      refType: 'dst',
      at: nyDayStartEpoch('2026-03-09')! - 1,
      tag: 'dst-last',
    });
    const dst = await queryLedger(env.DB, parentActor, {
      kidId: ben.id,
      fromDate: '2026-03-08',
      toDate: '2026-03-08',
    });
    expect(notes(dst)).toEqual(['dst-last']);
  });

  it('scopes a kid to their own rows whatever kid the question names', async () => {
    const res = await queryLedger(env.DB, benActor, { kidId: ava.id });
    expect(notes(res)).toEqual(['ben-earn']);
    expect(res).toMatchObject({ netCents: 25, totalEarnedCents: 25, totalSpentCents: 0 });
  });

  it('caps the rows but keeps the totals for everything that matched', async () => {
    const res = await queryLedger(env.DB, parentActor, { limit: 3 });
    expect(res.items).toHaveLength(3);
    expect(res).toMatchObject({ totalCount: 8, truncated: true, netCents: -515 });
  });
});

describe('queryRedemptions', () => {
  beforeEach(async () => {
    await seedRedemption({
      rewardId: iceCreamId,
      kid: ava,
      cents: 50,
      status: 'approved',
      at: mar(10),
      tag: 'ava-ice',
    });
    await seedRedemption({
      rewardId: movieId,
      kid: ava,
      cents: 200,
      status: 'pending',
      at: mar(12),
      tag: 'ava-movie',
    });
    await seedRedemption({
      rewardId: iceCreamId,
      kid: ava,
      cents: 50,
      status: 'rejected',
      at: mar(13),
      tag: 'ava-rejected',
    });
    await seedRedemption({
      rewardId: iceCreamId,
      kid: ben,
      cents: 45,
      status: 'approved',
      at: mar(11),
      tag: 'ben-ice',
    });
    await seedRedemption({
      rewardId: iceCreamId,
      kid: ben,
      cents: 50,
      status: 'cancelled',
      at: mar(14),
      tag: 'ben-cancelled',
    });
  });

  it('lists every purchase newest first and totals only what was approved', async () => {
    const res = await queryRedemptions(env.DB, parentActor);
    expect(tags(res.items)).toEqual([
      'ben-cancelled',
      'ava-rejected',
      'ava-movie',
      'ben-ice',
      'ava-ice',
    ]);
    // Uses the price when the kid asked, not today's price.
    expect(res).toMatchObject({ totalCount: 5, totalApprovedCostCents: 95, truncated: false });
    expect(res.items.find((i) => i.kidComment === 'ben-ice')).toMatchObject({
      kidName: 'Ben',
      rewardTitle: 'Ice Cream',
      costCents: 45,
      status: 'approved',
      requestedDate: '2026-03-11',
    });
  });

  it('filters by status', async () => {
    for (const [status, expected] of [
      ['approved', ['ben-ice', 'ava-ice']],
      ['pending', ['ava-movie']],
      ['rejected', ['ava-rejected']],
      ['cancelled', ['ben-cancelled']],
    ] as const) {
      expect(tags((await queryRedemptions(env.DB, parentActor, { status })).items)).toEqual(
        expected,
      );
    }
  });

  it('filters by reward title, ignoring case and a blank needle', async () => {
    const movie = await queryRedemptions(env.DB, parentActor, { rewardTitleContains: ' MOVIE' });
    expect(tags(movie.items)).toEqual(['ava-movie']);
    expect(movie.totalApprovedCostCents).toBe(0);
    expect(
      (await queryRedemptions(env.DB, parentActor, { rewardTitleContains: ' ' })).totalCount,
    ).toBe(5);
    expect(
      (await queryRedemptions(env.DB, parentActor, { rewardTitleContains: 'zzz' })).totalCount,
    ).toBe(0);
  });

  it('applies local-day windows', async () => {
    const win = await queryRedemptions(env.DB, parentActor, {
      fromDate: '2026-03-11',
      toDate: '2026-03-12',
    });
    expect(tags(win.items)).toEqual(['ava-movie', 'ben-ice']);
    expect(
      tags((await queryRedemptions(env.DB, parentActor, { toDate: '2026-03-10' })).items),
    ).toEqual(['ava-ice']);
    expect(
      tags((await queryRedemptions(env.DB, parentActor, { fromDate: '2026-03-14' })).items),
    ).toEqual(['ben-cancelled']);
  });

  it('scopes by kid for a parent and ignores kidId for a kid', async () => {
    expect((await queryRedemptions(env.DB, parentActor, { kidId: ben.id })).totalCount).toBe(2);
    const asBen = await queryRedemptions(env.DB, benActor, { kidId: ava.id });
    expect(tags(asBen.items)).toEqual(['ben-cancelled', 'ben-ice']);
  });

  it('caps the rows but reports the true count', async () => {
    const res = await queryRedemptions(env.DB, parentActor, { limit: 2 });
    expect(res.items).toHaveLength(2);
    expect(res).toMatchObject({ totalCount: 5, truncated: true });
  });
});

describe('queryAdjustmentsAndBonuses', () => {
  async function adjust(kid: Caller, cents: number, at: number, tag: string): Promise<void> {
    seq += 1;
    await env.DB.prepare(
      `INSERT INTO adjustments (kid_id, delta_cents, reason, note, client_id, actor_id, created_at)
       VALUES (?, ?, 'Reason', ?, ?, ?, ?)`,
    )
      .bind(kid.id, cents, tag, `a-${seq}`, parent.id, at)
      .run();
  }
  async function bonus(
    kid: Caller,
    cents: number,
    status: string,
    at: number,
    tag: string,
  ): Promise<void> {
    seq += 1;
    await env.DB.prepare(
      `INSERT INTO bonus_requests (kid_id, amount_cents, comment, status, client_id, requested_at, reviewed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(kid.id, cents, tag, status, `b-${seq}`, at, status === 'pending' ? null : at + 60)
      .run();
  }

  beforeEach(async () => {
    await adjust(ava, 200, mar(10), 'adj-plus');
    await adjust(ava, -50, mar(12), 'adj-minus');
    await adjust(ben, 30, mar(12, 15), 'adj-ben');
    await bonus(ava, 100, 'approved', mar(11), 'bonus-approved');
    await bonus(ava, 75, 'pending', mar(13), 'bonus-pending');
    await bonus(ben, 40, 'approved', mar(12, 16), 'bonus-ben');
  });

  const adjNotes = (r: Awaited<ReturnType<typeof queryAdjustmentsAndBonuses>>) =>
    r.adjustments.items.map((i) => i.note);
  const bonusNotes = (r: Awaited<ReturnType<typeof queryAdjustmentsAndBonuses>>) =>
    r.bonusRequests.items.map((i) => i.comment);

  it('lists both kinds with their own totals: net adjustments and approved bonuses only', async () => {
    const res = await queryAdjustmentsAndBonuses(env.DB, parentActor);
    expect(adjNotes(res)).toEqual(['adj-ben', 'adj-minus', 'adj-plus']);
    expect(res.adjustments).toMatchObject({ totalCount: 3, netCents: 180, truncated: false });
    expect(bonusNotes(res)).toEqual(['bonus-pending', 'bonus-ben', 'bonus-approved']);
    expect(res.bonusRequests).toMatchObject({ totalCount: 3, totalApprovedCents: 140 });
    expect(res.adjustments.items.at(-1)).toMatchObject({
      kidName: 'Ava',
      deltaCents: 200,
      reason: 'Reason',
      date: '2026-03-10',
    });
  });

  it('applies local-day windows to both lists', async () => {
    const win = await queryAdjustmentsAndBonuses(env.DB, parentActor, {
      fromDate: '2026-03-11',
      toDate: '2026-03-12',
    });
    expect(adjNotes(win)).toEqual(['adj-ben', 'adj-minus']);
    expect(bonusNotes(win)).toEqual(['bonus-ben', 'bonus-approved']);
    expect(win.bonusRequests.totalApprovedCents).toBe(140);

    const early = await queryAdjustmentsAndBonuses(env.DB, parentActor, { toDate: '2026-03-10' });
    expect(adjNotes(early)).toEqual(['adj-plus']);
    expect(bonusNotes(early)).toEqual([]);

    const late = await queryAdjustmentsAndBonuses(env.DB, parentActor, { fromDate: '2026-03-13' });
    expect(adjNotes(late)).toEqual([]);
    expect(bonusNotes(late)).toEqual(['bonus-pending']);
    expect(late.bonusRequests.totalApprovedCents).toBe(0);
  });

  it('scopes by kid for a parent and ignores kidId for a kid', async () => {
    const ava_ = await queryAdjustmentsAndBonuses(env.DB, parentActor, { kidId: ava.id });
    expect(ava_.adjustments.netCents).toBe(150);
    const asBen = await queryAdjustmentsAndBonuses(env.DB, benActor, { kidId: ava.id });
    expect(adjNotes(asBen)).toEqual(['adj-ben']);
    expect(bonusNotes(asBen)).toEqual(['bonus-ben']);
  });

  it('caps each list but reports the true counts', async () => {
    const res = await queryAdjustmentsAndBonuses(env.DB, parentActor, { limit: 1 });
    expect(res.adjustments).toMatchObject({ totalCount: 3, truncated: true });
    expect(res.adjustments.items).toHaveLength(1);
    expect(res.bonusRequests).toMatchObject({ totalCount: 3, truncated: true });
  });
});

describe('listChoresAndRewardsForChat', () => {
  it('lists a kid their own chores and rewards, with the current values', async () => {
    const res = await listChoresAndRewardsForChat(env.DB, avaActor);
    expect(res.chores.map((c) => [c.kidName, c.title, c.valueCents]).sort()).toEqual([
      ['Ava', 'Make Bed', 25],
      ['Ava', 'Wash Dishes', 100],
    ]);
    expect(res.rewards.map((r) => [r.title, r.priceCents])).toEqual([
      ['Ice Cream', 50],
      ['Movie Night', 200],
    ]);
    expect(res.chores.every((c) => !c.archived)).toBe(true);
  });

  it('shows a parent every kid, narrows by kid, and gives a kid with no rewards an empty list', async () => {
    const all = await listChoresAndRewardsForChat(env.DB, parentActor);
    expect(new Set(all.chores.map((c) => c.kidName))).toEqual(new Set(['Ava', 'Ben']));
    const benOnly = await listChoresAndRewardsForChat(env.DB, parentActor, { kidId: ben.id });
    expect(benOnly.rewards.map((r) => r.title)).toEqual(['Ice Cream']);
  });

  it('hides archived chores and rewards unless asked, and marks them when shown', async () => {
    await env.DB.prepare('UPDATE chore_templates SET archived = 1 WHERE id = ?').bind(bedId).run();
    await env.DB.prepare('UPDATE rewards SET archived = 1 WHERE id = ?').bind(movieId).run();

    const hidden = await listChoresAndRewardsForChat(env.DB, avaActor);
    expect(hidden.chores.map((c) => c.title)).toEqual(['Wash Dishes']);
    expect(hidden.rewards.map((r) => r.title)).toEqual(['Ice Cream']);

    const shown = await listChoresAndRewardsForChat(env.DB, avaActor, { includeArchived: true });
    expect(shown.chores.find((c) => c.title === 'Make Bed')!.archived).toBe(true);
    expect(shown.rewards.find((r) => r.title === 'Movie Night')!.archived).toBe(true);
  });

  it('returns nothing when the household has no kids', async () => {
    await resetAuthTables();
    const solo = await signedIn('parent', 'Solo');
    expect(await listChoresAndRewardsForChat(env.DB, actorOf(solo, 'parent', 'Solo'))).toEqual({
      chores: [],
      rewards: [],
    });
  });
});

describe('queryInvestments', () => {
  const NOW = new Date(mar(31, 12) * 1000 + 3 * 86_400_000); // 3 April 2026, local noon-ish
  const nowSec = Math.floor(NOW.getTime() / 1000);

  async function vault(p: {
    kid: Caller;
    principal: number;
    bonus: number;
    bps: number;
    days: number;
    status: 'active' | 'redeemed' | 'cancelled';
    createdAt: number;
    maturesAt: number;
    resolvedAt?: number | null;
  }): Promise<void> {
    await env.DB.prepare(
      `INSERT INTO investments
         (kid_id, principal_cents, duration_days, bonus_bps, bonus_cents, maturity_cents, status,
          created_by, created_at, matures_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        p.kid.id,
        p.principal,
        p.days,
        p.bps,
        p.bonus,
        p.principal + p.bonus,
        p.status,
        parent.id,
        p.createdAt,
        p.maturesAt,
        p.resolvedAt ?? null,
      )
      .run();
  }

  beforeEach(async () => {
    // Ready: matured two days before "now".
    await vault({
      kid: ava,
      principal: 1000,
      bonus: 100,
      bps: 1000,
      days: 30,
      status: 'active',
      createdAt: nowSec - 32 * 86_400,
      maturesAt: nowSec - 2 * 86_400,
    });
    // Still growing.
    await vault({
      kid: ava,
      principal: 2000,
      bonus: 700,
      bps: 3500,
      days: 90,
      status: 'active',
      createdAt: nowSec - 86_400,
      maturesAt: nowSec + 89 * 86_400,
    });
    await vault({
      kid: ava,
      principal: 500,
      bonus: 50,
      bps: 1000,
      days: 30,
      status: 'redeemed',
      createdAt: nowSec - 60 * 86_400,
      maturesAt: nowSec - 30 * 86_400,
      resolvedAt: nowSec - 29 * 86_400,
    });
    await vault({
      kid: ava,
      principal: 300,
      bonus: 30,
      bps: 1000,
      days: 30,
      status: 'cancelled',
      createdAt: nowSec - 50 * 86_400,
      maturesAt: nowSec - 20 * 86_400,
      resolvedAt: nowSec - 49 * 86_400,
    });
    await vault({
      kid: ben,
      principal: 400,
      bonus: 40,
      bps: 1000,
      days: 30,
      status: 'active',
      createdAt: nowSec - 10 * 86_400,
      maturesAt: nowSec + 20 * 86_400,
    });
    await env.DB.prepare('UPDATE users SET savings_cents = 1234 WHERE id = ?').bind(ava.id).run();
  });

  const principals = (r: { items: { principalCents: number }[] }) =>
    r.items.map((i) => i.principalCents);

  it('totals the household vaults and orders active ones by maturity, then resolved ones by recency', async () => {
    const res = await queryInvestments(env.DB, parentActor, { now: NOW });
    expect(principals(res)).toEqual([1000, 400, 2000, 500, 300]);
    expect(res).toMatchObject({
      totalCount: 5,
      activeCount: 3,
      readyToRedeemCount: 1,
      currentlyInvestingCents: 3400,
      pendingBonusCents: 840,
      redeemedCount: 1,
      cancelledCount: 1,
      totalBonusEarnedCents: 50,
      truncated: false,
    });
  });

  it('describes each vault: what it pays at maturity, the bonus rate and whether it can be redeemed', async () => {
    const res = await queryInvestments(env.DB, parentActor, { now: NOW });
    expect(res.items[0]).toMatchObject({
      kidName: 'Ava',
      principalCents: 1000,
      bonusCents: 100,
      maturityCents: 1100,
      durationDays: 30,
      bonusPercent: 10,
      status: 'active',
      isReadyToRedeem: true,
      resolvedDate: null,
    });
    const growing = res.items.find((i) => i.principalCents === 2000)!;
    expect(growing).toMatchObject({
      bonusPercent: 35,
      maturityCents: 2700,
      isReadyToRedeem: false,
    });
    // Only an active vault can be ready; a redeemed one matured long ago but is already paid.
    expect(res.items.find((i) => i.principalCents === 500)).toMatchObject({
      isReadyToRedeem: false,
      status: 'redeemed',
    });
  });

  it('puts a resolved vault with no resolved date back by its created date', async () => {
    await vault({
      kid: ava,
      principal: 111,
      bonus: 11,
      bps: 1000,
      days: 30,
      status: 'cancelled',
      createdAt: nowSec - 1000,
      maturesAt: nowSec + 1000,
      resolvedAt: null,
    });
    const res = await queryInvestments(env.DB, parentActor, { kidId: ava.id, now: NOW });
    expect(principals(res).slice(-3)).toEqual([111, 500, 300]);
  });

  it('filters by status', async () => {
    for (const [status, expected] of [
      ['active', [1000, 400, 2000]],
      ['redeemed', [500]],
      ['cancelled', [300]],
    ] as const) {
      const res = await queryInvestments(env.DB, parentActor, { status, now: NOW });
      expect(principals(res)).toEqual(expected);
    }
  });

  it('reports each kid savings balance and the interest cap', async () => {
    const res = await queryInvestments(env.DB, parentActor, { now: NOW });
    expect(res.savings.map((s) => [s.kidName, s.savingsCents])).toEqual([
      ['Ava', 1234],
      ['Ben', 0],
      ['Cy', 0],
    ]);
    expect(res.savings.every((s) => s.interestCapCents === SAVINGS_INTEREST_CAP_CENTS)).toBe(true);
  });

  it('scopes a kid to their own vaults and savings, and a parent to one kid on request', async () => {
    const asBen = await queryInvestments(env.DB, benActor, { kidId: ava.id, now: NOW });
    expect(principals(asBen)).toEqual([400]);
    expect(asBen.savings.map((s) => s.kidName)).toEqual(['Ben']);

    const parentBen = await queryInvestments(env.DB, parentActor, { kidId: ben.id, now: NOW });
    expect(principals(parentBen)).toEqual([400]);
    expect(parentBen.currentlyInvestingCents).toBe(400);
  });

  it('caps the rows but keeps totals for every vault, and works without an explicit clock', async () => {
    const res = await queryInvestments(env.DB, parentActor, { limit: 2 });
    expect(res.items).toHaveLength(2);
    expect(res).toMatchObject({ totalCount: 5, truncated: true });
  });

  it('exposes parent-gifted Time Vaults with isGift, giftNote, and parent_gift fundingSource while preserving sibling isolation', async () => {
    await env.DB.prepare(
      `INSERT INTO investments
         (kid_id, principal_cents, duration_days, bonus_bps, bonus_cents, maturity_cents,
          status, funding_source, is_gift, gift_note, created_by, created_at, matures_at)
       VALUES (?, 1500, 90, 3500, 525, 2025, 'active', 'spendable', 1, 'Happy birthday!', ?, ?, ?)`,
    )
      .bind(ava.id, parent.id, nowSec - 100, nowSec + 86_400)
      .run();

    const asAva = await queryInvestments(env.DB, avaActor, { now: NOW });
    const gifted = asAva.items.find((i) => i.principalCents === 1500);
    const selfFunded = asAva.items.find((i) => i.principalCents === 1000);
    expect(gifted).toMatchObject({
      isGift: true,
      giftNote: 'Happy birthday!',
      fundingSource: 'parent_gift',
    });
    expect(selfFunded).toMatchObject({
      isGift: false,
      giftNote: null,
      fundingSource: 'spendable',
    });

    const asBen = await queryInvestments(env.DB, benActor, { now: NOW });
    expect(asBen.items.some((i) => i.isGift)).toBe(false);
  });
});
