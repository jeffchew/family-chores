// Request handling for sending money to the other kid. Permanent.
//
// Why this file exists: the Send money body needs more checks than a buy (a recipient and an
// amount), and the answer mapping from a repository result to an HTTP status is worth keeping next
// to those checks (ADR 0021). It reuses the clientId and comment rules of a buy, so the two
// features validate those the same way.
import type { Context } from 'hono';
import type { AppContext } from '../../bindings';
import { notifyTransferRequested, runPushInBackground } from '../../services/notify';
import type { PushSender } from '../../services/push';
import { requestTransfer } from '../../repositories/transfers';
import { isIntBetween, MAX_VALUE_CENTS } from '../adminChores';
import { parseBuyBody } from './redemptionInput';

// The clean, checked body of a Send money request.
export interface TransferBody {
  toKidId: number;
  amountCents: number;
  clientId: string;
  comment: string | null;
}

/**
 * Reads the { toKidId, amountCents, comment?, clientId } body of a Send money request.
 *
 * The amount is whole cents from 1 up to the same $1,000 ceiling as a parent adjustment. The
 * clientId and comment rules are the ones used for a purchase (8 to 64 characters, comment trimmed
 * and at most 500 characters).
 *
 * @returns The clean input, or null if the body is not valid.
 */
export function parseTransferBody(raw: unknown): TransferBody | null {
  const common = parseBuyBody(raw);
  if (!common) return null;
  const input = raw as Record<string, unknown>;
  const { toKidId, amountCents } = input;
  if (!isIntBetween(toKidId, 1, Number.MAX_SAFE_INTEGER)) return null;
  if (!isIntBetween(amountCents, 1, MAX_VALUE_CENTS)) return null;
  return { toKidId, amountCents, clientId: common.clientId, comment: common.comment };
}

/**
 * Makes the request and turns the result into an HTTP answer.
 *
 * A recipient who is not another active kid is 404 (ADR 0003), the same as a made-up id. Not
 * enough available money or a colliding clientId is a conflict with the current state, so 409.
 *
 * When the household switch "transfers need no approval" is on (Settings), `requestTransfer`
 * inserts and approves the transfer atomically in one batch and reports `approved: true`. A
 * replay returns the transfer's actual approval state and sends no duplicate push notification.
 *
 * @param requestedBy Set when a parent sends for the kid from "View as kid" (ADR 0022), so history
 *   says who acted.
 */
export async function sendTransfer(
  c: Context<AppContext>,
  fromKidId: number,
  body: TransferBody,
  push: PushSender,
  requestedBy?: number,
): Promise<Response> {
  const result = await requestTransfer(c.env.DB, {
    fromKidId,
    ...body,
    now: new Date(),
    requestedBy,
  });
  if (result.ok) {
    if (!result.replay) {
      runPushInBackground(
        c,
        notifyTransferRequested(c.env.DB, push, {
          transferId: result.transferId,
          autoApproved: result.approved,
          excludeParentId: requestedBy,
        }),
      );
    }
    return c.json(
      { id: result.transferId, replay: result.replay, approved: result.approved },
      result.replay ? 200 : 201,
    );
  }
  return result.reason === 'not_found'
    ? c.json({ error: 'not_found' }, 404)
    : c.json({ error: result.reason }, 409);
}
