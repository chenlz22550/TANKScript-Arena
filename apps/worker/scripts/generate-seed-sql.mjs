import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const seedModuleUrl = pathToFileURL(resolve(root, 'packages/shared/dist/seedScripts.js')).href;
const { officialSeedScripts } = await import(seedModuleUrl);

function sqlQuote(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  return `'${String(value).replace(/'/g, "''")}'`;
}

function sha256Trimmed(code) {
  return createHash('sha256').update(String(code ?? '').trim(), 'utf8').digest('hex');
}

const lines = ['-- Auto-generated seed SQL for TANKScript Arena D1 leaderboard'];
for (const row of officialSeedScripts) {
  const codeHash = sha256Trimmed(row.scriptCode);
  lines.push(
    `INSERT OR IGNORE INTO leaderboard (rank,id,player_name,script_name,model_name,thinking_effort,generated_date,note,script_code,code_hash,wins,defenses,league_points,created_at) VALUES (${[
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
    ].map(sqlQuote).join(',')});`,
  );
}

const outPath = process.argv[2] ? resolve(process.cwd(), process.argv[2]) : resolve(root, 'apps/worker/dist/seed.sql');
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${lines.join('\n')}\n`, 'utf8');
console.log(`Generated ${officialSeedScripts.length} seed rows -> ${outPath}`);
