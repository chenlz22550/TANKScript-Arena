import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { AnalyticsStore, initAnalyticsSchema } from './analytics.js';
import { officialSeedScripts } from './seedScripts.js';
import type {
  AdminStatsResponse,
  AnalyticsRange,
  ChallengeScript,
  LeaderboardEntry,
  LeagueApplyPayload,
  NormalizedAnalyticsEvent,
  SubmitPayload,
} from './types.js';

export interface DatabaseOptions {
  filename?: string;
  seed?: boolean;
}

export class LeaderboardDatabase {
  readonly db: Database.Database;
  readonly analytics: AnalyticsStore;

  constructor(options: DatabaseOptions = {}) {
    this.db = new Database(options.filename ?? ':memory:');
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS leaderboard (
        rank INTEGER PRIMARY KEY CHECK (rank BETWEEN 1 AND 100),
        id TEXT NOT NULL UNIQUE,
        player_name TEXT NOT NULL,
        script_name TEXT NOT NULL,
        model_name TEXT NOT NULL DEFAULT '',
        thinking_effort TEXT NOT NULL DEFAULT '',
        generated_date TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        script_code TEXT NOT NULL,
        wins INTEGER NOT NULL DEFAULT 0,
        defenses INTEGER NOT NULL DEFAULT 0,
        league_points REAL DEFAULT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_leaderboard_rank ON leaderboard(rank);
    `);
    // Migrate existing local SQLite databases that predate the metadata columns.
    const cols = new Set((this.db.prepare(`PRAGMA table_info(leaderboard)`).all() as Array<{ name: string }>).map((c) => c.name));
    if (!cols.has('model_name')) this.db.exec(`ALTER TABLE leaderboard ADD COLUMN model_name TEXT NOT NULL DEFAULT ''`);
    if (!cols.has('thinking_effort')) this.db.exec(`ALTER TABLE leaderboard ADD COLUMN thinking_effort TEXT NOT NULL DEFAULT ''`);
    if (!cols.has('generated_date')) this.db.exec(`ALTER TABLE leaderboard ADD COLUMN generated_date TEXT NOT NULL DEFAULT ''`);
    if (!cols.has('league_points')) this.db.exec(`ALTER TABLE leaderboard ADD COLUMN league_points REAL DEFAULT NULL`);
    initAnalyticsSchema(this.db);
    this.analytics = new AnalyticsStore(this.db);
    if (options.seed !== false) this.seedIfEmpty();
  }

  recordAnalyticsEvent(event: NormalizedAnalyticsEvent, context: { country: string; nowMs?: number }): void {
    this.analytics.recordEvent(event, context);
  }

  getAdminStats(range: AnalyticsRange, tzOffset: number, nowMs?: number): AdminStatsResponse {
    return this.analytics.getAdminStats(range, tzOffset, nowMs);
  }

  pruneOldAnalyticsEvents(nowMs?: number): number {
    return this.analytics.pruneOldAnalyticsEvents(nowMs);
  }

  close() {
    this.db.close();
  }

  private seedIfEmpty() {
    const count = this.db.prepare('SELECT COUNT(*) AS count FROM leaderboard').get() as { count: number };
    if (count.count > 0) return;
    const insert = this.db.prepare(`
      INSERT INTO leaderboard (rank,id,player_name,script_name,model_name,thinking_effort,generated_date,note,script_code,wins,defenses,league_points,created_at)
      VALUES (@rank,@id,@playerName,@scriptName,@modelName,@thinkingEffort,@generatedDate,@note,@scriptCode,@wins,@defenses,@leaguePoints,@createdAt)
    `);
    const seed = this.db.transaction(() => {
      for (const row of officialSeedScripts) insert.run({ ...row, leaguePoints: row.leaguePoints ?? null });
    });
    seed();
  }

  list(): LeaderboardEntry[] {
    const rows = this.db.prepare(`
      SELECT rank, id, player_name AS playerName, script_name AS scriptName,
             model_name AS modelName, thinking_effort AS thinkingEffort,
             generated_date AS generatedDate, note, wins, defenses,
             league_points AS leaguePoints, created_at AS createdAt
      FROM leaderboard ORDER BY rank ASC
    `).all() as LeaderboardEntry[];
    return rows;
  }

  getChallengeScript(rank: number): ChallengeScript | undefined {
    const row = this.db.prepare(`
      SELECT rank, id, player_name AS playerName, script_name AS scriptName,
             model_name AS modelName, thinking_effort AS thinkingEffort,
             generated_date AS generatedDate, note, script_code AS scriptCode, wins, defenses,
             league_points AS leaguePoints, created_at AS createdAt
      FROM leaderboard WHERE rank = ?
    `).get(rank) as ChallengeScript | undefined;
    return row;
  }

  listLeagueScripts(limit = 100): ChallengeScript[] {
    const clamped = Math.max(1, Math.min(100, Math.floor(Number.isFinite(limit) ? limit : 100)));
    return this.db.prepare(`
      SELECT rank, id, player_name AS playerName, script_name AS scriptName,
             model_name AS modelName, thinking_effort AS thinkingEffort,
             generated_date AS generatedDate, note, script_code AS scriptCode, wins, defenses,
             league_points AS leaguePoints, created_at AS createdAt
      FROM leaderboard ORDER BY rank ASC LIMIT ?
    `).all(clamped) as ChallengeScript[];
  }

  applyLeagueRanking(payload: LeagueApplyPayload): LeaderboardEntry[] {
    const orderedIds = Array.isArray(payload?.orderedIds)
      ? payload.orderedIds.map((id) => String(id ?? '').trim()).filter(Boolean)
      : [];
    if (orderedIds.length < 2 || orderedIds.length > 100) {
      throw new Error('orderedIds must contain between 2 and 100 entry IDs');
    }
    const orderedSet = new Set(orderedIds);
    if (orderedSet.size !== orderedIds.length) {
      throw new Error('orderedIds must not contain duplicates');
    }

    const deltaMap = new Map<string, { wins: number; defenses: number }>();
    if (Array.isArray(payload.statsDelta)) {
      for (const item of payload.statsDelta) {
        if (!item || typeof item.id !== 'string') continue;
        const wins = Math.max(0, Math.floor(Number(item.winsDelta ?? 0) || 0));
        const defenses = Math.max(0, Math.floor(Number(item.defensesDelta ?? 0) || 0));
        deltaMap.set(item.id, { wins, defenses });
      }
    }

    const hasLeaguePoints = Boolean(payload?.leaguePoints && typeof payload.leaguePoints === 'object' && !Array.isArray(payload.leaguePoints));
    const leaguePointsMap = new Map<string, number>();
    if (hasLeaguePoints) {
      for (const [id, rawPts] of Object.entries(payload.leaguePoints!)) {
        const pts = Number(rawPts);
        if (!Number.isFinite(pts) || pts < 0) {
          throw new Error(`Invalid leaguePoints value for ${id}`);
        }
        leaguePointsMap.set(id, Math.round(pts * 10) / 10);
      }
    }

    const tx = this.db.transaction(() => {
      const allRows = this.db.prepare('SELECT * FROM leaderboard ORDER BY rank ASC').all() as Array<Record<string, unknown>>;
      const byId = new Map<string, Record<string, unknown>>();
      for (const row of allRows) byId.set(String(row.id), row);
      for (const id of orderedIds) {
        if (!byId.has(id)) throw new Error(`Unknown leaderboard entry id: ${id}`);
      }

      const reordered: Array<Record<string, unknown>> = [
        ...orderedIds.map((id) => byId.get(id)!),
        ...allRows.filter((row) => !orderedSet.has(String(row.id))),
      ];

      this.db.prepare('DELETE FROM leaderboard').run();
      const ins = this.db.prepare(`
        INSERT INTO leaderboard (rank,id,player_name,script_name,model_name,thinking_effort,generated_date,note,script_code,wins,defenses,league_points,created_at)
        VALUES (@rank,@id,@player_name,@script_name,@model_name,@thinking_effort,@generated_date,@note,@script_code,@wins,@defenses,@league_points,@created_at)
      `);
      reordered.forEach((row, index) => {
        const id = String(row.id);
        const delta = deltaMap.get(id);
        const leaguePoints = hasLeaguePoints
          ? (orderedSet.has(id) && leaguePointsMap.has(id) ? leaguePointsMap.get(id)! : null)
          : (row.league_points ?? null);
        ins.run({
          ...row,
          rank: index + 1,
          wins: Number(row.wins ?? 0) + (delta?.wins ?? 0),
          defenses: Number(row.defenses ?? 0) + (delta?.defenses ?? 0),
          league_points: leaguePoints,
        });
      });
    });
    tx();
    return this.list();
  }

  reorder(fromRank: number, toRank: number): LeaderboardEntry[] {
    const from = Number(fromRank);
    const to = Number(toRank);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || from > 100 || to < 1 || to > 100) {
      throw new Error('fromRank and toRank must be integers between 1 and 100');
    }
    if (from === to) return this.list();
    const fromRow = this.db.prepare('SELECT id FROM leaderboard WHERE rank = ?').get(from) as { id: string } | undefined;
    const toRow = this.db.prepare('SELECT id FROM leaderboard WHERE rank = ?').get(to) as { id: string } | undefined;
    if (!fromRow || !toRow) throw new Error('Both ranks must exist on the leaderboard');

    // Move `from` into `to` and shift the intervening entries cleanly inside one transaction.
    // Because rank has CHECK (rank BETWEEN 1 AND 100), we swap adjacent steps inside the transaction.
    const step = from > to ? -1 : 1;
    const tx = this.db.transaction(() => {
      for (let r = from; r !== to; r += step) {
        const next = r + step;
        const a = this.db.prepare('SELECT * FROM leaderboard WHERE rank = ?').get(r) as Record<string, unknown>;
        const b = this.db.prepare('SELECT * FROM leaderboard WHERE rank = ?').get(next) as Record<string, unknown>;
        if (!a || !b) continue;
        this.db.prepare('DELETE FROM leaderboard WHERE rank IN (?, ?)').run(r, next);
        const ins = this.db.prepare(`
          INSERT INTO leaderboard (rank,id,player_name,script_name,model_name,thinking_effort,generated_date,note,script_code,wins,defenses,league_points,created_at)
          VALUES (@rank,@id,@player_name,@script_name,@model_name,@thinking_effort,@generated_date,@note,@script_code,@wins,@defenses,@league_points,@created_at)
        `);
        ins.run({ ...a, rank: next, league_points: a.league_points ?? null });
        ins.run({ ...b, rank: r, league_points: b.league_points ?? null });
      }
    });
    tx();
    return this.list();
  }

  remove(rank: number, expectedId?: string): LeaderboardEntry[] {
    const targetRank = Number(rank);
    if (!Number.isInteger(targetRank) || targetRank < 1 || targetRank > 100) {
      throw new Error('rank must be an integer between 1 and 100');
    }
    const existing = this.db.prepare('SELECT id FROM leaderboard WHERE rank = ?').get(targetRank) as { id: string } | undefined;
    if (!existing) {
      const err = new Error('Leaderboard entry not found') as Error & { status?: number };
      err.status = 404;
      throw err;
    }
    if (expectedId && existing.id !== expectedId) {
      const err = new Error('Leaderboard entry changed; please refresh and try again') as Error & { status?: number };
      err.status = 409;
      throw err;
    }

    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM leaderboard WHERE rank = ?').run(targetRank);
      // Shift subsequent rows up in ascending order so primary key updates never collide.
      const rows = this.db.prepare('SELECT rank FROM leaderboard WHERE rank > ? ORDER BY rank ASC').all(targetRank) as Array<{ rank: number }>;
      const update = this.db.prepare('UPDATE leaderboard SET rank = ? WHERE rank = ?');
      for (const row of rows) update.run(row.rank - 1, row.rank);
    });
    tx();
    return this.list();
  }

  submit(payload: SubmitPayload): LeaderboardEntry[] {
    const targetRank = Number(payload.targetRank);
    if (!Number.isInteger(targetRank) || targetRank < 1 || targetRank > 100) {
      throw new Error('targetRank must be an integer between 1 and 100');
    }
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
    if (!playerName || playerName.length > 40) throw new Error('playerName is required and must be at most 40 characters');
    if (!scriptName || scriptName.length > 80) throw new Error('scriptName is required and must be at most 80 characters');
    if (scriptCode.trim().length === 0) throw new Error('scriptCode is required');
    if (Buffer.byteLength(scriptCode, 'utf8') > 200 * 1024) throw new Error('scriptCode exceeds 200KB');
    if (note.length > 240) throw new Error('note must be at most 240 characters');

    const existingMax = this.db.prepare('SELECT COALESCE(MAX(rank), 0) AS maxRank FROM leaderboard').get() as { maxRank: number };
    if (targetRank > existingMax.maxRank + 1) {
      throw new Error(`targetRank cannot exceed ${existingMax.maxRank + 1}`);
    }

    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const insert = this.db.prepare(`
      INSERT INTO leaderboard (rank,id,player_name,script_name,model_name,thinking_effort,generated_date,note,script_code,wins,defenses,league_points,created_at)
      VALUES (@rank,@id,@playerName,@scriptName,@modelName,@thinkingEffort,@generatedDate,@note,@scriptCode,0,0,NULL,@createdAt)
    `);
    const transaction = this.db.transaction(() => {
      this.db.prepare('DELETE FROM leaderboard WHERE rank = 100').run();
      // Move rows in descending order to avoid primary-key collisions.
      const rows = this.db.prepare('SELECT rank FROM leaderboard WHERE rank >= ? ORDER BY rank DESC').all(targetRank) as Array<{ rank: number }>;
      const update = this.db.prepare('UPDATE leaderboard SET rank = ? WHERE rank = ?');
      for (const row of rows) update.run(row.rank + 1, row.rank);
      insert.run({ rank: targetRank, id, playerName, scriptName, modelName, thinkingEffort, generatedDate, note, scriptCode, createdAt });
    });
    transaction();
    return this.list();
  }
}
