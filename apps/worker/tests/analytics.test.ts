import { afterEach, describe, expect, it } from 'vitest';
import type { AdminStatsResponse } from '@tankscript/shared';
import { pruneOldAnalyticsEvents } from '../src/analytics';
import { createWorkerApp, type WorkerAppOptions } from '../src/app';
import type { WorkerRequest } from '../src/env.d.ts';
import {
  createTestD1Database,
  createTestEnv,
  createTestExecutionContext,
  type TestD1Database,
} from './d1Adapter';

const ADMIN = 'test-analytics-admin-secret';
const BASE = 'https://arena.example.test';
const DAY_MS = 86_400_000;

let testDb: TestD1Database | null = null;

function setup(appOptions: WorkerAppOptions = {}) {
  testDb = createTestD1Database({ seed: false });
  const env = createTestEnv(testDb, { ADMIN_TOKEN: ADMIN });
  const ctx = createTestExecutionContext();
  const app = createWorkerApp(appOptions);

  const postEvent = (
    body: unknown,
    headers: Record<string, string> = {},
    cfCountry?: string,
  ) => {
    const request = new Request(`${BASE}/api/analytics/event`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }) as WorkerRequest;
    if (cfCountry !== undefined) {
      request.cf = { country: cfCountry };
    }
    return app.fetch(request, env, ctx as Parameters<typeof app.fetch>[2]);
  };

  const getStats = (query = '', adminHeader: string | null = ADMIN) =>
    app.fetch(
      new Request(`${BASE}/api/admin/stats${query}`, {
        headers: adminHeader ? { 'x-admin-token': adminHeader } : {},
      }),
      env,
      ctx as Parameters<typeof app.fetch>[2],
    );

  const verifyAdmin = () =>
    app.fetch(
      new Request(`${BASE}/api/admin/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: ADMIN }),
      }),
      env,
      ctx as Parameters<typeof app.fetch>[2],
    );

  return { db: testDb, env, ctx, app, postEvent, getStats, verifyAdmin };
}

afterEach(() => {
  testDb?.close();
  testDb = null;
});

describe('Worker analytics event ingestion and admin stats dashboard aggregation', () => {
  it('validates event payloads strictly and sanitizes/truncates optional fields', async () => {
    const clock = Date.UTC(2026, 11, 20, 12, 0, 0);
    const api = setup({ now: () => clock });

    const badPayloads: unknown[] = [
      null,
      [],
      { eventType: 'unknown', visitorId: 'visitor_0001' },
      { eventType: 'page_view', visitorId: 'short' },
      { eventType: 'page_view', visitorId: 'a'.repeat(65) },
      { eventType: 'page_view', visitorId: 'bad visitor!' },
      { eventType: 'page_view', visitorId: 'visitor_0001', deviceType: 'smartwatch' },
      { eventType: 'page_view', visitorId: 'visitor_0001', language: 'fr' },
      { eventType: 'feature_use', visitorId: 'visitor_0001' },
      { eventType: 'feature_use', visitorId: 'visitor_0001', feature: 'invalid_feat' },
      { eventType: 'target_engage', visitorId: 'visitor_0001', engageKind: 'challenge' },
      { eventType: 'target_engage', visitorId: 'visitor_0001', engageKind: 'invalid', targetId: 't1' },
    ];

    for (const payload of badPayloads) {
      expect((await api.postEvent(payload)).status).toBe(400);
    }

    const pvRes = await api.postEvent(
      {
        eventType: 'page_view',
        visitorId: 'visitor_clean_01',
        deviceType: 'mobile',
        language: 'en',
        referrerHost: 'https://GitHub.com:443/user/repo?tab=readme',
      },
      { 'cf-ipcountry': 'jp' },
    );
    expect(pvRes.status).toBe(202);
    expect(await pvRes.json()).toEqual({ ok: true });

    const engageRes = await api.postEvent({
      eventType: 'target_engage',
      visitorId: 'visitor_clean_01',
      engageKind: 'challenge',
      targetId: 'x'.repeat(120),
      targetLabel: 'L'.repeat(200),
      modelName: 'M'.repeat(100),
    });
    expect(engageRes.status).toBe(202);

    // request.cf.country takes precedence
    expect((await api.postEvent({ eventType: 'page_view', visitorId: 'visitor_cf_002' }, {}, 'SG')).status).toBe(202);

    // XX country normalizes to UNKNOWN
    expect(
      (await api.postEvent({ eventType: 'page_view', visitorId: 'visitor_xx_003' }, { 'cf-ipcountry': 'XX' })).status,
    ).toBe(202);

    const stats = (await (await api.getStats('?range=today&tzOffset=0')).json()) as AdminStatsResponse;
    expect(stats.environment.referrers).toEqual([
      { key: 'direct', count: 2, share: 0.6667 },
      { key: 'github.com', count: 1, share: 0.3333 },
    ]);
    expect(stats.environment.countries).toEqual([
      { key: 'JP', count: 1, share: 0.3333 },
      { key: 'SG', count: 1, share: 0.3333 },
      { key: 'UNKNOWN', count: 1, share: 0.3333 },
    ]);
    expect(stats.topTargets[0]).toEqual({
      id: 'x'.repeat(80),
      label: 'L'.repeat(120),
      modelName: 'M'.repeat(64),
      total: 1,
      challenges: 1,
      duels: 0,
    });
  });

  it('ignores admin events across header, Bearer token, and HttpOnly cookie without writing to D1', async () => {
    const api = setup();

    const byHeader = await api.postEvent(
      { eventType: 'page_view', visitorId: 'admin_visitor_01' },
      { 'x-admin-token': ADMIN },
    );
    expect(byHeader.status).toBe(200);
    expect(await byHeader.json()).toEqual({ ok: true, ignored: true });

    const byBearer = await api.postEvent(
      { eventType: 'feature_use', visitorId: 'admin_visitor_01', feature: 'workbench' },
      { authorization: `Bearer ${ADMIN}` },
    );
    expect(byBearer.status).toBe(200);
    expect(await byBearer.json()).toEqual({ ok: true, ignored: true });

    const loginRes = await api.verifyAdmin();
    const cookiePair = (loginRes.headers.get('set-cookie') ?? '').split(';')[0];
    const byCookie = await api.postEvent(
      { eventType: 'page_view', visitorId: 'admin_visitor_02' },
      { cookie: cookiePair },
    );
    expect(byCookie.status).toBe(200);
    expect(await byCookie.json()).toEqual({ ok: true, ignored: true });

    expect((api.db.raw.prepare('SELECT COUNT(*) AS c FROM analytics_events').get() as { c: number }).c).toBe(0);
    expect((api.db.raw.prepare('SELECT COUNT(*) AS c FROM analytics_visitors').get() as { c: number }).c).toBe(0);
    expect((api.db.raw.prepare('SELECT COUNT(*) AS c FROM analytics_daily_summary').get() as { c: number }).c).toBe(0);
  });

  it('enforces admin auth on GET /api/admin/stats, validates query params, and returns zeroed empty structures', async () => {
    const api = setup();

    expect((await api.getStats('?range=7d', null)).status).toBe(403);
    expect((await api.getStats('?range=7d', 'wrong')).status).toBe(403);
    expect((await api.getStats('?range=invalid')).status).toBe(400);
    expect((await api.getStats('?range=7d&tzOffset=not-a-number')).status).toBe(400);

    for (const [range, expectedLen, expectedGranularity] of [
      ['today', 24, 'hour'],
      ['7d', 7, 'day'],
      ['30d', 30, 'day'],
      ['all', 0, 'day'],
    ] as const) {
      const res = await api.getStats(`?range=${range}&tzOffset=-480`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as AdminStatsResponse;
      expect(body.range).toBe(range);
      expect(body.granularity).toBe(expectedGranularity);
      expect(body.retentionDays).toBe(90);
      expect(body.trend).toHaveLength(expectedLen);
      expect(body.overview).toEqual({
        totalPv: 0,
        totalUv: 0,
        newVisitors: 0,
        returningVisitors: 0,
        todayPv: 0,
        todayUv: 0,
        peakBucket: null,
        peakPv: 0,
        totalFeatureEvents: 0,
      });
      expect(body.features).toHaveLength(6);
      expect(body.features.every((f) => f.count === 0 && f.share === 0)).toBe(true);
      expect(body.topTargets).toEqual([]);
      expect(body.topModels).toEqual([]);
    }
  });

  it('deduplicates visitors across days and aggregates features/targets/models Top 10 accurately', async () => {
    let clock = Date.UTC(2026, 11, 19, 10, 0, 0);
    const api = setup({ now: () => clock });

    // Day 1: visitor A visits twice, visitor B visits once.
    await api.postEvent(
      { eventType: 'page_view', visitorId: 'visitor_alpha_1', deviceType: 'desktop', language: 'zh', referrerHost: 'google.com' },
      { 'cf-ipcountry': 'CN' },
    );
    clock += 60_000;
    await api.postEvent(
      { eventType: 'page_view', visitorId: 'visitor_alpha_1', deviceType: 'desktop', language: 'zh', referrerHost: 'google.com' },
      { 'cf-ipcountry': 'CN' },
    );
    await api.postEvent(
      { eventType: 'page_view', visitorId: 'visitor_beta_02', deviceType: 'mobile', language: 'en', referrerHost: 'direct' },
      { 'cf-ipcountry': 'US' },
    );

    // Day 2: visitor A returns, visitor C arrives for first time.
    clock = Date.UTC(2026, 11, 20, 14, 0, 0);
    await api.postEvent(
      { eventType: 'page_view', visitorId: 'visitor_alpha_1', deviceType: 'desktop', language: 'zh', referrerHost: 'direct' },
      { 'cf-ipcountry': 'CN' },
    );
    await api.postEvent(
      { eventType: 'page_view', visitorId: 'visitor_gamma_3', deviceType: 'tablet', language: 'en', referrerHost: 'x.com' },
      { 'cf-ipcountry': 'SG' },
    );

    // Feature uses
    await api.postEvent({ eventType: 'feature_use', visitorId: 'visitor_alpha_1', feature: 'battle_3d' });
    await api.postEvent({ eventType: 'feature_use', visitorId: 'visitor_alpha_1', feature: 'battle_3d' });
    await api.postEvent({ eventType: 'feature_use', visitorId: 'visitor_alpha_1', feature: 'workbench' });
    await api.postEvent({ eventType: 'feature_use', visitorId: 'visitor_gamma_3', feature: 'challenge' });

    // 12 distinct targets & models to test Top 10 capping
    for (let i = 1; i <= 12; i += 1) {
      const count = 13 - i;
      for (let k = 0; k < count; k += 1) {
        await api.postEvent({
          eventType: 'target_engage',
          visitorId: 'visitor_alpha_1',
          engageKind: k % 2 === 0 ? 'challenge' : 'duel',
          targetId: `target-${String(i).padStart(2, '0')}`,
          targetLabel: `Bot ${i}`,
          modelName: i === 12 ? '' : `Model-${String(i).padStart(2, '0')}`,
        });
      }
    }

    const todayStats = (await (await api.getStats('?range=today&tzOffset=0')).json()) as AdminStatsResponse;
    expect(todayStats.overview).toMatchObject({
      totalPv: 2,
      totalUv: 2,
      newVisitors: 1,
      returningVisitors: 1,
      todayPv: 2,
      todayUv: 2,
      peakBucket: '14:00',
      peakPv: 2,
      totalFeatureEvents: 4,
    });

    const weekStats = (await (await api.getStats('?range=7d&tzOffset=0')).json()) as AdminStatsResponse;
    expect(weekStats.overview).toMatchObject({
      totalPv: 5,
      totalUv: 3,
      newVisitors: 3,
      returningVisitors: 0,
      todayPv: 2,
      todayUv: 2,
      peakBucket: '2026-12-19',
      peakPv: 3,
      totalFeatureEvents: 4,
    });
    expect(weekStats.features[0]).toEqual({ feature: 'battle_3d', count: 2, share: 0.5 });
    expect(weekStats.topTargets).toHaveLength(10);
    expect(weekStats.topTargets[0]).toEqual({
      id: 'target-01',
      label: 'Bot 1',
      modelName: 'Model-01',
      total: 12,
      challenges: 6,
      duels: 6,
    });
    expect(weekStats.topModels).toHaveLength(10);

    const allStats = (await (await api.getStats('?range=all&tzOffset=0')).json()) as AdminStatsResponse;
    expect(allStats.overview).toMatchObject({
      totalPv: 5,
      totalUv: 3,
      newVisitors: 2,
      returningVisitors: 1,
      todayPv: 2,
      todayUv: 2,
      peakBucket: '2026-12-19',
      peakPv: 3,
      totalFeatureEvents: 4,
    });
    expect(allStats.trend).toEqual([
      { bucket: '2026-12-19', pv: 3, uv: 2, newUv: 2 },
      { bucket: '2026-12-20', pv: 2, uv: 2, newUv: 1 },
    ]);
    expect(allStats.environment.devices).toEqual([
      { key: 'desktop', count: 2, share: 0.5 },
      { key: 'mobile', count: 1, share: 0.25 },
      { key: 'tablet', count: 1, share: 0.25 },
    ]);
  });

  it('buckets hourly and daily trends accurately according to client tzOffset', async () => {
    let clock = Date.UTC(2026, 11, 20, 15, 30, 0);
    const api = setup({ now: () => clock });

    await api.postEvent({ eventType: 'page_view', visitorId: 'tz_visitor_001' });

    clock = Date.UTC(2026, 11, 20, 16, 30, 0);
    await api.postEvent({ eventType: 'page_view', visitorId: 'tz_visitor_002' });

    clock = Date.UTC(2026, 11, 21, 2, 0, 0);

    const cnToday = (await (await api.getStats('?range=today&tzOffset=-480')).json()) as AdminStatsResponse;
    expect(cnToday.overview.totalPv).toBe(1);
    expect(cnToday.overview.peakBucket).toBe('00:00');
    expect(cnToday.trend[0]).toEqual({ bucket: '00:00', pv: 1, uv: 1, newUv: 1 });

    const cn7d = (await (await api.getStats('?range=7d&tzOffset=-480')).json()) as AdminStatsResponse;
    expect(cn7d.trend.slice(-2)).toEqual([
      { bucket: '2026-12-20', pv: 1, uv: 1, newUv: 1 },
      { bucket: '2026-12-21', pv: 1, uv: 1, newUv: 1 },
    ]);

    const utcToday = (await (await api.getStats('?range=today&tzOffset=0')).json()) as AdminStatsResponse;
    expect(utcToday.overview.totalPv).toBe(0);
    expect(utcToday.overview.peakBucket).toBeNull();

    const nyToday = (await (await api.getStats('?range=today&tzOffset=300')).json()) as AdminStatsResponse;
    expect(nyToday.overview.totalPv).toBe(2);
    expect(nyToday.trend[10]).toEqual({ bucket: '10:00', pv: 1, uv: 1, newUv: 1 });
    expect(nyToday.trend[11]).toEqual({ bucket: '11:00', pv: 1, uv: 1, newUv: 1 });
  });

  it('retains permanent summary in all view after 90-day raw event pruning and auto-prunes on write', async () => {
    const nowDay = Date.UTC(2026, 11, 20, 12, 0, 0);
    let clock = nowDay - 95 * DAY_MS;
    const api = setup({ now: () => clock, analyticsPruneSampleRate: 0 });

    await api.postEvent(
      { eventType: 'page_view', visitorId: 'ancient_visitor_1', deviceType: 'desktop', language: 'zh', referrerHost: 'hn.algolia.com' },
      { 'cf-ipcountry': 'DE' },
    );
    await api.postEvent({ eventType: 'feature_use', visitorId: 'ancient_visitor_1', feature: 'gauntlet' });
    await api.postEvent({
      eventType: 'target_engage',
      visitorId: 'ancient_visitor_1',
      engageKind: 'duel',
      targetId: 'legacy-boss',
      targetLabel: 'Legacy Boss',
      modelName: '',
    });

    clock = nowDay - 10 * DAY_MS;
    await api.postEvent(
      { eventType: 'page_view', visitorId: 'recent_visitor_02', deviceType: 'mobile', language: 'en' },
      { 'cf-ipcountry': 'US' },
    );

    clock = nowDay;
    await api.postEvent(
      { eventType: 'page_view', visitorId: 'ancient_visitor_1', deviceType: 'desktop', language: 'zh' },
      { 'cf-ipcountry': 'DE' },
    );
    await api.postEvent({ eventType: 'feature_use', visitorId: 'ancient_visitor_1', feature: 'battle_headless' });

    const pruned = await pruneOldAnalyticsEvents(api.db, clock);
    expect(pruned).toBe(3);

    const monthStats = (await (await api.getStats('?range=30d&tzOffset=0')).json()) as AdminStatsResponse;
    expect(monthStats.overview).toMatchObject({ totalPv: 2, totalUv: 2, todayPv: 1, todayUv: 1, totalFeatureEvents: 1 });

    const allStats = (await (await api.getStats('?range=all&tzOffset=0')).json()) as AdminStatsResponse;
    expect(allStats.overview).toMatchObject({
      totalPv: 3,
      totalUv: 2,
      newVisitors: 1,
      returningVisitors: 1,
      todayPv: 1,
      todayUv: 1,
      totalFeatureEvents: 2,
    });
    expect(allStats.trend).toHaveLength(3);
    expect(allStats.topTargets).toEqual([
      { id: 'legacy-boss', label: 'Legacy Boss', modelName: '', total: 1, challenges: 0, duels: 1 },
    ]);
    expect(allStats.topModels).toEqual([
      { modelName: 'Unknown', total: 1, challenges: 0, duels: 1 },
    ]);

    // Deterministic auto-prune on write via waitUntil when sampleRate = 1
    const autoPruneApp = createWorkerApp({ now: () => clock, analyticsPruneSampleRate: 1 });
    api.db.raw
      .prepare(
        `INSERT INTO analytics_events (event_type, visitor_id, is_new_visitor, created_at, day_utc)
         VALUES ('page_view', 'expired_auto_01', 1, ?, '2026-01-01')`,
      )
      .run(nowDay - 120 * DAY_MS);

    await autoPruneApp.fetch(
      new Request(`${BASE}/api/analytics/event`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ eventType: 'feature_use', visitorId: 'recent_visitor_02', feature: 'duel' }),
      }),
      api.env,
      api.ctx as Parameters<typeof autoPruneApp.fetch>[2],
    );
    await api.ctx.flush();

    const expiredLeft = (
      api.db.raw.prepare("SELECT COUNT(*) AS c FROM analytics_events WHERE visitor_id = 'expired_auto_01'").get() as { c: number }
    ).c;
    expect(expiredLeft).toBe(0);
  });
});
