// Parent-only routes: /api/admin/*. Permanent.
//
// Why: parents manage the household (spec section 5, "People and devices"). Everything here is
// mounted behind requireSession + requireRole('parent') in src/worker/index.ts, so a kid or an
// anonymous caller never reaches these handlers.
import { Hono } from 'hono';
import type { AppContext } from '../bindings';
import { isDemoMode } from '../services/demo';
import { nowSeconds } from '../middleware';
import { deleteAvatar } from '../repositories/avatars';
import { listSessionsForUser, revokeSession } from '../repositories/sessions';
import { getAutoApproveTransfers, setAutoApproveTransfers } from '../repositories/transfers';
import {
  createUser,
  emailExists,
  isEmailUniqueError,
  listPeople,
  updateUser,
  userExists,
} from '../repositories/users';
import { saveUploadedAvatar, sendAvatar } from './validation/avatarInput';

// Same loose email check as sign-in (routes/auth.ts). The real proof is the code arriving.
function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
}

// Route params arrive as strings. Anything that is not a positive whole number is rejected.
function parseId(value: string): number | null {
  return /^\d{1,9}$/.test(value) && Number(value) > 0 ? Number(value) : null;
}

export function createAdminRoutes(): Hono<AppContext> {
  const admin = new Hono<AppContext>();

  // The household switch "kid-to-kid transfers need no approval" (ADR 0021). Off by default.
  admin.get('/settings', async (c) =>
    c.json({ autoApproveTransfers: await getAutoApproveTransfers(c.env.DB) }),
  );

  // Turn the switch on or off. Body: { autoApproveTransfers: boolean }. It only affects transfers
  // sent afterwards; ones already waiting stay for a parent to decide.
  admin.patch('/settings', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (typeof body?.autoApproveTransfers !== 'boolean') {
      return c.json({ error: 'invalid_input' }, 400);
    }
    await setAutoApproveTransfers(c.env.DB, body.autoApproveTransfers);
    return c.json({ autoApproveTransfers: body.autoApproveTransfers });
  });

  // Everyone in the household, including deactivated people.
  admin.get('/people', async (c) => c.json({ people: await listPeople(c.env.DB) }));

  // Add a person. They can then sign in with their email. (On the free email plan the address
  // must also be a verified destination in Cloudflare before codes reach it: ADR 0001.)
  // Blocked in demo mode so visitors cannot break or replace the demo personas (ADR 0037).
  admin.post('/people', async (c) => {
    if (isDemoMode(c.env)) return c.json({ error: 'demo_protected' }, 409);
    const body = await c.req.json().catch(() => null);
    const email = normalizeEmail(body?.email);
    const displayName = typeof body?.displayName === 'string' ? body.displayName.trim() : '';
    const role = body?.role;
    if (!email || displayName.length < 1 || displayName.length > 40) {
      return c.json({ error: 'invalid_input' }, 400);
    }
    if (role !== 'parent' && role !== 'kid') return c.json({ error: 'invalid_input' }, 400);
    if (await emailExists(c.env.DB, email)) return c.json({ error: 'email_taken' }, 409);

    try {
      const id = await createUser(c.env.DB, { role, displayName, email, now: nowSeconds() });
      return c.json({ id }, 201);
    } catch (err) {
      if (isEmailUniqueError(err)) return c.json({ error: 'email_taken' }, 409);
      throw err;
    }
  });

  // Edit a person: any of { active, displayName, email }, at least one. Role is fixed. A parent
  // cannot switch themselves off, which would lock the household out of its own admin screen.
  // Blocked in demo mode so visitors cannot break or lock out demo personas (ADR 0037).
  admin.patch('/people/:id', async (c) => {
    if (isDemoMode(c.env)) return c.json({ error: 'demo_protected' }, 409);
    const id = parseId(c.req.param('id'));
    const body = await c.req.json().catch(() => null);
    if (id === null || typeof body !== 'object' || body === null) {
      return c.json({ error: 'invalid_input' }, 400);
    }
    const changes: { active?: boolean; displayName?: string; email?: string } = {};
    if ('active' in body) {
      if (typeof body.active !== 'boolean') return c.json({ error: 'invalid_input' }, 400);
      changes.active = body.active;
    }
    if ('displayName' in body) {
      const name = typeof body.displayName === 'string' ? body.displayName.trim() : '';
      if (name.length < 1 || name.length > 40) return c.json({ error: 'invalid_input' }, 400);
      changes.displayName = name;
    }
    if ('email' in body) {
      const email = normalizeEmail(body.email);
      if (!email) return c.json({ error: 'invalid_input' }, 400);
      changes.email = email;
    }
    if (Object.keys(changes).length === 0) return c.json({ error: 'invalid_input' }, 400);
    if (id === c.get('actor').id && changes.active === false) {
      return c.json({ error: 'cannot_deactivate_self' }, 400);
    }
    if (changes.email && (await emailExists(c.env.DB, changes.email, id))) {
      return c.json({ error: 'email_taken' }, 409);
    }
    try {
      const updated = await updateUser(c.env.DB, id, changes, nowSeconds());
      return updated ? c.json({ ok: true }) : c.json({ error: 'not_found' }, 404);
    } catch (err) {
      if (isEmailUniqueError(err)) return c.json({ error: 'email_taken' }, 409);
      throw err;
    }
  });

  // A person's profile picture, so a parent can see and set a kid's (ADR 0026). The body of the PUT
  // is the raw image, checked the same way as a person's own upload.
  admin.get('/people/:id/avatar', (c) => {
    const id = parseId(c.req.param('id'));
    return id === null ? c.json({ error: 'invalid_input' }, 400) : sendAvatar(c, id);
  });
  admin.put('/people/:id/avatar', async (c) => {
    if (isDemoMode(c.env)) return c.json({ error: 'demo_uploads_disabled' }, 403);
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await userExists(c.env.DB, id))) return c.json({ error: 'not_found' }, 404);
    return saveUploadedAvatar(c, id);
  });
  admin.delete('/people/:id/avatar', async (c) => {
    if (isDemoMode(c.env)) return c.json({ error: 'demo_uploads_disabled' }, 403);
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    await deleteAvatar(c.env.DB, id);
    return c.json({ ok: true });
  });

  // A person's signed-in devices, for the parent device list.
  admin.get('/people/:id/sessions', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    return c.json({ sessions: await listSessionsForUser(c.env.DB, id, nowSeconds()) });
  });

  // Sign one of a person's devices out (a lost tablet, say).
  admin.delete('/people/:id/sessions/:sessionId', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    const ok = await revokeSession(c.env.DB, id, c.req.param('sessionId'), nowSeconds());
    return ok ? c.json({ ok: true }) : c.json({ error: 'not_found' }, 404);
  });

  return admin;
}
