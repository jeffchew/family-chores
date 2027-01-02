// Parent-only reward routes: /api/admin/rewards, the per-kid shop switch
// /api/admin/kids/:id/shop and the "view as kid" shop preview /api/admin/kids/:id/rewards,
// including the preview's buy and cancel routes (ADR 0010, ADR 0011, ADR 0019), and the preview's
// send-money routes (ADR 0021, ADR 0022: the preview does everything the kid can). Permanent.
//
// Why a separate file from adminChores.ts: rewards are their own area (spec 5.7). It is mounted
// at /api/admin in src/worker/index.ts, behind requireSession + requireRole('parent'), so a kid
// or an anonymous caller never reaches these handlers. The small validators are shared with the
// chore routes so both areas follow the same rules.
import { Hono } from 'hono';
// Pure data shared with the web sound catalog (no DOM globals), so the two lists cannot drift.
import { LEGACY_SOUND_MAP } from '../../web/lib/legacySounds';
import type { AppContext } from '../bindings';
import { isDemoMode } from '../services/demo';
import { MAX_GOAL_CENTS } from '../domain/goals';
import { nowSeconds } from '../middleware';
import { silentPushSender, type PushSender } from '../services/push';
import { activeRewardExists, deleteRewardImage } from '../repositories/rewardImages';
import {
  archiveReward,
  createReward,
  getReward,
  listKidShops,
  listRewards,
  setKidShopOpen,
  updateReward,
  type RewardInput,
} from '../repositories/rewards';
import { cancelRedemption } from '../repositories/redemptions';
import { cancelTransfer, listTransferRecipients } from '../repositories/transfers';
import { findActiveKidIds } from '../repositories/users';
import {
  asObject,
  ICON_KEY,
  isIntBetween,
  MAX_DESCRIPTION,
  MAX_ICON_LENGTH,
  MAX_TITLE,
  parseId,
} from './adminChores';
import { saveUploadedRewardImage, sendRewardImage } from './validation/avatarInput';
import {
  buyReward,
  kidShopPayload,
  parseRewardBuyBody,
  resolveShopDate,
} from './validation/redemptionInput';
import { parseTransferBody, sendTransfer } from './validation/transferInput';

// Largest reward price ($10,000.00), matching MAX_GOAL_CENTS so big-ticket savings goals work.
export const MAX_REWARD_PRICE_CENTS = MAX_GOAL_CENTS;

// How many times one kid may buy a reward in a day. Stops a typo from making a reward unlimited.
const MAX_DAILY_LIMIT = 50;
// The cap stops an accidental oversized request from building a huge query.
const MAX_KIDS_PER_REWARD = 10;
// Built-in reward sound keys (matching `src/web/sounds.ts`), plus legacy aliases for existing
// household databases (`src/web/legacySounds.ts`) and `custom-<name>` keys for self-hosted `.mp3`
// files dropped in `public/sounds/`. "random" tells the browser to pick one of the available
// sounds on each buy.
const REWARD_SOUNDS: ReadonlySet<string> = new Set([
  'coin',
  'treasure',
  'fanfare',
  'celebrate',
  'random',
  ...Object.keys(LEGACY_SOUND_MAP),
]);
const CUSTOM_SOUND_KEY = /^custom-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SOUND_KEY_LENGTH = 40;

function isValidRewardSound(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_SOUND_KEY_LENGTH) return false;
  return REWARD_SOUNDS.has(value) || CUSTOM_SOUND_KEY.test(value);
}

/**
 * Validates a create or replace reward body. It is a full replace, so a missing description or
 * icon takes its default. Title, priceCents and kidIds are required.
 *
 * @returns The clean input (without the clock field the caller adds), or null if invalid.
 */
