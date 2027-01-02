// Routes for kid Home history and balance summary (ADR 0016, ADR 0018, ADR 0034, ADR 0035):
// the kid's own `/api/me/home` & `/api/me/balance` and the parent's View-as-kid twins
// `/api/admin/kids/:id/home` & `/api/admin/kids/:id/balance`. Permanent.
import { Hono } from 'hono';
import type { AppContext } from '../bindings';
import { listKidAdjustments } from '../repositories/adjustments';
import { listKidBonusRequests } from '../repositories/bonusRequests';
import { listKidHomeItems } from '../repositories/choreSubmissions';
import {
  getKidBalanceWithInvestments,
  listUndismissedKidGiftedVaults,
} from '../repositories/investments';
import { listKidRedemptions } from '../repositories/redemptions';
import { listKidTransfers } from '../repositories/transfers';
import { findActiveKidIds } from '../repositories/users';
import { parseId } from './helpers';

/**
 * The body of the kid's Home answer, shared by GET /api/me/home and the parent's "View as kid"
 * preview. `items` are the chores (ADR 0016, 0018), `purchases` are the reward requests
 * (ADR 0019), `adjustments` are money a parent added or took away (ADR 0020), `transfers` are
 * money sent to or received from the other kid (ADR 0021) and `bonusRequests` are ad-hoc bonuses
 * the kid asked a parent for; the screen merges them into one newest-first list using each row's
 * `at` time.
 */
async function kidHomePayload(db: D1Database, kidId: number) {
  const now = new Date();
  const [items, purchases, adjustments, transfers, bonusRequests, giftedVaults] = await Promise.all(
    [
      listKidHomeItems(db, kidId, now),
      listKidRedemptions(db, kidId, now),
      listKidAdjustments(db, kidId, now),
      listKidTransfers(db, kidId, now),
      listKidBonusRequests(db, kidId, now),
      listUndismissedKidGiftedVaults(db, kidId),
    ],
  );
  return { items, purchases, adjustments, transfers, bonusRequests, giftedVaults };
}

/** Signed-in kid's own Home & balance routes mounted at `/api/me`. */
export function createMeHomeRoutes(): Hono<AppContext> {
  const me = new Hono<AppContext>();

  // My money, in whole cents, for the balance next to the kid's screen switcher (ADR 0003,
  // ADR 0034, ADR 0035). Also reports Savings balance, active investing principal, matured Time
  // Vault count, and ready-to-redeem Savings interest.
  me.get('/balance', async (c) => {
    const actor = c.get('actor');
    if (actor.role !== 'kid') {
      return c.json({
        balanceCents: 0,
        savingsCents: 0,
        investingCents: 0,
        readyInvestmentsCount: 0,
        savingsInterestReadyCents: 0,
        savingsInterestReadyWeeks: 0,
      });
    }
    return c.json(await getKidBalanceWithInvestments(c.env.DB, actor.id));
  });

  // My Home history (ADR 0016, 0018, 0019): my chores, reward requests, transfers and bonus
  // requests waiting for a parent, plus the ones decided in the last 30 days.
  me.get('/home', async (c) => {
    const actor = c.get('actor');
    if (actor.role !== 'kid') {
      return c.json({
        items: [],
        purchases: [],
        adjustments: [],
        transfers: [],
        bonusRequests: [],
        giftedVaults: [],
      });
    }
    return c.json(await kidHomePayload(c.env.DB, actor.id));
  });

  return me;
}

/** Parent View-as-kid twins for Home & balance mounted at `/api/admin`. */
export function createAdminHomeRoutes(): Hono<AppContext> {
  const admin = new Hono<AppContext>();

  // "View as kid" (ADR 0007, ADR 0034): a kid's money, for the balance next to the preview switcher.
  admin.get('/kids/:id/balance', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json(await getKidBalanceWithInvestments(c.env.DB, id));
  });

  // "View as kid" (ADR 0007): a kid's Home items and purchases, same answer as GET /api/me/home.
  admin.get('/kids/:id/home', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json(await kidHomePayload(c.env.DB, id));
  });

  return admin;
}
