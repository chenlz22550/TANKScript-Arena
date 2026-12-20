import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { officialSeedScripts } from '@tankscript/shared/seedScripts';
import type { D1Database, D1PreparedStatement, Env, ExecutionContext } from '../src/env.d.ts';
import { collectMigrations, splitSqlStatements } from '../scripts/deploy.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const WORKER_MIGRATIONS_DIR = resolve(__dirname, '../migrations');

function normalizeParam(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

class SqliteD1PreparedStatement implements D1PreparedStatement {
  readonly query: string;
  readonly params: unknown[];
  private readonly db: Database.Database;

  constructor(db: Database.Database, query: string, params: unknown[] = []) {
    this.db = db;
    this.query = query;
    this.params = params;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new SqliteD1PreparedStatement(this.db, this.query, values.map(normalizeParam));
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const stmt = this.db.prepare(this.query);
    const row = stmt.get(...this.params) as Record<string, unknown> | undefined;
    if (row === undefined) return null;
    if (colName !== undefined) {
      return (row[colName] ?? null) as T | null;
    }
    return row as T;
  }

  async all<T = Record<string, unknown>>(): Promise<{ success: boolean; results: T[]; meta?: Record<string, unknown> }> {
    const stmt = this.db.prepare(this.query);
    if (stmt.reader) {
      const results = stmt.all(...this.params) as T[];
      return { success: true, results, meta: {} };
    }
    const info = stmt.run(...this.params);
    return {
      success: true,
      results: [],
      meta: { changes: info.changes, last_row_id: info.lastInsertRowid },
    };
  }

  async run<T = Record<string, unknown>>(): Promise<{ success: boolean; results?: T[]; meta?: Record<string, unknown> }> {
    const stmt = this.db.prepare(this.query);
    if (stmt.reader) {
      const results = stmt.all(...this.params) as T[];
      return { success: true, results, meta: {} };
    }
    const info = stmt.run(...this.params);
    return {
      success: true,
      results: [],
      meta: { changes: info.changes, last_row_id: info.lastInsertRowid },
    };
  }

  executeSync<T = Record<string, unknown>>(): { success: boolean; results?: T[]; meta?: Record<string, unknown> } {
    const stmt = this.db.prepare(this.query);
    if (stmt.reader) {
      const results = stmt.all(...this.params) as T[];
      return { success: true, results, meta: {} };
    }
    const info = stmt.run(...this.params);
    return {
      success: true,
      results: [],
      meta: { changes: info.changes, last_row_id: info.lastInsertRowid },
    };
  }
}

export interface TestD1Database extends D1Database {
  readonly raw: Database.Database;
  close(): void;
}

export function applyMigrationsToSqlite(rawDb: Database.Database, migrationsDir = WORKER_MIGRATIONS_DIR): void {
  rawDb.exec(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    )`,
  );
  const applied = new Set(
    (rawDb.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: string }>).map((r) => r.version),
  );
  const migrations = collectMigrations(migrationsDir);
  for (const migration of migrations) {
    if (applied.has(migration.version)) continue;
    const statements = splitSqlStatements(migration.sql);
    for (const sql of statements) {
      try {
        rawDb.exec(sql);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const isAddColumn = /^\s*ALTER\s+TABLE\s+[\s\S]*\bADD\s+COLUMN\b/i.test(sql);
        if (isAddColumn && /duplicate column name/i.test(message)) {
          continue;
        }
        throw err;
      }
    }
    rawDb
      .prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
      .run(migration.version, new Date().toISOString());
  }
}

export function seedLeaderboardSqlite(rawDb: Database.Database): void {
  const insert = rawDb.prepare(
    `INSERT OR IGNORE INTO leaderboard (
      rank, id, player_name, script_name, model_name, thinking_effort, generated_date,
      note, script_code, code_hash, wins, defenses, league_points, created_at,
      contributor_name, anon_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '')`,
  );
  const runAll = rawDb.transaction(() => {
    for (const row of officialSeedScripts) {
      const codeHash = createHash('sha256').update(String(row.scriptCode).trim(), 'utf8').digest('hex');
      insert.run(
        row.rank,
        row.id,
        row.playerName,
        row.scriptName,
        row.modelName ?? '',
        row.thinkingEffort ?? '',
        row.generatedDate ?? '',
        row.note ?? '',
        row.scriptCode,
        codeHash,
        row.wins ?? 0,
        row.defenses ?? 0,
        row.leaguePoints ?? null,
        row.createdAt,
      );
    }
  });
  runAll();
}

export function createTestD1Database(options: { seed?: boolean } = {}): TestD1Database {
  const raw = new Database(':memory:');
  applyMigrationsToSqlite(raw);
  if (options.seed) {
    seedLeaderboardSqlite(raw);
  }

  return {
    raw,
    prepare(query: string): D1PreparedStatement {
      return new SqliteD1PreparedStatement(raw, query);
    },
    async batch<T = Record<string, unknown>>(
      statements: D1PreparedStatement[],
    ): Promise<Array<{ success: boolean; results?: T[] }>> {
      const tx = raw.transaction((stmts: SqliteD1PreparedStatement[]) =>
        stmts.map((s) => s.executeSync<T>()),
      );
      return tx(statements as SqliteD1PreparedStatement[]);
    },
    async exec(query: string): Promise<unknown> {
      raw.exec(query);
      return { count: 1 };
    },
    close(): void {
      raw.close();
    },
  };
}

export interface TestExecutionContext extends ExecutionContext {
  flush(): Promise<void>;
}

export function createTestExecutionContext(): TestExecutionContext {
  const pending: Promise<unknown>[] = [];
  return {
    props: {},
    waitUntil(promise: Promise<unknown>) {
      pending.push(Promise.resolve(promise));
    },
    passThroughOnException() {
      // No-op in tests.
    },
    async flush() {
      await Promise.allSettled(pending.splice(0, pending.length));
    },
  };
}

export function createTestEnv(db: D1Database, overrides: Partial<Env> = {}): Env {
  return {
    DB: db,
    ASSETS: {
      async fetch(input: Request | string) {
        const url = typeof input === 'string' ? input : input.url;
        return new Response(`STATIC:${new URL(url).pathname}`, { status: 200 });
      },
    },
    ADMIN_TOKEN: 'test-admin-secret',
    ANON_COOKIE_SECRET: 'test-anon-signing-secret',
    ...overrides,
  };
}
