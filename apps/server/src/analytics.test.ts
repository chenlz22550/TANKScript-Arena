import { afterEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from './app.js';
import { LeaderboardDatabase } from './db.js';
import type { AdminStatsResponse } from './types.js';

const ADMIN = 'test-analytics-admin-secret';
const DAY_MS = 86_400_000;

let server: Server | null = null;
let db: LeaderboardDatabase | null = null;

async function startServer(options: { now?: () => number; adminToken?: string | undefined } = {}) {
  db = new LeaderboardDatabase({ seed: false });
  const adminToken = 'adminToken' in options ? options.adminToken : ADMIN;
  server = createApp(db, { adminToken, now: options.now }).listen(0);
  await new Promise<void>((resolve) => server!.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  const postEvent = (
    body: unknown,
    headers: Record<string, string> = {},
  ) =>
    fetch(`${base}/api/analytics/event`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  const getStats = (
    query = '',
    adminHeader: string | null = ADMIN,
  ) =>
    fetch(`${base}/api/admin/stats${query}`, {
      headers: adminHeader ? { 'x-admin-token': adminHeader } : {},
    });

  return { db, base, postEvent, getStats };
}

afterEach(() => {
  server?.close();
  server = null;
  db?.close();
  db = null;
});

describe('analytics API and storage', () => {
  it('validates event payloads strictly and sanitizes/truncates optional fields', async () => {
    let clock = Date.UTC(2026, 11, 20, 12, 0, 0);
    const api = await startServer({ now: () => clock });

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
      const res = await api.postEvent(payload);
      expect(res.status).toBe(400);
    }

    // Valid event with long fields and full referrer URL should be sanitized and truncated cleanly.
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

    const pvWithoutCountry = await api.postEvent(
      { eventType: 'page_view', visitorId: 'visitor_local_02' },
    );
    expect(pvWithoutCountry.status).toBe(202);

    const pvWithXXCountry = await api.postEvent(
      { eventType: 'page_view', visitorId: 'visitor_xx_03' },
      { 'cf-ipcountry': 'XX' },
    );
    expect(pvWithXXCountry.status).toBe(202);

    const statsRes = await api.getStats('?range=today&tzOffset=0');
    expect(statsRes.status).toBe(200);
    const stats = (await statsRes.json()) as AdminStatsResponse;

    expect(stats.environment.referrers).toEqual([
      { key: 'direct', count: 2, share: 0.6667 },
      { key: 'github.com', count: 1, share: 0.3333 },
    ]);
    expect(stats.environment.countries).toEqual([
      { key: 'JP', count: 1, share: 0.3333 },
      { key: 'LOCAL', count: 1, share: 0.3333 },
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

  it('ignores admin events completely without persisting to database', async () => {
    const api = await startServer();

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

    const eventsCount = (api.db.db.prepare('SELECT COUNT(*) AS c FROM analytics_events').get() as { c: number }).c;
    const visitorsCount = (api.db.db.prepare('SELECT COUNT(*) AS c FROM analytics_visitors').get() as { c: number }).c;
    const summaryCount = (api.db.db.prepare('SELECT COUNT(*) AS c FROM analytics_daily_summary').get() as { c: number }).c;

    expect(eventsCount).toBe(0);
    expect(visitorsCount).toBe(0);
    expect(summaryCount).toBe(0);
  });

  it('enforces admin auth on GET /api/admin/stats and validates query params', async () => {
    const api = await startServer();

    expect((await api.getStats('?range=7d', null)).status).toBe(403);
    expect((await api.getStats('?range=7d', 'wrong-token')).status).toBe(403);
    expect((await api.getStats('?range=invalid')).status).toBe(400);
    expect((await api.getStats('?range=7d&tzOffset=not-a-number')).status).toBe(400);

    // Empty database returns clean zeroed structures for all ranges.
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

  it('deduplicates new and returning visitors across days and aggregates features/targets/models Top 10', async () => {
    let clock = Date.UTC(2026, 11, 19, 10, 0, 0);
    const api = await startServer({ now: () => clock });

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

    // Day 2: visitor A returns, visitor C arrives for the first time.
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

    // 12 distinct targets and models to verify Top 10 capping & challenge/duel split
    for (let i = 1; i <= 12; i += 1) {
      const count = 13 - i; // target-1 gets 12 events ... target-12 gets 1 event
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

    // Check today (Day 2 UTC)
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

    // Check 7d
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
    expect(weekStats.features).toHaveLength(6);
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
    expect(weekStats.topTargets[9].id).toBe('target-10');
    expect(weekStats.topModels).toHaveLength(10);
    expect(weekStats.topModels[0]).toEqual({
      modelName: 'Model-01',
      total: 12,
      challenges: 6,
      duels: 6,
    });

    // Check all: visitor_alpha_1 visited on Day 1 & Day 2 -> returningVisitors = 1, newVisitors = 2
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
    // Verify daily summary did not double-count environment on Day 1 repeat visit
    expect(allStats.environment.devices).toEqual([
      { key: 'desktop', count: 2, share: 0.5 },
      { key: 'mobile', count: 1, share: 0.25 },
      { key: 'tablet', count: 1, share: 0.25 },
    ]);
  });

  it('buckets hourly and daily trends accurately according to client tzOffset', async () => {
    let clock = Date.UTC(2026, 11, 20, 15, 30, 0); // UTC 15:30 -> UTC+8 2026-12-20 23:30
    const api = await startServer({ now: () => clock });

    await api.postEvent({ eventType: 'page_view', visitorId: 'tz_visitor_001' });

    clock = Date.UTC(2026, 11, 20, 16, 30, 0); // UTC 16:30 -> UTC+8 2026-12-21 00:30
    await api.postEvent({ eventType: 'page_view', visitorId: 'tz_visitor_002' });

    // Query at UTC 2026-12-21 02:00 (UTC+8 2026-12-21 10:00, UTC-5 2026-12-20 21:00)
    clock = Date.UTC(2026, 11, 21, 2, 0, 0);

    // UTC+8 (getTimezoneOffset() === -480)
    const cnToday = (await (await api.getStats('?range=today&tzOffset=-480')).json()) as AdminStatsResponse;
    expect(cnToday.overview.totalPv).toBe(1);
    expect(cnToday.overview.todayPv).toBe(1);
    expect(cnToday.overview.peakBucket).toBe('00:00');
    expect(cnToday.trend[0]).toEqual({ bucket: '00:00', pv: 1, uv: 1, newUv: 1 });

    const cn7d = (await (await api.getStats('?range=7d&tzOffset=-480')).json()) as AdminStatsResponse;
    expect(cn7d.trend.slice(-2)).toEqual([
      { bucket: '2026-12-20', pv: 1, uv: 1, newUv: 1 },
      { bucket: '2026-12-21', pv: 1, uv: 1, newUv: 1 },
    ]);

    // UTC (tzOffset === 0): both events occurred on 2026-12-20 UTC, so today (2026-12-21 UTC) has 0 PV
    const utcToday = (await (await api.getStats('?range=today&tzOffset=0')).json()) as AdminStatsResponse;
    expect(utcToday.overview.totalPv).toBe(0);
    expect(utcToday.overview.todayPv).toBe(0);
    expect(utcToday.overview.peakBucket).toBeNull();

    // UTC-5 (getTimezoneOffset() === 300): local date is still 2026-12-20; events at 10:30 & 11:30
    const nyToday = (await (await api.getStats('?range=today&tzOffset=300')).json()) as AdminStatsResponse;
    expect(nyToday.overview.totalPv).toBe(2);
    expect(nyToday.trend[10]).toEqual({ bucket: '10:00', pv: 1, uv: 1, newUv: 1 });
    expect(nyToday.trend[11]).toEqual({ bucket: '11:00', pv: 1, uv: 1, newUv: 1 });
  });

  it('retains permanent summary in all view after 90-day raw event pruning while keeping todayPv/todayUv local', async () => {
    const nowDay = Date.UTC(2026, 11, 20, 12, 0, 0);
    let clock = nowDay - 95 * DAY_MS; // 95 days ago
    const api = await startServer({ now: () => clock });

    // 95 days ago: historical visitor + feature + engage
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

    // 10 days ago: recent visitor
    clock = nowDay - 10 * DAY_MS;
    await api.postEvent(
      { eventType: 'page_view', visitorId: 'recent_visitor_02', deviceType: 'mobile', language: 'en' },
      { 'cf-ipcountry': 'US' },
    );

    // Today: historical visitor returns + new visitor
    clock = nowDay;
    await api.postEvent(
      { eventType: 'page_view', visitorId: 'ancient_visitor_1', deviceType: 'desktop', language: 'zh' },
      { 'cf-ipcountry': 'DE' },
    );
    await api.postEvent({ eventType: 'feature_use', visitorId: 'ancient_visitor_1', feature: 'battle_headless' });

    // Prune events older than 90 days
    const pruned = api.db.pruneOldAnalyticsEvents(clock);
    expect(pruned).toBe(3); // 3 events from 95 days ago removed

    const remainingEvents = (api.db.db.prepare('SELECT COUNT(*) AS c FROM analytics_events').get() as { c: number }).c;
    expect(remainingEvents).toBe(3); // 1 from 10d ago + 2 from today

    // 30d only sees events within 30 days
    const monthStats = (await (await api.getStats('?range=30d&tzOffset=0')).json()) as AdminStatsResponse;
    expect(monthStats.overview.totalPv).toBe(2);
    expect(monthStats.overview.totalUv).toBe(2);
    expect(monthStats.overview.todayPv).toBe(1);
    expect(monthStats.overview.todayUv).toBe(1);
    expect(monthStats.overview.totalFeatureEvents).toBe(1);

    // all still retains 95-day-old historical summary data + accurate todayPv/todayUv
    const allStats = (await (await api.getStats('?range=all&tzOffset=0')).json()) as AdminStatsResponse;
    expect(allStats.overview).toMatchObject({
      totalPv: 3,
      totalUv: 2,
      newVisitors: 1, // recent_visitor_02 only seen on 1 day
      returningVisitors: 1, // ancient_visitor_1 returned after 95 days
      todayPv: 1,
      todayUv: 1,
      totalFeatureEvents: 2,
    });
    expect(allStats.trend).toHaveLength(3);
    expect(allStats.trend[0].pv).toBe(1); // 95 days ago bucket preserved!
    expect(allStats.topTargets).toEqual([
      { id: 'legacy-boss', label: 'Legacy Boss', modelName: '', total: 1, challenges: 0, duels: 1 },
    ]);
    expect(allStats.topModels).toEqual([
      { modelName: 'Unknown', total: 1, challenges: 0, duels: 1 },
    ]);
    expect(allStats.environment.referrers.some((r) => r.key === 'hn.algolia.com')).toBe(true);
  });

  it('auto-prunes expired raw events periodically on writes', async () => {
    const nowDay = Date.UTC(2026, 11, 20, 12, 0, 0);
    let clock = nowDay - 100 * DAY_MS;
    const api = await startServer({ now: () => clock });

    await api.postEvent({ eventType: 'page_view', visitorId: 'old_visitor_auto1' });

    clock = nowDay;
    for (let i = 0; i < 49; i += 1) {
      await api.postEvent({ eventType: 'feature_use', visitorId: 'new_visitor_auto2', feature: 'duel' });
    }

    // 1 old + 49 new = 50 writes triggered auto-prune
    const oldest = api.db.db.prepare('SELECT MIN(created_at) AS minTs FROM analytics_events').get() as { minTs: number };
    expect(oldest.minTs).toBe(nowDay);
  });
});
