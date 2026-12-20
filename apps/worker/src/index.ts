import type { D1Database, D1PreparedStatement, Env, ExecutionContext, WorkerRequest } from './env.d.ts';
import {
  AnalyticsValidationError,
  extractCountryFromRequest,
  getAdminStats,
  parseStatsRange,
  parseTzOffsetMinutes,
  recordAnalyticsEvent,
  validateAnalyticsEventPayload,
} from './analytics';

interface LeaderboardRow {
  rank: number;
  id: string;
  player_name: string;
  script_name: string;
  model_name: string;
  thinking_effort: string;
  generated_date: string;
  note: string;
  script_code: string;
  wins: number;
  defenses: number;
  league_points: number | null;
  created_at: string;
  contributor_name: string;
  anon_id: string;
}

interface LeaderboardEntry {
  rank: number;
  id: string;
  playerName: string;
  scriptName: string;
  modelName: string;
  thinkingEffort: string;
  generatedDate: string;
  note: string;
  contributorName: string;
  historyCount: number;
  wins: number;
  defenses: number;
  leaguePoints: number | null;
  createdAt: string;
}

interface ChallengeScript extends LeaderboardEntry {
  scriptCode: string;
}

interface ScriptHistoryRow {
  id: string;
  entry_id: string;
  model_name: string;
  thinking_effort: string;
  player_name: string;
  script_name: string;
  contributor_name: string;
  generated_date: string;
  note: string;
  script_code: string;
  rank_at_archive: number;
  wins: number;
  defenses: number;
  league_points: number | null;
  created_at: string;
  archived_at: string;
  replaced_by_id: string;
}

interface PendingSubmissionRow {
  id: string;
  target_rank: number;
  model_name: string;
  thinking_effort: string;
  script_name: string;
  contributor_name: string;
  generated_date: string;
  note: string;
  script_code: string;
  code_hash: string;
  match_stats_json: string;
  anon_id: string;
  fingerprint_hash: string;
  ip_hash: string;
  user_agent: string;
  turnstile_verified: number;
  status: 'pending' | 'approved' | 'rejected';
  review_note: string;
  created_at: string;
  updated_at: string;
  reviewed_at: string | null;
}

interface MatchStatsPayload {
  ticks: number;
  winner: 'red' | 'blue' | null;
  draw?: boolean;
  reason?: string;
  redBaseHp?: number;
  blueBaseHp?: number;
  redResourceNodes?: number;
  blueResourceNodes?: number;
}

interface SubmitPayload {
  targetRank: number;
  playerName?: string;
  contributorName?: string;
  scriptName: string;
  modelName?: string;
  thinkingEffort?: string;
  generatedDate?: string;
  note?: string;
  scriptCode: string;
  challengeToken?: string;
  matchStats?: MatchStatsPayload;
  turnstileToken?: string;
  'cf-turnstile-response'?: string;
  fingerprintHash?: string;
}

interface LeagueApplyPayload {
  orderedIds: string[];
  leaguePoints?: Record<string, number>;
  statsDelta?: Array<{ id: string; winsDelta?: number; defensesDelta?: number }>;
}

interface ChallengeTokenPayload {
  v: 1;
  id: string;
  rank: number;
  entryId: string;
  exp: number;
}

interface AdminSessionPayload {
  v: 1;
  exp: number;
  jti: string;
}

const ANON_COOKIE_NAME = 'tank_anon';
const ADMIN_SESSION_COOKIE = 'tankscript_admin_session';
const TURNSTILE_ACTION = 'leaderboard_submit';

const MAX_MATCH_TICKS = 3000;
const CHALLENGE_TOKEN_TTL_MS = 30 * 60 * 1000;
const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const MAX_JSON_BYTES = 256 * 1024;

const ADMIN_RATE_WINDOW_MS = 15 * 60 * 1000;
const ADMIN_MAX_FAILURES = 10;
const MAX_LOCAL_RATE_BUCKETS = 2000;

const localAdminRateBuckets = new Map<string, { failures: number; resetAt: number }>();

const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
};

class HttpError extends Error {
  constructor(message: string, readonly status = 400, readonly extraHeaders?: Record<string, string>) {
    super(message);
  }
}

function parseAllowedOrigins(env: Env): Set<string> {
  const raw = (env.ALLOWED_ORIGINS ?? '').trim();
  const out = new Set<string>();
  if (!raw) return out;
  for (const item of raw.split(',')) {
    const trimmed = item.trim();
    if (trimmed) out.add(trimmed);
  }
  return out;
}

function isOriginAllowed(origin: string | null, requestUrl: URL, env: Env): boolean {
  if (!origin) return true;
  if (origin === requestUrl.origin) return true;
  return parseAllowedOrigins(env).has(origin);
}

function corsHeadersFor(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('origin');
  if (!origin) return {};
  const requestUrl = new URL(request.url);
  if (!isOriginAllowed(origin, requestUrl, env)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-allow-headers': 'content-type, authorization, x-admin-token, x-requested-with',
    vary: 'Origin',
  };
}

function jsonResponse(
  request: Request,
  env: Env,
  data: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...SECURITY_HEADERS,
      ...corsHeadersFor(request, env),
      ...(extraHeaders ?? {}),
    },
  });
}

function slotKey(modelName: string, thinkingEffort: string): string {
  return `${modelName.trim().toLowerCase()}::${thinkingEffort.trim().toLowerCase()}`;
}

function hexEncode(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return hexEncode(digest);
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return hexEncode(sig);
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(str: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(str)) return null;
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

async function importDerivedHmacKey(secret: string, purpose: string): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  const material = await crypto.subtle.digest('SHA-256', encoder.encode(`${purpose}:${secret}`));
  return crypto.subtle.importKey('raw', material, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function signPayload(payload: object, secret: string, purpose: string): Promise<string> {
  const encoder = new TextEncoder();
  const body = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
  const key = await importDerivedHmacKey(secret, purpose);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(body)));
  return `${body}.${base64UrlEncode(sig)}`;
}

async function verifySignedPayload<T>(token: string, secret: string, purpose: string): Promise<T | null> {
  if (!token || !secret) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
  const body = token.slice(0, dot);
  const sigStr = token.slice(dot + 1);
  const sigBytes = base64UrlDecode(sigStr);
  if (!sigBytes) return null;
  const key = await importDerivedHmacKey(secret, purpose);
  const ok = await crypto.subtle.verify('HMAC', key, sigBytes, new TextEncoder().encode(body));
  if (!ok) return null;
  const bodyBytes = base64UrlDecode(body);
  if (!bodyBytes) return null;
  try {
    return JSON.parse(new TextDecoder().decode(bodyBytes)) as T;
  } catch {
    return null;
  }
}

async function constantTimeTokenEquals(provided: string, expected: string): Promise<boolean> {
  if (!provided || !expected) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

function parseCookies(raw: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!raw) return map;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) map.set(key, val);
  }
  return map;
}

function isSecureRequest(request: Request): boolean {
  const url = new URL(request.url);
  if (url.protocol === 'https:') return true;
  return request.headers.get('x-forwarded-proto')?.toLowerCase() === 'https';
}

function getSigningSecret(env: Env): string {
  return (env.ANON_COOKIE_SECRET ?? env.ADMIN_TOKEN ?? '').trim();
}

