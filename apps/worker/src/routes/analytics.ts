import { Hono } from 'hono';
import type { WorkerRequest } from '../env.d.ts';
import {
  extractCountryFromRequest,
  getAdminStats,
  parseStatsRange,
  parseTzOffsetMinutes,
  recordAnalyticsEvent,
  validateAnalyticsEventPayload,
} from '../analytics';
import { authenticateAdmin } from '../lib/auth';
import {
  getExecutionContext,
  jsonResponse,
  readBoundedJson,
  type WorkerAppRuntime,
  type WorkerHonoEnv,
} from '../lib/http';

export function createAnalyticsRoutes(runtime: WorkerAppRuntime): Hono<WorkerHonoEnv> {
  const router = new Hono<WorkerHonoEnv>();

  router.post('/api/analytics/event', async (c) => {
    const now = runtime.now();
    if ((await authenticateAdmin(c.req.raw, c.env, now)).isAdmin) {
      return jsonResponse(c.req.raw, c.env, { ok: true, ignored: true }, 200);
    }
    const rawBody = await readBoundedJson<unknown>(c.req.raw);
    const country = extractCountryFromRequest(c.req.raw as WorkerRequest);
    const event = validateAnalyticsEventPayload(rawBody, country);
    const ctx = getExecutionContext(c);
    await recordAnalyticsEvent(c.env.DB, ctx, event, now, runtime.analyticsPruneSampleRate);
    return jsonResponse(c.req.raw, c.env, { ok: true }, 202);
  });

  router.get('/api/admin/stats', async (c) => {
    const now = runtime.now();
    if (!(await authenticateAdmin(c.req.raw, c.env, now)).isAdmin) {
      return jsonResponse(c.req.raw, c.env, { error: 'Only admin can view site analytics' }, 403);
    }
    const range = parseStatsRange(c.req.query('range') ?? null);
    const tzOffset = parseTzOffsetMinutes(c.req.query('tzOffset') ?? null);
    const stats = await getAdminStats(c.env.DB, range, tzOffset, now);
    return jsonResponse(c.req.raw, c.env, stats, 200);
  });

  return router;
}
