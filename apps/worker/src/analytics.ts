import type { D1Database, D1PreparedStatement, ExecutionContext, WorkerRequest } from './env.d.ts';

export type AnalyticsEventType = 'page_view' | 'feature_use' | 'target_engage';
export type AnalyticsFeature = 'battle_3d' | 'battle_headless' | 'duel' | 'challenge' | 'workbench' | 'gauntlet';
export type AnalyticsEngageKind = 'challenge' | 'duel';
export type AnalyticsDeviceType = 'desktop' | 'mobile' | 'tablet';
export type AnalyticsLanguage = 'zh' | 'en' | 'other';
export type AnalyticsRange = 'today' | '7d' | '30d' | 'all';

export interface NormalizedAnalyticsEvent {
  eventType: AnalyticsEventType;
  visitorId: string;
  feature: AnalyticsFeature | '';
  targetId: string;
  targetLabel: string;
  modelName: string;
  engageKind: AnalyticsEngageKind | '';
  deviceType: AnalyticsDeviceType;
  language: AnalyticsLanguage;
  country: string;
  referrerHost: string;
}

export interface StatsTrendPoint {
  bucket: string;
  pv: number;
  uv: number;
  newUv: number;
}

export interface StatsFeatureItem {
  feature: AnalyticsFeature;
  count: number;
  share: number;
}

export interface StatsTargetItem {
  id: string;
  label: string;
  modelName: string;
  total: number;
  challenges: number;
  duels: number;
}

export interface StatsModelItem {
  modelName: string;
  total: number;
  challenges: number;
  duels: number;
}

export interface StatsBreakdownItem {
  key: string;
  count: number;
  share: number;
}

export interface AdminStatsResponse {
  range: AnalyticsRange;
  granularity: 'hour' | 'day';
  generatedAt: string;
  retentionDays: number;
  overview: {
    totalPv: number;
    totalUv: number;
    newVisitors: number;
    returningVisitors: number;
    todayPv: number;
    todayUv: number;
    peakBucket: string | null;
    peakPv: number;
    totalFeatureEvents: number;
  };
  trend: StatsTrendPoint[];
  features: StatsFeatureItem[];
  topTargets: StatsTargetItem[];
  topModels: StatsModelItem[];
  environment: {
    devices: StatsBreakdownItem[];
    languages: StatsBreakdownItem[];
    countries: StatsBreakdownItem[];
    referrers: StatsBreakdownItem[];
  };
}

export class AnalyticsValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AnalyticsValidationError';
  }
}

export const ANALYTICS_RETENTION_DAYS = 90;
const DAY_MS = 86_400_000;
const PRUNE_SAMPLE_RATE = 0.05;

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
const VALID_DEVICES = new Set<AnalyticsDeviceType>(['desktop', 'mobile', 'tablet']);
const VALID_LANGUAGES = new Set<AnalyticsLanguage>(['zh', 'en', 'other']);
const VALID_RANGES = new Set<AnalyticsRange>(['today', '7d', '30d', 'all']);

const VISITOR_ID_PATTERN = /^[a-zA-Z0-9_-]{8,64}$/;
const COUNTRY_CODE_PATTERN = /^[A-Z]{2}$/;

const UPSERT_SUMMARY_SQL = `
  INSERT INTO analytics_daily_summary (day_utc, metric_type, metric_key, metric_meta, count)
  VALUES (?, ?, ?, ?, 1)
  ON CONFLICT(day_utc, metric_type, metric_key)
  DO UPDATE SET
    count = count + 1,
    metric_meta = CASE
      WHEN excluded.metric_meta != '' THEN excluded.metric_meta
      ELSE analytics_daily_summary.metric_meta
    END
`;

