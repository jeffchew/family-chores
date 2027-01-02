// Parent CRUD repository for per-chore achievement badges and reusable countdown challenges
// (ADR 0036). Permanent.
import type { ChoreBadgeMetric } from '../domain/achievements';
import {
  parseStoredChoreTiers,
  parseStoredQualifyingTiers,
  serializeQualifyingTiers,
  type ChoreTier,
} from '../domain/choreTiers';

const LIST_LIMIT = 200;
export interface ChoreBadgeRecord {
  id: number;
  templateId: number;
  choreTitle: string;
  choreIcon: string | null;
  choreWeeklyTargetDays: number | null;
  choreTiers: ChoreTier[] | null;
  title: string;
  profileTitle: string;
  description: string;
  seasonLabel: string;
  metric: ChoreBadgeMetric;
  threshold: number;
  bonusCents: number;
  icon: string | null;
  qualifyingTiers: string[] | null;
  startsOn: string;
  endsOn: string | null;
  archived: boolean;
  createdAt: number;
}

export interface CountdownChallengeRecord {
  id: number;
  title: string;
  profileTitle: string;
  description: string;
  seasonLabel: string;
  startsOn: string;
  endsOn: string;
  targetCount: number;
  bonusCents: number;
  icon: string | null;
  archived: boolean;
  createdAt: number;
  choreIds: number[];
  choreTitles: string[];
}

export interface ChoreBadgeRow {
  id: number;
  template_id: number;
  chore_title: string;
  chore_icon: string | null;
  chore_weekly_target_days: number | null;
  chore_tiers_json: string | null;
  title: string;
  profile_title: string;
  description: string;
  season_label: string;
  metric: ChoreBadgeMetric;
  threshold: number;
  bonus_cents: number;
  icon: string | null;
  qualifying_tiers_json: string | null;
  starts_on: string;
  ends_on: string | null;
  archived: number;
  created_at: number;
}

export interface ChallengeRow {
  id: number;
  title: string;
  profile_title: string;
  description: string;
  season_label: string;
  starts_on: string;
  ends_on: string;
  target_count: number;
  bonus_cents: number;
  icon: string | null;
  archived: number;
  created_at: number;
}

export interface ChallengeChoreRow {
  challenge_id: number;
  template_id: number;
  title: string;
}

export function toBadgeRecord(row: ChoreBadgeRow): ChoreBadgeRecord {
  return {
    id: row.id,
    templateId: row.template_id,
    choreTitle: row.chore_title,
    choreIcon: row.chore_icon,
    choreWeeklyTargetDays: row.chore_weekly_target_days,
    choreTiers: parseStoredChoreTiers(row.chore_tiers_json),
    title: row.title,
    profileTitle: row.profile_title ?? '',
    description: row.description,
    seasonLabel: row.season_label ?? '',
    metric: row.metric,
    threshold: row.threshold,
    bonusCents: row.bonus_cents,
    icon: row.icon ?? row.chore_icon,
    qualifyingTiers: parseStoredQualifyingTiers(row.qualifying_tiers_json),
    startsOn: row.starts_on,
    endsOn: row.ends_on,
    archived: row.archived === 1,
    createdAt: row.created_at,
  };
}

/** Lists per-chore achievement badges for parents (active only by default). */
export async function listChoreBadges(
  db: D1Database,
  includeArchived = false,
): Promise<ChoreBadgeRecord[]> {
  const { results } = await db
    .prepare(
      `SELECT b.id, b.template_id, t.title AS chore_title, t.icon AS chore_icon,
              t.weekly_target_days AS chore_weekly_target_days,
              t.tiers_json AS chore_tiers_json,
              b.title, b.profile_title, b.description, b.season_label, b.metric, b.threshold, b.bonus_cents,
              b.icon, b.qualifying_tiers_json, b.starts_on, b.ends_on, b.archived, b.created_at
       FROM chore_badges b
       JOIN chore_templates t ON t.id = b.template_id
       WHERE b.archived = 0 OR ? = 1
       ORDER BY t.title ASC, b.starts_on DESC, b.metric ASC, b.threshold ASC, b.id ASC
       LIMIT ${LIST_LIMIT}`,
    )
    .bind(includeArchived ? 1 : 0)
    .all<ChoreBadgeRow>();
  return results.map(toBadgeRecord);
}

/** Finds one per-chore achievement badge by id. */
export async function getChoreBadge(
  db: D1Database,
  badgeId: number,
): Promise<ChoreBadgeRecord | null> {
  const row = await db
    .prepare(
      `SELECT b.id, b.template_id, t.title AS chore_title, t.icon AS chore_icon,
              t.weekly_target_days AS chore_weekly_target_days,
              t.tiers_json AS chore_tiers_json,
              b.title, b.profile_title, b.description, b.season_label, b.metric, b.threshold, b.bonus_cents,
              b.icon, b.qualifying_tiers_json, b.starts_on, b.ends_on, b.archived, b.created_at
       FROM chore_badges b
       JOIN chore_templates t ON t.id = b.template_id
       WHERE b.id = ?`,
    )
    .bind(badgeId)
    .first<ChoreBadgeRow>();
  return row ? toBadgeRecord(row) : null;
}

