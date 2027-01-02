// Randomized ledger invariant property test (ADR 0005, docs/architecture.md section 3.1). Permanent.
//
// Why this exists: unit tests verify each money path in isolation, but real households interleave
// chore submissions, withdrawals, approvals, rejections, rewards, sibling transfers, bonus
// requests, and parent adjustments in arbitrary orders. This test runs deterministic pseudo-random
// operation sequences across multiple seeds and asserts invariants I1–I6 directly against D1 after
// EVERY step:
// - I1: users.balance_cents === SUM(point_ledger.delta_cents) per kid.
// - I2: users.reserved_cents === SUM(pending redemptions) + SUM(pending outgoing transfers) per kid.
// - I3: balance_cents >= 0, reserved_cents >= 0, balance_cents - reserved_cents >= 0 per kid.
// - I4: no duplicate ledger rows per cause; approved items match ledger row counts 1:1 (2:1 transfers).
// - I5: pending + approved submissions per occurrence never exceed template.max_per_period.
// - I6: point_ledger is strictly append-only (row count never drops; existing rows never change).
// Each step also runs one savings-goal action (ADR 0041) and asserts it wrote no ledger row and
// changed no cached balance, so a goal can never move money.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { addDays, localDate } from '../../../src/worker/domain/recurrence';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

