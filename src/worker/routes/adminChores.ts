// Parent-only chore routes: /api/admin/chores (what the chore screen uses, ADR 0008) plus the
// lower-level /api/admin/templates and /api/admin/assignments. Permanent.
//
// Why a separate file from routes/admin.ts: that file is about people and devices, this one is
// about chores (spec section 5.2). Both are mounted at /api/admin in src/worker/index.ts, behind
// requireSession + requireRole('parent'), so a kid or an anonymous caller never reaches these
// handlers.
import { Hono } from 'hono';
import {
  ALLOWED_MONTHLY_TARGET_WEEKS,
  isStreakTheme,
  MAX_ACHIEVEMENT_BONUS_CENTS,
  MAX_WEEKLY_TARGET_DAYS,
  MIN_WEEKLY_TARGET_DAYS,
  type MonthlyTargetWeeks,
} from '../domain/achievements';
import type { AppContext } from '../bindings';
import { parseOptionalChoreCategory } from '../domain/categories';
import { MAX_TIER_LABEL_LENGTH, minTierValueCents, parseChoreTiers } from '../domain/choreTiers';
import { nowSeconds } from '../middleware';
import { notifyChoreSubmitted, runPushInBackground } from '../services/notify';
import { silentPushSender, type PushSender } from '../services/push';
import {
  isLocalDate,
  localDate,
  parseCadence,
  resolveChoreDate,
  type Cadence,
} from '../domain/recurrence';
import { listKidPendingBonusRequests } from '../repositories/bonusRequests';
import {
  archiveChore,
  createChore,
  getChore,
  listChores,
  updateChore,
  type ChoreInput,
} from '../repositories/chores';
import {
  createChoreAssignments,
  getChoreAssignment,
  listChoreAssignments,
  setChoreAssignmentArchived,
} from '../repositories/choreAssignments';
import {
  listKidChoresOnDay,
  listCurrentKidChores,
  refreshKidOccurrences,
} from '../repositories/choreOccurrences';
import {
  listPendingChoreDates,
  submitChore,
  withdrawSubmission,
} from '../repositories/choreSubmissions';
import { getKidBalanceWithInvestments, listKidInvestments } from '../repositories/investments';
import { getKidSavingsSummary } from '../repositories/savings';
import {
  handleBuyInvestment,
  handleCancelInvestment,
  handleDismissGiftedInvestment,
  handleGiftInvestment,
  handleRedeemInvestment,
  parseBuyInvestmentBody,
  parseGiftInvestmentBody,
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
import { kidHomePayload } from './validation/redemptionInput';
import { findActiveKidIds } from '../repositories/users';
import {
  createChoreTemplate,
  getChoreTemplate,
  listChoreTemplates,
  updateChoreTemplate,
  type ChoreTemplate,
} from '../repositories/choreTemplates';

// Sanity limits. They keep the screens readable and stop a typo (an extra zero) from turning
// into a large payout. The database only enforces the lower bounds.
export const MAX_TITLE = 80;
export const MAX_DESCRIPTION = 500;
export const MAX_VALUE_CENTS = 100_000; // $1,000.00
const MAX_PER_PERIOD_LIMIT = 50;
// An icon is a short kebab-case key such as "trash-can". The web app owns the list of icons it
// can draw (ADR 0009), so the Worker only checks the shape. An unknown key shows no icon.
export const ICON_KEY = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const MAX_ICON_LENGTH = 40;

// The helpers and limits below are exported so the reward routes follow the same rules.

// Route params arrive as strings. Anything that is not a positive whole number is rejected.
export function parseId(value: string): number | null {
  return /^\d{1,9}$/.test(value) && Number(value) > 0 ? Number(value) : null;
}

// True for a whole number between min and max (inclusive). Rejects strings, floats and NaN.
export function isIntBetween(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

// The editable fields of a template, as read from a request body.
type TemplateFields = Omit<ChoreTemplate, 'id'>;

/**
 * Applies the fields present in `body` on top of `base` and validates the result.
 * Create passes defaults as the base and update passes the current template, so both share
 * one set of rules.
 *
 * @returns The complete template fields, or null if any supplied field is invalid.
 */
function mergeTemplateFields(
  base: TemplateFields,
  body: Record<string, unknown>,
): TemplateFields | null {
  const merged = { ...base };
  if ('title' in body) {
    if (typeof body.title !== 'string') return null;
    merged.title = body.title.trim();
  }
  if ('description' in body) {
    if (typeof body.description !== 'string') return null;
    merged.description = body.description.trim();
  }
  if ('valueCents' in body) {
    if (!isIntBetween(body.valueCents, 0, MAX_VALUE_CENTS)) return null;
    merged.valueCents = body.valueCents;
  }
  if ('maxPerPeriod' in body) {
    if (!isIntBetween(body.maxPerPeriod, 1, MAX_PER_PERIOD_LIMIT)) return null;
    merged.maxPerPeriod = body.maxPerPeriod;
  }
  if ('icon' in body) {
    if (body.icon === null) merged.icon = null;
    else if (
      typeof body.icon === 'string' &&
      body.icon.length <= MAX_ICON_LENGTH &&
      ICON_KEY.test(body.icon)
    ) {
      merged.icon = body.icon;
    } else return null;
  }
  if ('category' in body) {
    const parsed = parseOptionalChoreCategory(body.category);
    if (parsed === undefined) return null;
    merged.category = parsed;
  }
  if ('requireNote' in body) {
    if (typeof body.requireNote !== 'boolean') return null;
    merged.requireNote = body.requireNote;
  }
  if ('tiers' in body) {
    const parsed = parseChoreTiers(body.tiers, MAX_VALUE_CENTS);
    if (parsed === undefined) return null;
    merged.tiers = parsed;
  }
  if (merged.tiers !== null) {
    merged.valueCents = minTierValueCents(merged.tiers);
  }
  if ('weeklyTargetDays' in body) {
    if (body.weeklyTargetDays === null) {
      merged.weeklyTargetDays = null;
    } else if (
      isIntBetween(body.weeklyTargetDays, MIN_WEEKLY_TARGET_DAYS, MAX_WEEKLY_TARGET_DAYS)
    ) {
      merged.weeklyTargetDays = body.weeklyTargetDays;
    } else return null;
  }
  if ('monthlyTargetWeeks' in body) {
    if (body.monthlyTargetWeeks === null) {
      merged.monthlyTargetWeeks = null;
    } else if (
      typeof body.monthlyTargetWeeks === 'number' &&
      (ALLOWED_MONTHLY_TARGET_WEEKS as readonly number[]).includes(body.monthlyTargetWeeks)
    ) {
      merged.monthlyTargetWeeks = body.monthlyTargetWeeks as MonthlyTargetWeeks;
    } else return null;
  }
  // A chore may have either a weekly streak goal OR a monthly streak goal, not both.
  if (merged.weeklyTargetDays !== null && merged.monthlyTargetWeeks !== null) return null;
  if ('streakTheme' in body) {
    if (body.streakTheme === null) merged.streakTheme = null;
    else if (isStreakTheme(body.streakTheme)) merged.streakTheme = body.streakTheme;
    else return null;
  }
  if ('weeklyBonusCents' in body) {
    if (!isIntBetween(body.weeklyBonusCents, 0, MAX_ACHIEVEMENT_BONUS_CENTS)) return null;
    merged.weeklyBonusCents = body.weeklyBonusCents;
  }
  if (merged.weeklyTargetDays === null && merged.monthlyTargetWeeks === null) {
    merged.weeklyBonusCents = 0;
    merged.streakTheme = null;
    merged.habitStartedOn = null;
  }
  if ('archived' in body) {
    if (typeof body.archived !== 'boolean') return null;
    merged.archived = body.archived;
  }
  // The title is required and trimmed. The description may be empty.
  if (merged.title.length < 1 || merged.title.length > MAX_TITLE) return null;
  if (merged.description.length > MAX_DESCRIPTION) return null;
  return merged;
}

// A request body must be a JSON object. Arrays, strings and null are all rejected.
export function asObject(body: unknown): Record<string, unknown> | null {
  return typeof body === 'object' && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : null;
}

// A household has two kids. The cap only stops a silly request from building a huge query.
const MAX_KIDS_PER_ASSIGNMENT = 10;

// What a valid create-assignment request turns into.
interface AssignmentRequest {
  templateId: number;
  kidIds: number[];
  kind: 'recurring' | 'adhoc';
  cadence: Cadence | null;
  startsOn: string;
  endsOn: string | null;
  dueOn: string | null;
}

/**
 * Validates a create-assignment body. Rules (spec 5.3):
 * - recurring needs a cadence and may have an end date, but no due date.
 * - ad-hoc has no cadence and no end date, and may have a due date.
 * - starts_on defaults to today (New York). End and due dates cannot be before it.
 *
 * @param today Injected so the default start is one place to change.
 * @returns The clean request, or null if anything is wrong.
 */
function parseAssignmentRequest(
  body: Record<string, unknown>,
  today: string,
): AssignmentRequest | null {
  const { templateId, kidIds, kind } = body;
  if (typeof templateId !== 'number' || !Number.isInteger(templateId) || templateId < 1)
    return null;
  if (!Array.isArray(kidIds) || kidIds.length < 1 || kidIds.length > MAX_KIDS_PER_ASSIGNMENT) {
    return null;
  }
  if (!kidIds.every((k) => typeof k === 'number' && Number.isInteger(k) && k >= 1)) return null;
  if (kind !== 'recurring' && kind !== 'adhoc') return null;

  // Missing and null both mean "not given". Anything else must be a real date.
  const optionalDate = (value: unknown): string | null | undefined =>
    value === undefined || value === null ? null : isLocalDate(value) ? value : undefined;
  const startsOn = body.startsOn === undefined ? today : body.startsOn;
  const endsOn = optionalDate(body.endsOn);
  const dueOn = optionalDate(body.dueOn);
  if (!isLocalDate(startsOn) || endsOn === undefined || dueOn === undefined) return null;

  let cadence: Cadence | null = null;
  if (kind === 'recurring') {
    cadence = parseCadence(body.cadence);
    if (!cadence || dueOn !== null) return null;
    if (endsOn !== null && endsOn < startsOn) return null;
  } else {
    if (body.cadence !== undefined && body.cadence !== null) return null;
    if (endsOn !== null) return null;
    if (dueOn !== null && dueOn < startsOn) return null;
  }

  return {
    templateId,
    kidIds: [...new Set(kidIds as number[])],
    kind,
    cadence,
    startsOn,
    endsOn,
    dueOn,
  };
}

/**
 * Validates a create or replace chore body (ADR 0008): the template fields (title, description,
 * valueCents, maxPerPeriod) plus kidIds and the schedule (kind, cadence, endsOn, dueOn).
 * It reuses the template and assignment validators, so a chore follows exactly the same rules as
 * the two parts it is made of. It is a full replace, so missing optional fields take defaults.
 *
 * @returns The clean input (without the clock fields the caller adds), or null if invalid.
 */
function parseChoreRequest(
  body: Record<string, unknown>,
  today: string,
): Omit<ChoreInput, 'now'> | null {
  if (!('title' in body)) return null;
  const fields = mergeTemplateFields(
    {
      title: '',
      description: '',
      valueCents: 0,
      maxPerPeriod: 1,
      icon: null,
      category: null,
      requireNote: false,
      tiers: null,
      weeklyTargetDays: null,
      monthlyTargetWeeks: null,
      weeklyBonusCents: 0,
      streakTheme: null,
      habitStartedOn: null,
      archived: false,
    },
    body,
  );
  if (!fields || fields.archived) return null;
  // The assignment validator wants a template id. A chore has none yet, so a placeholder is
  // supplied and ignored.
  const schedule = parseAssignmentRequest({ ...body, templateId: 1 }, today);
  if (!schedule) return null;

  // Optional per-kid payout overrides: { [kidId]: cents | null }. Only kids in kidIds may appear,
  // and each value must be null (inherit valueCents) or an integer between 0 and MAX_VALUE_CENTS.
  let kidValues: Record<number, number> | undefined;
  if ('kidValues' in body && body.kidValues !== undefined && body.kidValues !== null) {
    const rawMap = asObject(body.kidValues);
    if (!rawMap) return null;
    const allowedKids = new Set(schedule.kidIds);
    const parsed: Record<number, number> = {};
    for (const [key, val] of Object.entries(rawMap)) {
      const kidId = parseId(key);
      if (kidId === null || !allowedKids.has(kidId)) return null;
      if (val === null) continue;
      if (!isIntBetween(val, 0, MAX_VALUE_CENTS)) return null;
      parsed[kidId] = val;
    }
    if (Object.keys(parsed).length > 0) kidValues = parsed;
  }
  // Tiered chores replace flat/per-kid pricing so kids always pick from the chore's tiers.
  if (fields.tiers !== null && kidValues !== undefined) return null;

  // Optional subset of assigned kids enrolled in the weekly/monthly streak (defaults to all).
  const hasStreak = fields.weeklyTargetDays !== null || fields.monthlyTargetWeeks !== null;
  let habitKidIds: number[] | undefined;
  if ('habitKidIds' in body && body.habitKidIds !== undefined && body.habitKidIds !== null) {
    if (!hasStreak) return null;
    if (!Array.isArray(body.habitKidIds) || body.habitKidIds.length < 1) return null;
    const allowedKids = new Set(schedule.kidIds);
    if (
      !body.habitKidIds.every(
        (k) => typeof k === 'number' && Number.isInteger(k) && allowedKids.has(k),
      )
    ) {
      return null;
    }
    habitKidIds = [...new Set(body.habitKidIds as number[])];
  }

  // Optional per-kid streak bonus overrides: { [kidId]: cents | null }. Only enrolled streak
  // kids may appear, and each value must be null (inherit) or 0..MAX_ACHIEVEMENT_BONUS_CENTS.
  let kidWeeklyBonuses: Record<number, number> | undefined;
  if (
    'kidWeeklyBonuses' in body &&
    body.kidWeeklyBonuses !== undefined &&
    body.kidWeeklyBonuses !== null
  ) {
    if (!hasStreak) return null;
    const rawMap = asObject(body.kidWeeklyBonuses);
    if (!rawMap) return null;
    const allowedHabitKids = new Set(habitKidIds ?? schedule.kidIds);
    const parsed: Record<number, number> = {};
    for (const [key, val] of Object.entries(rawMap)) {
      const kidId = parseId(key);
      if (kidId === null || !allowedHabitKids.has(kidId)) return null;
      if (val === null) continue;
      if (!isIntBetween(val, 0, MAX_ACHIEVEMENT_BONUS_CENTS)) return null;
      parsed[kidId] = val;
    }
    if (Object.keys(parsed).length > 0) kidWeeklyBonuses = parsed;
  }

  return {
    title: fields.title,
    description: fields.description,
    valueCents: fields.valueCents,
    maxPerPeriod: fields.maxPerPeriod,
    icon: fields.icon,
    category: fields.category,
    requireNote: fields.requireNote,
    tiers: fields.tiers,
    weeklyTargetDays: fields.weeklyTargetDays,
    monthlyTargetWeeks: fields.monthlyTargetWeeks,
    weeklyBonusCents: fields.weeklyBonusCents,
    streakTheme: fields.streakTheme,
    habitKidIds,
    kidWeeklyBonuses,
    kidIds: schedule.kidIds,
    kidValues,
    kind: schedule.kind,
    cadence: schedule.cadence,
    startsOn: schedule.startsOn,
    endsOn: schedule.endsOn,
    dueOn: schedule.dueOn,
  };
}

export function createAdminChoreRoutes(push: PushSender = silentPushSender): Hono<AppContext> {
  const chores = new Hono<AppContext>();

  // The chore list for the chore screen: one entry per chore with its kids and schedule.
  chores.get('/chores', async (c) => c.json({ chores: await listChores(c.env.DB) }));

  // One chore, for the edit form.
  chores.get('/chores/:id', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    const chore = await getChore(c.env.DB, id);
    return chore ? c.json({ chore }) : c.json({ error: 'not_found' }, 404);
  });

  // Create a chore and give it to its kids in one step.
  chores.post('/chores', async (c) => {
    const body = asObject(await c.req.json().catch(() => null));
    const input = body && parseChoreRequest(body, localDate(new Date()));
    if (!input) return c.json({ error: 'invalid_input' }, 400);

    // Only active kids can be given chores. A parent id or a deactivated kid is refused.
    const activeKids = await findActiveKidIds(c.env.DB, input.kidIds);
    if (input.kidIds.some((id) => !activeKids.has(id))) {
      return c.json({ error: 'invalid_kid' }, 400);
    }
    const id = await createChore(c.env.DB, { ...input, now: nowSeconds() });
    return c.json({ id }, 201);
  });

  // Replace a chore's details, schedule and kids. Changes apply to every kid at once. A kid
  // taken out of the list has their copy archived, not deleted (ADR 0008).
  chores.put('/chores/:id', async (c) => {
    const id = parseId(c.req.param('id'));
    const body = asObject(await c.req.json().catch(() => null));
    const input = body && parseChoreRequest(body, localDate(new Date()));
    if (id === null || !input) return c.json({ error: 'invalid_input' }, 400);

    const activeKids = await findActiveKidIds(c.env.DB, input.kidIds);
    if (input.kidIds.some((kidId) => !activeKids.has(kidId))) {
      return c.json({ error: 'invalid_kid' }, 400);
    }
    return (await updateChore(c.env.DB, id, { ...input, now: nowSeconds() }))
      ? c.json({ ok: true })
      : c.json({ error: 'not_found' }, 404);
  });

  // Archive a chore. It is hidden and stops producing occurrences. History is kept. There is
  // deliberately no delete (ADR 0008).
  chores.post('/chores/:id/archive', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    return (await archiveChore(c.env.DB, id))
      ? c.json({ ok: true })
      : c.json({ error: 'not_found' }, 404);
  });

  // Templates for the chore builder. Archived ones are hidden unless ?includeArchived=true.
  chores.get('/templates', async (c) =>
    c.json({
      templates: await listChoreTemplates(c.env.DB, c.req.query('includeArchived') === 'true'),
    }),
  );

  // One template, archived or not.
  chores.get('/templates/:id', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    const template = await getChoreTemplate(c.env.DB, id);
    return template ? c.json({ template }) : c.json({ error: 'not_found' }, 404);
  });

  // Add a template. Only title is required. A chore pays nothing and is capped at one per
  // period unless the parent says otherwise.
  chores.post('/templates', async (c) => {
    const body = asObject(await c.req.json().catch(() => null));
    if (!body || !('title' in body)) return c.json({ error: 'invalid_input' }, 400);
    const fields = mergeTemplateFields(
      {
        title: '',
        description: '',
        valueCents: 0,
        maxPerPeriod: 1,
        icon: null,
        category: null,
        requireNote: false,
        tiers: null,
        weeklyTargetDays: null,
        monthlyTargetWeeks: null,
        weeklyBonusCents: 0,
        streakTheme: null,
        habitStartedOn: null,
        archived: false,
      },
      body,
    );
    // A new template starts active. Archive it with PATCH once it is no longer wanted.
    if (!fields || fields.archived) return c.json({ error: 'invalid_input' }, 400);
    const today = localDate(new Date());
    const habitStartedOn =
      fields.weeklyTargetDays !== null || fields.monthlyTargetWeeks !== null ? today : null;

    const id = await createChoreTemplate(c.env.DB, {
      ...fields,
      habitStartedOn,
      now: nowSeconds(),
    });
    return c.json({ id }, 201);
  });

  // Edit any subset of the fields, or archive with { archived: true } (and bring one back with
  // { archived: false }). Templates are never deleted. Existing assignments keep working.
  chores.patch('/templates/:id', async (c) => {
    const id = parseId(c.req.param('id'));
    const body = asObject(await c.req.json().catch(() => null));
    if (id === null || !body) return c.json({ error: 'invalid_input' }, 400);

    const current = await getChoreTemplate(c.env.DB, id);
    if (!current) return c.json({ error: 'not_found' }, 404);

    const fields = mergeTemplateFields(current, body);
    if (!fields) return c.json({ error: 'invalid_input' }, 400);
    const habitStartedOn =
      fields.weeklyTargetDays !== null || fields.monthlyTargetWeeks !== null
        ? (current.habitStartedOn ?? localDate(new Date()))
        : null;

    await updateChoreTemplate(c.env.DB, { id, ...fields, habitStartedOn });
    return c.json({ ok: true });
  });

  // Assignments for the chore builder. ?kidId= narrows to one kid, ?includeArchived=true also
  // shows archived ones.
  chores.get('/assignments', async (c) => {
    const kidParam = c.req.query('kidId');
    const kidId = kidParam === undefined ? undefined : parseId(kidParam);
    if (kidId === null) return c.json({ error: 'invalid_input' }, 400);
    const assignments = await listChoreAssignments(c.env.DB, {
      kidId,
      includeArchived: c.req.query('includeArchived') === 'true',
    });
    return c.json({ assignments });
  });

  // One assignment, archived or not.
  chores.get('/assignments/:id', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    const assignment = await getChoreAssignment(c.env.DB, id);
    return assignment ? c.json({ assignment }) : c.json({ error: 'not_found' }, 404);
  });

  // Assign a template to one or more kids. "Both kids" is two independent rows, created
  // together or not at all, so each kid's schedule and counters never depend on the other's.
  chores.post('/assignments', async (c) => {
    const body = asObject(await c.req.json().catch(() => null));
    const request = body && parseAssignmentRequest(body, localDate(new Date()));
    if (!request) return c.json({ error: 'invalid_input' }, 400);

    // An archived template is hidden from new assignments (spec 5.2).
    const template = await getChoreTemplate(c.env.DB, request.templateId);
    if (!template) return c.json({ error: 'template_not_found' }, 404);
    if (template.archived) return c.json({ error: 'template_archived' }, 409);

    // Only active kids can be assigned chores. A parent id or a deactivated kid is refused.
    const activeKids = await findActiveKidIds(c.env.DB, request.kidIds);
    if (request.kidIds.some((id) => !activeKids.has(id))) {
      return c.json({ error: 'invalid_kid' }, 400);
    }

    const now = nowSeconds();
    const ids = await createChoreAssignments(
      c.env.DB,
      request.kidIds.map((kidId) => ({ ...request, kidId, now })),
    );
    return c.json({ ids }, 201);
  });

  // Archive or restore an assignment with { archived: boolean }. An archived assignment stops
  // producing new occurrences. It is never deleted, so its history stays.
  chores.patch('/assignments/:id', async (c) => {
    const id = parseId(c.req.param('id'));
    const body = asObject(await c.req.json().catch(() => null));
    if (id === null || typeof body?.archived !== 'boolean') {
      return c.json({ error: 'invalid_input' }, 400);
    }
    return (await setChoreAssignmentArchived(c.env.DB, id, body.archived))
      ? c.json({ ok: true })
      : c.json({ error: 'not_found' }, 404);
  });

  // "View as kid" (ADR 0007): the chores a kid sees right now, for a parent to look at. Same
  // shape and same data as GET /api/me/chores, but the kid id is a URL parameter here because
  // the caller is a parent, not the kid. It is read-only and the parent's session is never
  // swapped for the kid's. A parent id, a deactivated kid or an unknown id all give 404.
  chores.get('/kids/:id/chores', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    // Bring the list up to date first, exactly as the kid's own read does, so the preview
    // matches what the kid will see (generation is idempotent, spec 5.3).
    // Optional ?date= looks back at an earlier day, exactly as the kid's own read does (ADR 0012).
    const now = new Date();
    const day = resolveChoreDate(c.req.query('date'), now);
    if (day === null) return c.json({ error: 'invalid_input' }, 400);
    await refreshKidOccurrences(c.env.DB, id, now, day);
    const [chores, pendingDates, pendingBonusRequests] = await Promise.all([
      day === localDate(now)
        ? listCurrentKidChores(c.env.DB, id, now)
        : listKidChoresOnDay(c.env.DB, id, day),
      listPendingChoreDates(c.env.DB, id, now),
      listKidPendingBonusRequests(c.env.DB, id),
    ]);
    return c.json({ chores, pendingDates, pendingBonusRequests });
  });

  // "View as kid" (ADR 0007, ADR 0034): a kid's money, for the balance next to the preview switcher.
  // Same answer as GET /api/me/balance, but the kid id is a URL parameter because the caller is a
  // parent. A parent id, a deactivated kid or an unknown id all give 404.
  chores.get('/kids/:id/balance', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json(await getKidBalanceWithInvestments(c.env.DB, id));
  });

  // "View as kid" (ADR 0022, ADR 0034): list, open, redeem, or cancel Time Vault (CD) investments
  // for a kid. Always stamps the signed-in parent's actor.id into created_by / resolved_by /
  // point_ledger.actor_id so audit logs distinguish parent intervention from kid actions.
  chores.get('/kids/:id/investments', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json(await listKidInvestments(c.env.DB, id));
  });

  // "View as kid" twin routes for Kid Savings (ADR 0022, ADR 0035): every action records the
  // signed-in parent's id in actor_id for an honest audit trail.
  chores.get('/kids/:id/savings', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json(await getKidSavingsSummary(c.env.DB, id));
  });

  chores.post('/kids/:id/savings/deposit', async (c) => {
    const id = parseId(c.req.param('id'));
    const body = parseSavingsTransferBody(await c.req.json().catch(() => null));
    if (id === null || !body) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleDepositToSavings(c, { kidId: id, actorId: c.get('actor').id, body });
  });

  chores.post('/kids/:id/savings/withdraw', async (c) => {
    const id = parseId(c.req.param('id'));
    const body = parseSavingsTransferBody(await c.req.json().catch(() => null));
    if (id === null || !body) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleWithdrawFromSavings(c, { kidId: id, actorId: c.get('actor').id, body });
  });

  chores.post('/kids/:id/savings/redeem-interest', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleRedeemSavingsInterest(c, { kidId: id, actorId: c.get('actor').id });
  });

  chores.put('/kids/:id/savings/auto-save', async (c) => {
    const id = parseId(c.req.param('id'));
    const config = parseAutoSaveBody(await c.req.json().catch(() => null));
    if (id === null || !config) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleSetAutoSave(c, { kidId: id, config });
  });

  // A parent gifts a Time Vault to a kid (ADR 0045). Unlike the buy route above this is parent-only
  // money: it never debits the kid, cannot be cancelled early, and sends the kid a push.
  chores.post('/kids/:id/investments/gift', async (c) => {
    const id = parseId(c.req.param('id'));
    const body = parseGiftInvestmentBody(await c.req.json().catch(() => null));
    if (id === null || !body) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleGiftInvestment(c, { kidId: id, actorId: c.get('actor').id, body }, push);
  });

  chores.post('/kids/:id/investments', async (c) => {
    const id = parseId(c.req.param('id'));
    const body = parseBuyInvestmentBody(await c.req.json().catch(() => null));
    if (id === null || !body) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleBuyInvestment(c, { kidId: id, actorId: c.get('actor').id, body });
  });

  chores.post('/kids/:id/investments/:investmentId/redeem', async (c) => {
    const id = parseId(c.req.param('id'));
    const investmentId = parseId(c.req.param('investmentId'));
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
    if (id === null || investmentId === null || !body) {
      return c.json({ error: 'invalid_input' }, 400);
    }
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleRedeemInvestment(c, {
      investmentId,
      kidId: id,
      actorId: c.get('actor').id,
      destination: body.destination,
    });
  });

  chores.post('/kids/:id/investments/:investmentId/cancel', async (c) => {
    const id = parseId(c.req.param('id'));
    const investmentId = parseId(c.req.param('investmentId'));
    if (id === null || investmentId === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleCancelInvestment(c, { investmentId, kidId: id, actorId: c.get('actor').id });
  });

  // Parent View-as-kid twin for dismissing a gifted Time Vault banner from Kid Home (ADR 0022, 0045).
  chores.post('/kids/:id/investments/:investmentId/dismiss-gift', async (c) => {
    const id = parseId(c.req.param('id'));
    const investmentId = parseId(c.req.param('investmentId'));
    if (id === null || investmentId === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleDismissGiftedInvestment(c, { investmentId, kidId: id });
  });

  // "View as kid" (ADR 0007): a kid's Home items and purchases, same answer as GET /api/me/home but with the kid
  // id in the URL because the caller is a parent. A parent id, a deactivated kid or an unknown id
  // all give 404.
  chores.get('/kids/:id/home', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json(await kidHomePayload(c.env.DB, id));
  });

  // A parent taps "I did it" for a kid from "View as kid" (ADR 0013). It makes the same pending
  // submission the kid's own tap would, so it still waits in Review for approval, but it is
  // stamped with the parent's id (submitted_by) so the history says who acted. The kid id is a
  // URL parameter only because the caller is a parent (ADR 0007). The occurrence must belong to
  // that kid, so a mismatched pair gives 404. Body: { clientId, comment? }, made up by the device per tap.
  chores.post('/kids/:id/chores/:choreId/submit', async (c) => {
    const kidId = parseId(c.req.param('id'));
    const choreId = parseId(c.req.param('choreId'));
    if (kidId === null || choreId === null) return c.json({ error: 'invalid_input' }, 400);
    const body: unknown = await c.req.json().catch(() => null);
    const input =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const clientId = typeof input.clientId === 'string' ? input.clientId : '';
    if (clientId.length < 8 || clientId.length > 64) return c.json({ error: 'invalid_input' }, 400);
    // Optional note, same rules as the kid's own submit (ADR 0014).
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
    if (!(await findActiveKidIds(c.env.DB, [kidId])).has(kidId)) {
      return c.json({ error: 'not_found' }, 404);
    }

    const now = new Date();
    // submitChore enforces the 7-day late window and archived check directly in SQL (ADR 0014),
    // so no extra refreshKidOccurrences round-trip is needed on submit.
    const parentId = c.get('actor').id;
    const result = await submitChore(c.env.DB, {
      kidId,
      occurrenceId: choreId,
      clientId,
      comment: comment === '' ? null : comment,
      tierLabel: tierLabel === '' ? null : tierLabel,
      now,
      submittedBy: parentId,
    });
    if (result.ok) {
      if (!result.replay) {
        runPushInBackground(
          c,
          notifyChoreSubmitted(c.env.DB, push, {
            submissionId: result.submissionId,
            excludeParentId: parentId,
          }),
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
    return c.json({ error: result.reason }, 409);
  });

  // A parent taps "Undo" for a kid from "View as kid" (ADR 0014): the same take-back the kid has
  // on their own screen, for a submission still waiting for review. The submission must belong
  // to that kid, so a mismatched pair gives 404. Once decided it answers 409 not_pending.
  chores.post('/kids/:id/submissions/:submissionId/withdraw', async (c) => {
    const kidId = parseId(c.req.param('id'));
    const submissionId = parseId(c.req.param('submissionId'));
    if (kidId === null || submissionId === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [kidId])).has(kidId)) {
      return c.json({ error: 'not_found' }, 404);
    }
    const result = await withdrawSubmission(c.env.DB, { submissionId, kidId, now: new Date() });
    if (result.ok) return c.json({ ok: true });
    return result.reason === 'not_found'
      ? c.json({ error: 'not_found' }, 404)
      : c.json({ error: result.reason }, 409);
  });

  return chores;
}
