import type { D1Database, Env, ExecutionContext } from '../env.d.ts';
import { base64UrlEncode, constantTimeTokenEquals, signPayload, verifySignedPayload } from './crypto';
import { HttpError, isOriginAllowed, isSecureRequest, parseCookies } from './http';

export const ADMIN_SESSION_COOKIE = 'tankscript_admin_session';
export const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
export const ADMIN_RATE_WINDOW_MS = 15 * 60 * 1000;
export const ADMIN_MAX_FAILURES = 10;
const MAX_LOCAL_RATE_BUCKETS = 2000;

export interface AdminSessionPayload {
  v: 1;
  exp: number;
  jti: string;
}

export interface AdminAuthResult {
  isAdmin: boolean;
  viaCookie: boolean;
}

export interface AdminRateBucket {
  failures: number;
  resetAt: number;
}

export interface AdminRateLimitConfig {
  maxFailures?: number;
  windowMs?: number;
  localBuckets?: Map<string, AdminRateBucket>;
}

const defaultLocalAdminRateBuckets = new Map<string, AdminRateBucket>();

export function extractAdminTokenHeader(request: Request): string {
  const header = request.headers.get('x-admin-token');
  if (header && header.trim()) return header.trim();
  const auth = request.headers.get('authorization');
  if (auth && auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return '';
}

export async function buildAdminSessionSetCookie(
  request: Request,
  adminToken: string,
  now: number,
  ttlMs = ADMIN_SESSION_TTL_MS,
): Promise<string> {
  const payload: AdminSessionPayload = {
    v: 1,
    exp: now + ttlMs,
    jti: crypto.randomUUID(),
  };
  const signed = await signPayload(payload, adminToken, 'tankscript-admin-session-v1');
  const maxAge = Math.floor(ttlMs / 1000);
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

export function buildClearAdminSessionCookie(request: Request): string {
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

export async function authenticateAdmin(request: Request, env: Env, now = Date.now()): Promise<AdminAuthResult> {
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

export function assertAdminMutationAllowed(request: Request, env: Env, auth: AdminAuthResult): void {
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

export async function getClientIpHash(request: Request): Promise<string> {
  const ip =
    request.headers.get('cf-connecting-ip')?.trim() ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`admin-rl-ip:${ip}`));
  return base64UrlEncode(new Uint8Array(digest));
}

function pruneLocalRateBuckets(buckets: Map<string, AdminRateBucket>, now: number): void {
  if (buckets.size <= MAX_LOCAL_RATE_BUCKETS) return;
  for (const [k, v] of buckets) {
    if (v.resetAt <= now) buckets.delete(k);
  }
  while (buckets.size > MAX_LOCAL_RATE_BUCKETS) {
    const first = buckets.keys().next().value;
    if (first === undefined) break;
    buckets.delete(first);
  }
}

export async function checkAdminRateLimit(
  ipHash: string,
  db: D1Database,
  now: number,
  config?: AdminRateLimitConfig,
): Promise<number | null> {
  const maxFailures = config?.maxFailures ?? ADMIN_MAX_FAILURES;
  const buckets = config?.localBuckets ?? defaultLocalAdminRateBuckets;

  const local = buckets.get(ipHash);
  if (local && local.resetAt > now && local.failures >= maxFailures) {
    return Math.max(1, Math.ceil((local.resetAt - now) / 1000));
  }
  try {
    const row = await db
      .prepare('SELECT failures, reset_at FROM admin_rate_limits WHERE ip_hash = ?')
      .bind(ipHash)
      .first<{ failures: number; reset_at: number }>();
    if (row && row.reset_at > now && row.failures >= maxFailures) {
      buckets.set(ipHash, { failures: row.failures, resetAt: row.reset_at });
      return Math.max(1, Math.ceil((row.reset_at - now) / 1000));
    }
  } catch {
    // Graceful fallback if admin_rate_limits table has not been migrated yet.
  }
  return null;
}

export async function recordAdminFailure(
  ipHash: string,
  db: D1Database,
  ctx: ExecutionContext,
  now: number,
  config?: AdminRateLimitConfig,
): Promise<void> {
  const windowMs = config?.windowMs ?? ADMIN_RATE_WINDOW_MS;
  const buckets = config?.localBuckets ?? defaultLocalAdminRateBuckets;

  pruneLocalRateBuckets(buckets, now);
  const existing = buckets.get(ipHash);
  const nextLocal = existing && existing.resetAt > now
    ? { failures: existing.failures + 1, resetAt: existing.resetAt }
    : { failures: 1, resetAt: now + windowMs };
  buckets.set(ipHash, nextLocal);

  try {
    const row = await db
      .prepare('SELECT failures, reset_at FROM admin_rate_limits WHERE ip_hash = ?')
      .bind(ipHash)
      .first<{ failures: number; reset_at: number }>();
    const nextFailures = row && row.reset_at > now ? row.failures + 1 : 1;
    const nextResetAt = row && row.reset_at > now ? row.reset_at : now + windowMs;
    await db
      .prepare(
        `INSERT INTO admin_rate_limits (ip_hash, failures, reset_at) VALUES (?, ?, ?)
         ON CONFLICT(ip_hash) DO UPDATE SET failures = excluded.failures, reset_at = excluded.reset_at`,
      )
      .bind(ipHash, nextFailures, nextResetAt)
      .run();
    buckets.set(ipHash, { failures: Math.max(nextLocal.failures, nextFailures), resetAt: nextResetAt });
    ctx.waitUntil(db.prepare('DELETE FROM admin_rate_limits WHERE reset_at <= ?').bind(now).run().catch(() => undefined));
  } catch {
    // Graceful fallback to isolate memory bucket.
  }
}

export async function clearAdminFailure(
  ipHash: string,
  db: D1Database,
  ctx: ExecutionContext,
  config?: AdminRateLimitConfig,
): Promise<void> {
  const buckets = config?.localBuckets ?? defaultLocalAdminRateBuckets;
  buckets.delete(ipHash);
  ctx.waitUntil(
    db.prepare('DELETE FROM admin_rate_limits WHERE ip_hash = ?').bind(ipHash).run().catch(() => undefined),
  );
}
