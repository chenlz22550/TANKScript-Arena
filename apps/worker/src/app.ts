import { Hono } from 'hono';
import { ValidationError } from '@tankscript/shared';
import { AnalyticsValidationError } from './analytics';
import { ADMIN_MAX_FAILURES, ADMIN_RATE_WINDOW_MS } from './lib/auth';
import {
  applySecurityAndCorsHeaders,
  corsHeadersFor,
  HttpError,
  isOriginAllowed,
  jsonResponse,
  MAX_JSON_BYTES,
  SECURITY_HEADERS,
  type WorkerAppOptions,
  type WorkerAppRuntime,
  type WorkerHonoEnv,
} from './lib/http';
import { CHALLENGE_TOKEN_TTL_MS } from './lib/leaderboardDb';
import { createAdminRoutes } from './routes/admin';
import { createAnalyticsRoutes } from './routes/analytics';
import { createHealthRoutes } from './routes/health';
import { createLeaderboardRoutes } from './routes/leaderboard';
import { createSubmissionsRoutes } from './routes/submissions';

export type { WorkerAppOptions } from './lib/http';

export function createWorkerApp(options: WorkerAppOptions = {}): Hono<WorkerHonoEnv> {
  const runtime: WorkerAppRuntime = {
    now: options.now ?? (() => Date.now()),
    challengeTokenTtlMs: options.challengeTokenTtlMs ?? CHALLENGE_TOKEN_TTL_MS,
    adminRateLimit: {
      maxFailures: options.adminRateLimitMax ?? ADMIN_MAX_FAILURES,
      windowMs: options.adminRateLimitWindowMs ?? ADMIN_RATE_WINDOW_MS,
      localBuckets: new Map(),
    },
    analyticsPruneSampleRate: options.analyticsPruneSampleRate,
  };

  const app = new Hono<WorkerHonoEnv>();

  // Global CORS preflight, security headers, and Content-Length size guard for /api/*.
  app.use('/api/*', async (c, next) => {
    const request = c.req.raw;
    const url = new URL(request.url);

    if (request.method.toUpperCase() === 'OPTIONS') {
      const origin = request.headers.get('origin');
      if (origin && !isOriginAllowed(origin, url, c.env)) {
        return new Response(null, { status: 403, headers: SECURITY_HEADERS });
      }
      return new Response(null, {
        status: 204,
        headers: { ...SECURITY_HEADERS, ...corsHeadersFor(request, c.env) },
      });
    }

    const contentLength = request.headers.get('content-length');
    if (contentLength && Number(contentLength) > MAX_JSON_BYTES) {
      throw new HttpError('Request payload exceeds 256KB limit', 413);
    }

    await next();
    applySecurityAndCorsHeaders(c.res.headers, request, c.env);
  });

  app.route('/', createHealthRoutes());
  app.route('/', createAdminRoutes(runtime));
  app.route('/', createAnalyticsRoutes(runtime));
  app.route('/', createSubmissionsRoutes(runtime));
  app.route('/', createLeaderboardRoutes(runtime));

  app.notFound((c) => jsonResponse(c.req.raw, c.env, { error: 'Not found' }, 404));

  app.onError((error, c) => {
    const request = c.req.raw;
    if (error instanceof HttpError) {
      return jsonResponse(request, c.env, { error: error.message }, error.status, error.extraHeaders);
    }
    if (error instanceof ValidationError) {
      return jsonResponse(request, c.env, { error: error.message }, error.status);
    }
    if (error instanceof AnalyticsValidationError) {
      return jsonResponse(request, c.env, { error: error.message }, 400);
    }
    const url = new URL(request.url);
    const message = error instanceof Error ? error.message : 'Internal server error';
    console.error(JSON.stringify({ level: 'error', path: url.pathname, method: request.method, error: message }));
    return jsonResponse(request, c.env, { error: 'Internal server error' }, 500);
  });

  return app;
}
