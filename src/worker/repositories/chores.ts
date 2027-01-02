// Repository for "a chore" as the parent sees it: one template plus one assignment per kid,
// created, edited and archived together (ADR 0008). Permanent.
//
// Why this file exists: the data model keeps templates and assignments apart on purpose (a
// template's amount is copied at approval time, each kid has independent counters, ADR 0003),
// but the owner found a two-step "create a template, then assign it" flow too complicated. This
// file is the seam: the screen talks about chores, and the database keeps its tables. Nothing
// here changes the schema.
//
// Why a repository: ADR 0003 requires all SQL to live in src/worker/repositories.
import type { MonthlyTargetWeeks, StreakTheme } from '../domain/achievements';
import type { ChoreCategory } from '../domain/categories';
import { serializeChoreTiers, type ChoreTier } from '../domain/choreTiers';
import type { Cadence } from '../domain/recurrence';
import { listChoreAssignments, type ChoreAssignment } from './choreAssignments';
import { listChoreTemplates, type ChoreTemplate } from './choreTemplates';

// The schedule every kid of a chore shares. Edits apply to all kids at once (ADR 0008).
export interface ChoreSchedule {
  kind: 'recurring' | 'adhoc';
  // Null for an ad-hoc chore.
  cadence: Cadence | null;
  endsOn: string | null;
  dueOn: string | null;
}

// A chore as the chore list and the edit form see it.
export interface Chore extends ChoreSchedule {
  id: number;
  title: string;
  description: string;
  valueCents: number;
  maxPerPeriod: number;
  // Key of a Carbon icon (ADR 0009), or null for none.
  icon: string | null;
  // Preset category (ADR 0031), or null for uncategorized.
  category: ChoreCategory | null;
  // Require a non-empty kid note before submitting (Issue #31).
  requireNote: boolean;
  // Optional size/effort tiers replacing a single flat payout (Issue #31).
  tiers: ChoreTier[] | null;
  // Weekly streak goal (ADR 0036): 3..7 distinct approved days per week, or null when off.
  weeklyTargetDays: number | null;
  // Monthly streak goal for weekly chores: 0 = every week (4-5), 3 or 4 weeks/month, or null.
  monthlyTargetWeeks: MonthlyTargetWeeks | null;
  weeklyBonusCents: number;
  streakTheme: StreakTheme | null;
  habitStartedOn: string | null;
  // Kids who currently get this chore (their assignment is not archived), with each kid's
  // effective payout and weekly habit enrollment/bonus.
  kids: {
    id: number;
    name: string;
    valueCents: number;
    habitEnabled: boolean;
    weeklyBonusCents: number;
  }[];
}

// Everything needed to create or fully replace a chore.
export interface ChoreInput extends ChoreSchedule {
  title: string;
  description: string;
  valueCents: number;
  maxPerPeriod: number;
  icon: string | null;
  category?: ChoreCategory | null;
  requireNote?: boolean;
  tiers?: ChoreTier[] | null;
  weeklyTargetDays?: number | null;
  monthlyTargetWeeks?: MonthlyTargetWeeks | null;
  weeklyBonusCents?: number;
  streakTheme?: StreakTheme | null;
  // Optional subset of kidIds participating in the weekly habit. When omitted and weeklyTargetDays
  // is set, all assigned kids participate.
  habitKidIds?: number[];
  // Optional per-kid weekly habit bonus overrides in cents, keyed by kidId. Any enrolled kid
  // omitted or matching weeklyBonusCents stores NULL and inherits the template's weeklyBonusCents.
  kidWeeklyBonuses?: Record<number, number>;
  kidIds: number[];
  // Optional per-kid payout overrides in cents, keyed by kidId. Any kid omitted or matching
  // valueCents stores NULL on their assignment and inherits the template's valueCents.
  kidValues?: Record<number, number>;
  // Used only when a new assignment is created. An existing assignment keeps its own start.
  startsOn: string;
  now: number;
}

