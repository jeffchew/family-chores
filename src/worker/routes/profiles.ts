// Routes for household kid profiles and seasonal badge showcases (ADR 0046). Permanent.
//
// Why separate routes:
// - GET /api/profiles, GET /api/profiles/:id, GET /api/profiles/:id/avatar are mounted behind
//   requireSession and return strictly money-free, chore-free showcase data for active kids only,
//   so siblings and parents can admire each other's earned badges without breaking ADR 0003.
// - PATCH /api/me/profile lets a signed-in kid customize only their own title and pinned badges.
// - PATCH /api/admin/kids/:id/profile gives parents View-as-kid parity (ADR 0022).
import { Hono } from 'hono';
import type { AppContext } from '../bindings';
import { nowSeconds } from '../middleware';
import { MAX_PINNED_BADGES, parseProfileBadgeKey } from '../domain/profiles';
import {
  getKidProfile,
  isActiveKidForProfile,
  listHouseholdKidProfiles,
  updateKidProfileCustomization,
} from '../repositories/profiles';
import { asObject, parseId } from './adminChores';
import { sendAvatar } from './validation/avatarInput';

interface ParsedProfileCustomization {
  featuredBadgeKey: string | null;
  pinnedBadgeKeys: string[];
}

/** Validates `{ featuredBadgeKey, pinnedBadgeKeys }` for profile customization saves. */
export function parseProfileCustomizationBody(raw: unknown): ParsedProfileCustomization | null {
  const obj = asObject(raw);
  if (!obj) return null;

  let featuredBadgeKey: string | null = null;
  if ('featuredBadgeKey' in obj && obj.featuredBadgeKey !== null && obj.featuredBadgeKey !== '') {
    const parsed = parseProfileBadgeKey(obj.featuredBadgeKey);
    if (!parsed) return null;
    featuredBadgeKey = parsed.key;
  }

  const rawPinned = 'pinnedBadgeKeys' in obj ? obj.pinnedBadgeKeys : [];
  if (!Array.isArray(rawPinned) || rawPinned.length > MAX_PINNED_BADGES) return null;

  const seen = new Set<string>();
  const pinnedBadgeKeys: string[] = [];
  for (const entry of rawPinned) {
    const parsed = parseProfileBadgeKey(entry);
    if (!parsed || seen.has(parsed.key)) return null;
    seen.add(parsed.key);
    pinnedBadgeKeys.push(parsed.key);
  }

  return { featuredBadgeKey, pinnedBadgeKeys };
}

/** Read-only household kid profile routes mounted at `/api/profiles` behind `requireSession`. */
export function createProfileRoutes(): Hono<AppContext> {
  const routes = new Hono<AppContext>();

  routes.get('/', async (c) => {
    const profiles = await listHouseholdKidProfiles(c.env.DB);
    return c.json({ profiles });
  });

  routes.get('/:id', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    const profile = await getKidProfile(c.env.DB, id, nowSeconds());
    if (!profile) return c.json({ error: 'not_found' }, 404);
    return c.json(profile);
  });

  routes.get('/:id/avatar', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await isActiveKidForProfile(c.env.DB, id))) {
      return c.json({ error: 'not_found' }, 404);
    }
    return sendAvatar(c, id);
  });

  return routes;
}

/** Kid self-customization route mounted at `/api/me` behind `requireSession`. */
export function createMeProfileRoutes(): Hono<AppContext> {
  const routes = new Hono<AppContext>();

  routes.patch('/profile', async (c) => {
    const actor = c.get('actor');
    const parsed = parseProfileCustomizationBody(await c.req.json().catch(() => null));
    if (!parsed) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    const result = await updateKidProfileCustomization(c.env.DB, {
      kidId: actor.id,
      featuredBadgeKey: parsed.featuredBadgeKey,
      pinnedBadgeKeys: parsed.pinnedBadgeKeys,
      now: nowSeconds(),
    });
    if (!result.ok) {
      return c.json({ error: result.error }, result.error === 'not_found' ? 404 : 400);
    }
    return c.json({
      ok: true,
      featuredBadgeKey: result.featuredBadgeKey,
      pinnedBadgeKeys: result.pinnedBadgeKeys,
    });
  });

  return routes;
}

/** Parent View-as-kid profile customization twin mounted at `/api/admin`. */
export function createAdminProfileRoutes(): Hono<AppContext> {
  const routes = new Hono<AppContext>();

  routes.patch('/kids/:id/profile', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    const parsed = parseProfileCustomizationBody(await c.req.json().catch(() => null));
    if (!parsed) return c.json({ error: 'invalid_input' }, 400);
    const result = await updateKidProfileCustomization(c.env.DB, {
      kidId: id,
      featuredBadgeKey: parsed.featuredBadgeKey,
      pinnedBadgeKeys: parsed.pinnedBadgeKeys,
      now: nowSeconds(),
    });
    if (!result.ok) {
      return c.json({ error: result.error }, result.error === 'not_found' ? 404 : 400);
    }
    return c.json({
      ok: true,
      featuredBadgeKey: result.featuredBadgeKey,
      pinnedBadgeKeys: result.pinnedBadgeKeys,
    });
  });

  return routes;
}
