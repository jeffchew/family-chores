// Demo mode configuration, persona mapping, and access-code verification (ADR 0037). Permanent.
//
// Why a dedicated module: every demo gate across auth, session middleware, avatar/reward uploads,
// and Manage People checks `isDemoMode(c.env)` through this single source of truth so behavior is
// guaranteed to be a no-op whenever `DEMO_MODE` is unset or not `"true"`.
import type { Role } from '../actor';
import type { AppEnv } from '../bindings';
import { timingSafeEqual } from './crypto';

// Demo sessions last 24 hours and do not roll forward (ADR 0037).
export const DEMO_SESSION_TTL_SECONDS = 24 * 60 * 60;

export type DemoPersonaKey = 'parent' | 'kid_1' | 'kid_2';

export interface DemoPersona {
  key: DemoPersonaKey;
  email: string;
  displayName: string;
  role: Role;
  description: string;
}

// Fixed synthetic demo personas mapped strictly server-side (arbitrary emails are never accepted).
export const DEMO_PERSONAS: readonly DemoPersona[] = [
  {
    key: 'parent',
    email: 'alex@demo.invalid',
    displayName: 'Alex',
    role: 'parent',
    description: 'Approve chores & rewards, view insights, and preview as a kid',
  },
  {
    key: 'kid_1',
    email: 'maya@demo.invalid',
    displayName: 'Maya',
    role: 'kid',
    description: 'Savings account, Time Vaults, Savings Goal, streaks, and ready badges',
  },
  {
    key: 'kid_2',
    email: 'leo@demo.invalid',
    displayName: 'Leo',
    role: 'kid',
    description: 'Daily chores, pending approval, and sibling money transfers',
  },
] as const;

const PERSONA_BY_KEY = new Map<string, DemoPersona>(DEMO_PERSONAS.map((p) => [p.key, p]));

/** True only when the Worker var `DEMO_MODE` is explicitly `"true"`. */
export function isDemoMode(env: Pick<AppEnv, 'DEMO_MODE'>): boolean {
  return env.DEMO_MODE === 'true';
}

/** True when an optional `DEMO_ACCESS_CODE` secret is configured (non-empty). */
export function requiresDemoAccessCode(env: Pick<AppEnv, 'DEMO_ACCESS_CODE'>): boolean {
  return typeof env.DEMO_ACCESS_CODE === 'string' && env.DEMO_ACCESS_CODE.trim().length > 0;
}

/** Resolves a client-supplied persona key (`'parent' | 'kid_1' | 'kid_2'`) or returns null. */
export function parseDemoPersona(value: unknown): DemoPersona | null {
  if (typeof value !== 'string') return null;
  return PERSONA_BY_KEY.get(value) ?? null;
}

/**
 * Verifies an optional `DEMO_ACCESS_CODE` in constant time. Always returns true when no access
 * code secret is configured.
 */
export async function verifyDemoAccessCode(
  env: Pick<AppEnv, 'DEMO_ACCESS_CODE'>,
  submitted: unknown,
): Promise<boolean> {
  if (!requiresDemoAccessCode(env)) return true;
  if (typeof submitted !== 'string') return false;
  const expected = env.DEMO_ACCESS_CODE!.trim();
  const actual = submitted.trim();
  if (actual.length === 0) return false;
  return timingSafeEqual(expected, actual);
}

/** Public persona summary safe to expose to the sign-in screen and demo banner switcher. */
export function publicDemoPersonas() {
  return DEMO_PERSONAS.map(({ key, displayName, role, description }) => ({
    key,
    displayName,
    role,
    description,
  }));
}
