// Worker entry point. Permanent. Cloudflare runs this for every request that matches
// run_worker_first in wrangler.toml (currently /api/*). Everything else is served as static
// files from the built web app.
//
// Why Hono: a small router that runs on Workers with no setup (docs/architecture.md section 1).
// Routes stay thin. All database access goes through src/worker/repositories (ADR 0003).
import { Hono } from 'hono';
import type { AppContext, AppEnv, Fetcher } from './bindings';
import { createEmailMailer, type Mailer } from './services/mailer';
import {
  requireRole,
  requireSameOrigin,
  requireSession,
  setApiSecurityHeaders,
} from './middleware';
import { createFcmPushSender, silentPushSender, type PushSender } from './services/push';
import { setTimeZone } from './domain/recurrence';
import { getMeta } from './repositories/meta';
import { createAdminAchievementRoutes, createMeAchievementRoutes } from './routes/achievements';
import { createAdminAdjustmentRoutes, createMeBonusRequestRoutes } from './routes/adjustments';
import { createAdminRoutes } from './routes/admin';
import { createAdminChatInsightsRoutes } from './routes/adminChatInsights';
import { createAdminHistoryRoutes } from './routes/adminHistory';
import { createAdminReviewRoutes } from './routes/adminReview';
import { createAndroidReleaseRoutes } from './routes/androidRelease';
import { createAuthRoutes } from './routes/auth';
import { createChatRoutes } from './routes/chat';
import { createAdminChoreRoutes, createMeChoreRoutes } from './routes/chores';
import { createDiagnosticsRoutes } from './routes/diagnostics';
import { createAdminGoalRoutes, createMeGoalRoutes } from './routes/goals';
import { createAdminHomeRoutes, createMeHomeRoutes } from './routes/home';
import { createAdminInsightsRoutes, createMeInsightsRoutes } from './routes/insights';
import { createAdminInvestmentRoutes, createMeInvestmentRoutes } from './routes/investments';
import { createMeRoutes } from './routes/me';
import {
  createAdminProfileRoutes,
  createMeProfileRoutes,
  createProfileRoutes,
} from './routes/profiles';
import { createAdminRewardRoutes, createMeRewardRoutes } from './routes/rewards';
import { createAdminSavingsRoutes, createMeSavingsRoutes } from './routes/savings';
import { createAdminTransferRoutes, createMeTransferRoutes } from './routes/transfers';

/**
 * Builds the whole API. A function (not a top-level constant) so tests can pass a fake mailer,
 * push sender and fetcher instead of sending real email or making external HTTP calls. The
 * deployed Worker uses the default export below.
 */
