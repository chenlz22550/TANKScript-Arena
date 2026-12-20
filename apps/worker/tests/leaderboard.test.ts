import { afterEach, describe, expect, it } from 'vitest';
import type { ChallengeScriptResponse, LeaderboardEntry } from '@tankscript/shared';
import { createWorkerApp, type WorkerAppOptions } from '../src/app';
import workerEntry from '../src/index';
import type { Env } from '../src/env.d.ts';
import {
  createTestD1Database,
  createTestEnv,
  createTestExecutionContext,
  type TestD1Database,
} from './d1Adapter';

const ADMIN = 'test-admin-secret';
const BASE = 'https://arena.example.test';
const SAMPLE_CODE = 'self.onTick = () => ({ actions: [] });';
const WIN_STATS = { ticks: 900, winner: 'red' as const, redBaseHp: 2100, blueBaseHp: 0 };

let testDb: TestD1Database | null = null;

function setup(options: { seed?: boolean; envOverrides?: Partial<Env>; appOptions?: WorkerAppOptions } = {}) {
  testDb = createTestD1Database({ seed: options.seed ?? true });
  const env = createTestEnv(testDb, { ADMIN_TOKEN: ADMIN, ...options.envOverrides });
  const ctx = createTestExecutionContext();
  const app = createWorkerApp(options.appOptions);

  const req = (path: string, init: RequestInit = {}) =>
    app.fetch(new Request(`${BASE}${path}`, init), env, ctx as Parameters<typeof app.fetch>[2]);

  const jsonReq = (path: string, method: string, body: unknown, headers: Record<string, string> = {}) =>
    req(path, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  const challenge = async (rank: number) => {
    const res = await req(`/api/leaderboard/${rank}/challenge-script`);
    return (await res.json()) as ChallengeScriptResponse;
  };

  const submit = (body: unknown, adminToken: string | null = ADMIN) =>
    jsonReq('/api/leaderboard/submit', 'POST', body, adminToken ? { 'x-admin-token': adminToken } : {});

  const reorder = (fromRank: number, toRank: number, adminToken: string | null = ADMIN) =>
    jsonReq('/api/leaderboard/reorder', 'POST', { fromRank, toRank }, adminToken ? { 'x-admin-token': adminToken } : {});

  const verifyAdmin = (token: string, extraHeaders: Record<string, string> = {}) =>
    jsonReq('/api/admin/verify', 'POST', { token }, extraHeaders);

  const leagueScripts = (limit: number, adminToken: string | null = ADMIN) =>
    req(`/api/leaderboard/league-scripts?limit=${limit}`, {
      headers: adminToken ? { 'x-admin-token': adminToken } : {},
    });

  const leagueApply = (body: unknown, adminToken: string | null = ADMIN) =>
    jsonReq('/api/leaderboard/league-apply', 'POST', body, adminToken ? { 'x-admin-token': adminToken } : {});

  const remove = (rank: number, adminToken: string | null = ADMIN, expectedId?: string) =>
    req(`/api/leaderboard/${rank}${expectedId ? `?id=${encodeURIComponent(expectedId)}` : ''}`, {
      method: 'DELETE',
      headers: adminToken ? { 'x-admin-token': adminToken } : {},
    });

  return { db: testDb, env, ctx, app, req, jsonReq, challenge, submit, reorder, verifyAdmin, leagueScripts, leagueApply, remove };
}

const makeEntry = (rank: number, challengeToken: unknown, matchStats: unknown = WIN_STATS) => ({
  targetRank: rank,
  playerName: 'Alice',
  scriptName: 'My AI',
  modelName: 'Grok-3',
  thinkingEffort: 'high',
  generatedDate: '2026-12-20',
  scriptCode: SAMPLE_CODE,
  challengeToken,
  matchStats,
});

afterEach(() => {
  testDb?.close();
  testDb = null;
});

describe('Worker health, config, CORS, security headers, and static asset routing', () => {
  it('serves /api/health, /api/config (with signed tank_anon cookie), and routes non-API requests to ASSETS', async () => {
    const api = setup({
      envOverrides: {
        TURNSTILE_SITE_KEY: 'site-key-123',
        TURNSTILE_SECRET: 'secret-key-456',
      },
    });

    const health = await api.req('/api/health');
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });
    expect(health.headers.get('x-content-type-options')).toBe('nosniff');
    expect(health.headers.get('x-frame-options')).toBe('DENY');
    expect(health.headers.get('referrer-policy')).toBe('no-referrer');
    expect(health.headers.get('cache-control')).toBe('no-store');
    expect(health.headers.get('content-security-policy')).toBe("default-src 'none'; frame-ancestors 'none'");

    const cfg1 = await api.req('/api/config');
    expect(cfg1.status).toBe(200);
    const body1 = (await cfg1.json()) as { turnstileSiteKey: string | null; turnstileEnabled: boolean; anonIdShort: string };
    expect(body1.turnstileSiteKey).toBe('site-key-123');
    expect(body1.turnstileEnabled).toBe(true);
    expect(body1.anonIdShort).toHaveLength(8);
    const anonSetCookie = cfg1.headers.get('set-cookie') ?? '';
    expect(anonSetCookie).toContain('tank_anon=v1.');
    expect(anonSetCookie).toContain('HttpOnly');
    expect(anonSetCookie).toContain('Secure');

    // Reusing the valid signed cookie keeps the same anonIdShort and does not re-issue Set-Cookie.
    const cfg2 = await api.req('/api/config', { headers: { cookie: anonSetCookie.split(';')[0] } });
    expect(cfg2.status).toBe(200);
    expect(cfg2.headers.get('set-cookie')).toBeNull();
    const body2 = (await cfg2.json()) as { anonIdShort: string };
    expect(body2.anonIdShort).toBe(body1.anonIdShort);

    // Worker default entry delegates non-/api/* paths to env.ASSETS.
    const staticRes = await workerEntry.fetch(new Request(`${BASE}/index.html`), api.env, api.ctx);
    expect(staticRes.status).toBe(200);
    expect(await staticRes.text()).toBe('STATIC:/index.html');
  });

  it('enforces CORS allowlist, blocks untrusted preflights, guards body size (413), and handles 400/404', async () => {
    const api = setup({ envOverrides: { ALLOWED_ORIGINS: 'https://trusted.example' } });

    const evilHealth = await api.req('/api/health', { headers: { origin: 'https://evil.example' } });
    expect(evilHealth.status).toBe(200);
    expect(evilHealth.headers.get('access-control-allow-origin')).toBeNull();

    const evilPreflight = await api.req('/api/leaderboard', {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example' },
    });
    expect(evilPreflight.status).toBe(403);

    const allowedPreflight = await api.req('/api/leaderboard', {
      method: 'OPTIONS',
      headers: { origin: 'https://trusted.example' },
    });
    expect(allowedPreflight.status).toBe(204);
    expect(allowedPreflight.headers.get('access-control-allow-origin')).toBe('https://trusted.example');
    expect(allowedPreflight.headers.get('access-control-allow-credentials')).toBe('true');

    // Payload exceeding 256KB -> 413
    const oversized = await api.req('/api/admin/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'x'.repeat(260 * 1024) }),
    });
    expect(oversized.status).toBe(413);

    // Invalid JSON -> 400
    const badJson = await api.req('/api/admin/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{invalid-json',
    });
    expect(badJson.status).toBe(400);

    // Unknown route -> 404
    expect((await api.req('/api/does-not-exist')).status).toBe(404);
    expect((await api.req('/api/leaderboard/abc/challenge-script')).status).toBe(404);
    expect((await api.req('/api/leaderboard/0/challenge-script')).status).toBe(400);
    expect((await api.req('/api/leaderboard/101/challenge-script')).status).toBe(400);
  });
});

