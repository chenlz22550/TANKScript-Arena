import { Hono } from 'hono';
import {
  MAX_LEADERBOARD_SIZE,
  parseSubmissionFields,
  slotKey,
  validateMatchStats,
  type ChallengeScriptResponse,
  type LeagueApplyPayload,
  type SlotHistoryResponse,
  type SubmitPayload,
} from '@tankscript/shared';
import type { D1PreparedStatement } from '../env.d.ts';
import { assertAdminMutationAllowed, authenticateAdmin } from '../lib/auth';
import { getSigningSecret, sha256Hex, signPayload } from '../lib/crypto';
import {
  getExecutionContext,
  HttpError,
  jsonResponse,
  readBoundedJson,
  type WorkerAppRuntime,
  type WorkerHonoEnv,
} from '../lib/http';
import {
  buildArchiveStatement,
  buildReplaceStatements,
  listAllRows,
  listEntries,
  mapChallengeScript,
  verifyChallengeTicket,
  type ChallengeTokenPayload,
  type LeaderboardRow,
  type ScriptHistoryRow,
} from '../lib/leaderboardDb';

export function createLeaderboardRoutes(runtime: WorkerAppRuntime): Hono<WorkerHonoEnv> {
  const router = new Hono<WorkerHonoEnv>();

  router.get('/api/leaderboard', async (c) => {
    return jsonResponse(c.req.raw, c.env, await listEntries(c.env.DB));
  });

  router.get('/api/leaderboard/league-scripts', async (c) => {
    const now = runtime.now();
    const auth = await authenticateAdmin(c.req.raw, c.env, now);
    if (!auth.isAdmin) {
      return jsonResponse(c.req.raw, c.env, { error: 'Only admin can run league tournaments' }, 403);
    }
    const rawLimitParam = c.req.query('limit') ?? null;
    const rawLimit = rawLimitParam !== null ? Number(rawLimitParam) : MAX_LEADERBOARD_SIZE;
    if (!Number.isFinite(rawLimit) || rawLimit < 2) {
      return jsonResponse(c.req.raw, c.env, { error: 'Invalid limit' }, 400);
    }
    const clamped = Math.max(1, Math.min(MAX_LEADERBOARD_SIZE, Math.floor(rawLimit)));
    const { results } = await c.env.DB
      .prepare(
        `SELECT rank, id, player_name, script_name, model_name, thinking_effort, generated_date,
                note, script_code, code_hash, wins, defenses, league_points, created_at, contributor_name, anon_id
         FROM leaderboard ORDER BY rank ASC LIMIT ?`,
      )
      .bind(clamped)
      .all<LeaderboardRow>();
    return jsonResponse(c.req.raw, c.env, results.map(mapChallengeScript));
  });

  router.post('/api/leaderboard/league-apply', async (c) => {
    const now = runtime.now();
    const auth = await authenticateAdmin(c.req.raw, c.env, now);
    if (!auth.isAdmin) {
      return jsonResponse(c.req.raw, c.env, { error: 'Only admin can apply league rankings' }, 403);
    }
    assertAdminMutationAllowed(c.req.raw, c.env, auth);

    const payload = await readBoundedJson<LeagueApplyPayload>(c.req.raw);
    const orderedIds = Array.isArray(payload?.orderedIds)
      ? payload.orderedIds.map((id) => String(id ?? '').trim()).filter(Boolean)
      : [];
    if (orderedIds.length < 2 || orderedIds.length > MAX_LEADERBOARD_SIZE) {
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

    const allRows = await listAllRows(c.env.DB);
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

    await c.env.DB.batch(buildReplaceStatements(c.env.DB, reordered));
    return jsonResponse(c.req.raw, c.env, await listEntries(c.env.DB));
  });

  router.post('/api/leaderboard/reorder', async (c) => {
    const now = runtime.now();
    const auth = await authenticateAdmin(c.req.raw, c.env, now);
    if (!auth.isAdmin) {
      return jsonResponse(c.req.raw, c.env, { error: 'Only admin can reorder leaderboard rankings' }, 403);
    }
    assertAdminMutationAllowed(c.req.raw, c.env, auth);

    const body = await readBoundedJson<{ fromRank?: unknown; toRank?: unknown }>(c.req.raw);
    const from = Number(body.fromRank);
    const to = Number(body.toRank);
    if (
      !Number.isInteger(from) ||
      !Number.isInteger(to) ||
      from < 1 ||
      from > MAX_LEADERBOARD_SIZE ||
      to < 1 ||
      to > MAX_LEADERBOARD_SIZE
    ) {
      throw new HttpError('fromRank and toRank must be integers between 1 and 100', 400);
    }
    const allRows = await listAllRows(c.env.DB);
    const fromIdx = allRows.findIndex((r) => r.rank === from);
    const toIdx = allRows.findIndex((r) => r.rank === to);
    if (fromIdx < 0 || toIdx < 0) {
      throw new HttpError('Both ranks must exist on the leaderboard', 400);
    }
    if (fromIdx !== toIdx) {
      const next = [...allRows];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      await c.env.DB.batch(buildReplaceStatements(c.env.DB, next));
    }
    return jsonResponse(c.req.raw, c.env, await listEntries(c.env.DB));
  });

  router.post('/api/leaderboard/submit', async (c) => {
    const now = runtime.now();
    const ctx = getExecutionContext(c);
    const auth = await authenticateAdmin(c.req.raw, c.env, now);
    if (!auth.isAdmin) {
      throw new HttpError(
        'Only admin can directly replace leaderboard rankings; guests should submit via /api/submissions',
        403,
      );
    }
    assertAdminMutationAllowed(c.req.raw, c.env, auth);

    const payload = await readBoundedJson<SubmitPayload>(c.req.raw);
    const rawToken = typeof payload.challengeToken === 'string' ? payload.challengeToken.trim() : '';
    const targetRank = Number(payload.targetRank);
    if (!Number.isInteger(targetRank) || targetRank < 1 || targetRank > MAX_LEADERBOARD_SIZE) {
      throw new HttpError('targetRank must be an integer between 1 and 100', 400);
    }

    const ticket = await verifyChallengeTicket(
      rawToken,
      targetRank,
      c.env,
      now,
      'A valid, unused challengeToken is required (fetch the challenge script first)',
    );

    const currentAtRank = await c.env.DB
      .prepare('SELECT id FROM leaderboard WHERE rank = ?')
      .bind(ticket.rank)
      .first<{ id: string }>();
    if (!currentAtRank || currentAtRank.id !== ticket.entryId) {
      throw new HttpError('The challenged entry has changed since the challenge started; please challenge again', 409);
    }

    validateMatchStats(payload.matchStats);
    const fields = parseSubmissionFields(payload);

    const allRows = await listAllRows(c.env.DB);
    if (targetRank > allRows.length + 1) {
      throw new HttpError(`targetRank cannot exceed ${allRows.length + 1}`, 400);
    }

    const isoNow = new Date(now).toISOString();
    const newId = crypto.randomUUID();
    const codeHash = await sha256Hex(fields.scriptCode.trim());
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
      code_hash: codeHash,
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
        (r) =>
          slotKey(r.model_name || r.player_name, r.thinking_effort || '') ===
          slotKey(fields.modelName, fields.thinkingEffort),
      );
      if (existingIdx >= 0) {
        archiveStmts.push(buildArchiveStatement(c.env.DB, nextRows[existingIdx], isoNow, newId));
        nextRows.splice(existingIdx, 1);
      }
    }
    nextRows.splice(Math.max(0, Math.min(nextRows.length, targetRank - 1)), 0, newRow);

    const stmts = [
      c.env.DB
        .prepare('INSERT INTO challenge_tokens (token, rank, entry_id, expires_at) VALUES (?, ?, ?, ?)')
        .bind(ticket.id, ticket.rank, ticket.entryId, ticket.exp),
      ...archiveStmts,
      ...buildReplaceStatements(c.env.DB, nextRows.slice(0, MAX_LEADERBOARD_SIZE)),
    ];
    try {
      await c.env.DB.batch(stmts);
    } catch (err) {
      if (/UNIQUE constraint failed.*challenge_tokens/i.test(err instanceof Error ? err.message : '')) {
        throw new HttpError('A valid, unused challengeToken is required (fetch the challenge script first)', 403);
      }
      throw err;
    }
    ctx.waitUntil(
      c.env.DB.prepare('DELETE FROM challenge_tokens WHERE expires_at <= ?').bind(now).run().catch(() => undefined),
    );
    return jsonResponse(c.req.raw, c.env, await listEntries(c.env.DB), 201);
  });

  router.get('/api/leaderboard/:rank{[0-9]+}/history', async (c) => {
    const rank = Number(c.req.param('rank'));
    if (!Number.isInteger(rank) || rank < 1 || rank > MAX_LEADERBOARD_SIZE) {
      return jsonResponse(c.req.raw, c.env, { error: 'Invalid rank' }, 400);
    }
    const current = await c.env.DB
      .prepare(
        `SELECT rank, id, player_name, script_name, model_name, thinking_effort, contributor_name, generated_date, created_at
         FROM leaderboard WHERE rank = ?`,
      )
      .bind(rank)
      .first<LeaderboardRow>();
    if (!current) {
      return jsonResponse(c.req.raw, c.env, { error: 'Leaderboard entry not found' }, 404);
    }
    const mKey = (current.model_name || current.player_name).trim().toLowerCase();
    const eKey = (current.thinking_effort || '').trim().toLowerCase();
    const { results } = await c.env.DB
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

    const body: SlotHistoryResponse = {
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
    };
    return jsonResponse(c.req.raw, c.env, body);
  });

  router.get('/api/leaderboard/:rank{[0-9]+}/challenge-script', async (c) => {
    const now = runtime.now();
    const rank = Number(c.req.param('rank'));
    if (!Number.isInteger(rank) || rank < 1 || rank > MAX_LEADERBOARD_SIZE) {
      return jsonResponse(c.req.raw, c.env, { error: 'Invalid rank' }, 400);
    }
    const row = await c.env.DB
      .prepare(
        `SELECT rank, id, player_name, script_name, model_name, thinking_effort, generated_date,
                note, script_code, code_hash, wins, defenses, league_points, created_at, contributor_name, anon_id
         FROM leaderboard WHERE rank = ?`,
      )
      .bind(rank)
      .first<LeaderboardRow>();
    if (!row) {
      return jsonResponse(c.req.raw, c.env, { error: 'Leaderboard entry not found' }, 404);
    }
    // Pure read-only GET: issue a stateless HMAC-signed challenge token without writing to D1.
    const expiresAt = now + runtime.challengeTokenTtlMs;
    const secret = getSigningSecret(c.env);
    const challengeToken = secret
      ? await signPayload(
          { v: 1, id: crypto.randomUUID(), rank, entryId: row.id, exp: expiresAt } satisfies ChallengeTokenPayload,
          secret,
          'tankscript-challenge-v1',
        )
      : undefined;
    const body: ChallengeScriptResponse = {
      ...mapChallengeScript(row),
      ...(challengeToken ? { challengeToken, expiresAt } : {}),
    };
    return jsonResponse(c.req.raw, c.env, body);
  });

  router.delete('/api/leaderboard/:rank{[0-9]+}', async (c) => {
    const now = runtime.now();
    const auth = await authenticateAdmin(c.req.raw, c.env, now);
    if (!auth.isAdmin) {
      return jsonResponse(c.req.raw, c.env, { error: 'Only admin can delete leaderboard entries' }, 403);
    }
    assertAdminMutationAllowed(c.req.raw, c.env, auth);

    const rank = Number(c.req.param('rank'));
    if (!Number.isInteger(rank) || rank < 1 || rank > MAX_LEADERBOARD_SIZE) {
      return jsonResponse(c.req.raw, c.env, { error: 'Invalid rank' }, 400);
    }
    let expectedId = (c.req.query('id') ?? '').trim() || undefined;
    if (!expectedId && c.req.raw.headers.get('content-type')?.includes('application/json')) {
      const body = await readBoundedJson<{ id?: unknown }>(c.req.raw);
      if (typeof body.id === 'string' && body.id.trim()) expectedId = body.id.trim();
    }

    const allRows = await listAllRows(c.env.DB);
    const idx = allRows.findIndex((r) => r.rank === rank);
    if (idx < 0) {
      return jsonResponse(c.req.raw, c.env, { error: 'Leaderboard entry not found' }, 404);
    }
    if (expectedId && allRows[idx].id !== expectedId) {
      return jsonResponse(c.req.raw, c.env, { error: 'Leaderboard entry changed; please refresh and try again' }, 409);
    }
    const nextRows = [...allRows];
    nextRows.splice(idx, 1);
    await c.env.DB.batch(buildReplaceStatements(c.env.DB, nextRows));
    return jsonResponse(c.req.raw, c.env, await listEntries(c.env.DB));
  });

  return router;
}