export function createApp(
  mailer: Mailer,
  push: PushSender = silentPushSender,
  fetcher?: Fetcher,
): Hono<AppContext> {
  // `AppEnv` is the generated bindings (wrangler.toml) plus secrets declared in bindings.ts.
  const app = new Hono<AppContext>();

  // Return consistent JSON instead of Hono's default plain-text 500 on unexpected errors, and log
  // structured context without leaking cookies, tokens, or request bodies.
  app.onError((err, c) => {
    console.error(
      JSON.stringify({
        event: 'unhandled_error',
        method: c.req.method,
        path: new URL(c.req.url).pathname,
        error: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      }),
    );
    return c.json({ error: 'internal_error' }, 500, {
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
      'Referrer-Policy': 'no-referrer',
      'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
    });
  });

  // Sync the active household time zone from Worker env vars once per request (no-op when unchanged)
  // before any date or recurrence helper runs.
  app.use('/api/*', async (c, next) => {
    setTimeZone(c.env.HOUSEHOLD_TIME_ZONE);
    await next();
  });

  // Guards come first and are attached by path, so every /api route — including /api/health — gets
  // security headers and Origin checks automatically (ADR 0003). Explicit binary Cache-Control
  // headers on avatars and APK downloads are preserved.
  // Session: everything under /api/me and /api/admin. Parent role: everything under /api/admin.
  app.use('/api/*', setApiSecurityHeaders, requireSameOrigin);

  // Health check. Used by the web app's status tag and for manual checks after a deploy.
  // Reading app_meta proves the Worker can reach the D1 database, not just that it is running.
  app.get('/api/health', async (c) => {
    const schemaPhase = await getMeta(c.env.DB, 'schema_phase');
    return c.json({ ok: true, schemaPhase });
  });

  app.use('/api/me/*', requireSession);
  app.use('/api/profiles/*', requireSession);
  app.use('/api/admin/*', requireSession, requireRole('parent'));

  // Sign-in: request a code, verify it, get a session cookie.
  app.route('/api/auth', createAuthRoutes(mailer));

  // Android APK release notifications (bearer-secret protected) and HMAC-signed APK downloads.
  app.route('/api/android', createAndroidReleaseRoutes(mailer, fetcher));

  // Read-only, PII-free operational diagnostics snapshot (bearer-secret protected).
  app.route('/api/diagnostics', createDiagnosticsRoutes());

  // Signed-in caller routes (`/api/me/*`), organized by domain alongside their admin twins.
  app.route('/api/me', createMeRoutes());
  app.route('/api/me', createMeHomeRoutes());
  app.route('/api/me', createMeChoreRoutes(push));
  app.route('/api/me', createMeRewardRoutes(push));
  app.route('/api/me', createMeTransferRoutes(push));
  app.route('/api/me', createMeBonusRequestRoutes(push));
  app.route('/api/me', createMeSavingsRoutes());
  app.route('/api/me', createMeInvestmentRoutes());
  app.route('/api/me', createMeGoalRoutes());
  app.route('/api/me', createMeAchievementRoutes());
  app.route('/api/me', createMeInsightsRoutes());
  app.route('/api/me', createMeProfileRoutes());
  app.route('/api/me', createChatRoutes(fetcher));

  // Money-free household kid profile showcase (ADR 0046).
  app.route('/api/profiles', createProfileRoutes());

  // Parent-only management, review, insights, and View-as-kid twin routes (`/api/admin/*`).
  app.route('/api/admin', createAdminRoutes());
  app.route('/api/admin', createAdminHomeRoutes());
  app.route('/api/admin', createAdminChoreRoutes(push));
  app.route('/api/admin', createAdminRewardRoutes(push));
  app.route('/api/admin', createAdminTransferRoutes(push));
  app.route('/api/admin', createAdminAdjustmentRoutes(push));
  app.route('/api/admin', createAdminSavingsRoutes());
  app.route('/api/admin', createAdminInvestmentRoutes(push));
  app.route('/api/admin', createAdminGoalRoutes());
  app.route('/api/admin', createAdminAchievementRoutes());
  app.route('/api/admin', createAdminInsightsRoutes());
  app.route('/api/admin', createAdminChatInsightsRoutes(fetcher));
  app.route('/api/admin', createAdminHistoryRoutes());
  app.route('/api/admin', createAdminReviewRoutes(push));
  app.route('/api/admin', createAdminProfileRoutes());

  // Any other /api path is a real 404 in JSON. Without this, the static-assets fallback would
  // answer with index.html, which breaks API clients. Must stay after every real route.
  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

  return app;
}

// The real Worker. The mailer and push sender need per-request bindings/secrets, which only exist
// once a request arrives, so they are built inside fetch() and the app is created per request.
// This is cheap: Hono route registration is a handful of array pushes.
export default {
  fetch(request: Request, env: AppEnv, ctx: ExecutionContext): Response | Promise<Response> {
    setTimeZone(env.HOUSEHOLD_TIME_ZONE);
    return createApp(
      createEmailMailer(env.EMAIL, { fromEmail: env.EMAIL_FROM, appName: env.APP_NAME }),
      createFcmPushSender(env.FCM_SERVICE_ACCOUNT_JSON),
    ).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<AppEnv>;
