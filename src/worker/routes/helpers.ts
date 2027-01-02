// Shared route validation primitives and input limits. Permanent.
//
// Why a small shared file: every route group parses numeric IDs, JSON object bodies, integer
// ranges, and optional `{ clientId, comment? }` payloads with identical rules. Keeping them here
// avoids domain route files importing helpers from `chores.ts`.

// Sanity limits that keep screens readable and stop typos (an extra zero) from turning into a
// large payout. The database enforces the lower bounds.
export const MAX_TITLE = 80;
export const MAX_DESCRIPTION = 500;
export const MAX_VALUE_CENTS = 100_000; // $1,000.00
export const MAX_COMMENT = 500;

// An icon is a short kebab-case key such as "trash-can". The web app owns the list of icons it
// can draw (ADR 0009), so the Worker only checks the shape. An unknown key shows no icon.
export const ICON_KEY = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const MAX_ICON_LENGTH = 40;

/** Route params arrive as strings. Anything that is not a positive whole number is rejected. */
export function parseId(value: string): number | null {
  return /^\d{1,9}$/.test(value) && Number(value) > 0 ? Number(value) : null;
}

/** True for a whole number between min and max (inclusive). Rejects strings, floats and NaN. */
export function isIntBetween(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

/** Narrows an unknown JSON body to a plain object record, rejecting arrays and primitives. */
export function asObject(body: unknown): Record<string, unknown> | null {
  return typeof body === 'object' && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : null;
}

/**
 * Reads the `{ clientId, comment? }` body shared by reward buy and transfer requests.
 * `clientId` is device-generated once per tap so retries and double taps are idempotent.
 */
export function parseClientCommentBody(
  raw: unknown,
): { clientId: string; comment: string | null } | null {
  const input = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const clientId = typeof input.clientId === 'string' ? input.clientId : '';
  if (clientId.length < 8 || clientId.length > 64) return null;
  const rawComment = input.comment;
  if (rawComment !== undefined && rawComment !== null && typeof rawComment !== 'string') {
    return null;
  }
  const comment = typeof rawComment === 'string' ? rawComment.trim() : '';
  if (comment.length > MAX_COMMENT) return null;
  return { clientId, comment: comment === '' ? null : comment };
}
