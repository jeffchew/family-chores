// Read-only, PII-free operational diagnostics repository. Permanent.
//
// Why this exists: lets an authorized operator or remote tool inspect live chore templates,
// assignments, badges, challenges, applied migrations, and recent chore submissions without
// needing interactive `wrangler login`, `D1 > Edit` permissions, or decrypting full backups that
// contain household PII (emails, sessions, login challenges, free-text comments, or chat logs).
//
// Privacy invariant: NEVER select users.email, users.display_name, sessions, login_challenges,
// push_tokens, user_avatars, chat_logs, kid_comment, review_comment, or client_id.
import {
  parseStoredChoreTiers,
  parseStoredQualifyingTiers,
  type ChoreTier,
} from '../domain/choreTiers';

const TEMPLATE_LIMIT = 200;
const ASSIGNMENT_LIMIT = 500;
const BADGE_LIMIT = 200;
const CLAIM_LIMIT = 500;
const CHALLENGE_LIMIT = 200;
const SUBMISSION_LIMIT = 500;

export interface DiagnosticsSnapshot {
  generatedAt: number;
  since: string;
  schemaPhase: string | null;
  migrations: { id: number; name: string; appliedAt: string }[];
  users: { id: number; role: string; active: boolean }[];
  choreTemplates: {
    id: number;
    title: string;
    valueCents: number;
    maxPerPeriod: number;
    category: string | null;
    requireNote: boolean;
    tiers: ChoreTier[] | null;
    weeklyTargetDays: number | null;
    monthlyTargetWeeks: number | null;
    weeklyBonusCents: number;
    streakTheme: string | null;
    habitStartedOn: string | null;
    archived: boolean;
    createdAt: number;
  }[];
  choreAssignments: {
    id: number;
    templateId: number;
    kidId: number;
    kind: string;
    cadenceJson: string | null;
    startsOn: string;
    endsOn: string | null;
    dueOn: string | null;
    valueCents: number | null;
    habitEnabled: boolean;
    weeklyBonusCents: number | null;
    archived: boolean;
  }[];
  choreBadges: {
    id: number;
    templateId: number;
    title: string;
    seasonLabel: string;
    metric: string;
    threshold: number;
    bonusCents: number;
    qualifyingTiers: string[] | null;
    startsOn: string;
    endsOn: string | null;
    archived: boolean;
    createdAt: number;
  }[];
  choreBadgeClaims: {
    id: number;
    kidId: number;
    badgeId: number;
    bonusCents: number;
    claimedAt: number;
  }[];
  countdownChallenges: {
    id: number;
    title: string;
    startsOn: string;
    endsOn: string;
    targetCount: number;
    bonusCents: number;
    archived: boolean;
    choreIds: number[];
  }[];
  countdownChallengeClaims: {
    id: number;
    kidId: number;
    challengeId: number;
    completedCount: number;
    bonusCents: number;
    claimedAt: number;
  }[];
  submissions: {
    submissionId: number;
    occurrenceId: number;
    assignmentId: number;
    templateId: number;
    kidId: number;
    periodKey: string;
    dueOn: string | null;
    seq: number;
    status: string;
    tierLabel: string | null;
    requestedValueCents: number | null;
    centsAwarded: number | null;
    submittedAt: number;
    reviewedAt: number | null;
    withdrawnAt: number | null;
  }[];
}

interface MetaRow {
  value: string;
}

interface MigrationRow {
  id: number;
  name: string;
  applied_at: string;
}

interface UserRow {
  id: number;
  role: string;
  active: number;
}

interface TemplateRow {
  id: number;
  title: string;
  value_cents: number;
  max_per_period: number;
  category: string | null;
  require_note: number;
  tiers_json: string | null;
  weekly_target_days: number | null;
  monthly_target_weeks: number | null;
  weekly_bonus_cents: number;
  streak_theme: string | null;
  habit_started_on: string | null;
  archived: number;
  created_at: number;
}

interface AssignmentRow {
  id: number;
  template_id: number;
  kid_id: number;
  kind: string;
  cadence_json: string | null;
  starts_on: string;
  ends_on: string | null;
  due_on: string | null;
  value_cents: number | null;
  habit_enabled: number;
  weekly_bonus_cents: number | null;
  archived: number;
}

interface BadgeRow {
  id: number;
  template_id: number;
  title: string;
  season_label: string;
  metric: string;
  threshold: number;
  bonus_cents: number;
  qualifying_tiers_json: string | null;
  starts_on: string;
  ends_on: string | null;
  archived: number;
  created_at: number;
}

interface BadgeClaimRow {
  id: number;
  kid_id: number;
  badge_id: number;
  bonus_cents: number;
  claimed_at: number;
}

