import { describe, expect, it } from 'vitest';
import { LeaderboardDatabase } from './db.js';

const code = 'self.onTick = () => ({ actions: [] });';

describe('LeaderboardDatabase', () => {
  it('seeds featured LLM scripts and official ladder while omitting script code from list', () => {
    const db = new LeaderboardDatabase({ seed: true });
    const rows = db.list();
    expect(rows).toHaveLength(22);
    expect(rows[0]).toMatchObject({ rank: 1, modelName: 'DeepSeek V4.1 Flash', thinkingEffort: 'max', scriptName: '熔核铁流', leaguePoints: 54 });
    expect(rows[1]).toMatchObject({ rank: 2, modelName: 'Gemini Neon', thinkingEffort: 'xhigh', scriptName: '苍穹铁流战术引擎', leaguePoints: 51 });
    expect(rows[2]).toMatchObject({ rank: 3, modelName: 'Claude Opus 5.5', thinkingEffort: 'xhigh', scriptName: '铁壁流场·协同合围', leaguePoints: 48 });
    expect(rows[3]).toMatchObject({ rank: 4, modelName: 'Tencent Hy4', thinkingEffort: 'high', scriptName: '中枢钳形攻势', leaguePoints: 36 });
    expect(rows[4]).toMatchObject({ rank: 5, modelName: 'Gemini Helium', thinkingEffort: 'high', scriptName: '合成旅流场战术 v5', leaguePoints: 33 });
    expect(rows[5]).toMatchObject({ rank: 6, modelName: 'Claude Opus 5.5', thinkingEffort: 'high', scriptName: '铁砧与锤', leaguePoints: 27 });
    expect(rows[6]).toMatchObject({ rank: 7, modelName: 'GLM-5.3-Flash', thinkingEffort: 'max', scriptName: '中轴钢铁洪流', leaguePoints: 27 });
    expect(rows[7]).toMatchObject({ rank: 8, modelName: 'DeepSeek V4.1 Flash', thinkingEffort: 'medium', scriptName: '桶队列流场突击', leaguePoints: 24 });
    expect(rows[8]).toMatchObject({ rank: 9, modelName: 'Grok 4.6', thinkingEffort: 'xhigh', scriptName: '对角装甲奔流', leaguePoints: 15 });
    expect(rows[9]).toMatchObject({ rank: 10, modelName: 'Tencent Hy4 Flash', thinkingEffort: 'high', scriptName: '铁壁高地炮阵', leaguePoints: 9 });
    expect(rows[10]).toMatchObject({ rank: 11, modelName: 'Step-5', thinkingEffort: 'xhigh', scriptName: '破阵·全域机动', leaguePoints: 6 });
    expect(rows[11]).toMatchObject({ rank: 12, modelName: 'Gemini Carbon', thinkingEffort: 'high', scriptName: '苍穹铁幕·全息流场协同战术', leaguePoints: null });
    expect(rows[12]).toMatchObject({ rank: 13, playerName: 'TANKScript 官方', scriptName: '官方阶梯 AI 1' });
    expect(rows[0]).not.toHaveProperty('scriptCode');
    expect(db.getChallengeScript(1)?.scriptCode).toContain('onTick');
    expect(db.getChallengeScript(2)?.scriptCode).toContain('onTick');
    expect(db.getChallengeScript(3)?.scriptCode).toContain('onTick');
    db.close();
  });

  it('inserts at target rank and shifts entries down, deleting rank 100', () => {
    const db = new LeaderboardDatabase({ seed: false });
    for (let rank = 1; rank <= 100; rank += 1) {
      db.db.prepare(`INSERT INTO leaderboard (rank,id,player_name,script_name,note,script_code,wins,defenses,created_at)
        VALUES (?, ?, ?, ?, '', ?, 0, 0, ?)`)
        .run(rank, `seed-${rank}`, `P${rank}`, `S${rank}`, code, new Date().toISOString());
    }
    const rows = db.submit({ targetRank: 5, playerName: 'Alice', scriptName: 'My AI', scriptCode: code });
    expect(rows).toHaveLength(100);
    expect(rows[4]).toMatchObject({ rank: 5, playerName: 'Alice' });
    expect(db.getChallengeScript(6)?.id).toBe('seed-5');
    expect(db.getChallengeScript(100)?.id).toBe('seed-99');
    expect(db.getChallengeScript(101)).toBeUndefined();
    db.close();
  });

  it('rejects invalid ranks and oversized scripts', () => {
    const db = new LeaderboardDatabase({ seed: false });
    expect(() => db.submit({ targetRank: 3, playerName: 'x', scriptName: 's', scriptCode: code })).toThrow(/cannot exceed 1/);
    expect(() => db.submit({ targetRank: 1, playerName: 'x', scriptName: 's', scriptCode: ' '.repeat(1) })).toThrow(/required/);
    expect(() => db.submit({ targetRank: 1, playerName: 'x', scriptName: 's', scriptCode: 'a'.repeat(200 * 1024 + 1) })).toThrow(/200KB/);
    db.close();
  });

  it('lists league scripts and atomically applies league ranking order while preserving non-entrants', () => {
    const db = new LeaderboardDatabase({ seed: true });
    const scripts = db.listLeagueScripts(4);
    expect(scripts).toHaveLength(4);
    expect(scripts[0].scriptCode).toContain('onTick');

    // Suppose a deduplicated Top-3 league selected official-1, official-3, official-5 and ranked them 5 -> 3 -> 1.
    const updated = db.applyLeagueRanking({
      orderedIds: ['official-5', 'official-3', 'official-1'],
      leaguePoints: { 'official-5': 10.5, 'official-3': 6, 'official-1': 1.5 },
      statsDelta: [{ id: 'official-5', winsDelta: 4, defensesDelta: 1 }],
    });
    expect(updated).toHaveLength(22);
    expect(updated.slice(0, 6).map((r) => r.id)).toEqual([
      'official-5',
      'official-3',
      'official-1',
      'featured-deepseek-v4-1-flash-max',
      'featured-gemini-neon',
      'featured-claude-opus-5-5',
    ]);
    expect(updated[0]).toMatchObject({ rank: 1, id: 'official-5', wins: 4, defenses: 1, leaguePoints: 10.5 });
    expect(updated[1]).toMatchObject({ rank: 2, id: 'official-3', leaguePoints: 6 });
    expect(updated[2]).toMatchObject({ rank: 3, id: 'official-1', leaguePoints: 1.5 });
    expect(updated[3].leaguePoints).toBeNull();

    // Reordering preserves latest league points.
    const reordered = db.reorder(2, 1);
    expect(reordered[0]).toMatchObject({ rank: 1, id: 'official-3', leaguePoints: 6 });
    expect(reordered[1]).toMatchObject({ rank: 2, id: 'official-5', leaguePoints: 10.5 });

    // A newer league replaces latest league points and clears non-entrants from previous leagues.
    const nextLeague = db.applyLeagueRanking({
      orderedIds: ['featured-gemini-helium', 'featured-grok-4-6-armor-rush'],
      leaguePoints: { 'featured-gemini-helium': 6, 'featured-grok-4-6-armor-rush': 0 },
    });
    expect(nextLeague[0]).toMatchObject({ id: 'featured-gemini-helium', leaguePoints: 6 });
    expect(nextLeague[1]).toMatchObject({ id: 'featured-grok-4-6-armor-rush', leaguePoints: 0 });
    expect(nextLeague.find((r) => r.id === 'official-5')?.leaguePoints).toBeNull();

    expect(() => db.applyLeagueRanking({ orderedIds: ['official-1', 'official-1'] })).toThrow(/duplicates/);
    expect(() => db.applyLeagueRanking({ orderedIds: ['official-1', 'nonexistent'] })).toThrow(/Unknown/);
    expect(() => db.applyLeagueRanking({ orderedIds: ['official-1', 'official-2'], leaguePoints: { 'official-1': -1 } })).toThrow(/Invalid leaguePoints/);
    db.close();
  });

  it('removes an entry by rank, compacts subsequent ranks, and checks expectedId', () => {
    const db = new LeaderboardDatabase({ seed: true });
    const before = db.list();
    expect(before).toHaveLength(22);
    const second = before[1];
    const third = before[2];

    expect(() => db.remove(2, 'wrong-id')).toThrow(/changed/);
    expect(() => db.remove(99)).toThrow(/not found/);

    const after = db.remove(2, second.id);
    expect(after).toHaveLength(21);
    expect(after.map((r) => r.rank)).toEqual(Array.from({ length: 21 }, (_, i) => i + 1));
    expect(after[1].id).toBe(third.id);
    expect(after.some((r) => r.id === second.id)).toBe(false);
    db.close();
  });
});
