// Shared SQL for users.reserved_cents, the money a kid has promised but not yet spent. Permanent.
//
// Why this file exists: invariant I2 (docs/architecture.md section 3) says reserved_cents always
// equals what the kid's waiting requests hold. Since kid-to-kid transfers (ADR 0021) two kinds of
// request hold money: pending reward purchases (ADR 0019) and pending OUTGOING transfers. Two
// repositories change those requests, so the one expression that adds them up lives here, and both
// use it. That way the cache cannot drift because one place forgot a kind of request.
//
// Why a repository file: ADR 0003 requires all SQL to live in src/worker/repositories.
// Used by: redemptions.ts and transfers.ts. Nothing else writes reserved_cents.

// A SQL expression, valid inside an UPDATE of the users table, that adds up what the user in that
// row holds right now: the price of every pending purchase plus the amount of every pending
// transfer the user is sending. A transfer the user is only receiving holds nothing (ADR 0021).
export const RESERVED_SUM_SQL = `(
    (SELECT COALESCE(SUM(cost_cents_snapshot), 0)
     FROM reward_redemptions WHERE kid_id = users.id AND status = 'pending')
    + (SELECT COALESCE(SUM(amount_cents), 0)
       FROM transfers WHERE from_kid_id = users.id AND status = 'pending')
  )`;

/**
 * Builds the statement that recomputes reserved_cents (I2) for the users matched by `where`.
 *
 * Why a recomputation and not an addition: it is correct even when the change before it did
 * nothing, and it repairs any earlier drift. The caller binds the parameters used in `where`.
 *
 * @param where A SQL condition on the users table, for example `id = ?`. It comes from code in
 *   this repository folder, never from a request, so it is safe to put into the statement.
 */
export function recomputeReservedSql(where: string): string {
  return `UPDATE users SET reserved_cents = ${RESERVED_SUM_SQL} WHERE ${where}`;
}