const INSERT_EVENT_SQL = `
  INSERT INTO analytics_events (
    event_type, visitor_id, is_new_visitor, created_at, day_utc,
    feature, target_id, target_label, model_name, engage_kind,
    device_type, language, country, referrer_host
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

function roundShare(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 0;
  return Math.round(ratio * 10000) / 10000;
}

function formatUtcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

function formatShiftedDate(shiftedMs: number): string {
  const d = new Date(shiftedMs);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function getLocalDayStartUtcMs(nowMs: number, tzOffsetMinutes: number): number {
  const offsetMs = tzOffsetMinutes * 60_000;
  const shifted = new Date(nowMs - offsetMs);
  const localMidnightShifted = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
    0,
    0,
    0,
    0,
  );
  return localMidnightShifted + offsetMs;
}

function normalizeReferrerHost(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') return 'direct';
  if (typeof raw !== 'string') {
    throw new AnalyticsValidationError('referrerHost must be a string');
  }
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === 'direct') return 'direct';
  let candidate = trimmed;
  if (candidate.includes('://')) {
    try {
      candidate = new URL(candidate).hostname.toLowerCase();
    } catch {
      candidate = candidate.replace(/^[a-z]+:\/\//, '');
    }
  }
  candidate = candidate.split(/[/?#]/)[0] ?? '';
  candidate = candidate.replace(/:\d+$/, '').trim();
  const cleaned = candidate.replace(/[^a-z0-9._-]/g, '').slice(0, 128);
  return cleaned || 'direct';
}

function readOptionalTrimmedString(raw: unknown, fieldName: string, maxLen: number): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') {
    throw new AnalyticsValidationError(`${fieldName} must be a string`);
  }
  return raw.trim().slice(0, maxLen);
}

export function extractCountryFromRequest(request: WorkerRequest): string {
  const raw = (request.cf?.country || request.headers.get('cf-ipcountry') || '').trim().toUpperCase();
  if (!raw || raw === 'XX' || !COUNTRY_CODE_PATTERN.test(raw)) {
    return 'UNKNOWN';
  }
  return raw;
}

export function parseStatsRange(raw: string | null): AnalyticsRange {
  const value = (raw ?? '').trim() || '7d';
  if (!VALID_RANGES.has(value as AnalyticsRange)) {
    throw new AnalyticsValidationError('range must be one of today, 7d, 30d, all');
  }
  return value as AnalyticsRange;
}

export function parseTzOffsetMinutes(raw: string | null): number {
  if (raw === null || raw.trim() === '') return 0;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new AnalyticsValidationError('tzOffset must be a finite number');
  }
  return Math.max(-840, Math.min(840, Math.trunc(parsed)));
}

export function validateAnalyticsEventPayload(raw: unknown, country: string): NormalizedAnalyticsEvent {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AnalyticsValidationError('Invalid analytics event payload');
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
    throw new AnalyticsValidationError('visitorId must be 8-64 characters matching [a-zA-Z0-9_-]');
  }

  let deviceType: AnalyticsDeviceType = 'desktop';
  if (body.deviceType !== undefined && body.deviceType !== null && body.deviceType !== '') {
    if (typeof body.deviceType !== 'string' || !VALID_DEVICES.has(body.deviceType as AnalyticsDeviceType)) {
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
      throw new AnalyticsValidationError('feature is required and must be a valid feature key');
    }
    feature = body.feature as AnalyticsFeature;
  } else if (eventType === 'target_engage') {
    if (typeof body.engageKind !== 'string' || !VALID_ENGAGE_KINDS.has(body.engageKind as AnalyticsEngageKind)) {
      throw new AnalyticsValidationError('engageKind must be challenge or duel');
    }
    engageKind = body.engageKind as AnalyticsEngageKind;
    targetId = readOptionalTrimmedString(body.targetId, 'targetId', 80);
    targetLabel = readOptionalTrimmedString(body.targetLabel, 'targetLabel', 120);
    modelName = readOptionalTrimmedString(body.modelName, 'modelName', 64);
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
    country,
    referrerHost,
  };
}

function buildUpsertSummaryStatement(
  db: D1Database,
  dayUtc: string,
  metricType: string,
  metricKey: string,
  metricMeta = '',
): D1PreparedStatement {
  return db.prepare(UPSERT_SUMMARY_SQL).bind(dayUtc, metricType, metricKey, metricMeta);
}

function buildInsertEventStatement(
  db: D1Database,
  event: NormalizedAnalyticsEvent,
  isNewVisitor: 0 | 1,
  nowMs: number,
  dayUtc: string,
): D1PreparedStatement {
  return db
    .prepare(INSERT_EVENT_SQL)
    .bind(
      event.eventType,
      event.visitorId,
      isNewVisitor,
      nowMs,
      dayUtc,
      event.feature,
      event.targetId,
      event.targetLabel,
      event.modelName,
      event.engageKind,
      event.deviceType,
      event.language,
      event.country,
      event.referrerHost,
    );
}

export async function recordAnalyticsEvent(
  db: D1Database,
  ctx: ExecutionContext,
  event: NormalizedAnalyticsEvent,
  nowMs = Date.now(),
): Promise<void> {
  const dayUtc = formatUtcDay(nowMs);
  const stmts: D1PreparedStatement[] = [];

  if (event.eventType === 'page_view') {
    const existing = await db
      .prepare('SELECT visitor_id, last_seen_day FROM analytics_visitors WHERE visitor_id = ?')
      .bind(event.visitorId)
      .first<{ visitor_id: string; last_seen_day: string }>();

    if (!existing) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO analytics_visitors (
               visitor_id, first_seen_at, last_seen_at, first_seen_day, last_seen_day,
               country, device_type, language, referrer_host
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(visitor_id) DO UPDATE SET
               last_seen_at = excluded.last_seen_at,
               last_seen_day = excluded.last_seen_day,
               country = excluded.country,
               device_type = excluded.device_type,
               language = excluded.language,
               referrer_host = excluded.referrer_host`,
          )
          .bind(
            event.visitorId,
            nowMs,
            nowMs,
            dayUtc,
            dayUtc,
            event.country,
            event.deviceType,
            event.language,
            event.referrerHost,
          ),
        buildInsertEventStatement(db, event, 1, nowMs, dayUtc),
        buildUpsertSummaryStatement(db, dayUtc, 'pv', 'total'),
        buildUpsertSummaryStatement(db, dayUtc, 'uv', 'total'),
        buildUpsertSummaryStatement(db, dayUtc, 'new_uv', 'total'),
        buildUpsertSummaryStatement(db, dayUtc, 'device', event.deviceType),
        buildUpsertSummaryStatement(db, dayUtc, 'language', event.language),
        buildUpsertSummaryStatement(db, dayUtc, 'country', event.country),
        buildUpsertSummaryStatement(db, dayUtc, 'referrer', event.referrerHost),
      );
    } else if (existing.last_seen_day !== dayUtc) {
      stmts.push(
        db
          .prepare(
            `UPDATE analytics_visitors
             SET last_seen_at = MAX(last_seen_at, ?),
                 first_seen_at = MIN(first_seen_at, ?),
                 last_seen_day = CASE WHEN ? > last_seen_day THEN ? ELSE last_seen_day END,
                 first_seen_day = CASE WHEN ? < first_seen_day THEN ? ELSE first_seen_day END,
                 country = ?, device_type = ?, language = ?, referrer_host = ?
             WHERE visitor_id = ?`,
          )
          .bind(
            nowMs,
            nowMs,
            dayUtc,
            dayUtc,
            dayUtc,
            dayUtc,
            event.country,
            event.deviceType,
            event.language,
            event.referrerHost,
            event.visitorId,
          ),
        buildInsertEventStatement(db, event, 0, nowMs, dayUtc),
        buildUpsertSummaryStatement(db, dayUtc, 'pv', 'total'),
        buildUpsertSummaryStatement(db, dayUtc, 'uv', 'total'),
        buildUpsertSummaryStatement(db, dayUtc, 'device', event.deviceType),
        buildUpsertSummaryStatement(db, dayUtc, 'language', event.language),
        buildUpsertSummaryStatement(db, dayUtc, 'country', event.country),
        buildUpsertSummaryStatement(db, dayUtc, 'referrer', event.referrerHost),
      );
    } else {
      stmts.push(
        db
          .prepare(
            `UPDATE analytics_visitors
             SET last_seen_at = MAX(last_seen_at, ?),
                 first_seen_at = MIN(first_seen_at, ?)
             WHERE visitor_id = ?`,
          )
          .bind(nowMs, nowMs, event.visitorId),
        buildInsertEventStatement(db, event, 0, nowMs, dayUtc),
        buildUpsertSummaryStatement(db, dayUtc, 'pv', 'total'),
      );
    }
  } else if (event.eventType === 'feature_use') {
    stmts.push(
      buildInsertEventStatement(db, event, 0, nowMs, dayUtc),
      buildUpsertSummaryStatement(db, dayUtc, 'feature', event.feature),
    );
  } else {
    const targetKey = event.targetId || event.targetLabel;
    const targetMeta = JSON.stringify({
      label: event.targetLabel || event.targetId,
      modelName: event.modelName,
    });
    const targetMetricType = event.engageKind === 'challenge' ? 'target_challenge' : 'target_duel';
    const modelMetricType = event.engageKind === 'challenge' ? 'model_challenge' : 'model_duel';
    const modelKey = event.modelName || 'Unknown';

    stmts.push(
      buildInsertEventStatement(db, event, 0, nowMs, dayUtc),
      buildUpsertSummaryStatement(db, dayUtc, targetMetricType, targetKey, targetMeta),
      buildUpsertSummaryStatement(db, dayUtc, modelMetricType, modelKey),
    );
  }

  await db.batch(stmts);

  if (Math.random() < PRUNE_SAMPLE_RATE) {
    const cutoffMs = nowMs - ANALYTICS_RETENTION_DAYS * DAY_MS;
    ctx.waitUntil(
      db
        .prepare('DELETE FROM analytics_events WHERE created_at < ?')
        .bind(cutoffMs)
        .run()
        .catch((err) => {
          console.error(
            JSON.stringify({
              level: 'error',
              scope: 'analytics.prune',
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        }),
    );
  }
}

function buildBreakdownList(
  rows: Array<{ key: string; count: number }>,
  limit?: number,
): StatsBreakdownItem[] {
  const sorted = [...rows]
    .filter((r) => r.count > 0)
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
  const total = sorted.reduce((acc, item) => acc + item.count, 0);
  const sliced = typeof limit === 'number' ? sorted.slice(0, limit) : sorted;
  return sliced.map((item) => ({
    key: item.key,
    count: item.count,
    share: total > 0 ? roundShare(item.count / total) : 0,
  }));
}

function buildFeatureList(countsByFeature: Map<string, number>): {
  features: StatsFeatureItem[];
  totalFeatureEvents: number;
} {
  let total = 0;
  for (const feature of ALL_FEATURES) {
    total += countsByFeature.get(feature) ?? 0;
  }
  const features: StatsFeatureItem[] = ALL_FEATURES.map((feature, index) => ({
    feature,
    count: countsByFeature.get(feature) ?? 0,
    index,
  }))
    .sort((a, b) => b.count - a.count || a.index - b.index)
    .map(({ feature, count }) => ({
      feature,
      count,
      share: total > 0 ? roundShare(count / total) : 0,
    }));

  return { features, totalFeatureEvents: total };
}

function findPeakBucket(trend: StatsTrendPoint[]): { peakBucket: string | null; peakPv: number } {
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

function parseTargetMeta(rawMeta: string, fallbackId: string): { label: string; modelName: string } {
  if (!rawMeta) return { label: fallbackId, modelName: '' };
  try {
    const parsed = JSON.parse(rawMeta) as { label?: unknown; modelName?: unknown };
    const label = typeof parsed.label === 'string' && parsed.label.trim() ? parsed.label.trim() : fallbackId;
    const modelName = typeof parsed.modelName === 'string' ? parsed.modelName.trim() : '';
    return { label, modelName };
  } catch {
    return { label: fallbackId, modelName: '' };
  }
}

function buildAllTrend(
  rows: Array<{ day_utc: string; metric_type: string; count: number }>,
): StatsTrendPoint[] {
  if (rows.length === 0) return [];
  const byDay = new Map<string, { pv: number; uv: number; newUv: number }>();
  for (const row of rows) {
    const cnt = Number(row.count ?? 0);
    if (cnt <= 0) continue;
    const entry = byDay.get(row.day_utc) ?? { pv: 0, uv: 0, newUv: 0 };
    if (row.metric_type === 'pv') entry.pv += cnt;
    else if (row.metric_type === 'uv') entry.uv += cnt;
    else if (row.metric_type === 'new_uv') entry.newUv += cnt;
    byDay.set(row.day_utc, entry);
  }

  return Array.from(byDay.entries())
    .sort(([dayA], [dayB]) => dayA.localeCompare(dayB))
    .map(([bucket, v]) => ({ bucket, pv: v.pv, uv: v.uv, newUv: v.newUv }));
}

async function queryTodayPvUv(
  db: D1Database,
  todayStartUtcMs: number,
  todayEndUtcMs: number,
): Promise<{ todayPv: number; todayUv: number }> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS pv, COUNT(DISTINCT visitor_id) AS uv
       FROM analytics_events
       WHERE event_type = 'page_view' AND created_at >= ? AND created_at < ?`,
    )
    .bind(todayStartUtcMs, todayEndUtcMs)
    .first<{ pv: number; uv: number }>();

  return {
    todayPv: Number(row?.pv ?? 0),
    todayUv: Number(row?.uv ?? 0),
  };
}

async function getWindowedStats(
  db: D1Database,
  range: Exclude<AnalyticsRange, 'all'>,
  tzOffsetMinutes: number,
  nowMs: number,
): Promise<AdminStatsResponse> {
  const offsetMs = tzOffsetMinutes * 60_000;
  const todayStartUtcMs = getLocalDayStartUtcMs(nowMs, tzOffsetMinutes);
  const endUtcMs = todayStartUtcMs + DAY_MS;

  const granularity: 'hour' | 'day' = range === 'today' ? 'hour' : 'day';
  const daysBack = range === 'today' ? 0 : range === '7d' ? 6 : 29;
  const startUtcMs = todayStartUtcMs - daysBack * DAY_MS;
  const strftimeFormat = granularity === 'hour' ? '%H:00' : '%Y-%m-%d';

  const [
    overviewRow,
    todayStats,
    trendRes,
    featuresRes,
    targetsRes,
    modelsRes,
    envRes,
  ] = await Promise.all([
    db
      .prepare(
        `SELECT
           COUNT(*) AS total_pv,
           COUNT(DISTINCT visitor_id) AS total_uv,
           COUNT(DISTINCT CASE WHEN is_new_visitor = 1 THEN visitor_id END) AS new_visitors
         FROM analytics_events
         WHERE event_type = 'page_view' AND created_at >= ? AND created_at < ?`,
      )
      .bind(startUtcMs, endUtcMs)
      .first<{ total_pv: number; total_uv: number; new_visitors: number }>(),
    range === 'today' ? Promise.resolve(null) : queryTodayPvUv(db, todayStartUtcMs, endUtcMs),
    db
      .prepare(
        `SELECT
           strftime(?, (created_at - ?) / 1000, 'unixepoch') AS bucket,
           COUNT(*) AS pv,
           COUNT(DISTINCT visitor_id) AS uv,
           COUNT(DISTINCT CASE WHEN is_new_visitor = 1 THEN visitor_id END) AS new_uv
         FROM analytics_events
         WHERE event_type = 'page_view' AND created_at >= ? AND created_at < ?
         GROUP BY bucket
         ORDER BY bucket ASC`,
      )
      .bind(strftimeFormat, offsetMs, startUtcMs, endUtcMs)
      .all<{ bucket: string; pv: number; uv: number; new_uv: number }>(),
    db
      .prepare(
        `SELECT feature, COUNT(*) AS count
         FROM analytics_events
         WHERE event_type = 'feature_use' AND created_at >= ? AND created_at < ? AND feature != ''
         GROUP BY feature`,
      )
      .bind(startUtcMs, endUtcMs)
      .all<{ feature: string; count: number }>(),
    db
      .prepare(
        `SELECT
           CASE WHEN target_id != '' THEN target_id ELSE target_label END AS target_key,
           MAX(CASE WHEN target_label != '' THEN printf('%015d:%012d|', created_at, id) || target_label ELSE '' END) AS latest_label,
           MAX(CASE WHEN model_name != '' THEN printf('%015d:%012d|', created_at, id) || model_name ELSE '' END) AS latest_model,
           COUNT(*) AS total,
           SUM(CASE WHEN engage_kind = 'challenge' THEN 1 ELSE 0 END) AS challenges,
           SUM(CASE WHEN engage_kind = 'duel' THEN 1 ELSE 0 END) AS duels
         FROM analytics_events
         WHERE event_type = 'target_engage'
           AND engage_kind IN ('challenge', 'duel')
           AND (target_id != '' OR target_label != '')
           AND created_at >= ? AND created_at < ?
         GROUP BY target_key
         ORDER BY total DESC, challenges DESC, target_key ASC
         LIMIT 10`,
      )
      .bind(startUtcMs, endUtcMs)
      .all<{ target_key: string; latest_label: string; latest_model: string; total: number; challenges: number; duels: number }>(),
    db
      .prepare(
        `SELECT
           CASE WHEN model_name != '' THEN model_name ELSE 'Unknown' END AS model_key,
           COUNT(*) AS total,
           SUM(CASE WHEN engage_kind = 'challenge' THEN 1 ELSE 0 END) AS challenges,
           SUM(CASE WHEN engage_kind = 'duel' THEN 1 ELSE 0 END) AS duels
         FROM analytics_events
         WHERE event_type = 'target_engage'
           AND engage_kind IN ('challenge', 'duel')
           AND (target_id != '' OR target_label != '')
           AND created_at >= ? AND created_at < ?
         GROUP BY model_key
         ORDER BY total DESC, challenges DESC, model_key ASC
         LIMIT 10`,
      )
      .bind(startUtcMs, endUtcMs)
      .all<{ model_key: string; total: number; challenges: number; duels: number }>(),
    db
      .prepare(
        `WITH latest_pv AS (
           SELECT
             visitor_id,
             device_type,
             language,
             country,
             referrer_host,
             ROW_NUMBER() OVER (PARTITION BY visitor_id ORDER BY created_at DESC, id DESC) AS rn
           FROM analytics_events
           WHERE event_type = 'page_view' AND created_at >= ? AND created_at < ?
         )
         SELECT 'device' AS dim, device_type AS key, COUNT(*) AS count FROM latest_pv WHERE rn = 1 GROUP BY device_type
         UNION ALL
         SELECT 'language' AS dim, language AS key, COUNT(*) AS count FROM latest_pv WHERE rn = 1 GROUP BY language
         UNION ALL
         SELECT 'country' AS dim, country AS key, COUNT(*) AS count FROM latest_pv WHERE rn = 1 GROUP BY country
         UNION ALL
         SELECT 'referrer' AS dim, referrer_host AS key, COUNT(*) AS count FROM latest_pv WHERE rn = 1 GROUP BY referrer_host`,
      )
      .bind(startUtcMs, endUtcMs)
      .all<{ dim: string; key: string; count: number }>(),
  ]);

  const trendByBucket = new Map<string, StatsTrendPoint>();
  for (const row of trendRes.results) {
    if (!row.bucket) continue;
    trendByBucket.set(row.bucket, {
      bucket: row.bucket,
      pv: Number(row.pv ?? 0),
      uv: Number(row.uv ?? 0),
      newUv: Number(row.new_uv ?? 0),
    });
  }

  const trend: StatsTrendPoint[] = [];
  if (granularity === 'hour') {
    for (let h = 0; h < 24; h += 1) {
      const bucket = `${pad2(h)}:00`;
      trend.push(trendByBucket.get(bucket) ?? { bucket, pv: 0, uv: 0, newUv: 0 });
    }
  } else {
    const totalDays = daysBack + 1;
    const startShiftedMs = startUtcMs - offsetMs;
    for (let i = 0; i < totalDays; i += 1) {
      const bucket = formatShiftedDate(startShiftedMs + i * DAY_MS);
      trend.push(trendByBucket.get(bucket) ?? { bucket, pv: 0, uv: 0, newUv: 0 });
    }
  }

  const featureCounts = new Map<string, number>();
  for (const row of featuresRes.results) {
    featureCounts.set(row.feature, Number(row.count ?? 0));
  }
  const { features, totalFeatureEvents } = buildFeatureList(featureCounts);

  const devicesRaw: Array<{ key: string; count: number }> = [];
  const languagesRaw: Array<{ key: string; count: number }> = [];
  const countriesRaw: Array<{ key: string; count: number }> = [];
  const referrersRaw: Array<{ key: string; count: number }> = [];
  for (const row of envRes.results) {
    const item = { key: row.key || 'UNKNOWN', count: Number(row.count ?? 0) };
    if (row.dim === 'device') devicesRaw.push(item);
    else if (row.dim === 'language') languagesRaw.push(item);
    else if (row.dim === 'country') countriesRaw.push(item);
    else if (row.dim === 'referrer') referrersRaw.push(item);
  }

  const totalPv = Number(overviewRow?.total_pv ?? 0);
  const totalUv = Number(overviewRow?.total_uv ?? 0);
  const newVisitors = Math.min(totalUv, Number(overviewRow?.new_visitors ?? 0));
  const returningVisitors = Math.max(0, totalUv - newVisitors);
  const todayPv = range === 'today' ? totalPv : (todayStats?.todayPv ?? 0);
  const todayUv = range === 'today' ? totalUv : (todayStats?.todayUv ?? 0);
  const { peakBucket, peakPv } = findPeakBucket(trend);

  return {
    range,
    granularity,
    generatedAt: new Date(nowMs).toISOString(),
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
    topTargets: targetsRes.results.map((r) => {
      const label = r.latest_label && r.latest_label.includes('|')
        ? r.latest_label.slice(r.latest_label.indexOf('|') + 1)
        : r.target_key;
      const modelName = r.latest_model && r.latest_model.includes('|')
        ? r.latest_model.slice(r.latest_model.indexOf('|') + 1)
        : '';
      return {
        id: r.target_key,
        label: label || r.target_key,
        modelName,
        total: Number(r.total ?? 0),
        challenges: Number(r.challenges ?? 0),
        duels: Number(r.duels ?? 0),
      };
    }),
    topModels: modelsRes.results.map((r) => ({
      modelName: r.model_key || 'Unknown',
      total: Number(r.total ?? 0),
      challenges: Number(r.challenges ?? 0),
      duels: Number(r.duels ?? 0),
    })),
    environment: {
      devices: buildBreakdownList(devicesRaw),
      languages: buildBreakdownList(languagesRaw),
      countries: buildBreakdownList(countriesRaw, 10),
      referrers: buildBreakdownList(referrersRaw, 10),
    },
  };
}

async function getAllTimeStats(
  db: D1Database,
  tzOffsetMinutes: number,
  nowMs: number,
): Promise<AdminStatsResponse> {
  const todayStartUtcMs = getLocalDayStartUtcMs(nowMs, tzOffsetMinutes);
  const todayEndUtcMs = todayStartUtcMs + DAY_MS;

  const [
    visitorsRow,
    todayStats,
    trendRes,
    featuresRes,
    targetsRes,
    modelsRes,
    envRes,
  ] = await Promise.all([
    db
      .prepare(
        `SELECT
           COUNT(*) AS total_uv,
           SUM(CASE WHEN last_seen_day > first_seen_day THEN 1 ELSE 0 END) AS returning_visitors
         FROM analytics_visitors`,
      )
      .first<{ total_uv: number; returning_visitors: number | null }>(),
    queryTodayPvUv(db, todayStartUtcMs, todayEndUtcMs),
    db
      .prepare(
        `SELECT day_utc, metric_type, count
         FROM analytics_daily_summary
         WHERE metric_type IN ('pv', 'uv', 'new_uv')
         ORDER BY day_utc ASC`,
      )
      .all<{ day_utc: string; metric_type: string; count: number }>(),
    db
      .prepare(
        `SELECT metric_key AS feature, SUM(count) AS count
         FROM analytics_daily_summary
         WHERE metric_type = 'feature'
         GROUP BY metric_key`,
      )
      .all<{ feature: string; count: number }>(),
    db
      .prepare(
        `SELECT
           metric_key AS id,
           MAX(CASE WHEN metric_meta != '' THEN day_utc || '|' || metric_type || '|' || metric_meta ELSE '' END) AS latest_meta,
           SUM(count) AS total,
           SUM(CASE WHEN metric_type = 'target_challenge' THEN count ELSE 0 END) AS challenges,
           SUM(CASE WHEN metric_type = 'target_duel' THEN count ELSE 0 END) AS duels
         FROM analytics_daily_summary
         WHERE metric_type IN ('target_challenge', 'target_duel')
         GROUP BY metric_key
         ORDER BY total DESC, challenges DESC, id ASC
         LIMIT 10`,
      )
      .all<{ id: string; latest_meta: string; total: number; challenges: number; duels: number }>(),
    db
      .prepare(
        `SELECT
           metric_key AS model_name,
           SUM(count) AS total,
           SUM(CASE WHEN metric_type = 'model_challenge' THEN count ELSE 0 END) AS challenges,
           SUM(CASE WHEN metric_type = 'model_duel' THEN count ELSE 0 END) AS duels
         FROM analytics_daily_summary
         WHERE metric_type IN ('model_challenge', 'model_duel')
         GROUP BY metric_key
         ORDER BY total DESC, challenges DESC, model_name ASC
         LIMIT 10`,
      )
      .all<{ model_name: string; total: number; challenges: number; duels: number }>(),
    db
      .prepare(
        `SELECT metric_type, metric_key, SUM(count) AS count
         FROM analytics_daily_summary
         WHERE metric_type IN ('device', 'language', 'country', 'referrer')
         GROUP BY metric_type, metric_key`,
      )
      .all<{ metric_type: string; metric_key: string; count: number }>(),
  ]);

  const trend = buildAllTrend(trendRes.results);
  const totalPv = trend.reduce((acc, item) => acc + item.pv, 0);
  const totalUv = Number(visitorsRow?.total_uv ?? 0);
  const returningVisitors = Math.min(totalUv, Number(visitorsRow?.returning_visitors ?? 0));
  const newVisitors = Math.max(0, totalUv - returningVisitors);
  const { peakBucket, peakPv } = findPeakBucket(trend);

  const featureCounts = new Map<string, number>();
  for (const row of featuresRes.results) {
    featureCounts.set(row.feature, Number(row.count ?? 0));
  }
  const { features, totalFeatureEvents } = buildFeatureList(featureCounts);

  const topTargets: StatsTargetItem[] = targetsRes.results.map((r) => {
    const firstSep = r.latest_meta ? r.latest_meta.indexOf('|') : -1;
    const secondSep = firstSep >= 0 ? r.latest_meta.indexOf('|', firstSep + 1) : -1;
    const rawMeta = secondSep >= 0 ? r.latest_meta.slice(secondSep + 1) : '';
    const { label, modelName } = parseTargetMeta(rawMeta, r.id);
    return {
      id: r.id,
      label,
      modelName,
      total: Number(r.total ?? 0),
      challenges: Number(r.challenges ?? 0),
      duels: Number(r.duels ?? 0),
    };
  });

  const devicesRaw: Array<{ key: string; count: number }> = [];
  const languagesRaw: Array<{ key: string; count: number }> = [];
  const countriesRaw: Array<{ key: string; count: number }> = [];
  const referrersRaw: Array<{ key: string; count: number }> = [];
  for (const row of envRes.results) {
    const item = { key: row.metric_key || 'UNKNOWN', count: Number(row.count ?? 0) };
    if (row.metric_type === 'device') devicesRaw.push(item);
    else if (row.metric_type === 'language') languagesRaw.push(item);
    else if (row.metric_type === 'country') countriesRaw.push(item);
    else if (row.metric_type === 'referrer') referrersRaw.push(item);
  }

  return {
    range: 'all',
    granularity: 'day',
    generatedAt: new Date(nowMs).toISOString(),
    retentionDays: ANALYTICS_RETENTION_DAYS,
    overview: {
      totalPv,
      totalUv,
      newVisitors,
      returningVisitors,
      todayPv: todayStats.todayPv,
      todayUv: todayStats.todayUv,
      peakBucket,
      peakPv,
      totalFeatureEvents,
    },
    trend,
    features,
    topTargets,
    topModels: modelsRes.results.map((r) => ({
      modelName: r.model_name || 'Unknown',
      total: Number(r.total ?? 0),
      challenges: Number(r.challenges ?? 0),
      duels: Number(r.duels ?? 0),
    })),
    environment: {
      devices: buildBreakdownList(devicesRaw),
      languages: buildBreakdownList(languagesRaw),
      countries: buildBreakdownList(countriesRaw, 10),
      referrers: buildBreakdownList(referrersRaw, 10),
    },
  };
}

export async function getAdminStats(
  db: D1Database,
  range: AnalyticsRange,
  tzOffsetMinutes: number,
  nowMs = Date.now(),
): Promise<AdminStatsResponse> {
  if (range === 'all') {
    return getAllTimeStats(db, tzOffsetMinutes, nowMs);
  }
  return getWindowedStats(db, range, tzOffsetMinutes, nowMs);
}
