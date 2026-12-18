// Schema tests for the chore tables (migration 0003). Permanent. Run by `npm test`.
//
// Why: the constraints are the last line of defence if application code has a bug. These tests
// prove the database itself refuses a recurring chore with no cadence, a second occurrence for
// the same period (which is what makes generation idempotent), a retried submission, and so on.
// Raw SQL is allowed here: the repository-only rule (ADR 0003) applies to src/, not tests/.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';

// Each test file gets a fresh database, but tests inside a file share it. A unique email per call
// keeps the users from colliding.
let counter = 0;

/** Inserts a kid and returns their id. */
async function insertKid(): Promise<number> {
  counter += 1;
  const res = await env.DB.prepare(
    "INSERT INTO users (role, display_name, email, created_at) VALUES ('kid', 'Kid', ?, 1)",
  )
    .bind(`kid${counter}@example.test`)
    .run();
  return res.meta.last_row_id;
}

/** Inserts a template and returns its id. */
async function insertTemplate(valueCents = 50, maxPerPeriod = 1): Promise<number> {
  const res = await env.DB.prepare(
    'INSERT INTO chore_templates (title, value_cents, max_per_period, created_at) VALUES (?, ?, ?, 1)',
  )
    .bind('Take out trash', valueCents, maxPerPeriod)
    .run();
  return res.meta.last_row_id;
}

/** Inserts an assignment. Defaults describe a valid daily recurring chore. */
function insertAssignment(
  templateId: number,
  kidId: number,
  kind = 'recurring',
  cadenceJson: string | null = '{"type":"daily"}',
) {
  return env.DB.prepare(
    `INSERT INTO chore_assignments (template_id, kid_id, kind, cadence_json, starts_on, created_at)
     VALUES (?, ?, ?, ?, '2026-11-24', 1)`,
  )
    .bind(templateId, kidId, kind, cadenceJson)
    .run();
}

/** Inserts an occurrence and returns its statement result. */
function insertOccurrence(assignmentId: number, kidId: number, periodKey: string) {
  return env.DB.prepare(
    `INSERT INTO chore_occurrences (assignment_id, kid_id, period_key, due_on, created_at)
     VALUES (?, ?, ?, '2026-11-24', 1)`,
  )
    .bind(assignmentId, kidId, periodKey)
    .run();
}

/** Inserts a submission and returns its statement result. */
function insertSubmission(occurrenceId: number, kidId: number, seq: number, clientId: string) {
  return env.DB.prepare(
    `INSERT INTO chore_submissions (occurrence_id, kid_id, seq, client_id, submitted_at)
     VALUES (?, ?, ?, ?, 1)`,
  )
    .bind(occurrenceId, kidId, seq, clientId)
    .run();
}

describe('chore_templates table', () => {
  it('rejects a negative value', async () => {
    await expect(insertTemplate(-1)).rejects.toThrow();
  });

  it('allows an unpaid chore', async () => {
    await expect(insertTemplate(0)).resolves.toBeTypeOf('number');
  });

  it('rejects a cap below 1, which would make the chore impossible to do', async () => {
    await expect(insertTemplate(50, 0)).rejects.toThrow();
  });

  it('defaults to a cap of 1 and not archived', async () => {
    const id = await insertTemplate();
    const row = await env.DB.prepare(
      'SELECT max_per_period, archived FROM chore_templates WHERE id = ?',
    )
      .bind(id)
      .first<{ max_per_period: number; archived: number }>();
    expect(row).toEqual({ max_per_period: 1, archived: 0 });
  });

  it('has an optional icon that starts empty (migration 0004)', async () => {
    const id = await insertTemplate();
    const row = await env.DB.prepare('SELECT icon FROM chore_templates WHERE id = ?')
      .bind(id)
      .first<{ icon: string | null }>();
    expect(row).toEqual({ icon: null });
  });
});

describe('users.shop_open (migration 0006)', () => {
  it('defaults to open, so a new kid has a working shop', async () => {
    const id = await insertKid();
    const row = await env.DB.prepare('SELECT shop_open FROM users WHERE id = ?')
      .bind(id)
      .first<{ shop_open: number }>();
    expect(row).toEqual({ shop_open: 1 });
  });

  it('refuses a value other than 0 or 1', async () => {
    const id = await insertKid();
    await expect(
      env.DB.prepare('UPDATE users SET shop_open = 2 WHERE id = ?').bind(id).run(),
    ).rejects.toThrow();
  });
});