async function resolveAnonIdentity(
  request: Request,
  env: Env,
): Promise<{ anonId: string; ipHash: string; setCookieHeader?: string }> {
  const secret = getSigningSecret(env) || 'tankscript-anon-dev-only';
  const rawCookie = parseCookies(request.headers.get('cookie')).get(ANON_COOKIE_NAME) ?? '';
  let anonId = '';
  let needsCookie = true;

  if (rawCookie.startsWith('v1.')) {
    const parts = rawCookie.split('.');
    if (parts.length === 3 && parts[1].length >= 16 && parts[1].length <= 64 && parts[2].length === 64) {
      const expectedSig = await hmacSha256Hex(secret, `v1.${parts[1]}`);
      if (await constantTimeTokenEquals(parts[2], expectedSig)) {
        anonId = parts[1];
        needsCookie = false;
      }
    }
  }

  let setCookieHeader: string | undefined;
  if (!anonId || needsCookie) {
    anonId = crypto.randomUUID().replace(/-/g, '');
    const sig = await hmacSha256Hex(secret, `v1.${anonId}`);
    const secure = isSecureRequest(request);
    setCookieHeader = [
      `${ANON_COOKIE_NAME}=v1.${anonId}.${sig}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=31536000',
      ...(secure ? ['Secure'] : []),
    ].join('; ');
  }

  const clientIp =
    request.headers.get('cf-connecting-ip')?.trim() ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    '';
  const ipHash = clientIp ? (await sha256Hex(`ip:${secret}:${clientIp}`)).slice(0, 24) : '';
  return { anonId, ipHash, setCookieHeader };
}

async function hashFingerprint(raw: unknown, env: Env): Promise<string> {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().slice(0, 128);
  if (!trimmed) return '';
  const secret = getSigningSecret(env) || 'tankscript-anon-dev-only';
  return (await sha256Hex(`fp:${secret}:${trimmed}`)).slice(0, 24);
}

async function verifyTurnstile(token: string, request: Request, env: Env): Promise<boolean> {
  const secret = (env.TURNSTILE_SECRET ?? '').trim();
  if (!secret) return true;
  const allowedHosts = new Set(
    (env.TURNSTILE_HOSTNAMES ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  if (allowedHosts.size === 0) allowedHosts.add(new URL(request.url).hostname.toLowerCase());
  if (!token || token.length > 2048) {
    throw new HttpError('请先完成人机安全验证后再提交', 403);
  }
  const remoteIp = request.headers.get('cf-connecting-ip') ?? '';
  const form = new URLSearchParams({
    secret,
    response: token,
    ...(remoteIp ? { remoteip: remoteIp } : {}),
  });
  let body: { success?: boolean; action?: string; hostname?: string };
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(10_000),
      body: form,
    });
    if (!res.ok) throw new Error(`siteverify HTTP ${res.status}`);
    body = (await res.json()) as { success?: boolean; action?: string; hostname?: string };
  } catch (err) {
    console.error(JSON.stringify({ level: 'error', stage: 'turnstile', error: err instanceof Error ? err.message : String(err) }));
    throw new HttpError('人机验证服务暂不可用，请稍后重试', 403);
  }
  const hostname = (body.hostname ?? '').toLowerCase();
  if (!body.success || body.action !== TURNSTILE_ACTION || !allowedHosts.has(hostname)) {
    throw new HttpError('人机验证未通过或令牌已过期，请刷新验证后重试', 403);
  }
  return true;
}

function extractAdminTokenHeader(request: Request): string {
  const header = request.headers.get('x-admin-token');
  if (header && header.trim()) return header.trim();
  const auth = request.headers.get('authorization');
  if (auth && auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return '';
}

async function buildAdminSessionSetCookie(request: Request, adminToken: string, now: number): Promise<string> {
  const payload: AdminSessionPayload = {
    v: 1,
    exp: now + ADMIN_SESSION_TTL_MS,
    jti: crypto.randomUUID(),
  };
  const signed = await signPayload(payload, adminToken, 'tankscript-admin-session-v1');
  const maxAge = Math.floor(ADMIN_SESSION_TTL_MS / 1000);
  const parts = [
    `${ADMIN_SESSION_COOKIE}=${signed}`,
    'HttpOnly',
    'Path=/api',
    'SameSite=Strict',
    `Max-Age=${maxAge}`,
  ];
  if (isSecureRequest(request)) parts.push('Secure');
  return parts.join('; ');
}

function buildClearAdminSessionCookie(request: Request): string {
  const parts = [
    `${ADMIN_SESSION_COOKIE}=`,
    'HttpOnly',
    'Path=/api',
    'SameSite=Strict',
    'Max-Age=0',
  ];
  if (isSecureRequest(request)) parts.push('Secure');
  return parts.join('; ');
}

interface AdminAuthResult {
  isAdmin: boolean;
  viaCookie: boolean;
}

async function authenticateAdmin(request: Request, env: Env, now = Date.now()): Promise<AdminAuthResult> {
  const expected = (env.ADMIN_TOKEN ?? '').trim();
  if (!expected) return { isAdmin: false, viaCookie: false };

  const headerToken = extractAdminTokenHeader(request);
  if (headerToken) {
    const valid = await constantTimeTokenEquals(headerToken, expected);
    return { isAdmin: valid, viaCookie: false };
  }

  const cookieToken = parseCookies(request.headers.get('cookie')).get(ADMIN_SESSION_COOKIE) ?? '';
  if (cookieToken) {
    const parsed = await verifySignedPayload<AdminSessionPayload>(cookieToken, expected, 'tankscript-admin-session-v1');
    if (parsed && parsed.v === 1 && typeof parsed.exp === 'number' && parsed.exp > now) {
      return { isAdmin: true, viaCookie: true };
    }
  }

  return { isAdmin: false, viaCookie: false };
}

function assertAdminMutationAllowed(request: Request, env: Env, auth: AdminAuthResult): void {
  if (!auth.viaCookie) return;
  const requestUrl = new URL(request.url);
  const origin = request.headers.get('origin');
  if (origin && !isOriginAllowed(origin, requestUrl, env)) {
    throw new HttpError('Cross-origin admin request blocked', 403);
  }
  if (request.headers.get('x-requested-with') !== 'tankscript-arena') {
    throw new HttpError('Missing required CSRF protection header', 403);
  }
}

async function getClientIpHash(request: Request): Promise<string> {
  const ip =
    request.headers.get('cf-connecting-ip')?.trim() ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`admin-rl-ip:${ip}`));
  return base64UrlEncode(new Uint8Array(digest));
}

function pruneLocalRateBuckets(now: number): void {
  if (localAdminRateBuckets.size <= MAX_LOCAL_RATE_BUCKETS) return;
  for (const [k, v] of localAdminRateBuckets) {
    if (v.resetAt <= now) localAdminRateBuckets.delete(k);
  }
  while (localAdminRateBuckets.size > MAX_LOCAL_RATE_BUCKETS) {
    const first = localAdminRateBuckets.keys().next().value;
    if (first === undefined) break;
    localAdminRateBuckets.delete(first);
  }
}

async function checkAdminRateLimit(ipHash: string, db: D1Database, now: number): Promise<number | null> {
  const local = localAdminRateBuckets.get(ipHash);
  if (local && local.resetAt > now && local.failures >= ADMIN_MAX_FAILURES) {
    return Math.max(1, Math.ceil((local.resetAt - now) / 1000));
  }
  try {
    const row = await db
      .prepare('SELECT failures, reset_at FROM admin_rate_limits WHERE ip_hash = ?')
      .bind(ipHash)
      .first<{ failures: number; reset_at: number }>();
    if (row && row.reset_at > now && row.failures >= ADMIN_MAX_FAILURES) {
      localAdminRateBuckets.set(ipHash, { failures: row.failures, resetAt: row.reset_at });
      return Math.max(1, Math.ceil((row.reset_at - now) / 1000));
    }
  } catch {
    // Graceful fallback if admin_rate_limits table has not been migrated yet.
  }
  return null;
}

async function recordAdminFailure(ipHash: string, db: D1Database, ctx: ExecutionContext, now: number): Promise<void> {
  pruneLocalRateBuckets(now);
  const existing = localAdminRateBuckets.get(ipHash);
  const nextLocal = existing && existing.resetAt > now
    ? { failures: existing.failures + 1, resetAt: existing.resetAt }
    : { failures: 1, resetAt: now + ADMIN_RATE_WINDOW_MS };
  localAdminRateBuckets.set(ipHash, nextLocal);

  try {
    const row = await db
      .prepare('SELECT failures, reset_at FROM admin_rate_limits WHERE ip_hash = ?')
      .bind(ipHash)
      .first<{ failures: number; reset_at: number }>();
    const nextFailures = row && row.reset_at > now ? row.failures + 1 : 1;
    const nextResetAt = row && row.reset_at > now ? row.reset_at : now + ADMIN_RATE_WINDOW_MS;
    await db
      .prepare(
        `INSERT INTO admin_rate_limits (ip_hash, failures, reset_at) VALUES (?, ?, ?)
         ON CONFLICT(ip_hash) DO UPDATE SET failures = excluded.failures, reset_at = excluded.reset_at`,
      )
      .bind(ipHash, nextFailures, nextResetAt)
      .run();
    localAdminRateBuckets.set(ipHash, { failures: Math.max(nextLocal.failures, nextFailures), resetAt: nextResetAt });
    ctx.waitUntil(db.prepare('DELETE FROM admin_rate_limits WHERE reset_at <= ?').bind(now).run().catch(() => undefined));
  } catch {
    // Graceful fallback to isolate memory bucket.
  }
}

async function clearAdminFailure(ipHash: string, db: D1Database, ctx: ExecutionContext): Promise<void> {
  localAdminRateBuckets.delete(ipHash);
  ctx.waitUntil(
    db.prepare('DELETE FROM admin_rate_limits WHERE ip_hash = ?').bind(ipHash).run().catch(() => undefined),
  );
}

function mapEntry(row: LeaderboardRow, historyCount = 0): LeaderboardEntry {
  return {
    rank: row.rank,
    id: row.id,
    playerName: row.player_name,
    scriptName: row.script_name,
    modelName: row.model_name ?? '',
    thinkingEffort: row.thinking_effort ?? '',
    generatedDate: row.generated_date ?? '',
    note: row.note ?? '',
    contributorName: row.contributor_name ?? '',
    historyCount,
    wins: Number(row.wins ?? 0),
    defenses: Number(row.defenses ?? 0),
    leaguePoints: row.league_points === null || row.league_points === undefined ? null : Number(row.league_points),
    createdAt: row.created_at,
  };
}

function mapChallengeScript(row: LeaderboardRow): ChallengeScript {
  return {
    ...mapEntry(row),
    scriptCode: row.script_code,
  };
}

async function readBoundedJson<T>(request: Request): Promise<T> {
  const lenHeader = request.headers.get('content-length');
  if (lenHeader && Number(lenHeader) > MAX_JSON_BYTES) {
    throw new HttpError('Request payload exceeds 256KB limit', 413);
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > MAX_JSON_BYTES) {
    throw new HttpError('Request payload exceeds 256KB limit', 413);
  }
  if (!text.trim()) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError('Invalid JSON body', 400);
  }
}

function validateMatchStats(stats: SubmitPayload['matchStats']): void {
  if (!stats || typeof stats !== 'object') {
    throw new HttpError('matchStats is required', 400);
  }
  if (stats.winner !== 'red') {
    throw new HttpError('Only a challenge won by the red (player) side can be submitted', 400);
  }
  if (stats.draw === true) {
    throw new HttpError('A draw cannot claim a leaderboard rank', 400);
  }
  const ticks = Number(stats.ticks);
  if (!Number.isInteger(ticks) || ticks <= 0 || ticks > MAX_MATCH_TICKS) {
    throw new HttpError(`matchStats.ticks must be an integer between 1 and ${MAX_MATCH_TICKS}`, 400);
  }
  for (const key of ['redBaseHp', 'blueBaseHp'] as const) {
    if (stats[key] === undefined) continue;
    const hp = Number(stats[key]);
    if (!Number.isFinite(hp) || hp < 0) {
      throw new HttpError(`matchStats.${key} must be a non-negative number`, 400);
    }
  }
  if (stats.redBaseHp !== undefined && Number(stats.redBaseHp) <= 0) {
    throw new HttpError('A destroyed red HQ cannot be a winning result', 400);
  }
}

function parseSubmissionFields(payload: SubmitPayload) {
  const scriptCode = String(payload.scriptCode ?? '');
  const head = scriptCode.slice(0, 2000);
  const headerModel = head.match(/(?:^|\n)\s*(?:\/\/|\/\*+|\*)\s*@model\b\s*[:：=]?\s*([^\n*]+)/i)?.[1]?.trim() ?? '';
  const headerEffort = head.match(/(?:^|\n)\s*(?:\/\/|\/\*+|\*)\s*@(?:effort|thinking(?:[-_]?effort)?)\b\s*[:：=]?\s*([^\n*]+)/i)?.[1]?.trim() ?? '';
  const headerDate = head.match(/(?:^|\n)\s*(?:\/\/|\/\*+|\*)\s*@(?:date|generated(?:[-_]?at)?)\b\s*[:：=]?\s*([^\n*]+)/i)?.[1]?.trim() ?? '';
  const modelName = String(typeof payload.modelName === 'string' ? payload.modelName : headerModel).trim().slice(0, 40);
  const thinkingEffort = String(typeof payload.thinkingEffort === 'string' ? payload.thinkingEffort : headerEffort).trim().slice(0, 24);
  const generatedDate = String(typeof payload.generatedDate === 'string' ? payload.generatedDate : headerDate).trim().slice(0, 24);
  const scriptName = String(payload.scriptName ?? '').trim();
  const contributorName = String(payload.contributorName ?? payload.playerName ?? '').trim();
  const note = String(payload.note ?? '').trim();

  if (!contributorName || contributorName.length > 40) {
    throw new HttpError('contributorName / playerName is required and must be at most 40 characters', 400);
  }
  if (!scriptName || scriptName.length > 80) {
    throw new HttpError('scriptName is required and must be at most 80 characters', 400);
  }
  if (scriptCode.trim().length === 0) {
    throw new HttpError('scriptCode is required', 400);
  }
  if (new TextEncoder().encode(scriptCode).byteLength > 200 * 1024) {
    throw new HttpError('scriptCode exceeds 200KB', 400);
  }
  if (note.length > 240) {
    throw new HttpError('note must be at most 240 characters', 400);
  }

  return { modelName, thinkingEffort, generatedDate, scriptName, contributorName, note, scriptCode };
}

async function listAllRows(db: D1Database): Promise<LeaderboardRow[]> {
  const { results } = await db
    .prepare(
      `SELECT rank, id, player_name, script_name, model_name, thinking_effort, generated_date,
              note, script_code, wins, defenses, league_points, created_at, contributor_name, anon_id
       FROM leaderboard ORDER BY rank ASC`,
    )
    .all<LeaderboardRow>();
  return results;
}

async function listEntries(db: D1Database): Promise<LeaderboardEntry[]> {
  const [{ results: rows }, historyCounts] = await Promise.all([
    db
      .prepare(
        `SELECT rank, id, player_name, script_name, model_name, thinking_effort, generated_date,
                note, wins, defenses, league_points, created_at, contributor_name, anon_id
         FROM leaderboard ORDER BY rank ASC`,
      )
      .all<LeaderboardRow>(),
    db
      .prepare(
        `SELECT LOWER(TRIM(model_name)) AS m, LOWER(TRIM(thinking_effort)) AS e, COUNT(*) AS cnt
         FROM script_history GROUP BY LOWER(TRIM(model_name)), LOWER(TRIM(thinking_effort))`,
      )
      .all<{ m: string; e: string; cnt: number }>()
      .then((res) => res.results)
      .catch(() => [] as Array<{ m: string; e: string; cnt: number }>),
  ]);
  const counts = new Map<string, number>();
  for (const h of historyCounts) counts.set(`${h.m}::${h.e}`, Number(h.cnt ?? 0));
  return rows.map((row) => {
    const key = slotKey(row.model_name || row.player_name, row.thinking_effort || '');
    return mapEntry(row, counts.get(key) ?? 0);
  });
}

function buildReplaceStatements(db: D1Database, rows: LeaderboardRow[]): D1PreparedStatement[] {
  const insertSql = `
    INSERT INTO leaderboard (
      rank, id, player_name, script_name, model_name, thinking_effort,
      generated_date, note, script_code, wins, defenses, league_points, created_at,
      contributor_name, anon_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;
  const stmts: D1PreparedStatement[] = [db.prepare('DELETE FROM leaderboard')];
  const capped = rows.slice(0, 100);
  for (let i = 0; i < capped.length; i += 1) {
    const row = capped[i];
    stmts.push(
      db.prepare(insertSql).bind(
        i + 1,
        row.id,
        row.player_name,
        row.script_name,
        row.model_name ?? '',
        row.thinking_effort ?? '',
        row.generated_date ?? '',
        row.note ?? '',
        row.script_code,
        Number(row.wins ?? 0),
        Number(row.defenses ?? 0),
        row.league_points === null || row.league_points === undefined ? null : Number(row.league_points),
        row.created_at,
        row.contributor_name ?? '',
        row.anon_id ?? '',
      ),
    );
  }
  return stmts;
}

function buildArchiveStatement(
  db: D1Database,
  row: LeaderboardRow,
  archivedAt: string,
  replacedById: string,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO script_history (
        id, entry_id, model_name, thinking_effort, player_name, script_name,
        contributor_name, generated_date, note, script_code, rank_at_archive,
        wins, defenses, league_points, created_at, archived_at, replaced_by_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      row.id,
      row.model_name || row.player_name,
      row.thinking_effort ?? '',
      row.player_name,
      row.script_name,
      row.contributor_name ?? '',
      row.generated_date ?? '',
      row.note ?? '',
      row.script_code,
      row.rank,
      Number(row.wins ?? 0),
      Number(row.defenses ?? 0),
      row.league_points === null || row.league_points === undefined ? null : Number(row.league_points),
      row.created_at,
      archivedAt,
      replacedById,
    );
}

/** Verifies a stateless HMAC challenge token and ensures it has not yet been consumed. */
async function verifyChallengeTicket(
  rawToken: string,
  targetRank: number,
  env: Env,
  now: number,
  notFoundMessage: string,
): Promise<ChallengeTokenPayload> {
  const secret = getSigningSecret(env);
  const ticket = await verifySignedPayload<ChallengeTokenPayload>(rawToken, secret, 'tankscript-challenge-v1');
  if (
    !ticket ||
    ticket.v !== 1 ||
    typeof ticket.id !== 'string' ||
    !ticket.id ||
    !Number.isInteger(ticket.rank) ||
    typeof ticket.entryId !== 'string' ||
    typeof ticket.exp !== 'number' ||
    ticket.exp <= now
  ) {
    throw new HttpError(notFoundMessage, 403);
  }
  const used = await env.DB
    .prepare('SELECT token FROM challenge_tokens WHERE token = ?')
    .bind(ticket.id)
    .first<{ token: string }>();
  if (used) {
    throw new HttpError(notFoundMessage, 403);
  }
  if (targetRank !== ticket.rank) {
    throw new HttpError('challengeToken does not match targetRank', 403);
  }
  return ticket;
}

async function handleApi(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    const origin = request.headers.get('origin');
    if (origin && !isOriginAllowed(origin, url, env)) {
      return new Response(null, { status: 403, headers: SECURITY_HEADERS });
    }
    return new Response(null, { status: 204, headers: { ...SECURITY_HEADERS, ...corsHeadersFor(request, env) } });
  }

  const path = url.pathname;
  const now = Date.now();

  if (method === 'GET' && path === '/api/health') {
    return jsonResponse(request, env, { ok: true });
  }

  if (method === 'GET' && path === '/api/config') {
    const anon = await resolveAnonIdentity(request, env);
    const turnstileSiteKey = (env.TURNSTILE_SITE_KEY ?? '').trim() || null;
    const turnstileEnabled = Boolean(turnstileSiteKey && (env.TURNSTILE_SECRET ?? '').trim());
    return jsonResponse(
      request,
      env,
      { turnstileSiteKey, turnstileEnabled, anonIdShort: anon.anonId.slice(0, 8) },
      200,
      anon.setCookieHeader ? { 'set-cookie': anon.setCookieHeader } : undefined,
    );
  }

  if (method === 'GET' && path === '/api/admin/status') {
    const headerToken = extractAdminTokenHeader(request);
    if (headerToken) {
      const ipHash = await getClientIpHash(request);
      const retryAfter = await checkAdminRateLimit(ipHash, env.DB, now);
      if (retryAfter !== null) {
        return jsonResponse(
          request,
          env,
          { isAdmin: false, pendingCount: 0, error: 'Too many failed authentication attempts; try again later' },
          429,
          { 'retry-after': String(retryAfter) },
        );
      }
      const auth = await authenticateAdmin(request, env, now);
      if (!auth.isAdmin) {
        await recordAdminFailure(ipHash, env.DB, ctx, now);
        return jsonResponse(request, env, { isAdmin: false, pendingCount: 0 });
      }
      const pending = await env.DB
        .prepare("SELECT COUNT(*) AS cnt FROM pending_submissions WHERE status = 'pending'")
        .first<{ cnt: number }>()
        .catch(() => null);
      return jsonResponse(request, env, { isAdmin: true, pendingCount: Number(pending?.cnt ?? 0) });
    }
    const auth = await authenticateAdmin(request, env, now);
    let pendingCount = 0;
    if (auth.isAdmin) {
      const pending = await env.DB
        .prepare("SELECT COUNT(*) AS cnt FROM pending_submissions WHERE status = 'pending'")
        .first<{ cnt: number }>()
        .catch(() => null);
      pendingCount = Number(pending?.cnt ?? 0);
    }
    return jsonResponse(request, env, { isAdmin: auth.isAdmin, pendingCount });
  }

  if (method === 'POST' && path === '/api/admin/logout') {
    const origin = request.headers.get('origin');
    if (origin && !isOriginAllowed(origin, url, env)) {
      return jsonResponse(request, env, { ok: false, error: 'Cross-origin logout blocked' }, 403);
    }
    return jsonResponse(
      request,
      env,
      { ok: true, isAdmin: false, pendingCount: 0 },
      200,
      { 'set-cookie': buildClearAdminSessionCookie(request) },
    );
  }

  if (method === 'POST' && path === '/api/admin/verify') {
    const expected = (env.ADMIN_TOKEN ?? '').trim();
    if (!expected) {
      return jsonResponse(
        request,
        env,
        { ok: false, isAdmin: false, error: 'Admin mode is disabled (ADMIN_TOKEN is not configured)' },
        503,
      );
    }
    const ipHash = await getClientIpHash(request);
    const retryAfter = await checkAdminRateLimit(ipHash, env.DB, now);
    if (retryAfter !== null) {
      return jsonResponse(
        request,
        env,
        { ok: false, isAdmin: false, error: 'Too many failed admin login attempts; please try again later' },
        429,
        { 'retry-after': String(retryAfter) },
      );
    }
    const body = await readBoundedJson<{ token?: unknown }>(request);
    const candidate = typeof body?.token === 'string' ? body.token.trim() : extractAdminTokenHeader(request);
    if (!(await constantTimeTokenEquals(candidate, expected))) {
      await recordAdminFailure(ipHash, env.DB, ctx, now);
      return jsonResponse(request, env, { ok: false, isAdmin: false, error: 'Invalid admin passcode' }, 401);
    }
    await clearAdminFailure(ipHash, env.DB, ctx);
    const pending = await env.DB
      .prepare("SELECT COUNT(*) AS cnt FROM pending_submissions WHERE status = 'pending'")
      .first<{ cnt: number }>()
      .catch(() => null);
    const setCookie = await buildAdminSessionSetCookie(request, expected, now);
    return jsonResponse(
      request,
      env,
      { ok: true, isAdmin: true, pendingCount: Number(pending?.cnt ?? 0) },
      200,
      { 'set-cookie': setCookie },
    );
  }

  if (method === 'POST' && path === '/api/analytics/event') {
    if ((await authenticateAdmin(request, env)).isAdmin) {
      return jsonResponse(request, env, { ok: true, ignored: true }, 200);
    }
    const rawBody = await readBoundedJson<unknown>(request);
    const country = extractCountryFromRequest(request as WorkerRequest);
    const event = validateAnalyticsEventPayload(rawBody, country);
    await recordAnalyticsEvent(env.DB, ctx, event);
    return jsonResponse(request, env, { ok: true }, 202);
  }

  if (method === 'GET' && path === '/api/admin/stats') {
    if (!(await authenticateAdmin(request, env)).isAdmin) {
      return jsonResponse(request, env, { error: 'Only admin can view site analytics' }, 403);
    }
    const range = parseStatsRange(url.searchParams.get('range'));
    const tzOffset = parseTzOffsetMinutes(url.searchParams.get('tzOffset'));
    const stats = await getAdminStats(env.DB, range, tzOffset);
    return jsonResponse(request, env, stats, 200);
  }

  if (method === 'GET' && path === '/api/leaderboard') {
    return jsonResponse(request, env, await listEntries(env.DB));
  }

  const historyMatch = path.match(/^\/api\/leaderboard\/(\d+)\/history$/);
  if (method === 'GET' && historyMatch) {
    const rank = Number(historyMatch[1]);
    if (!Number.isInteger(rank) || rank < 1 || rank > 100) {
      return jsonResponse(request, env, { error: 'Invalid rank' }, 400);
    }
    const current = await env.DB
      .prepare(
        `SELECT rank, id, player_name, script_name, model_name, thinking_effort, contributor_name, generated_date, created_at
         FROM leaderboard WHERE rank = ?`,
      )
      .bind(rank)
      .first<LeaderboardRow>();
    if (!current) {
      return jsonResponse(request, env, { error: 'Leaderboard entry not found' }, 404);
    }
    const mKey = (current.model_name || current.player_name).trim().toLowerCase();
    const eKey = (current.thinking_effort || '').trim().toLowerCase();
    const { results } = await env.DB
      .prepare(
        `SELECT id, entry_id, model_name, thinking_effort, player_name, script_name,
                contributor_name, generated_date, note, rank_at_archive, wins, defenses,
                league_points, created_at, archived_at
         FROM script_history
         WHERE LOWER(TRIM(model_name)) = ? AND LOWER(TRIM(thinking_effort)) = ?
         ORDER BY archived_at DESC
         LIMIT 50`,
      )
      .bind(mKey, eKey)
      .all<ScriptHistoryRow>();
    return jsonResponse(request, env, {
      current: {
        rank: current.rank,
        id: current.id,
        playerName: current.player_name,
        scriptName: current.script_name,
        modelName: current.model_name || current.player_name,
        thinkingEffort: current.thinking_effort || '',
        contributorName: current.contributor_name || '',
        generatedDate: current.generated_date || '',
        createdAt: current.created_at,
      },
      history: results.map((h) => ({
        id: h.id,
        entryId: h.entry_id,
        modelName: h.model_name,
        thinkingEffort: h.thinking_effort,
        playerName: h.player_name,
        scriptName: h.script_name,
        contributorName: h.contributor_name || '',
        generatedDate: h.generated_date || '',
        note: h.note || '',
        rankAtArchive: h.rank_at_archive,
        wins: Number(h.wins ?? 0),
        defenses: Number(h.defenses ?? 0),
        leaguePoints: h.league_points === null || h.league_points === undefined ? null : Number(h.league_points),
        createdAt: h.created_at,
        archivedAt: h.archived_at,
      })),
    });
  }

  if (method === 'POST' && path === '/api/submissions') {
    const anon = await resolveAnonIdentity(request, env);
    const cookieHeader = anon.setCookieHeader ? { 'set-cookie': anon.setCookieHeader } : undefined;
    const payload = await readBoundedJson<SubmitPayload>(request);
    const fpHash = await hashFingerprint(payload.fingerprintHash, env);

    const identities: Array<[string, string]> = [['anon_id', anon.anonId]];
    if (anon.ipHash) identities.push(['ip_hash', anon.ipHash]);
    if (fpHash) identities.push(['fingerprint_hash', fpHash]);
    for (const [kind, value] of identities) {
      const blocked = await env.DB
        .prepare('SELECT id FROM blocked_identities WHERE kind = ? AND value = ?')
        .bind(kind, value)
        .first<{ id: string }>();
      if (blocked) {
        return jsonResponse(request, env, { error: '当前提交来源已被限制投稿' }, 403, cookieHeader);
      }
    }

    const turnstileToken = String(payload.turnstileToken ?? payload['cf-turnstile-response'] ?? '').trim();
    const turnstileVerified = await verifyTurnstile(turnstileToken, request, env);

    const rawChallengeToken = typeof payload.challengeToken === 'string' ? payload.challengeToken.trim() : '';
    if (!rawChallengeToken) {
      throw new HttpError('请先挑战天梯对手并获胜后再提交审核', 403);
    }

    const targetRank = Number(payload.targetRank);
    if (!Number.isInteger(targetRank) || targetRank < 1 || targetRank > 100) {
      throw new HttpError('targetRank must be an integer between 1 and 100', 400);
    }

    const ticket = await verifyChallengeTicket(
      rawChallengeToken,
      targetRank,
      env,
      now,
      '挑战令牌已过期或无效，请重新挑战获胜后再提交',
    );

    const currentAtRank = await env.DB
      .prepare('SELECT id FROM leaderboard WHERE rank = ?')
      .bind(ticket.rank)
      .first<{ id: string }>();
    if (!currentAtRank || currentAtRank.id !== ticket.entryId) {
      throw new HttpError('挑战期间目标排名已变动，请重新挑战后再提交', 409);
    }

    validateMatchStats(payload.matchStats);
    const fields = parseSubmissionFields(payload);
    if (!fields.modelName) {
      throw new HttpError('请填写模型名称（或脚本首行包含 // @model 模型名称）', 400);
    }

    const existingPending = await env.DB
      .prepare(
        `SELECT id FROM pending_submissions
         WHERE status = 'pending'
           AND anon_id = ?
           AND LOWER(TRIM(model_name)) = ?
           AND LOWER(TRIM(thinking_effort)) = ?
         LIMIT 1`,
      )
      .bind(anon.anonId, fields.modelName.toLowerCase(), fields.thinkingEffort.toLowerCase())
      .first<{ id: string }>();

    const oneHourAgo = new Date(now - 60 * 60 * 1000).toISOString();
    const oneDayAgo = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const idWhere = anon.ipHash ? '(anon_id = ? OR ip_hash = ?)' : 'anon_id = ?';
    const hourParams = anon.ipHash ? [anon.anonId, anon.ipHash, oneHourAgo] : [anon.anonId, oneHourAgo];
    const dayParams = anon.ipHash ? [anon.anonId, anon.ipHash, oneDayAgo] : [anon.anonId, oneDayAgo];

    const [hourCount, dayCount] = await Promise.all([
      env.DB
        .prepare(`SELECT COUNT(*) AS cnt FROM pending_submissions WHERE ${idWhere} AND updated_at >= ?`)
        .bind(...hourParams)
        .first<{ cnt: number }>(),
      env.DB
        .prepare(`SELECT COUNT(*) AS cnt FROM pending_submissions WHERE ${idWhere} AND created_at >= ?`)
        .bind(...dayParams)
        .first<{ cnt: number }>(),
    ]);

    if (Number(hourCount?.cnt ?? 0) >= 3) {
      return jsonResponse(request, env, { error: '提交过于频繁：每小时最多提交 3 次，请稍后再试' }, 429, cookieHeader);
    }
    if (!existingPending && Number(dayCount?.cnt ?? 0) >= 10) {
      return jsonResponse(request, env, { error: '今日投稿次数已达上限（10 次/天），请明天再试' }, 429, cookieHeader);
    }

    const codeHash = await sha256Hex(fields.scriptCode.trim());
    const dupPending = await env.DB
      .prepare("SELECT id FROM pending_submissions WHERE status = 'pending' AND code_hash = ? LIMIT 1")
      .bind(codeHash)
      .first<{ id: string }>();
    if (dupPending && dupPending.id !== existingPending?.id) {
      return jsonResponse(request, env, { error: '完全相同的脚本代码已在审核队列中，请勿重复提交' }, 409, cookieHeader);
    }

    const allRows = await listAllRows(env.DB);
    for (const row of allRows) {
      if ((await sha256Hex(row.script_code.trim())) === codeHash) {
        return jsonResponse(
          request,
          env,
          { error: `相同脚本代码已在天梯第 ${row.rank} 名，无需重复提交` },
          409,
          cookieHeader,
        );
      }
    }

    const existingSlot = allRows.find(
      (row) => slotKey(row.model_name || row.player_name, row.thinking_effort || '') === slotKey(fields.modelName, fields.thinkingEffort),
    );
    const isoNow = new Date(now).toISOString();
    const userAgent = (request.headers.get('user-agent') ?? '').slice(0, 240);
    const matchStatsJson = JSON.stringify(payload.matchStats);
    const consumeTokenStmt = env.DB
      .prepare('INSERT INTO challenge_tokens (token, rank, entry_id, expires_at) VALUES (?, ?, ?, ?)')
      .bind(ticket.id, ticket.rank, ticket.entryId, ticket.exp);

    if (existingPending) {
      try {
        await env.DB.batch([
          consumeTokenStmt,
          env.DB
            .prepare(
              `UPDATE pending_submissions
               SET target_rank = ?, script_name = ?, contributor_name = ?, generated_date = ?,
                   note = ?, script_code = ?, code_hash = ?, match_stats_json = ?,
                   fingerprint_hash = ?, ip_hash = ?, user_agent = ?, turnstile_verified = ?,
                   updated_at = ?
               WHERE id = ?`,
            )
            .bind(
              targetRank,
              fields.scriptName,
              fields.contributorName,
              fields.generatedDate,
              fields.note,
              fields.scriptCode,
              codeHash,
              matchStatsJson,
              fpHash,
              anon.ipHash,
              userAgent,
              turnstileVerified ? 1 : 0,
              isoNow,
              existingPending.id,
            ),
        ]);
      } catch (err) {
        if (/UNIQUE constraint failed.*challenge_tokens/i.test(err instanceof Error ? err.message : '')) {
          throw new HttpError('挑战令牌已过期或无效，请重新挑战获胜后再提交', 403);
        }
        throw err;
      }
      ctx.waitUntil(env.DB.prepare('DELETE FROM challenge_tokens WHERE expires_at <= ?').bind(now).run().catch(() => undefined));
      return jsonResponse(
        request,
        env,
        { ok: true, id: existingPending.id, updated: true, slotExists: Boolean(existingSlot), existingRank: existingSlot?.rank ?? null },
        200,
        cookieHeader,
      );
    }

    const subId = crypto.randomUUID();
    try {
      await env.DB.batch([
        consumeTokenStmt,
        env.DB
          .prepare(
            `INSERT INTO pending_submissions (
              id, target_rank, model_name, thinking_effort, script_name, contributor_name,
              generated_date, note, script_code, code_hash, match_stats_json,
              anon_id, fingerprint_hash, ip_hash, user_agent, turnstile_verified,
              status, review_note, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', ?, ?)`,
          )
          .bind(
            subId,
            targetRank,
            fields.modelName,
            fields.thinkingEffort,
            fields.scriptName,
            fields.contributorName,
            fields.generatedDate,
            fields.note,
            fields.scriptCode,
            codeHash,
            matchStatsJson,
            anon.anonId,
            fpHash,
            anon.ipHash,
            userAgent,
            turnstileVerified ? 1 : 0,
            isoNow,
            isoNow,
          ),
      ]);
    } catch (err) {
      if (/UNIQUE constraint failed.*challenge_tokens/i.test(err instanceof Error ? err.message : '')) {
        throw new HttpError('挑战令牌已过期或无效，请重新挑战获胜后再提交', 403);
      }
      throw err;
    }
    ctx.waitUntil(env.DB.prepare('DELETE FROM challenge_tokens WHERE expires_at <= ?').bind(now).run().catch(() => undefined));
    return jsonResponse(
      request,
      env,
      { ok: true, id: subId, updated: false, slotExists: Boolean(existingSlot), existingRank: existingSlot?.rank ?? null },
      201,
      cookieHeader,
    );
  }

  if (method === 'GET' && path === '/api/admin/submissions') {
    const auth = await authenticateAdmin(request, env, now);
    if (!auth.isAdmin) return jsonResponse(request, env, { error: 'Admin only' }, 403);
    const statusParam = (url.searchParams.get('status') ?? 'pending').trim().toLowerCase();
    const stmt =
      statusParam === 'all'
        ? env.DB.prepare('SELECT * FROM pending_submissions ORDER BY updated_at DESC LIMIT 100')
        : env.DB
            .prepare('SELECT * FROM pending_submissions WHERE status = ? ORDER BY updated_at DESC LIMIT 100')
            .bind(['pending', 'approved', 'rejected'].includes(statusParam) ? statusParam : 'pending');
    const [{ results: subs }, allRows, { results: anonCounts }] = await Promise.all([
      stmt.all<PendingSubmissionRow>(),
      listAllRows(env.DB),
      env.DB.prepare('SELECT anon_id, COUNT(*) AS cnt FROM pending_submissions GROUP BY anon_id').all<{ anon_id: string; cnt: number }>(),
    ]);
    const bySlot = new Map<string, LeaderboardRow>();
    const byRank = new Map<number, LeaderboardRow>();
    for (const row of allRows) {
      bySlot.set(slotKey(row.model_name || row.player_name, row.thinking_effort || ''), row);
      byRank.set(row.rank, row);
    }
    const countMap = new Map(anonCounts.map((c) => [c.anon_id, Number(c.cnt ?? 0)]));
    return jsonResponse(
      request,
      env,
      subs.map((sub) => {
        const existingSlot = bySlot.get(slotKey(sub.model_name, sub.thinking_effort));
        const targetEntry = byRank.get(sub.target_rank);
        let matchStats: unknown = null;
        try {
          matchStats = JSON.parse(sub.match_stats_json);
        } catch {
          matchStats = null;
        }
        return {
          id: sub.id,
          targetRank: sub.target_rank,
          modelName: sub.model_name,
          thinkingEffort: sub.thinking_effort,
          scriptName: sub.script_name,
          contributorName: sub.contributor_name,
          generatedDate: sub.generated_date,
          note: sub.note,
          scriptCode: sub.script_code,
          codeHash: sub.code_hash,
          matchStats,
          anonId: sub.anon_id,
          anonSubmissionCount: countMap.get(sub.anon_id) ?? 1,
          fingerprintHash: sub.fingerprint_hash,
          ipHash: sub.ip_hash,
          userAgent: sub.user_agent,
          turnstileVerified: Boolean(sub.turnstile_verified),
          status: sub.status,
          reviewNote: sub.review_note,
          createdAt: sub.created_at,
          updatedAt: sub.updated_at,
          reviewedAt: sub.reviewed_at,
          existingSlot: existingSlot
            ? {
                rank: existingSlot.rank,
                id: existingSlot.id,
                playerName: existingSlot.player_name,
                scriptName: existingSlot.script_name,
                contributorName: existingSlot.contributor_name,
                scriptCode: existingSlot.script_code,
              }
            : null,
          targetEntry: targetEntry
            ? {
                rank: targetEntry.rank,
                id: targetEntry.id,
                playerName: targetEntry.player_name,
                scriptName: targetEntry.script_name,
                scriptCode: targetEntry.script_code,
              }
            : null,
        };
      }),
    );
  }

  const approveMatch = path.match(/^\/api\/admin\/submissions\/([^/]+)\/approve$/);
  if (method === 'POST' && approveMatch) {
    const auth = await authenticateAdmin(request, env, now);
    if (!auth.isAdmin) return jsonResponse(request, env, { error: 'Admin only' }, 403);
    assertAdminMutationAllowed(request, env, auth);

    const subId = decodeURIComponent(approveMatch[1]);
    const body = await readBoundedJson<{ targetRank?: unknown; reviewNote?: unknown }>(request);
    const sub = await env.DB
      .prepare('SELECT * FROM pending_submissions WHERE id = ?')
      .bind(subId)
      .first<PendingSubmissionRow>();
    if (!sub) return jsonResponse(request, env, { error: 'Submission not found' }, 404);
    if (sub.status !== 'pending') return jsonResponse(request, env, { error: `Submission already ${sub.status}` }, 409);

    const allRows = await listAllRows(env.DB);
    const rawTarget = body.targetRank !== undefined ? Number(body.targetRank) : sub.target_rank;
    const rank = Math.max(1, Math.min(allRows.length + 1, Math.min(100, Math.floor(Number.isFinite(rawTarget) ? rawTarget : sub.target_rank))));
    const reviewNote = typeof body.reviewNote === 'string' ? body.reviewNote.trim().slice(0, 240) : '';
    const isoNow = new Date(now).toISOString();
    const targetKey = slotKey(sub.model_name, sub.thinking_effort);
    const existingIdx = allRows.findIndex((r) => slotKey(r.model_name || r.player_name, r.thinking_effort || '') === targetKey);
    const newId = crypto.randomUUID();
    const newRow: LeaderboardRow = {
      rank,
      id: newId,
      player_name: sub.model_name,
      script_name: sub.script_name,
      model_name: sub.model_name,
      thinking_effort: sub.thinking_effort,
      generated_date: sub.generated_date || isoNow.slice(0, 10),
      note: sub.note,
      script_code: sub.script_code,
      wins: 0,
      defenses: 0,
      league_points: null,
      created_at: isoNow,
      contributor_name: sub.contributor_name,
      anon_id: sub.anon_id,
    };
    const nextRows = [...allRows];
    const archiveStmts: D1PreparedStatement[] = [];
    let archivedEntryId: string | null = null;
    if (existingIdx >= 0) {
      const old = nextRows[existingIdx];
      archivedEntryId = old.id;
      archiveStmts.push(buildArchiveStatement(env.DB, old, isoNow, newId));
      nextRows.splice(existingIdx, 1);
      nextRows.splice(Math.max(0, Math.min(nextRows.length, rank - 1)), 0, newRow);
    } else {
      nextRows.splice(Math.max(0, Math.min(nextRows.length, rank - 1)), 0, newRow);
    }
    await env.DB.batch([
      ...archiveStmts,
      ...buildReplaceStatements(env.DB, nextRows.slice(0, 100)),
      env.DB
        .prepare("UPDATE pending_submissions SET status = 'approved', review_note = ?, reviewed_at = ?, updated_at = ? WHERE id = ?")
        .bind(reviewNote, isoNow, isoNow, sub.id),
    ]);
    return jsonResponse(request, env, { ok: true, archivedEntryId, leaderboard: await listEntries(env.DB) });
  }

  const rejectMatch = path.match(/^\/api\/admin\/submissions\/([^/]+)\/reject$/);
  if (method === 'POST' && rejectMatch) {
    const auth = await authenticateAdmin(request, env, now);
    if (!auth.isAdmin) return jsonResponse(request, env, { error: 'Admin only' }, 403);
    assertAdminMutationAllowed(request, env, auth);

    const subId = decodeURIComponent(rejectMatch[1]);
    const body = await readBoundedJson<{ reviewNote?: unknown; blockSource?: unknown }>(request);
    const sub = await env.DB
      .prepare('SELECT * FROM pending_submissions WHERE id = ?')
      .bind(subId)
      .first<PendingSubmissionRow>();
    if (!sub) return jsonResponse(request, env, { error: 'Submission not found' }, 404);
    const reviewNote = typeof body.reviewNote === 'string' ? body.reviewNote.trim().slice(0, 240) : '';
    const isoNow = new Date(now).toISOString();
    const stmts: D1PreparedStatement[] = [
      env.DB
        .prepare("UPDATE pending_submissions SET status = 'rejected', review_note = ?, reviewed_at = ?, updated_at = ? WHERE id = ?")
        .bind(reviewNote, isoNow, isoNow, sub.id),
    ];
    if (body.blockSource === true) {
      const toBlock: Array<[string, string]> = [['anon_id', sub.anon_id]];
      if (sub.ip_hash) toBlock.push(['ip_hash', sub.ip_hash]);
      if (sub.fingerprint_hash) toBlock.push(['fingerprint_hash', sub.fingerprint_hash]);
      for (const [kind, value] of toBlock) {
        stmts.push(
          env.DB
            .prepare('INSERT OR IGNORE INTO blocked_identities (id, kind, value, reason, created_at) VALUES (?, ?, ?, ?, ?)')
            .bind(crypto.randomUUID(), kind, value, reviewNote || `Blocked from submission ${sub.id}`, isoNow),
        );
      }
    }
    await env.DB.batch(stmts);
    return jsonResponse(request, env, { ok: true });
  }

  if (method === 'GET' && path === '/api/admin/history') {
    const auth = await authenticateAdmin(request, env, now);
    if (!auth.isAdmin) return jsonResponse(request, env, { error: 'Admin only' }, 403);
    const modelName = (url.searchParams.get('modelName') ?? '').trim().toLowerCase();
    const thinkingEffort = (url.searchParams.get('thinkingEffort') ?? '').trim().toLowerCase();
    const stmt = modelName
      ? env.DB
          .prepare(
            `SELECT * FROM script_history
             WHERE LOWER(TRIM(model_name)) = ? AND LOWER(TRIM(thinking_effort)) = ?
             ORDER BY archived_at DESC LIMIT 50`,
          )
          .bind(modelName, thinkingEffort)
      : env.DB.prepare('SELECT * FROM script_history ORDER BY archived_at DESC LIMIT 100');
    const { results } = await stmt.all<ScriptHistoryRow>();
    return jsonResponse(
      request,
      env,
      results.map((h) => ({
        id: h.id,
        entryId: h.entry_id,
        modelName: h.model_name,
        thinkingEffort: h.thinking_effort,
        playerName: h.player_name,
        scriptName: h.script_name,
        contributorName: h.contributor_name || '',
        generatedDate: h.generated_date || '',
        note: h.note || '',
        scriptCode: h.script_code,
        rankAtArchive: h.rank_at_archive,
        wins: Number(h.wins ?? 0),
        defenses: Number(h.defenses ?? 0),
        leaguePoints: h.league_points === null || h.league_points === undefined ? null : Number(h.league_points),
        createdAt: h.created_at,
        archivedAt: h.archived_at,
      })),
    );
  }

  const restoreMatch = path.match(/^\/api\/admin\/history\/([^/]+)\/restore$/);
  if (method === 'POST' && restoreMatch) {
    const auth = await authenticateAdmin(request, env, now);
    if (!auth.isAdmin) return jsonResponse(request, env, { error: 'Admin only' }, 403);
    assertAdminMutationAllowed(request, env, auth);

    const historyId = decodeURIComponent(restoreMatch[1]);
    const record = await env.DB
      .prepare('SELECT * FROM script_history WHERE id = ?')
      .bind(historyId)
      .first<ScriptHistoryRow>();
    if (!record) return jsonResponse(request, env, { error: 'History record not found' }, 404);
    const allRows = await listAllRows(env.DB);
    const key = slotKey(record.model_name, record.thinking_effort);
    const idx = allRows.findIndex((r) => slotKey(r.model_name || r.player_name, r.thinking_effort || '') === key);
    const isoNow = new Date(now).toISOString();
    const newId = crypto.randomUUID();
    const restoredRow: LeaderboardRow = {
      rank: idx >= 0 ? allRows[idx].rank : Math.min(allRows.length + 1, record.rank_at_archive),
      id: newId,
      player_name: record.player_name,
      script_name: record.script_name,
      model_name: record.model_name,
      thinking_effort: record.thinking_effort,
      generated_date: record.generated_date,
      note: record.note,
      script_code: record.script_code,
      wins: Number(record.wins ?? 0),
      defenses: Number(record.defenses ?? 0),
      league_points: record.league_points,
      created_at: record.created_at,
      contributor_name: record.contributor_name,
      anon_id: '',
    };
    const nextRows = [...allRows];
    const archiveStmts: D1PreparedStatement[] = [];
    if (idx >= 0) {
      archiveStmts.push(buildArchiveStatement(env.DB, nextRows[idx], isoNow, newId));
      nextRows[idx] = restoredRow;
    } else {
      nextRows.splice(Math.max(0, Math.min(nextRows.length, restoredRow.rank - 1)), 0, restoredRow);
    }
    await env.DB.batch([...archiveStmts, ...buildReplaceStatements(env.DB, nextRows.slice(0, 100))]);
    return jsonResponse(request, env, { ok: true, leaderboard: await listEntries(env.DB) });
  }

  if (method === 'GET' && path === '/api/leaderboard/league-scripts') {
    const auth = await authenticateAdmin(request, env, now);
    if (!auth.isAdmin) {
      return jsonResponse(request, env, { error: 'Only admin can run league tournaments' }, 403);
    }
    const rawLimitParam = url.searchParams.get('limit');
    const rawLimit = rawLimitParam !== null ? Number(rawLimitParam) : 100;
    if (!Number.isFinite(rawLimit) || rawLimit < 2) {
      return jsonResponse(request, env, { error: 'Invalid limit' }, 400);
    }
    const clamped = Math.max(1, Math.min(100, Math.floor(rawLimit)));
    const { results } = await env.DB
      .prepare(
        `SELECT rank, id, player_name, script_name, model_name, thinking_effort, generated_date,
                note, script_code, wins, defenses, league_points, created_at, contributor_name, anon_id
         FROM leaderboard ORDER BY rank ASC LIMIT ?`,
      )
      .bind(clamped)
      .all<LeaderboardRow>();
    return jsonResponse(request, env, results.map(mapChallengeScript));
  }

  if (method === 'POST' && path === '/api/leaderboard/league-apply') {
    const auth = await authenticateAdmin(request, env, now);
    if (!auth.isAdmin) {
      return jsonResponse(request, env, { error: 'Only admin can apply league rankings' }, 403);
    }
    assertAdminMutationAllowed(request, env, auth);

    const payload = await readBoundedJson<LeagueApplyPayload>(request);
    const orderedIds = Array.isArray(payload?.orderedIds)
      ? payload.orderedIds.map((id) => String(id ?? '').trim()).filter(Boolean)
      : [];
    if (orderedIds.length < 2 || orderedIds.length > 100) {
      throw new HttpError('orderedIds must contain between 2 and 100 entry IDs', 400);
    }
    const orderedSet = new Set(orderedIds);
    if (orderedSet.size !== orderedIds.length) {
      throw new HttpError('orderedIds must not contain duplicates', 400);
    }

    const deltaMap = new Map<string, { wins: number; defenses: number }>();
    if (Array.isArray(payload.statsDelta)) {
      for (const item of payload.statsDelta) {
        if (!item || typeof item.id !== 'string') continue;
        deltaMap.set(item.id, {
          wins: Math.max(0, Math.floor(Number(item.winsDelta ?? 0) || 0)),
          defenses: Math.max(0, Math.floor(Number(item.defensesDelta ?? 0) || 0)),
        });
      }
    }

    const hasLeaguePoints = Boolean(
      payload?.leaguePoints && typeof payload.leaguePoints === 'object' && !Array.isArray(payload.leaguePoints),
    );
    const leaguePointsMap = new Map<string, number>();
    if (hasLeaguePoints) {
      for (const [id, rawPts] of Object.entries(payload.leaguePoints!)) {
        const pts = Number(rawPts);
        if (!Number.isFinite(pts) || pts < 0) {
          throw new HttpError(`Invalid leaguePoints value for ${id}`, 400);
        }
        leaguePointsMap.set(id, Math.round(pts * 10) / 10);
      }
    }

    const allRows = await listAllRows(env.DB);
    const byId = new Map(allRows.map((row) => [row.id, row]));
    for (const id of orderedIds) {
      if (!byId.has(id)) throw new HttpError(`Unknown leaderboard entry id: ${id}`, 400);
    }

    const reordered = [
      ...orderedIds.map((id) => byId.get(id)!),
      ...allRows.filter((row) => !orderedSet.has(row.id)),
    ].map((row) => {
      const delta = deltaMap.get(row.id);
      const leaguePoints = hasLeaguePoints
        ? (orderedSet.has(row.id) && leaguePointsMap.has(row.id) ? leaguePointsMap.get(row.id)! : null)
        : row.league_points;
      return {
        ...row,
        wins: Number(row.wins ?? 0) + (delta?.wins ?? 0),
        defenses: Number(row.defenses ?? 0) + (delta?.defenses ?? 0),
        league_points: leaguePoints,
      };
    });

    await env.DB.batch(buildReplaceStatements(env.DB, reordered));
    return jsonResponse(request, env, await listEntries(env.DB));
  }

  if (method === 'POST' && path === '/api/leaderboard/reorder') {
    const auth = await authenticateAdmin(request, env, now);
    if (!auth.isAdmin) {
      return jsonResponse(request, env, { error: 'Only admin can reorder leaderboard rankings' }, 403);
    }
    assertAdminMutationAllowed(request, env, auth);

    const body = await readBoundedJson<{ fromRank?: unknown; toRank?: unknown }>(request);
    const from = Number(body.fromRank);
    const to = Number(body.toRank);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || from > 100 || to < 1 || to > 100) {
      throw new HttpError('fromRank and toRank must be integers between 1 and 100', 400);
    }
    const allRows = await listAllRows(env.DB);
    const fromIdx = allRows.findIndex((r) => r.rank === from);
    const toIdx = allRows.findIndex((r) => r.rank === to);
    if (fromIdx < 0 || toIdx < 0) {
      throw new HttpError('Both ranks must exist on the leaderboard', 400);
    }
    if (fromIdx !== toIdx) {
      const next = [...allRows];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      await env.DB.batch(buildReplaceStatements(env.DB, next));
    }
    return jsonResponse(request, env, await listEntries(env.DB));
  }

  if (method === 'POST' && path === '/api/leaderboard/submit') {
    const auth = await authenticateAdmin(request, env, now);
    if (!auth.isAdmin) {
      throw new HttpError('Only admin can directly replace leaderboard rankings; guests should submit via /api/submissions', 403);
    }
    assertAdminMutationAllowed(request, env, auth);

    const payload = await readBoundedJson<SubmitPayload>(request);
    const rawToken = typeof payload.challengeToken === 'string' ? payload.challengeToken.trim() : '';
    const targetRank = Number(payload.targetRank);
    if (!Number.isInteger(targetRank) || targetRank < 1 || targetRank > 100) {
      throw new HttpError('targetRank must be an integer between 1 and 100', 400);
    }

    const ticket = await verifyChallengeTicket(
      rawToken,
      targetRank,
      env,
      now,
      'A valid, unused challengeToken is required (fetch the challenge script first)',
    );

    const currentAtRank = await env.DB
      .prepare('SELECT id FROM leaderboard WHERE rank = ?')
      .bind(ticket.rank)
      .first<{ id: string }>();
    if (!currentAtRank || currentAtRank.id !== ticket.entryId) {
      throw new HttpError('The challenged entry has changed since the challenge started; please challenge again', 409);
    }

    validateMatchStats(payload.matchStats);
    const fields = parseSubmissionFields(payload);

    const allRows = await listAllRows(env.DB);
    if (targetRank > allRows.length + 1) {
      throw new HttpError(`targetRank cannot exceed ${allRows.length + 1}`, 400);
    }

    const isoNow = new Date(now).toISOString();
    const newId = crypto.randomUUID();
    const displayName = String(payload.playerName ?? fields.modelName ?? fields.contributorName).trim().slice(0, 40);
    const newRow: LeaderboardRow = {
      rank: targetRank,
      id: newId,
      player_name: displayName,
      script_name: fields.scriptName,
      model_name: fields.modelName,
      thinking_effort: fields.thinkingEffort,
      generated_date: fields.generatedDate,
      note: fields.note,
      script_code: fields.scriptCode,
      wins: 0,
      defenses: 0,
      league_points: null,
      created_at: isoNow,
      contributor_name: String(payload.contributorName ?? '').trim().slice(0, 40),
      anon_id: '',
    };

    const nextRows = [...allRows];
    const archiveStmts: D1PreparedStatement[] = [];
    if (fields.modelName) {
      const existingIdx = nextRows.findIndex(
        (r) => slotKey(r.model_name || r.player_name, r.thinking_effort || '') === slotKey(fields.modelName, fields.thinkingEffort),
      );
      if (existingIdx >= 0) {
        archiveStmts.push(buildArchiveStatement(env.DB, nextRows[existingIdx], isoNow, newId));
        nextRows.splice(existingIdx, 1);
      }
    }
    nextRows.splice(Math.max(0, Math.min(nextRows.length, targetRank - 1)), 0, newRow);

    const stmts = [
      env.DB
        .prepare('INSERT INTO challenge_tokens (token, rank, entry_id, expires_at) VALUES (?, ?, ?, ?)')
        .bind(ticket.id, ticket.rank, ticket.entryId, ticket.exp),
      ...archiveStmts,
      ...buildReplaceStatements(env.DB, nextRows.slice(0, 100)),
    ];
    try {
      await env.DB.batch(stmts);
    } catch (err) {
      if (/UNIQUE constraint failed.*challenge_tokens/i.test(err instanceof Error ? err.message : '')) {
        throw new HttpError('A valid, unused challengeToken is required (fetch the challenge script first)', 403);
      }
      throw err;
    }
    ctx.waitUntil(env.DB.prepare('DELETE FROM challenge_tokens WHERE expires_at <= ?').bind(now).run().catch(() => undefined));
    return jsonResponse(request, env, await listEntries(env.DB), 201);
  }

  const challengeMatch = path.match(/^\/api\/leaderboard\/(\d+)\/challenge-script$/);
  if (method === 'GET' && challengeMatch) {
    const rank = Number(challengeMatch[1]);
    if (!Number.isInteger(rank) || rank < 1 || rank > 100) {
      return jsonResponse(request, env, { error: 'Invalid rank' }, 400);
    }
    const row = await env.DB
      .prepare(
        `SELECT rank, id, player_name, script_name, model_name, thinking_effort, generated_date,
                note, script_code, wins, defenses, league_points, created_at, contributor_name, anon_id
         FROM leaderboard WHERE rank = ?`,
      )
      .bind(rank)
      .first<LeaderboardRow>();
    if (!row) {
      return jsonResponse(request, env, { error: 'Leaderboard entry not found' }, 404);
    }
    // Pure read-only GET: issue a stateless HMAC-signed challenge token without writing to D1.
    const expiresAt = now + CHALLENGE_TOKEN_TTL_MS;
    const secret = getSigningSecret(env);
    const challengeToken = secret
      ? await signPayload(
          { v: 1, id: crypto.randomUUID(), rank, entryId: row.id, exp: expiresAt } satisfies ChallengeTokenPayload,
          secret,
          'tankscript-challenge-v1',
        )
      : undefined;
    return jsonResponse(request, env, {
      ...mapChallengeScript(row),
      ...(challengeToken ? { challengeToken, expiresAt } : {}),
    });
  }

  const deleteMatch = path.match(/^\/api\/leaderboard\/(\d+)$/);
  if (method === 'DELETE' && deleteMatch) {
    const auth = await authenticateAdmin(request, env, now);
    if (!auth.isAdmin) {
      return jsonResponse(request, env, { error: 'Only admin can delete leaderboard entries' }, 403);
    }
    assertAdminMutationAllowed(request, env, auth);

    const rank = Number(deleteMatch[1]);
    if (!Number.isInteger(rank) || rank < 1 || rank > 100) {
      return jsonResponse(request, env, { error: 'Invalid rank' }, 400);
    }
    let expectedId = (url.searchParams.get('id') ?? '').trim() || undefined;
    if (!expectedId && request.headers.get('content-type')?.includes('application/json')) {
      const body = await readBoundedJson<{ id?: unknown }>(request);
      if (typeof body.id === 'string' && body.id.trim()) expectedId = body.id.trim();
    }

    const allRows = await listAllRows(env.DB);
    const idx = allRows.findIndex((r) => r.rank === rank);
    if (idx < 0) {
      return jsonResponse(request, env, { error: 'Leaderboard entry not found' }, 404);
    }
    if (expectedId && allRows[idx].id !== expectedId) {
      return jsonResponse(request, env, { error: 'Leaderboard entry changed; please refresh and try again' }, 409);
    }
    const nextRows = [...allRows];
    nextRows.splice(idx, 1);
    await env.DB.batch(buildReplaceStatements(env.DB, nextRows));
    return jsonResponse(request, env, await listEntries(env.DB));
  }

  return jsonResponse(request, env, { error: 'Not found' }, 404);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, ctx);
      } catch (error) {
        if (error instanceof HttpError) {
          return jsonResponse(request, env, { error: error.message }, error.status, error.extraHeaders);
        }
        if (error instanceof AnalyticsValidationError) {
          return jsonResponse(request, env, { error: error.message }, 400);
        }
        const message = error instanceof Error ? error.message : 'Internal server error';
        console.error(JSON.stringify({ level: 'error', path: url.pathname, method: request.method, error: message }));
        return jsonResponse(request, env, { error: 'Internal server error' }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  },
};
