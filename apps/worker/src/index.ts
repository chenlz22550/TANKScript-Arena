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
  wins: number;
  defenses: number;
  leaguePoints: number | null;
  createdAt: string;
}

interface ChallengeScript extends LeaderboardEntry {
  scriptCode: string;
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
  playerName: string;
  scriptName: string;
  modelName?: string;
  thinkingEffort?: string;
  generatedDate?: string;
  note?: string;
  scriptCode: string;
  challengeToken?: string;
  matchStats?: MatchStatsPayload;
}

interface LeagueApplyPayload {
  orderedIds: string[];
  leaguePoints?: Record<string, number>;
  statsDelta?: Array<{ id: string; winsDelta?: number; defensesDelta?: number }>;
}

const MAX_MATCH_TICKS = 3000;
const CHALLENGE_TOKEN_TTL_MS = 30 * 60 * 1000;
const MAX_JSON_BYTES = 256 * 1024;
const CORS_HEADERS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization, x-admin-token',
};

class HttpError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

function mapEntry(row: LeaderboardRow): LeaderboardEntry {
  return {
    rank: row.rank,
    id: row.id,
    playerName: row.player_name,
    scriptName: row.script_name,
    modelName: row.model_name ?? '',
    thinkingEffort: row.thinking_effort ?? '',
    generatedDate: row.generated_date ?? '',
    note: row.note ?? '',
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

async function constantTimeTokenEquals(provided: string, expected: string): Promise<boolean> {
  if (!provided || !expected) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

function extractAdminToken(request: Request): string {
  const header = request.headers.get('x-admin-token');
  if (header && header.trim()) return header.trim();
  const auth = request.headers.get('authorization');
  if (auth && auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return '';
}

async function isAdminRequest(request: Request, env: Env): Promise<boolean> {
  const expected = (env.ADMIN_TOKEN ?? '').trim();
  if (!expected) return false;
  const provided = extractAdminToken(request);
  return constantTimeTokenEquals(provided, expected);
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

async function listAllRows(db: D1Database): Promise<LeaderboardRow[]> {
  const { results } = await db
    .prepare(
      `SELECT rank, id, player_name, script_name, model_name, thinking_effort, generated_date,
              note, script_code, wins, defenses, league_points, created_at
       FROM leaderboard ORDER BY rank ASC`,
    )
    .all<LeaderboardRow>();
  return results;
}

async function listEntries(db: D1Database): Promise<LeaderboardEntry[]> {
  const { results } = await db
    .prepare(
      `SELECT rank, id, player_name, script_name, model_name, thinking_effort, generated_date,
              note, wins, defenses, league_points, created_at
       FROM leaderboard ORDER BY rank ASC`,
    )
    .all<LeaderboardRow>();
  return results.map(mapEntry);
}

function buildReplaceStatements(db: D1Database, rows: LeaderboardRow[]): D1PreparedStatement[] {
  const insertSql = `
    INSERT INTO leaderboard (
      rank, id, player_name, script_name, model_name, thinking_effort,
      generated_date, note, script_code, wins, defenses, league_points, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      ),
    );
  }
  return stmts;
}

async function handleApi(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (method === 'GET' && path === '/api/health') {
    return jsonResponse({ ok: true });
  }

  if (method === 'GET' && path === '/api/admin/status') {
    return jsonResponse({ isAdmin: await isAdminRequest(request, env) });
  }

  if (method === 'POST' && path === '/api/admin/verify') {
    const expected = (env.ADMIN_TOKEN ?? '').trim();
    if (!expected) {
      return jsonResponse({ ok: false, isAdmin: false, error: 'Admin mode is disabled (ADMIN_TOKEN is not configured)' }, 503);
    }
    const body = await readBoundedJson<{ token?: unknown }>(request);
    const candidate = typeof body?.token === 'string' ? body.token.trim() : extractAdminToken(request);
    if (!(await constantTimeTokenEquals(candidate, expected))) {
      return jsonResponse({ ok: false, isAdmin: false, error: 'Invalid admin passcode' }, 401);
    }
    return jsonResponse({ ok: true, isAdmin: true });
  }

  if (method === 'POST' && path === '/api/analytics/event') {
    if (await isAdminRequest(request, env)) {
      return jsonResponse({ ok: true, ignored: true }, 200);
    }
    const rawBody = await readBoundedJson<unknown>(request);
    const country = extractCountryFromRequest(request as WorkerRequest);
    const event = validateAnalyticsEventPayload(rawBody, country);
    await recordAnalyticsEvent(env.DB, ctx, event);
    return jsonResponse({ ok: true }, 202);
  }

  if (method === 'GET' && path === '/api/admin/stats') {
    if (!(await isAdminRequest(request, env))) {
      return jsonResponse({ error: 'Only admin can view site analytics' }, 403);
    }
    const range = parseStatsRange(url.searchParams.get('range'));
    const tzOffset = parseTzOffsetMinutes(url.searchParams.get('tzOffset'));
    const stats = await getAdminStats(env.DB, range, tzOffset);
    return jsonResponse(stats, 200);
  }

  if (method === 'GET' && path === '/api/leaderboard') {
    return jsonResponse(await listEntries(env.DB));
  }

  if (method === 'GET' && path === '/api/leaderboard/league-scripts') {
    if (!(await isAdminRequest(request, env))) {
      return jsonResponse({ error: 'Only admin can run league tournaments' }, 403);
    }
    const rawLimitParam = url.searchParams.get('limit');
    const rawLimit = rawLimitParam !== null ? Number(rawLimitParam) : 100;
    if (!Number.isFinite(rawLimit) || rawLimit < 2) {
      return jsonResponse({ error: 'Invalid limit' }, 400);
    }
    const clamped = Math.max(1, Math.min(100, Math.floor(rawLimit)));
    const { results } = await env.DB
      .prepare(
        `SELECT rank, id, player_name, script_name, model_name, thinking_effort, generated_date,
                note, script_code, wins, defenses, league_points, created_at
         FROM leaderboard ORDER BY rank ASC LIMIT ?`,
      )
      .bind(clamped)
      .all<LeaderboardRow>();
    return jsonResponse(results.map(mapChallengeScript));
  }

  if (method === 'POST' && path === '/api/leaderboard/league-apply') {
    if (!(await isAdminRequest(request, env))) {
      return jsonResponse({ error: 'Only admin can apply league rankings' }, 403);
    }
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
    return jsonResponse(await listEntries(env.DB));
  }

  if (method === 'POST' && path === '/api/leaderboard/reorder') {
    if (!(await isAdminRequest(request, env))) {
      return jsonResponse({ error: 'Only admin can reorder leaderboard rankings' }, 403);
    }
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
    return jsonResponse(await listEntries(env.DB));
  }

  if (method === 'POST' && path === '/api/leaderboard/submit') {
    if (!(await isAdminRequest(request, env))) {
      throw new HttpError('Only admin can replace leaderboard rankings; guests can run challenge tests only', 403);
    }
    const payload = await readBoundedJson<SubmitPayload>(request);
    const token = typeof payload.challengeToken === 'string' ? payload.challengeToken.trim() : '';
    if (!token) {
      throw new HttpError('A valid, unused challengeToken is required (fetch the challenge script first)', 403);
    }

    const now = Date.now();
    const ticket = await env.DB
      .prepare('SELECT token, rank, entry_id, expires_at FROM challenge_tokens WHERE token = ?')
      .bind(token)
      .first<{ token: string; rank: number; entry_id: string; expires_at: number }>();

    if (!ticket || ticket.expires_at <= now) {
      if (ticket) {
        ctx.waitUntil(env.DB.prepare('DELETE FROM challenge_tokens WHERE token = ?').bind(token).run());
      }
      throw new HttpError('A valid, unused challengeToken is required (fetch the challenge script first)', 403);
    }

    const targetRank = Number(payload.targetRank);
    if (!Number.isInteger(targetRank) || targetRank < 1 || targetRank > 100) {
      throw new HttpError('targetRank must be an integer between 1 and 100', 400);
    }
    if (targetRank !== ticket.rank) {
      throw new HttpError('challengeToken does not match targetRank', 403);
    }

    const currentAtRank = await env.DB
      .prepare('SELECT id FROM leaderboard WHERE rank = ?')
      .bind(ticket.rank)
      .first<{ id: string }>();
    if (!currentAtRank || currentAtRank.id !== ticket.entry_id) {
      await env.DB.prepare('DELETE FROM challenge_tokens WHERE token = ?').bind(token).run();
      throw new HttpError('The challenged entry has changed since the challenge started; please challenge again', 409);
    }

    validateMatchStats(payload.matchStats);

    const playerName = String(payload.playerName ?? '').trim();
    const scriptName = String(payload.scriptName ?? '').trim();
    const note = String(payload.note ?? '').trim();
    const scriptCode = String(payload.scriptCode ?? '');
    const head = scriptCode.slice(0, 2000);
    const headerModel = head.match(/(?:^|\n)\s*(?:\/\/|\/\*+|\*)\s*@model\b\s*[:：=]?\s*([^\n*]+)/i)?.[1]?.trim() ?? '';
    const headerEffort = head.match(/(?:^|\n)\s*(?:\/\/|\/\*+|\*)\s*@(?:effort|thinking(?:[-_]?effort)?)\b\s*[:：=]?\s*([^\n*]+)/i)?.[1]?.trim() ?? '';
    const headerDate = head.match(/(?:^|\n)\s*(?:\/\/|\/\*+|\*)\s*@(?:date|generated(?:[-_]?at)?)\b\s*[:：=]?\s*([^\n*]+)/i)?.[1]?.trim() ?? '';
    const modelName = String(payload.modelName ?? headerModel).trim().slice(0, 40);
    const thinkingEffort = String(payload.thinkingEffort ?? headerEffort).trim().slice(0, 24);
    const generatedDate = String(payload.generatedDate ?? headerDate).trim().slice(0, 24);

    if (!playerName || playerName.length > 40) throw new HttpError('playerName is required and must be at most 40 characters', 400);
    if (!scriptName || scriptName.length > 80) throw new HttpError('scriptName is required and must be at most 80 characters', 400);
    if (scriptCode.trim().length === 0) throw new HttpError('scriptCode is required', 400);
    if (new TextEncoder().encode(scriptCode).byteLength > 200 * 1024) throw new HttpError('scriptCode exceeds 200KB', 400);
    if (note.length > 240) throw new HttpError('note must be at most 240 characters', 400);

    const allRows = await listAllRows(env.DB);
    if (targetRank > allRows.length + 1) {
      throw new HttpError(`targetRank cannot exceed ${allRows.length + 1}`, 400);
    }

    const newRow: LeaderboardRow = {
      rank: targetRank,
      id: crypto.randomUUID(),
      player_name: playerName,
      script_name: scriptName,
      model_name: modelName,
      thinking_effort: thinkingEffort,
      generated_date: generatedDate,
      note,
      script_code: scriptCode,
      wins: 0,
      defenses: 0,
      league_points: null,
      created_at: new Date().toISOString(),
    };

    const nextRows = [...allRows];
    nextRows.splice(targetRank - 1, 0, newRow);
    const stmts = [
      ...buildReplaceStatements(env.DB, nextRows.slice(0, 100)),
      env.DB.prepare('DELETE FROM challenge_tokens WHERE token = ?').bind(token),
    ];
    await env.DB.batch(stmts);
    return jsonResponse(await listEntries(env.DB), 201);
  }

  const challengeMatch = path.match(/^\/api\/leaderboard\/(\d+)\/challenge-script$/);
  if (method === 'GET' && challengeMatch) {
    const rank = Number(challengeMatch[1]);
    if (!Number.isInteger(rank) || rank < 1 || rank > 100) {
      return jsonResponse({ error: 'Invalid rank' }, 400);
    }
    const row = await env.DB
      .prepare(
        `SELECT rank, id, player_name, script_name, model_name, thinking_effort, generated_date,
                note, script_code, wins, defenses, league_points, created_at
         FROM leaderboard WHERE rank = ?`,
      )
      .bind(rank)
      .first<LeaderboardRow>();
    if (!row) {
      return jsonResponse({ error: 'Leaderboard entry not found' }, 404);
    }
    const now = Date.now();
    const challengeToken = crypto.randomUUID();
    const expiresAt = now + CHALLENGE_TOKEN_TTL_MS;
    await env.DB
      .prepare('INSERT INTO challenge_tokens (token, rank, entry_id, expires_at) VALUES (?, ?, ?, ?)')
      .bind(challengeToken, rank, row.id, expiresAt)
      .run();
    ctx.waitUntil(env.DB.prepare('DELETE FROM challenge_tokens WHERE expires_at <= ?').bind(now).run());
    return jsonResponse({ ...mapChallengeScript(row), challengeToken, expiresAt });
  }

  const deleteMatch = path.match(/^\/api\/leaderboard\/(\d+)$/);
  if (method === 'DELETE' && deleteMatch) {
    if (!(await isAdminRequest(request, env))) {
      return jsonResponse({ error: 'Only admin can delete leaderboard entries' }, 403);
    }
    const rank = Number(deleteMatch[1]);
    if (!Number.isInteger(rank) || rank < 1 || rank > 100) {
      return jsonResponse({ error: 'Invalid rank' }, 400);
    }
    let expectedId = (url.searchParams.get('id') ?? '').trim() || undefined;
    if (!expectedId && request.headers.get('content-type')?.includes('application/json')) {
      const body = await readBoundedJson<{ id?: unknown }>(request);
      if (typeof body.id === 'string' && body.id.trim()) expectedId = body.id.trim();
    }

    const allRows = await listAllRows(env.DB);
    const idx = allRows.findIndex((r) => r.rank === rank);
    if (idx < 0) {
      return jsonResponse({ error: 'Leaderboard entry not found' }, 404);
    }
    if (expectedId && allRows[idx].id !== expectedId) {
      return jsonResponse({ error: 'Leaderboard entry changed; please refresh and try again' }, 409);
    }
    const nextRows = [...allRows];
    nextRows.splice(idx, 1);
    await env.DB.batch(buildReplaceStatements(env.DB, nextRows));
    return jsonResponse(await listEntries(env.DB));
  }

  return jsonResponse({ error: 'Not found' }, 404);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, ctx);
      } catch (error) {
        if (error instanceof HttpError) {
          return jsonResponse({ error: error.message }, error.status);
        }
        if (error instanceof AnalyticsValidationError) {
          return jsonResponse({ error: error.message }, 400);
        }
        const message = error instanceof Error ? error.message : 'Internal server error';
        console.error(JSON.stringify({ level: 'error', path: url.pathname, method: request.method, error: message }));
        return jsonResponse({ error: 'Internal server error' }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  },
};
