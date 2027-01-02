// Repository for the chore_templates table (migrations/0003_chores.sql). Permanent.
//
// Why a repository: ADR 0003 requires all SQL to live in src/worker/repositories, so routes
// never touch the database directly. An ESLint rule enforces this.

import { isStreakTheme, type MonthlyTargetWeeks, type StreakTheme } from '../domain/achievements';
import { toChoreCategory, type ChoreCategory } from '../domain/categories';
import { parseStoredChoreTiers, serializeChoreTiers, type ChoreTier } from '../domain/choreTiers';

// A template as the API shows it (camelCase, archived as a real boolean).
export interface ChoreTemplate {
  id: number;
  title: string;
  description: string;
  valueCents: number;
  maxPerPeriod: number;
  // Key of a Carbon icon the web app draws (ADR 0009), or null for none.
  icon: string | null;
  // Preset chore category (ADR 0031), or null for uncategorized.
  category: ChoreCategory | null;
  // When true, kids must write a non-empty note before submitting (Issue #31).
  requireNote: boolean;
  // Optional size/effort tiers (2..5 items) replacing a single flat payout (Issue #31).
  tiers: ChoreTier[] | null;
  // Weekly streak goal (ADR 0036): 3..7 distinct approved days per Mon–Sun week, or null when off.
  weeklyTargetDays: number | null;
  // Monthly streak goal for weekly chores: 0 = every week (4-5), 3 or 4 weeks/month, or null.
  monthlyTargetWeeks: MonthlyTargetWeeks | null;
  // End-of-week or end-of-month streak cash bonus in cents (0 when off or trophy-only).
  weeklyBonusCents: number;
  // Optional streak artwork theme ('flame' | 'reading' | 'piano' | 'typing' | 'toilet' | 'sink').
  streakTheme: StreakTheme | null;
  // Local NY YYYY-MM-DD date from which streak tracking started (null when off).
  habitStartedOn: string | null;
  archived: boolean;
}

// Raw column names as stored in the database (snake_case).
interface TemplateRow {
  id: number;
  title: string;
  description: string;
  value_cents: number;
  max_per_period: number;
  icon: string | null;
  category: string | null;
  require_note: number;
  tiers_json: string | null;
  weekly_target_days: number | null;
  monthly_target_weeks: number | null;
  weekly_bonus_cents: number;
  streak_theme: string | null;
  habit_started_on: string | null;
  archived: number;
}

// Columns every query selects, so the row shape stays in one place.
const COLUMNS =
  'id, title, description, value_cents, max_per_period, icon, category, require_note, tiers_json, weekly_target_days, monthly_target_weeks, weekly_bonus_cents, streak_theme, habit_started_on, archived';

function toMonthlyTarget(value: number | null): MonthlyTargetWeeks | null {
  return value === 0 || value === 3 || value === 4 ? value : null;
}

// Maps a database row to the API shape.
function toTemplate(row: TemplateRow): ChoreTemplate {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    valueCents: row.value_cents,
    maxPerPeriod: row.max_per_period,
    icon: row.icon,
    category: toChoreCategory(row.category),
    requireNote: row.require_note === 1,
    tiers: parseStoredChoreTiers(row.tiers_json),
    weeklyTargetDays: row.weekly_target_days,
    monthlyTargetWeeks: toMonthlyTarget(row.monthly_target_weeks),
    weeklyBonusCents: row.weekly_bonus_cents ?? 0,
    streakTheme: isStreakTheme(row.streak_theme) ? row.streak_theme : null,
    habitStartedOn: row.habit_started_on,
    archived: row.archived === 1,
  };
}

// A household has only a handful of templates, so a plain cap is enough and no paging is
// needed. The cap still stops a runaway table from producing a huge response.
const LIST_LIMIT = 200;

/**
 * Lists templates for the chore builder, newest first.
 *
 * @param includeArchived false (default) hides archived templates, which is what the
 *                        "assign a chore" picker wants. true shows everything.
 */
export async function listChoreTemplates(
  db: D1Database,
  includeArchived = false,
): Promise<ChoreTemplate[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM chore_templates
       WHERE archived = 0 OR ? = 1
       ORDER BY id DESC LIMIT ${LIST_LIMIT}`,
    )
    .bind(includeArchived ? 1 : 0)
    .all<TemplateRow>();
  return results.map(toTemplate);
}

/** Finds one template by id, archived or not. Null if there is no such template. */
export async function getChoreTemplate(db: D1Database, id: number): Promise<ChoreTemplate | null> {
  const row = await db
    .prepare(`SELECT ${COLUMNS} FROM chore_templates WHERE id = ?`)
    .bind(id)
    .first<TemplateRow>();
  return row ? toTemplate(row) : null;
}

/** Adds a template. @returns The new template's id. */
export async function createChoreTemplate(
  db: D1Database,
  template: Omit<
    ChoreTemplate,
    | 'id'
    | 'archived'
    | 'category'
    | 'requireNote'
    | 'tiers'
    | 'weeklyTargetDays'
    | 'monthlyTargetWeeks'
    | 'weeklyBonusCents'
    | 'streakTheme'
    | 'habitStartedOn'
  > & {
    category?: ChoreCategory | null;
    requireNote?: boolean;
    tiers?: ChoreTier[] | null;
    weeklyTargetDays?: number | null;
    monthlyTargetWeeks?: MonthlyTargetWeeks | null;
    weeklyBonusCents?: number;
    streakTheme?: StreakTheme | null;
    habitStartedOn?: string | null;
    now: number;
  },
): Promise<number> {
  const result = await db
    .prepare(
      `INSERT INTO chore_templates
         (title, description, value_cents, max_per_period, icon, category,
          require_note, tiers_json, weekly_target_days, monthly_target_weeks, weekly_bonus_cents,
          streak_theme, habit_started_on, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      template.title,
      template.description,
      template.valueCents,
      template.maxPerPeriod,
      template.icon,
      template.category ?? null,
      template.requireNote ? 1 : 0,
      serializeChoreTiers(template.tiers ?? null),
      template.weeklyTargetDays ?? null,
      template.monthlyTargetWeeks ?? null,
      template.weeklyBonusCents ?? 0,
      template.streakTheme ?? null,
      template.habitStartedOn ?? null,
      template.now,
    )
    .run();
  return result.meta.last_row_id;
}

/**
 * Overwrites a template's editable fields. The caller merges a partial edit into the current
 * template first, so this always writes a complete, validated set. Archiving is just
 * `archived: true`: a template is never deleted, so old submissions can still show its title.
 * Existing assignments keep working after an edit or an archive.
 *
 * @returns true if the template exists.
 */
export async function updateChoreTemplate(
  db: D1Database,
  template: ChoreTemplate,
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE chore_templates
       SET title = ?, description = ?, value_cents = ?, max_per_period = ?, icon = ?,
           category = ?, require_note = ?, tiers_json = ?, weekly_target_days = ?,
           monthly_target_weeks = ?, weekly_bonus_cents = ?, streak_theme = ?,
           habit_started_on = ?, archived = ?
       WHERE id = ?`,
    )
    .bind(
      template.title,
      template.description,
      template.valueCents,
      template.maxPerPeriod,
      template.icon,
      template.category,
      template.requireNote ? 1 : 0,
      serializeChoreTiers(template.tiers),
      template.weeklyTargetDays,
      template.monthlyTargetWeeks,
      template.weeklyBonusCents,
      template.streakTheme,
      template.habitStartedOn,
      template.archived ? 1 : 0,
      template.id,
    )
    .run();
  return result.meta.changes > 0;
}