export interface CreateChoreBadgeInput {
  templateId: number;
  title: string;
  profileTitle?: string;
  description: string;
  seasonLabel: string;
  metric: ChoreBadgeMetric;
  threshold: number;
  bonusCents: number;
  icon: string | null;
  qualifyingTiers?: string[] | null;
  startsOn: string;
  endsOn: string | null;
  now: number;
}

/** Creates one or more chore achievement badges atomically (supports multi-tier ladders). */
export async function createChoreBadges(
  db: D1Database,
  badges: readonly CreateChoreBadgeInput[],
): Promise<number[]> {
  if (badges.length === 0) return [];
  const statements = badges.map((b) =>
    db
      .prepare(
        `INSERT INTO chore_badges
           (template_id, title, profile_title, description, season_label, metric, threshold, bonus_cents,
            icon, qualifying_tiers_json, starts_on, ends_on, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        b.templateId,
        b.title,
        b.profileTitle ?? '',
        b.description,
        b.seasonLabel,
        b.metric,
        b.threshold,
        b.bonusCents,
        b.icon,
        serializeQualifyingTiers(b.qualifyingTiers ?? null),
        b.startsOn,
        b.endsOn,
        b.now,
      ),
  );
  const results = await db.batch(statements);
  return results.map((r) => r.meta.last_row_id);
}

/** Updates editable fields of a chore badge. */
export async function updateChoreBadge(
  db: D1Database,
  id: number,
  input: {
    title: string;
    profileTitle?: string;
    description: string;
    seasonLabel: string;
    metric: ChoreBadgeMetric;
    threshold: number;
    bonusCents: number;
    icon: string | null;
    qualifyingTiers: string[] | null;
    startsOn: string;
    endsOn: string | null;
    archived: boolean;
  },
): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE chore_badges
       SET title = ?, profile_title = ?, description = ?, season_label = ?, metric = ?, threshold = ?,
           bonus_cents = ?, icon = ?, qualifying_tiers_json = ?, starts_on = ?, ends_on = ?,
           archived = ?
       WHERE id = ?`,
    )
    .bind(
      input.title,
      input.profileTitle ?? '',
      input.description,
      input.seasonLabel,
      input.metric,
      input.threshold,
      input.bonusCents,
      input.icon,
      serializeQualifyingTiers(input.qualifyingTiers),
      input.startsOn,
      input.endsOn,
      input.archived ? 1 : 0,
      id,
    )
    .run();
  return res.meta.changes > 0;
}

/** Archives a chore badge. Already-claimed trophies remain visible for kids. */
export async function archiveChoreBadge(db: D1Database, id: number): Promise<boolean> {
  const res = await db
    .prepare('UPDATE chore_badges SET archived = 1 WHERE id = ? AND archived = 0')
    .bind(id)
    .run();
  return res.meta.changes > 0;
}

export function mapChallengeRecords(
  rows: readonly ChallengeRow[],
  choreRows: readonly ChallengeChoreRow[],
): CountdownChallengeRecord[] {
  const choresByChallenge = new Map<number, { ids: number[]; titles: string[] }>();
  for (const r of choreRows) {
    let entry = choresByChallenge.get(r.challenge_id);
    if (!entry) {
      entry = { ids: [], titles: [] };
      choresByChallenge.set(r.challenge_id, entry);
    }
    entry.ids.push(r.template_id);
    entry.titles.push(r.title);
  }

  return rows.map((row) => {
    const linked = choresByChallenge.get(row.id);
    return {
      id: row.id,
      title: row.title,
      profileTitle: row.profile_title ?? '',
      description: row.description,
      seasonLabel: row.season_label ?? '',
      startsOn: row.starts_on,
      endsOn: row.ends_on,
      targetCount: row.target_count,
      bonusCents: row.bonus_cents,
      icon: row.icon,
      archived: row.archived === 1,
      createdAt: row.created_at,
      choreIds: linked?.ids ?? [],
      choreTitles: linked?.titles ?? [],
    };
  });
}

export function allBadgesQuery(db: D1Database, includeArchived: boolean): D1PreparedStatement {
  return db
    .prepare(
      `SELECT b.id, b.template_id, t.title AS chore_title, t.icon AS chore_icon,
              t.weekly_target_days AS chore_weekly_target_days,
              t.tiers_json AS chore_tiers_json,
              b.title, b.profile_title, b.description, b.season_label, b.metric, b.threshold, b.bonus_cents,
              b.icon, b.qualifying_tiers_json, b.starts_on, b.ends_on, b.archived, b.created_at
       FROM chore_badges b
       JOIN chore_templates t ON t.id = b.template_id
       WHERE b.archived = 0 OR ? = 1
       ORDER BY t.title ASC, b.starts_on DESC, b.metric ASC, b.threshold ASC, b.id ASC
       LIMIT ${LIST_LIMIT}`,
    )
    .bind(includeArchived ? 1 : 0);
}

export function allChallengesQuery(db: D1Database, includeArchived: boolean): D1PreparedStatement {
  return db
    .prepare(
      `SELECT id, title, profile_title, description, season_label, starts_on, ends_on, target_count, bonus_cents,
              icon, archived, created_at
       FROM countdown_challenges
       WHERE archived = 0 OR ? = 1
       ORDER BY ends_on DESC, id DESC
       LIMIT ${LIST_LIMIT}`,
    )
    .bind(includeArchived ? 1 : 0);
}

export function allChallengeChoresQuery(db: D1Database): D1PreparedStatement {
  return db.prepare(
    `SELECT cc.challenge_id, cc.template_id, t.title
     FROM countdown_challenge_chores cc
     JOIN chore_templates t ON t.id = cc.template_id
     ORDER BY t.title ASC`,
  );
}

/** Lists countdown challenges with their linked chore template ids and titles. */
export async function listCountdownChallenges(
  db: D1Database,
  includeArchived = false,
): Promise<CountdownChallengeRecord[]> {
  const [challengesRes, choresRes] = await db.batch([
    allChallengesQuery(db, includeArchived),
    allChallengeChoresQuery(db),
  ]);
  return mapChallengeRecords(
    (challengesRes?.results ?? []) as ChallengeRow[],
    (choresRes?.results ?? []) as ChallengeChoreRow[],
  );
}

/** Finds one countdown challenge by id. */
export async function getCountdownChallenge(
  db: D1Database,
  challengeId: number,
): Promise<CountdownChallengeRecord | null> {
  const all = await listCountdownChallenges(db, true);
  return all.find((c) => c.id === challengeId) ?? null;
}

export interface CountdownChallengeInput {
  title: string;
  profileTitle?: string;
  description: string;
  seasonLabel?: string;
  startsOn: string;
  endsOn: string;
  targetCount: number;
  bonusCents: number;
  icon: string | null;
  choreIds: number[];
}

/** Creates a countdown challenge and its optional chore template links atomically. */
export async function createCountdownChallenge(
  db: D1Database,
  input: CountdownChallengeInput & { now: number },
): Promise<number> {
  const uniqueChoreIds = [...new Set(input.choreIds)];
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO countdown_challenges
           (title, profile_title, description, season_label, starts_on, ends_on, target_count, bonus_cents, icon, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        input.title,
        input.profileTitle ?? '',
        input.description,
        input.seasonLabel ?? '',
        input.startsOn,
        input.endsOn,
        input.targetCount,
        input.bonusCents,
        input.icon,
        input.now,
      ),
    ...uniqueChoreIds.map((templateId) =>
      db
        .prepare(
          `INSERT INTO countdown_challenge_chores (challenge_id, template_id)
           VALUES ((SELECT MAX(id) FROM countdown_challenges), ?)`,
        )
        .bind(templateId),
    ),
  ];
  const results = await db.batch(statements);
  return results[0]!.meta.last_row_id;
}