/** Deterministic Mulberry32 PRNG so failures are 100% reproducible by seed. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface LedgerSnapshotRow {
  id: number;
  kid_id: number;
  delta_cents: number;
  type: string;
  ref_type: string;
  ref_id: number;
  actor_id: number;
  created_at: number;
}

interface LedgerSnapshot {
  point: Map<number, string>;
  savings: Map<number, string>;
}

/** Asserts invariants I1 through I7 against D1 for all kids and returns updated ledger snapshots. */
async function assertAllInvariants(
  kidIds: number[],
  previous: LedgerSnapshot,
): Promise<LedgerSnapshot> {
  // I1, I2, I3, I7 per kid.
  for (const kidId of kidIds) {
    const user = await env.DB.prepare(
      'SELECT balance_cents, reserved_cents, savings_cents FROM users WHERE id = ?',
    )
      .bind(kidId)
      .first<{ balance_cents: number; reserved_cents: number; savings_cents: number }>();
    expect(user).not.toBeNull();
    const balance = user!.balance_cents;
    const reserved = user!.reserved_cents;
    const savings = user!.savings_cents;

    const ledgerSum = await env.DB.prepare(
      'SELECT COALESCE(SUM(delta_cents), 0) AS total FROM point_ledger WHERE kid_id = ?',
    )
      .bind(kidId)
      .first<{ total: number }>();
    // I1: cached balance equals sum of point_ledger rows.
    expect(balance).toBe(ledgerSum?.total ?? -1);

    const savingsSum = await env.DB.prepare(
      'SELECT COALESCE(SUM(delta_cents), 0) AS total FROM savings_ledger WHERE kid_id = ?',
    )
      .bind(kidId)
      .first<{ total: number }>();
    // I7: cached savings equals sum of savings_ledger rows and never drops below zero.
    expect(savings).toBe(savingsSum?.total ?? -1);
    expect(savings).toBeGreaterThanOrEqual(0);

    const pendingRed = await env.DB.prepare(
      `SELECT COALESCE(SUM(cost_cents_snapshot), 0) AS total
       FROM reward_redemptions WHERE kid_id = ? AND status = 'pending'`,
    )
      .bind(kidId)
      .first<{ total: number }>();
    const pendingTr = await env.DB.prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
       FROM transfers WHERE from_kid_id = ? AND status = 'pending'`,
    )
      .bind(kidId)
      .first<{ total: number }>();
    // I2: cached reserved equals pending redemptions + pending outgoing transfers.
    expect(reserved).toBe((pendingRed?.total ?? 0) + (pendingTr?.total ?? 0));

    // I3: balance and available money never drop below zero.
    expect(balance).toBeGreaterThanOrEqual(0);
    expect(reserved).toBeGreaterThanOrEqual(0);
    expect(balance - reserved).toBeGreaterThanOrEqual(0);
  }

  // I4: 1:1 (or 2:1 for transfers) correspondence between approved records and point_ledger.
  const [
    approvedChores,
    choreLedger,
    approvedRedemptions,
    redemptionLedger,
    approvedBonuses,
    bonusLedger,
    approvedTransfers,
    transferLedger,
    adjustmentsCount,
    adjustmentLedger,
  ] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM chore_submissions
       WHERE status = 'approved' AND COALESCE(cents_awarded, 0) > 0`,
    ).first<{ n: number }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM point_ledger WHERE type = 'chore' AND ref_type = 'chore_submission'`,
    ).first<{ n: number }>(),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM reward_redemptions WHERE status = 'approved'`).first<{
      n: number;
    }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM point_ledger WHERE type = 'redemption' AND ref_type = 'reward_redemption'`,
    ).first<{ n: number }>(),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM bonus_requests WHERE status = 'approved'`).first<{
      n: number;
    }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM point_ledger WHERE ref_type = 'bonus_request'`,
    ).first<{ n: number }>(),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM transfers WHERE status = 'approved'`).first<{
      n: number;
    }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM point_ledger WHERE ref_type IN ('transfer_out', 'transfer_in')`,
    ).first<{ n: number }>(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM adjustments').first<{ n: number }>(),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM point_ledger WHERE ref_type = 'adjustment'`).first<{
      n: number;
    }>(),
  ]);
  expect(choreLedger?.n).toBe(approvedChores?.n);
  expect(redemptionLedger?.n).toBe(approvedRedemptions?.n);
  expect(bonusLedger?.n).toBe(approvedBonuses?.n);
  expect(transferLedger?.n).toBe((approvedTransfers?.n ?? 0) * 2);
  expect(adjustmentLedger?.n).toBe(adjustmentsCount?.n);

  // I5: pending + approved submissions per occurrence never exceed max_per_period.
  const { results: overCap } = await env.DB.prepare(
    `SELECT o.id, t.max_per_period,
            SUM(CASE WHEN s.status IN ('pending', 'approved') THEN 1 ELSE 0 END) AS used
     FROM chore_occurrences o
     JOIN chore_assignments a ON a.id = o.assignment_id
     JOIN chore_templates t ON t.id = a.template_id
     LEFT JOIN chore_submissions s ON s.occurrence_id = o.id
     GROUP BY o.id
     HAVING used > t.max_per_period`,
  ).all();
  expect(overCap).toEqual([]);

  // I6: append-only point_ledger — existing rows are immutable and row count never shrinks.
  const { results: currentRows } = await env.DB.prepare(
    `SELECT id, kid_id, delta_cents, type, ref_type, ref_id, actor_id, created_at
     FROM point_ledger ORDER BY id ASC`,
  ).all<LedgerSnapshotRow>();
  expect(currentRows.length).toBeGreaterThanOrEqual(previous.point.size);
  const nextPoint = new Map<number, string>();
  for (const row of currentRows) {
    const serialized = JSON.stringify(row);
    const prev = previous.point.get(row.id);
    if (prev !== undefined) expect(serialized).toBe(prev);
    nextPoint.set(row.id, serialized);
  }

  // I7 append-only savings_ledger — existing rows are immutable and row count never shrinks.
  const { results: currentSavings } = await env.DB.prepare(
    `SELECT id, kid_id, delta_cents, type, ref_type, ref_id, actor_id, created_at
     FROM savings_ledger ORDER BY id ASC`,
  ).all<Record<string, unknown>>();
  expect(currentSavings.length).toBeGreaterThanOrEqual(previous.savings.size);
  const nextSavings = new Map<number, string>();
  for (const row of currentSavings) {
    const id = Number(row.id);
    const serialized = JSON.stringify(row);
    const prev = previous.savings.get(id);
    if (prev !== undefined) expect(serialized).toBe(prev);
    nextSavings.set(id, serialized);
  }

  return { point: nextPoint, savings: nextSavings };
}