function parseRewardRequest(body: Record<string, unknown>): Omit<RewardInput, 'now'> | null {
  const { title, description, priceCents, dailyLimit, oneTime, icon, sound, kidIds } = body;
  if (typeof title !== 'string') return null;
  const cleanTitle = title.trim();
  if (cleanTitle.length < 1 || cleanTitle.length > MAX_TITLE) return null;

  const cleanDescription = description === undefined ? '' : description;
  if (typeof cleanDescription !== 'string') return null;
  if (cleanDescription.trim().length > MAX_DESCRIPTION) return null;

  // A reward costs at least one cent, otherwise it would be free.
  if (!isIntBetween(priceCents, 1, MAX_REWARD_PRICE_CENTS)) return null;

  if (oneTime !== undefined && typeof oneTime !== 'boolean') return null;
  const cleanOneTime = oneTime === true;
  const cleanLimit = cleanOneTime ? 1 : dailyLimit === undefined ? 1 : dailyLimit;
  if (!cleanOneTime && !isIntBetween(cleanLimit, 1, MAX_DAILY_LIMIT)) return null;

  // Missing and null both mean "no icon". Anything else must be a short kebab-case key.
  const cleanIcon = icon === undefined ? null : icon;
  if (
    cleanIcon !== null &&
    !(
      typeof cleanIcon === 'string' &&
      cleanIcon.length <= MAX_ICON_LENGTH &&
      ICON_KEY.test(cleanIcon)
    )
  ) {
    return null;
  }

  // Missing and null both mean "no sound". Anything else must be one of the known sounds or a
  // self-hosted `custom-<name>` key.
  const cleanSound = sound === undefined ? null : sound;
  if (cleanSound !== null && !isValidRewardSound(cleanSound)) {
    return null;
  }

  if (!Array.isArray(kidIds) || kidIds.length < 1 || kidIds.length > MAX_KIDS_PER_REWARD) {
    return null;
  }
  if (!kidIds.every((k) => typeof k === 'number' && Number.isInteger(k) && k >= 1)) return null;

  return {
    title: cleanTitle,
    description: cleanDescription.trim(),
    priceCents,
    dailyLimit: cleanLimit as number,
    oneTime: cleanOneTime,
    icon: cleanIcon,
    sound: cleanSound,
    kidIds: [...new Set(kidIds as number[])],
  };
}

