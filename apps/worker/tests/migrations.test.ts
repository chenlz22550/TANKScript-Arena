import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { collectMigrations, runD1Migration, splitSqlStatements } from '../scripts/deploy.mjs';
import { WORKER_MIGRATIONS_DIR } from './d1Adapter';

const __dirname = dirname(fileURLToPath(import.meta.url));
const generateSeedScriptPath = resolve(__dirname, '../scripts/generate-seed-sql.mjs');

function makeMockQueryFn(rawDb: Database.Database) {
  return async (sql: string, params?: unknown[]) => {
    const stmt = rawDb.prepare(sql);
    if (stmt.reader) {
      const results = params && params.length > 0 ? stmt.all(...params) : stmt.all();
      return { success: true, result: [{ results }] };
    }
    if (params && params.length > 0) {
      stmt.run(...params);
    } else {
      stmt.run();
    }
    return { success: true, result: [{ results: [] }] };
  };
}

describe('D1 versioned migrations & seed SQL', () => {
  it('applies all versioned migrations cleanly in order and records schema_migrations', async () => {
    const raw = new Database(':memory:');
    try {
      const migrations = collectMigrations(WORKER_MIGRATIONS_DIR);
      expect(migrations.map((m) => m.version)).toEqual([
        '0001_initial_schema.sql',
        '0002_leaderboard_code_hash.sql',
      ]);

      const queryFn = makeMockQueryFn(raw);
      const first = await runD1Migration('acc', 'tok', migrations, queryFn);
      expect(first).toEqual({ appliedCount: 2, skippedCount: 0, total: 2 });

      const appliedRows = raw.prepare('SELECT version FROM schema_migrations ORDER BY version ASC').all() as Array<{ version: string }>;
      expect(appliedRows.map((r) => r.version)).toEqual([
        '0001_initial_schema.sql',
        '0002_leaderboard_code_hash.sql',
      ]);

      const columns = raw.prepare('PRAGMA table_info(leaderboard)').all() as Array<{ name: string }>;
      expect(columns.map((c) => c.name)).toContain('code_hash');

      const indexes = raw.prepare("PRAGMA index_list('leaderboard')").all() as Array<{ name: string }>;
      expect(indexes.map((i) => i.name)).toContain('idx_leaderboard_code_hash');

      // Re-running migration skips all already-applied versions.
      const second = await runD1Migration('acc', 'tok', migrations, queryFn);
      expect(second).toEqual({ appliedCount: 0, skippedCount: 2, total: 2 });
    } finally {
      raw.close();
    }
  });

  it('handles duplicate column name idempotently on pre-existing D1 databases', async () => {
    const raw = new Database(':memory:');
    try {
      const migrations = collectMigrations(WORKER_MIGRATIONS_DIR);
      // Simulate an existing production database that already had 0001 tables AND already has `code_hash` column,
      // but does not yet have a `schema_migrations` tracking table.
      for (const stmt of splitSqlStatements(migrations[0].sql)) {
        raw.exec(stmt);
      }
      raw.exec("ALTER TABLE leaderboard ADD COLUMN code_hash TEXT NOT NULL DEFAULT ''");

      const res = await runD1Migration('acc', 'tok', migrations, makeMockQueryFn(raw));
      expect(res).toEqual({ appliedCount: 2, skippedCount: 0, total: 2 });

      const indexes = raw.prepare("PRAGMA index_list('leaderboard')").all() as Array<{ name: string }>;
      expect(indexes.map((i) => i.name)).toContain('idx_leaderboard_code_hash');
    } finally {
      raw.close();
    }
  });

  it('generates seed SQL including code_hash that executes cleanly against migrated schema', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'tankscript-seed-'));
    const outFile = join(tmpDir, 'seed.sql');
    const raw = new Database(':memory:');
    try {
      execFileSync(process.execPath, [generateSeedScriptPath, outFile], { encoding: 'utf8' });
      const seedSql = readFileSync(outFile, 'utf8');
      expect(seedSql).toContain('code_hash');

      const migrations = collectMigrations(WORKER_MIGRATIONS_DIR);
      await runD1Migration('acc', 'tok', migrations, makeMockQueryFn(raw));
      raw.exec(seedSql);

      const rows = raw.prepare('SELECT rank, id, code_hash FROM leaderboard ORDER BY rank ASC').all() as Array<{
        rank: number;
        id: string;
        code_hash: string;
      }>;
      expect(rows).toHaveLength(22);
      expect(rows.every((r) => /^[a-f0-9]{64}$/.test(r.code_hash))).toBe(true);
    } finally {
      raw.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
