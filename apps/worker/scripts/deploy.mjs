import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../../..');
const workerDir = resolve(repoRoot, 'apps/worker');
const distAssetsDir = resolve(repoRoot, 'apps/web/dist');
const workerBundlePath = resolve(workerDir, 'dist/worker.js');
const schemaPath = resolve(workerDir, 'schema.sql');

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

async function runD1Migration(accountId, token) {
  if (!existsSync(schemaPath)) {
    throw new Error(`D1 schema file not found: ${schemaPath}`);
  }
  const sql = readFileSync(schemaPath, 'utf8').trim();
  if (!sql) return;
  console.log(`[deploy] Applying idempotent D1 schema migration to ${D1_DATABASE_ID}...`);
  const res = await cfApi(`/accounts/${accountId}/d1/database/${D1_DATABASE_ID}/query`, {
    method: 'POST',
    token,
    body: { sql },
  });
  const count = Array.isArray(res.result) ? res.result.length : 0;
  console.log(`[deploy] D1 schema migration succeeded (${count} statements executed).`);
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
  const schemaSize = existsSync(schemaPath) ? statSync(schemaPath).size : 0;

  console.log(
    `[deploy] Prepared "${WORKER_NAME}": worker=${workerCode.length}B, assets=${assetCount} files, _headers=${headersContent.length}B, schema.sql=${schemaSize}B`,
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
    await runD1Migration(accountId, apiToken);
  }
  const completionJwt = await uploadStaticAssets(accountId, apiToken, manifest, byHash);
  await deployWorker(accountId, apiToken, workerCode, completionJwt, headersContent);
  await verifyHealth();
}

main().catch((err) => {
  console.error(`[deploy] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
