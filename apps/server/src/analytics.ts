import type Database from 'better-sqlite3';
import type {
  AdminStatsBreakdownItem,
  AdminStatsFeatureItem,
  AdminStatsModelItem,
  AdminStatsResponse,
  AdminStatsTargetItem,
  AdminStatsTrendPoint,
  AnalyticsDeviceType,
  AnalyticsEngageKind,
  AnalyticsEventType,
  AnalyticsFeature,
  AnalyticsLanguage,
  AnalyticsRange,
  NormalizedAnalyticsEvent,
} from './types.js';

export const ANALYTICS_RETENTION_DAYS = 90;
const DAY_MS = 86_400_000;
const RETENTION_MS = ANALYTICS_RETENTION_DAYS * DAY_MS;
const AUTO_PRUNE_EVERY_WRITES = 50;
const AUTO_PRUNE_MIN_INTERVAL_MS = 60 * 60 * 1000;

const VALID_EVENT_TYPES = new Set<AnalyticsEventType>(['page_view', 'feature_use', 'target_engage']);
const ALL_FEATURES: readonly AnalyticsFeature[] = [
  'battle_3d',
  'battle_headless',
  'duel',
  'challenge',
  'workbench',
  'gauntlet',
];
const VALID_FEATURES = new Set<AnalyticsFeature>(ALL_FEATURES);
const VALID_ENGAGE_KINDS = new Set<AnalyticsEngageKind>(['challenge', 'duel']);
const VALID_DEVICE_TYPES = new Set<AnalyticsDeviceType>(['desktop', 'mobile', 'tablet']);
const VALID_LANGUAGES = new Set<AnalyticsLanguage>(['zh', 'en', 'other']);
const VALID_RANGES = new Set<AnalyticsRange>(['today', '7d', '30d', 'all']);
const VISITOR_ID_PATTERN = /^[a-zA-Z0-9_-]{8,64}$/;
const ISO_COUNTRY_PATTERN = /^[A-Z]{2}$/;

export class AnalyticsValidationError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = 'AnalyticsValidationError';
  }
}

