import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { LeaderboardDatabase } from './db.js';

/** Loads key=value pairs from .env files without overriding already-set process environment variables. */
function loadDotEnvFiles() {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(process.cwd(), '.env'),
    resolve(here, '..', '.env'),
    resolve(here, '..', '..', '..', '.env'),
  ];
  const seen = new Set<string>();
  for (const file of candidates) {
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    const raw = readFileSync(file, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      if (!key || process.env[key] !== undefined) continue;
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    }
  }
}

loadDotEnvFiles();

const port = Number(process.env.PORT ?? 8787);
const dbFile = process.env.DATABASE_FILE ?? './tankscript.sqlite';
const database = new LeaderboardDatabase({ filename: dbFile });
const app = createApp(database);
app.listen(port, () => {
  console.log(`TANKScript server listening on http://localhost:${port}`);
  if (process.env.ADMIN_TOKEN?.trim()) {
    console.log('Admin mode: enabled via ADMIN_TOKEN');
  } else {
    console.log('Admin mode: disabled (set ADMIN_TOKEN in .env or environment variables to enable)');
  }
});
