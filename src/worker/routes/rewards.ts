// Routes for rewards, per-kid shops, reward photos, and redemptions (ADR 0010, ADR 0011,
// ADR 0019, ADR 0022, ADR 0044): `/api/me/{rewards*,redemptions*}` and
// `/api/admin/{rewards*,kids/:id/{shop,rewards*,redemptions*}}`. Permanent.
import { Hono, type Context } from 'hono';
import { LEGACY_SOUND_MAP } from '../../shared/legacySounds';
import { BUILTIN_SOUND_KEYS, CUSTOM_SOUND_KEY_RE, RANDOM_SOUND } from '../../shared/soundCatalog';
import type { AppContext } from '../bindings';
import { nowSeconds } from '../domain/clock';
import { MAX_GOAL_CENTS } from '../domain/goals';
import { resolveBuyDate, resolveChoreDate } from '../domain/recurrence';
import {
  cancelRedemption,
  getKidShopState,
  listPendingRewardDates,
  requestRedemption,
} from '../repositories/redemptions';
import {
  activeRewardExists,
  deleteRewardImage,
  kidCanViewRewardImage,
} from '../repositories/rewardImages';
import {
  archiveReward,
  createReward,
  getReward,
  isShopOpenForKid,
  listKidRewards,
  listKidShops,
  listRewards,
  setKidShopOpen,
  updateReward,
  type RewardInput,
} from '../repositories/rewards';
import { findActiveKidIds } from '../repositories/users';
import { isDemoMode } from '../services/demo';
import { notifyRewardRequested, runPushInBackground } from '../services/notify';
import { silentPushSender, type PushSender } from '../services/push';
import {
  asObject,
  ICON_KEY,
  isIntBetween,
  MAX_DESCRIPTION,
  MAX_ICON_LENGTH,
  MAX_TITLE,
  parseClientCommentBody,
  parseId,
} from './helpers';
import { saveUploadedRewardImage, sendRewardImage } from './media';

// Largest reward price ($10,000.00), matching MAX_GOAL_CENTS so big-ticket savings goals work.
export const MAX_REWARD_PRICE_CENTS = MAX_GOAL_CENTS;

const MAX_DAILY_LIMIT = 50;
const MAX_KIDS_PER_REWARD = 10;
const REWARD_SOUNDS: ReadonlySet<string> = new Set([
  ...BUILTIN_SOUND_KEYS,
  RANDOM_SOUND,
  ...Object.keys(LEGACY_SOUND_MAP),
]);
const MAX_SOUND_KEY_LENGTH = 40;

interface BuyBody {
  clientId: string;
  comment: string | null;
  day?: string;
}

function isValidRewardSound(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_SOUND_KEY_LENGTH) return false;
  return REWARD_SOUNDS.has(value) || CUSTOM_SOUND_KEY_RE.test(value);
}

function parseRewardBuyBody(raw: unknown, now: Date): BuyBody | null {
  const common = parseClientCommentBody(raw);
  if (!common) return null;
  const date = (raw as Record<string, unknown>).date;
  if (date === undefined || date === null) return common;
  const day = resolveBuyDate(date, now);
  return day === null ? null : { ...common, day };
}

function resolveShopDate(raw: string | undefined, now: Date): string | null {
  return resolveChoreDate(raw, now);
}

async function buyReward(
  c: Context<AppContext>,
  input: { kidId: number; rewardId: number; body: BuyBody },
  push: PushSender,
  requestedBy?: number,
): Promise<Response> {
  const result = await requestRedemption(c.env.DB, {
    kidId: input.kidId,
    rewardId: input.rewardId,
    clientId: input.body.clientId,
    comment: input.body.comment,
    now: new Date(),
    requestedBy,
    day: input.body.day,
  });
  if (result.ok) {
    if (!result.replay) {
      runPushInBackground(
        c,
        notifyRewardRequested(c.env.DB, push, {
          redemptionId: result.redemptionId,
          excludeParentId: requestedBy,
        }),
      );
    }
    return c.json({ id: result.redemptionId, replay: result.replay }, result.replay ? 200 : 201);
  }
  return result.reason === 'not_found'
    ? c.json({ error: 'not_found' }, 404)
    : c.json({ error: result.reason }, 409);
}

async function kidShopPayload(db: D1Database, kidId: number, day: string) {
  const [rewards, shopEnabled, state, pendingDates] = await Promise.all([
    listKidRewards(db, kidId),
    isShopOpenForKid(db, kidId),
    getKidShopState(db, kidId, day),
    listPendingRewardDates(db, kidId),
  ]);
  return { rewards, shopEnabled, ...state, pendingDates };
}

