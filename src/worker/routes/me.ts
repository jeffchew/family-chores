// Routes for "the person making this request": /api/me/*. Permanent.
//
// Why under /api/me: ADR 0003 says kid-facing routes never accept a user id. The id comes from
// the session (c.get('actor')), so there is nothing a kid could change in the URL to reach a
// sibling's data. Any signed-in person, parent or kid, may call these. They are mounted behind
// requireSession in src/worker/index.ts.
import { Hono } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import type { AppContext } from '../bindings';
import { MAX_TIER_LABEL_LENGTH } from '../domain/choreTiers';
import { randomToken, sha256Hex } from '../services/crypto';
import {
  DEMO_PERSONAS,
  DEMO_SESSION_TTL_SECONDS,
  isDemoMode,
  parseDemoPersona,
} from '../services/demo';
import { deviceLabel } from '../services/deviceLabel';
import { nowSeconds, SESSION_COOKIE } from '../middleware';
import { notifyChoreSubmitted, runPushInBackground } from '../services/notify';
import { silentPushSender, type PushSender } from '../services/push';
import { cancelBonusRequest, listKidPendingBonusRequests } from '../repositories/bonusRequests';
import {
  getKidChore,
  listKidChoresOnDay,
  listCurrentKidChores,
  refreshKidOccurrences,
} from '../repositories/choreOccurrences';
import {
  listPendingChoreDates,
  submitChore,
  withdrawSubmission,
} from '../repositories/choreSubmissions';
import { getTimeZone, localDate, resolveChoreDate } from '../domain/recurrence';
import { getKidInsights, getKidInvestmentInsights } from '../repositories/insights';
import { getKidAchievementsSummary } from '../repositories/achievements';
import { getKidBalanceWithInvestments, listKidInvestments } from '../repositories/investments';
import { getKidSavingsSummary } from '../repositories/savings';
import { deletePushTokensForSession, upsertPushToken } from '../repositories/pushTokens';
import { cancelRedemption } from '../repositories/redemptions';
import {
  insertSession,
  listSessionsForUser,
  pruneStaleSessions,
  revokeSession,
} from '../repositories/sessions';
import { findActiveUserByEmail } from '../repositories/users';
import { cancelTransfer, listTransferRecipients } from '../repositories/transfers';
import { deleteAvatar, getAvatarVersion } from '../repositories/avatars';
import { kidCanViewRewardImage } from '../repositories/rewardImages';
import { parseKidInsightsRange } from './adminInsights';
import {
  handleClaimChoreBadge,
  handleClaimCountdownChallenge,
  handleClaimHabitMonth,
  handleClaimHabitWeek,
  parseClaimHabitMonthBody,
  parseClaimHabitWeekBody,
} from './validation/achievementInput';
import { saveUploadedAvatar, sendAvatar, sendRewardImage } from './validation/avatarInput';
import { parseBonusRequestBody, submitBonusRequest } from './validation/bonusRequestInput';
import {
  handleBuyInvestment,
  handleCancelInvestment,
  handleDismissGiftedInvestment,
  handleRedeemInvestment,
  parseBuyInvestmentBody,
  parseRedeemInvestmentBody,
} from './validation/investmentInput';
import {
  handleDepositToSavings,
  handleRedeemSavingsInterest,
  handleSetAutoSave,
  handleWithdrawFromSavings,
  parseAutoSaveBody,
  parseSavingsTransferBody,
} from './validation/savingsInput';
import {
  buyReward,
  kidHomePayload,
  kidShopPayload,
  parseRewardBuyBody,
  resolveShopDate,
} from './validation/redemptionInput';
import { parseTransferBody, sendTransfer } from './validation/transferInput';

// FCM registration tokens are opaque ASCII strings (usually ~150 characters). Bounds stop an
// empty value, whitespace, or an oversized body.
const MIN_PUSH_TOKEN_LENGTH = 10;
const MAX_PUSH_TOKEN_LENGTH = 512;

/** Validates a device FCM token from a request body. Returns the trimmed token or null. */
function parsePushToken(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const token = raw.trim();
  if (
    token.length < MIN_PUSH_TOKEN_LENGTH ||
    token.length > MAX_PUSH_TOKEN_LENGTH ||
    /\s/.test(token)
  ) {
    return null;
  }
  return token;
}

