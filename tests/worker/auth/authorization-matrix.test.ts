// Authorization matrix. Permanent. Run by `npm test`.
//
// Why: the worst bug this app could have is a route that forgets to check who is calling.
// Instead of trusting each route to remember, this test READS THE ROUTE TABLE of the real app
// and calls every route as an anonymous visitor, kid A, kid B and a parent. A route that is
// added without a rule for its prefix fails this test, so "forgot to protect it" cannot ship.
// The rules (ADR 0003): /api/admin/* is parents only, /api/me/* needs any sign-in, /api/android/*
// requires either the CI bearer secret or an HMAC-signed download link, and only health and
// sign-in are public.
import { beforeAll, describe, expect, it } from 'vitest';
import { app, call, resetAuthTables, signedIn, type Caller } from '../../helpers';

type Who = 'anonymous' | 'kidA' | 'kidB' | 'parent';

// What each prefix must answer for each caller. 'allowed' means the guards let the request
// through (the handler may still answer 400 or 404 for a made-up id, but never 401 or 403).
type Expect = 'allowed' | 401 | 403;
const rules: { prefix: string; expect: Record<Who, Expect> }[] = [
  { prefix: '/api/admin/', expect: { anonymous: 401, kidA: 403, kidB: 403, parent: 'allowed' } },
  {
    prefix: '/api/me/',
    expect: { anonymous: 401, kidA: 'allowed', kidB: 'allowed', parent: 'allowed' },
  },
  {
    prefix: '/api/me',
    expect: { anonymous: 401, kidA: 'allowed', kidB: 'allowed', parent: 'allowed' },
  },
  // Read-only household kid profiles (money-free, active kids only, ADR 0046).
  {
    prefix: '/api/profiles/',
    expect: { anonymous: 401, kidA: 'allowed', kidB: 'allowed', parent: 'allowed' },
  },
  {
    prefix: '/api/profiles',
    expect: { anonymous: 401, kidA: 'allowed', kidB: 'allowed', parent: 'allowed' },
  },
  // CI-only bearer-secret endpoint: no interactive caller (even a parent) may call it.
  {
    prefix: '/api/android/release-notify',
    expect: { anonymous: 401, kidA: 401, kidB: 401, parent: 401 },
  },
  // HMAC-signed APK download: rejected for every caller without a valid signed query string.
  {
    prefix: '/api/android/download',
    expect: { anonymous: 403, kidA: 403, kidB: 403, parent: 403 },
  },
  // Bearer-secret read-only diagnostics snapshot: no interactive caller (even a parent) may call it.
  {
    prefix: '/api/diagnostics/',
    expect: { anonymous: 401, kidA: 401, kidB: 401, parent: 401 },
  },
  // Public on purpose: nobody is signed in yet when they use these.
  {
    prefix: '/api/health',
    expect: { anonymous: 'allowed', kidA: 'allowed', kidB: 'allowed', parent: 'allowed' },
  },
  {
    prefix: '/api/auth/',
    expect: { anonymous: 'allowed', kidA: 'allowed', kidB: 'allowed', parent: 'allowed' },
  },
];

// Every real route of the app. Hono also lists middleware and the catch-all as method "ALL",
// which are not routes people call, so they are skipped.
const routes = app.routes
  .filter((r) => r.method !== 'ALL')
  .map((r) => ({ method: r.method, path: r.path }));

// Fills in path parameters with harmless values (a made-up id).
const concrete = (path: string) => path.replace(/:\w+/g, '999999');

let callers: Record<Who, Caller | undefined>;
beforeAll(async () => {
  await resetAuthTables();
  callers = {
    anonymous: undefined,
    kidA: await signedIn('kid', 'Ana'),
    kidB: await signedIn('kid', 'Ben'),
    parent: await signedIn('parent', 'Pat'),
  };
});

describe('authorization matrix', () => {
  it('finds routes to test', () => {
    expect(routes.length).toBeGreaterThan(8);
  });

  it('has a rule for every route (a new route cannot go untested)', () => {
    const unruled = routes.filter((r) => !rules.some((x) => r.path.startsWith(x.prefix)));
    expect(unruled).toEqual([]);
  });

  for (const route of routes) {
    const rule = rules.find((x) => route.path.startsWith(x.prefix));
    if (!rule) continue; // reported by the test above
    for (const who of Object.keys(rule.expect) as Who[]) {
      it(`${route.method} ${route.path} as ${who}`, async () => {
        // For calls that invalidate sessions, use a throwaway caller so shared callers stay intact.
        let asCaller = callers[who];
        if (
          who !== 'anonymous' &&
          (route.path === '/api/me/logout' ||
            route.path === '/api/me/demo-switch' ||
            route.path.startsWith('/api/me/sessions/'))
        ) {
          asCaller = await signedIn(
            who === 'parent' ? 'parent' : 'kid',
            `temp-${who}-${Math.random().toString(36).slice(2)}`,
          );
        }
        const res = await call(route.method, concrete(route.path), {
          as: asCaller,
          body: ['POST', 'PATCH', 'PUT'].includes(route.method) ? {} : undefined,
        });
        const want = rule.expect[who];
        if (want === 'allowed') expect([401, 403]).not.toContain(res.status);
        else expect(res.status).toBe(want);
      });
    }
  }
});