/**
 * Lists the active chores, newest first, each with the kids who get it.
 *
 * A chore's schedule is read from its newest active assignment. Edits always write the same
 * schedule to every kid, so they agree. Chores made with the older two-step screen could differ
 * per kid, and then the newest one wins until the chore is next saved.
 *
 * A template with no active assignment is still listed (with no kids), so a chore made before
 * this screen existed is not lost: the parent can open it and pick kids.
 */
export async function listChores(db: D1Database): Promise<Chore[]> {
  const templates = await listChoreTemplates(db);
  const assignments = await listChoreAssignments(db);
  return templates.map((template) => {
    // listChoreAssignments is newest first, so the first match is the newest.
    const mine = assignments.filter((a) => a.templateId === template.id);
    const lead = mine[0];
    return {
      id: template.id,
      title: template.title,
      description: template.description,
      valueCents: template.valueCents,
      maxPerPeriod: template.maxPerPeriod,
      icon: template.icon,
      category: template.category,
      requireNote: template.requireNote,
      tiers: template.tiers,
      weeklyTargetDays: template.weeklyTargetDays,
      monthlyTargetWeeks: template.monthlyTargetWeeks,
      weeklyBonusCents: template.weeklyBonusCents,
      streakTheme: template.streakTheme,
      habitStartedOn: template.habitStartedOn,
      kind: lead?.kind ?? 'recurring',
      cadence: lead ? lead.cadence : { type: 'daily' },
      endsOn: lead?.endsOn ?? null,
      dueOn: lead?.dueOn ?? null,
      kids: mine.map((a) => {
        const hasStreak =
          template.weeklyTargetDays !== null || template.monthlyTargetWeeks !== null;
        const habitOn = hasStreak && a.habitEnabled;
        return {
          id: a.kidId,
          name: a.kidName,
          valueCents: a.valueCents ?? template.valueCents,
          habitEnabled: habitOn,
          weeklyBonusCents: habitOn ? (a.weeklyBonusCents ?? template.weeklyBonusCents) : 0,
        };
      }),
    };
  });
}

/** Finds one active chore by id. Null if there is none, or it is archived. */
export async function getChore(db: D1Database, id: number): Promise<Chore | null> {
  return (await listChores(db)).find((chore) => chore.id === id) ?? null;
}

// Value stored on a kid's assignment: NULL when tiered or when it matches the template's default
// valueCents, or the custom integer cents override when that kid earns a different amount.
function assignmentValueCents(kidId: number, input: ChoreInput): number | null {
  if (input.tiers) return null;
  const custom = input.kidValues?.[kidId];
  return custom === undefined || custom === input.valueCents ? null : custom;
}

// Whether a kid's assignment participates in the chore's weekly habit. Defaults to true when the
// chore has no weekly habit (column unused) or when habitKidIds is omitted (all kids participate).
function assignmentHabitEnabled(kidId: number, input: ChoreInput, hasHabit: boolean): boolean {
  if (!hasHabit || !input.habitKidIds) return true;
  return input.habitKidIds.includes(kidId);
}

// Weekly habit bonus override stored on a kid's assignment: NULL when the habit is off for the
// chore or kid, or when it matches the template's weeklyBonusCents; integer cents otherwise.
function assignmentWeeklyBonusCents(
  kidId: number,
  input: ChoreInput,
  hasHabit: boolean,
  habitEnabled: boolean,
  templateBonusCents: number,
): number | null {
  if (!hasHabit || !habitEnabled) return null;
  const custom = input.kidWeeklyBonuses?.[kidId];
  return custom === undefined || custom === templateBonusCents ? null : custom;
}

