// Date-anchored synthetic demo baseline generator (ADR 0037). Permanent.
//
// Why it exists: Family Chores views anchor to local household dates (30-day Kid Home history,
// 7-day late completions, Time Vault maturities, weekly Savings interest, Savings Goal forecasts,
// and 14-day Countdown Challenges). Generating SQL anchored to the current America/New_York Monday
// ensures every demo reset starts fresh, realistic, and consistent without stale dates.
//
// Pure & deterministic: takes an optional Date (or YYYY-MM-DD anchor) and emits SQLite SQL with
// 100% synthetic data (zero real household PII) satisfying Money Invariants I1–I7.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_DEMO_TIME_ZONE = 'America/New_York';
const MS_PER_DAY = 86_400_000;
const SEC_PER_DAY = 86_400;

// Foreign-key-safe table delete order for wiping a verified `env_kind = 'demo'` database.
// Includes `sessions`, `point_ledger`, and `savings_ledger` (strictly restricted to demo-reset.js).
export const DEMO_CLEAR_TABLES = [
  'kid_chat_logs',
  'countdown_challenge_claims',
  'countdown_challenge_chores',
  'countdown_challenges',
  'chore_badge_claims',
  'chore_badges',
  'monthly_habit_claims',
  'weekly_habit_claims',
  'savings_ledger',
  'point_ledger',
  'investments',
  'savings_goals',
  'bonus_requests',
  'transfers',
  'adjustments',
  'reward_redemptions',
  'chore_submissions',
  'chore_occurrences',
  'chore_assignments',
  'chore_templates',
  'reward_kids',
  'reward_images',
  'rewards',
  'push_tokens',
  'sessions',
  'login_challenges',
  'auth_verify_limits',
  'kid_profiles',
  'user_avatars',
  'users',
];

// Verification query checking Money Invariants I1, I2, I3, I4, I5, and I7 in one D1 round-trip.
export const DEMO_INVARIANTS_SQL = `SELECT
  (SELECT COUNT(*) FROM users u
    WHERE u.balance_cents <> COALESCE((SELECT SUM(delta_cents) FROM point_ledger WHERE kid_id = u.id), 0)
  ) AS i1_balance_mismatch,
  (SELECT COUNT(*) FROM users u
    WHERE u.reserved_cents <> (
      COALESCE((SELECT SUM(cost_cents_snapshot) FROM reward_redemptions WHERE kid_id = u.id AND status = 'pending'), 0)
      + COALESCE((SELECT SUM(amount_cents) FROM transfers WHERE from_kid_id = u.id AND status = 'pending'), 0)
    )
  ) AS i2_reserved_mismatch,
  (SELECT COUNT(*) FROM users WHERE balance_cents - reserved_cents < 0) AS i3_negative_available,
  (SELECT COUNT(*) FROM chore_submissions s
    WHERE s.status = 'approved' AND s.cents_awarded > 0
      AND NOT EXISTS (
        SELECT 1 FROM point_ledger p
        WHERE p.type = 'chore' AND p.ref_type = 'chore_submission'
          AND p.ref_id = s.id AND p.delta_cents = s.cents_awarded
      )
  ) AS i4_missing_chore_ledger,
  (SELECT COUNT(*) FROM chore_occurrences o
    JOIN chore_assignments a ON a.id = o.assignment_id
    JOIN chore_templates t ON t.id = a.template_id
    WHERE (SELECT COUNT(*) FROM chore_submissions s WHERE s.occurrence_id = o.id AND s.status IN ('pending', 'approved')) > t.max_per_period
  ) AS i5_cap_exceeded,
  (SELECT COUNT(*) FROM users u
    WHERE u.savings_cents < 0
       OR u.savings_cents <> COALESCE((SELECT SUM(delta_cents) FROM savings_ledger WHERE kid_id = u.id), 0)
  ) AS i7_savings_mismatch;`;

function sqlStr(value) {
  if (value === null || value === undefined) return 'NULL';
  return `'${String(value).replaceAll("'", "''")}'`;
}

function toDayNumber(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / MS_PER_DAY);
}

function fromDayNumber(dayNum) {
  return new Date(dayNum * MS_PER_DAY).toISOString().slice(0, 10);
}

function addDays(ymd, delta) {
  return fromDayNumber(toDayNumber(ymd) + delta);
}

// ISO day of week: 1 = Monday .. 7 = Sunday.
function isoWeekday(ymd) {
  const day = new Date(toDayNumber(ymd) * MS_PER_DAY).getUTCDay();
  return day === 0 ? 7 : day;
}

// Formats an ISO week key `YYYY-Www` matching src/worker/recurrence.ts.
function isoWeekKey(ymd) {
  const dayNum = toDayNumber(ymd);
  const wd = isoWeekday(ymd);
  const thursdayNum = dayNum + (4 - wd);
  const thursday = new Date(thursdayNum * MS_PER_DAY);
  const isoYear = thursday.getUTCFullYear();
  const jan4Num = Math.floor(Date.UTC(isoYear, 0, 4) / MS_PER_DAY);
  const jan4Wd = isoWeekday(`${isoYear}-01-04`);
  const week1Monday = jan4Num - (jan4Wd - 1);
  const weekNum = Math.floor((dayNum - (wd - 1) - week1Monday) / 7) + 1;
  return `${isoYear}-W${String(weekNum).padStart(2, '0')}`;
}

/** Returns the local YYYY-MM-DD date for `now` in `timeZone`. */
export function localYmd(now = new Date(), timeZone = DEFAULT_DEMO_TIME_ZONE) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

/** Returns the Monday YYYY-MM-DD of the week containing `ymd`. */
export function mondayOfWeek(ymd) {
  return addDays(ymd, -(isoWeekday(ymd) - 1));
}

/** Derives a canonical seasonal label (e.g. `Winter 2027`) matching src/worker/profiles.ts. */
function seasonLabelForDate(ymd) {
  const [year, month, day] = ymd.split('-').map(Number);
  const md = month * 100 + day;
  if (md >= 1221) return `Winter ${year + 1}`;
  if (md <= 319) return `Winter ${year}`;
  if (md <= 620) return `Spring ${year}`;
  if (md <= 922) return `Summer ${year}`;
  return `Fall ${year}`;
}

/**
 * Returns a UTC epoch second representing midday (17:00 UTC ≈ noon America/New_York) on `ymd`
 * plus an optional hour offset, so timestamps fall cleanly inside the intended local day across
 * both EST (-5) and EDT (-4).
 */
