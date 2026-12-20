import { Hono } from 'hono';
import {
  MAX_LEADERBOARD_SIZE,
  parseSubmissionFields,
  validateMatchStats,
  type SubmissionCreateResponse,
  type SubmitPayload,
} from '@tankscript/shared';
import { hashFingerprint, isIdentityBlocked, resolveAnonIdentity } from '../lib/anon';
import { sha256Hex } from '../lib/crypto';
import {
  getExecutionContext,
  HttpError,
  jsonResponse,
  readBoundedJson,
  type WorkerAppRuntime,
  type WorkerHonoEnv,
} from '../lib/http';
import {
  findDuplicateLeaderboardRank,
  findExistingSlotRank,
  verifyChallengeTicket,
} from '../lib/leaderboardDb';
import { verifyTurnstile } from '../lib/turnstile';

export function createSubmissionsRoutes(runtime: WorkerAppRuntime): Hono<WorkerHonoEnv> {
  const router = new Hono<WorkerHonoEnv>();

  router.post('/api/submissions', async (c) => {
    const now = runtime.now();
    const ctx = getExecutionContext(c);
    const anon = await resolveAnonIdentity(c.req.raw, c.env);
    const cookieHeader = anon.setCookieHeader ? { 'set-cookie': anon.setCookieHeader } : undefined;
    const payload = await readBoundedJson<SubmitPayload>(c.req.raw);
    const fpHash = await hashFingerprint(payload.fingerprintHash, c.env);

    const identities: Array<[string, string]> = [['anon_id', anon.anonId]];
    if (anon.ipHash) identities.push(['ip_hash', anon.ipHash]);
    if (fpHash) identities.push(['fingerprint_hash', fpHash]);
    if (await isIdentityBlocked(c.env.DB, identities)) {
      return jsonResponse(c.req.raw, c.env, { error: '当前提交来源已被限制投稿' }, 403, cookieHeader);
    }

    const turnstileToken = String(payload.turnstileToken ?? payload['cf-turnstile-response'] ?? '').trim();
    const turnstileVerified = await verifyTurnstile(turnstileToken, c.req.raw, c.env);

    const rawChallengeToken = typeof payload.challengeToken === 'string' ? payload.challengeToken.trim() : '';
    if (!rawChallengeToken) {
      throw new HttpError('请先挑战天梯对手并获胜后再提交审核', 403);
    }

    const targetRank = Number(payload.targetRank);
    if (!Number.isInteger(targetRank) || targetRank < 1 || targetRank > MAX_LEADERBOARD_SIZE) {
      throw new HttpError('targetRank must be an integer between 1 and 100', 400);
    }

    const ticket = await verifyChallengeTicket(
      rawChallengeToken,
      targetRank,
      c.env,
      now,
      '挑战令牌已过期或无效，请重新挑战获胜后再提交',
    );

    const currentAtRank = await c.env.DB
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

    const existingPending = await c.env.DB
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
      c.env.DB
        .prepare(`SELECT COUNT(*) AS cnt FROM pending_submissions WHERE ${idWhere} AND updated_at >= ?`)
        .bind(...hourParams)
        .first<{ cnt: number }>(),
      c.env.DB
        .prepare(`SELECT COUNT(*) AS cnt FROM pending_submissions WHERE ${idWhere} AND created_at >= ?`)
        .bind(...dayParams)
        .first<{ cnt: number }>(),
    ]);

    if (Number(hourCount?.cnt ?? 0) >= 3) {
      return jsonResponse(
        c.req.raw,
        c.env,
        { error: '提交过于频繁：每小时最多提交 3 次，请稍后再试' },
        429,
        cookieHeader,
      );
    }
    if (!existingPending && Number(dayCount?.cnt ?? 0) >= 10) {
      return jsonResponse(
        c.req.raw,
        c.env,
        { error: '今日投稿次数已达上限（10 次/天），请明天再试' },
        429,
        cookieHeader,
      );
    }

    const codeHash = await sha256Hex(fields.scriptCode.trim());
    const dupPending = await c.env.DB
      .prepare("SELECT id FROM pending_submissions WHERE status = 'pending' AND code_hash = ? LIMIT 1")
      .bind(codeHash)
      .first<{ id: string }>();
    if (dupPending && dupPending.id !== existingPending?.id) {
      return jsonResponse(
        c.req.raw,
        c.env,
        { error: '完全相同的脚本代码已在审核队列中，请勿重复提交' },
        409,
        cookieHeader,
      );
    }

    const dupRank = await findDuplicateLeaderboardRank(c.env.DB, codeHash);
    if (dupRank !== null) {
      return jsonResponse(
        c.req.raw,
        c.env,
        { error: `相同脚本代码已在天梯第 ${dupRank} 名，无需重复提交` },
        409,
        cookieHeader,
      );
    }

    const existingSlotRank = await findExistingSlotRank(c.env.DB, fields.modelName, fields.thinkingEffort);
    const isoNow = new Date(now).toISOString();
    const userAgent = (c.req.raw.headers.get('user-agent') ?? '').slice(0, 240);
    const matchStatsJson = JSON.stringify(payload.matchStats);
    const consumeTokenStmt = c.env.DB
      .prepare('INSERT INTO challenge_tokens (token, rank, entry_id, expires_at) VALUES (?, ?, ?, ?)')
      .bind(ticket.id, ticket.rank, ticket.entryId, ticket.exp);

    if (existingPending) {
      try {
        await c.env.DB.batch([
          consumeTokenStmt,
          c.env.DB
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
      ctx.waitUntil(
        c.env.DB.prepare('DELETE FROM challenge_tokens WHERE expires_at <= ?').bind(now).run().catch(() => undefined),
      );
      const body: SubmissionCreateResponse = {
        ok: true,
        id: existingPending.id,
        updated: true,
        slotExists: existingSlotRank !== null,
        existingRank: existingSlotRank,
      };
      return jsonResponse(c.req.raw, c.env, body, 200, cookieHeader);
    }

    const subId = crypto.randomUUID();
    try {
      await c.env.DB.batch([
        consumeTokenStmt,
        c.env.DB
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
    ctx.waitUntil(
      c.env.DB.prepare('DELETE FROM challenge_tokens WHERE expires_at <= ?').bind(now).run().catch(() => undefined),
    );
    const body: SubmissionCreateResponse = {
      ok: true,
      id: subId,
      updated: false,
      slotExists: existingSlotRank !== null,
      existingRank: existingSlotRank,
    };
    return jsonResponse(c.req.raw, c.env, body, 201, cookieHeader);
  });

  return router;
}
