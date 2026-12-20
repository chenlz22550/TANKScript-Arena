import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = resolve(__dirname, '../../..');
const workerDir = resolve(repoRoot, 'apps/worker');
const distAssetsDir = resolve(repoRoot, 'apps/web/dist');
const workerBundlePath = resolve(workerDir, 'dist/worker.js');
const migrationsDir = resolve(workerDir, 'migrations');

const WORKER_NAME = process.env.CLOUDFLARE_WORKER_NAME || 'tankscript-arena';
const D1_DATABASE_ID = process.env.CLOUDFLARE_D1_DATABASE_ID || 'e815763f-32ec-4edd-866c-222688ba2126';
const TURNSTILE_SITE_KEY = process.env.TURNSTILE_SITE_KEY || '0x4AAAAAAG5NKIEUxPNLSLW9';
const TURNSTILE_HOSTNAMES = process.env.TURNSTILE_HOSTNAMES || 'tankscript-arena.dudutou.workers.dev';
const HEALTHCHECK_URL = process.env.DEPLOY_HEALTHCHECK_URL || 'https://tankscript-arena.dudutou.workers.dev/api/health';

const args = new Set(process.argv.slice(2));
const dryRun = args.has('--dry-run');
const skipMigrate = args.has('--skip-migrate');

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
};

export function collectMigrations(dir = migrationsDir) {
  if (!existsSync(dir)) {
    throw new Error(`D1 migrations directory not found: ${dir}`);
  }
  const files = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  return files.map((fileName) => {
    const filePath = resolve(dir, fileName);
    const sql = readFileSync(filePath, 'utf8');
    return { version: fileName, filePath, sql };
  });
}

/**
 * Splits a SQL script into individual statements while respecting single-quoted
 * string literals and stripping `--` line comments / `/* *\/` block comments.
 */
export function splitSqlStatements(sql) {
  const statements = [];
  let current = '';
  let inSingleQuote = false;
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (inSingleQuote) {
      current += ch;
      if (ch === "'") {
        if (next === "'") {
          current += next;
          i += 2;
          continue;
        }
        inSingleQuote = false;
      }
      i += 1;
      continue;
    }

    if (ch === '-' && next === '-') {
      i += 2;
      while (i < sql.length && sql[i] !== '\n') i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i + 1 < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      current += ch;
      i += 1;
      continue;
    }

    if (ch === ';') {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = '';
      i += 1;
      continue;
    }

    current += ch;
    i += 1;
  }

  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

function collectAssets(rootDir) {
  if (!existsSync(rootDir)) {
    throw new Error(`Static assets directory not found: ${rootDir}. Run "npm run build" first.`);
  }
  const manifest = {};
  const byHash = new Map();
  let headersContent = '';

  function walk(currentDir) {
    for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
      const fullPath = resolve(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      const relPath = '/' + relative(rootDir, fullPath).replace(/\\/g, '/');
      if (relPath === '/_headers') {
        headersContent = readFileSync(fullPath, 'utf8');
        continue;
      }
      const buf = readFileSync(fullPath);
      const extDot = extname(entry.name).toLowerCase();
      const ext = extDot.replace(/^\./, '');
      const b64 = buf.toString('base64');
      // Cloudflare Workers Static Assets manifest hash specification:
      // first 32 hex chars of SHA-256(base64(bytes) + extWithoutDot).
      const hash = createHash('sha256').update(b64 + ext).digest('hex').slice(0, 32);
      manifest[relPath] = { hash, size: buf.length };
      byHash.set(hash, {
        relPath,
        b64,
        contentType: MIME_MAP[extDot] || 'application/octet-stream',
      });
    }
  }

  walk(rootDir);
  return { manifest, byHash, headersContent };
}