// The INSERT for one assignment. The template id is passed in, or taken from the template that
// was inserted a moment earlier in the same batch.
function insertAssignment(
  db: D1Database,
  templateId: number | null,
  kidId: number,
  input: ChoreInput,
): D1PreparedStatement {
  const hasHabit =
    (input.weeklyTargetDays !== null && input.weeklyTargetDays !== undefined) ||
    (input.monthlyTargetWeeks !== null && input.monthlyTargetWeeks !== undefined);
  const templateBonusCents = hasHabit ? (input.weeklyBonusCents ?? 0) : 0;
  const habitEnabled = assignmentHabitEnabled(kidId, input, hasHabit);
  const weeklyBonusCents = assignmentWeeklyBonusCents(
    kidId,
    input,
    hasHabit,
    habitEnabled,
    templateBonusCents,
  );
  return db
    .prepare(
      `INSERT INTO chore_assignments
         (template_id, kid_id, kind, cadence_json, starts_on, ends_on, due_on, value_cents,
          habit_enabled, weekly_bonus_cents, habit_started_on, created_at)
       VALUES (COALESCE(?, (SELECT MAX(id) FROM chore_templates)), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      templateId,
      kidId,
      input.kind,
      input.cadence ? JSON.stringify(input.cadence) : null,
      input.startsOn,
      input.endsOn,
      input.dueOn,
      assignmentValueCents(kidId, input),
      habitEnabled ? 1 : 0,
      weeklyBonusCents,
      null,
      input.now,
    );
}

/**
 * Creates a chore: its template and one assignment per kid, all in one batch. Why a batch: it
 * is atomic, so a failure leaves no half-made chore, and it counts as one D1 query (Workers
 * Free allows 50). Inside a batch nothing else can write, so the newest template id is the one
 * just inserted.
 *
 * @returns The new chore's id (the id of its template).
 */
export async function createChore(db: D1Database, input: ChoreInput): Promise<number> {
  const weeklyTargetDays = input.weeklyTargetDays ?? null;
  const monthlyTargetWeeks = weeklyTargetDays === null ? (input.monthlyTargetWeeks ?? null) : null;
  const hasHabit = weeklyTargetDays !== null || monthlyTargetWeeks !== null;
  const weeklyBonusCents = hasHabit ? (input.weeklyBonusCents ?? 0) : 0;
  const streakTheme = hasHabit ? (input.streakTheme ?? null) : null;
  const habitStartedOn = hasHabit ? input.startsOn : null;
  const template = db
    .prepare(
      `INSERT INTO chore_templates
         (title, description, value_cents, max_per_period, icon, category,
          require_note, tiers_json, weekly_target_days, monthly_target_weeks, weekly_bonus_cents,
          streak_theme, habit_started_on, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      input.title,
      input.description,
      input.valueCents,
      input.maxPerPeriod,
      input.icon,
      input.category ?? null,
      input.requireNote ? 1 : 0,
      serializeChoreTiers(input.tiers ?? null),
      weeklyTargetDays,
      monthlyTargetWeeks,
      weeklyBonusCents,
      streakTheme,
      habitStartedOn,
      input.now,
    );
  const results = await db.batch([
    template,
    ...input.kidIds.map((kidId) => insertAssignment(db, null, kidId, input)),
  ]);
  return results[0]!.meta.last_row_id;
}

// True when the stored schedule differs from the new one. Cadence is compared as JSON text,
// which is safe because parseCadence always writes weekday lists sorted and de-duplicated.
function scheduleChanged(current: ChoreAssignment, input: ChoreSchedule): boolean {
  return (
    current.kind !== input.kind ||
    JSON.stringify(current.cadence) !== JSON.stringify(input.cadence) ||
    current.endsOn !== input.endsOn ||
    current.dueOn !== input.dueOn
  );
}

/**
 * Replaces a chore's details, schedule and kids in one batch. The rules (ADR 0008):
 * - The template fields and the schedule are written to every kid, so they stay in step.
 * - A kid already in the chore keeps their assignment (an archived one is restored). A kid who
 *   is new gets a new assignment. A kid left out has their assignment archived, so their
 *   history stays and only they stop getting the chore.
 * - If an assignment's schedule changed, its open occurrences with no submission are deleted.
 *   They were planned for the old schedule, and the next read plans new ones. Occurrences with
 *   a submission are history and are never touched. Nothing else is deleted.
 * - Approved amounts are copied at approval time, so editing the value changes only the future.
 *
 * @returns false if there is no active chore with this id.
 */
export async function updateChore(db: D1Database, id: number, input: ChoreInput): Promise<boolean> {
  const currentTemplate = await db
    .prepare(
      `SELECT id, weekly_target_days, monthly_target_weeks, weekly_bonus_cents, streak_theme, habit_started_on
       FROM chore_templates
       WHERE id = ? AND archived = 0`,
    )
    .bind(id)
    .first<{
      id: number;
      weekly_target_days: number | null;
      monthly_target_weeks: number | null;
      weekly_bonus_cents: number;
      streak_theme: string | null;
      habit_started_on: string | null;
    }>();
  if (!currentTemplate) return false;

  // Preserve habit_started_on when streak stays enabled on the same cadence; stamp today when
  // freshly enabled or switched between weekly and monthly; clear when disabled.
  const weeklyTargetDays =
    input.weeklyTargetDays !== undefined
      ? input.weeklyTargetDays
      : currentTemplate.weekly_target_days;
  const monthlyTargetWeeks =
    weeklyTargetDays !== null
      ? null
      : input.monthlyTargetWeeks !== undefined
        ? input.monthlyTargetWeeks
        : (currentTemplate.monthly_target_weeks as MonthlyTargetWeeks | null);
  const hasHabit = weeklyTargetDays !== null || monthlyTargetWeeks !== null;
  const prevCadence =
    currentTemplate.weekly_target_days !== null
      ? 'weekly'
      : currentTemplate.monthly_target_weeks !== null
        ? 'monthly'
        : null;
  const nextCadence =
    weeklyTargetDays !== null ? 'weekly' : monthlyTargetWeeks !== null ? 'monthly' : null;
  const templateHadSameHabit = prevCadence !== null && prevCadence === nextCadence;
  const weeklyBonusCents = hasHabit
    ? (input.weeklyBonusCents ?? currentTemplate.weekly_bonus_cents)
    : 0;
  const streakTheme = hasHabit
    ? input.streakTheme !== undefined
      ? input.streakTheme
      : currentTemplate.streak_theme
    : null;
  const habitStartedOn = hasHabit
    ? templateHadSameHabit
      ? (currentTemplate.habit_started_on ?? input.startsOn)
      : input.startsOn
    : null;

  // Every assignment of this chore, archived or not, newest first.
  const existing = await listChoreAssignments(db, { templateId: id, includeArchived: true });
  const wanted = new Set(input.kidIds);
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE chore_templates
         SET title = ?, description = ?, value_cents = ?, max_per_period = ?, icon = ?,
             category = ?, require_note = ?, tiers_json = ?,
             weekly_target_days = ?, monthly_target_weeks = ?, weekly_bonus_cents = ?,
             streak_theme = ?, habit_started_on = ?
         WHERE id = ? AND archived = 0`,
      )
      .bind(
        input.title,
        input.description,
        input.valueCents,
        input.maxPerPeriod,
        input.icon,
        input.category ?? null,
        input.requireNote ? 1 : 0,
        serializeChoreTiers(input.tiers ?? null),
        weeklyTargetDays,
        monthlyTargetWeeks,
        weeklyBonusCents,
        streakTheme,
        habitStartedOn,
        id,
      ),
  ];

  const templateHadHabit = templateHadSameHabit;
  const kept = new Set<number>();
  for (const assignment of existing) {
    const keep = wanted.has(assignment.kidId) && !kept.has(assignment.kidId);
    if (!keep) {
      // A kid who was left out, or a duplicate row for a kid that the older screen allowed.
      if (!assignment.archived) {
        statements.push(
          db.prepare('UPDATE chore_assignments SET archived = 1 WHERE id = ?').bind(assignment.id),
        );
      }
      continue;
    }
    kept.add(assignment.kidId);
    const habitEnabled = assignmentHabitEnabled(assignment.kidId, input, hasHabit);
    const assignWeeklyBonus = assignmentWeeklyBonusCents(
      assignment.kidId,
      input,
      hasHabit,
      habitEnabled,
      weeklyBonusCents,
    );
    // Preserve start date while continuously enrolled; stamp today when freshly opted into an
    // already-active habit (prevents retroactive payouts for weeks the kid wasn't enrolled).
    let assignHabitStartedOn: string | null = null;
    if (hasHabit && habitEnabled && templateHadHabit) {
      const wasEnrolled = !assignment.archived && assignment.habitEnabled;
      assignHabitStartedOn = wasEnrolled ? assignment.habitStartedOn : input.startsOn;
    }
    statements.push(
      db
        .prepare(
          `UPDATE chore_assignments
           SET kind = ?, cadence_json = ?, ends_on = ?, due_on = ?, value_cents = ?,
               habit_enabled = ?, weekly_bonus_cents = ?, habit_started_on = ?, archived = 0
           WHERE id = ?
             AND EXISTS (SELECT 1 FROM chore_templates WHERE id = ? AND archived = 0)`,
        )
        .bind(
          input.kind,
          input.cadence ? JSON.stringify(input.cadence) : null,
          input.endsOn,
          input.dueOn,
          assignmentValueCents(assignment.kidId, input),
          habitEnabled ? 1 : 0,
          assignWeeklyBonus,
          assignHabitStartedOn,
          assignment.id,
          id,
        ),
    );
    if (scheduleChanged(assignment, input)) {
      statements.push(
        db
          .prepare(
            `DELETE FROM chore_occurrences
             WHERE assignment_id = ? AND status = 'open'
               AND NOT EXISTS (
                 SELECT 1 FROM chore_submissions s WHERE s.occurrence_id = chore_occurrences.id
               )`,
          )
          .bind(assignment.id),
      );
    }
  }

  // Kids who were not part of the chore yet; guard against duplicate active rows under concurrency
  // and against racing with archiveChore.
  for (const kidId of input.kidIds) {
    if (!kept.has(kidId)) {
      const habitEnabled = assignmentHabitEnabled(kidId, input, hasHabit);
      const assignWeeklyBonus = assignmentWeeklyBonusCents(
        kidId,
        input,
        hasHabit,
        habitEnabled,
        weeklyBonusCents,
      );
      const assignHabitStartedOn =
        hasHabit && habitEnabled && templateHadHabit ? input.startsOn : null;
      statements.push(
        db
          .prepare(
            `INSERT INTO chore_assignments
               (template_id, kid_id, kind, cadence_json, starts_on, ends_on, due_on, value_cents,
                habit_enabled, weekly_bonus_cents, habit_started_on, created_at)
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
             WHERE EXISTS (SELECT 1 FROM chore_templates WHERE id = ? AND archived = 0)
               AND NOT EXISTS (
                 SELECT 1 FROM chore_assignments
                 WHERE template_id = ? AND kid_id = ? AND archived = 0
               )`,
          )
          .bind(
            id,
            kidId,
            input.kind,
            input.cadence ? JSON.stringify(input.cadence) : null,
            input.startsOn,
            input.endsOn,
            input.dueOn,
            assignmentValueCents(kidId, input),
            habitEnabled ? 1 : 0,
            assignWeeklyBonus,
            assignHabitStartedOn,
            input.now,
            id,
            id,
            kidId,
          ),
      );
    }
  }

  const results = await db.batch(statements);
  return (results[0]?.meta.changes ?? 0) > 0;
}

/**
 * Archives a chore: the template and every assignment. Nothing is deleted, so occurrences,
 * submissions and the ledger keep their history, and the kids simply stop seeing it.
 *
 * @returns false if there is no active chore with this id.
 */
export async function archiveChore(db: D1Database, id: number): Promise<boolean> {
  const exists = (await listChoreTemplates(db)).some((t: ChoreTemplate) => t.id === id);
  if (!exists) return false;
  await db.batch([
    db.prepare('UPDATE chore_templates SET archived = 1 WHERE id = ?').bind(id),
    db.prepare('UPDATE chore_assignments SET archived = 1 WHERE template_id = ?').bind(id),
  ]);
  return true;
}