describe('Admin authentication, HttpOnly cookies, CSRF, and cross-isolate D1 rate limiting', () => {
  it('issues HttpOnly SameSite=Strict admin session cookies, enforces CSRF headers, and clears cookie on logout', async () => {
    const api = setup();

    const loginRes = await api.verifyAdmin(ADMIN);
    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('tankscript_admin_session=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).toContain('Secure');
    const cookiePair = setCookie.split(';')[0];

    const statusRes = await api.req('/api/admin/status', { headers: { cookie: cookiePair } });
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toEqual({ isAdmin: true, pendingCount: 0 });

    // Cookie-authenticated mutation without CSRF custom header is blocked.
    const noCsrf = await api.jsonReq('/api/leaderboard/reorder', 'POST', { fromRank: 2, toRank: 1 }, { cookie: cookiePair });
    expect(noCsrf.status).toBe(403);

    // Cross-origin cookie mutation is blocked even with CSRF header.
    const badOrigin = await api.jsonReq(
      '/api/leaderboard/reorder',
      'POST',
      { fromRank: 2, toRank: 1 },
      { cookie: cookiePair, 'x-requested-with': 'tankscript-arena', origin: 'https://evil.example' },
    );
    expect(badOrigin.status).toBe(403);

    // Valid CSRF header + same-origin succeeds.
    const withCsrf = await api.jsonReq(
      '/api/leaderboard/reorder',
      'POST',
      { fromRank: 2, toRank: 1 },
      { cookie: cookiePair, 'x-requested-with': 'tankscript-arena', origin: BASE },
    );
    expect(withCsrf.status).toBe(200);

    // Cross-origin logout is blocked.
    const evilLogout = await api.req('/api/admin/logout', {
      method: 'POST',
      headers: { cookie: cookiePair, origin: 'https://evil.example' },
    });
    expect(evilLogout.status).toBe(403);

    // Valid logout clears cookie.
    const logoutRes = await api.req('/api/admin/logout', {
      method: 'POST',
      headers: { cookie: cookiePair, 'x-requested-with': 'tankscript-arena' },
    });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  it('persists failed admin attempts in D1 across isolates and unlocks after window expires', async () => {
    let clock = 10_000;
    const api = setup({
      appOptions: { now: () => clock, adminRateLimitMax: 3, adminRateLimitWindowMs: 60_000 },
    });
    const ipHeader = { 'cf-connecting-ip': '203.0.113.42' };

    expect((await api.verifyAdmin('bad-1', ipHeader)).status).toBe(401);
    expect((await api.verifyAdmin('bad-2', ipHeader)).status).toBe(401);
    expect((await api.verifyAdmin('bad-3', ipHeader)).status).toBe(401);

    const blocked = await api.verifyAdmin(ADMIN, ipHeader);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);

    // Simulate a fresh Worker isolate sharing the same D1 database: still rate-limited!
    const freshIsolate = createWorkerApp({ now: () => clock, adminRateLimitMax: 3, adminRateLimitWindowMs: 60_000 });
    const crossIsolateBlocked = await freshIsolate.fetch(
      new Request(`${BASE}/api/admin/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...ipHeader },
        body: JSON.stringify({ token: ADMIN }),
      }),
      api.env,
    );
    expect(crossIsolateBlocked.status).toBe(429);

    // Status endpoint with header token also respects rate limit.
    const statusBlocked = await api.req('/api/admin/status', {
      headers: { 'x-admin-token': 'bad-token', ...ipHeader },
    });
    expect(statusBlocked.status).toBe(429);

    // After the window expires, valid login succeeds and clears D1 failure state.
    clock += 61_000;
    const recovered = await api.verifyAdmin(ADMIN, ipHeader);
    expect(recovered.status).toBe(200);
    await api.ctx.flush();
    const rlCount = (api.db.raw.prepare('SELECT COUNT(*) AS cnt FROM admin_rate_limits').get() as { cnt: number }).cnt;
    expect(rlCount).toBe(0);
  });

  it('disables admin mode when ADMIN_TOKEN is not configured', async () => {
    const api = setup({ envOverrides: { ADMIN_TOKEN: '' } });
    expect((await api.verifyAdmin('anything')).status).toBe(503);
    expect((await api.reorder(2, 1, 'anything')).status).toBe(403);
  });
});

describe('Leaderboard routes, challenge tokens, league batch apply, reorder, and delete', () => {
  it('lists seeded leaderboard without scriptCode and issues one-time challenge tokens', async () => {
    const api = setup();

    const listRes = await api.req('/api/leaderboard');
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as LeaderboardEntry[];
    expect(list).toHaveLength(22);
    expect(list[0]).toMatchObject({ rank: 1, modelName: 'DeepSeek V4.1 Flash', thinkingEffort: 'max', leaguePoints: 54 });
    expect(list[0]).not.toHaveProperty('scriptCode');

    const { challengeToken, scriptCode } = await api.challenge(3);
    expect(typeof challengeToken).toBe('string');
    expect(scriptCode).toContain('onTick');

    // Guest is blocked with 403 and does not burn the token.
    expect((await api.submit(makeEntry(3, challengeToken), null)).status).toBe(403);
    expect((await api.submit(makeEntry(3, challengeToken), 'wrong')).status).toBe(403);

    // Admin direct submit succeeds once and persists code_hash.
    const ok = await api.submit(makeEntry(3, challengeToken), ADMIN);
    expect(ok.status).toBe(201);
    const rows = (await ok.json()) as LeaderboardEntry[];
    expect(rows[2]).toMatchObject({ rank: 3, playerName: 'Alice', modelName: 'Grok-3', thinkingEffort: 'high' });

    const stored = api.db.raw.prepare('SELECT code_hash FROM leaderboard WHERE rank = 3').get() as { code_hash: string };
    expect(stored.code_hash).toMatch(/^[a-f0-9]{64}$/);

    // Replaying the consumed token is rejected with 403.
    expect((await api.submit(makeEntry(3, challengeToken), ADMIN)).status).toBe(403);
  });

  it('rejects missing/wrong-rank/expired tokens, invalid matchStats, and displaced-rank 409 conflicts', async () => {
    let clock = 1_000;
    const api = setup({ appOptions: { now: () => clock, challengeTokenTtlMs: 5_000 } });

    expect((await api.submit(makeEntry(2, undefined))).status).toBe(403);
    expect((await api.submit(makeEntry(2, 'forged.token'))).status).toBe(403);

    const { challengeToken } = await api.challenge(2);
    expect((await api.submit(makeEntry(1, challengeToken))).status).toBe(403);

    for (const badStats of [
      null,
      { ...WIN_STATS, winner: 'blue' },
      { ...WIN_STATS, winner: null, draw: true },
      { ...WIN_STATS, ticks: 0 },
      { ...WIN_STATS, ticks: 99999 },
      { ...WIN_STATS, redBaseHp: 0 },
    ]) {
      expect((await api.submit(makeEntry(2, challengeToken, badStats))).status).toBe(400);
    }

    // Expire the token
    clock += 6_000;
    expect((await api.submit(makeEntry(2, challengeToken))).status).toBe(403);

    // Concurrent displacement conflict -> 409
    const first = await api.challenge(5);
    const second = await api.challenge(5);
    expect((await api.submit(makeEntry(5, first.challengeToken))).status).toBe(201);
    expect((await api.submit(makeEntry(5, second.challengeToken))).status).toBe(409);
  });

  it('supports admin league scripts fetch, atomic league-apply, reorder, and delete with rank compaction', async () => {
    const api = setup();

    expect((await api.leagueScripts(4, null)).status).toBe(403);
    expect((await api.leagueScripts(1, ADMIN)).status).toBe(400);
    expect((await api.leagueApply({ orderedIds: ['official-4', 'official-3'] }, null)).status).toBe(403);

    const scriptsRes = await api.leagueScripts(4, ADMIN);
    expect(scriptsRes.status).toBe(200);
    const entrants = (await scriptsRes.json()) as ChallengeScriptResponse[];
    expect(entrants).toHaveLength(4);
    expect(entrants[0].scriptCode).toContain('onTick');

    const applyRes = await api.leagueApply(
      {
        orderedIds: ['official-4', 'official-2', 'official-3', 'official-1'],
        leaguePoints: { 'official-4': 16.5, 'official-2': 11, 'official-3': 7.5, 'official-1': 1 },
        statsDelta: [{ id: 'official-4', winsDelta: 6, defensesDelta: 2 }],
      },
      ADMIN,
    );
    expect(applyRes.status).toBe(200);
    const applied = (await applyRes.json()) as LeaderboardEntry[];
    expect(applied.slice(0, 4).map((r) => r.id)).toEqual(['official-4', 'official-2', 'official-3', 'official-1']);
    expect(applied[0]).toMatchObject({ rank: 1, wins: 6, defenses: 2, leaguePoints: 16.5 });
    expect(applied[4].leaguePoints).toBeNull();

    // Validation errors on league-apply
    expect((await api.leagueApply({ orderedIds: ['official-1', 'official-1'] }, ADMIN)).status).toBe(400);
    expect((await api.leagueApply({ orderedIds: ['official-1', 'unknown-id'] }, ADMIN)).status).toBe(400);
    expect((await api.leagueApply({ orderedIds: ['official-1', 'official-2'], leaguePoints: { 'official-1': -1 } }, ADMIN)).status).toBe(400);

    // Reorder preserves leaguePoints and code_hash
    const reorderRes = await api.reorder(2, 1, ADMIN);
    expect(reorderRes.status).toBe(200);
    const reordered = (await reorderRes.json()) as LeaderboardEntry[];
    expect(reordered[0]).toMatchObject({ rank: 1, id: 'official-2', leaguePoints: 11 });
    expect(reordered[1]).toMatchObject({ rank: 2, id: 'official-4', leaguePoints: 16.5 });
    const hashAfterReorder = api.db.raw.prepare('SELECT code_hash FROM leaderboard WHERE id = ?').get('official-4') as { code_hash: string };
    expect(hashAfterReorder.code_hash).toMatch(/^[a-f0-9]{64}$/);

    // Delete entry with expectedId check and rank compaction
    expect((await api.remove(2, null)).status).toBe(403);
    expect((await api.remove(2, ADMIN, 'stale-id')).status).toBe(409);
    expect((await api.remove(99, ADMIN)).status).toBe(404);

    const delRes = await api.remove(2, ADMIN, 'official-4');
    expect(delRes.status).toBe(200);
    const afterDel = (await delRes.json()) as LeaderboardEntry[];
    expect(afterDel).toHaveLength(21);
    expect(afterDel.map((r) => r.rank)).toEqual(Array.from({ length: 21 }, (_, i) => i + 1));
    expect(afterDel.some((r) => r.id === 'official-4')).toBe(false);

    // Delete with expectedId in JSON body
    const rank1Id = afterDel[0].id;
    const delByBody = await api.jsonReq('/api/leaderboard/1', 'DELETE', { id: rank1Id }, { 'x-admin-token': ADMIN });
    expect(delByBody.status).toBe(200);
    const afterDel2 = (await delByBody.json()) as LeaderboardEntry[];
    expect(afterDel2).toHaveLength(20);
    expect(afterDel2.some((r) => r.id === rank1Id)).toBe(false);
  });

  it('caps leaderboard at 100 entries on submit, auto-archives same-slot replacements, and handles unexpected 500 errors safely', async () => {
    const api = setup({ seed: false });
    const insert = api.db.raw.prepare(
      `INSERT INTO leaderboard (rank, id, player_name, script_name, model_name, thinking_effort, generated_date, note, script_code, code_hash, wins, defenses, created_at)
       VALUES (?, ?, ?, ?, ?, '', '2026-12-20', '', ?, '', 0, 0, ?)`,
    );
    for (let rank = 1; rank <= 100; rank += 1) {
      insert.run(rank, `seed-${rank}`, `P${rank}`, `S${rank}`, `M${rank}`, `${SAMPLE_CODE} // ${rank}`, '2026-12-20T00:00:00.000Z');
    }

    const ch5 = await api.challenge(5);
    const submitRes = await api.submit(makeEntry(5, ch5.challengeToken), ADMIN);
    expect(submitRes.status).toBe(201);
    const rows = (await submitRes.json()) as LeaderboardEntry[];
    expect(rows).toHaveLength(100);
    expect(rows[4]).toMatchObject({ rank: 5, playerName: 'Alice', modelName: 'Grok-3' });
    expect(rows[5].id).toBe('seed-5');
    expect(rows[99].id).toBe('seed-99');

    // Replacing the same slot (Grok-3 / high) auto-archives previous version
    const ch3 = await api.challenge(3);
    const replaceSlotRes = await api.submit(
      { ...makeEntry(3, ch3.challengeToken), scriptName: 'My AI v2', scriptCode: `${SAMPLE_CODE} // v2` },
      ADMIN,
    );
    expect(replaceSlotRes.status).toBe(201);
    const rows2 = (await replaceSlotRes.json()) as LeaderboardEntry[];
    expect(rows2[2]).toMatchObject({ rank: 3, scriptName: 'My AI v2', historyCount: 1 });

    // Unexpected DB failure produces structured 500 with security headers
    const brokenEnv = createTestEnv({
      prepare() {
        throw new Error('simulated D1 outage');
      },
      async batch() {
        throw new Error('simulated D1 outage');
      },
    });
    const errRes = await api.app.fetch(new Request(`${BASE}/api/leaderboard`), brokenEnv);
    expect(errRes.status).toBe(500);
    expect(await errRes.json()).toEqual({ error: 'Internal server error' });
    expect(errRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(errRes.headers.get('x-frame-options')).toBe('DENY');
  });
});
