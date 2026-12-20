import { Hono } from 'hono';
import {
  MAX_LEADERBOARD_SIZE,
  slotKey,
  type AdminStatusResponse,
  type MatchStatsPayload,
  type PendingSubmissionItem,
  type ScriptHistoryEntry,
} from '@tankscript/shared';
import type { D1PreparedStatement } from '../env.d.ts';
import {
  assertAdminMutationAllowed,
  authenticateAdmin,
  buildAdminSessionSetCookie,
  buildClearAdminSessionCookie,
  checkAdminRateLimit,
  clearAdminFailure,
  extractAdminTokenHeader,
  getClientIpHash,
  recordAdminFailure,
} from '../lib/auth';
import { constantTimeTokenEquals, sha256Hex } from '../lib/crypto';
import {
  getExecutionContext,
  isOriginAllowed,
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
  type LeaderboardRow,
  type PendingSubmissionRow,
  type ScriptHistoryRow,
} from '../lib/leaderboardDb';

export function createAdminRoutes(runtime: WorkerAppRuntime): Hono<WorkerHonoEnv> {
  const router = new Hono<WorkerHonoEnv>();

  router.get('/api/admin/status', async (c) => {
    const now = runtime.now();
    const ctx = getExecutionContext(c);
    const headerToken = extractAdminTokenHeader(c.req.raw);
    if (headerToken) {
      const ipHash = await getClientIpHash(c.req.raw);
      const retryAfter = await checkAdminRateLimit(ipHash, c.env.DB, now, runtime.adminRateLimit);
      if (retryAfter !== null) {
        const body: AdminStatusResponse = {
          isAdmin: false,
          pendingCount: 0,
          error: 'Too many failed authentication attempts; try again later',
        };
        return jsonResponse(c.req.raw, c.env, body, 429, { 'retry-after': String(retryAfter) });
      }
      const auth = await authenticateAdmin(c.req.raw, c.env, now);
      if (!auth.isAdmin) {
        await recordAdminFailure(ipHash, c.env.DB, ctx, now, runtime.adminRateLimit);
        return jsonResponse(c.req.raw, c.env, { isAdmin: false, pendingCount: 0 } satisfies AdminStatusResponse);
      }
      const pending = await c.env.DB
        .prepare("SELECT COUNT(*) AS cnt FROM pending_submissions WHERE status = 'pending'")
        .first<{ cnt: number }>()
        .catch(() => null);
      return jsonResponse(c.req.raw, c.env, {
        isAdmin: true,
        pendingCount: Number(pending?.cnt ?? 0),
      } satisfies AdminStatusResponse);
    }

    const auth = await authenticateAdmin(c.req.raw, c.env, now);
    let pendingCount = 0;
    if (auth.isAdmin) {
      const pending = await c.env.DB
        .prepare("SELECT COUNT(*) AS cnt FROM pending_submissions WHERE status = 'pending'")
        .first<{ cnt: number }>()
        .catch(() => null);
      pendingCount = Number(pending?.cnt ?? 0);
    }
    return jsonResponse(c.req.raw, c.env, {
      isAdmin: auth.isAdmin,
      pendingCount,
    } satisfies AdminStatusResponse);
  });

  router.post('/api/admin/logout', (c) => {
    const url = new URL(c.req.raw.url);
    const origin = c.req.raw.headers.get('origin');
    if (origin && !isOriginAllowed(origin, url, c.env)) {
      return jsonResponse(c.req.raw, c.env, { ok: false, error: 'Cross-origin logout blocked' }, 403);
    }
    return jsonResponse(
      c.req.raw,
      c.env,
      { ok: true, isAdmin: false, pendingCount: 0 } satisfies AdminStatusResponse,
      200,
      { 'set-cookie': buildClearAdminSessionCookie(c.req.raw) },
    );
  });

  router.post('/api/admin/verify', async (c) => {
    const now = runtime.now();
    const ctx = getExecutionContext(c);
    const expected = (c.env.ADMIN_TOKEN ?? '').trim();
    if (!expected) {
      return jsonResponse(
        c.req.raw,
        c.env,
        { ok: false, isAdmin: false, error: 'Admin mode is disabled (ADMIN_TOKEN is not configured)' },
        503,
      );
    }
    const ipHash = await getClientIpHash(c.req.raw);
    const retryAfter = await checkAdminRateLimit(ipHash, c.env.DB, now, runtime.adminRateLimit);
    if (retryAfter !== null) {
      return jsonResponse(
        c.req.raw,
        c.env,
        { ok: false, isAdmin: false, error: 'Too many failed admin login attempts; please try again later' },
        429,
        { 'retry-after': String(retryAfter) },
      );
    }
    const body = await readBoundedJson<{ token?: unknown }>(c.req.raw);
    const candidate = typeof body?.token === 'string' ? body.token.trim() : extractAdminTokenHeader(c.req.raw);
    if (!(await constantTimeTokenEquals(candidate, expected))) {
      await recordAdminFailure(ipHash, c.env.DB, ctx, now, runtime.adminRateLimit);
      return jsonResponse(c.req.raw, c.env, { ok: false, isAdmin: false, error: 'Invalid admin passcode' }, 401);
    }
    await clearAdminFailure(ipHash, c.env.DB, ctx, runtime.adminRateLimit);
    const pending = await c.env.DB
      .prepare("SELECT COUNT(*) AS cnt FROM pending_submissions WHERE status = 'pending'")
      .first<{ cnt: number }>()
      .catch(() => null);
    const setCookie = await buildAdminSessionSetCookie(c.req.raw, expected, now);
    return jsonResponse(
      c.req.raw,
      c.env,
      { ok: true, isAdmin: true, pendingCount: Number(pending?.cnt ?? 0) } satisfies AdminStatusResponse,
      200,
      { 'set-cookie': setCookie },
    );
  });

  router.get('/api/admin/submissions', async (c) => {
    const now = runtime.now();
    const auth = await authenticateAdmin(c.req.raw, c.env, now);
    if (!auth.isAdmin) return jsonResponse(c.req.raw, c.env, { error: 'Admin only' }, 403);
    const statusParam = (c.req.query('status') ?? 'pending').trim().toLowerCase();
    const stmt =
      statusParam === 'all'
        ? c.env.DB.prepare('SELECT * FROM pending_submissions ORDER BY updated_at DESC LIMIT 100')
        : c.env.DB
            .prepare('SELECT * FROM pending_submissions WHERE status = ? ORDER BY updated_at DESC LIMIT 100')
            .bind(['pending', 'approved', 'rejected'].includes(statusParam) ? statusParam : 'pending');
    const [{ results: subs }, allRows, { results: anonCounts }] = await Promise.all([
      stmt.all<PendingSubmissionRow>(),
      listAllRows(c.env.DB),
      c.env.DB
        .prepare('SELECT anon_id, COUNT(*) AS cnt FROM pending_submissions GROUP BY anon_id')
        .all<{ anon_id: string; cnt: number }>(),
    ]);
    const bySlot = new Map<string, LeaderboardRow>();
    const byRank = new Map<number, LeaderboardRow>();
    for (const row of allRows) {
      bySlot.set(slotKey(row.model_name || row.player_name, row.thinking_effort || ''), row);
      byRank.set(row.rank, row);
    }
    const countMap = new Map(anonCounts.map((item) => [item.anon_id, Number(item.cnt ?? 0)]));
    const items: PendingSubmissionItem[] = subs.map((sub) => {
      const existingSlot = bySlot.get(slotKey(sub.model_name, sub.thinking_effort));
      const targetEntry = byRank.get(sub.target_rank);
      let matchStats: MatchStatsPayload | null = null;
      try {
        matchStats = JSON.parse(sub.match_stats_json) as MatchStatsPayload;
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
    });
    return jsonResponse(c.req.raw, c.env, items);
  });

  router.post('/api/admin/submissions/:id/approve', async (c) => {
    const now = runtime.now();
    const auth = await authenticateAdmin(c.req.raw, c.env, now);
    if (!auth.isAdmin) return jsonResponse(c.req.raw, c.env, { error: 'Admin only' }, 403);
    assertAdminMutationAllowed(c.req.raw, c.env, auth);

    const subId = c.req.param('id');
    const body = await readBoundedJson<{ targetRank?: unknown; reviewNote?: unknown }>(c.req.raw);
    const sub = await c.env.DB
      .prepare('SELECT * FROM pending_submissions WHERE id = ?')
      .bind(subId)
      .first<PendingSubmissionRow>();
    if (!sub) return jsonResponse(c.req.raw, c.env, { error: 'Submission not found' }, 404);
    if (sub.status !== 'pending') return jsonResponse(c.req.raw, c.env, { error: `Submission already ${sub.status}` }, 409);

    const allRows = await listAllRows(c.env.DB);
    const rawTarget = body.targetRank !== undefined ? Number(body.targetRank) : sub.target_rank;
    const rank = Math.max(
      1,
      Math.min(allRows.length + 1, Math.min(MAX_LEADERBOARD_SIZE, Math.floor(Number.isFinite(rawTarget) ? rawTarget : sub.target_rank))),
    );
    const reviewNote = typeof body.reviewNote === 'string' ? body.reviewNote.trim().slice(0, 240) : '';
    const isoNow = new Date(now).toISOString();
    const targetKey = slotKey(sub.model_name, sub.thinking_effort);
    const existingIdx = allRows.findIndex(
      (r) => slotKey(r.model_name || r.player_name, r.thinking_effort || '') === targetKey,
    );
    const newId = crypto.randomUUID();
    const codeHash = sub.code_hash || (await sha256Hex(sub.script_code.trim()));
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
      code_hash: codeHash,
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
      archiveStmts.push(buildArchiveStatement(c.env.DB, old, isoNow, newId));
      nextRows.splice(existingIdx, 1);
      nextRows.splice(Math.max(0, Math.min(nextRows.length, rank - 1)), 0, newRow);
    } else {
      nextRows.splice(Math.max(0, Math.min(nextRows.length, rank - 1)), 0, newRow);
    }
    await c.env.DB.batch([
      ...archiveStmts,
      ...buildReplaceStatements(c.env.DB, nextRows.slice(0, MAX_LEADERBOARD_SIZE)),
      c.env.DB
        .prepare("UPDATE pending_submissions SET status = 'approved', review_note = ?, reviewed_at = ?, updated_at = ? WHERE id = ?")
        .bind(reviewNote, isoNow, isoNow, sub.id),
    ]);
    return jsonResponse(c.req.raw, c.env, { ok: true, archivedEntryId, leaderboard: await listEntries(c.env.DB) });
  });

  router.post('/api/admin/submissions/:id/reject', async (c) => {
    const now = runtime.now();
    const auth = await authenticateAdmin(c.req.raw, c.env, now);
    if (!auth.isAdmin) return jsonResponse(c.req.raw, c.env, { error: 'Admin only' }, 403);
    assertAdminMutationAllowed(c.req.raw, c.env, auth);

    const subId = c.req.param('id');
    const body = await readBoundedJson<{ reviewNote?: unknown; blockSource?: unknown }>(c.req.raw);
    const sub = await c.env.DB
      .prepare('SELECT * FROM pending_submissions WHERE id = ?')
      .bind(subId)
      .first<PendingSubmissionRow>();
    if (!sub) return jsonResponse(c.req.raw, c.env, { error: 'Submission not found' }, 404);
    const reviewNote = typeof body.reviewNote === 'string' ? body.reviewNote.trim().slice(0, 240) : '';
    const isoNow = new Date(now).toISOString();
    const stmts: D1PreparedStatement[] = [
      c.env.DB
        .prepare("UPDATE pending_submissions SET status = 'rejected', review_note = ?, reviewed_at = ?, updated_at = ? WHERE id = ?")
        .bind(reviewNote, isoNow, isoNow, sub.id),
    ];
    if (body.blockSource === true) {
      const toBlock: Array<[string, string]> = [['anon_id', sub.anon_id]];
      if (sub.ip_hash) toBlock.push(['ip_hash', sub.ip_hash]);
      if (sub.fingerprint_hash) toBlock.push(['fingerprint_hash', sub.fingerprint_hash]);
      for (const [kind, value] of toBlock) {
        stmts.push(
          c.env.DB
            .prepare('INSERT OR IGNORE INTO blocked_identities (id, kind, value, reason, created_at) VALUES (?, ?, ?, ?, ?)')
            .bind(crypto.randomUUID(), kind, value, reviewNote || `Blocked from submission ${sub.id}`, isoNow),
        );
      }
    }
    await c.env.DB.batch(stmts);
    return jsonResponse(c.req.raw, c.env, { ok: true });
  });

  router.get('/api/admin/history', async (c) => {
    const now = runtime.now();
    const auth = await authenticateAdmin(c.req.raw, c.env, now);
    if (!auth.isAdmin) return jsonResponse(c.req.raw, c.env, { error: 'Admin only' }, 403);
    const modelName = (c.req.query('modelName') ?? '').trim().toLowerCase();
    const thinkingEffort = (c.req.query('thinkingEffort') ?? '').trim().toLowerCase();
    const stmt = modelName
      ? c.env.DB
          .prepare(
            `SELECT * FROM script_history
             WHERE LOWER(TRIM(model_name)) = ? AND LOWER(TRIM(thinking_effort)) = ?
             ORDER BY archived_at DESC LIMIT 50`,
          )
          .bind(modelName, thinkingEffort)
      : c.env.DB.prepare('SELECT * FROM script_history ORDER BY archived_at DESC LIMIT 100');
    const { results } = await stmt.all<ScriptHistoryRow>();
    const items: ScriptHistoryEntry[] = results.map((h) => ({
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
    }));
    return jsonResponse(c.req.raw, c.env, items);
  });

  router.post('/api/admin/history/:id/restore', async (c) => {
    const now = runtime.now();
    const auth = await authenticateAdmin(c.req.raw, c.env, now);
    if (!auth.isAdmin) return jsonResponse(c.req.raw, c.env, { error: 'Admin only' }, 403);
    assertAdminMutationAllowed(c.req.raw, c.env, auth);

    const historyId = c.req.param('id');
    const record = await c.env.DB
      .prepare('SELECT * FROM script_history WHERE id = ?')
      .bind(historyId)
      .first<ScriptHistoryRow>();
    if (!record) return jsonResponse(c.req.raw, c.env, { error: 'History record not found' }, 404);
    const allRows = await listAllRows(c.env.DB);
    const key = slotKey(record.model_name, record.thinking_effort);
    const idx = allRows.findIndex(
      (r) => slotKey(r.model_name || r.player_name, r.thinking_effort || '') === key,
    );
    const isoNow = new Date(now).toISOString();
    const newId = crypto.randomUUID();
    const codeHash = await sha256Hex(record.script_code.trim());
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
      code_hash: codeHash,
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
      archiveStmts.push(buildArchiveStatement(c.env.DB, nextRows[idx], isoNow, newId));
      nextRows[idx] = restoredRow;
    } else {
      nextRows.splice(Math.max(0, Math.min(nextRows.length, restoredRow.rank - 1)), 0, restoredRow);
    }
    await c.env.DB.batch([
      ...archiveStmts,
      ...buildReplaceStatements(c.env.DB, nextRows.slice(0, MAX_LEADERBOARD_SIZE)),
    ]);
    return jsonResponse(c.req.raw, c.env, { ok: true, leaderboard: await listEntries(c.env.DB) });
  });

  return router;
}
