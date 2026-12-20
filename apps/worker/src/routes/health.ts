import { Hono } from 'hono';
import type { AppConfigResponse } from '@tankscript/shared';
import { resolveAnonIdentity } from '../lib/anon';
import { jsonResponse, type WorkerHonoEnv } from '../lib/http';

export function createHealthRoutes(): Hono<WorkerHonoEnv> {
  const router = new Hono<WorkerHonoEnv>();

  router.get('/api/health', (c) => jsonResponse(c.req.raw, c.env, { ok: true }));

  router.get('/api/config', async (c) => {
    const anon = await resolveAnonIdentity(c.req.raw, c.env);
    const turnstileSiteKey = (c.env.TURNSTILE_SITE_KEY ?? '').trim() || null;
    const turnstileEnabled = Boolean(turnstileSiteKey && (c.env.TURNSTILE_SECRET ?? '').trim());
    const body: AppConfigResponse = {
      turnstileSiteKey,
      turnstileEnabled,
      anonIdShort: anon.anonId.slice(0, 8),
    };
    return jsonResponse(
      c.req.raw,
      c.env,
      body,
      200,
      anon.setCookieHeader ? { 'set-cookie': anon.setCookieHeader } : undefined,
    );
  });

  return router;
}