/** Replaces a countdown challenge's editable fields and linked chores atomically. */
export async function updateCountdownChallenge(
  db: D1Database,
  id: number,
  input: CountdownChallengeInput & { archived: boolean },
): Promise<boolean> {
  const existing = await db
    .prepare('SELECT id FROM countdown_challenges WHERE id = ?')
    .bind(id)
    .first<{ id: number }>();
  if (!existing) return false;

  const uniqueChoreIds = [...new Set(input.choreIds)];
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE countdown_challenges
         SET title = ?, profile_title = ?, description = ?, season_label = ?, starts_on = ?, ends_on = ?, target_count = ?,
             bonus_cents = ?, icon = ?, archived = ?
         WHERE id = ?`,
      )
      .bind(
        input.title,
        input.profileTitle ?? '',
        input.description,
        input.seasonLabel ?? '',
        input.startsOn,
        input.endsOn,
        input.targetCount,
        input.bonusCents,
        input.icon,
        input.archived ? 1 : 0,
        id,
      ),
    db.prepare('DELETE FROM countdown_challenge_chores WHERE challenge_id = ?').bind(id),
    ...uniqueChoreIds.map((templateId) =>
      db
        .prepare('INSERT INTO countdown_challenge_chores (challenge_id, template_id) VALUES (?, ?)')
        .bind(id, templateId),
    ),
  ];
  await db.batch(statements);
  return true;
}

/** Archives a countdown challenge. Already-claimed trophies remain visible for kids. */
export async function archiveCountdownChallenge(db: D1Database, id: number): Promise<boolean> {
  const res = await db
    .prepare('UPDATE countdown_challenges SET archived = 1 WHERE id = ? AND archived = 0')
    .bind(id)
    .run();
  return res.meta.changes > 0;
}
