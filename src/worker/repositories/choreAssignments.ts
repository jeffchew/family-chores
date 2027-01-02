// Repository for the chore_assignments table (migrations/0003_chores.sql). Permanent.
//
// Why a repository: ADR 0003 requires all SQL to live in src/worker/repositories, so routes
// never touch the database directly. An ESLint rule enforces this.
import { parseCadence, type Cadence } from '../domain/recurrence';

// An assignment as the parent chore builder sees it, with the template title and kid name
// joined in so the screen needs no second request.
export interface ChoreAssignment {
  id: number;
  templateId: number;
  templateTitle: string;
  kidId: number;
  kidName: string;
  kind: 'recurring' | 'adhoc';
  // Null for an ad-hoc chore.
  cadence: Cadence | null;
  startsOn: string;
  endsOn: string | null;
  dueOn: string | null;
  // Optional per-kid payout override in cents, or null to inherit the template's valueCents.
  valueCents: number | null;
  // Whether this kid participates in the template's weekly habit goal (ADR 0036).
  habitEnabled: boolean;
  // Optional per-kid weekly habit bonus override in cents, or null to inherit the template's.
  weeklyBonusCents: number | null;
  // Optional per-kid habit start date (YYYY-MM-DD), or null to inherit the template's.
  habitStartedOn: string | null;
  archived: boolean;
}

// Raw column names as stored in the database (snake_case).
interface AssignmentRow {
  id: number;
  template_id: number;
  template_title: string;
  kid_id: number;
  kid_name: string;
  kind: 'recurring' | 'adhoc';
  cadence_json: string | null;
  starts_on: string;
  ends_on: string | null;
  due_on: string | null;
  value_cents: number | null;
  habit_enabled: number;
  weekly_bonus_cents: number | null;
  habit_started_on: string | null;
  archived: number;
}

// The fields needed to create one assignment (one kid). "Both kids" is two of these.
export interface NewChoreAssignment {
  templateId: number;
  kidId: number;
  kind: 'recurring' | 'adhoc';
  cadence: Cadence | null;
  startsOn: string;
  endsOn: string | null;
  dueOn: string | null;
  valueCents?: number | null;
  now: number;
}

// Reads the stored cadence back. The app only ever writes valid JSON, so a parse failure means
// the row was edited by hand. It is shown as "no cadence" rather than breaking the whole list.
function readCadence(json: string | null): Cadence | null {
  if (json === null) return null;
  try {
    return parseCadence(JSON.parse(json));
  } catch {
    return null;
  }
}

// Maps a database row to the API shape.
function toAssignment(row: AssignmentRow): ChoreAssignment {
  return {
    id: row.id,
    templateId: row.template_id,
    templateTitle: row.template_title,
    kidId: row.kid_id,
    kidName: row.kid_name,
    kind: row.kind,
    cadence: readCadence(row.cadence_json),
    startsOn: row.starts_on,
    endsOn: row.ends_on,
    dueOn: row.due_on,
    valueCents: row.value_cents,
    habitEnabled: row.habit_enabled !== 0,
    weeklyBonusCents: row.weekly_bonus_cents,
    habitStartedOn: row.habit_started_on,
    archived: row.archived === 1,
  };
}

// Shared SELECT so list and get cannot drift apart.
const SELECT = `
  SELECT a.id, a.template_id, t.title AS template_title, a.kid_id, u.display_name AS kid_name,
         a.kind, a.cadence_json, a.starts_on, a.ends_on, a.due_on, a.value_cents,
         a.habit_enabled, a.weekly_bonus_cents, a.habit_started_on, a.archived
  FROM chore_assignments a
  JOIN chore_templates t ON t.id = a.template_id
  JOIN users u ON u.id = a.kid_id`;

// A household has a few dozen assignments at most. The cap only stops a runaway response.
const LIST_LIMIT = 500;

/**
 * Lists assignments for the chore builder, newest first.
 *
 * @param opts.kidId           Only this kid's assignments. Omit for everyone's.
 * @param opts.templateId      Only this chore's assignments. Omit for every chore's. The chore
 *                             editor uses it to find the rows it must update.
 * @param opts.includeArchived true also returns archived assignments.
 */
