import { afterEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from './app.js';
import { LeaderboardDatabase } from './db.js';

const code = 'self.onTick = () => ({ actions: [] });';
let server: Server | null = null;
let db: LeaderboardDatabase | null = null;

const ADMIN = 'test-admin-secret';

async function start(options: Parameters<typeof createApp>[1] = {}) {
  db = new LeaderboardDatabase({ seed: true });
  server = createApp(db, { adminToken: ADMIN, ...options }).listen(0);
  await new Promise<void>((resolve) => server!.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  const challenge = async (rank: number) => (await fetch(`${base}/api/leaderboard/${rank}/challenge-script`)).json() as Promise<{ challengeToken: string; scriptCode: string }>;
  const submit = (body: unknown, adminToken: string | null = ADMIN) => fetch(`${base}/api/leaderboard/submit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(adminToken ? { 'x-admin-token': adminToken } : {}) },
    body: JSON.stringify(body),
  });
  const reorder = (fromRank: number, toRank: number, adminToken: string | null = ADMIN) => fetch(`${base}/api/leaderboard/reorder`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(adminToken ? { 'x-admin-token': adminToken } : {}) },
    body: JSON.stringify({ fromRank, toRank }),
  });
  const verifyAdmin = (token: string) => fetch(`${base}/api/admin/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  const leagueScripts = (limit: number, adminToken: string | null = ADMIN) => fetch(`${base}/api/leaderboard/league-scripts?limit=${limit}`, {
    headers: adminToken ? { 'x-admin-token': adminToken } : {},
  });
  const leagueApply = (body: unknown, adminToken: string | null = ADMIN) => fetch(`${base}/api/leaderboard/league-apply`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(adminToken ? { 'x-admin-token': adminToken } : {}) },
    body: JSON.stringify(body),
  });
  const remove = (rank: number, adminToken: string | null = ADMIN, expectedId?: string) => fetch(
    `${base}/api/leaderboard/${rank}${expectedId ? `?id=${encodeURIComponent(expectedId)}` : ''}`,
    {
      method: 'DELETE',
      headers: adminToken ? { 'x-admin-token': adminToken } : {},
    },
  );
  return { base, challenge, submit, reorder, verifyAdmin, leagueScripts, leagueApply, remove };
}
const win = { ticks: 900, winner: 'red', redBaseHp: 2100, blueBaseHp: 0 };
const entry = (rank: number, challengeToken: unknown, matchStats: unknown = win) => ({ targetRank: rank, playerName: 'Alice', scriptName: 'My AI', modelName: 'Grok-3', thinkingEffort: 'high', generatedDate: '2026-12-20', scriptCode: code, challengeToken, matchStats });

afterEach(() => { server?.close(); server = null; db?.close(); db = null; });

describe('leaderboard submission API', () => {
  it('blocks guests from replacing or reordering leaderboard rankings while allowing challenge script fetches', async () => {
    const api = await start();
    const { challengeToken, scriptCode } = await challenge(api, 3);
    expect(scriptCode).toContain('onTick');
    // Guest (no admin token or wrong token) is strictly rejected with 403 and does not consume the token.
    expect((await api.submit(entry(3, challengeToken), null)).status).toBe(403);
    expect((await api.submit(entry(3, challengeToken), 'wrong-passcode')).status).toBe(403);
    expect((await api.reorder(2, 1, null)).status).toBe(403);
    expect((await api.verifyAdmin('wrong-passcode')).status).toBe(401);
    expect((await api.verifyAdmin(ADMIN)).status).toBe(200);
    // Admin can still submit with the valid token and persist model / effort / date metadata.
    const ok = await api.submit(entry(3, challengeToken), ADMIN);
    expect(ok.status).toBe(201);
    const rows = await ok.json() as Array<{ rank: number; playerName: string; modelName?: string; thinkingEffort?: string; generatedDate?: string }>;
    expect(rows[2]).toMatchObject({ rank: 3, playerName: 'Alice', modelName: 'Grok-3', thinkingEffort: 'high', generatedDate: '2026-12-20' });
  });

  it('allows admin to reorder rankings cleanly', async () => {
    const api = await start();
    const moved = await api.reorder(3, 1, ADMIN);
    expect(moved.status).toBe(200);
    const rows = await moved.json() as Array<{ rank: number; modelName?: string; scriptName: string }>;
    expect(rows[0].rank).toBe(1);
    expect(rows[0].modelName).toBe('Claude Opus 5.5');
    expect(rows[0].scriptName).toBe('铁壁流场·协同合围');
  });

  it('restricts leaderboard entry deletion to admin and shifts remaining ranks cleanly', async () => {
    const api = await start();
    expect((await api.remove(2, null)).status).toBe(403);
    expect((await api.remove(2, 'wrong-passcode')).status).toBe(403);
    expect((await api.remove(2, ADMIN, 'stale-id')).status).toBe(409);
    expect((await api.remove(99, ADMIN)).status).toBe(404);

    const res = await api.remove(2, ADMIN, 'featured-gemini-neon');
    expect(res.status).toBe(200);
    const rows = await res.json() as Array<{ rank: number; id: string }>;
    expect(rows).toHaveLength(21);
    expect(rows[1]).toMatchObject({ rank: 2, id: 'featured-claude-opus-5-5' });
    expect(rows.some((r) => r.id === 'featured-gemini-neon')).toBe(false);
  });

  it('restricts league script batch fetch and league ranking writeback to admin only', async () => {
    const api = await start();
    expect((await api.leagueScripts(4, null)).status).toBe(403);
    expect((await api.leagueApply({ orderedIds: ['official-4', 'official-3', 'official-2', 'official-1'] }, null)).status).toBe(403);

    const fetched = await api.leagueScripts(4, ADMIN);
    expect(fetched.status).toBe(200);
    const entrants = await fetched.json() as Array<{ id: string; rank: number; scriptCode: string }>;
    expect(entrants).toHaveLength(4);
    expect(entrants[0].scriptCode).toContain('onTick');

    const applied = await api.leagueApply({
      orderedIds: ['official-4', 'official-2', 'official-3', 'official-1'],
      leaguePoints: { 'official-4': 16.5, 'official-2': 11, 'official-3': 7.5, 'official-1': 1 },
      statsDelta: [{ id: 'official-4', winsDelta: 6 }],
    }, ADMIN);
    expect(applied.status).toBe(200);
    const rows = await applied.json() as Array<{ rank: number; id: string; wins: number; leaguePoints: number | null }>;
    expect(rows.slice(0, 4).map((r) => r.id)).toEqual(['official-4', 'official-2', 'official-3', 'official-1']);
    expect(rows[0]).toMatchObject({ wins: 6, leaguePoints: 16.5 });
    expect(rows[1].leaguePoints).toBe(11);
    expect(rows[4].leaguePoints).toBeNull();
  });

  it('issues a one-time challenge token with the challenge script and accepts a legal win once', async () => {
    const api = await start();
    const { challengeToken, scriptCode } = await challenge(api, 3);
    expect(typeof challengeToken).toBe('string');
    expect(scriptCode).toContain('onTick');
    const ok = await api.submit(entry(3, challengeToken));
    expect(ok.status).toBe(201);
    const rows = await ok.json() as Array<{ rank: number; playerName: string }>;
    expect(rows[2]).toMatchObject({ rank: 3, playerName: 'Alice' });
    // The token is consumed: replaying the same submission is rejected.
    const replay = await api.submit(entry(3, challengeToken));
    expect(replay.status).toBe(403);
  });

  it('rejects submissions without a token, with a token for another rank, or with an expired token', async () => {
    let clock = 1_000;
    const api = await start({ now: () => clock, challengeTokenTtlMs: 5_000 });
    expect((await api.submit(entry(2, undefined))).status).toBe(403);
    expect((await api.submit(entry(2, 'forged-token'))).status).toBe(403);
    const { challengeToken } = await challenge(api, 2);
    expect((await api.submit(entry(1, challengeToken))).status).toBe(403);
    clock += 6_000;
    expect((await api.submit(entry(2, challengeToken))).status).toBe(403);
  });

  it('rejects results that are not a legal red victory', async () => {
    const api = await start();
    const { challengeToken } = await challenge(api, 4);
    for (const stats of [null, { ...win, winner: 'blue' }, { ...win, winner: null, draw: true }, { ...win, ticks: 0 }, { ...win, ticks: 99999 }, { ...win, redBaseHp: 0 }]) {
      const response = await api.submit(entry(4, challengeToken, stats));
      expect(response.status).toBe(400);
    }
    // Invalid attempts do not burn the token; a legal win still goes through.
    expect((await api.submit(entry(4, challengeToken))).status).toBe(201);
  });

  it('disables admin mode when ADMIN_TOKEN is not configured', async () => {
    const prev = process.env.ADMIN_TOKEN;
    delete process.env.ADMIN_TOKEN;
    try {
      const api = await start({ adminToken: undefined });
      expect((await api.verifyAdmin('anything')).status).toBe(503);
      expect((await api.reorder(2, 1, 'anything')).status).toBe(403);
    } finally {
      if (prev !== undefined) process.env.ADMIN_TOKEN = prev;
    }
  });

  it('rejects a token whose challenged entry was displaced in the meantime', async () => {
    const api = await start();
    const first = await challenge(api, 5);
    const second = await challenge(api, 5);
    expect((await api.submit(entry(5, first.challengeToken))).status).toBe(201);
    expect((await api.submit(entry(5, second.challengeToken))).status).toBe(409);
  });

  it('issues HttpOnly SameSite=Strict admin session cookies, enforces CSRF headers on mutations, and clears cookie on logout', async () => {
    const api = await start();
    const loginRes = await api.verifyAdmin(ADMIN);
    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('tankscript_admin_session=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');
    const cookiePair = setCookie.split(';')[0];

    // Status check succeeds with the HttpOnly session cookie alone.
    const statusRes = await fetch(`${api.base}/api/admin/status`, { headers: { cookie: cookiePair } });
    expect(await statusRes.json()).toEqual({ isAdmin: true });

    // Cookie-authenticated mutation without the CSRF custom header is blocked.
    const noCsrf = await fetch(`${api.base}/api/leaderboard/reorder`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookiePair },
      body: JSON.stringify({ fromRank: 2, toRank: 1 }),
    });
    expect(noCsrf.status).toBe(403);

    // Cookie-authenticated mutation with x-requested-with succeeds.
    const withCsrf = await fetch(`${api.base}/api/leaderboard/reorder`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookiePair, 'x-requested-with': 'tankscript-arena' },
      body: JSON.stringify({ fromRank: 2, toRank: 1 }),
    });
    expect(withCsrf.status).toBe(200);

    // Logout expires the cookie.
    const logoutRes = await fetch(`${api.base}/api/admin/logout`, {
      method: 'POST',
      headers: { cookie: cookiePair, 'x-requested-with': 'tankscript-arena' },
    });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  it('rate-limits repeated failed admin login attempts with 429 and Retry-After', async () => {
    let clock = 10_000;
    const api = await start({ now: () => clock, adminRateLimitMax: 3, adminRateLimitWindowMs: 60_000 });
    expect((await api.verifyAdmin('bad-1')).status).toBe(401);
    expect((await api.verifyAdmin('bad-2')).status).toBe(401);
    expect((await api.verifyAdmin('bad-3')).status).toBe(401);

    const blocked = await api.verifyAdmin(ADMIN);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);

    // After the window expires, valid login succeeds again.
    clock += 61_000;
    expect((await api.verifyAdmin(ADMIN)).status).toBe(200);
  });

  it('sets strict security headers and blocks untrusted cross-origin CORS preflights', async () => {
    const api = await start();
    const health = await fetch(`${api.base}/api/health`, { headers: { origin: 'https://evil.example' } });
    expect(health.status).toBe(200);
    expect(health.headers.get('access-control-allow-origin')).toBeNull();
    expect(health.headers.get('x-powered-by')).toBeNull();
    expect(health.headers.get('x-content-type-options')).toBe('nosniff');
    expect(health.headers.get('x-frame-options')).toBe('DENY');
    expect(health.headers.get('cache-control')).toBe('no-store');

    const preflight = await fetch(`${api.base}/api/leaderboard`, {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example' },
    });
    expect(preflight.status).toBe(403);
  });
});

function challenge(api: Awaited<ReturnType<typeof start>>, rank: number) { return api.challenge(rank); }