export function createMeRoutes(push: PushSender = silentPushSender): Hono<AppContext> {
  const me = new Hono<AppContext>();

  // Who am I? The web app calls this on start to decide between the sign-in screen and the app.
  // avatarVersion is when my picture was saved, or null if I have none (ADR 0026).
  // timeZone lets the browser format dates in the same household zone the Worker enforces.
  me.get('/', async (c) => {
    const { id, role, displayName } = c.get('actor');
    const demo = isDemoMode(c.env);
    const demoPersona = demo
      ? DEMO_PERSONAS.find((p) => p.role === role && p.displayName === displayName)?.key
      : undefined;
    return c.json({
      id,
      role,
      displayName,
      avatarVersion: await getAvatarVersion(c.env.DB, id),
      timeZone: getTimeZone(),
      ...(demo ? { isDemo: true, ...(demoPersona ? { demoPersona } : {}) } : {}),
    });
  });

  // Instant persona switch for demo mode (ADR 0037). Returns 404 outside demo mode.
  me.post('/demo-switch', async (c) => {
    if (!isDemoMode(c.env)) return c.json({ error: 'not_found' }, 404);
    const body: unknown = await c.req.json().catch(() => null);
    const input =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const persona = parseDemoPersona(input.persona);
    if (!persona) return c.json({ error: 'invalid_input' }, 400);

    const user = await findActiveUserByEmail(c.env.DB, persona.email);
    if (!user) return c.json({ error: 'demo_unavailable' }, 503);

    const now = nowSeconds();
    const token = randomToken();
    await revokeSession(c.env.DB, c.get('actor').id, c.get('sessionHash'), now);
    await insertSession(c.env.DB, {
      idHash: await sha256Hex(token),
      userId: user.id,
      deviceLabel: deviceLabel(c.req.header('User-Agent') ?? null),
      now,
      expiresAt: now + DEMO_SESSION_TTL_SECONDS,
    });
    c.executionCtx.waitUntil(
      pruneStaleSessions(c.env.DB, now).catch((err) => console.error('session prune failed', err)),
    );
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'Strict',
      maxAge: DEMO_SESSION_TTL_SECONDS,
      prefix: 'host',
    });
    return c.json({
      ok: true,
      user: { id: user.id, displayName: user.displayName, role: user.role },
    });
  });

  // My profile picture (ADR 0026). Parent and kid alike: everyone has one of their own.
  me.get('/avatar', (c) => sendAvatar(c, c.get('actor').id));
  me.put('/avatar', (c) => {
    if (isDemoMode(c.env)) return c.json({ error: 'demo_uploads_disabled' }, 403);
    return saveUploadedAvatar(c, c.get('actor').id);
  });
  me.delete('/avatar', async (c) => {
    if (isDemoMode(c.env)) return c.json({ error: 'demo_uploads_disabled' }, 403);
    await deleteAvatar(c.env.DB, c.get('actor').id);
    return c.json({ ok: true });
  });

  // Register this phone's FCM push token for the current session (ADR 0028). Both parents and
  // kids register their own device. Upserting on `token` reassigns a shared phone to whoever
  // signed in last.
  me.put('/push-token', async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const input =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const token = parsePushToken(input.token);
    if (!token) return c.json({ error: 'invalid_input' }, 400);
    await upsertPushToken(c.env.DB, {
      token,
      userId: c.get('actor').id,
      sessionHash: c.get('sessionHash'),
      now: nowSeconds(),
    });
    return c.json({ ok: true });
  });

  // Unregister push notifications for this device/session (ADR 0028). Accepts an optional
  // { token } body; omitting it clears every token tied to the current session.
  me.delete('/push-token', async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    let token: string | undefined;
    if (body !== null) {
      if (typeof body !== 'object' || Array.isArray(body)) {
        return c.json({ error: 'invalid_input' }, 400);
      }
      const raw = (body as Record<string, unknown>).token;
      if (raw !== undefined && raw !== null) {
        const parsed = parsePushToken(raw);
        if (!parsed) return c.json({ error: 'invalid_input' }, 400);
        token = parsed;
      }
    }
    await deletePushTokensForSession(c.env.DB, c.get('sessionHash'), token);
    return c.json({ ok: true });
  });

  // My signed-in devices, with a flag for the one making this request ("this device").
  me.get('/sessions', async (c) => {
    const sessions = await listSessionsForUser(c.env.DB, c.get('actor').id, nowSeconds());
    const current = c.get('sessionHash');
    return c.json({ sessions: sessions.map((s) => ({ ...s, current: s.id === current })) });
  });

  // Sign one of my own devices out. Scoped to my id in the query, so another person's session
  // id gives the same 404 as an id that does not exist.
  me.delete('/sessions/:id', async (c) => {
    const ok = await revokeSession(c.env.DB, c.get('actor').id, c.req.param('id'), nowSeconds());
    return ok ? c.json({ ok: true }) : c.json({ error: 'not_found' }, 404);
  });

  // My open chores. The list is brought up
  // to date first, because occurrences are created lazily on read (spec 5.3). A parent has no
  // chores of their own, so they get an empty list and nothing is generated for them.
  // Optional ?date=YYYY-MM-DD looks back at an earlier day (today and the 30 days before it,
  // ADR 0012). A past day is read-only and shows done and missed chores too.
  me.get('/chores', async (c) => {
    const actor = c.get('actor');
    const now = new Date();
    const day = resolveChoreDate(c.req.query('date'), now);
    if (day === null) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid')
      return c.json({ chores: [], pendingDates: [], pendingBonusRequests: [] });
    await refreshKidOccurrences(c.env.DB, actor.id, now, day);
    const [chores, pendingDates, pendingBonusRequests] = await Promise.all([
      day === localDate(now)
        ? listCurrentKidChores(c.env.DB, actor.id, now)
        : listKidChoresOnDay(c.env.DB, actor.id, day),
      listPendingChoreDates(c.env.DB, actor.id, now),
      listKidPendingBonusRequests(c.env.DB, actor.id),
    ]);
    return c.json({ chores, pendingDates, pendingBonusRequests });
  });

  // One of my chores. Scoped to my id in the query, so a sibling's occurrence id gives the same
  // 404 as an id that does not exist.
  me.get('/chores/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const chore = Number.isInteger(id) ? await getKidChore(c.env.DB, c.get('actor').id, id) : null;
    return chore ? c.json(chore) : c.json({ error: 'not_found' }, 404);
  });

  // "I did it": hand one of my open chores to a parent for approval (spec 5.5). Kids only. The kid
  // id comes from the session and is part of the lookup, so a sibling's occurrence id gives the
  // same 404 as a made-up one (ADR 0003). A parent has no chores, so they get that 404 too (not
  // 403, which would tell a parent the route exists for someone else).
  // Body: { clientId, comment? }. clientId is made up by the device once per tap, so a retry or a
  // double tap is applied only once and answers 200 instead of 201.
  me.post('/chores/:id/submit', async (c) => {
    const actor = c.get('actor');
    const id = Number(c.req.param('id'));
    const body: unknown = await c.req.json().catch(() => null);
    const input =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const clientId = typeof input.clientId === 'string' ? input.clientId : '';
    // A device-made random id. The bounds stop an empty value and an oversized one.
    if (clientId.length < 8 || clientId.length > 64) return c.json({ error: 'invalid_input' }, 400);
    const rawComment = input.comment;
    if (rawComment !== undefined && rawComment !== null && typeof rawComment !== 'string') {
      return c.json({ error: 'invalid_input' }, 400);
    }
    const comment = typeof rawComment === 'string' ? rawComment.trim() : '';
    if (comment.length > 500) return c.json({ error: 'invalid_input' }, 400);
    const rawTierLabel = input.tierLabel;
    if (rawTierLabel !== undefined && rawTierLabel !== null && typeof rawTierLabel !== 'string') {
      return c.json({ error: 'invalid_input' }, 400);
    }
    const tierLabel = typeof rawTierLabel === 'string' ? rawTierLabel.trim() : '';
    if (tierLabel.length > MAX_TIER_LABEL_LENGTH) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid' || !Number.isInteger(id)) return c.json({ error: 'not_found' }, 404);

    const now = new Date();
    // submitChore enforces the 7-day late window and archived check directly in SQL (ADR 0014),
    // so no extra refreshKidOccurrences round-trip is needed on submit.
    const result = await submitChore(c.env.DB, {
      kidId: actor.id,
      occurrenceId: id,
      clientId,
      comment: comment === '' ? null : comment,
      tierLabel: tierLabel === '' ? null : tierLabel,
      now,
    });
    if (result.ok) {
      if (!result.replay) {
        runPushInBackground(
          c,
          notifyChoreSubmitted(c.env.DB, push, { submissionId: result.submissionId }),
        );
      }
      return c.json({ id: result.submissionId, replay: result.replay }, result.replay ? 200 : 201);
    }
    if (result.reason === 'not_found') return c.json({ error: 'not_found' }, 404);
    if (
      result.reason === 'note_required' ||
      result.reason === 'tier_required' ||
      result.reason === 'invalid_tier'
    ) {
      return c.json({ error: result.reason }, 400);
    }
    // The chore is not open, or the cap is used up. Both are a conflict with its current state.
    return c.json({ error: result.reason }, 409);
  });

  // "Undo": take back one of my own submissions that is still waiting for a parent (ADR 0014), for
  // a tap made by mistake. Kids only, and the kid id comes from the session and is part of the
  // lookup, so a sibling's submission id gives the same 404 as a made-up one (ADR 0003). Once a
  // parent has decided it, the answer is 409 not_pending and nothing changes. The row is kept as
  // history and frees its slot, so the chore can be sent again.
  me.post('/submissions/:id/withdraw', async (c) => {
    const actor = c.get('actor');
    const id = Number(c.req.param('id'));
    if (actor.role !== 'kid' || !Number.isInteger(id)) return c.json({ error: 'not_found' }, 404);
    const result = await withdrawSubmission(c.env.DB, {
      submissionId: id,
      kidId: actor.id,
      now: new Date(),
    });
    if (result.ok) return c.json({ ok: true });
    return result.reason === 'not_found'
      ? c.json({ error: 'not_found' }, 404)
      : c.json({ error: result.reason }, 409);
  });

  // "Request bonus": ask a parent for an ad-hoc bonus amount (for example cashing in physical
  // coins). Kids only: the kid id comes from the session, and a parent gets 404 (a parent
  // previewing a kid uses /api/admin/kids/:id/bonus-requests, ADR 0022).
  // Body: { clientId, amountCents, comment }.
  me.post('/bonus-requests', async (c) => {
    const actor = c.get('actor');
    const body = parseBonusRequestBody(await c.req.json().catch(() => null));
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return submitBonusRequest(c, actor.id, body, push);
  });

  // "Cancel": take back one of my own bonus requests that is still waiting for a parent. Kids only,
  // and the kid id is part of the lookup, so a sibling's request id gives the same 404 as a
  // made-up one (ADR 0003). Once decided it answers 409 not_pending.
  me.post('/bonus-requests/:id/cancel', async (c) => {
    const actor = c.get('actor');
    const id = Number(c.req.param('id'));
    if (actor.role !== 'kid' || !Number.isInteger(id)) return c.json({ error: 'not_found' }, 404);
    const result = await cancelBonusRequest(c.env.DB, {
      bonusRequestId: id,
      kidId: actor.id,
      now: new Date(),
    });
    if (result.ok) return c.json({ ok: true });
    return result.reason === 'not_found'
      ? c.json({ error: 'not_found' }, 404)
      : c.json({ error: result.reason }, 409);
  });

  // My shop: the rewards offered to me and whether MY shop is open (the switch is per kid, ADR
  // 0011). A parent has no shop, so they get an empty list. The kid id
  // comes from the session, so a sibling's rewards cannot be reached (ADR 0003).
  // Optional ?date=YYYY-MM-DD shows an earlier day's purchases (today and the 30 days before it,
  // ADR 0022); pending and bought are for that day.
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

  // Reward photo (ADR 0044). Parents can read any reward's photo (including archived items in
  // history or View as kid). Kids can only read photos for rewards offered to them or referenced
  // by their own redemptions or savings goals (ADR 0003 sibling isolation); anything else is 404.
  me.get('/rewards/:id/image', async (c) => {
    const rawId = c.req.param('id');
    const id = /^\d{1,9}$/.test(rawId) && Number(rawId) > 0 ? Number(rawId) : null;
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    const actor = c.get('actor');
    if (actor.role !== 'parent' && !(await kidCanViewRewardImage(c.env.DB, actor.id, id))) {
      return c.json({ error: 'not_found' }, 404);
    }
    return sendRewardImage(c, id);
  });

  // "Buy": ask a parent for one reward (spec 5.7, ADR 0019). The price is reserved at once, so it
  // cannot be spent twice, and a parent approves or refuses it later. Kids only. The kid id comes
  // from the session and is part of the lookup, so a sibling's reward gives the same 404 as a
  // made-up one (ADR 0003). A parent has no shop, so they get that 404 too.
  // Body: { clientId, comment?, date? }, made up by the device once per tap, so a retry or a
  // double tap is applied only once and answers 200 instead of 201. `date` is an earlier day (up
  // to 7 back) for a purchase the kid forgot to ask for (ADR 0022).
  me.post('/rewards/:id/request', async (c) => {
    const actor = c.get('actor');
    const id = Number(c.req.param('id'));
    const body = parseRewardBuyBody(await c.req.json().catch(() => null), new Date());
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid' || !Number.isInteger(id)) return c.json({ error: 'not_found' }, 404);
    return buyReward(c, { kidId: actor.id, rewardId: id, body }, push);
  });

  // "Cancel": take back one of my own purchases that is still waiting for a parent, which frees
  // the reserved money. Kids only, and the kid id is part of the lookup, so a sibling's request id
  // gives the same 404 as a made-up one (ADR 0003). Once a parent has decided it, the answer is
  // 409 not_pending and nothing changes.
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

  // The kids I can send money to: every other active kid, as id and display name only, never a
  // balance or history (ADR 0003, ADR 0021). Kids only; a parent gets the same 404 as the other
  // transfer routes.
  me.get('/transfer-recipients', async (c) => {
    const actor = c.get('actor');
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return c.json({ recipients: await listTransferRecipients(c.env.DB, actor.id) });
  });

  // "Send money": ask a parent to move some of my money to the other kid (spec 5.9, ADR 0021). The
  // amount is reserved at once, so it cannot be spent twice, and a parent approves or refuses it
  // later. Kids only: the sender id comes from the session, and a parent (even previewing a kid)
  // gets a 404. A recipient who is not another active kid also gets a 404.
  // Body: { toKidId, amountCents, comment?, clientId }, made up by the device once per tap, so a
  // retry or a double tap is applied only once and answers 200 instead of 201.
  me.post('/transfers', async (c) => {
    const actor = c.get('actor');
    const body = parseTransferBody(await c.req.json().catch(() => null));
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return sendTransfer(c, actor.id, body, push);
  });

  // "Cancel": take back one of my own transfers that is still waiting for a parent, which frees the
  // reserved money. Kids only, and the sender id is part of the lookup, so the recipient's or a
  // sibling's transfer id gives the same 404 as a made-up one (ADR 0003). Once a parent has
  // decided it, the answer is 409 not_pending and nothing changes.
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

  // My Savings account summary, projected weekly interest, and claimable weeks (ADR 0035).
  // Always available even when shop_open = 0.
  me.get('/savings', async (c) => {
    const actor = c.get('actor');
    if (actor.role !== 'kid') {
      return c.json({
        balanceCents: 0,
        reservedCents: 0,
        availableCents: 0,
        savingsCents: 0,
        weeklyRateBps: 100,
        interestCapCents: 50_000,
        currentWeekKey: localDate(new Date()),
        currentWeekStart: nowSeconds(),
        currentWeekAvgCents: 0,
        projectedInterestCents: 0,
        nextPayoutAt: nowSeconds(),
        claimableWeeks: [],
        unclaimedInterestCents: 0,
        unclaimedWeeksCount: 0,
        lifetimeInterestCents: 0,
        autoSave: { mode: 'off', value: 0 },
        serverNow: nowSeconds(),
        recentActivity: [],
      });
    }
    return c.json(await getKidSavingsSummary(c.env.DB, actor.id));
  });

  // Update my Auto-Save / Auto-Sweep rule for Savings (#28). Kids only.
  me.put('/savings/auto-save', async (c) => {
    const actor = c.get('actor');
    const config = parseAutoSaveBody(await c.req.json().catch(() => null));
    if (!config) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return handleSetAutoSave(c, { kidId: actor.id, config });
  });

  // Deposit Spendable -> Savings immediately with no parent approval (ADR 0035).
  me.post('/savings/deposit', async (c) => {
    const actor = c.get('actor');
    const body = parseSavingsTransferBody(await c.req.json().catch(() => null));
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return handleDepositToSavings(c, { kidId: actor.id, actorId: actor.id, body });
  });

  // Withdraw Savings -> Spendable immediately with no parent approval (ADR 0035).
  me.post('/savings/withdraw', async (c) => {
    const actor = c.get('actor');
    const body = parseSavingsTransferBody(await c.req.json().catch(() => null));
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return handleWithdrawFromSavings(c, { kidId: actor.id, actorId: actor.id, body });
  });

  // Claim all completed unclaimed weekly Savings interest straight into Savings (ADR 0035).
  me.post('/savings/redeem-interest', async (c) => {
    const actor = c.get('actor');
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return handleRedeemSavingsInterest(c, { kidId: actor.id, actorId: actor.id });
  });

  // My Time Vault (CD) investments (ADR 0034). Always available even when shop_open = 0.
  me.get('/investments', async (c) => {
    const actor = c.get('actor');
    if (actor.role !== 'kid') {
      return c.json({
        balanceCents: 0,
        reservedCents: 0,
        availableCents: 0,
        savingsCents: 0,
        investingCents: 0,
        readyInvestmentsCount: 0,
        lifetimeBonusCents: 0,
        maxActive: 10,
        serverNow: nowSeconds(),
        active: [],
      });
    }
    return c.json(await listKidInvestments(c.env.DB, actor.id));
  });

  // Open a new preset Time Vault (CD) immediately without parent approval (ADR 0034, ADR 0035).
  me.post('/investments', async (c) => {
    const actor = c.get('actor');
    const body = parseBuyInvestmentBody(await c.req.json().catch(() => null));
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return handleBuyInvestment(c, { kidId: actor.id, actorId: actor.id, body });
  });

  // Redeem a matured Time Vault (CD) to either Spendable (default) or Savings (ADR 0035).
  me.post('/investments/:id/redeem', async (c) => {
    const actor = c.get('actor');
    const id = Number(c.req.param('id'));
    const rawText = await c.req.text();
    let parsedRaw: unknown = null;
    if (rawText.trim() !== '') {
      try {
        parsedRaw = JSON.parse(rawText);
      } catch {
        return c.json({ error: 'invalid_input' }, 400);
      }
    }
    const body = parseRedeemInvestmentBody(parsedRaw);
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid' || !Number.isInteger(id) || id <= 0) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleRedeemInvestment(c, {
      investmentId: id,
      kidId: actor.id,
      actorId: actor.id,
      destination: body.destination,
    });
  });

  // Cancel an unmatured Time Vault (CD) early, returning principal and forfeiting the bonus.
  me.post('/investments/:id/cancel', async (c) => {
    const actor = c.get('actor');
    const id = Number(c.req.param('id'));
    if (actor.role !== 'kid' || !Number.isInteger(id) || id <= 0) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleCancelInvestment(c, { investmentId: id, kidId: actor.id, actorId: actor.id });
  });

  // Dismiss a parent-gifted Time Vault banner from my Home screen (ADR 0045). Kids only; scoped
  // strictly to actor.id so siblings get 404. Never touches money or the Time Vault itself.
  me.post('/investments/:id/dismiss-gift', async (c) => {
    const actor = c.get('actor');
    const id = Number(c.req.param('id'));
    if (actor.role !== 'kid' || !Number.isInteger(id) || id <= 0) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleDismissGiftedInvestment(c, { investmentId: id, kidId: actor.id });
  });

  // My Home history (ADR 0016, 0018, 0019): my chores, reward requests, transfers and bonus
  // requests waiting for a parent, plus the ones decided in the last 30 days. The kid id comes
  // from the session, so a sibling's items cannot be reached (ADR 0003).
  // A parent has no chores or purchases of their own, so they get empty lists.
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

  // My personal progress insights (ADR 0031): streak, weekly earnings delta, savings rate,
  // balance journey, category mix, top chores, and spending breakdown. Scoped strictly to the
  // signed-in session (ADR 0003). Parents have no kid data of their own, so getKidInsights
  // returns zeroed metrics cleanly.
  me.get('/insights', async (c) => {
    const range = parseKidInsightsRange(c.req.query('days'));
    if (!range) return c.json({ error: 'invalid_input' }, 400);
    return c.json(await getKidInsights(c.env.DB, c.get('actor').id, { range }));
  });

  // My personal Investments insights tab (ADR 0034): active vaults, duration breakdown, past vaults.
  me.get('/insights/investments', async (c) => {
    return c.json(await getKidInvestmentInsights(c.env.DB, c.get('actor').id));
  });

  // My weekly habits, per-chore achievement badges, and countdown challenges (ADR 0036).
  // Strictly scoped to the signed-in kid (ADR 0003).
  me.get('/achievements', async (c) => {
    const actor = c.get('actor');
    const now = nowSeconds();
    if (actor.role !== 'kid') {
      const today = localDate(new Date(now * 1000));
      return c.json({
        today,
        currentWeekStart: today,
        currentWeekEnd: today,
        habits: [],
        monthlyHabits: [],
        badges: [],
        challenges: [],
        readyToClaimCount: 0,
        readyToClaimCents: 0,
        totalEarnedCount: 0,
        totalEarnedBonusCents: 0,
      });
    }
    return c.json(await getKidAchievementsSummary(c.env.DB, actor.id, now));
  });

  me.post('/achievements/claim-habit-week', async (c) => {
    const actor = c.get('actor');
    const body = parseClaimHabitWeekBody(await c.req.json().catch(() => null));
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return handleClaimHabitWeek(c, {
      kidId: actor.id,
      actorId: actor.id,
      templateId: body.templateId,
      weekStart: body.weekStart,
    });
  });

  me.post('/achievements/claim-habit-month', async (c) => {
    const actor = c.get('actor');
    const body = parseClaimHabitMonthBody(await c.req.json().catch(() => null));
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return handleClaimHabitMonth(c, {
      kidId: actor.id,
      actorId: actor.id,
      templateId: body.templateId,
      monthKey: body.monthKey,
    });
  });

  me.post('/achievements/claim-badge/:badgeId', async (c) => {
    const actor = c.get('actor');
    const badgeId = Number(c.req.param('badgeId'));
    if (!Number.isInteger(badgeId) || badgeId <= 0) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return handleClaimChoreBadge(c, {
      kidId: actor.id,
      actorId: actor.id,
      badgeId,
    });
  });

  me.post('/achievements/claim-challenge/:challengeId', async (c) => {
    const actor = c.get('actor');
    const challengeId = Number(c.req.param('challengeId'));
    if (!Number.isInteger(challengeId) || challengeId <= 0) {
      return c.json({ error: 'invalid_input' }, 400);
    }
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return handleClaimCountdownChallenge(c, {
      kidId: actor.id,
      actorId: actor.id,
      challengeId,
    });
  });

  // Sign out of this device: revoke the session (which also deletes its push tokens) and drop the
  // cookie.
  me.post('/logout', async (c) => {
    const sessionHash = c.get('sessionHash');
    await revokeSession(c.env.DB, c.get('actor').id, sessionHash, nowSeconds());
    deleteCookie(c, SESSION_COOKIE, { prefix: 'host' });
    return c.json({ ok: true });
  });

  return me;
}
