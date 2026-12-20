import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ChallengeScriptResponse,
  LeaderboardEntry,
  PendingSubmissionItem,
  ScriptHistoryEntry,
  SlotHistoryResponse,
  SubmissionCreateResponse,
} from '@tankscript/shared';
import { createWorkerApp, type WorkerAppOptions } from '../src/app';
import type { Env } from '../src/env.d.ts';
import {
  createTestD1Database,
  createTestEnv,
  createTestExecutionContext,
  type TestD1Database,
} from './d1Adapter';

const ADMIN = 'test-admin-secret';
const BASE = 'https://arena.example.test';
const WIN_STATS = { ticks: 850, winner: 'red' as const, redBaseHp: 2200, blueBaseHp: 0 };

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

  return { db: testDb, env, ctx, app, req, jsonReq, challenge };
}

afterEach(() => {
  vi.restoreAllMocks();
  testDb?.close();
  testDb = null;
});

describe('Guest submissions, Turnstile, rate limits, O(1) code_hash dedupe, moderation & history restore', () => {
  it('verifies Turnstile tokens when TURNSTILE_SECRET is configured and rejects invalid verifications', async () => {
    const api = setup({
      envOverrides: {
        TURNSTILE_SITE_KEY: 'site-key',
        TURNSTILE_SECRET: 'turnstile-secret',
        TURNSTILE_HOSTNAMES: 'arena.example.test',
      },
    });
    const { challengeToken } = await api.challenge(5);
    const baseBody = {
      targetRank: 5,
      contributorName: 'GuestOne',
      scriptName: 'Turnstile Bot',
      modelName: 'Custom-Model-TS',
      thinkingEffort: 'high',
      scriptCode: 'self.onTick = () => ({ actions: [] }); // turnstile-unique-1',
      challengeToken,
      matchStats: WIN_STATS,
    };

    // Missing token -> 403
    expect((await api.jsonReq('/api/submissions', 'POST', baseBody)).status).toBe(403);

    // Mock Turnstile siteverify failure (wrong action)
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, action: 'wrong_action', hostname: 'arena.example.test' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(
      (await api.jsonReq('/api/submissions', 'POST', { ...baseBody, turnstileToken: 'tok-bad-action' })).status,
    ).toBe(403);

    // Mock Turnstile siteverify wrong hostname
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, action: 'leaderboard_submit', hostname: 'evil.example' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(
      (await api.jsonReq('/api/submissions', 'POST', { ...baseBody, turnstileToken: 'tok-bad-host' })).status,
    ).toBe(403);

    // Mock Turnstile siteverify success
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, action: 'leaderboard_submit', hostname: 'arena.example.test' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const ok = await api.jsonReq('/api/submissions', 'POST', { ...baseBody, turnstileToken: 'tok-valid' });
    expect(ok.status).toBe(201);
    const created = (await ok.json()) as SubmissionCreateResponse;
    expect(created).toMatchObject({ ok: true, updated: false, slotExists: false, existingRank: null });
    expect(fetchSpy).toHaveBeenCalledTimes(3);

    // Verify turnstileVerified=true recorded in admin submissions queue
    const queueRes = await api.req('/api/admin/submissions?status=pending', {
      headers: { 'x-admin-token': ADMIN },
    });
    const queue = (await queueRes.json()) as PendingSubmissionItem[];
    expect(queue).toHaveLength(1);
    expect(queue[0].turnstileVerified).toBe(true);
  });

  it('deduplicates against leaderboard via O(1) code_hash index and lazily backfills legacy empty code_hash rows', async () => {
    const api = setup();

    // 1. Direct O(1) indexed hit against seeded rank #1 scriptCode
    const rank1 = await api.challenge(1);
    const dupIndexed = await api.jsonReq('/api/submissions', 'POST', {
      targetRank: 1,
      contributorName: 'Copycat',
      scriptName: 'Clone',
      modelName: 'CloneModel',
      scriptCode: `  ${rank1.scriptCode}  `, // trimmed hash matches rank #1
      challengeToken: rank1.challengeToken,
      matchStats: WIN_STATS,
    });
    expect(dupIndexed.status).toBe(409);
    const dupIndexedBody = (await dupIndexed.json()) as { error: string };
    expect(dupIndexedBody.error).toContain('第 1 名');

    // 2. Simulate legacy rows in production D1 where code_hash is empty string ''
    api.db.raw.prepare("UPDATE leaderboard SET code_hash = '' WHERE rank IN (2, 3)").run();
    const beforeLegacy = api.db.raw
      .prepare("SELECT COUNT(*) AS cnt FROM leaderboard WHERE code_hash = ''")
      .get() as { cnt: number };
    expect(beforeLegacy.cnt).toBe(2);

    // Submit code identical to rank #2 (which currently has empty code_hash)
    const rank2 = await api.challenge(2);
    const dupLegacy = await api.jsonReq('/api/submissions', 'POST', {
      targetRank: 2,
      contributorName: 'LegacyCopy',
      scriptName: 'Clone 2',
      modelName: 'CloneModel2',
      scriptCode: rank2.scriptCode,
      challengeToken: rank2.challengeToken,
      matchStats: WIN_STATS,
    });
    expect(dupLegacy.status).toBe(409);
    expect(((await dupLegacy.json()) as { error: string }).error).toContain('第 2 名');

    // Verify lazy backfill populated BOTH legacy empty rows with accurate SHA-256 hashes
    const remainingLegacy = api.db.raw
      .prepare("SELECT COUNT(*) AS cnt FROM leaderboard WHERE code_hash = ''")
      .get() as { cnt: number };
    expect(remainingLegacy.cnt).toBe(0);

    const row2 = api.db.raw.prepare('SELECT script_code, code_hash FROM leaderboard WHERE rank = 2').get() as {
      script_code: string;
      code_hash: string;
    };
    const expectedHash = createHash('sha256').update(row2.script_code.trim(), 'utf8').digest('hex');
    expect(row2.code_hash).toBe(expectedHash);
  });

  it('merges same-slot pending updates, blocks duplicate queue code, enforces hourly/daily limits, and blocks rejected sources', async () => {
    let clock = Date.UTC(2026, 11, 20, 10, 0, 0);
    const api = setup({ appOptions: { now: () => clock } });

    // Obtain anonymous cookie first
    const cfg = await api.req('/api/config');
    const anonCookie = (cfg.headers.get('set-cookie') ?? '').split(';')[0];
    const guestHeaders = {
      cookie: anonCookie,
      'cf-connecting-ip': '198.51.100.7',
    };

    // 1. First submission (parses @model and @effort from code header)
    const c1 = await api.challenge(3);
    const sub1Res = await api.jsonReq(
      '/api/submissions',
      'POST',
      {
        targetRank: 3,
        contributorName: 'Tester',
        scriptName: 'My Script v1',
        scriptCode: '// @model Claude Opus 5.5\n// @effort xhigh\nself.onTick = () => ({ actions: [] }); // v1',
        challengeToken: c1.challengeToken,
        matchStats: WIN_STATS,
        fingerprintHash: 'fp-device-abc',
      },
      guestHeaders,
    );
    expect(sub1Res.status).toBe(201);
    const sub1 = (await sub1Res.json()) as SubmissionCreateResponse;
    expect(sub1).toMatchObject({ ok: true, updated: false, slotExists: true, existingRank: 3 });

    // 2. Another user submitting the exact same code is rejected with 409 (duplicate in pending queue)
    const cDup = await api.challenge(3);
    const dupQueueRes = await api.jsonReq('/api/submissions', 'POST', {
      targetRank: 3,
      contributorName: 'OtherUser',
      scriptName: 'Stolen',
      modelName: 'OtherModel',
      scriptCode: '// @model Claude Opus 5.5\n// @effort xhigh\nself.onTick = () => ({ actions: [] }); // v1',
      challengeToken: cDup.challengeToken,
      matchStats: WIN_STATS,
    });
    expect(dupQueueRes.status).toBe(409);

    // 3. Same anonymous user submitting for the SAME slot merges/updates the existing pending record (200 updated: true)
    const c2 = await api.challenge(2);
    const sub2Res = await api.jsonReq(
      '/api/submissions',
      'POST',
      {
        targetRank: 2,
        contributorName: 'Tester',
        scriptName: 'My Script v2',
        modelName: 'Claude Opus 5.5',
        thinkingEffort: 'xhigh',
        scriptCode: 'self.onTick = () => ({ actions: [] }); // v2 improved',
        challengeToken: c2.challengeToken,
        matchStats: WIN_STATS,
        fingerprintHash: 'fp-device-abc',
      },
      guestHeaders,
    );
    expect(sub2Res.status).toBe(200);
    const sub2 = (await sub2Res.json()) as SubmissionCreateResponse;
    expect(sub2).toMatchObject({ ok: true, id: sub1.id, updated: true, slotExists: true, existingRank: 3 });

    // 4. Hourly rate limit: 3 distinct rows in last hour -> 4th is 429
    for (let i = 0; i < 2; i += 1) {
      const ch = await api.challenge(4);
      const res = await api.jsonReq(
        '/api/submissions',
        'POST',
        {
          targetRank: 4,
          contributorName: 'Tester',
          scriptName: `Extra ${i}`,
          modelName: `RateModel-${i}`,
          scriptCode: `self.onTick = () => ({ actions: [] }); // rate-${i}`,
          challengeToken: ch.challengeToken,
          matchStats: WIN_STATS,
          fingerprintHash: 'fp-device-abc',
        },
        guestHeaders,
      );
      expect(res.status).toBe(201);
    }
    const cOverHour = await api.challenge(4);
    const overHourRes = await api.jsonReq(
      '/api/submissions',
      'POST',
      {
        targetRank: 4,
        contributorName: 'Tester',
        scriptName: 'Extra 4th',
        modelName: 'RateModel-Over',
        scriptCode: 'self.onTick = () => ({ actions: [] }); // rate-over',
        challengeToken: cOverHour.challengeToken,
        matchStats: WIN_STATS,
      },
      guestHeaders,
    );
    expect(overHourRes.status).toBe(429);

    // 5. Daily rate limit (10/day): advance 2 hours per batch of 3 until reaching 10 created today, then 11th is 429
    for (let batch = 0; batch < 3; batch += 1) {
      clock += 2 * 60 * 60 * 1000;
      const toSend = batch < 2 ? 3 : 1; // total created = 3 + 3 + 3 + 1 = 10
      for (let j = 0; j < toSend; j += 1) {
        const ch = await api.challenge(4);
        const res = await api.jsonReq(
          '/api/submissions',
          'POST',
          {
            targetRank: 4,
            contributorName: 'Tester',
            scriptName: `Day ${batch}-${j}`,
            modelName: `DayModel-${batch}-${j}`,
            scriptCode: `self.onTick = () => ({ actions: [] }); // day-${batch}-${j}`,
            challengeToken: ch.challengeToken,
            matchStats: WIN_STATS,
          },
          guestHeaders,
        );
        expect(res.status).toBe(201);
      }
    }
    const cOverDay = await api.challenge(4);
    const overDayRes = await api.jsonReq(
      '/api/submissions',
      'POST',
      {
        targetRank: 4,
        contributorName: 'Tester',
        scriptName: '11th today',
        modelName: 'DayModel-11',
        scriptCode: 'self.onTick = () => ({ actions: [] }); // day-11',
        challengeToken: cOverDay.challengeToken,
        matchStats: WIN_STATS,
      },
      guestHeaders,
    );
    expect(overDayRes.status).toBe(429);

    // 6. Reject with blockSource: true -> blocks anon_id, ip_hash, and fingerprint_hash
    const rejectRes = await api.jsonReq(
      `/api/admin/submissions/${sub1.id}/reject`,
      'POST',
      { reviewNote: 'Spam bot', blockSource: true },
      { 'x-admin-token': ADMIN },
    );
    expect(rejectRes.status).toBe(200);

    // Even a brand new anon cookie from the same IP OR same fingerprint is blocked with 403
    clock += 25 * 60 * 60 * 1000;
    const cBlockedIp = await api.challenge(4);
    const blockedByIp = await api.jsonReq(
      '/api/submissions',
      'POST',
      {
        targetRank: 4,
        contributorName: 'NewAnon',
        scriptName: 'Sneaky',
        modelName: 'SneakyModel',
        scriptCode: 'self.onTick = () => ({ actions: [] }); // sneaky-ip',
        challengeToken: cBlockedIp.challengeToken,
        matchStats: WIN_STATS,
      },
      { 'cf-connecting-ip': '198.51.100.7' },
    );
    expect(blockedByIp.status).toBe(403);

    const blockedByFp = await api.jsonReq(
      '/api/submissions',
      'POST',
      {
        targetRank: 4,
        contributorName: 'NewAnon2',
        scriptName: 'Sneaky FP',
        modelName: 'SneakyModel2',
        scriptCode: 'self.onTick = () => ({ actions: [] }); // sneaky-fp',
        challengeToken: cBlockedIp.challengeToken,
        matchStats: WIN_STATS,
        fingerprintHash: 'fp-device-abc',
      },
      { 'cf-connecting-ip': '198.51.100.99' },
    );
    expect(blockedByFp.status).toBe(403);
  });

  it('approves guest submission, auto-archives previous slot version, exposes history, and restores with code_hash', async () => {
    const api = setup();

    const ch = await api.challenge(3);
    const originalRank3Id = ch.id;
    const originalRank3ScriptName = ch.scriptName;

    const newCode = 'self.onTick = () => ({ actions: [] }); // claude-opus-5.5-upgraded';
    const createRes = await api.jsonReq('/api/submissions', 'POST', {
      targetRank: 3,
      contributorName: 'CommunityContributor',
      scriptName: '铁壁流场 v2',
      modelName: 'Claude Opus 5.5',
      thinkingEffort: 'xhigh',
      note: 'Improved flanking',
      scriptCode: newCode,
      challengeToken: ch.challengeToken,
      matchStats: WIN_STATS,
    });
    expect(createRes.status).toBe(201);
    const { id: subId } = (await createRes.json()) as SubmissionCreateResponse;

    // Non-admin cannot view or approve submissions
    expect((await api.req('/api/admin/submissions')).status).toBe(403);
    expect((await api.jsonReq(`/api/admin/submissions/${subId}/approve`, 'POST', {})).status).toBe(403);

    // Admin approves submission -> replaces slot and moves to rank 2, archiving previous Claude Opus 5.5 xhigh
    const approveRes = await api.jsonReq(
      `/api/admin/submissions/${subId}/approve`,
      'POST',
      { targetRank: 2, reviewNote: 'Verified locally' },
      { 'x-admin-token': ADMIN },
    );
    expect(approveRes.status).toBe(200);
    const approveBody = (await approveRes.json()) as {
      ok: boolean;
      archivedEntryId: string | null;
      leaderboard: LeaderboardEntry[];
    };
    expect(approveBody.ok).toBe(true);
    expect(approveBody.archivedEntryId).toBe(originalRank3Id);
    expect(approveBody.leaderboard[1]).toMatchObject({
      rank: 2,
      modelName: 'Claude Opus 5.5',
      thinkingEffort: 'xhigh',
      scriptName: '铁壁流场 v2',
      contributorName: 'CommunityContributor',
      historyCount: 1,
    });

    // Approving again returns 409
    expect(
      (await api.jsonReq(`/api/admin/submissions/${subId}/approve`, 'POST', {}, { 'x-admin-token': ADMIN })).status,
    ).toBe(409);

    // Verify approved row persisted code_hash in DB
    const expectedNewHash = createHash('sha256').update(newCode.trim(), 'utf8').digest('hex');
    const dbRow = api.db.raw.prepare('SELECT code_hash FROM leaderboard WHERE rank = 2').get() as { code_hash: string };
    expect(dbRow.code_hash).toBe(expectedNewHash);

    // Public slot history omits scriptCode
    const pubHistoryRes = await api.req('/api/leaderboard/2/history');
    expect(pubHistoryRes.status).toBe(200);
    const pubHistory = (await pubHistoryRes.json()) as SlotHistoryResponse;
    expect(pubHistory.current.scriptName).toBe('铁壁流场 v2');
    expect(pubHistory.history).toHaveLength(1);
    expect(pubHistory.history[0].scriptName).toBe(originalRank3ScriptName);
    expect(pubHistory.history[0]).not.toHaveProperty('scriptCode');

    // Admin history includes scriptCode and supports slot filtering
    const adminHistoryRes = await api.req(
      '/api/admin/history?modelName=Claude%20Opus%205.5&thinkingEffort=xhigh',
      { headers: { 'x-admin-token': ADMIN } },
    );
    expect(adminHistoryRes.status).toBe(200);
    const adminHistory = (await adminHistoryRes.json()) as ScriptHistoryEntry[];
    expect(adminHistory).toHaveLength(1);
    expect(adminHistory[0].scriptCode).toContain('onTick');

    // Restore archived history entry -> archives v2 and brings back v1 with valid code_hash
    const restoreRes = await api.jsonReq(
      `/api/admin/history/${adminHistory[0].id}/restore`,
      'POST',
      {},
      { 'x-admin-token': ADMIN },
    );
    expect(restoreRes.status).toBe(200);
    const restoredBody = (await restoreRes.json()) as { ok: boolean; leaderboard: LeaderboardEntry[] };
    expect(restoredBody.ok).toBe(true);
    expect(restoredBody.leaderboard[1]).toMatchObject({
      rank: 2,
      scriptName: originalRank3ScriptName,
      historyCount: 2,
    });

    const restoredHash = api.db.raw.prepare('SELECT code_hash FROM leaderboard WHERE rank = 2').get() as {
      code_hash: string;
    };
    expect(restoredHash.code_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(restoredHash.code_hash).not.toBe(expectedNewHash);
  });
});