function parseRewardRequest(body: Record<string, unknown>): Omit<RewardInput, 'now'> | null {
  const { title, description, priceCents, dailyLimit, oneTime, icon, sound, kidIds } = body;
  if (typeof title !== 'string') return null;
  const cleanTitle = title.trim();
  if (cleanTitle.length < 1 || cleanTitle.length > MAX_TITLE) return null;

  const cleanDescription = description === undefined ? '' : description;
  if (typeof cleanDescription !== 'string') return null;
  if (cleanDescription.trim().length > MAX_DESCRIPTION) return null;

  if (!isIntBetween(priceCents, 1, MAX_REWARD_PRICE_CENTS)) return null;

  if (oneTime !== undefined && typeof oneTime !== 'boolean') return null;
  const cleanOneTime = oneTime === true;
  const cleanLimit = cleanOneTime ? 1 : dailyLimit === undefined ? 1 : dailyLimit;
  if (!cleanOneTime && !isIntBetween(cleanLimit, 1, MAX_DAILY_LIMIT)) return null;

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

/** Signed-in kid's own shop & redemption routes mounted at `/api/me`. */
export function createMeRewardRoutes(push: PushSender = silentPushSender): Hono<AppContext> {
  const me = new Hono<AppContext>();

  me.get('/rewards', async (c) => {
    const actor = c.get('actor');
    const day = resolveShopDate(c.req.query('date'), new Date());
    if (day === null) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') {
      return c.json({
        rewards: [],
        shopEnabled: true,
        availableCents: 0,
        reservedCents: 0,
        pending: [],
        bought: [],
      });
    }
    return c.json(await kidShopPayload(c.env.DB, actor.id, day));
  });

  me.get('/rewards/:id/image', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    const actor = c.get('actor');
    if (actor.role !== 'parent' && !(await kidCanViewRewardImage(c.env.DB, actor.id, id))) {
      return c.json({ error: 'not_found' }, 404);
    }
    return sendRewardImage(c, id);
  });

  me.post('/rewards/:id/request', async (c) => {
    const actor = c.get('actor');
    const id = Number(c.req.param('id'));
    const body = parseRewardBuyBody(await c.req.json().catch(() => null), new Date());
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid' || !Number.isInteger(id)) return c.json({ error: 'not_found' }, 404);
    return buyReward(c, { kidId: actor.id, rewardId: id, body }, push);
  });

  me.post('/redemptions/:id/cancel', async (c) => {
    const actor = c.get('actor');
    const id = Number(c.req.param('id'));
    if (actor.role !== 'kid' || !Number.isInteger(id)) return c.json({ error: 'not_found' }, 404);
    const result = await cancelRedemption(c.env.DB, {
      redemptionId: id,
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

/** Parent reward management and View-as-kid shop routes mounted at `/api/admin`. */
export function createAdminRewardRoutes(push: PushSender = silentPushSender): Hono<AppContext> {
  const rewards = new Hono<AppContext>();

  rewards.get('/rewards', async (c) =>
    c.json({
      rewards: await listRewards(c.env.DB),
      shops: await listKidShops(c.env.DB),
    }),
  );

  rewards.get('/rewards/:id', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    const reward = await getReward(c.env.DB, id);
    return reward ? c.json({ reward }) : c.json({ error: 'not_found' }, 404);
  });

  rewards.post('/rewards', async (c) => {
    const body = asObject(await c.req.json().catch(() => null));
    const input = body && parseRewardRequest(body);
    if (!input) return c.json({ error: 'invalid_input' }, 400);

    const activeKids = await findActiveKidIds(c.env.DB, input.kidIds);
    if (input.kidIds.some((id) => !activeKids.has(id))) {
      return c.json({ error: 'invalid_kid' }, 400);
    }
    const id = await createReward(c.env.DB, { ...input, now: nowSeconds() });
    return c.json({ id }, 201);
  });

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

  rewards.post('/rewards/:id/archive', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    return (await archiveReward(c.env.DB, id))
      ? c.json({ ok: true })
      : c.json({ error: 'not_found' }, 404);
  });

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

  rewards.get('/kids/:id/rewards', async (c) => {
    const id = parseId(c.req.param('id'));
    const day = resolveShopDate(c.req.query('date'), new Date());
    if (id === null || day === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json(await kidShopPayload(c.env.DB, id, day));
  });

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

  return rewards;
}
