// Read-only, PII-free operational diagnostics route. Permanent.
//
// Why this exists: allows inspecting live chore/badge/challenge configuration and recent submission
// metadata via a dedicated revocable bearer secret (`DIAGNOSTICS_TOKEN`) without `wrangler login`,
// `D1 > Edit` permissions, or decrypting full household backups containing PII.
// Fails closed with 401 whenever `DIAGNOSTICS_TOKEN` is unset or the bearer token does not match.
import { Hono } from 'hono';
import type { AppContext } from '../bindings';
import { timingSafeEqual } from '../services/crypto';
import { nowSeconds } from '../middleware';
import { addDays, isLocalDate, localDate } from '../domain/recurrence';
import { getDiagnosticsSnapshot } from '../repositories/diagnostics';

const DEFAULT_LOOKBACK_DAYS = 30;
const MAX_LOOKBACK_DAYS = 365;
const SECONDS_PER_DAY = 24 * 60 * 60;

function readBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/);
  return match?.[1]?.trim() || null;
}

/** Converts a YYYY-MM-DD local date into a conservative UTC epoch-seconds floor (day - 1). */
function ymdToFloorEpoch(ymd: string): number {
  const [y = 1970, m = 1, d = 1] = ymd.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 1000) - SECONDS_PER_DAY;
}

export function createDiagnosticsRoutes(): Hono<AppContext> {
  const routes = new Hono<AppContext>();

  routes.get('/snapshot', async (c) => {
    const secret = c.env.DIAGNOSTICS_TOKEN?.trim();
    const token = readBearerToken(c.req.header('Authorization'));
    if (!secret || !token || !(await timingSafeEqual(token, secret))) {
      return c.json({ error: 'unauthorized' }, 401);
    }

    const now = nowSeconds();
    const today = localDate(new Date(now * 1000));
    const minSince = addDays(today, -MAX_LOOKBACK_DAYS);
    const rawSince = c.req.query('since');
    let since = addDays(today, -DEFAULT_LOOKBACK_DAYS);
    if (rawSince !== undefined && rawSince !== '') {
      if (!isLocalDate(rawSince) || rawSince < minSince || rawSince > today) {
        return c.json({ error: 'invalid_input' }, 400);
      }
      since = rawSince;
    }

    const snapshot = await getDiagnosticsSnapshot(c.env.DB, {
      since,
      sinceEpoch: ymdToFloorEpoch(since),
      now,
    });
    return c.json(snapshot, 200, { 'Cache-Control': 'private, no-store' });
  });

  return routes;
}
