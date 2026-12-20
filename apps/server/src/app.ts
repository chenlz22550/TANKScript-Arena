import express, { type NextFunction, type Request, type Response } from 'express';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  AnalyticsValidationError,
  normalizeCountryCode,
  parseAdminStatsQuery,
  validateAnalyticsEventPayload,
} from './analytics.js';
import { LeaderboardDatabase } from './db.js';
import type { SubmitPayload } from './types.js';

export interface AppOptions {
  /** Lifetime of a challenge token. Default 30 minutes. */
  challengeTokenTtlMs?: number;
  /** Lifetime of an admin HttpOnly session cookie. Default 8 hours. */
  adminSessionTtlMs?: number;
  /** Injectable clock for tests. */
  now?: () => number;
  /** Upper bound of a valid match length in ticks. */
  maxMatchTicks?: number;
  /** Admin passcode required to replace or reorder leaderboard entries. */
  adminToken?: string;
  /** Extra allowed CORS origins (same-origin is always allowed). */
  allowedOrigins?: string[];
  /** Failed admin auth attempts permitted per IP window before 429 lockout. Default 10. */
  adminRateLimitMax?: number;
  /** Sliding window in ms for admin auth rate limiting. Default 15 minutes. */
  adminRateLimitWindowMs?: number;
}

const ADMIN_SESSION_COOKIE = 'tankscript_admin_session';
const MAX_RATE_BUCKETS = 2000;
const MAX_CONSUMED_TOKENS = 10_000;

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

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function tokenEquals(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  return timingSafeEqual(sha256(provided), sha256(expected));
}

function signPayload(payload: object, secret: string, purpose: string): string {
  const key = sha256(`${purpose}:${secret}`);
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', key).update(body, 'utf8').digest('base64url');
  return `${body}.${sig}`;
}

function verifySignedPayload<T>(token: unknown, secret: string, purpose: string): T | null {
  if (typeof token !== 'string' || !token || !secret) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(body) || !/^[A-Za-z0-9_-]+$/.test(sig)) return null;
  const key = sha256(`${purpose}:${secret}`);
  const expected = createHmac('sha256', key).update(body, 'utf8').digest();
  let provided: Buffer;
  try {
    provided = Buffer.from(sig, 'base64url');
  } catch {
    return null;
  }
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T;
  } catch {
    return null;
  }
}

function extractAdminTokenHeader(req: Request): string {
  const header = req.header('x-admin-token');
  if (typeof header === 'string' && header.trim()) return header.trim();
  const auth = req.header('authorization');
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return '';
}

function getCookieValue(req: Request, name: string): string {
  const raw = req.header('cookie');
  if (!raw) return '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return '';
}

function isSecureRequest(req: Request): boolean {
  if (req.secure) return true;
  return req.header('x-forwarded-proto')?.toLowerCase() === 'https';
}

function getRequestOrigin(req: Request): string {
  const proto = isSecureRequest(req) ? 'https' : 'http';
  const host = req.header('host');
  return host ? `${proto}://${host}` : '';
}