interface ChallengeRow {
  id: number;
  title: string;
  starts_on: string;
  ends_on: string;
  target_count: number;
  bonus_cents: number;
  archived: number;
}

interface ChallengeChoreRow {
  challenge_id: number;
  template_id: number;
}

interface ChallengeClaimRow {
  id: number;
  kid_id: number;
  challenge_id: number;
  completed_count: number;
  bonus_cents: number;
  claimed_at: number;
}

interface SubmissionRow {
  submission_id: number;
  occurrence_id: number;
  assignment_id: number;
  template_id: number;
  kid_id: number;
  period_key: string;
  due_on: string | null;
  seq: number;
  status: string;
  tier_label: string | null;
  requested_value_cents: number | null;
  cents_awarded: number | null;
  submitted_at: number;
  reviewed_at: number | null;
  withdrawn_at: number | null;
}

/**
 * Reads a bounded, PII-free operational snapshot in a single D1 batch.
 * `sinceEpoch` is a UTC epoch-seconds floor for recent chore_submissions.
 */
export async function getDiagnosticsSnapshot(
  db: D1Database,
  params: { since: string; sinceEpoch: number; now: number },
): Promise<DiagnosticsSnapshot> {
  const [
    metaRes,
    migrationsRes,
    usersRes,
    templatesRes,
    assignmentsRes,
    badgesRes,
    badgeClaimsRes,
    challengesRes,
    challengeChoresRes,
    challengeClaimsRes,
    submissionsRes,
  ] = await db.batch([
    db.prepare("SELECT value FROM app_meta WHERE key = 'schema_phase'"),
    db.prepare(
      `SELECT id, name, applied_at
       FROM d1_migrations
       ORDER BY id ASC
       LIMIT ${TEMPLATE_LIMIT}`,
    ),
    db.prepare(
      `SELECT id, role, active
       FROM users
       ORDER BY id ASC
       LIMIT 50`,
    ),
    db.prepare(
      `SELECT id, title, value_cents, max_per_period, category, require_note, tiers_json,
              weekly_target_days, monthly_target_weeks, weekly_bonus_cents, streak_theme,
              habit_started_on, archived, created_at
       FROM chore_templates
       ORDER BY id ASC
       LIMIT ${TEMPLATE_LIMIT}`,
    ),
    db.prepare(
      `SELECT id, template_id, kid_id, kind, cadence_json, starts_on, ends_on, due_on,
              value_cents, habit_enabled, weekly_bonus_cents, archived
       FROM chore_assignments
       ORDER BY id ASC
       LIMIT ${ASSIGNMENT_LIMIT}`,
    ),
    db.prepare(
      `SELECT id, template_id, title, season_label, metric, threshold, bonus_cents,
              qualifying_tiers_json, starts_on, ends_on, archived, created_at
       FROM chore_badges
       ORDER BY id ASC
       LIMIT ${BADGE_LIMIT}`,
    ),
    db.prepare(
      `SELECT id, kid_id, badge_id, bonus_cents, claimed_at
       FROM chore_badge_claims
       ORDER BY id ASC
       LIMIT ${CLAIM_LIMIT}`,
    ),
    db.prepare(
      `SELECT id, title, starts_on, ends_on, target_count, bonus_cents, archived
       FROM countdown_challenges
       ORDER BY id ASC
       LIMIT ${CHALLENGE_LIMIT}`,
    ),
    db.prepare(
      `SELECT challenge_id, template_id
       FROM countdown_challenge_chores
       ORDER BY challenge_id ASC, template_id ASC
       LIMIT ${ASSIGNMENT_LIMIT}`,
    ),
    db.prepare(
      `SELECT id, kid_id, challenge_id, completed_count, bonus_cents, claimed_at
       FROM countdown_challenge_claims
       ORDER BY id ASC
       LIMIT ${CLAIM_LIMIT}`,
    ),
    db
      .prepare(
        `SELECT s.id AS submission_id, s.occurrence_id, o.assignment_id, a.template_id, s.kid_id,
                o.period_key, o.due_on, s.seq, s.status, s.tier_label, s.requested_value_cents,
                s.cents_awarded, s.submitted_at, s.reviewed_at, s.withdrawn_at
         FROM chore_submissions s
         JOIN chore_occurrences o ON o.id = s.occurrence_id
         JOIN chore_assignments a ON a.id = o.assignment_id
         WHERE s.submitted_at >= ?
         ORDER BY s.submitted_at DESC, s.id DESC
         LIMIT ${SUBMISSION_LIMIT}`,
      )
      .bind(params.sinceEpoch),
  ]);

  const schemaPhase = ((metaRes?.results?.[0] ?? null) as MetaRow | null)?.value ?? null;
  const migrations = ((migrationsRes?.results ?? []) as MigrationRow[]).map((m) => ({
    id: m.id,
    name: m.name,
    appliedAt: m.applied_at,
  }));
  const users = ((usersRes?.results ?? []) as UserRow[]).map((u) => ({
    id: u.id,
    role: u.role,
    active: u.active === 1,
  }));
  const choreTemplates = ((templatesRes?.results ?? []) as TemplateRow[]).map((t) => ({
    id: t.id,
    title: t.title,
    valueCents: t.value_cents,
    maxPerPeriod: t.max_per_period,
    category: t.category,
    requireNote: t.require_note === 1,
    tiers: parseStoredChoreTiers(t.tiers_json),
    weeklyTargetDays: t.weekly_target_days,
    monthlyTargetWeeks: t.monthly_target_weeks,
    weeklyBonusCents: t.weekly_bonus_cents,
    streakTheme: t.streak_theme,
    habitStartedOn: t.habit_started_on,
    archived: t.archived === 1,
    createdAt: t.created_at,
  }));
  const choreAssignments = ((assignmentsRes?.results ?? []) as AssignmentRow[]).map((a) => ({
    id: a.id,
    templateId: a.template_id,
    kidId: a.kid_id,
    kind: a.kind,
    cadenceJson: a.cadence_json,
    startsOn: a.starts_on,
    endsOn: a.ends_on,
    dueOn: a.due_on,
    valueCents: a.value_cents,
    habitEnabled: a.habit_enabled === 1,
    weeklyBonusCents: a.weekly_bonus_cents,
    archived: a.archived === 1,
  }));
  const choreBadges = ((badgesRes?.results ?? []) as BadgeRow[]).map((b) => ({
    id: b.id,
    templateId: b.template_id,
    title: b.title,
    seasonLabel: b.season_label,
    metric: b.metric,
    threshold: b.threshold,
    bonusCents: b.bonus_cents,
    qualifyingTiers: parseStoredQualifyingTiers(b.qualifying_tiers_json),
    startsOn: b.starts_on,
    endsOn: b.ends_on,
    archived: b.archived === 1,
    createdAt: b.created_at,
  }));
  const choreBadgeClaims = ((badgeClaimsRes?.results ?? []) as BadgeClaimRow[]).map((c) => ({
    id: c.id,
    kidId: c.kid_id,
    badgeId: c.badge_id,
    bonusCents: c.bonus_cents,
    claimedAt: c.claimed_at,
  }));

  const choresByChallenge = new Map<number, number[]>();
  for (const link of (challengeChoresRes?.results ?? []) as ChallengeChoreRow[]) {
    const list = choresByChallenge.get(link.challenge_id) ?? [];
    list.push(link.template_id);
    choresByChallenge.set(link.challenge_id, list);
  }

  const countdownChallenges = ((challengesRes?.results ?? []) as ChallengeRow[]).map((ch) => ({
    id: ch.id,
    title: ch.title,
    startsOn: ch.starts_on,
    endsOn: ch.ends_on,
    targetCount: ch.target_count,
    bonusCents: ch.bonus_cents,
    archived: ch.archived === 1,
    choreIds: choresByChallenge.get(ch.id) ?? [],
  }));
  const countdownChallengeClaims = ((challengeClaimsRes?.results ?? []) as ChallengeClaimRow[]).map(
    (c) => ({
      id: c.id,
      kidId: c.kid_id,
      challengeId: c.challenge_id,
      completedCount: c.completed_count,
      bonusCents: c.bonus_cents,
      claimedAt: c.claimed_at,
    }),
  );
  const submissions = ((submissionsRes?.results ?? []) as SubmissionRow[]).map((s) => ({
    submissionId: s.submission_id,
    occurrenceId: s.occurrence_id,
    assignmentId: s.assignment_id,
    templateId: s.template_id,
    kidId: s.kid_id,
    periodKey: s.period_key,
    dueOn: s.due_on,
    seq: s.seq,
    status: s.status,
    tierLabel: s.tier_label,
    requestedValueCents: s.requested_value_cents,
    centsAwarded: s.cents_awarded,
    submittedAt: s.submitted_at,
    reviewedAt: s.reviewed_at,
    withdrawnAt: s.withdrawn_at,
  }));

  return {
    generatedAt: params.now,
    since: params.since,
    schemaPhase,
    migrations,
    users,
    choreTemplates,
    choreAssignments,
    choreBadges,
    choreBadgeClaims,
    countdownChallenges,
    countdownChallengeClaims,
    submissions,
  };
}