/** Row counts of both ledgers and every kid's cached balances, to prove a step wrote no money. */
async function moneyFingerprint(): Promise<string> {
  const [points, savings, users] = await Promise.all([
    env.DB.prepare('SELECT COUNT(*) AS n FROM point_ledger').first<{ n: number }>(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM savings_ledger').first<{ n: number }>(),
    env.DB.prepare(
      `SELECT id, balance_cents, reserved_cents, savings_cents FROM users ORDER BY id`,
    ).all(),
  ]);
  return JSON.stringify({ points: points?.n, savings: savings?.n, users: users.results });
}

describe('ledger invariants property test (I1–I6)', () => {
  beforeEach(async () => {
    await resetAuthTables();
  });

  for (const seed of [101, 202, 303, 404]) {
    it(`preserves I1–I7 across randomized interleaved operations (seed ${seed})`, async () => {
      const rand = mulberry32(seed);
      const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)]!;
      const randInt = (min: number, max: number) => min + Math.floor(rand() * (max - min + 1));

      const parent = await signedIn('parent', 'Pat');
      const ava = await signedIn('kid', 'Ava');
      const ben = await signedIn('kid', 'Ben');
      const kids: Caller[] = [ava, ben];
      const kidIds = [ava.id, ben.id];

      // Create two daily chores (cap 2 and cap 3) and two rewards (150c and 400c).
      const choreSpecs = [
        { title: 'Make bed', valueCents: 125, maxPerPeriod: 2 },
        { title: 'Empty dishwasher', valueCents: 250, maxPerPeriod: 3 },
      ];
      for (const spec of choreSpecs) {
        const t = await call('POST', '/api/admin/templates', {
          as: parent,
          body: {
            title: spec.title,
            description: '',
            valueCents: spec.valueCents,
            maxPerPeriod: spec.maxPerPeriod,
          },
        });
        const { id: templateId } = (await t.json()) as { id: number };
        await call('POST', '/api/admin/assignments', {
          as: parent,
          body: { templateId, kidIds, kind: 'recurring', cadence: { type: 'daily' } },
        });
      }

      const rewardIds: number[] = [];
      for (const [title, priceCents] of [
        ['Treat', 150],
        ['Movie night', 400],
      ] as const) {
        const r = await call('POST', '/api/admin/rewards', {
          as: parent,
          body: { title, description: '', priceCents, dailyLimit: 10, kidIds },
        });
        rewardIds.push(((await r.json()) as { id: number }).id);
      }

      // Materialize today's occurrences for both kids.
      const occurrencesByKid = new Map<number, number[]>();
      for (const kid of kids) {
        const res = await call('GET', '/api/me/chores', { as: kid });
        const { chores } = (await res.json()) as { chores: { id: number }[] };
        occurrencesByKid.set(
          kid.id,
          chores.map((c) => c.id),
        );
      }

      const pendingSubmissions: { id: number; kid: Caller }[] = [];
      const pendingRedemptions: { id: number; kid: Caller }[] = [];
      const pendingTransfers: { id: number; sender: Caller }[] = [];
      const pendingBonuses: { id: number; kid: Caller }[] = [];
      const activeInvestments: { id: number; kid: Caller; isGift: boolean }[] = [];
      // Savings goals (ADR 0041) are driven by their own PRNG, so the money sequence above is the
      // same as it was before goals existed. A goal never writes money, so every goal call must
      // leave the ledgers and cached balances exactly as they were.
      const goalRand = mulberry32(seed + 7919);
      const goalPick = <T>(arr: readonly T[]): T => arr[Math.floor(goalRand() * arr.length)]!;
      const activeGoals = new Map<number, number>(); // kid id -> active goal id
      let goalsSet = 0;
      const goalDay = (n: number): string => addDays(localDate(new Date()), n);

      let ledgerSnapshot = await assertAllInvariants(kidIds, {
        point: new Map(),
        savings: new Map(),
      });
      let seq = 0;

      // Run 48 randomized steps per seed (192 total steps across 4 seeds).
      for (let step = 0; step < 48; step += 1) {
        seq += 1;
        const kid = pick(kids);
        const otherKid = kid.id === ava.id ? ben : ava;
        const op = randInt(0, 17);

        if (op === 0 || op === 1) {
          // Kid submits a chore (may hit cap -> 409).
          const occId = pick(occurrencesByKid.get(kid.id)!);
          const res = await call('POST', `/api/me/chores/${occId}/submit`, {
            as: kid,
            body: { clientId: `prop-${seed}-sub-${seq}` },
          });
          if (res.status === 201) {
            const { id } = (await res.json()) as { id: number };
            pendingSubmissions.push({ id, kid });
          } else {
            expect(res.status).toBe(409);
          }
        } else if (op === 2 && pendingSubmissions.length > 0) {
          // Approve (sometimes concurrently twice to test I4!) or reject a pending submission.
          const idx = randInt(0, pendingSubmissions.length - 1);
          const target = pendingSubmissions.splice(idx, 1)[0]!;
          if (rand() < 0.7) {
            if (rand() < 0.35) {
              const pair = await Promise.all([
                call('POST', `/api/admin/submissions/${target.id}/approve`, { as: parent }),
                call('POST', `/api/admin/submissions/${target.id}/approve`, { as: parent }),
              ]);
              expect(pair.map((r) => r.status).sort()).toEqual([200, 409]);
            } else {
              const res = await call('POST', `/api/admin/submissions/${target.id}/approve`, {
                as: parent,
              });
              expect(res.status).toBe(200);
            }
          } else {
            const res = await call('POST', `/api/admin/submissions/${target.id}/reject`, {
              as: parent,
            });
            expect(res.status).toBe(200);
          }
        } else if (op === 3 && pendingSubmissions.length > 0) {
          // Kid withdraws (Undoes) a pending chore submission.
          const idx = randInt(0, pendingSubmissions.length - 1);
          const target = pendingSubmissions.splice(idx, 1)[0]!;
          const res = await call('POST', `/api/me/submissions/${target.id}/withdraw`, {
            as: target.kid,
          });
          expect(res.status).toBe(200);
        } else if (op === 4) {
          // Kid requests a reward (may fail 409 insufficient).
          const rewardId = pick(rewardIds);
          const res = await call('POST', `/api/me/rewards/${rewardId}/request`, {
            as: kid,
            body: { clientId: `prop-${seed}-rew-${seq}` },
          });
          if (res.status === 201) {
            const { id } = (await res.json()) as { id: number };
            pendingRedemptions.push({ id, kid });
          } else {
            expect(res.status).toBe(409);
          }
        } else if (op === 5 && pendingRedemptions.length > 0) {
          // Parent approves/rejects or kid cancels a pending reward.
          const idx = randInt(0, pendingRedemptions.length - 1);
          const target = pendingRedemptions.splice(idx, 1)[0]!;
          const r = rand();
          if (r < 0.5) {
            const res = await call('POST', `/api/admin/redemptions/${target.id}/approve`, {
              as: parent,
            });
            expect([200, 409]).toContain(res.status);
          } else if (r < 0.8) {
            const res = await call('POST', `/api/admin/redemptions/${target.id}/reject`, {
              as: parent,
            });
            expect(res.status).toBe(200);
          } else {
            const res = await call('POST', `/api/me/redemptions/${target.id}/cancel`, {
              as: target.kid,
            });
            expect(res.status).toBe(200);
          }
        } else if (op === 6) {
          // Kid requests a transfer to sibling (may fail 409 insufficient).
          const amountCents = pick([50, 100, 200, 350]);
          const res = await call('POST', '/api/me/transfers', {
            as: kid,
            body: {
              clientId: `prop-${seed}-tr-${seq}`,
              toKidId: otherKid.id,
              amountCents,
            },
          });
          if (res.status === 201) {
            const { id } = (await res.json()) as { id: number };
            pendingTransfers.push({ id, sender: kid });
          } else {
            expect(res.status).toBe(409);
          }
        } else if (op === 7 && pendingTransfers.length > 0) {
          // Parent approves/rejects or sender cancels a pending transfer.
          const idx = randInt(0, pendingTransfers.length - 1);
          const target = pendingTransfers.splice(idx, 1)[0]!;
          const r = rand();
          if (r < 0.5) {
            const res = await call('POST', `/api/admin/transfers/${target.id}/approve`, {
              as: parent,
            });
            expect([200, 409]).toContain(res.status);
          } else if (r < 0.8) {
            const res = await call('POST', `/api/admin/transfers/${target.id}/reject`, {
              as: parent,
            });
            expect(res.status).toBe(200);
          } else {
            const res = await call('POST', `/api/me/transfers/${target.id}/cancel`, {
              as: target.sender,
            });
            expect(res.status).toBe(200);
          }
        } else if (op === 8) {
          // Kid requests a bonus.
          const amountCents = pick([75, 150, 300]);
          const res = await call('POST', '/api/me/bonus-requests', {
            as: kid,
            body: {
              clientId: `prop-${seed}-bon-${seq}`,
              amountCents,
              category: 'extra_help',
              comment: `Helped step ${seq}`,
            },
          });
          expect(res.status).toBe(201);
          const { id } = (await res.json()) as { id: number };
          pendingBonuses.push({ id, kid });
        } else if (op === 9 && pendingBonuses.length > 0) {
          // Parent approves / rejects, or kid cancels bonus.
          const idx = randInt(0, pendingBonuses.length - 1);
          const target = pendingBonuses.splice(idx, 1)[0]!;
          const r = rand();
          if (r < 0.55) {
            const res = await call('POST', `/api/admin/bonus-requests/${target.id}/approve`, {
              as: parent,
            });
            expect(res.status).toBe(200);
          } else if (r < 0.8) {
            const res = await call('POST', `/api/admin/bonus-requests/${target.id}/reject`, {
              as: parent,
            });
            expect(res.status).toBe(200);
          } else {
            const res = await call('POST', `/api/me/bonus-requests/${target.id}/cancel`, {
              as: target.kid,
            });
            expect(res.status).toBe(200);
          }
        } else if (op === 10) {
          // Kid deposits from Spendable into Savings (may fail 409 insufficient or 429 rate limit).
          const amountCents = pick([100, 200, 500]);
          const res = await call('POST', '/api/me/savings/deposit', {
            as: kid,
            body: {
              clientId: `prop-${seed}-sdep-${seq}`,
              amountCents,
            },
          });
          expect([201, 409, 429]).toContain(res.status);
        } else if (op === 11) {
          // Kid withdraws from Savings to Spendable (may fail 409 insufficient or 429 rate limit).
          const amountCents = pick([50, 100, 300]);
          const res = await call('POST', '/api/me/savings/withdraw', {
            as: kid,
            body: {
              clientId: `prop-${seed}-swdr-${seq}`,
              amountCents,
            },
          });
          expect([201, 409, 429]).toContain(res.status);
        } else if (op === 12) {
          // Kid opens a Time Vault funded from Spendable or Savings (may fail 409 insufficient).
          const source = rand() < 0.5 ? 'spendable' : 'savings';
          const res = await call('POST', '/api/me/investments', {
            as: kid,
            body: {
              clientId: `prop-${seed}-inv-${seq}`,
              principalCents: pick([500, 1000]),
              durationDays: pick([14, 30]),
              source,
            },
          });
          if (res.status === 201) {
            const { id } = (await res.json()) as { id: number };
            activeInvestments.push({ id, kid, isGift: false });
          } else {
            expect(res.status).toBe(409);
          }
        } else if (op === 13 && activeInvestments.length > 0) {
          // Either cancel early or mature & redeem into Spendable or Savings.
          const idx = randInt(0, activeInvestments.length - 1);
          const target = activeInvestments.splice(idx, 1)[0]!;
          if (rand() < 0.4) {
            const res = await call('POST', `/api/me/investments/${target.id}/cancel`, {
              as: target.kid,
            });
            if (target.isGift) {
              // Parent-gifted Time Vaults are locked until maturity (ADR 0045).
              expect(res.status).toBe(409);
              expect(await res.json()).toEqual({ error: 'gift_locked' });
              activeInvestments.push(target);
            } else {
              expect(res.status).toBe(200);
            }
          } else {
            // Fast-forward maturity and redeem
            const past = Math.floor(Date.now() / 1000) - 60;
            await env.DB.prepare(
              'UPDATE investments SET created_at = ? - 30 * 86400, matures_at = ? WHERE id = ?',
            )
              .bind(past, past, target.id)
              .run();
            const destination = rand() < 0.5 ? 'spendable' : 'savings';
            const res = await call('POST', `/api/me/investments/${target.id}/redeem`, {
              as: target.kid,
              body: { destination },
            });
            expect(res.status).toBe(200);
          }
        } else if (op === 14) {
          // Kid toggles Auto-Save or redeems ready Savings interest.
          if (rand() < 0.5) {
            const mode = pick(['percent', 'keep_spendable', 'off'] as const);
            const value =
              mode === 'percent'
                ? pick([10, 25, 50])
                : mode === 'keep_spendable'
                  ? pick([100, 500])
                  : 0;
            const res = await call('PUT', '/api/me/savings/auto-save', {
              as: kid,
              body: { mode, value },
            });
            expect(res.status).toBe(200);
          } else {
            const res = await call('POST', '/api/me/savings/redeem-interest', { as: kid });
            expect([200, 409]).toContain(res.status);
          }
        } else if (op === 15) {
          // Parent gifts a Time Vault (ADR 0045): writes no ledger rows at gift time.
          const res = await call('POST', `/api/admin/kids/${kid.id}/investments/gift`, {
            as: parent,
            body: {
              clientId: `prop-${seed}-gift-${seq}`,
              principalCents: pick([250, 500, 1000]),
              durationDays: pick([14, 30, 90]),
              giftNote: rand() < 0.5 ? `Gift ${seq}` : undefined,
            },
          });
          if (res.status === 201) {
            const { id } = (await res.json()) as { id: number };
            activeInvestments.push({ id, kid, isGift: true });
          } else {
            expect(res.status).toBe(409);
          }
        } else {
          // Parent adjustment: add or deduct (deduct may fail 409 insufficient).
          const direction = rand() < 0.6 ? 'add' : 'deduct';
          const amountCents = pick([50, 150, 300, 600]);
          const res = await call('POST', `/api/admin/kids/${kid.id}/adjustments`, {
            as: parent,
            body: {
              clientId: `prop-${seed}-adj-${seq}`,
              direction,
              amountCents,
              category: direction === 'add' ? 'bonus' : 'consequence',
              reason: `Step ${seq} ${direction}`,
            },
          });
          if (direction === 'add') {
            expect(res.status).toBe(201);
          } else {
            expect([201, 409]).toContain(res.status);
          }
        }

        // One goal action per step (ADR 0041): set, read, edit, complete, or cancel, as the kid or
        // as the parent through View as kid. Money must not move.
        const goalKid = goalPick(kids);
        const goalAction = goalPick([
          'create-amount',
          'create-reward',
          'read',
          'read-twin',
          'edit',
          'complete',
          'cancel',
          'twin-create',
        ] as const);
        const goalId = activeGoals.get(goalKid.id);
        const moneyBefore = await moneyFingerprint();
        if (goalAction === 'create-amount' || goalAction === 'create-reward') {
          const body =
            goalAction === 'create-amount'
              ? {
                  kind: 'amount',
                  title: 'Prop goal',
                  targetCents: goalPick([500, 2000, 10_000]),
                  targetDate: goalDay(goalPick([10, 45, 200])),
                  clientId: `prop-${seed}-goal-${seq}`,
                }
              : {
                  kind: 'reward',
                  rewardId: goalPick(rewardIds),
                  targetDate: goalDay(goalPick([10, 45, 200])),
                  clientId: `prop-${seed}-goal-${seq}`,
                };
          const res = await call('POST', '/api/me/goal', { as: goalKid, body });
          expect([201, 409]).toContain(res.status);
          if (res.status === 201) {
            activeGoals.set(goalKid.id, ((await res.json()) as { id: number }).id);
            goalsSet += 1;
          }
        } else if (goalAction === 'twin-create') {
          const res = await call('POST', `/api/admin/kids/${goalKid.id}/goal`, {
            as: parent,
            body: {
              kind: 'amount',
              targetCents: goalPick([500, 2000]),
              targetDate: goalDay(30),
              clientId: `prop-${seed}-twin-${seq}`,
            },
          });
          expect([201, 409]).toContain(res.status);
          if (res.status === 201) {
            activeGoals.set(goalKid.id, ((await res.json()) as { id: number }).id);
            goalsSet += 1;
          }
        } else if (goalAction === 'read') {
          expect((await call('GET', '/api/me/goal', { as: goalKid })).status).toBe(200);
          expect((await call('GET', '/api/me/goal/nudge', { as: goalKid })).status).toBe(200);
        } else if (goalAction === 'read-twin') {
          const base = `/api/admin/kids/${goalKid.id}/goal`;
          expect((await call('GET', base, { as: parent })).status).toBe(200);
          expect((await call('GET', `${base}/nudge`, { as: parent })).status).toBe(200);
        } else if (goalId !== undefined) {
          if (goalAction === 'edit') {
            const res = await call('PATCH', `/api/me/goal/${goalId}`, {
              as: goalKid,
              body: { targetDate: goalDay(goalPick([20, 60])) },
            });
            expect(res.status).toBe(200);
          } else if (goalAction === 'complete') {
            // Allowed only once the goal is reached or its reward was bought.
            const res = await call('POST', `/api/me/goal/${goalId}/complete`, { as: goalKid });
            expect([200, 409]).toContain(res.status);
            if (res.status === 200) activeGoals.delete(goalKid.id);
          } else if (goalAction === 'cancel') {
            const res = await call('POST', `/api/me/goal/${goalId}/cancel`, { as: goalKid });
            expect(res.status).toBe(200);
            activeGoals.delete(goalKid.id);
          }
        }
        expect(await moneyFingerprint()).toBe(moneyBefore);

        // Assert ALL invariants after every single step.
        ledgerSnapshot = await assertAllInvariants(kidIds, ledgerSnapshot);
      }

      // Sanity check that the run actually wrote real money movements.
      expect(ledgerSnapshot.point.size).toBeGreaterThan(0);
      // ...and that the goal actions really ran, not just no-ops.
      expect(goalsSet).toBeGreaterThan(0);
    });
  }
});