function getClientIp(req: Request): string {
  const xff = req.header('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.ip || req.socket.remoteAddress || 'unknown';
}

export interface ChallengeTicket { id: string; rank: number; entryId: string; expiresAt: number }

/**
 * Stateless HMAC-signed challenge token issuer paired with a bounded replay-prevention store.
 * Issuing tokens on GET performs zero memory writes; only successfully consumed tokens are recorded.
 */
export class ChallengeTokenStore {
  private readonly consumed = new Map<string, number>();
  private readonly signingSecret: string;

  constructor(private readonly ttlMs: number, private readonly now: () => number, secret?: string) {
    this.signingSecret = secret?.trim() || randomBytes(32).toString('hex');
  }

  issue(rank: number, entryId: string): { challengeToken: string; expiresAt: number } {
    const expiresAt = this.now() + this.ttlMs;
    const payload: ChallengeTokenPayload = {
      v: 1,
      id: randomUUID(),
      rank,
      entryId,
      exp: expiresAt,
    };
    return {
      challengeToken: signPayload(payload, this.signingSecret, 'tankscript-challenge-v1'),
      expiresAt,
    };
  }

  /** Verifies signature, expiration, and replay status without consuming the token. */
  peek(token: unknown): ChallengeTicket | undefined {
    const payload = verifySignedPayload<ChallengeTokenPayload>(token, this.signingSecret, 'tankscript-challenge-v1');
    if (
      !payload ||
      payload.v !== 1 ||
      typeof payload.id !== 'string' ||
      !payload.id ||
      !Number.isInteger(payload.rank) ||
      typeof payload.entryId !== 'string' ||
      typeof payload.exp !== 'number'
    ) {
      return undefined;
    }
    const now = this.now();
    if (payload.exp <= now) return undefined;
    const consumedExp = this.consumed.get(payload.id);
    if (consumedExp !== undefined) {
      if (consumedExp > now) return undefined;
      this.consumed.delete(payload.id);
    }
    return { id: payload.id, rank: payload.rank, entryId: payload.entryId, expiresAt: payload.exp };
  }

  consume(ticketOrToken: ChallengeTicket | string) {
    const ticket = typeof ticketOrToken === 'string' ? this.peek(ticketOrToken) : ticketOrToken;
    if (!ticket) return;
    this.prune();
    if (this.consumed.size >= MAX_CONSUMED_TOKENS) {
      const oldest = this.consumed.keys().next().value;
      if (oldest !== undefined) this.consumed.delete(oldest);
    }
    this.consumed.set(ticket.id, ticket.expiresAt);
  }

  /** Number of currently tracked consumed tokens (never grows from unauthenticated GET traffic). */
  get size() { this.prune(); return this.consumed.size; }

  private prune() {
    const now = this.now();
    for (const [id, exp] of this.consumed) if (exp <= now) this.consumed.delete(id);
  }
}

class SubmissionError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

/** Validates the claimed match result of a leaderboard submission. Throws SubmissionError when it is not a legal win. */
export function validateMatchStats(stats: SubmitPayload['matchStats'], maxTicks: number) {
  if (!stats || typeof stats !== 'object') throw new SubmissionError('matchStats is required');
  if (stats.winner !== 'red') throw new SubmissionError('Only a challenge won by the red (player) side can be submitted');
  if (stats.draw === true) throw new SubmissionError('A draw cannot claim a leaderboard rank');
  const ticks = Number(stats.ticks);
  if (!Number.isInteger(ticks) || ticks <= 0 || ticks > maxTicks) throw new SubmissionError(`matchStats.ticks must be an integer between 1 and ${maxTicks}`);
  for (const key of ['redBaseHp', 'blueBaseHp'] as const) {
    if (stats[key] === undefined) continue;
    const hp = Number(stats[key]);
    if (!Number.isFinite(hp) || hp < 0) throw new SubmissionError(`matchStats.${key} must be a non-negative number`);
  }
  if (stats.redBaseHp !== undefined && Number(stats.redBaseHp) <= 0) throw new SubmissionError('A destroyed red HQ cannot be a winning result');
}

export function createApp(db = new LeaderboardDatabase(), options: AppOptions = {}) {
  const now = options.now ?? Date.now;
  const maxTicks = options.maxMatchTicks ?? 3000;
  const adminToken = (options.adminToken ?? process.env.ADMIN_TOKEN ?? '').trim();
  const adminSessionTtlMs = options.adminSessionTtlMs ?? 8 * 60 * 60 * 1000;
  const rateLimitMax = options.adminRateLimitMax ?? 10;
  const rateLimitWindowMs = options.adminRateLimitWindowMs ?? 15 * 60 * 1000;
  const tokens = new ChallengeTokenStore(options.challengeTokenTtlMs ?? 30 * 60 * 1000, now, adminToken || undefined);

  const allowedOrigins = new Set<string>(
    (options.allowedOrigins ?? (process.env.ALLOWED_ORIGINS ?? '').split(','))
      .map((s) => s.trim())
      .filter(Boolean),
  );

  const isOriginAllowed = (origin: string | undefined, req: Request): boolean => {
    if (!origin) return true;
    const selfOrigin = getRequestOrigin(req);
    if (selfOrigin && origin === selfOrigin) return true;
    return allowedOrigins.has(origin);
  };

  const rateBuckets = new Map<string, { failures: number; resetAt: number }>();

  const checkRateLimit = (ip: string): number | null => {
    const ts = now();
    const bucket = rateBuckets.get(ip);
    if (!bucket) return null;
    if (bucket.resetAt <= ts) {
      rateBuckets.delete(ip);
      return null;
    }
    if (bucket.failures >= rateLimitMax) {
      return Math.max(1, Math.ceil((bucket.resetAt - ts) / 1000));
    }
    return null;
  };

  const recordFailure = (ip: string) => {
    const ts = now();
    if (rateBuckets.size >= MAX_RATE_BUCKETS) {
      for (const [k, v] of rateBuckets) if (v.resetAt <= ts) rateBuckets.delete(k);
      while (rateBuckets.size >= MAX_RATE_BUCKETS) {
        const first = rateBuckets.keys().next().value;
        if (first === undefined) break;
        rateBuckets.delete(first);
      }
    }
    const existing = rateBuckets.get(ip);
    if (existing && existing.resetAt > ts) {
      existing.failures += 1;
    } else {
      rateBuckets.set(ip, { failures: 1, resetAt: ts + rateLimitWindowMs });
    }
  };

  const authenticateAdmin = (req: Request): { isAdmin: boolean; viaCookie: boolean } => {
    if (!adminToken) return { isAdmin: false, viaCookie: false };
    const headerToken = extractAdminTokenHeader(req);
    if (headerToken) {
      return { isAdmin: tokenEquals(headerToken, adminToken), viaCookie: false };
    }
    const cookieToken = getCookieValue(req, ADMIN_SESSION_COOKIE);
    if (cookieToken) {
      const payload = verifySignedPayload<AdminSessionPayload>(cookieToken, adminToken, 'tankscript-admin-session-v1');
      if (payload && payload.v === 1 && typeof payload.exp === 'number' && payload.exp > now()) {
        return { isAdmin: true, viaCookie: true };
      }
    }
    return { isAdmin: false, viaCookie: false };
  };

  const checkAdminMutationCsrf = (req: Request, auth: { isAdmin: boolean; viaCookie: boolean }, res: Response): boolean => {
    if (!auth.viaCookie) return true;
    const origin = req.header('origin');
    if (origin && !isOriginAllowed(origin, req)) {
      res.status(403).json({ error: 'Cross-origin admin request blocked' });
      return false;
    }
    if (req.header('x-requested-with') !== 'tankscript-arena') {
      res.status(403).json({ error: 'Missing required CSRF protection header' });
      return false;
    }
    return true;
  };

  const buildSessionCookie = (req: Request): string => {
    const signed = signPayload(
      { v: 1, exp: now() + adminSessionTtlMs, jti: randomUUID() } satisfies AdminSessionPayload,
      adminToken,
      'tankscript-admin-session-v1',
    );
    const maxAge = Math.floor(adminSessionTtlMs / 1000);
    const parts = [
      `${ADMIN_SESSION_COOKIE}=${signed}`,
      'HttpOnly',
      'Path=/api',
      'SameSite=Strict',
      `Max-Age=${maxAge}`,
    ];
    if (isSecureRequest(req)) parts.push('Secure');
    return parts.join('; ');
  };

  const buildClearSessionCookie = (req: Request): string => {
    const parts = [
      `${ADMIN_SESSION_COOKIE}=`,
      'HttpOnly',
      'Path=/api',
      'SameSite=Strict',
      'Max-Age=0',
    ];
    if (isSecureRequest(req)) parts.push('Secure');
    return parts.join('; ');
  };

  const app = express();
  app.disable('x-powered-by');

  // Security headers + strict CORS (same-origin or explicit allowlist only).
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");

    const origin = req.header('origin');
    if (origin) {
      if (isOriginAllowed(origin, req)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization, x-admin-token, x-requested-with');
        res.setHeader('Vary', 'Origin');
      } else if (req.method === 'OPTIONS') {
        return res.status(403).end();
      }
    }
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    return next();
  });

  app.use(express.json({ limit: '256kb' }));

  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/admin/status', (req, res) => {
    const headerToken = extractAdminTokenHeader(req);
    if (headerToken) {
      const ip = getClientIp(req);
      const retryAfter = checkRateLimit(ip);
      if (retryAfter !== null) {
        res.setHeader('Retry-After', String(retryAfter));
        return res.status(429).json({ isAdmin: false, error: 'Too many failed authentication attempts; try again later' });
      }
      const auth = authenticateAdmin(req);
      if (!auth.isAdmin) recordFailure(ip);
      return res.json({ isAdmin: auth.isAdmin });
    }
    return res.json({ isAdmin: authenticateAdmin(req).isAdmin });
  });
  app.post('/api/admin/logout', (req, res) => {
    const origin = req.header('origin');
    if (origin && !isOriginAllowed(origin, req)) {
      return res.status(403).json({ ok: false, error: 'Cross-origin logout blocked' });
    }
    res.setHeader('Set-Cookie', buildClearSessionCookie(req));
    return res.json({ ok: true, isAdmin: false });
  });
  app.post('/api/admin/verify', (req, res) => {
    if (!adminToken) {
      return res.status(503).json({ ok: false, isAdmin: false, error: 'Admin mode is disabled (ADMIN_TOKEN is not configured)' });
    }
    const ip = getClientIp(req);
    const retryAfter = checkRateLimit(ip);
    if (retryAfter !== null) {
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({ ok: false, isAdmin: false, error: 'Too many failed admin login attempts; please try again later' });
    }
    const candidate = typeof req.body?.token === 'string' ? req.body.token.trim() : extractAdminTokenHeader(req);
    if (!tokenEquals(candidate, adminToken)) {
      recordFailure(ip);
      return res.status(401).json({ ok: false, isAdmin: false, error: 'Invalid admin passcode' });
    }
    rateBuckets.delete(ip);
    res.setHeader('Set-Cookie', buildSessionCookie(req));
    return res.json({ ok: true, isAdmin: true });
  });
  app.post('/api/analytics/event', (req, res) => {
    if (authenticateAdmin(req).isAdmin) {
      return res.status(200).json({ ok: true, ignored: true });
    }
    try {
      const event = validateAnalyticsEventPayload(req.body);
      const country = normalizeCountryCode(req.header('cf-ipcountry'));
      db.recordAnalyticsEvent(event, { country, nowMs: now() });
      return res.status(202).json({ ok: true });
    } catch (error) {
      if (error instanceof AnalyticsValidationError) {
        return res.status(error.status).json({ error: error.message });
      }
      throw error;
    }
  });
  app.get('/api/admin/stats', (req, res) => {
    if (!authenticateAdmin(req).isAdmin) {
      return res.status(403).json({ error: 'Only admin can view analytics statistics' });
    }
    try {
      const { range, tzOffset } = parseAdminStatsQuery(req.query.range, req.query.tzOffset);
      return res.json(db.getAdminStats(range, tzOffset, now()));
    } catch (error) {
      if (error instanceof AnalyticsValidationError) {
        return res.status(error.status).json({ error: error.message });
      }
      throw error;
    }
  });
  app.get('/api/leaderboard', (_req, res) => res.json(db.list()));
  app.get('/api/leaderboard/league-scripts', (req, res) => {
    const auth = authenticateAdmin(req);
    if (!auth.isAdmin) return res.status(403).json({ error: 'Only admin can run league tournaments' });
    const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : 100;
    if (!Number.isFinite(rawLimit) || rawLimit < 2) return res.status(400).json({ error: 'Invalid limit' });
    return res.json(db.listLeagueScripts(rawLimit));
  });
  app.post('/api/leaderboard/league-apply', (req, res) => {
    const auth = authenticateAdmin(req);
    if (!auth.isAdmin) return res.status(403).json({ error: 'Only admin can apply league rankings' });
    if (!checkAdminMutationCsrf(req, auth, res)) return;
    try {
      const rows = db.applyLeagueRanking(req.body ?? {});
      return res.json(rows);
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : 'Invalid league ranking payload' });
    }
  });
  app.get('/api/leaderboard/:rank/challenge-script', (req, res) => {
    const rank = Number(req.params.rank);
    if (!Number.isInteger(rank) || rank < 1 || rank > 100) return res.status(400).json({ error: 'Invalid rank' });
    const row = db.getChallengeScript(rank);
    if (!row) return res.status(404).json({ error: 'Leaderboard entry not found' });
    return res.json({ ...row, ...tokens.issue(rank, row.id) });
  });
  app.post('/api/leaderboard/reorder', (req, res) => {
    const auth = authenticateAdmin(req);
    if (!auth.isAdmin) return res.status(403).json({ error: 'Only admin can reorder leaderboard rankings' });
    if (!checkAdminMutationCsrf(req, auth, res)) return;
    try {
      const rows = db.reorder(Number(req.body?.fromRank), Number(req.body?.toRank));
      return res.json(rows);
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : 'Invalid reorder request' });
    }
  });
  app.delete('/api/leaderboard/:rank', (req, res) => {
    const auth = authenticateAdmin(req);
    if (!auth.isAdmin) return res.status(403).json({ error: 'Only admin can delete leaderboard entries' });
    if (!checkAdminMutationCsrf(req, auth, res)) return;
    const rank = Number(req.params.rank);
    if (!Number.isInteger(rank) || rank < 1 || rank > 100) return res.status(400).json({ error: 'Invalid rank' });
    const rawId = typeof req.query.id === 'string' ? req.query.id : (typeof req.body?.id === 'string' ? req.body.id : '');
    const expectedId = rawId.trim() || undefined;
    try {
      const rows = db.remove(rank, expectedId);
      return res.json(rows);
    } catch (error) {
      const status = (error as { status?: number })?.status ?? 400;
      return res.status(status).json({ error: error instanceof Error ? error.message : 'Invalid delete request' });
    }
  });
  app.post('/api/leaderboard/submit', (req, res) => {
    try {
      const auth = authenticateAdmin(req);
      if (!auth.isAdmin) {
        throw new SubmissionError('Only admin can replace leaderboard rankings; guests can run challenge tests only', 403);
      }
      if (!checkAdminMutationCsrf(req, auth, res)) return;
      const payload = (req.body ?? {}) as SubmitPayload;
      const ticket = tokens.peek(payload.challengeToken);
      if (!ticket) throw new SubmissionError('A valid, unused challengeToken is required (fetch the challenge script first)', 403);
      if (Number(payload.targetRank) !== ticket.rank) throw new SubmissionError('challengeToken does not match targetRank', 403);
      if (db.getChallengeScript(ticket.rank)?.id !== ticket.entryId) {
        tokens.consume(ticket);
        throw new SubmissionError('The challenged entry has changed since the challenge started; please challenge again', 409);
      }
      validateMatchStats(payload.matchStats, maxTicks);
      const rows = db.submit(payload);
      tokens.consume(ticket);
      return res.status(201).json(rows);
    } catch (error) {
      const status = error instanceof SubmissionError ? error.status : 400;
      return res.status(status).json({ error: error instanceof Error ? error.message : 'Invalid submission' });
    }
  });
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const errStatus = typeof (error as { status?: unknown })?.status === 'number'
      ? (error as { status: number }).status
      : typeof (error as { statusCode?: unknown })?.statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    if (errStatus >= 400 && errStatus < 500) {
      return res.status(errStatus).json({ error: error instanceof Error ? error.message : 'Bad request' });
    }
    console.error('[server error]', error instanceof Error ? error.message : String(error));
    return res.status(500).json({ error: 'Internal server error' });
  });
  return app;
}
