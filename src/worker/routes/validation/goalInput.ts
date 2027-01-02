// Shared input validation and HTTP handlers for kid and parent-preview savings goal routes
// (ADR 0041). Permanent.
//
// Why shared: /api/me/goal* and /api/admin/kids/:id/goal* follow identical rules (ADR 0022),
// differing only in how `kidId` is chosen (session vs. URL parameter) while `actorId` is ALWAYS
// the signed-in person so created_by / resolved_by record whether the kid or a parent acted.
import type { Context } from 'hono';
import type { AppContext } from '../../bindings';
import {
  MAX_GOAL_CENTS,
  MAX_GOAL_DAYS,
  MAX_GOAL_TITLE,
  MIN_AMOUNT_GOAL_CENTS,
} from '../../domain/goals';
import { addDays, isLocalDate, localDate } from '../../domain/recurrence';
import {
  cancelGoal,
  completeGoal,
  createGoal,
  updateGoal,
  type ResolveGoalResult,
} from '../../repositories/goals';

export type ParsedCreateGoalBody =
  | {
      kind: 'amount';
      title: string | null;
      targetCents: number;
      targetDate: string;
      clientId: string;
    }
  | { kind: 'reward'; rewardId: number; targetDate: string; clientId: string };

export interface ParsedPatchGoalBody {
  title?: string;
  targetCents?: number;
  targetDate?: string;
}

// Titles are short plain text. Control characters (tabs, newlines, escapes) are refused.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function parseTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const title = value.trim();
  if (title.length < 1 || title.length > MAX_GOAL_TITLE || CONTROL_CHARS.test(title)) return null;
  return title;
}

// A target date is a real calendar date from tomorrow to MAX_GOAL_DAYS days out.
function parseTargetDate(value: unknown, today: string): string | null {
  if (!isLocalDate(value)) return null;
  if (value < addDays(today, 1) || value > addDays(today, MAX_GOAL_DAYS)) return null;
  return value;
}

function parseTargetCents(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_AMOUNT_GOAL_CENTS &&
    value <= MAX_GOAL_CENTS
    ? value
    : null;
}

/**
 * Validates a POST .../goal body: `{ kind: 'amount', title?, targetCents, targetDate, clientId }`
 * or `{ kind: 'reward', rewardId, targetDate, clientId }`. `today` is the household's New York
 * date, so the date range is checked against the same calendar the app shows.
 */
export function parseCreateGoalBody(raw: unknown, today: string): ParsedCreateGoalBody | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const clientId = typeof input.clientId === 'string' ? input.clientId.trim() : '';
  if (clientId.length < 8 || clientId.length > 64) return null;
  const targetDate = parseTargetDate(input.targetDate, today);
  if (!targetDate) return null;

  if (input.kind === 'reward') {
    const rewardId = input.rewardId;
    if (typeof rewardId !== 'number' || !Number.isInteger(rewardId) || rewardId <= 0) return null;
    return { kind: 'reward', rewardId, targetDate, clientId };
  }
  if (input.kind === 'amount') {
    const targetCents = parseTargetCents(input.targetCents);
    if (targetCents === null) return null;
    // No name, or only spaces, means the default name ("Savings goal").
    let title: string | null = null;
    if (input.title !== undefined && input.title !== null) {
      if (typeof input.title !== 'string') return null;
      if (input.title.trim() !== '') {
        title = parseTitle(input.title);
        if (title === null) return null;
      }
    }
    return { kind: 'amount', title, targetCents, targetDate, clientId };
  }
  return null;
}

/** Validates a PATCH .../goal/:id body: at least one of `title`, `targetCents`, `targetDate`. */
export function parsePatchGoalBody(raw: unknown, today: string): ParsedPatchGoalBody | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const body: ParsedPatchGoalBody = {};
  if ('title' in input) {
    const title = parseTitle(input.title);
    if (title === null) return null;
    body.title = title;
  }
  if ('targetCents' in input) {
    const targetCents = parseTargetCents(input.targetCents);
    if (targetCents === null) return null;
    body.targetCents = targetCents;
  }
  if ('targetDate' in input) {
    const targetDate = parseTargetDate(input.targetDate, today);
    if (targetDate === null) return null;
    body.targetDate = targetDate;
  }
  return Object.keys(body).length > 0 ? body : null;
}

/** Shared handler for setting a goal for `kidId`, attributed to `actorId`. */
export async function handleCreateGoal(
  c: Context<AppContext>,
  params: { kidId: number; actorId: number; body: ParsedCreateGoalBody },
): Promise<Response> {
  const now = new Date();
  const result = await createGoal(c.env.DB, {
    ...params.body,
    kidId: params.kidId,
    actorId: params.actorId,
    now,
  });
  if (result.ok) {
    return c.json({ id: result.goalId, replay: result.replay }, result.replay ? 200 : 201);
  }
  if (result.reason === 'not_found') return c.json({ error: 'not_found' }, 404);
  return c.json({ error: result.reason }, 409);
}

/** Shared handler for editing the active goal of `kidId`. */
export async function handleUpdateGoal(
  c: Context<AppContext>,
  params: { goalId: number; kidId: number; body: ParsedPatchGoalBody },
): Promise<Response> {
  const result = await updateGoal(c.env.DB, {
    goalId: params.goalId,
    kidId: params.kidId,
    ...params.body,
  });
  if (result.ok) return c.json({ ok: true });
  if (result.reason === 'not_found') return c.json({ error: 'not_found' }, 404);
  if (result.reason === 'invalid_input') return c.json({ error: 'invalid_input' }, 400);
  return c.json({ error: result.reason }, 409);
}

function resolveResponse(c: Context<AppContext>, result: ResolveGoalResult): Response {
  if (result.ok) return c.json({ ok: true });
  if (result.reason === 'not_found') return c.json({ error: 'not_found' }, 404);
  return c.json({ error: result.reason }, 409);
}

/** Shared handler for the Celebrate / Done tap on `kidId`'s goal. */
export async function handleCompleteGoal(
  c: Context<AppContext>,
  params: { goalId: number; kidId: number; actorId: number },
): Promise<Response> {
  return resolveResponse(c, await completeGoal(c.env.DB, { ...params, now: new Date() }));
}

/** Shared handler for cancelling `kidId`'s goal. */
export async function handleCancelGoal(
  c: Context<AppContext>,
  params: { goalId: number; kidId: number; actorId: number },
): Promise<Response> {
  return resolveResponse(c, await cancelGoal(c.env.DB, { ...params, now: new Date() }));
}

/** The household's current New York date, the "today" that goal dates are checked against. */
export function goalToday(): string {
  return localDate(new Date());
}
