// Shared request validators and claim handlers for kid achievements routes (/api/me/achievements/*
// and parent View-as-kid twins /api/admin/kids/:id/achievements/*, ADR 0022 & ADR 0036). Permanent.
//
// Why shared: keeps validation, error codes, and response shapes identical between a signed-in kid
// and a parent previewing that kid.
import type { Context } from 'hono';
import { isMonthKey } from '../../domain/achievements';
import type { AppContext } from '../../bindings';
import { nowSeconds } from '../../middleware';
import { isLocalDate } from '../../domain/recurrence';
import {
  claimChoreBadge,
  claimCountdownChallenge,
  claimHabitMonthBonus,
  claimHabitWeekBonus,
  type ClaimResult,
} from '../../repositories/achievements';

/** Validates `{ templateId, weekStart }` for claiming a completed weekly habit bonus. */
export function parseClaimHabitWeekBody(
  raw: unknown,
): { templateId: number; weekStart: string } | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;
  const { templateId, weekStart } = body;
  if (typeof templateId !== 'number' || !Number.isInteger(templateId) || templateId < 1) {
    return null;
  }
  if (!isLocalDate(weekStart)) return null;
  return { templateId, weekStart };
}

/** Validates `{ templateId, monthKey }` for claiming a completed monthly streak bonus. */
export function parseClaimHabitMonthBody(
  raw: unknown,
): { templateId: number; monthKey: string } | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;
  const { templateId, monthKey } = body;
  if (typeof templateId !== 'number' || !Number.isInteger(templateId) || templateId < 1) {
    return null;
  }
  if (!isMonthKey(monthKey)) return null;
  return { templateId, monthKey };
}

function sendClaimResult(c: Context<AppContext>, result: ClaimResult): Response {
  if (result.ok) {
    return c.json({
      ok: true,
      alreadyClaimed: result.alreadyClaimed,
      bonusCents: result.bonusCents,
      balanceCents: result.balanceCents,
    });
  }
  if (result.error === 'not_found') return c.json({ error: 'not_found' }, 404);
  return c.json({ error: 'not_eligible' }, 409);
}

/** Shared handler for claiming a completed weekly habit bonus. */
export async function handleClaimHabitWeek(
  c: Context<AppContext>,
  params: { kidId: number; actorId: number; templateId: number; weekStart: string },
): Promise<Response> {
  const result = await claimHabitWeekBonus(c.env.DB, {
    ...params,
    now: nowSeconds(),
  });
  return sendClaimResult(c, result);
}

/** Shared handler for claiming a completed monthly streak bonus. */
export async function handleClaimHabitMonth(
  c: Context<AppContext>,
  params: { kidId: number; actorId: number; templateId: number; monthKey: string },
): Promise<Response> {
  const result = await claimHabitMonthBonus(c.env.DB, {
    ...params,
    now: nowSeconds(),
  });
  return sendClaimResult(c, result);
}

/** Shared handler for claiming an unlocked per-chore achievement badge. */
export async function handleClaimChoreBadge(
  c: Context<AppContext>,
  params: { kidId: number; actorId: number; badgeId: number },
): Promise<Response> {
  const result = await claimChoreBadge(c.env.DB, {
    ...params,
    now: nowSeconds(),
  });
  return sendClaimResult(c, result);
}

/** Shared handler for claiming a completed countdown challenge. */
export async function handleClaimCountdownChallenge(
  c: Context<AppContext>,
  params: { kidId: number; actorId: number; challengeId: number },
): Promise<Response> {
  const result = await claimCountdownChallenge(c.env.DB, {
    ...params,
    now: nowSeconds(),
  });
  return sendClaimResult(c, result);
}