function dayEpochSec(ymd, hourOffset = 0) {
  return toDayNumber(ymd) * SEC_PER_DAY + (17 + hourOffset) * 3600;
}

/**
 * Builds the full reset + baseline SQL script for the demo database.
 *
 * @param {{ now?: Date; anchorDate?: string; timeZone?: string; includeClear?: boolean }} [opts]
 * @returns {{ sql: string; baselineDate: string; todayYmd: string }}
 */
export function buildDemoBaselineSql(opts = {}) {
  const timeZone = opts.timeZone ?? DEFAULT_DEMO_TIME_ZONE;
  const todayYmd = opts.anchorDate ?? localYmd(opts.now ?? new Date(), timeZone);
  const anchorMonday = mondayOfWeek(todayYmd);
  const includeClear = opts.includeClear !== false;

  const createdBaseSec = dayEpochSec(addDays(anchorMonday, -28), -2);
  const startsOn = addDays(anchorMonday, -28);
  const seasonLabel = seasonLabelForDate(todayYmd);
  const w3Mon = addDays(anchorMonday, -21);
  const w2Mon = addDays(anchorMonday, -14);
  const w1Mon = addDays(anchorMonday, -7);

  const lines = [
    `-- Demo baseline SQL generated by scripts/demo-baseline.js (ADR 0037).`,
    `-- Anchor Monday (${timeZone}): ${anchorMonday} | Today: ${todayYmd}`,
    `-- 100% synthetic data; zero real household PII.`,
    '',
  ];

  if (includeClear) {
    lines.push('-- 1. Clear all existing demo rows in foreign-key-safe order.');
    for (const table of DEMO_CLEAR_TABLES) {
      lines.push(`DELETE FROM ${table};`);
    }
    lines.push('');
  }

  // 2. Environment sentinel & household defaults in app_meta.
  lines.push('-- 2. Environment sentinel & app metadata.');
  lines.push(
    `INSERT INTO app_meta (key, value) VALUES ('env_kind', 'demo') ON CONFLICT (key) DO UPDATE SET value = excluded.value;`,
    `INSERT INTO app_meta (key, value) VALUES ('demo_baseline_date', ${sqlStr(anchorMonday)}) ON CONFLICT (key) DO UPDATE SET value = excluded.value;`,
    `INSERT INTO app_meta (key, value) VALUES ('auto_approve_transfers', '0') ON CONFLICT (key) DO UPDATE SET value = excluded.value;`,
    '',
  );

  // 3. Three fixed synthetic demo personas (Alex, Maya, Leo).
  const ALEX = 1;
  const MAYA = 2;
  const LEO = 3;
  lines.push('-- 3. Demo personas (Alex = Parent, Maya = Kid, Leo = Kid).');
  lines.push(
    `INSERT INTO users (id, role, display_name, email, active, shop_open, balance_cents, reserved_cents, savings_cents, auto_save_mode, auto_save_value, created_at) VALUES (${ALEX}, 'parent', 'Alex', 'alex@demo.invalid', 1, 1, 0, 0, 0, 'off', 0, ${createdBaseSec});`,
    `INSERT INTO users (id, role, display_name, email, active, shop_open, balance_cents, reserved_cents, savings_cents, auto_save_mode, auto_save_value, created_at) VALUES (${MAYA}, 'kid', 'Maya', 'maya@demo.invalid', 1, 1, 0, 0, 0, 'percent', 20, ${createdBaseSec});`,
    `INSERT INTO users (id, role, display_name, email, active, shop_open, balance_cents, reserved_cents, savings_cents, auto_save_mode, auto_save_value, created_at) VALUES (${LEO}, 'kid', 'Leo', 'leo@demo.invalid', 1, 1, 0, 0, 0, 'off', 0, ${createdBaseSec});`,
    '',
  );

  // 4. Chore templates (daily, weekday, weekly, monthly, one-off, tiered, note-required, habits).
  const T_READING = 1;
  const T_PIANO = 2;
  const T_DISHWASHER = 3;
  const T_MAKE_BED = 4;
  const T_FEED_DOG = 5;
  const T_HOMEWORK = 6;
  const T_RECYCLING = 7;
  const T_BOOKSHELF = 8;
  const T_WASH_CAR = 9;

  const dishwasherTiers = JSON.stringify([
    { label: 'Half load', valueCents: 75 },
    { label: 'Full load', valueCents: 150 },
  ]);

  const templates = [
    {
      id: T_READING,
      title: 'Reading',
      description: 'Read for 20 minutes before bedtime',
      value: 50,
      max: 1,
      icon: 'book',
      cat: 'learning',
      requireNote: 0,
      tiers: null,
      weeklyTarget: 5,
      weeklyBonus: 100,
      habitStartedOn: startsOn,
      streakTheme: 'reading',
    },
    {
      id: T_PIANO,
      title: 'Practice piano',
      description: '15 minutes of scales and current song',
      value: 100,
      max: 1,
      icon: 'music',
      cat: 'learning',
      requireNote: 0,
      tiers: null,
      weeklyTarget: 5,
      weeklyBonus: 150,
      habitStartedOn: startsOn,
      streakTheme: 'piano',
    },
    {
      id: T_DISHWASHER,
      title: 'Empty dishwasher',
      description: 'Unload dishes and put them away neatly',
      value: 75,
      max: 1,
      icon: 'restaurant-fine',
      cat: 'kitchen',
      requireNote: 0,
      tiers: dishwasherTiers,
      weeklyTarget: null,
      weeklyBonus: 0,
      habitStartedOn: null,
      streakTheme: null,
    },
    {
      id: T_MAKE_BED,
      title: 'Make bed',
      description: 'Straighten sheets and pillows after waking up',
      value: 50,
      max: 1,
      icon: 'home',
      cat: 'personal',
      requireNote: 0,
      tiers: null,
      weeklyTarget: null,
      weeklyBonus: 0,
      habitStartedOn: null,
      streakTheme: null,
    },
    {
      id: T_FEED_DOG,
      title: 'Feed the dog',
      description: 'Measure kibble and refresh water bowl',
      value: 75,
      max: 1,
      icon: 'cookie',
      cat: 'household',
      requireNote: 0,
      tiers: null,
      weeklyTarget: null,
      weeklyBonus: 0,
      habitStartedOn: null,
      streakTheme: null,
    },
    {
      id: T_HOMEWORK,
      title: 'Homework check-in',
      description: 'Finish assignments and write which subject you completed',
      value: 75,
      max: 1,
      icon: 'education',
      cat: 'learning',
      requireNote: 1,
      tiers: null,
      weeklyTarget: null,
      weeklyBonus: 0,
      habitStartedOn: null,
      streakTheme: null,
    },
    {
      id: T_RECYCLING,
      title: 'Take out recycling',
      description: 'Rinse containers and carry bin to the garage',
      value: 100,
      max: 1,
      icon: 'recycle',
      cat: 'cleaning',
      requireNote: 0,
      tiers: null,
      weeklyTarget: null,
      weeklyBonus: 0,
      habitStartedOn: null,
      streakTheme: null,
    },
    {
      id: T_BOOKSHELF,
      title: 'Organize bookshelf',
      description: 'Sort books and donate ones you have outgrown',
      value: 250,
      max: 1,
      icon: 'clean',
      cat: 'cleaning',
      requireNote: 0,
      tiers: null,
      weeklyTarget: null,
      weeklyBonus: 0,
      habitStartedOn: null,
      streakTheme: null,
    },
    {
      id: T_WASH_CAR,
      title: 'Wash family car',
      description: 'Soap, rinse, and dry the car in the driveway',
      value: 300,
      max: 1,
      icon: 'car',
      cat: 'household',
      requireNote: 0,
      tiers: null,
      weeklyTarget: null,
      weeklyBonus: 0,
      habitStartedOn: null,
      streakTheme: null,
    },
  ];

  lines.push('-- 4. Chore templates.');
  for (const t of templates) {
    lines.push(
      `INSERT INTO chore_templates (id, title, description, value_cents, max_per_period, icon, category, require_note, tiers_json, weekly_target_days, weekly_bonus_cents, habit_started_on, streak_theme, archived, created_at) VALUES (${t.id}, ${sqlStr(t.title)}, ${sqlStr(t.description)}, ${t.value}, ${t.max}, ${sqlStr(t.icon)}, ${sqlStr(t.cat)}, ${t.requireNote}, ${sqlStr(t.tiers)}, ${t.weeklyTarget ?? 'NULL'}, ${t.weeklyBonus}, ${sqlStr(t.habitStartedOn)}, ${sqlStr(t.streakTheme)}, 0, ${createdBaseSec});`,
    );
  }
  lines.push('');

  // 5. Chore assignments.
  const DAILY = '{"type":"daily"}';
  const WEEKDAYS = '{"type":"weekdays","days":[1,2,3,4,5]}';
  const WEEKLY = '{"type":"weekly"}';
  const MONTHLY = '{"type":"monthly"}';

  const assignments = [
    { id: 1, templateId: T_READING, kidId: MAYA, kind: 'recurring', cadence: DAILY, dueOn: null },
    { id: 2, templateId: T_READING, kidId: LEO, kind: 'recurring', cadence: DAILY, dueOn: null },
    { id: 3, templateId: T_PIANO, kidId: MAYA, kind: 'recurring', cadence: DAILY, dueOn: null },
    {
      id: 4,
      templateId: T_DISHWASHER,
      kidId: MAYA,
      kind: 'recurring',
      cadence: DAILY,
      dueOn: null,
    },
    { id: 5, templateId: T_DISHWASHER, kidId: LEO, kind: 'recurring', cadence: DAILY, dueOn: null },
    { id: 6, templateId: T_MAKE_BED, kidId: MAYA, kind: 'recurring', cadence: DAILY, dueOn: null },
    { id: 7, templateId: T_MAKE_BED, kidId: LEO, kind: 'recurring', cadence: DAILY, dueOn: null },
    { id: 8, templateId: T_FEED_DOG, kidId: MAYA, kind: 'recurring', cadence: DAILY, dueOn: null },
    { id: 9, templateId: T_FEED_DOG, kidId: LEO, kind: 'recurring', cadence: DAILY, dueOn: null },
    {
      id: 10,
      templateId: T_HOMEWORK,
      kidId: MAYA,
      kind: 'recurring',
      cadence: WEEKDAYS,
      dueOn: null,
    },
    {
      id: 11,
      templateId: T_HOMEWORK,
      kidId: LEO,
      kind: 'recurring',
      cadence: WEEKDAYS,
      dueOn: null,
    },
    {
      id: 12,
      templateId: T_RECYCLING,
      kidId: MAYA,
      kind: 'recurring',
      cadence: WEEKLY,
      dueOn: null,
    },
    {
      id: 13,
      templateId: T_RECYCLING,
      kidId: LEO,
      kind: 'recurring',
      cadence: WEEKLY,
      dueOn: null,
    },
    {
      id: 14,
      templateId: T_BOOKSHELF,
      kidId: MAYA,
      kind: 'recurring',
      cadence: MONTHLY,
      dueOn: null,
    },
    {
      id: 15,
      templateId: T_BOOKSHELF,
      kidId: LEO,
      kind: 'recurring',
      cadence: MONTHLY,
      dueOn: null,
    },
    {
      id: 16,
      templateId: T_WASH_CAR,
      kidId: MAYA,
      kind: 'adhoc',
      cadence: null,
      dueOn: addDays(todayYmd, 4),
    },
    {
      id: 17,
      templateId: T_WASH_CAR,
      kidId: LEO,
      kind: 'adhoc',
      cadence: null,
      dueOn: addDays(todayYmd, 4),
    },
  ];

  lines.push('-- 5. Chore assignments.');
  for (const a of assignments) {
    lines.push(
      `INSERT INTO chore_assignments (id, template_id, kid_id, kind, cadence_json, starts_on, ends_on, due_on, archived, created_at) VALUES (${a.id}, ${a.templateId}, ${a.kidId}, ${sqlStr(a.kind)}, ${sqlStr(a.cadence)}, ${sqlStr(startsOn)}, NULL, ${sqlStr(a.dueOn)}, 0, ${createdBaseSec});`,
    );
  }
  lines.push('');

  // 6. Prior parent adjustments so both kids start with healthy balances for Savings/CDs/Shop.
  lines.push('-- 6. Opening adjustments + matching point_ledger rows.');
  const openingAdj = [
    {
      id: 1,
      kidId: MAYA,
      delta: 2000,
      reason: 'Birthday gift deposit',
      note: 'From Grandma & Grandpa',
      category: 'gift',
      day: addDays(w3Mon, -2),
    },
    {
      id: 2,
      kidId: LEO,
      delta: 1400,
      reason: 'Birthday gift deposit',
      note: 'Saved in chores account',
      category: 'gift',
      day: addDays(w3Mon, -2),
    },
  ];
  for (const adj of openingAdj) {
    const ts = dayEpochSec(adj.day, -1);
    lines.push(
      `INSERT INTO adjustments (id, kid_id, delta_cents, reason, note, category, client_id, actor_id, created_at) VALUES (${adj.id}, ${adj.kidId}, ${adj.delta}, ${sqlStr(adj.reason)}, ${sqlStr(adj.note)}, ${sqlStr(adj.category)}, ${sqlStr(`demo-adj-${adj.id}`)}, ${ALEX}, ${ts});`,
      `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at) VALUES (${adj.kidId}, ${adj.delta}, 'adjustment', 'adjustment', ${adj.id}, ${sqlStr(adj.reason)}, ${sqlStr(adj.note)}, ${ALEX}, ${ts});`,
    );
  }
  lines.push('');

  // 7. Occurrences, approved history (past 3 weeks), and actionable pending items for today.
  let nextOccId = 1;
  let nextSubId = 1;
  const occLines = ['-- 7. Chore occurrences, submissions, and approved chore point_ledger rows.'];

  function addChoreRecord({
    assignmentId,
    kidId,
    periodKey,
    dueOn,
    occStatus,
    subStatus,
    cents,
    tierLabel = null,
    kidComment = null,
    reviewComment = null,
    submittedAt,
    reviewedAt = null,
  }) {
    const occId = nextOccId++;
    occLines.push(
      `INSERT INTO chore_occurrences (id, assignment_id, kid_id, period_key, due_on, status, created_at) VALUES (${occId}, ${assignmentId}, ${kidId}, ${sqlStr(periodKey)}, ${sqlStr(dueOn)}, ${sqlStr(occStatus)}, ${submittedAt - 3600});`,
    );
    if (!subStatus) return;
    const subId = nextSubId++;
    const awarded = subStatus === 'approved' ? cents : 'NULL';
    const reviewedBy = subStatus === 'pending' ? 'NULL' : String(ALEX);
    const revAt = subStatus === 'pending' ? 'NULL' : String(reviewedAt ?? submittedAt + 1800);
    occLines.push(
      `INSERT INTO chore_submissions (id, occurrence_id, kid_id, seq, client_id, submitted_at, device_submitted_at, kid_comment, tier_label, requested_value_cents, status, reviewed_by, reviewed_at, review_comment, cents_awarded) VALUES (${subId}, ${occId}, ${kidId}, 1, ${sqlStr(`demo-sub-${subId}`)}, ${submittedAt}, ${submittedAt}, ${sqlStr(kidComment)}, ${sqlStr(tierLabel)}, ${cents}, ${sqlStr(subStatus)}, ${reviewedBy}, ${revAt}, ${sqlStr(reviewComment)}, ${awarded});`,
    );
    if (subStatus === 'approved' && cents > 0) {
      occLines.push(
        `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at) VALUES (${kidId}, ${cents}, 'chore', 'chore_submission', ${subId}, NULL, NULL, ${ALEX}, ${reviewedAt ?? submittedAt + 1800});`,
      );
    }
  }

  // Maya Reading: 5 days/week in W-3, W-2, W-1 (15 approved total -> Bookworm I claimed, Bookworm II claimable!).
  for (const [wIdx, weekMon] of [w3Mon, w2Mon, w1Mon].entries()) {
    for (let d = 0; d < 5; d += 1) {
      const day = addDays(weekMon, d);
      addChoreRecord({
        assignmentId: 1,
        kidId: MAYA,
        periodKey: day,
        dueOn: day,
        occStatus: 'done',
        subStatus: 'approved',
        cents: 50,
        kidComment:
          wIdx === 2 && d === 4 ? 'Finished two chapters before bedtime' : '20 min reading',
        reviewComment: wIdx === 2 && d === 4 ? 'Awesome focus!' : null,
        submittedAt: dayEpochSec(day, 2),
      });
    }
  }

  // Maya Practice piano: 5 days/week in W-2 and W-1 (10 approved total -> completed weekly streaks).
  for (const weekMon of [w2Mon, w1Mon]) {
    for (let d = 0; d < 5; d += 1) {
      const day = addDays(weekMon, d);
      addChoreRecord({
        assignmentId: 3,
        kidId: MAYA,
        periodKey: day,
        dueOn: day,
        occStatus: 'done',
        subStatus: 'approved',
        cents: 100,
        kidComment: 'Practiced scales and new melody',
        submittedAt: dayEpochSec(day, 1),
      });
    }
  }

  // Maya Empty dishwasher: 4 approved over past 2 weeks + 1 pending today (Full load).
  for (const [offset, tier, cents] of [
    [-12, 'Half load', 75],
    [-9, 'Full load', 150],
    [-5, 'Full load', 150],
    [-2, 'Half load', 75],
  ]) {
    const day = addDays(todayYmd, offset);
    addChoreRecord({
      assignmentId: 4,
      kidId: MAYA,
      periodKey: day,
      dueOn: day,
      occStatus: 'done',
      subStatus: 'approved',
      cents,
      tierLabel: tier,
      kidComment: tier === 'Full load' ? 'Put away pots and pans too' : 'Cleared top rack',
      submittedAt: dayEpochSec(day, 0),
    });
  }
  // Pending today for Maya: Empty dishwasher (Full load) + Feed the dog.
  addChoreRecord({
    assignmentId: 4,
    kidId: MAYA,
    periodKey: todayYmd,
    dueOn: todayYmd,
    occStatus: 'open',
    subStatus: 'pending',
    cents: 150,
    tierLabel: 'Full load',
    kidComment: 'Put away all the pots and pans too',
    submittedAt: dayEpochSec(todayYmd, -1),
  });
  addChoreRecord({
    assignmentId: 8,
    kidId: MAYA,
    periodKey: todayYmd,
    dueOn: todayYmd,
    occStatus: 'open',
    subStatus: 'pending',
    cents: 75,
    kidComment: 'Measured kibble and refilled water bowl',
    submittedAt: dayEpochSec(todayYmd, -2),
  });

  // Maya Make bed: 4 approved in past 10 days.
  for (const offset of [-10, -7, -4, -1]) {
    const day = addDays(todayYmd, offset);
    addChoreRecord({
      assignmentId: 6,
      kidId: MAYA,
      periodKey: day,
      dueOn: day,
      occStatus: 'done',
      subStatus: 'approved',
      cents: 50,
      reviewComment: offset === -1 ? 'Nice and tidy!' : null,
      submittedAt: dayEpochSec(day, -3),
    });
  }

  // Maya Take out recycling (weekly): approved in W-2 and W-1.
  for (const weekMon of [w2Mon, w1Mon]) {
    const sun = addDays(weekMon, 6);
    const doneDay = addDays(weekMon, 3);
    addChoreRecord({
      assignmentId: 12,
      kidId: MAYA,
      periodKey: isoWeekKey(weekMon),
      dueOn: sun,
      occStatus: 'done',
      subStatus: 'approved',
      cents: 100,
      submittedAt: dayEpochSec(doneDay, 1),
    });
  }

  // Leo Reading (past 2 weeks), Make bed (approved + 1 pending today), Feed the dog, Recycling.
  for (const [weekMon, count] of [
    [w2Mon, 4],
    [w1Mon, 3],
  ]) {
    for (let d = 0; d < count; d += 1) {
      const day = addDays(weekMon, d);
      addChoreRecord({
        assignmentId: 2,
        kidId: LEO,
        periodKey: day,
        dueOn: day,
        occStatus: 'done',
        subStatus: 'approved',
        cents: 50,
        kidComment: 'Read comic chapter book',
        submittedAt: dayEpochSec(day, 2),
      });
    }
  }
  for (const offset of [-11, -8, -5, -2]) {
    const day = addDays(todayYmd, offset);
    addChoreRecord({
      assignmentId: 7,
      kidId: LEO,
      periodKey: day,
      dueOn: day,
      occStatus: 'done',
      subStatus: 'approved',
      cents: 50,
      submittedAt: dayEpochSec(day, -3),
    });
  }
  // Pending today for Leo: Make bed.
  addChoreRecord({
    assignmentId: 7,
    kidId: LEO,
    periodKey: todayYmd,
    dueOn: todayYmd,
    occStatus: 'open',
    subStatus: 'pending',
    cents: 50,
    kidComment: 'Even fluffed the pillows!',
    submittedAt: dayEpochSec(todayYmd, -2),
  });
  for (const offset of [-9, -6, -3]) {
    const day = addDays(todayYmd, offset);
    addChoreRecord({
      assignmentId: 9,
      kidId: LEO,
      periodKey: day,
      dueOn: day,
      occStatus: 'done',
      subStatus: 'approved',
      cents: 75,
      submittedAt: dayEpochSec(day, 0),
    });
  }
  addChoreRecord({
    assignmentId: 13,
    kidId: LEO,
    periodKey: isoWeekKey(w1Mon),
    dueOn: addDays(w1Mon, 6),
    occStatus: 'done',
    subStatus: 'approved',
    cents: 100,
    submittedAt: dayEpochSec(addDays(w1Mon, 4), 1),
  });

  // Open ad-hoc occurrences so Wash family car is immediately visible.
  addChoreRecord({
    assignmentId: 16,
    kidId: MAYA,
    periodKey: 'adhoc',
    dueOn: addDays(todayYmd, 4),
    occStatus: 'open',
    subStatus: null,
    cents: 300,
    submittedAt: createdBaseSec + 3600,
  });
  addChoreRecord({
    assignmentId: 17,
    kidId: LEO,
    periodKey: 'adhoc',
    dueOn: addDays(todayYmd, 4),
    occStatus: 'open',
    subStatus: null,
    cents: 300,
    submittedAt: createdBaseSec + 3600,
  });

  lines.push(...occLines, '');

  // 8. Rewards (repeatable + one-time purchase per ADR 0044) & redemptions.
  lines.push('-- 8. Rewards (repeatable and one-time) & redemptions.');
  const rewards = [
    {
      id: 1,
      title: 'Movie night pick',
      desc: 'Choose Friday night movie and popcorn flavor',
      price: 300,
      limit: 1,
      oneTime: 0,
      icon: 'game-console',
      sound: 'fanfare',
    },
    {
      id: 2,
      title: 'Extra 30 min screen time',
      desc: 'Weekend gaming or tablet bonus session',
      price: 200,
      limit: 2,
      oneTime: 0,
      icon: 'keyboard',
      sound: 'coin',
    },
    {
      id: 3,
      title: 'Ice cream trip',
      desc: 'Two scoops at the neighborhood creamery',
      price: 500,
      limit: 1,
      oneTime: 0,
      icon: 'cookie',
      sound: 'celebrate',
    },
    {
      id: 4,
      title: 'Stay up 30 min late',
      desc: 'Valid on Friday or Saturday night',
      price: 400,
      limit: 1,
      oneTime: 0,
      icon: 'home',
      sound: 'treasure',
    },
    {
      id: 5,
      title: 'LEGO space explorer set',
      desc: 'Special one-time big-ticket shop reward',
      price: 2500,
      limit: 1,
      oneTime: 1,
      icon: 'star',
      sound: 'celebrate',
    },
    {
      id: 6,
      title: 'Backyard campout kit',
      desc: 'Lantern and s-mores kit for a backyard campout',
      price: 1800,
      limit: 1,
      oneTime: 1,
      icon: 'sun',
      sound: 'fanfare',
    },
  ];
  for (const r of rewards) {
    lines.push(
      `INSERT INTO rewards (id, title, description, price_cents, daily_limit, one_time, icon, sound, archived, created_at) VALUES (${r.id}, ${sqlStr(r.title)}, ${sqlStr(r.desc)}, ${r.price}, ${r.limit}, ${r.oneTime}, ${sqlStr(r.icon)}, ${sqlStr(r.sound)}, 0, ${createdBaseSec});`,
      `INSERT INTO reward_kids (reward_id, kid_id) VALUES (${r.id}, ${MAYA});`,
      `INSERT INTO reward_kids (reward_id, kid_id) VALUES (${r.id}, ${LEO});`,
    );
  }
  // 1 approved past redemption + 1 pending redemption on Parent Home.
  const pastRedDay = addDays(todayYmd, -6);
  const pastRedSec = dayEpochSec(pastRedDay, 1);
  lines.push(
    `INSERT INTO reward_redemptions (id, reward_id, kid_id, cost_cents_snapshot, status, requested_at, requested_on, client_id, kid_comment, reviewed_by, reviewed_at, review_comment) VALUES (1, 2, ${MAYA}, 200, 'approved', ${pastRedSec}, ${sqlStr(pastRedDay)}, 'demo-red-1', 'Saturday afternoon game time', ${ALEX}, ${pastRedSec + 900}, 'Enjoy!');`,
    `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at) VALUES (${MAYA}, -200, 'redemption', 'reward_redemption', 1, NULL, NULL, ${ALEX}, ${pastRedSec + 900});`,
    `INSERT INTO reward_redemptions (id, reward_id, kid_id, cost_cents_snapshot, status, requested_at, requested_on, client_id, kid_comment) VALUES (2, 1, ${MAYA}, 300, 'pending', ${dayEpochSec(todayYmd, -1)}, ${sqlStr(todayYmd)}, 'demo-red-2', 'Can we watch Wall-E this Friday?');`,
    '',
  );

  // 9. Sibling transfers: 1 approved historical + 1 pending on Parent Home.
  const pastXferSec = dayEpochSec(addDays(todayYmd, -9), 0);
  lines.push('-- 9. Sibling transfers (1 approved history + 1 pending on Parent Home).');
  lines.push(
    `INSERT INTO transfers (id, from_kid_id, to_kid_id, amount_cents, status, comment, review_comment, client_id, requested_at, reviewed_by, reviewed_at) VALUES (1, ${MAYA}, ${LEO}, 100, 'approved', 'Chipping in for comics', 'Kind of you!', 'demo-xfer-1', ${pastXferSec}, ${ALEX}, ${pastXferSec + 600});`,
    `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at) VALUES (${MAYA}, -100, 'adjustment', 'transfer_out', 1, 'Sent to Leo', 'Chipping in for comics', ${ALEX}, ${pastXferSec + 600});`,
    `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at) VALUES (${LEO}, 100, 'adjustment', 'transfer_in', 1, 'From Maya', 'Chipping in for comics', ${ALEX}, ${pastXferSec + 600});`,
    `INSERT INTO transfers (id, from_kid_id, to_kid_id, amount_cents, status, comment, client_id, requested_at) VALUES (2, ${LEO}, ${MAYA}, 150, 'pending', 'Thanks for sharing your art markers!', 'demo-xfer-2', ${dayEpochSec(todayYmd, -1)});`,
    '',
  );

  // 10. Savings deposits + weekly interest (W-1 left unclaimed so ready-to-claim shows!).
  lines.push('-- 10. Savings deposits and weekly interest (ADR 0035).');
  const savingsDeposits = [
    { id: 1, kidId: MAYA, cents: 800, day: addDays(w3Mon, -1), ref: 'demo-sav-dep-1' },
    { id: 2, kidId: MAYA, cents: 600, day: addDays(w2Mon, -1), ref: 'demo-sav-dep-2' },
    { id: 3, kidId: MAYA, cents: 600, day: addDays(w1Mon, -1), ref: 'demo-sav-dep-3' },
    { id: 4, kidId: LEO, cents: 500, day: addDays(w2Mon, -1), ref: 'demo-sav-dep-4' },
  ];
  for (const dep of savingsDeposits) {
    const ts = dayEpochSec(dep.day, 0);
    lines.push(
      `INSERT INTO savings_ledger (id, kid_id, delta_cents, type, ref_type, ref_id, actor_id, created_at) VALUES (${dep.id}, ${dep.kidId}, ${dep.cents}, 'deposit', 'savings_transfer', ${sqlStr(dep.ref)}, ${dep.kidId}, ${ts});`,
      `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at) VALUES (${dep.kidId}, ${-dep.cents}, 'adjustment', 'savings_deposit', ${dep.id}, 'Moved to Savings', NULL, ${dep.kidId}, ${ts});`,
    );
  }
  // Accrued interest already claimed for W-3 ($0.08 on $8) and W-2 ($0.14 on $14); W-1 ($0.20 on $20) stays ready to claim!
  lines.push(
    `INSERT INTO savings_ledger (id, kid_id, delta_cents, type, ref_type, ref_id, actor_id, created_at) VALUES (5, ${MAYA}, 8, 'interest', 'savings_interest_week', ${sqlStr(w3Mon)}, ${MAYA}, ${dayEpochSec(w2Mon, 0)});`,
    `INSERT INTO savings_ledger (id, kid_id, delta_cents, type, ref_type, ref_id, actor_id, created_at) VALUES (6, ${MAYA}, 14, 'interest', 'savings_interest_week', ${sqlStr(w2Mon)}, ${MAYA}, ${dayEpochSec(w1Mon, 0)});`,
    '',
  );

  // 11. Time Vault CDs (Maya: 1 active + 1 matured + 1 dismissed gift; Leo: 1 undismissed parent gift).
  lines.push(
    '-- 11. Time Vault CDs (self-funded + parent-gifted Time Vaults, ADR 0034 & ADR 0045).',
  );
  const cd1Created = dayEpochSec(addDays(todayYmd, -12), 0);
  const cd1Matures = cd1Created + 30 * SEC_PER_DAY;
  const cd2Created = dayEpochSec(addDays(todayYmd, -15), 0);
  const cd2Matures = cd2Created + 14 * SEC_PER_DAY;
  const leoGiftCreated = dayEpochSec(addDays(todayYmd, -1), 1);
  const leoGiftMatures = leoGiftCreated + 30 * SEC_PER_DAY;
  const mayaGiftCreated = dayEpochSec(addDays(todayYmd, -4), 1);
  const mayaGiftMatures = mayaGiftCreated + 14 * SEC_PER_DAY;
  lines.push(
    `INSERT INTO investments (id, kid_id, principal_cents, duration_days, bonus_bps, bonus_cents, maturity_cents, status, funding_source, client_id, created_by, created_at, matures_at) VALUES (1, ${MAYA}, 1000, 30, 1000, 100, 1100, 'active', 'spendable', 'demo-cd-1', ${MAYA}, ${cd1Created}, ${cd1Matures});`,
    `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at) VALUES (${MAYA}, -1000, 'adjustment', 'investment_buy', 1, 'Time Vault lock', '30-day Time Vault', ${MAYA}, ${cd1Created});`,
    `INSERT INTO investments (id, kid_id, principal_cents, duration_days, bonus_bps, bonus_cents, maturity_cents, status, funding_source, client_id, created_by, created_at, matures_at) VALUES (2, ${MAYA}, 500, 14, 400, 20, 520, 'active', 'spendable', 'demo-cd-2', ${MAYA}, ${cd2Created}, ${cd2Matures});`,
    `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at) VALUES (${MAYA}, -500, 'adjustment', 'investment_buy', 2, 'Time Vault lock', '14-day Time Vault', ${MAYA}, ${cd2Created});`,
    // Parent-gifted vaults are funded by the parent (no kid point_ledger debit, ADR 0045).
    // Leo's gift stays undismissed so the celebratory Kid Home gift banner shows immediately.
    `INSERT INTO investments (id, kid_id, principal_cents, duration_days, bonus_bps, bonus_cents, maturity_cents, status, funding_source, is_gift, gift_note, gift_dismissed_at, client_id, created_by, created_at, matures_at) VALUES (3, ${LEO}, 1000, 30, 1000, 100, 1100, 'active', 'spendable', 1, 'Way to go on your reading streak!', NULL, 'demo-cd-gift-leo', ${ALEX}, ${leoGiftCreated}, ${leoGiftMatures});`,
    `INSERT INTO investments (id, kid_id, principal_cents, duration_days, bonus_bps, bonus_cents, maturity_cents, status, funding_source, is_gift, gift_note, gift_dismissed_at, client_id, created_by, created_at, matures_at) VALUES (4, ${MAYA}, 500, 14, 400, 20, 520, 'active', 'spendable', 1, 'Great job practicing piano every day!', ${dayEpochSec(addDays(todayYmd, -3), 1)}, 'demo-cd-gift-maya', ${ALEX}, ${mayaGiftCreated}, ${mayaGiftMatures});`,
    '',
  );

  // 12. Active Savings Goals (1 amount goal for Maya + 1 reward goal for Leo, ADR 0041).
  lines.push('-- 12. Active Kid Savings Goals (ADR 0041).');
  lines.push(
    `INSERT INTO savings_goals (id, kid_id, kind, reward_id, title, target_cents, target_date, status, created_at, created_by, client_id) VALUES (1, ${MAYA}, 'amount', NULL, 'New scooter', 5000, ${sqlStr(addDays(todayYmd, 42))}, 'active', ${dayEpochSec(w2Mon, 0)}, ${MAYA}, 'demo-goal-1');`,
    `INSERT INTO savings_goals (id, kid_id, kind, reward_id, title, target_cents, target_date, status, created_at, created_by, client_id) VALUES (2, ${LEO}, 'reward', 6, 'Backyard campout kit', 1800, ${sqlStr(addDays(todayYmd, 35))}, 'active', ${dayEpochSec(w1Mon, 0)}, ${LEO}, 'demo-goal-2');`,
    '',
  );

  // 13. Weekly habit claims, seasonal badges with unlockable titles, and Countdown Challenges.
  lines.push(
    '-- 13. Habit claims, seasonal achievement badges, profile titles, and Countdown Challenges (ADR 0036 & ADR 0046).',
  );
  const w3ClaimTs = dayEpochSec(w2Mon, 1);
  const mayaBookwormClaimTs = dayEpochSec(addDays(w3Mon, 1), 1);
  const mayaPianoClaimTs = dayEpochSec(addDays(w1Mon, 1), 1);
  const leoBookwormClaimTs = dayEpochSec(addDays(w2Mon, 2), 1);
  const mayaChallengeClaimTs = dayEpochSec(addDays(anchorMonday, -10), 2);
  lines.push(
    `INSERT INTO weekly_habit_claims (id, kid_id, template_id, week_start, target_days, completed_days, bonus_cents, actor_id, claimed_at) VALUES (1, ${MAYA}, ${T_READING}, ${sqlStr(w3Mon)}, 5, 5, 100, ${MAYA}, ${w3ClaimTs});`,
    `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at) VALUES (${MAYA}, 100, 'adjustment', 'habit_week_bonus', 1, 'Weekly habit bonus: Reading', ${sqlStr(w3Mon)}, ${MAYA}, ${w3ClaimTs});`,
    // Badges with seasonal labels and unlockable profile titles:
    // Maya: Bookworm I & Piano Virtuoso I claimed; Bookworm II & Dish Helper I ready to claim!
    // Leo: Bookworm I claimed; Bookworm II ready to claim!
    `INSERT INTO chore_badges (id, template_id, title, profile_title, description, season_label, metric, threshold, bonus_cents, icon, starts_on, archived, created_at) VALUES (1, ${T_READING}, 'Bookworm I', 'Snowy Page Turner', 'Complete your first reading session', ${sqlStr(seasonLabel)}, 'total_completions', 1, 50, 'badge-2027-winter-reading-1', ${sqlStr(startsOn)}, 0, ${createdBaseSec});`,
    `INSERT INTO chore_badges (id, template_id, title, profile_title, description, season_label, metric, threshold, bonus_cents, icon, starts_on, archived, created_at) VALUES (2, ${T_READING}, 'Bookworm II', 'Fireside Bookworm', 'Complete 5 reading sessions', ${sqlStr(seasonLabel)}, 'total_completions', 5, 150, 'badge-2027-winter-reading-2', ${sqlStr(startsOn)}, 0, ${createdBaseSec});`,
    `INSERT INTO chore_badges (id, template_id, title, profile_title, description, season_label, metric, threshold, bonus_cents, icon, starts_on, archived, created_at) VALUES (3, ${T_READING}, 'Bookworm III', 'Library Legend', 'Complete 25 reading sessions', ${sqlStr(seasonLabel)}, 'total_completions', 25, 300, 'badge-2027-winter-reading-3', ${sqlStr(startsOn)}, 0, ${createdBaseSec});`,
    `INSERT INTO chore_badges (id, template_id, title, profile_title, description, season_label, metric, threshold, bonus_cents, icon, starts_on, archived, created_at) VALUES (4, ${T_DISHWASHER}, 'Dish Helper I', 'Kitchen Captain', 'Unload the dishwasher 3 times', ${sqlStr(seasonLabel)}, 'total_completions', 3, 100, 'badge-2027-winter-dishes-1', ${sqlStr(startsOn)}, 0, ${createdBaseSec});`,
    `INSERT INTO chore_badges (id, template_id, title, profile_title, description, season_label, metric, threshold, bonus_cents, icon, starts_on, archived, created_at) VALUES (5, ${T_DISHWASHER}, 'Dish Helper II', 'Dish Dynamo', 'Unload the dishwasher 10 times', ${sqlStr(seasonLabel)}, 'total_completions', 10, 250, 'badge-2027-winter-dishes-2', ${sqlStr(startsOn)}, 0, ${createdBaseSec});`,
    `INSERT INTO chore_badges (id, template_id, title, profile_title, description, season_label, metric, threshold, bonus_cents, icon, starts_on, archived, created_at) VALUES (6, ${T_PIANO}, 'Piano Virtuoso I', 'Melody Maker', 'Complete 5 piano practice sessions', ${sqlStr(seasonLabel)}, 'total_completions', 5, 150, 'badge-2027-winter-piano-2', ${sqlStr(startsOn)}, 0, ${createdBaseSec});`,
    `INSERT INTO chore_badge_claims (id, kid_id, badge_id, bonus_cents, actor_id, claimed_at) VALUES (1, ${MAYA}, 1, 50, ${MAYA}, ${mayaBookwormClaimTs});`,
    `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at) VALUES (${MAYA}, 50, 'adjustment', 'chore_badge', 1, 'Achievement badge: Bookworm I', 'Reading', ${MAYA}, ${mayaBookwormClaimTs});`,
    `INSERT INTO chore_badge_claims (id, kid_id, badge_id, bonus_cents, actor_id, claimed_at) VALUES (2, ${MAYA}, 6, 150, ${MAYA}, ${mayaPianoClaimTs});`,
    `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at) VALUES (${MAYA}, 150, 'adjustment', 'chore_badge', 2, 'Achievement badge: Piano Virtuoso I', 'Practice piano', ${MAYA}, ${mayaPianoClaimTs});`,
    `INSERT INTO chore_badge_claims (id, kid_id, badge_id, bonus_cents, actor_id, claimed_at) VALUES (3, ${LEO}, 1, 50, ${LEO}, ${leoBookwormClaimTs});`,
    `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at) VALUES (${LEO}, 50, 'adjustment', 'chore_badge', 3, 'Achievement badge: Bookworm I', 'Reading', ${LEO}, ${leoBookwormClaimTs});`,
    // Active 14-day Countdown Challenge spanning [anchorMonday - 3, anchorMonday + 10].
    `INSERT INTO countdown_challenges (id, title, profile_title, description, season_label, starts_on, ends_on, target_count, bonus_cents, icon, archived, created_at) VALUES (1, '14-Day Family Chore Sprint', 'Chore Sprint Champ', 'Complete 10 daily chores during the two-week sprint', ${sqlStr(seasonLabel)}, ${sqlStr(addDays(anchorMonday, -3))}, ${sqlStr(addDays(anchorMonday, 10))}, 10, 300, 'badge-2026-christmas-practice', 0, ${dayEpochSec(addDays(anchorMonday, -4), 0)});`,
    `INSERT INTO countdown_challenge_chores (challenge_id, template_id) VALUES (1, ${T_READING});`,
    `INSERT INTO countdown_challenge_chores (challenge_id, template_id) VALUES (1, ${T_PIANO});`,
    `INSERT INTO countdown_challenge_chores (challenge_id, template_id) VALUES (1, ${T_DISHWASHER});`,
    `INSERT INTO countdown_challenge_chores (challenge_id, template_id) VALUES (1, ${T_MAKE_BED});`,
    `INSERT INTO countdown_challenge_chores (challenge_id, template_id) VALUES (1, ${T_FEED_DOG});`,
    // Completed seasonal challenge claimed by Maya so Kid Profiles showcase both badges and challenges.
    `INSERT INTO countdown_challenges (id, title, profile_title, description, season_label, starts_on, ends_on, target_count, bonus_cents, icon, archived, created_at) VALUES (2, 'Practice Kickoff Challenge', 'Practice Trailblazer', 'Complete 8 reading or piano sessions to kick off the season', ${sqlStr(seasonLabel)}, ${sqlStr(addDays(anchorMonday, -24))}, ${sqlStr(addDays(anchorMonday, -10))}, 8, 200, 'badge-2027-winter-piano-3', 0, ${dayEpochSec(addDays(anchorMonday, -25), 0)});`,
    `INSERT INTO countdown_challenge_chores (challenge_id, template_id) VALUES (2, ${T_READING});`,
    `INSERT INTO countdown_challenge_chores (challenge_id, template_id) VALUES (2, ${T_PIANO});`,
    `INSERT INTO countdown_challenge_claims (id, kid_id, challenge_id, completed_count, bonus_cents, actor_id, claimed_at) VALUES (1, ${MAYA}, 2, 10, 200, ${MAYA}, ${mayaChallengeClaimTs});`,
    `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at) VALUES (${MAYA}, 200, 'adjustment', 'countdown_challenge', 1, 'Countdown challenge: Practice Kickoff Challenge', ${sqlStr(seasonLabel)}, ${MAYA}, ${mayaChallengeClaimTs});`,
    '',
  );

  // 14. Kid profiles with equipped titles and pinned showcase badges (ADR 0046).
  lines.push('-- 14. Kid profiles (equipped titles & pinned badges, ADR 0046).');
  lines.push(
    `INSERT INTO kid_profiles (kid_id, featured_badge_key, pinned_badges_json, updated_at) VALUES (${MAYA}, 'badge:6', '["challenge:2","badge:6","badge:1"]', ${mayaPianoClaimTs});`,
    `INSERT INTO kid_profiles (kid_id, featured_badge_key, pinned_badges_json, updated_at) VALUES (${LEO}, 'badge:1', '["badge:1"]', ${leoBookwormClaimTs});`,
    '',
  );

  // 15. Recompute cached projections directly from authoritative ledgers/queues (I1, I2, I7).
  lines.push('-- 15. Recompute users cached balances, reservations, and savings (I1, I2, I7).');
  lines.push(
    `UPDATE users SET`,
    `  balance_cents = COALESCE((SELECT SUM(delta_cents) FROM point_ledger WHERE kid_id = users.id), 0),`,
    `  reserved_cents = COALESCE((SELECT SUM(cost_cents_snapshot) FROM reward_redemptions WHERE kid_id = users.id AND status = 'pending'), 0) + COALESCE((SELECT SUM(amount_cents) FROM transfers WHERE from_kid_id = users.id AND status = 'pending'), 0),`,
    `  savings_cents = COALESCE((SELECT SUM(delta_cents) FROM savings_ledger WHERE kid_id = users.id), 0);`,
    '',
  );

  return { sql: lines.join('\n'), baselineDate: anchorMonday, todayYmd };
}

function main() {
  const args = process.argv.slice(2);
  let anchorDate;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--anchor') {
      anchorDate = args[++i];
      if (!anchorDate || !/^\d{4}-\d{2}-\d{2}$/.test(anchorDate)) {
        throw new Error('--anchor requires a YYYY-MM-DD date');
      }
    } else if (args[i] === '--help' || args[i] === '-h') {
      console.log('Usage: node scripts/demo-baseline.js [--anchor YYYY-MM-DD]');
      return;
    } else {
      throw new Error(`Unknown argument: ${args[i]}`);
    }
  }
  const { sql } = buildDemoBaselineSql({ anchorDate });
  process.stdout.write(sql);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(`demo-baseline: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