async function cfApi(path, { method = 'GET', token, body, headers = {} }) {
  const url = `https://api.cloudflare.com/client/v4${path}`;
  const initHeaders = { Authorization: `Bearer ${token}`, ...headers };
  let requestBody = body;
  if (body !== undefined && !(body instanceof FormData) && typeof body !== 'string') {
    initHeaders['Content-Type'] = 'application/json';
    requestBody = JSON.stringify(body);
  }
  const res = await fetch(url, { method, headers: initHeaders, body: requestBody });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Cloudflare API ${method} ${path} returned non-JSON (${res.status}): ${text.slice(0, 300)}`);
  }
  if (!res.ok || json.success === false) {
    const errDetail = Array.isArray(json.errors) && json.errors.length > 0
      ? json.errors.map((e) => `[${e.code}] ${e.message}`).join('; ')
      : text.slice(0, 300);
    throw new Error(`Cloudflare API ${method} ${path} failed (${res.status}): ${errDetail}`);
  }
  return json;
}

export async function runD1Migration(accountId, token, migrations = collectMigrations(), queryFn = null) {
  const executeQuery = queryFn ?? (async (sql, params) => {
    const body = params && params.length > 0 ? { sql, params } : { sql };
    return cfApi(`/accounts/${accountId}/d1/database/${D1_DATABASE_ID}/query`, {
      method: 'POST',
      token,
      body,
    });
  });

  console.log(`[deploy] Ensuring schema_migrations tracking table on D1 ${D1_DATABASE_ID}...`);
  await executeQuery(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    )`,
  );

  const appliedRes = await executeQuery('SELECT version FROM schema_migrations ORDER BY version ASC');
  const appliedRows = appliedRes?.result?.[0]?.results ?? [];
  const appliedVersions = new Set(appliedRows.map((row) => String(row.version)));

  let appliedCount = 0;
  let skippedCount = 0;

  for (const migration of migrations) {
    if (appliedVersions.has(migration.version)) {
      skippedCount += 1;
      continue;
    }

    const statements = splitSqlStatements(migration.sql);
    console.log(`[deploy] Applying migration ${migration.version} (${statements.length} statement(s))...`);

    for (const stmt of statements) {
      try {
        await executeQuery(stmt);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const isAddColumn = /^\s*ALTER\s+TABLE\s+[\s\S]*\bADD\s+COLUMN\b/i.test(stmt);
        if (isAddColumn && /duplicate column name/i.test(message)) {
          console.log(`[deploy] Migration ${migration.version}: column already exists, skipping idempotently.`);
          continue;
        }
        throw err;
      }
    }

    await executeQuery(
      'INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)',
      [migration.version, new Date().toISOString()],
    );
    appliedCount += 1;
  }

  console.log(
    `[deploy] D1 migrations complete: applied=${appliedCount}, skipped=${skippedCount}, total=${migrations.length}.`,
  );
  return { appliedCount, skippedCount, total: migrations.length };
}

async function uploadStaticAssets(accountId, token, manifest, byHash) {
  const session = await cfApi(`/accounts/${accountId}/workers/scripts/${WORKER_NAME}/assets-upload-session`, {
    method: 'POST',
    token,
    body: { manifest },
  });

  const buckets = session.result?.buckets ?? [];
  let completionJwt = session.result?.jwt;
  if (!completionJwt) {
    throw new Error('assets-upload-session did not return a JWT');
  }

  if (buckets.length === 0) {
    console.log(`[deploy] All ${Object.keys(manifest).length} static assets are already cached on Cloudflare.`);
    return completionJwt;
  }

  console.log(`[deploy] Uploading ${buckets.length} asset bucket(s)...`);
  for (let i = 0; i < buckets.length; i += 1) {
    const hashes = buckets[i];
    const form = new FormData();
    for (const hash of hashes) {
      const asset = byHash.get(hash);
      if (!asset) throw new Error(`Asset hash ${hash} requested by Cloudflare not found locally`);
      form.append(hash, new Blob([asset.b64], { type: asset.contentType }), hash);
    }
    const uploadRes = await cfApi(`/accounts/${accountId}/workers/assets/upload?base64=true`, {
      method: 'POST',
      token: session.result.jwt,
      body: form,
    });
    if (uploadRes.result?.jwt) {
      completionJwt = uploadRes.result.jwt;
    }
    console.log(`[deploy] Uploaded bucket ${i + 1}/${buckets.length} (${hashes.length} file(s)).`);
  }

  return completionJwt;
}

