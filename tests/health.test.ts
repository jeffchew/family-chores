// Smoke test for the Worker. Permanent. Run by `npm test`.
//
// Why: proves the whole test harness works end to end (Worker runs in workerd, migrations apply
// to a local D1, routes answer). Every later auth and API test builds on this same setup.
import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { normalizeClientIp } from '../src/worker/routes/auth';

describe('GET /api/health', () => {
  it('reports ok and the schema phase read from the migrated database with security headers', async () => {
    const res = await exports.default.fetch('http://localhost/api/health');
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    // schemaPhase comes from app_meta, so this also proves the migrations applied.
    expect(await res.json()).toEqual({ ok: true, schemaPhase: '5' });
  });
});

describe('normalizeClientIp', () => {
  it('collapses IPv6 /128 addresses into their /64 prefix and leaves IPv4 intact', () => {
    expect(normalizeClientIp('203.0.113.42')).toBe('203.0.113.42');
    expect(normalizeClientIp('2001:db8:abcd:12::1')).toBe('2001:0db8:abcd:0012::/64');
    expect(normalizeClientIp('2001:0db8:abcd:0012:ffff:ffff:ffff:9999')).toBe(
      '2001:0db8:abcd:0012::/64',
    );
  });
});

describe('unknown /api paths', () => {
  it('return a JSON 404, not the single-page-app index.html', async () => {
    const res = await exports.default.fetch('http://localhost/api/nope');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });
});