export async function listChoreAssignments(
  db: D1Database,
  opts: { kidId?: number; templateId?: number; includeArchived?: boolean } = {},
): Promise<ChoreAssignment[]> {
  const clauses: string[] = [];
  const binds: (number | string)[] = [];
  if (opts.kidId !== undefined) {
    clauses.push('a.kid_id = ?');
    binds.push(opts.kidId);
  }
  if (opts.templateId !== undefined) {
    clauses.push('a.template_id = ?');
    binds.push(opts.templateId);
  }
  if (!opts.includeArchived) {
    clauses.push('a.archived = 0');
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const { results } = await db
    .prepare(`${SELECT} ${where} ORDER BY a.id DESC LIMIT ${LIST_LIMIT}`)
    .bind(...binds)
    .all<AssignmentRow>();
  return results.map(toAssignment);
}

/** Minimal assignment fields needed by `refreshKidOccurrences` (avoids joining templates/users). */
export interface RefreshAssignment {
  id: number;
  kind: 'recurring' | 'adhoc';
  cadence: Cadence | null;
  startsOn: string;
  endsOn: string | null;
  dueOn: string | null;
}

/** Lists active assignments for one kid via `chore_assignments_kid (kid_id, archived)` with no joins. */
export async function listActiveKidAssignmentsForRefresh(
  db: D1Database,
  kidId: number,
): Promise<RefreshAssignment[]> {
  const { results } = await db
    .prepare(
      `SELECT id, kind, cadence_json, starts_on, ends_on, due_on
       FROM chore_assignments
       WHERE kid_id = ? AND archived = 0
       ORDER BY id DESC
       LIMIT ${LIST_LIMIT}`,
    )
    .bind(kidId)
    .all<{
      id: number;
      kind: 'recurring' | 'adhoc';
      cadence_json: string | null;
      starts_on: string;
      ends_on: string | null;
      due_on: string | null;
    }>();
  return results.map((row) => ({
    id: row.id,
    kind: row.kind,
    cadence: readCadence(row.cadence_json),
    startsOn: row.starts_on,
    endsOn: row.ends_on,
    dueOn: row.due_on,
  }));
}

/** Finds one assignment by id, archived or not. Null if there is no such assignment. */
export async function getChoreAssignment(
  db: D1Database,
  id: number,
): Promise<ChoreAssignment | null> {
  const row = await db.prepare(`${SELECT} WHERE a.id = ?`).bind(id).first<AssignmentRow>();
  return row ? toAssignment(row) : null;
}

/**
 * Creates one assignment per entry in a single batch, so "both kids" either creates both rows
 * or neither. Why a batch: it is atomic and counts as one D1 query (Workers Free allows 50).
 *
 * @returns The new ids, in the same order as the input.
 */
export async function createChoreAssignments(
  db: D1Database,
  assignments: NewChoreAssignment[],
): Promise<number[]> {
  const statements = assignments.map((a) =>
    db
      .prepare(
        `INSERT INTO chore_assignments
           (template_id, kid_id, kind, cadence_json, starts_on, ends_on, due_on, value_cents, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        a.templateId,
        a.kidId,
        a.kind,
        a.cadence ? JSON.stringify(a.cadence) : null,
        a.startsOn,
        a.endsOn,
        a.dueOn,
        a.valueCents ?? null,
        a.now,
      ),
  );
  const results = await db.batch(statements);
  return results.map((r) => r.meta.last_row_id);
}

/**
 * Archives or restores an assignment. It is never deleted: its occurrences and submissions are
 * history. An archived assignment simply stops producing new occurrences.
 *
 * @returns true if the assignment exists.
 */
export async function setChoreAssignmentArchived(
  db: D1Database,
  id: number,
  archived: boolean,
): Promise<boolean> {
  const result = await db
    .prepare('UPDATE chore_assignments SET archived = ? WHERE id = ?')
    .bind(archived ? 1 : 0, id)
    .run();
  return result.meta.changes > 0;
}
