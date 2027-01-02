// Budget tests: how many D1 queries and rows each key endpoint costs. Permanent.
//
// Why: the free D1 plan caps queries per request (50) and rows read per day (5 million), and the
// household's data only grows. These tests seed a household with months of ledger history and
// then assert ceilings on D1 round trips and on rows_read / rows_written for the screens opened
// most often, so a change that adds an unindexed scan or an N+1 loop fails in CI instead of in
// production (architecture sections 6 and 9). A second group runs EXPLAIN QUERY PLAN on the
// queries that touch the big tables and fails if SQLite would scan one.
import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { app, call, resetAuthTables, signedIn, type Caller } from '../../helpers';

// What one request cost the database.
interface Cost {
  // D1 round trips. A batch() is one, matching how the platform counts it.
  queries: number;
  rowsRead: number;
  rowsWritten: number;
}

// Adds one D1 result's meta to the running total.
function tally(cost: Cost, result: { meta?: { rows_read?: number; rows_written?: number } }): void {
  cost.rowsRead += result.meta?.rows_read ?? 0;
  cost.rowsWritten += result.meta?.rows_written ?? 0;
}

// A statement that reports its cost to `cost` whenever it runs, and otherwise behaves like D1's.
function countingStatement(inner: D1PreparedStatement, cost: Cost): D1PreparedStatement {
  return new Proxy(inner, {
    get(target, prop) {
      if (prop === 'bind') {
        return (...args: unknown[]) => countingStatement(target.bind(...args), cost);
      }
      if (prop === 'all' || prop === 'run') {
        return async () => {
          cost.queries += 1;
          const result = await target[prop]();
          tally(cost, result);
          return result;
        };
      }
      if (prop === 'first') {
        // first() hides meta, so run it as all() and take the first row, which reads the same rows.
        return async (column?: string) => {
          cost.queries += 1;
          const result = await target.all();
          tally(cost, result);
          const row = (result.results[0] ?? null) as Record<string, unknown> | null;
          return column === undefined ? row : (row?.[column] ?? null);
        };
      }
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

// A database handle that adds up the cost of everything run through it.
function countingDb(cost: Cost): D1Database {
  return new Proxy(env.DB, {
    get(target, prop) {
      if (prop === 'prepare') {
        return (sql: string) => countingStatement(target.prepare(sql), cost);
      }
      if (prop === 'batch') {
        return async (statements: D1PreparedStatement[]) => {
          cost.queries += 1;
          const results = await target.batch(statements);
          for (const r of results) tally(cost, r);
          return results;
        };
      }
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

// Sends one request and reports what it cost. The status is returned so a test can see it worked.
async function measure(
  method: string,
  path: string,
  as: Caller,
  body?: unknown,
): Promise<Cost & { status: number }> {
  const cost: Cost = { queries: 0, rowsRead: 0, rowsWritten: 0 };
  const headers: Record<string, string> = { Cookie: as.cookie, Origin: 'http://localhost' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const ctx = createExecutionContext();
  const res = await app.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { ...env, DB: countingDb(cost) },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return { ...cost, status: res.status };
}

// The plan SQLite chose for a query, as one line per step.
async function plan(sql: string, ...binds: unknown[]): Promise<string[]> {
  const res = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .bind(...binds)
    .all<{ detail: string }>();
  return res.results.map((r) => r.detail);
}

let parent: Caller;
let kid: Caller;
let ben: Caller;

// Seeded size: chores per kid, and days of ledger history.
const CHORES = 8;
const HISTORY = 400;

beforeAll(async () => {
  await resetAuthTables();
  parent = await signedIn('parent', 'Pat');
  kid = await signedIn('kid', 'Ava');
  ben = await signedIn('kid', 'Ben');

  // A realistic set of daily chores for both kids.
  for (let i = 0; i < CHORES; i += 1) {
    const t = await call('POST', '/api/admin/templates', {
      as: parent,
      body: { title: `Chore ${i}`, description: '', valueCents: 25, maxPerPeriod: 1 },
    });
    const templateId = ((await t.json()) as { id: number }).id;
    await call('POST', '/api/admin/assignments', {
      as: parent,
      body: {
        templateId,
        kidIds: [kid.id, ben.id],
        kind: 'recurring',
        cadence: { type: 'daily' },
      },
    });
  }

  // Long history, written directly so seeding stays fast: one ledger row per day for each kid.
  const now = Math.floor(Date.now() / 1000);
  const rows: D1PreparedStatement[] = [];
  for (const who of [kid, ben]) {
    for (let day = 1; day <= HISTORY; day += 1) {
      rows.push(
        env.DB.prepare(
          `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, reason, actor_id, created_at)
           VALUES (?, 25, 'adjustment', 'seed', ?, 'seeded history', ?, ?)`,
        ).bind(who.id, who.id * 10000 + day, parent.id, now - day * 86400),
      );
    }
  }
  // D1 limits one batch to 100 statements in local runs, so send them in slices.
  for (let i = 0; i < rows.length; i += 100) await env.DB.batch(rows.slice(i, i + 100));
  // The app keeps users.balance_cents equal to the ledger sum (I1); the direct inserts above skip that.
  await env.DB.prepare(
    `UPDATE users SET balance_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM point_ledger
                                       WHERE kid_id = users.id) WHERE role = 'kid'`,
  ).run();
});

describe('request budgets on a seeded household', () => {
  it('opens the kid home screen in a few queries', async () => {
    const cost = await measure('GET', '/api/me/home', kid);
    expect(cost.status).toBe(200);
    expect(cost.queries).toBeLessThanOrEqual(8);
    // Measured at 9 with 800 ledger rows: the home screen does not read the ledger total.
    expect(cost.rowsRead).toBeLessThanOrEqual(50);
  });

  it('opens the kid chore list in a few queries', async () => {
    const cost = await measure('GET', '/api/me/chores', kid);
    expect(cost.status).toBe(200);
    expect(cost.queries).toBeLessThanOrEqual(8);
    // Measured at 140 reads. The first open of a day also writes today's occurrences (32 measured).
    expect(cost.rowsRead).toBeLessThanOrEqual(300);
    expect(cost.rowsWritten).toBeLessThanOrEqual(80);
  });

  it('opens the parent home screen in a few queries', async () => {
    const cost = await measure('GET', '/api/admin/home', parent);
    expect(cost.status).toBe(200);
    expect(cost.queries).toBeLessThanOrEqual(10);
    // Measured at 10 with 800 ledger rows: the balances come from users.balance_cents, so the reads
    // do not grow with ledger history.
    expect(cost.rowsRead).toBeLessThanOrEqual(50);
  });

  it('opens the shop in a few queries', async () => {
    const cost = await measure('GET', '/api/me/rewards', kid);
    expect(cost.status).toBe(200);
    expect(cost.queries).toBeLessThanOrEqual(8);
  });

  it('reads a kid balance from the cache and costs one query', async () => {
    const cost = await measure('GET', '/api/me/balance', kid);
    expect(cost.status).toBe(200);
    expect(cost.queries).toBeLessThanOrEqual(3);
    // Measured at 4: one user row plus the session lookup, however long the ledger is.
    expect(cost.rowsRead).toBeLessThanOrEqual(20);
  });

  it('keeps one "I did it" tap small', async () => {
    const list = await call('GET', '/api/me/chores', { as: kid });
    const first = ((await list.json()) as { chores: { id: number }[] }).chores[0];
    if (!first) throw new Error('expected a chore');
    const cost = await measure('POST', `/api/me/chores/${first.id}/submit`, kid, {
      clientId: 'budget-tap-0001',
    });
    expect(cost.status).toBe(201);
    expect(cost.queries).toBeLessThanOrEqual(8);
    // Measured at 14 writes: D1 counts each index entry as a row written.
    expect(cost.rowsRead).toBeLessThanOrEqual(250);
    expect(cost.rowsWritten).toBeLessThanOrEqual(25);
  });

  it('opens parent general insights in a bounded number of queries', async () => {
    const cost = await measure('GET', '/api/admin/insights/overview?days=30', parent);
    expect(cost.status).toBe(200);
    expect(cost.queries).toBeLessThanOrEqual(8);
    // 2 kids x 30 days of seeded ledger history plus active-kid + session lookups.
    expect(cost.rowsRead).toBeLessThanOrEqual(400);
  });

  it('opens kid My progress insights in a bounded number of queries', async () => {
    const cost = await measure('GET', '/api/me/insights?days=30', kid);
    expect(cost.status).toBe(200);
    expect(cost.queries).toBeLessThanOrEqual(6);
    // Single kid x 30 days of ledger history plus streak/week queries.
    expect(cost.rowsRead).toBeLessThanOrEqual(300);
  });

  it('opens kid Savings summary in a bounded number of queries', async () => {
    const cost = await measure('GET', '/api/me/savings', kid);
    expect(cost.status).toBe(200);
    expect(cost.queries).toBeLessThanOrEqual(4);
    expect(cost.rowsRead).toBeLessThanOrEqual(100);
  });

  it('keeps savings goal, weekly nudge, and multi-kid parent goal insights within D1 budgets (ADR 0041)', async () => {
    const future = new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10);
    for (const [i, who] of [kid, ben].entries()) {
      const created = await call('POST', '/api/me/goal', {
        as: who,
        body: {
          kind: 'amount',
          title: `Goal ${i}`,
          targetCents: 20_000,
          targetDate: future,
          clientId: `budget-goal-000${i}`,
        },
      });
      expect(created.status).toBe(201);
    }

    // Active goal + 8-week planner inputs against 400 days of seeded ledger history.
    const goalCost = await measure('GET', '/api/me/goal', kid);
    expect(goalCost.status).toBe(200);
    expect(goalCost.queries).toBeLessThanOrEqual(4);
    expect(goalCost.rowsRead).toBeLessThanOrEqual(250);
    expect(goalCost.rowsWritten).toBe(0);

    // Home weekly nudge: 1 session + 1 goal state batch + 1 planner+addedSince batch.
    const nudgeCost = await measure('GET', '/api/me/goal/nudge', kid);
    expect(nudgeCost.status).toBe(200);
    expect(nudgeCost.queries).toBeLessThanOrEqual(4);
    expect(nudgeCost.rowsRead).toBeLessThanOrEqual(200);
    expect(nudgeCost.rowsWritten).toBe(0);

    // Parent Investment Insights with 2 kids having active goals must batch goals in constant
    // round trips (no per-kid N+1).
    const insightsCost = await measure('GET', '/api/admin/insights/investments', parent);
    expect(insightsCost.status).toBe(200);
    expect(insightsCost.queries).toBeLessThanOrEqual(7);
    expect(insightsCost.rowsRead).toBeLessThanOrEqual(450);
    expect(insightsCost.rowsWritten).toBe(0);
  });

  it('gifts a Time Vault in a bounded number of D1 queries and rows (ADR 0045)', async () => {
    const cost = await measure('POST', `/api/admin/kids/${kid.id}/investments/gift`, parent, {
      principalCents: 1000,
      durationDays: 30,
      giftNote: 'Budget check',
      clientId: 'budget-gift-0001',
    });
    expect(cost.status).toBe(201);
    expect(cost.queries).toBeLessThanOrEqual(5);
    expect(cost.rowsRead).toBeLessThanOrEqual(30);
    expect(cost.rowsWritten).toBeLessThanOrEqual(15);
  });
});

describe('query plans on the big tables', () => {
  // A plan step that walks a whole table starts with "SCAN <table>" and has no index named.
  const scansTable = (steps: string[], table: string) =>
    steps.some((s) => s.startsWith(`SCAN ${table}`) && !s.includes('USING'));

  it('reads a kid ledger page through its index', async () => {
    const steps = await plan(
      'SELECT * FROM point_ledger WHERE kid_id = ? ORDER BY created_at DESC LIMIT 50',
      kid.id,
    );
    expect(scansTable(steps, 'point_ledger')).toBe(false);
  });

  it('sums a kid balance through the ledger index', async () => {
    const steps = await plan('SELECT SUM(delta_cents) FROM point_ledger WHERE kid_id = ?', kid.id);
    expect(scansTable(steps, 'point_ledger')).toBe(false);
  });

  it('lists the pending review queue through the status index', async () => {
    const steps = await plan(
      "SELECT * FROM chore_submissions WHERE status = 'pending' ORDER BY submitted_at",
    );
    expect(scansTable(steps, 'chore_submissions')).toBe(false);
  });

  it("reads a kid's submissions through the kid index", async () => {
    const steps = await plan(
      'SELECT * FROM chore_submissions WHERE kid_id = ? ORDER BY submitted_at DESC',
      kid.id,
    );
    expect(scansTable(steps, 'chore_submissions')).toBe(false);
  });

  it("reads a kid's occurrences for a day through the due-date index", async () => {
    const steps = await plan(
      'SELECT * FROM chore_occurrences WHERE kid_id = ? AND due_on = ?',
      kid.id,
      '2026-01-01',
    );
    expect(scansTable(steps, 'chore_occurrences')).toBe(false);
  });

  it('finds pending redemptions through the status index', async () => {
    const steps = await plan(
      "SELECT * FROM reward_redemptions WHERE status = 'pending' ORDER BY requested_at",
    );
    expect(scansTable(steps, 'reward_redemptions')).toBe(false);
  });

  it('finds pending transfers through the status index', async () => {
    const steps = await plan(
      "SELECT * FROM transfers WHERE status = 'pending' ORDER BY requested_at",
    );
    expect(scansTable(steps, 'transfers')).toBe(false);
  });

  it('finds pending bonus requests through the status index', async () => {
    const steps = await plan(
      "SELECT * FROM bonus_requests WHERE status = 'pending' ORDER BY requested_at",
    );
    expect(scansTable(steps, 'bonus_requests')).toBe(false);
  });

  it('reads kid transfers, redemptions, adjustments, and bonus requests for chat through kid indexes', async () => {
    const fromTransfers = await plan(
      'SELECT * FROM transfers WHERE from_kid_id = ? ORDER BY requested_at DESC LIMIT 100',
      kid.id,
    );
    expect(scansTable(fromTransfers, 'transfers')).toBe(false);

    const toTransfers = await plan(
      "SELECT * FROM transfers WHERE to_kid_id = ? AND status = 'approved' ORDER BY reviewed_at DESC LIMIT 100",
      kid.id,
    );
    expect(scansTable(toTransfers, 'transfers')).toBe(false);

    const redemptions = await plan(
      'SELECT * FROM reward_redemptions WHERE kid_id = ? ORDER BY requested_at DESC LIMIT 100',
      kid.id,
    );
    expect(scansTable(redemptions, 'reward_redemptions')).toBe(false);

    const adjustments = await plan(
      'SELECT * FROM adjustments WHERE kid_id = ? ORDER BY created_at DESC LIMIT 100',
      kid.id,
    );
    expect(scansTable(adjustments, 'adjustments')).toBe(false);

    const bonuses = await plan(
      'SELECT * FROM bonus_requests WHERE kid_id = ? ORDER BY requested_at DESC LIMIT 100',
      kid.id,
    );
    expect(scansTable(bonuses, 'bonus_requests')).toBe(false);
  });

  it('prunes login challenges, verify limits, and stale sessions through indexes', async () => {
    const challenges = await plan(
      'SELECT id FROM login_challenges WHERE created_at < ? AND expires_at <= ?',
      100,
      1000,
    );
    expect(scansTable(challenges, 'login_challenges')).toBe(false);

    const verifyLimits = await plan(
      'SELECT ip_hash FROM auth_verify_limits WHERE window_start < ?',
      1000,
    );
    expect(scansTable(verifyLimits, 'auth_verify_limits')).toBe(false);

    const expiredSessions = await plan('SELECT id_hash FROM sessions WHERE expires_at <= ?', 1000);
    expect(scansTable(expiredSessions, 'sessions')).toBe(false);

    const revokedSessions = await plan('SELECT id_hash FROM sessions WHERE revoked_at IS NOT NULL');
    expect(scansTable(revokedSessions, 'sessions')).toBe(false);
  });

  it('reads and prunes kid_chat_logs through created_at and kid_id indexes (ADR 0030)', async () => {
    const recentAll = await plan(
      'SELECT * FROM kid_chat_logs WHERE created_at >= ? ORDER BY created_at DESC LIMIT 50',
      1000,
    );
    expect(scansTable(recentAll, 'kid_chat_logs')).toBe(false);

    const recentKid = await plan(
      'SELECT * FROM kid_chat_logs WHERE kid_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 50',
      kid.id,
      1000,
    );
    expect(scansTable(recentKid, 'kid_chat_logs')).toBe(false);

    const conversation = await plan(
      'SELECT * FROM kid_chat_logs WHERE conversation_id = ? ORDER BY turn_index',
      'conv-1',
    );
    expect(scansTable(conversation, 'kid_chat_logs')).toBe(false);

    const prune = await plan('DELETE FROM kid_chat_logs WHERE created_at < ?', 1000);
    expect(scansTable(prune, 'kid_chat_logs')).toBe(false);
  });

  it('reads general insights ledger, chore, redemption, and adjustment queries through kid indexes (ADR 0031)', async () => {
    const ledger = await plan(
      'SELECT kid_id, delta_cents, type, ref_type, ref_id, created_at FROM point_ledger WHERE kid_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 2000',
      kid.id,
      1000,
    );
    expect(scansTable(ledger, 'point_ledger')).toBe(false);

    const chores = await plan(
      `SELECT cs.kid_id, cs.cents_awarded, cs.submitted_at, t.id, t.title, t.category
       FROM chore_submissions cs
       JOIN chore_occurrences co ON co.id = cs.occurrence_id
       JOIN chore_assignments ca ON ca.id = co.assignment_id
       JOIN chore_templates t ON t.id = ca.template_id
       WHERE cs.kid_id = ? AND cs.status = 'approved' AND cs.submitted_at >= ?
       ORDER BY cs.submitted_at DESC LIMIT 2000`,
      kid.id,
      1000,
    );
    expect(scansTable(chores, 'chore_submissions')).toBe(false);

    const redemptions = await plan(
      `SELECT rr.kid_id, rr.reward_id, r.title, rr.cost_cents_snapshot
       FROM reward_redemptions rr
       JOIN rewards r ON r.id = rr.reward_id
       WHERE rr.kid_id = ? AND rr.status = 'approved' AND rr.requested_at >= ?
       ORDER BY rr.requested_at DESC LIMIT 2000`,
      kid.id,
      1000,
    );
    expect(scansTable(redemptions, 'reward_redemptions')).toBe(false);

    const adjustments = await plan(
      `SELECT kid_id, delta_cents, category
       FROM adjustments
       WHERE kid_id = ? AND delta_cents < 0 AND created_at >= ?
       ORDER BY created_at DESC LIMIT 2000`,
      kid.id,
      1000,
    );
    expect(scansTable(adjustments, 'adjustments')).toBe(false);
  });

  it('reads kid investments through the kid/status/matures composite index (ADR 0034)', async () => {
    const active = await plan(
      `SELECT id, principal_cents, matures_at
       FROM investments
       WHERE kid_id = ? AND status = 'active'
       ORDER BY matures_at ASC`,
      kid.id,
    );
    expect(scansTable(active, 'investments')).toBe(false);
  });

  it('reads kid savings ledger through the kid/created composite index (ADR 0035)', async () => {
    const ledger = await plan(
      `SELECT id, delta_cents, type, ref_type, ref_id, created_at
       FROM savings_ledger
       WHERE kid_id = ?
       ORDER BY created_at ASC, id ASC`,
      kid.id,
    );
    expect(scansTable(ledger, 'savings_ledger')).toBe(false);
  });

  it('uses partial and covering indexes from migration 0027 and avoids redundant session writes', async () => {
    // Repeat GET /api/me skips touchSession when last_seen_at is fresh (0 rows written).
    const me = await measure('GET', '/api/me', kid);
    expect(me.status).toBe(200);
    expect(me.queries).toBeLessThanOrEqual(2);
    expect(me.rowsWritten).toBe(0);

    // Parent achievements insights batches catalog + per-kid queries into 2 D1 round trips
    // (+1 for requireSession).
    const ach = await measure('GET', '/api/admin/insights/achievements', parent);
    expect(ach.status).toBe(200);
    expect(ach.queries).toBeLessThanOrEqual(4);

    // Partial & covering index plan checks.
    const openDue = await plan(
      `SELECT id FROM chore_occurrences WHERE kid_id = ? AND status = 'open' AND due_on < ?`,
      kid.id,
      '2026-12-17',
    );
    expect(openDue.join('\n')).toContain('chore_occurrences_kid_status_due');

    const pendingSubs = await plan(
      `SELECT occurrence_id FROM chore_submissions WHERE kid_id = ? AND status = 'pending'`,
      kid.id,
    );
    expect(pendingSubs.join('\n')).toContain('chore_submissions_kid_pending');

    const activeInv = await plan(
      `SELECT kid_id, SUM(principal_cents) FROM investments WHERE status = 'active' GROUP BY kid_id`,
    );
    expect(activeInv.join('\n')).toContain('investments_active_kid');

    const pointSum = await plan(
      `SELECT COALESCE(SUM(delta_cents), 0) FROM point_ledger WHERE kid_id = ?`,
      kid.id,
    );
    expect(pointSum.join('\n')).toContain('USING COVERING INDEX point_ledger_kid_delta');

    const savingsSum = await plan(
      `SELECT COALESCE(SUM(delta_cents), 0) FROM savings_ledger WHERE kid_id = ?`,
      kid.id,
    );
    expect(savingsSum.join('\n')).toContain('USING COVERING INDEX savings_ledger_kid_delta');

    const pruneExpired = await plan(
      `SELECT id FROM chore_occurrences WHERE status = 'expired' AND due_on IS NOT NULL AND due_on < ?`,
      '2026-10-01',
    );
    expect(pruneExpired.join('\n')).toContain('chore_occurrences_expired_due');
  });

  it('reads active and recent resolved savings goals through dedicated partial indexes (ADR 0041)', async () => {
    const activeGoal = await plan(
      `SELECT id, kind, title, target_cents, target_date
       FROM savings_goals
       WHERE kid_id = ? AND status = 'active'`,
      kid.id,
    );
    expect(scansTable(activeGoal, 'savings_goals')).toBe(false);
    expect(activeGoal.join('\n')).toContain('savings_goals_one_active');

    const recentGoals = await plan(
      `SELECT id, kind, title, target_cents, target_date, status, created_at, resolved_at
       FROM savings_goals
       WHERE kid_id = ? AND status <> 'active'
       ORDER BY resolved_at DESC, id DESC
       LIMIT 5`,
      kid.id,
    );
    expect(scansTable(recentGoals, 'savings_goals')).toBe(false);
    expect(recentGoals.join('\n')).toContain('savings_goals_kid_resolved');
    expect(recentGoals.join('\n')).not.toContain('TEMP B-TREE');
  });

  it('checks one-time reward redemptions through dedicated composite indexes (ADR 0044)', async () => {
    const kidOneTime = await plan(
      `SELECT 1 FROM reward_redemptions
       WHERE kid_id = ? AND reward_id = ? AND status IN ('pending', 'approved')`,
      kid.id,
      1,
    );
    expect(scansTable(kidOneTime, 'reward_redemptions')).toBe(false);
    expect(kidOneTime.join('\n')).toMatch(
      /USING COVERING INDEX reward_redemptions_(kid_reward_status|reward_status)/,
    );

    const parentOneTime = await plan(
      `SELECT rr.reward_id, rr.kid_id, rr.status
       FROM reward_redemptions rr
       WHERE rr.reward_id = ? AND rr.status IN ('pending', 'approved')`,
      1,
    );
    expect(scansTable(parentOneTime, 'reward_redemptions')).toBe(false);
    expect(parentOneTime.join('\n')).toContain('reward_redemptions_reward_status');
  });

  it('reads parent-gifted Time Vaults for Insights through the partial gift index with no temp sort (ADR 0045)', async () => {
    const giftQuery = await plan(
      `SELECT kid_id, principal_cents AS delta_cents, 'adjustment' AS type,
              'investment_gift' AS ref_type, created_at
       FROM investments
       WHERE kid_id = ? AND is_gift = 1 AND created_at >= ?
       ORDER BY created_at DESC
       LIMIT 2000`,
      kid.id,
      1000,
    );
    expect(scansTable(giftQuery, 'investments')).toBe(false);
    expect(giftQuery.join('\n')).toContain('investments_kid_gift_created');
    expect(giftQuery.join('\n')).not.toContain('TEMP B-TREE');

    const homeGiftQuery = await plan(
      `SELECT i.id, i.principal_cents, i.duration_days, i.bonus_cents, i.maturity_cents,
              i.gift_note, i.created_at, i.matures_at, u.display_name AS gifted_by_name
       FROM investments i
       JOIN users u ON u.id = i.created_by
       WHERE i.kid_id = ? AND i.is_gift = 1 AND i.gift_dismissed_at IS NULL AND i.status = 'active'
       ORDER BY i.created_at DESC, i.id DESC
       LIMIT 20`,
      kid.id,
    );
    expect(scansTable(homeGiftQuery, 'investments')).toBe(false);
    expect(homeGiftQuery.join('\n')).toContain('investments_kid_gift_undismissed');
    expect(homeGiftQuery.join('\n')).not.toContain('TEMP B-TREE');
  });

  it('reads household kid profiles within D1 budgets using covering partial indexes (ADR 0046)', async () => {
    const listCost = await measure('GET', '/api/profiles', kid);
    expect(listCost.status).toBe(200);
    expect(listCost.queries).toBeLessThanOrEqual(3);

    const detailCost = await measure('GET', `/api/profiles/${kid.id}`, kid);
    expect(detailCost.status).toBe(200);
    // Session lookup + 1 batched profile read (+ optional session touch)
    expect(detailCost.queries).toBeLessThanOrEqual(3);

    const approvedCountPlan = await plan(
      "SELECT COUNT(*) AS count FROM chore_submissions WHERE kid_id = ? AND status = 'approved'",
      kid.id,
    );
    expect(scansTable(approvedCountPlan, 'chore_submissions')).toBe(false);
    expect(approvedCountPlan.join('\n')).toContain('chore_submissions_kid_approved_submitted');

    const streakPlan = await plan(
      `SELECT submitted_at
       FROM chore_submissions
       WHERE kid_id = ? AND status = 'approved'
       ORDER BY submitted_at DESC
       LIMIT 1000`,
      kid.id,
    );
    expect(scansTable(streakPlan, 'chore_submissions')).toBe(false);
    expect(streakPlan.join('\n')).toContain('chore_submissions_kid_approved_submitted');
    expect(streakPlan.join('\n')).not.toContain('TEMP B-TREE');

    const goalsCountPlan = await plan(
      "SELECT COUNT(*) AS count FROM savings_goals WHERE kid_id = ? AND status = 'completed'",
      kid.id,
    );
    expect(scansTable(goalsCountPlan, 'savings_goals')).toBe(false);
    expect(goalsCountPlan.join('\n')).toContain('savings_goals_kid_completed');
  });
});
