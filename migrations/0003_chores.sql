-- Additive only (ADR 0004). Phase 3: chore templates, assignments, occurrences and submissions.
-- Design: docs/architecture.md section 3 (data model, invariants, indexes) and section 5
-- (recurrence). Rules: docs/spec.md sections 5.2 to 5.5.
-- All timestamps are UTC epoch seconds. All money is integer cents. Calendar dates (starts_on,
-- due_on) are local America/New_York days written as YYYY-MM-DD text.

-- chore_templates: a reusable definition ("Take out trash, 50 cents, up to 5 a day"). Assigning
-- a template to a kid creates an assignment, so editing a template later never rewrites history.
-- A template is archived, never deleted, so old submissions can still show its title.
CREATE TABLE chore_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL CHECK (length(title) > 0),
  description TEXT NOT NULL DEFAULT '',
  -- Paid for each approved completion (spec 5.4). Zero is allowed for an unpaid chore.
  value_cents INTEGER NOT NULL CHECK (value_cents >= 0),
  -- Cap per kid per period (spec 5.4). At least 1, otherwise the chore could never be done.
  max_per_period INTEGER NOT NULL DEFAULT 1 CHECK (max_per_period >= 1),
  -- 1 hides the template from new assignments. Existing assignments and history are kept.
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  created_at INTEGER NOT NULL
);

-- chore_assignments: which template, which kid, and when (spec 5.3). "Both kids" is two rows,
-- one per kid, so each kid's schedule and counters are fully independent.
CREATE TABLE chore_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id INTEGER NOT NULL REFERENCES chore_templates (id),
  kid_id INTEGER NOT NULL REFERENCES users (id),
  -- 'recurring' repeats on a cadence. 'adhoc' is a one-off.
  kind TEXT NOT NULL CHECK (kind IN ('recurring', 'adhoc')),
  -- JSON such as {"type":"weekdays","days":[1,3]}. Parsed and validated by the app against
  -- the Cadence type in src/worker/recurrence.ts. NULL for ad-hoc chores.
  cadence_json TEXT,
  -- First local day the assignment is active. For an ad-hoc chore this is the day it was set.
  starts_on TEXT NOT NULL,
  -- Last local day a recurring assignment is active. NULL means no end.
  ends_on TEXT,
  -- Optional due date for an ad-hoc chore. It is shown to the kid but never expires the chore.
  due_on TEXT,
  -- 1 stops new occurrences. Existing occurrences and history are kept.
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  created_at INTEGER NOT NULL,
  -- The database refuses a recurring chore with no cadence, or an ad-hoc chore with one, so a
  -- bug in the app cannot create an assignment the recurrence engine cannot interpret.
  CHECK (
    (kind = 'recurring' AND cadence_json IS NOT NULL)
    OR (kind = 'adhoc' AND cadence_json IS NULL)
  )
);

-- All of a kid's active assignments, used by the generator when a chore list is read.
CREATE INDEX chore_assignments_kid ON chore_assignments (kid_id, archived);

-- chore_occurrences: one dated instance of an assignment, or the single instance of an ad-hoc
-- one (spec 5.3). Created lazily the first time a kid's chores are read, so no cron is needed.
CREATE TABLE chore_occurrences (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assignment_id INTEGER NOT NULL REFERENCES chore_assignments (id),
  -- Copied from the assignment on purpose. Every kid-facing query filters on kid_id directly
  -- (ADR 0003), and the dashboard index below needs it in the same table.
  kid_id INTEGER NOT NULL REFERENCES users (id),
  -- Deterministic key such as 2026-11-24, 2026-W48, 2026-11 or adhoc. Together with
  -- assignment_id it is unique, which is what makes generation idempotent: inserting the same
  -- period twice is a harmless no-op (architecture section 5).
  period_key TEXT NOT NULL,
  -- Last local day of the period. The occurrence expires after it. NULL for an ad-hoc chore
  -- with no due date.
  due_on TEXT,
  -- open: can be done. done: fully completed. expired: the period ended with nothing pending.
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'expired', 'done')),
  created_at INTEGER NOT NULL,
  UNIQUE (assignment_id, period_key)
);

-- Kid dashboard: this kid's chores for today and this week (architecture section 3.2).
CREATE INDEX chore_occurrences_kid_due ON chore_occurrences (kid_id, due_on);

-- chore_submissions: every "I did it" attempt, kept forever (spec 5.5). Phase 3 creates the table
-- so the cap rules can be tested now. The routes that write to it arrive in Phase 4.
CREATE TABLE chore_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  occurrence_id INTEGER NOT NULL REFERENCES chore_occurrences (id),
  -- Copied from the occurrence for the same reason as above: kid-scoped queries and the
  -- kid history index.
  kid_id INTEGER NOT NULL REFERENCES users (id),
  -- 1, 2, 3 ... within the occurrence. A rejected attempt keeps its number, so history reads in
  -- order and a resubmission gets the next number.
  seq INTEGER NOT NULL CHECK (seq >= 1),
  -- Generated by the app on the kid's device, so a queued offline submission that is retried
  -- is applied only once (spec section 6).
  client_id TEXT NOT NULL UNIQUE,
  -- Server receive time. This is the authoritative time (spec section 6).
  submitted_at INTEGER NOT NULL,
  -- What the kid's device said the time was. Informational only.
  device_submitted_at INTEGER,
  kid_comment TEXT,
  -- pending and approved use a cap slot. rejected frees it (spec 5.4).
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by INTEGER REFERENCES users (id),
  reviewed_at INTEGER,
  review_comment TEXT,
  -- The value paid, copied at approval time so a later template edit cannot change history.
  cents_awarded INTEGER,
  UNIQUE (occurrence_id, seq)
);

-- Parent approval queue: oldest pending first (architecture section 3.2).
CREATE INDEX chore_submissions_status_submitted ON chore_submissions (status, submitted_at);

-- Kid history: this kid's submissions, newest first.
CREATE INDEX chore_submissions_kid_submitted ON chore_submissions (kid_id, submitted_at DESC);

-- Phase marker for /api/health.
UPDATE app_meta SET value = '3' WHERE key = 'schema_phase';
