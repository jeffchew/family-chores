// Routes for kid-to-kid money transfers (ADR 0021, ADR 0022): the kid's own `/api/me/transfers*`
// and `/api/me/transfer-recipients`, plus the parent's View-as-kid twins under `/api/admin/kids/:id/*`.
// Permanent.
import { Hono, type Context } from 'hono';
import type { AppContext } from '../bindings';
import { cancelTransfer, listTransferRecipients, requestTransfer } from '../repositories/transfers';
import { findActiveKidIds } from '../repositories/users';
import { notifyTransferRequested, runPushInBackground } from '../services/notify';
import { silentPushSender, type PushSender } from '../services/push';
import { isIntBetween, MAX_VALUE_CENTS, parseClientCommentBody, parseId } from './helpers';

interface TransferBody {
  toKidId: number;
  amountCents: number;
  clientId: string;
  comment: string | null;
}

/**
 * Reads the `{ toKidId, amountCents, comment?, clientId }` body of a Send money request.
 * The amount is whole cents from 1 up to the same $1,000 ceiling as a parent adjustment.
 */
function parseTransferBody(raw: unknown): TransferBody | null {
  const common = parseClientCommentBody(raw);
  if (!common) return null;
  const input = raw as Record<string, unknown>;
  const { toKidId, amountCents } = input;
  if (!isIntBetween(toKidId, 1, Number.MAX_SAFE_INTEGER)) return null;
  if (!isIntBetween(amountCents, 1, MAX_VALUE_CENTS)) return null;
  return { toKidId, amountCents, clientId: common.clientId, comment: common.comment };
}

/**
 * Records a transfer request and maps the repository result to an HTTP response.
 * When "transfers need no approval" is enabled, the transfer approves atomically in one batch.
 */
async function sendTransfer(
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

/** Signed-in kid's own transfer routes mounted at `/api/me`. */
export function createMeTransferRoutes(push: PushSender = silentPushSender): Hono<AppContext> {
  const me = new Hono<AppContext>();

  // The kids I can send money to: every other active kid, id and display name only (ADR 0003, 0021).
  me.get('/transfer-recipients', async (c) => {
    const actor = c.get('actor');
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return c.json({ recipients: await listTransferRecipients(c.env.DB, actor.id) });
  });

  // "Send money": ask a parent to move some of my money to the other kid (spec 5.9, ADR 0021).
  me.post('/transfers', async (c) => {
    const actor = c.get('actor');
    const body = parseTransferBody(await c.req.json().catch(() => null));
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return sendTransfer(c, actor.id, body, push);
  });

  // "Cancel": take back one of my own transfers still waiting for a parent.
  me.post('/transfers/:id/cancel', async (c) => {
    const actor = c.get('actor');
    const id = Number(c.req.param('id'));
    if (actor.role !== 'kid' || !Number.isInteger(id)) return c.json({ error: 'not_found' }, 404);
    const result = await cancelTransfer(c.env.DB, {
      transferId: id,
      kidId: actor.id,
      now: new Date(),
    });
    if (result.ok) return c.json({ ok: true });
    return result.reason === 'not_found'
      ? c.json({ error: 'not_found' }, 404)
      : c.json({ error: result.reason }, 409);
  });

  return me;
}

/** Parent View-as-kid transfer routes mounted at `/api/admin`. */
export function createAdminTransferRoutes(push: PushSender = silentPushSender): Hono<AppContext> {
  const admin = new Hono<AppContext>();

  admin.get('/kids/:id/transfer-recipients', async (c) => {
    const kidId = parseId(c.req.param('id'));
    if (kidId === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [kidId])).has(kidId)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json({ recipients: await listTransferRecipients(c.env.DB, kidId) });
  });

  admin.post('/kids/:id/transfers', async (c) => {
    const kidId = parseId(c.req.param('id'));
    if (kidId === null) return c.json({ error: 'invalid_input' }, 400);
    const body = parseTransferBody(await c.req.json().catch(() => null));
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [kidId])).has(kidId)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return sendTransfer(c, kidId, body, push, c.get('actor').id);
  });

  admin.post('/kids/:id/transfers/:transferId/cancel', async (c) => {
    const kidId = parseId(c.req.param('id'));
    const transferId = parseId(c.req.param('transferId'));
    if (kidId === null || transferId === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [kidId])).has(kidId)) {
      return c.json({ error: 'not_found' }, 404);
    }
    const result = await cancelTransfer(c.env.DB, { transferId, kidId, now: new Date() });
    if (result.ok) return c.json({ ok: true });
    return result.reason === 'not_found'
      ? c.json({ error: 'not_found' }, 404)
      : c.json({ error: result.reason }, 409);
  });

  return admin;
}