export function createAdminRewardRoutes(push: PushSender = silentPushSender): Hono<AppContext> {
  const rewards = new Hono<AppContext>();

  // The reward list for the parent screen, plus each kid's shop switch so one call fills it.
  rewards.get('/rewards', async (c) =>
    c.json({
      rewards: await listRewards(c.env.DB),
      shops: await listKidShops(c.env.DB),
    }),
  );

  // One reward, for the edit form.
  rewards.get('/rewards/:id', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    const reward = await getReward(c.env.DB, id);
    return reward ? c.json({ reward }) : c.json({ error: 'not_found' }, 404);
  });

  // Add a reward and say which kids may buy it, in one step.
  rewards.post('/rewards', async (c) => {
    const body = asObject(await c.req.json().catch(() => null));
    const input = body && parseRewardRequest(body);
    if (!input) return c.json({ error: 'invalid_input' }, 400);

    // Only active kids can be offered a reward. A parent id or a deactivated kid is refused.
    const activeKids = await findActiveKidIds(c.env.DB, input.kidIds);
    if (input.kidIds.some((id) => !activeKids.has(id))) {
      return c.json({ error: 'invalid_kid' }, 400);
    }
    const id = await createReward(c.env.DB, { ...input, now: nowSeconds() });
    return c.json({ id }, 201);
  });

  // Replace a reward's details and its kids.
  rewards.put('/rewards/:id', async (c) => {
    const id = parseId(c.req.param('id'));
    const body = asObject(await c.req.json().catch(() => null));
    const input = body && parseRewardRequest(body);
    if (id === null || !input) return c.json({ error: 'invalid_input' }, 400);

    const activeKids = await findActiveKidIds(c.env.DB, input.kidIds);
    if (input.kidIds.some((kidId) => !activeKids.has(kidId))) {
      return c.json({ error: 'invalid_kid' }, 400);
    }
    return (await updateReward(c.env.DB, id, { ...input, now: nowSeconds() }))
      ? c.json({ ok: true })
      : c.json({ error: 'not_found' }, 404);
  });

  // Archive a reward. It leaves the shop and nothing is deleted (ADR 0010).
  rewards.post('/rewards/:id/archive', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    return (await archiveReward(c.env.DB, id))
      ? c.json({ ok: true })
      : c.json({ error: 'not_found' }, 404);
  });

  // Reward photo upload, download, and removal (ADR 0044). Same raw-image body and 100 KB /
  // magic-byte rules as profile avatars (ADR 0026). Parents can read any reward's photo (including
  // archived rewards shown in history) and upload or remove photos on active rewards.
  rewards.get('/rewards/:id/image', (c) => {
    const id = parseId(c.req.param('id'));
    return id === null ? c.json({ error: 'invalid_input' }, 400) : sendRewardImage(c, id);
  });
  rewards.put('/rewards/:id/image', async (c) => {
    if (isDemoMode(c.env)) return c.json({ error: 'demo_uploads_disabled' }, 403);
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await activeRewardExists(c.env.DB, id))) return c.json({ error: 'not_found' }, 404);
    return saveUploadedRewardImage(c, id);
  });
  rewards.delete('/rewards/:id/image', async (c) => {
    if (isDemoMode(c.env)) return c.json({ error: 'demo_uploads_disabled' }, 403);
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await activeRewardExists(c.env.DB, id))) return c.json({ error: 'not_found' }, 404);
    await deleteRewardImage(c.env.DB, id);
    return c.json({ ok: true });
  });

  // Open or close ONE kid's shop with { enabled: boolean }. The other kid is not affected. A
  // parent id, a deactivated kid or an unknown id all give 404.
  rewards.put('/kids/:id/shop', async (c) => {
    const id = parseId(c.req.param('id'));
    const body = asObject(await c.req.json().catch(() => null));
    if (id === null || typeof body?.enabled !== 'boolean') {
      return c.json({ error: 'invalid_input' }, 400);
    }
    return (await setKidShopOpen(c.env.DB, id, body.enabled))
      ? c.json({ shopEnabled: body.enabled })
      : c.json({ error: 'not_found' }, 404);
  });

  // "View as kid" (ADR 0007): the shop a kid sees right now. Same shape as GET /api/me/rewards
  // (including the optional ?date=, ADR 0022), but the kid id is a URL parameter here because the
  // caller is a parent. A parent id, a deactivated kid or an unknown id all give 404.
  rewards.get('/kids/:id/rewards', async (c) => {
    const id = parseId(c.req.param('id'));
    const day = resolveShopDate(c.req.query('date'), new Date());
    if (id === null || day === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json(await kidShopPayload(c.env.DB, id, day));
  });

  // A parent taps "Buy" for a kid from "View as kid" (ADR 0019, ADR 0013 pattern). It makes the
  // same pending request the kid's own tap would, so it still waits for approval, but it is
  // stamped with the parent's id (requested_by) so the history says who acted. The kid id is a
  // URL parameter only because the caller is a parent (ADR 0007). The reward must be offered to
  // that kid, so a mismatched pair gives 404. Body: { clientId, comment?, date? }.
  rewards.post('/kids/:id/rewards/:rewardId/request', async (c) => {
    const kidId = parseId(c.req.param('id'));
    const rewardId = parseId(c.req.param('rewardId'));
    if (kidId === null || rewardId === null) return c.json({ error: 'invalid_input' }, 400);
    const body = parseRewardBuyBody(await c.req.json().catch(() => null), new Date());
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [kidId])).has(kidId)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return buyReward(c, { kidId, rewardId, body }, push, c.get('actor').id);
  });

  // A parent taps "Cancel" for a kid from "View as kid": the same take-back the kid has, for a
  // request still waiting for a decision. The request must belong to that kid, so a mismatched
  // pair gives 404. Once decided it answers 409 not_pending.
  rewards.post('/kids/:id/redemptions/:redemptionId/cancel', async (c) => {
    const kidId = parseId(c.req.param('id'));
    const redemptionId = parseId(c.req.param('redemptionId'));
    if (kidId === null || redemptionId === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [kidId])).has(kidId)) {
      return c.json({ error: 'not_found' }, 404);
    }
    const result = await cancelRedemption(c.env.DB, { redemptionId, kidId, now: new Date() });
    if (result.ok) return c.json({ ok: true });
    return result.reason === 'not_found'
      ? c.json({ error: 'not_found' }, 404)
      : c.json({ error: result.reason }, 409);
  });

  // The kids a kid can send money to, for the preview's "Send money" dialog (ADR 0021, ADR 0022).
  // Same answer as GET /api/me/transfer-recipients, with the sender as a URL parameter because the
  // caller is a parent. A parent id, a deactivated kid or an unknown id all give 404.
  rewards.get('/kids/:id/transfer-recipients', async (c) => {
    const kidId = parseId(c.req.param('id'));
    if (kidId === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [kidId])).has(kidId)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json({ recipients: await listTransferRecipients(c.env.DB, kidId) });
  });

  // A parent taps "Send money" for a kid from "View as kid" (ADR 0022). It makes the same pending
  // transfer the kid's own tap would, so it still waits for approval, but it is stamped with the
  // parent's id (requested_by) so the history says who acted. Body: { toKidId, amountCents,
  // comment?, clientId }.
  rewards.post('/kids/:id/transfers', async (c) => {
    const kidId = parseId(c.req.param('id'));
    if (kidId === null) return c.json({ error: 'invalid_input' }, 400);
    const body = parseTransferBody(await c.req.json().catch(() => null));
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [kidId])).has(kidId)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return sendTransfer(c, kidId, body, push, c.get('actor').id);
  });

  // A parent taps "Cancel" on a kid's pending transfer from "View as kid": the same take-back the
  // kid has. The transfer must have been sent by that kid, so a mismatched pair gives 404. Once
  // decided it answers 409 not_pending.
  rewards.post('/kids/:id/transfers/:transferId/cancel', async (c) => {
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

  return rewards;
}