export function initAnalyticsSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS analytics_visitors (
      visitor_id TEXT PRIMARY KEY,
      first_seen_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      first_seen_day TEXT NOT NULL,
      last_seen_day TEXT NOT NULL,
      country TEXT NOT NULL DEFAULT 'UNKNOWN',
      device_type TEXT NOT NULL DEFAULT 'desktop',
      language TEXT NOT NULL DEFAULT 'zh',
      referrer_host TEXT NOT NULL DEFAULT 'direct'
    );
    CREATE INDEX IF NOT EXISTS idx_analytics_visitors_first_day ON analytics_visitors(first_seen_day);

    CREATE TABLE IF NOT EXISTS analytics_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,
      visitor_id TEXT NOT NULL,
      is_new_visitor INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      day_utc TEXT NOT NULL,
      feature TEXT NOT NULL DEFAULT '',
      target_id TEXT NOT NULL DEFAULT '',
      target_label TEXT NOT NULL DEFAULT '',
      model_name TEXT NOT NULL DEFAULT '',
      engage_kind TEXT NOT NULL DEFAULT '',
      device_type TEXT NOT NULL DEFAULT 'desktop',
      language TEXT NOT NULL DEFAULT 'zh',
      country TEXT NOT NULL DEFAULT 'UNKNOWN',
      referrer_host TEXT NOT NULL DEFAULT 'direct'
    );
    CREATE INDEX IF NOT EXISTS idx_analytics_events_created ON analytics_events(created_at);
    CREATE INDEX IF NOT EXISTS idx_analytics_events_type_created ON analytics_events(event_type, created_at);

    CREATE TABLE IF NOT EXISTS analytics_daily_summary (
      day_utc TEXT NOT NULL,
      metric_type TEXT NOT NULL,
      metric_key TEXT NOT NULL,
      metric_meta TEXT NOT NULL DEFAULT '',
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day_utc, metric_type, metric_key)
    );
    CREATE INDEX IF NOT EXISTS idx_analytics_daily_type_day ON analytics_daily_summary(metric_type, day_utc);
  `);
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

export function formatUtcDay(epochMs: number): string {
  const date = new Date(epochMs);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function formatLocalDay(epochMs: number, tzOffsetMinutes: number): string {
  return formatUtcDay(epochMs - tzOffsetMinutes * 60_000);
}

function formatLocalHourBucket(epochMs: number, tzOffsetMinutes: number): string {
  const date = new Date(epochMs - tzOffsetMinutes * 60_000);
  return `${pad2(date.getUTCHours())}:00`;
}

function roundShare(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 0;
  return Math.round(ratio * 10_000) / 10_000;
}

export function normalizeCountryCode(rawHeader: string | undefined): string {
  if (typeof rawHeader !== 'string' || !rawHeader.trim()) return 'LOCAL';
  const code = rawHeader.trim().toUpperCase();
  if (code === 'XX' || !ISO_COUNTRY_PATTERN.test(code)) return 'UNKNOWN';
  return code;
}

function normalizeReferrerHost(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') return 'direct';
  if (typeof raw !== 'string') {
    throw new AnalyticsValidationError('referrerHost must be a string');
  }
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === 'direct') return 'direct';
  let host = trimmed;
  if (host.includes('://')) {
    try {
      host = new URL(host).hostname.toLowerCase();
    } catch {
      host = host.replace(/^[a-z]+:\/\//, '');
    }
  }
  host = host.split(/[/?#]/)[0] ?? '';
  host = host.replace(/:\d+$/, '').trim();
  host = host.replace(/[^a-z0-9._-]/g, '').slice(0, 128);
  return host || 'direct';
}

function normalizeOptionalString(raw: unknown, fieldName: string, maxLen: number): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') {
    throw new AnalyticsValidationError(`${fieldName} must be a string`);
  }
  return raw.trim().slice(0, maxLen);
}

export function validateAnalyticsEventPayload(raw: unknown): NormalizedAnalyticsEvent {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AnalyticsValidationError('Analytics event payload must be a JSON object');
  }
  const body = raw as Record<string, unknown>;

  if (typeof body.eventType !== 'string' || !VALID_EVENT_TYPES.has(body.eventType as AnalyticsEventType)) {
    throw new AnalyticsValidationError('eventType must be one of page_view, feature_use, target_engage');
  }
  const eventType = body.eventType as AnalyticsEventType;

  if (typeof body.visitorId !== 'string') {
    throw new AnalyticsValidationError('visitorId is required');
  }
  const visitorId = body.visitorId.trim();
  if (!VISITOR_ID_PATTERN.test(visitorId)) {
    throw new AnalyticsValidationError('visitorId must be 8..64 characters matching [a-zA-Z0-9_-]');
  }

  let deviceType: AnalyticsDeviceType = 'desktop';
  if (body.deviceType !== undefined && body.deviceType !== null && body.deviceType !== '') {
    if (typeof body.deviceType !== 'string' || !VALID_DEVICE_TYPES.has(body.deviceType as AnalyticsDeviceType)) {
      throw new AnalyticsValidationError('deviceType must be one of desktop, mobile, tablet');
    }
    deviceType = body.deviceType as AnalyticsDeviceType;
  }

  let language: AnalyticsLanguage = 'zh';
  if (body.language !== undefined && body.language !== null && body.language !== '') {
    if (typeof body.language !== 'string' || !VALID_LANGUAGES.has(body.language as AnalyticsLanguage)) {
      throw new AnalyticsValidationError('language must be one of zh, en, other');
    }
    language = body.language as AnalyticsLanguage;
  }

  const referrerHost = normalizeReferrerHost(body.referrerHost);

  let feature: AnalyticsFeature | '' = '';
  let targetId = '';
  let targetLabel = '';
  let modelName = '';
  let engageKind: AnalyticsEngageKind | '' = '';

  if (eventType === 'feature_use') {
    if (typeof body.feature !== 'string' || !VALID_FEATURES.has(body.feature as AnalyticsFeature)) {
      throw new AnalyticsValidationError(
        'feature must be one of battle_3d, battle_headless, duel, challenge, workbench, gauntlet',
      );
    }
    feature = body.feature as AnalyticsFeature;
  } else if (eventType === 'target_engage') {
    if (typeof body.engageKind !== 'string' || !VALID_ENGAGE_KINDS.has(body.engageKind as AnalyticsEngageKind)) {
      throw new AnalyticsValidationError('engageKind must be one of challenge, duel');
    }
    engageKind = body.engageKind as AnalyticsEngageKind;
    targetId = normalizeOptionalString(body.targetId, 'targetId', 80);
    targetLabel = normalizeOptionalString(body.targetLabel, 'targetLabel', 120);
    modelName = normalizeOptionalString(body.modelName, 'modelName', 64);
    if (!targetId && !targetLabel) {
      throw new AnalyticsValidationError('targetId or targetLabel is required for target_engage');
    }
  }

  return {
    eventType,
    visitorId,
    feature,
    targetId,
    targetLabel,
    modelName,
    engageKind,
    deviceType,
    language,
    referrerHost,
  };
}

export function parseAdminStatsQuery(
  rawRange: unknown,
  rawTzOffset: unknown,
): { range: AnalyticsRange; tzOffset: number } {
  const rangeStr = rawRange === undefined || rawRange === null || rawRange === '' ? '7d' : String(rawRange);
  if (!VALID_RANGES.has(rangeStr as AnalyticsRange)) {
    throw new AnalyticsValidationError('range must be one of today, 7d, 30d, all');
  }
  const range = rangeStr as AnalyticsRange;

  let tzOffset = 0;
  if (rawTzOffset !== undefined && rawTzOffset !== null && rawTzOffset !== '') {
    const parsed = Number(rawTzOffset);
    if (!Number.isFinite(parsed)) {
      throw new AnalyticsValidationError('tzOffset must be a finite integer in minutes');
    }
    tzOffset = Math.max(-840, Math.min(840, Math.trunc(parsed)));
  }

  return { range, tzOffset };
}

function buildBreakdown(counts: Map<string, number>, limit?: number): AdminStatsBreakdownItem[] {
  let total = 0;
  for (const count of counts.values()) total += count;
  const sorted = [...counts.entries()]
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const sliced = limit !== undefined ? sorted.slice(0, limit) : sorted;
  return sliced.map(([key, count]) => ({
    key,
    count,
    share: total > 0 ? roundShare(count / total) : 0,
  }));
}

function findPeak(trend: AdminStatsTrendPoint[]): { peakBucket: string | null; peakPv: number } {
  let peakBucket: string | null = null;
  let peakPv = 0;
  for (const point of trend) {
    if (point.pv > peakPv) {
      peakPv = point.pv;
      peakBucket = point.bucket;
    }
  }
  return { peakBucket, peakPv };
}

function buildFeatureList(
  featureCounts: Map<AnalyticsFeature, number>,
  totalFeatureEvents: number,
): AdminStatsFeatureItem[] {
  return ALL_FEATURES.map((feature, index) => ({
    feature,
    count: featureCounts.get(feature) ?? 0,
    index,
  }))
    .sort((a, b) => b.count - a.count || a.index - b.index)
    .map(({ feature, count }) => ({
      feature,
      count,
      share: totalFeatureEvents > 0 ? roundShare(count / totalFeatureEvents) : 0,
    }));
}

function parseTargetMeta(rawMeta: string): { label?: string; modelName?: string } {
  if (!rawMeta) return {};
  try {
    const parsed = JSON.parse(rawMeta) as Record<string, unknown>;
    return {
      label: typeof parsed.label === 'string' ? parsed.label : undefined,
      modelName: typeof parsed.modelName === 'string' ? parsed.modelName : undefined,
    };
  } catch {
    return {};
  }
}

export class AnalyticsStore {
  private writesSincePrune = 0;
  private lastPruneAt = 0;

  constructor(private readonly db: Database.Database) {}

  pruneOldAnalyticsEvents(nowMs = Date.now()): number {
    const cutoff = nowMs - RETENTION_MS;
    const result = this.db.prepare('DELETE FROM analytics_events WHERE created_at < ?').run(cutoff);
    this.lastPruneAt = nowMs;
    this.writesSincePrune = 0;
    return result.changes;
  }

  recordEvent(
    event: NormalizedAnalyticsEvent,
    context: { country: string; nowMs?: number },
  ): void {
    const nowMs = context.nowMs ?? Date.now();
    const dayUtc = formatUtcDay(nowMs);
    const country = context.country || 'LOCAL';

    const selectVisitor = this.db.prepare(
      'SELECT first_seen_at, last_seen_at, first_seen_day, last_seen_day FROM analytics_visitors WHERE visitor_id = ?',
    );
    const insertVisitor = this.db.prepare(`
      INSERT INTO analytics_visitors (
        visitor_id, first_seen_at, last_seen_at, first_seen_day, last_seen_day,
        country, device_type, language, referrer_host
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updateVisitorSameDay = this.db.prepare(`
      UPDATE analytics_visitors
      SET last_seen_at = MAX(last_seen_at, ?),
          first_seen_at = MIN(first_seen_at, ?)
      WHERE visitor_id = ?
    `);
    const updateVisitorNewDay = this.db.prepare(`
      UPDATE analytics_visitors
      SET last_seen_at = MAX(last_seen_at, ?),
          first_seen_at = MIN(first_seen_at, ?),
          last_seen_day = CASE WHEN ? > last_seen_day THEN ? ELSE last_seen_day END,
          first_seen_day = CASE WHEN ? < first_seen_day THEN ? ELSE first_seen_day END,
          country = ?,
          device_type = ?,
          language = ?,
          referrer_host = ?
      WHERE visitor_id = ?
    `);
    const insertEvent = this.db.prepare(`
      INSERT INTO analytics_events (
        event_type, visitor_id, is_new_visitor, created_at, day_utc,
        feature, target_id, target_label, model_name, engage_kind,
        device_type, language, country, referrer_host
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const upsertSummary = this.db.prepare(`
      INSERT INTO analytics_daily_summary (day_utc, metric_type, metric_key, metric_meta, count)
      VALUES (?, ?, ?, ?, 1)
      ON CONFLICT(day_utc, metric_type, metric_key)
      DO UPDATE SET
        count = count + 1,
        metric_meta = CASE WHEN excluded.metric_meta != '' THEN excluded.metric_meta ELSE analytics_daily_summary.metric_meta END
    `);

    const tx = this.db.transaction(() => {
      if (event.eventType === 'page_view') {
        const existing = selectVisitor.get(event.visitorId) as
          | { first_seen_at: number; last_seen_at: number; first_seen_day: string; last_seen_day: string }
          | undefined;

        let isNewVisitor = 0;
        let isFirstToday = false;

        if (!existing) {
          isNewVisitor = 1;
          isFirstToday = true;
          insertVisitor.run(
            event.visitorId,
            nowMs,
            nowMs,
            dayUtc,
            dayUtc,
            country,
            event.deviceType,
            event.language,
            event.referrerHost,
          );
        } else if (existing.last_seen_day !== dayUtc) {
          isFirstToday = true;
          updateVisitorNewDay.run(
            nowMs,
            nowMs,
            dayUtc,
            dayUtc,
            dayUtc,
            dayUtc,
            country,
            event.deviceType,
            event.language,
            event.referrerHost,
            event.visitorId,
          );
        } else {
          updateVisitorSameDay.run(nowMs, nowMs, event.visitorId);
        }

        insertEvent.run(
          event.eventType,
          event.visitorId,
          isNewVisitor,
          nowMs,
          dayUtc,
          '',
          '',
          '',
          '',
          '',
          event.deviceType,
          event.language,
          country,
          event.referrerHost,
        );

        upsertSummary.run(dayUtc, 'pv', 'total', '');
        if (isFirstToday) {
          upsertSummary.run(dayUtc, 'uv', 'total', '');
          if (isNewVisitor === 1) {
            upsertSummary.run(dayUtc, 'new_uv', 'total', '');
          }
          upsertSummary.run(dayUtc, 'device', event.deviceType, '');
          upsertSummary.run(dayUtc, 'language', event.language, '');
          upsertSummary.run(dayUtc, 'country', country, '');
          upsertSummary.run(dayUtc, 'referrer', event.referrerHost, '');
        }
        return;
      }

      if (event.eventType === 'feature_use') {
        insertEvent.run(
          event.eventType,
          event.visitorId,
          0,
          nowMs,
          dayUtc,
          event.feature,
          '',
          '',
          '',
          '',
          event.deviceType,
          event.language,
          country,
          event.referrerHost,
        );
        upsertSummary.run(dayUtc, 'feature', event.feature, '');
        return;
      }

      // target_engage
      insertEvent.run(
        event.eventType,
        event.visitorId,
        0,
        nowMs,
        dayUtc,
        '',
        event.targetId,
        event.targetLabel,
        event.modelName,
        event.engageKind,
        event.deviceType,
        event.language,
        country,
        event.referrerHost,
      );

      const targetKey = event.targetId || event.targetLabel;
      const targetMeta = JSON.stringify({
        label: event.targetLabel || event.targetId,
        modelName: event.modelName,
      });
      const targetMetric = event.engageKind === 'challenge' ? 'target_challenge' : 'target_duel';
      const modelMetric = event.engageKind === 'challenge' ? 'model_challenge' : 'model_duel';
      const modelKey = event.modelName || 'Unknown';

      upsertSummary.run(dayUtc, targetMetric, targetKey, targetMeta);
      upsertSummary.run(dayUtc, modelMetric, modelKey, '');
    });

    tx();

    this.writesSincePrune += 1;
    if (
      this.writesSincePrune >= AUTO_PRUNE_EVERY_WRITES ||
      (this.lastPruneAt > 0 && nowMs - this.lastPruneAt >= AUTO_PRUNE_MIN_INTERVAL_MS)
    ) {
      this.pruneOldAnalyticsEvents(nowMs);
    }
  }

  private getTodayWindow(nowMs: number, tzOffset: number): { todayStartMs: number; todayEndMs: number } {
    const localNow = new Date(nowMs - tzOffset * 60_000);
    const todayStartMs =
      Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth(), localNow.getUTCDate()) + tzOffset * 60_000;
    return { todayStartMs, todayEndMs: todayStartMs + DAY_MS };
  }

  private getTodayPvUv(todayStartMs: number, todayEndMs: number): { todayPv: number; todayUv: number } {
    const row = this.db
      .prepare(`
        SELECT COUNT(*) AS pv, COUNT(DISTINCT visitor_id) AS uv
        FROM analytics_events
        WHERE event_type = 'page_view' AND created_at >= ? AND created_at < ?
      `)
      .get(todayStartMs, todayEndMs) as { pv: number; uv: number } | undefined;
    return {
      todayPv: Number(row?.pv ?? 0),
      todayUv: Number(row?.uv ?? 0),
    };
  }

  getAdminStats(range: AnalyticsRange, tzOffset: number, nowMs = Date.now()): AdminStatsResponse {
    const { todayStartMs, todayEndMs } = this.getTodayWindow(nowMs, tzOffset);
    const { todayPv, todayUv } = this.getTodayPvUv(todayStartMs, todayEndMs);
    const generatedAt = new Date(nowMs).toISOString();

    if (range === 'all') {
      return this.getAllRangeStats(generatedAt, todayPv, todayUv);
    }

    const granularity: 'hour' | 'day' = range === 'today' ? 'hour' : 'day';
    const daySpan = range === 'today' ? 1 : range === '7d' ? 7 : 30;
    const startMs = todayStartMs - (daySpan - 1) * DAY_MS;
    const endMs = todayEndMs;

    const bucketKeys: string[] = [];
    if (granularity === 'hour') {
      for (let hour = 0; hour < 24; hour += 1) {
        bucketKeys.push(`${pad2(hour)}:00`);
      }
    } else {
      for (let i = 0; i < daySpan; i += 1) {
        bucketKeys.push(formatLocalDay(startMs + i * DAY_MS, tzOffset));
      }
    }

    const bucketStats = new Map<string, { pv: number; visitors: Set<string>; newVisitors: Set<string> }>();
    for (const key of bucketKeys) {
      bucketStats.set(key, { pv: 0, visitors: new Set(), newVisitors: new Set() });
    }

    const events = this.db
      .prepare(`
        SELECT event_type, visitor_id, is_new_visitor, created_at,
               feature, target_id, target_label, model_name, engage_kind,
               device_type, language, country, referrer_host
        FROM analytics_events
        WHERE created_at >= ? AND created_at < ?
        ORDER BY created_at ASC, id ASC
      `)
      .all(startMs, endMs) as Array<{
      event_type: AnalyticsEventType;
      visitor_id: string;
      is_new_visitor: number;
      created_at: number;
      feature: string;
      target_id: string;
      target_label: string;
      model_name: string;
      engage_kind: string;
      device_type: string;
      language: string;
      country: string;
      referrer_host: string;
    }>;

    let totalPv = 0;
    const allVisitors = new Set<string>();
    const newVisitorsSet = new Set<string>();
    const visitorEnv = new Map<
      string,
      { deviceType: string; language: string; country: string; referrerHost: string }
    >();

    const featureCounts = new Map<AnalyticsFeature, number>();
    let totalFeatureEvents = 0;

    const targetAgg = new Map<string, { id: string; label: string; modelName: string; challenges: number; duels: number }>();
    const modelAgg = new Map<string, { modelName: string; challenges: number; duels: number }>();

    for (const ev of events) {
      if (ev.event_type === 'page_view') {
        totalPv += 1;
        allVisitors.add(ev.visitor_id);
        if (ev.is_new_visitor === 1) newVisitorsSet.add(ev.visitor_id);
        visitorEnv.set(ev.visitor_id, {
          deviceType: ev.device_type || 'desktop',
          language: ev.language || 'zh',
          country: ev.country || 'UNKNOWN',
          referrerHost: ev.referrer_host || 'direct',
        });

        const bucket =
          granularity === 'hour'
            ? formatLocalHourBucket(ev.created_at, tzOffset)
            : formatLocalDay(ev.created_at, tzOffset);
        const slot = bucketStats.get(bucket);
        if (slot) {
          slot.pv += 1;
          slot.visitors.add(ev.visitor_id);
          if (ev.is_new_visitor === 1) slot.newVisitors.add(ev.visitor_id);
        }
      } else if (ev.event_type === 'feature_use') {
        if (VALID_FEATURES.has(ev.feature as AnalyticsFeature)) {
          const feat = ev.feature as AnalyticsFeature;
          featureCounts.set(feat, (featureCounts.get(feat) ?? 0) + 1);
          totalFeatureEvents += 1;
        }
      } else if (ev.event_type === 'target_engage') {
        const targetKey = ev.target_id || ev.target_label;
        const isChallenge = ev.engage_kind === 'challenge';
        const isDuel = ev.engage_kind === 'duel';
        if (targetKey && (isChallenge || isDuel)) {
          let t = targetAgg.get(targetKey);
          if (!t) {
            t = {
              id: targetKey,
              label: ev.target_label || targetKey,
              modelName: ev.model_name || '',
              challenges: 0,
              duels: 0,
            };
            targetAgg.set(targetKey, t);
          } else {
            if (ev.target_label) t.label = ev.target_label;
            if (ev.model_name) t.modelName = ev.model_name;
          }
          if (isChallenge) t.challenges += 1;
          if (isDuel) t.duels += 1;

          const modelKey = ev.model_name || 'Unknown';
          let m = modelAgg.get(modelKey);
          if (!m) {
            m = { modelName: modelKey, challenges: 0, duels: 0 };
            modelAgg.set(modelKey, m);
          }
          if (isChallenge) m.challenges += 1;
          if (isDuel) m.duels += 1;
        }
      }
    }

    const trend: AdminStatsTrendPoint[] = bucketKeys.map((bucket) => {
      const slot = bucketStats.get(bucket)!;
      return {
        bucket,
        pv: slot.pv,
        uv: slot.visitors.size,
        newUv: slot.newVisitors.size,
      };
    });

    const totalUv = allVisitors.size;
    const newVisitors = newVisitorsSet.size;
    const returningVisitors = Math.max(0, totalUv - newVisitors);
    const { peakBucket, peakPv } = findPeak(trend);

    const features = buildFeatureList(featureCounts, totalFeatureEvents);

    const topTargets: AdminStatsTargetItem[] = [...targetAgg.values()]
      .map((item) => ({
        id: item.id,
        label: item.label,
        modelName: item.modelName,
        total: item.challenges + item.duels,
        challenges: item.challenges,
        duels: item.duels,
      }))
      .sort((a, b) => b.total - a.total || b.challenges - a.challenges || a.id.localeCompare(b.id))
      .slice(0, 10);

    const topModels: AdminStatsModelItem[] = [...modelAgg.values()]
      .map((item) => ({
        modelName: item.modelName,
        total: item.challenges + item.duels,
        challenges: item.challenges,
        duels: item.duels,
      }))
      .sort((a, b) => b.total - a.total || b.challenges - a.challenges || a.modelName.localeCompare(b.modelName))
      .slice(0, 10);

    const deviceCounts = new Map<string, number>();
    const languageCounts = new Map<string, number>();
    const countryCounts = new Map<string, number>();
    const referrerCounts = new Map<string, number>();

    for (const env of visitorEnv.values()) {
      deviceCounts.set(env.deviceType, (deviceCounts.get(env.deviceType) ?? 0) + 1);
      languageCounts.set(env.language, (languageCounts.get(env.language) ?? 0) + 1);
      countryCounts.set(env.country, (countryCounts.get(env.country) ?? 0) + 1);
      referrerCounts.set(env.referrerHost, (referrerCounts.get(env.referrerHost) ?? 0) + 1);
    }

    return {
      range,
      granularity,
      generatedAt,
      retentionDays: ANALYTICS_RETENTION_DAYS,
      overview: {
        totalPv,
        totalUv,
        newVisitors,
        returningVisitors,
        todayPv,
        todayUv,
        peakBucket,
        peakPv,
        totalFeatureEvents,
      },
      trend,
      features,
      topTargets,
      topModels,
      environment: {
        devices: buildBreakdown(deviceCounts),
        languages: buildBreakdown(languageCounts),
        countries: buildBreakdown(countryCounts, 10),
        referrers: buildBreakdown(referrerCounts, 10),
      },
    };
  }

  private getAllRangeStats(generatedAt: string, todayPv: number, todayUv: number): AdminStatsResponse {
    const visitorTotals = this.db
      .prepare(`
        SELECT
          COUNT(*) AS totalUv,
          COALESCE(SUM(CASE WHEN last_seen_day > first_seen_day THEN 1 ELSE 0 END), 0) AS returningVisitors
        FROM analytics_visitors
      `)
      .get() as { totalUv: number; returningVisitors: number } | undefined;

    const totalUv = Number(visitorTotals?.totalUv ?? 0);
    const returningVisitors = Number(visitorTotals?.returningVisitors ?? 0);
    const newVisitors = Math.max(0, totalUv - returningVisitors);

    const summaryRows = this.db
      .prepare(`
        SELECT day_utc, metric_type, metric_key, metric_meta, count
        FROM analytics_daily_summary
        ORDER BY day_utc ASC
      `)
      .all() as Array<{
      day_utc: string;
      metric_type: string;
      metric_key: string;
      metric_meta: string;
      count: number;
    }>;

    let totalPv = 0;
    const trendMap = new Map<string, AdminStatsTrendPoint>();
    const featureCounts = new Map<AnalyticsFeature, number>();
    let totalFeatureEvents = 0;

    const targetAgg = new Map<string, { id: string; label: string; modelName: string; challenges: number; duels: number }>();
    const modelAgg = new Map<string, { modelName: string; challenges: number; duels: number }>();
    const deviceCounts = new Map<string, number>();
    const languageCounts = new Map<string, number>();
    const countryCounts = new Map<string, number>();
    const referrerCounts = new Map<string, number>();

    const ensureDay = (day: string): AdminStatsTrendPoint => {
      let point = trendMap.get(day);
      if (!point) {
        point = { bucket: day, pv: 0, uv: 0, newUv: 0 };
        trendMap.set(day, point);
      }
      return point;
    };

    for (const row of summaryRows) {
      const count = Number(row.count ?? 0);
      if (count <= 0) continue;

      switch (row.metric_type) {
        case 'pv':
          totalPv += count;
          ensureDay(row.day_utc).pv += count;
          break;
        case 'uv':
          ensureDay(row.day_utc).uv += count;
          break;
        case 'new_uv':
          ensureDay(row.day_utc).newUv += count;
          break;
        case 'feature':
          if (VALID_FEATURES.has(row.metric_key as AnalyticsFeature)) {
            const feat = row.metric_key as AnalyticsFeature;
            featureCounts.set(feat, (featureCounts.get(feat) ?? 0) + count);
            totalFeatureEvents += count;
          }
          break;
        case 'target_challenge':
        case 'target_duel': {
          const meta = parseTargetMeta(row.metric_meta);
          let item = targetAgg.get(row.metric_key);
          if (!item) {
            item = {
              id: row.metric_key,
              label: meta.label || row.metric_key,
              modelName: meta.modelName || '',
              challenges: 0,
              duels: 0,
            };
            targetAgg.set(row.metric_key, item);
          } else {
            if (meta.label) item.label = meta.label;
            if (meta.modelName) item.modelName = meta.modelName;
          }
          if (row.metric_type === 'target_challenge') item.challenges += count;
          else item.duels += count;
          break;
        }
        case 'model_challenge':
        case 'model_duel': {
          const key = row.metric_key || 'Unknown';
          let item = modelAgg.get(key);
          if (!item) {
            item = { modelName: key, challenges: 0, duels: 0 };
            modelAgg.set(key, item);
          }
          if (row.metric_type === 'model_challenge') item.challenges += count;
          else item.duels += count;
          break;
        }
        case 'device':
          deviceCounts.set(row.metric_key, (deviceCounts.get(row.metric_key) ?? 0) + count);
          break;
        case 'language':
          languageCounts.set(row.metric_key, (languageCounts.get(row.metric_key) ?? 0) + count);
          break;
        case 'country':
          countryCounts.set(row.metric_key, (countryCounts.get(row.metric_key) ?? 0) + count);
          break;
        case 'referrer':
          referrerCounts.set(row.metric_key, (referrerCounts.get(row.metric_key) ?? 0) + count);
          break;
        default:
          break;
      }
    }

    const trend = [...trendMap.values()].sort((a, b) => a.bucket.localeCompare(b.bucket));
    const { peakBucket, peakPv } = findPeak(trend);

    const features = buildFeatureList(featureCounts, totalFeatureEvents);

    const topTargets: AdminStatsTargetItem[] = [...targetAgg.values()]
      .map((item) => ({
        id: item.id,
        label: item.label,
        modelName: item.modelName,
        total: item.challenges + item.duels,
        challenges: item.challenges,
        duels: item.duels,
      }))
      .sort((a, b) => b.total - a.total || b.challenges - a.challenges || a.id.localeCompare(b.id))
      .slice(0, 10);

    const topModels: AdminStatsModelItem[] = [...modelAgg.values()]
      .map((item) => ({
        modelName: item.modelName,
        total: item.challenges + item.duels,
        challenges: item.challenges,
        duels: item.duels,
      }))
      .sort((a, b) => b.total - a.total || b.challenges - a.challenges || a.modelName.localeCompare(b.modelName))
      .slice(0, 10);

    return {
      range: 'all',
      granularity: 'day',
      generatedAt,
      retentionDays: ANALYTICS_RETENTION_DAYS,
      overview: {
        totalPv,
        totalUv,
        newVisitors,
        returningVisitors,
        todayPv,
        todayUv,
        peakBucket,
        peakPv,
        totalFeatureEvents,
      },
      trend,
      features,
      topTargets,
      topModels,
      environment: {
        devices: buildBreakdown(deviceCounts),
        languages: buildBreakdown(languageCounts),
        countries: buildBreakdown(countryCounts, 10),
        referrers: buildBreakdown(referrerCounts, 10),
      },
    };
  }
}