describe('chore_assignments table', () => {
  let templateId: number;
  let kidId: number;

  beforeEach(async () => {
    templateId = await insertTemplate();
    kidId = await insertKid();
  });

  it('accepts a recurring chore with a cadence', async () => {
    const res = await insertAssignment(templateId, kidId);
    expect(res.success).toBe(true);
  });

  it('accepts an ad-hoc chore with no cadence', async () => {
    const res = await insertAssignment(templateId, kidId, 'adhoc', null);
    expect(res.success).toBe(true);
  });

  it('rejects a recurring chore with no cadence', async () => {
    await expect(insertAssignment(templateId, kidId, 'recurring', null)).rejects.toThrow();
  });

  it('rejects an ad-hoc chore that has a cadence', async () => {
    await expect(
      insertAssignment(templateId, kidId, 'adhoc', '{"type":"daily"}'),
    ).rejects.toThrow();
  });

  it('rejects an unknown kind', async () => {
    await expect(insertAssignment(templateId, kidId, 'sometimes')).rejects.toThrow();
  });

  it('rejects an assignment for a template or kid that does not exist', async () => {
    await expect(insertAssignment(999_999, kidId)).rejects.toThrow();
    await expect(insertAssignment(templateId, 999_999)).rejects.toThrow();
  });

  it('defaults value_cents to NULL, allows 0 or positive, and rejects negative (migration 0026)', async () => {
    const id = (await insertAssignment(templateId, kidId)).meta.last_row_id;
    const initial = await env.DB.prepare('SELECT value_cents FROM chore_assignments WHERE id = ?')
      .bind(id)
      .first<{ value_cents: number | null }>();
    expect(initial).toEqual({ value_cents: null });

    await expect(
      env.DB.prepare('UPDATE chore_assignments SET value_cents = 0 WHERE id = ?').bind(id).run(),
    ).resolves.toBeDefined();
    await expect(
      env.DB.prepare('UPDATE chore_assignments SET value_cents = 150 WHERE id = ?').bind(id).run(),
    ).resolves.toBeDefined();
    await expect(
      env.DB.prepare('UPDATE chore_assignments SET value_cents = -1 WHERE id = ?').bind(id).run(),
    ).rejects.toThrow();
  });
});

describe('chore_occurrences table', () => {
  let assignmentId: number;
  let kidId: number;

  beforeEach(async () => {
    kidId = await insertKid();
    assignmentId = (await insertAssignment(await insertTemplate(), kidId)).meta.last_row_id;
  });

  it('starts open', async () => {
    const id = (await insertOccurrence(assignmentId, kidId, '2026-11-24')).meta.last_row_id;
    const row = await env.DB.prepare('SELECT status FROM chore_occurrences WHERE id = ?')
      .bind(id)
      .first<{ status: string }>();
    expect(row?.status).toBe('open');
  });

  it('refuses a second occurrence for the same period, which makes generation idempotent', async () => {
    await insertOccurrence(assignmentId, kidId, '2026-11-24');
    await expect(insertOccurrence(assignmentId, kidId, '2026-11-24')).rejects.toThrow();
  });

  it('lets INSERT OR IGNORE repeat safely and leaves exactly one row', async () => {
    const sql = `INSERT OR IGNORE INTO chore_occurrences
                   (assignment_id, kid_id, period_key, due_on, created_at)
                 VALUES (?, ?, '2026-11-24', '2026-11-24', 1)`;
    await env.DB.prepare(sql).bind(assignmentId, kidId).run();
    await env.DB.prepare(sql).bind(assignmentId, kidId).run();
    const row = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM chore_occurrences WHERE assignment_id = ?',
    )
      .bind(assignmentId)
      .first<{ n: number }>();
    expect(row?.n).toBe(1);
  });

  it('allows different periods and different assignments to share a key', async () => {
    await insertOccurrence(assignmentId, kidId, '2026-11-24');
    await expect(insertOccurrence(assignmentId, kidId, '2026-11-25')).resolves.toBeDefined();
    const other = (await insertAssignment(await insertTemplate(), kidId)).meta.last_row_id;
    await expect(insertOccurrence(other, kidId, '2026-11-24')).resolves.toBeDefined();
  });

  it('rejects an unknown status', async () => {
    await expect(
      env.DB.prepare(
        `INSERT INTO chore_occurrences (assignment_id, kid_id, period_key, status, created_at)
         VALUES (?, ?, 'x', 'late', 1)`,
      )
        .bind(assignmentId, kidId)
        .run(),
    ).rejects.toThrow();
  });
});

describe('chore_submissions table', () => {
  let occurrenceId: number;
  let kidId: number;
  // client_id is globally unique, and tests in this file share one database, so each test gets
  // its own prefix. Without it, a fixed id would collide with the previous test's row.
  let cid: (suffix: string) => string;

  beforeEach(async () => {
    counter += 1;
    const run = counter;
    cid = (suffix) => `client-${run}-${suffix}`;
    kidId = await insertKid();
    const assignmentId = (await insertAssignment(await insertTemplate(), kidId)).meta.last_row_id;
    occurrenceId = (await insertOccurrence(assignmentId, kidId, '2026-11-24')).meta.last_row_id;
  });

  it('starts pending', async () => {
    const id = (await insertSubmission(occurrenceId, kidId, 1, cid('a'))).meta.last_row_id;
    const row = await env.DB.prepare('SELECT status FROM chore_submissions WHERE id = ?')
      .bind(id)
      .first<{ status: string }>();
    expect(row?.status).toBe('pending');
  });

  it('refuses a repeated client id, so a retried offline submission is applied once', async () => {
    await insertSubmission(occurrenceId, kidId, 1, cid('a'));
    await expect(insertSubmission(occurrenceId, kidId, 2, cid('a'))).rejects.toThrow();
  });

  it('refuses a repeated sequence number within one occurrence', async () => {
    await insertSubmission(occurrenceId, kidId, 1, cid('a'));
    await expect(insertSubmission(occurrenceId, kidId, 1, cid('b'))).rejects.toThrow();
  });

  it('rejects a sequence number below 1', async () => {
    await expect(insertSubmission(occurrenceId, kidId, 0, cid('a'))).rejects.toThrow();
  });

  it('rejects an unknown status', async () => {
    await expect(
      env.DB.prepare(
        `INSERT INTO chore_submissions (occurrence_id, kid_id, seq, client_id, submitted_at, status)
         VALUES (?, ?, 1, cid('a'), 1, 'maybe')`,
      )
        .bind(occurrenceId, kidId)
        .run(),
    ).rejects.toThrow();
  });
});