async function deployWorker(accountId, token, workerCode, completionJwt, headersContent) {
  const commitSha = (process.env.GITHUB_SHA || '').slice(0, 8);
  const deployMessage = commitSha
    ? `GitHub Actions deploy (${commitSha})`
    : 'Manual deploy via apps/worker/scripts/deploy.mjs';

  const metadata = {
    main_module: 'worker.js',
    compatibility_date: '2026-12-20',
    compatibility_flags: ['nodejs_compat'],
    observability: {
      enabled: true,
      head_sampling_rate: 1,
      logs: {
        enabled: true,
        head_sampling_rate: 1,
        persist: true,
        invocation_logs: true,
      },
      traces: {
        enabled: true,
        persist: true,
        head_sampling_rate: 1,
      },
    },
    keep_bindings: ['secret_text'],
    bindings: [
      { type: 'assets', name: 'ASSETS' },
      { type: 'd1', name: 'DB', id: D1_DATABASE_ID },
      { type: 'plain_text', name: 'TURNSTILE_HOSTNAMES', text: TURNSTILE_HOSTNAMES },
      { type: 'plain_text', name: 'TURNSTILE_SITE_KEY', text: TURNSTILE_SITE_KEY },
    ],
    assets: {
      jwt: completionJwt,
      config: {
        html_handling: 'auto-trailing-slash',
        not_found_handling: 'single-page-application',
        run_worker_first: ['/api/*'],
        ...(headersContent ? { _headers: headersContent } : {}),
      },
    },
    annotations: {
      'workers/message': deployMessage,
    },
  };

  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('worker.js', new Blob([workerCode], { type: 'application/javascript+module' }), 'worker.js');

  console.log(`[deploy] Uploading Worker "${WORKER_NAME}" (${workerCode.length} bytes)...`);
  const res = await cfApi(`/accounts/${accountId}/workers/scripts/${WORKER_NAME}`, {
    method: 'PUT',
    token,
    body: form,
  });
  console.log(`[deploy] Deployed Worker "${res.result?.id || WORKER_NAME}" at ${res.result?.modified_on || 'now'}.`);
}

async function verifyHealth() {
  if (!HEALTHCHECK_URL) return;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      const res = await fetch(HEALTHCHECK_URL);
      if (res.ok) {
        const body = await res.json().catch(() => ({}));
        if (body && body.ok === true) {
          console.log(`[deploy] Healthcheck PASS (${HEALTHCHECK_URL}).`);
          return;
        }
      }
      console.warn(`[deploy] Healthcheck attempt ${attempt} returned HTTP ${res.status}, retrying...`);
    } catch (error) {
      console.warn(`[deploy] Healthcheck attempt ${attempt} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Healthcheck failed after 5 attempts: ${HEALTHCHECK_URL}`);
}

async function main() {
  if (!existsSync(workerBundlePath)) {
    throw new Error(`Worker bundle not found: ${workerBundlePath}. Run "npm run build" first.`);
  }
  const workerCode = readFileSync(workerBundlePath, 'utf8');
  const { manifest, byHash, headersContent } = collectAssets(distAssetsDir);
  const assetCount = Object.keys(manifest).length;
  const migrations = collectMigrations();

  console.log(
    `[deploy] Prepared "${WORKER_NAME}": worker=${workerCode.length}B, assets=${assetCount} files, _headers=${headersContent.length}B, migrations=${migrations.length} files (${migrations.map((m) => m.version).join(', ')})`,
  );

  if (dryRun) {
    console.log('[deploy] Dry-run verification passed. Skipping remote D1 migration and Cloudflare upload.');
    return;
  }

  const accountId = (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
  const apiToken = (process.env.CLOUDFLARE_API_TOKEN || '').trim();
  if (!accountId || !apiToken) {
    throw new Error('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN environment variables are required for deployment.');
  }

  if (!skipMigrate) {
    await runD1Migration(accountId, apiToken, migrations);
  }
  const completionJwt = await uploadStaticAssets(accountId, apiToken, manifest, byHash);
  await deployWorker(accountId, apiToken, workerCode, completionJwt, headersContent);
  await verifyHealth();
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error(`[deploy] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
