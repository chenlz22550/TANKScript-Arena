import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import { randomUUID, timingSafeEqual } from 'node:crypto';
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
  /** Injectable clock for tests. */
  now?: () => number;
  /** Upper bound of a valid match length in ticks. */
  maxMatchTicks?: number;
  /** Admin passcode required to replace or reorder leaderboard entries. */
  adminToken?: string;
}

function tokenEquals(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function extractAdminToken(req: Request): string {
  const header = req.header('x-admin-token');
  if (typeof header === 'string' && header.trim()) return header.trim();
  const auth = req.header('authorization');
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return '';
}

interface ChallengeTicket { rank: number; entryId: string; expiresAt: number }

/** In-memory registry of one-time challenge tokens issued with a challenge script. */
export class ChallengeTokenStore {
  private readonly tickets = new Map<string, ChallengeTicket>();
  constructor(private readonly ttlMs: number, private readonly now: () => number) {}

  issue(rank: number, entryId: string): { challengeToken: string; expiresAt: number } {
    this.prune();
    const challengeToken = randomUUID();
    const expiresAt = this.now() + this.ttlMs;
    this.tickets.set(challengeToken, { rank, entryId, expiresAt });
    return { challengeToken, expiresAt };
  }

  /** Returns the ticket when the token is known and unexpired (does not consume it). */
  peek(token: unknown): ChallengeTicket | undefined {
    if (typeof token !== 'string') return undefined;
    const ticket = this.tickets.get(token);
    if (!ticket) return undefined;
    if (ticket.expiresAt <= this.now()) { this.tickets.delete(token); return undefined; }
    return ticket;
  }

  consume(token: string) { this.tickets.delete(token); }

  get size() { this.prune(); return this.tickets.size; }

  private prune() {
    const now = this.now();
    for (const [token, ticket] of this.tickets) if (ticket.expiresAt <= now) this.tickets.delete(token);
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
  const tokens = new ChallengeTokenStore(options.challengeTokenTtlMs ?? 30 * 60 * 1000, now);
  const maxTicks = options.maxMatchTicks ?? 3000;
  const adminToken = (options.adminToken ?? process.env.ADMIN_TOKEN ?? '').trim();
  const isAdminRequest = (req: Request) => Boolean(adminToken) && tokenEquals(extractAdminToken(req), adminToken);
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '256kb' }));

  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/admin/status', (req, res) => res.json({ isAdmin: isAdminRequest(req) }));
  app.post('/api/admin/verify', (req, res) => {
    if (!adminToken) {
      return res.status(503).json({ ok: false, isAdmin: false, error: 'Admin mode is disabled (ADMIN_TOKEN is not configured)' });
    }
    const candidate = typeof req.body?.token === 'string' ? req.body.token.trim() : extractAdminToken(req);
    if (!tokenEquals(candidate, adminToken)) {
      return res.status(401).json({ ok: false, isAdmin: false, error: 'Invalid admin passcode' });
    }
    return res.json({ ok: true, isAdmin: true });
  });
  app.post('/api/analytics/event', (req, res) => {
    if (isAdminRequest(req)) {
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
    if (!isAdminRequest(req)) {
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
    if (!isAdminRequest(req)) return res.status(403).json({ error: 'Only admin can run league tournaments' });
    const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : 100;
    if (!Number.isFinite(rawLimit) || rawLimit < 2) return res.status(400).json({ error: 'Invalid limit' });
    return res.json(db.listLeagueScripts(rawLimit));
  });
  app.post('/api/leaderboard/league-apply', (req, res) => {
    if (!isAdminRequest(req)) return res.status(403).json({ error: 'Only admin can apply league rankings' });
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
    if (!isAdminRequest(req)) return res.status(403).json({ error: 'Only admin can reorder leaderboard rankings' });
    try {
      const rows = db.reorder(Number(req.body?.fromRank), Number(req.body?.toRank));
      return res.json(rows);
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : 'Invalid reorder request' });
    }
  });
  app.delete('/api/leaderboard/:rank', (req, res) => {
    if (!isAdminRequest(req)) return res.status(403).json({ error: 'Only admin can delete leaderboard entries' });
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
      if (!isAdminRequest(req)) {
        throw new SubmissionError('Only admin can replace leaderboard rankings; guests can run challenge tests only', 403);
      }
      const payload = (req.body ?? {}) as SubmitPayload;
      const ticket = tokens.peek(payload.challengeToken);
      if (!ticket) throw new SubmissionError('A valid, unused challengeToken is required (fetch the challenge script first)', 403);
      if (Number(payload.targetRank) !== ticket.rank) throw new SubmissionError('challengeToken does not match targetRank', 403);
      if (db.getChallengeScript(ticket.rank)?.id !== ticket.entryId) {
        tokens.consume(payload.challengeToken as string);
        throw new SubmissionError('The challenged entry has changed since the challenge started; please challenge again', 409);
      }
      validateMatchStats(payload.matchStats, maxTicks);
      const rows = db.submit(payload);
      tokens.consume(payload.challengeToken as string);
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
    const status = errStatus >= 400 && errStatus < 600 ? errStatus : 500;
    return res.status(status).json({ error: error instanceof Error ? error.message : 'Internal server error' });
  });
  return app;
}
