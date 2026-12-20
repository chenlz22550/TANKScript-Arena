import {
  MAX_LEADERBOARD_SIZE,
  slotKey,
  type ChallengeScript,
  type LeaderboardEntry,
  type PendingSubmissionStatus,
} from '@tankscript/shared';
import type { D1Database, D1PreparedStatement, Env } from '../env.d.ts';
import { getSigningSecret, sha256Hex, verifySignedPayload } from './crypto';
import { HttpError } from './http';

export const CHALLENGE_TOKEN_TTL_MS = 30 * 60 * 1000;

export interface LeaderboardRow {
  rank: number;
  id: string;
  player_name: string;
  script_name: string;
  model_name: string;
  thinking_effort: string;
  generated_date: string;
  note: string;
  script_code: string;
  code_hash: string;
  wins: number;
  defenses: number;
  league_points: number | null;
  created_at: string;
  contributor_name: string;
  anon_id: string;
}

export interface ScriptHistoryRow {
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

export interface PendingSubmissionRow {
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
  status: PendingSubmissionStatus;
  review_note: string;
  created_at: string;
  updated_at: string;
  reviewed_at: string | null;
}

export interface ChallengeTokenPayload {
  v: 1;
  id: string;
  rank: number;
  entryId: string;
  exp: number;
}

export function mapEntry(row: LeaderboardRow, historyCount = 0): LeaderboardEntry {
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

export function mapChallengeScript(row: LeaderboardRow): ChallengeScript {
  return {
    ...mapEntry(row),
    scriptCode: row.script_code,
  };
}

export async function listAllRows(db: D1Database): Promise<LeaderboardRow[]> {
  const { results } = await db
    .prepare(
      `SELECT rank, id, player_name, script_name, model_name, thinking_effort, generated_date,
              note, script_code, code_hash, wins, defenses, league_points, created_at, contributor_name, anon_id
       FROM leaderboard ORDER BY rank ASC`,
    )
    .all<LeaderboardRow>();
  return results;
}

export async function listEntries(db: D1Database): Promise<LeaderboardEntry[]> {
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

export function buildReplaceStatements(db: D1Database, rows: LeaderboardRow[]): D1PreparedStatement[] {
  const insertSql = `
    INSERT INTO leaderboard (
      rank, id, player_name, script_name, model_name, thinking_effort,
      generated_date, note, script_code, code_hash, wins, defenses, league_points, created_at,
      contributor_name, anon_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;
  const stmts: D1PreparedStatement[] = [db.prepare('DELETE FROM leaderboard')];
  const capped = rows.slice(0, MAX_LEADERBOARD_SIZE);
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
        row.code_hash ?? '',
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

export function buildArchiveStatement(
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

/**
 * O(1) duplicate script check using indexed `leaderboard.code_hash`.
 * If legacy rows with empty `code_hash` exist, lazily computes and backfills
 * their `code_hash` values so production databases transition with zero downtime.
 */
export async function findDuplicateLeaderboardRank(
  db: D1Database,
  codeHash: string,
): Promise<number | null> {
  const indexedHit = await db
    .prepare('SELECT rank FROM leaderboard WHERE code_hash = ? LIMIT 1')
    .bind(codeHash)
    .first<{ rank: number }>();
  if (indexedHit) {
    return indexedHit.rank;
  }

  const { results: legacyRows } = await db
    .prepare("SELECT rank, id, script_code FROM leaderboard WHERE code_hash = '' OR code_hash IS NULL ORDER BY rank ASC")
    .all<{ rank: number; id: string; script_code: string }>();
  if (legacyRows.length === 0) {
    return null;
  }

  let matchedRank: number | null = null;
  const backfillStmts: D1PreparedStatement[] = [];
  for (const row of legacyRows) {
    const computed = await sha256Hex(row.script_code.trim());
    backfillStmts.push(
      db.prepare('UPDATE leaderboard SET code_hash = ? WHERE id = ?').bind(computed, row.id),
    );
    if (matchedRank === null && computed === codeHash) {
      matchedRank = row.rank;
    }
  }

  if (backfillStmts.length > 0) {
    await db.batch(backfillStmts).catch(() => undefined);
  }
  return matchedRank;
}

/**
 * Finds the current leaderboard rank occupying a (modelName, thinkingEffort) slot
 * without loading `script_code` payloads.
 */
export async function findExistingSlotRank(
  db: D1Database,
  modelName: string,
  thinkingEffort: string,
): Promise<number | null> {
  const target = slotKey(modelName, thinkingEffort);
  const { results } = await db
    .prepare('SELECT rank, model_name, player_name, thinking_effort FROM leaderboard ORDER BY rank ASC')
    .all<{ rank: number; model_name: string; player_name: string; thinking_effort: string }>();
  const match = results.find(
    (row) => slotKey(row.model_name || row.player_name, row.thinking_effort || '') === target,
  );
  return match ? match.rank : null;
}

/** Verifies a stateless HMAC challenge token and ensures it has not yet been consumed. */
export async function verifyChallengeTicket(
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
