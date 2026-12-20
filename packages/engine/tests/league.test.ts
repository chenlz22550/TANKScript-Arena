import { describe, expect, it } from 'vitest';
import {
  ArenaEngine,
  BASIC_CAPTURE_SCRIPT,
  SCOUT_ARTILLERY_SCRIPT,
  THREE_LINE_ASSAULT_SCRIPT,
  battleScore,
  computeLeagueStandings,
  createDoubleRoundRobinSchedule,
  createInitialState,
  sanitizeScriptCommands,
  scoreLeagueMatch,
  selectLeagueEntrants,
} from '../src/index';
import type { EndReason, LeagueCandidate, LeagueEntrant, LeagueMatchRecord, ScriptState, Team } from '../src/index';

function match(
  idx: number,
  redId: string,
  blueId: string,
  winner: Team | null,
  reason: EndReason = 'hq-destroyed',
  opts: { draw?: boolean; ticks?: number; redScore?: number; blueScore?: number } = {}
): LeagueMatchRecord {
  const draw = Boolean(opts.draw || winner === null);
  const scored = scoreLeagueMatch({ winner, draw, reason });
  return {
    matchIndex: idx,
    round: 1,
    leg: 1,
    redId,
    blueId,
    winner,
    draw,
    reason,
    ticks: opts.ticks ?? 1000,
    outcomeKind: scored.outcomeKind,
    redPoints: scored.redPoints,
    bluePoints: scored.bluePoints,
    redBattleScore: opts.redScore ?? (winner === 'red' ? 3000 : 1200),
    blueBattleScore: opts.blueScore ?? (winner === 'blue' ? 3000 : 1200),
    redBaseHp: winner === 'blue' && reason === 'hq-destroyed' ? 0 : 2200,
    blueBaseHp: winner === 'red' && reason === 'hq-destroyed' ? 0 : 2200,
    redKills: 15,
    blueKills: 12,
  };
}

describe('league qualification, Berger double round-robin, and 3-2-1-0 fairness ranking', () => {
  it('selects Top-X seats by default and optionally deduplicates duplicate models while keeping official bots distinct', () => {
    const ladder: LeagueCandidate[] = [
      { id: 'e1', rank: 1, playerName: 'Alice', scriptName: 'Alpha', modelName: 'Claude Opus 4.6' },
      { id: 'e2', rank: 2, playerName: 'Bob', scriptName: 'Beta', modelName: 'claude-opus-4.6' },
      { id: 'e3', rank: 3, playerName: 'Carol', scriptName: 'GPT-5.4 Blitz', modelName: '' },
      { id: 'e4', rank: 4, playerName: 'Dave', scriptName: 'Delta', modelName: 'GPT 5.4' },
      { id: 'e5', rank: 5, playerName: 'TANKScript 官方', scriptName: '官方阶梯 AI 1', modelName: '' },
      { id: 'e6', rank: 6, playerName: 'TANKScript 官方', scriptName: '官方阶梯 AI 2', modelName: '' },
    ];

    expect(selectLeagueEntrants(ladder, 4).map((e) => e.id)).toEqual(['e1', 'e2', 'e3', 'e4']);
    expect(selectLeagueEntrants(ladder, 4, { deduplicateModels: true }).map((e) => e.id)).toEqual(['e1', 'e3', 'e5', 'e6']);
  });

  it('generates an exact, Red/Blue-balanced double round-robin schedule for both even and odd N', () => {
    for (const n of [4, 5, 6, 8, 10]) {
      const ids = Array.from({ length: n }, (_, i) => `m${i + 1}`);
      const fixtures = createDoubleRoundRobinSchedule(ids);
      expect(fixtures).toHaveLength(n * (n - 1));

      const seenOrdered = new Set<string>();
      const redCount = new Map<string, number>();
      const blueCount = new Map<string, number>();
      const leg1Red = new Map<string, number>();
      const leg1Blue = new Map<string, number>();
      const byRound = new Map<number, Set<string>>();

      for (const f of fixtures) {
        expect(f.redId).not.toBe(f.blueId);
        const key = `${f.redId}->${f.blueId}`;
        expect(seenOrdered.has(key)).toBe(false);
        seenOrdered.add(key);

        redCount.set(f.redId, (redCount.get(f.redId) ?? 0) + 1);
        blueCount.set(f.blueId, (blueCount.get(f.blueId) ?? 0) + 1);
        if (f.leg === 1) {
          leg1Red.set(f.redId, (leg1Red.get(f.redId) ?? 0) + 1);
          leg1Blue.set(f.blueId, (leg1Blue.get(f.blueId) ?? 0) + 1);
        }

        const roundPlayers = byRound.get(f.round) ?? new Set<string>();
        expect(roundPlayers.has(f.redId)).toBe(false);
        expect(roundPlayers.has(f.blueId)).toBe(false);
        roundPlayers.add(f.redId);
        roundPlayers.add(f.blueId);
        byRound.set(f.round, roundPlayers);
      }

      for (const id of ids) {
        expect(redCount.get(id)).toBe(n - 1);
        expect(blueCount.get(id)).toBe(n - 1);
        expect(Math.abs((leg1Red.get(id) ?? 0) - (leg1Blue.get(id) ?? 0))).toBeLessThanOrEqual(1);
      }
    }
  });

  it('maintains the 3.0 constant-sum invariant and rewards KO victory over time-limit narrow win across 2 legs', () => {
    const ko = scoreLeagueMatch({ winner: 'red', reason: 'hq-destroyed' });
    const timeout = scoreLeagueMatch({ winner: 'blue', reason: 'timeout' });
    const decision = scoreLeagueMatch({ winner: 'blue', reason: 'time-limit' });
    const draw = scoreLeagueMatch({ winner: null, draw: true, reason: 'time-limit' });

    for (const s of [ko, timeout, decision, draw]) {
      expect(s.redPoints + s.bluePoints).toBe(3);
      expect(s.redPointsX2 + s.bluePointsX2).toBe(6);
    }

    const entrants = [
      { id: 'A', seedRank: 2, playerName: 'P1', scriptName: 'Aggro KO' },
      { id: 'B', seedRank: 1, playerName: 'P2', scriptName: 'Staller' },
    ];
    // Leg 1: A obliterates B's HQ (3:0). Leg 2: B stalls to 3000 ticks and wins on time-limit (B gets 2, A gets 1).
    const standings = computeLeagueStandings(entrants, [
      match(0, 'A', 'B', 'red', 'hq-destroyed', { ticks: 920 }),
      match(1, 'B', 'A', 'red', 'time-limit', { ticks: 3000, redScore: 1510, blueScore: 1495 }),
    ]);
    expect(standings[0]).toMatchObject({ id: 'A', leagueRank: 1, points: 4, koWins: 1, decisionLosses: 1, rankDelta: 1 });
    expect(standings[1]).toMatchObject({ id: 'B', leagueRank: 2, points: 2, decisionWins: 1, koLosses: 1, rankDelta: -1 });
  });

  it('breaks ties deterministically via Net BattleScore first, then Head-to-Head and Sonneborn-Berger', () => {
    // Case 1: A and B tie on total points (7 pts each); A won H2H, but B has higher overall net BattleScore -> B ranks ahead of A.
    const entrants3 = [
      { id: 'A', seedRank: 3, playerName: 'P', scriptName: 'A' },
      { id: 'B', seedRank: 1, playerName: 'P', scriptName: 'B' },
      { id: 'C', seedRank: 2, playerName: 'P', scriptName: 'C' },
    ];
    const netTable = computeLeagueStandings(entrants3, [
      match(0, 'A', 'B', 'red', 'hq-destroyed', { redScore: 2000, blueScore: 1000 }), // A +3, net +1000 / B -1000
      match(1, 'B', 'A', 'red', 'time-limit', { redScore: 1600, blueScore: 1500 }),   // B +2, A +1, net B +100 / A -100
      match(2, 'B', 'C', 'red', 'hq-destroyed', { redScore: 4500, blueScore: 800 }),  // B +3, net +3700
      match(3, 'C', 'B', 'blue', 'time-limit', { redScore: 1300, blueScore: 1400 }),  // B +2, C +1, net B +100 (B total net +2900)
      match(4, 'A', 'C', 'red', 'hq-destroyed', { redScore: 2000, blueScore: 1000 }), // A +3, net +1000
      match(5, 'C', 'A', 'red', 'hq-destroyed', { redScore: 2000, blueScore: 1000 }), // C +3, A +0, net A -1000 (A total net +900)
    ]);
    expect(netTable[0].id).toBe('B');
    expect(netTable[0].points).toBe(7);
    expect(netTable[1].id).toBe('A');
    expect(netTable[1].points).toBe(7);
    expect(netTable[0].netBattleScore).toBeGreaterThan(netTable[1].netBattleScore);
    expect(netTable[0].tiebreakOverNext).toBe('net-score');

    // Case 2: Equal points AND equal net BattleScore -> falls back to Head-to-Head.
    const h2hTable = computeLeagueStandings(entrants3, [
      match(0, 'A', 'B', 'red', 'hq-destroyed', { redScore: 2000, blueScore: 1000 }), // A +3, net +1000 / B -1000
      match(1, 'B', 'A', 'red', 'time-limit', { redScore: 1600, blueScore: 1500 }),   // B +2, A +1, net B +100 / A -100
      match(2, 'B', 'C', 'red', 'hq-destroyed', { redScore: 2700, blueScore: 1000 }), // B +3, net +1700
      match(3, 'C', 'B', 'blue', 'time-limit', { redScore: 1300, blueScore: 1400 }),  // B +2, C +1, net B +100 (B total net +900)
      match(4, 'A', 'C', 'red', 'hq-destroyed', { redScore: 2000, blueScore: 1000 }), // A +3, net +1000
      match(5, 'C', 'A', 'red', 'hq-destroyed', { redScore: 2000, blueScore: 1000 }), // C +3, A +0, net A -1000 (A total net +900)
    ]);
    expect(h2hTable[0].id).toBe('A');
    expect(h2hTable[1].id).toBe('B');
    expect(h2hTable[0].netBattleScore).toBe(h2hTable[1].netBattleScore);
    expect(h2hTable[0].tiebreakOverNext).toBe('h2h');

    // Case 3: Equal points, equal net BattleScore, and neutral H2H -> broken by Sonneborn-Berger.
    const entrants4 = [
      { id: 'Boss', seedRank: 1, playerName: 'P', scriptName: 'Boss' },
      { id: 'GiantKiller', seedRank: 4, playerName: 'P', scriptName: 'GiantKiller' },
      { id: 'Bully', seedRank: 2, playerName: 'P', scriptName: 'Bully' },
      { id: 'Minnow', seedRank: 3, playerName: 'P', scriptName: 'Minnow' },
    ];
    const sbTable = computeLeagueStandings(entrants4, [
      match(0, 'Boss', 'Bully', 'red', 'hq-destroyed'), // Bully -1800
      match(1, 'Boss', 'Minnow', 'red', 'hq-destroyed'),
      match(2, 'Boss', 'GiantKiller', 'red', 'hq-destroyed'), // GK -1800
      match(3, 'GiantKiller', 'Boss', 'red', 'hq-destroyed'), // GK +1800
      match(4, 'GiantKiller', 'Bully', null, 'time-limit', { draw: true, redScore: 1500, blueScore: 1500 }),
      match(5, 'Bully', 'Minnow', 'red', 'hq-destroyed', { redScore: 2000, blueScore: 700 }), // Bully +1300 => total -500
      match(6, 'Minnow', 'GiantKiller', 'red', 'hq-destroyed', { redScore: 2000, blueScore: 1500 }), // GK -500 => total -500
    ]);
    expect(sbTable.map((r) => r.id)).toEqual(['Boss', 'GiantKiller', 'Bully', 'Minnow']);
    expect(sbTable[1].points).toBe(4.5);
    expect(sbTable[2].points).toBe(4.5);
    expect(sbTable[1].netBattleScore).toBe(sbTable[2].netBattleScore);
    expect(sbTable[1].sonnebornBerger).toBeGreaterThan(sbTable[2].sonnebornBerger);
    expect(sbTable[1].tiebreakOverNext).toBe('sb');
  });

  it('runs an end-to-end 3-model double round-robin simulation on ArenaEngine with constant-sum points', () => {
    const compile = (code: string) => {
      const sandbox = Object.create(null) as { onTick?: unknown };
      const fn = new Function('self', `${code}\n;return self.onTick ?? (typeof onTick === 'function' ? onTick : undefined);`)(sandbox);
      return fn as (s: ScriptState) => unknown;
    };
    const entrants: LeagueEntrant[] = [
      { id: 'basic', rank: 1, seedRank: 1, playerName: 'Official', scriptName: '基础主动抢点', scriptCode: BASIC_CAPTURE_SCRIPT },
      { id: 'artillery', rank: 2, seedRank: 2, playerName: 'Official', scriptName: '侦察+重炮协同', scriptCode: SCOUT_ARTILLERY_SCRIPT },
      { id: 'line', rank: 3, seedRank: 3, playerName: 'Official', scriptName: '三线协同总攻', scriptCode: THREE_LINE_ASSAULT_SCRIPT },
    ];
    const byId = new Map(entrants.map((e) => [e.id, e]));
    const fixtures = createDoubleRoundRobinSchedule(entrants.map((e) => e.id));
    expect(fixtures).toHaveLength(6);

    const records: LeagueMatchRecord[] = fixtures.map((f) => {
      const engine = new ArenaEngine(createInitialState(1000));
      const redTick = compile(byId.get(f.redId)!.scriptCode);
      const blueTick = compile(byId.get(f.blueId)!.scriptCode);
      while (!engine.state.finished) {
        const rc = sanitizeScriptCommands(redTick(engine.getScriptState('red')));
        const bc = sanitizeScriptCommands(blueTick(engine.getScriptState('blue')));
        engine.step({ red: rc, blue: bc });
      }
      const s = engine.state;
      const reason = s.endReason ?? 'time-limit';
      const scored = scoreLeagueMatch({ winner: s.winner, draw: s.draw, reason });
      return {
        matchIndex: f.matchIndex,
        round: f.round,
        leg: f.leg,
        redId: f.redId,
        blueId: f.blueId,
        winner: s.winner,
        draw: s.draw,
        reason,
        ticks: s.tick,
        outcomeKind: scored.outcomeKind,
        redPoints: scored.redPoints,
        bluePoints: scored.bluePoints,
        redBattleScore: battleScore(s, 'red'),
        blueBattleScore: battleScore(s, 'blue'),
        redBaseHp: Math.max(0, Math.round(s.bases.red.hp)),
        blueBaseHp: Math.max(0, Math.round(s.bases.blue.hp)),
        redKills: s.stats.red.kills,
        blueKills: s.stats.blue.kills,
      };
    });

    const standings = computeLeagueStandings(entrants, records);
    expect(standings).toHaveLength(3);
    expect(standings.map((r) => r.leagueRank)).toEqual([1, 2, 3]);
    for (const row of standings) {
      expect(row.played).toBe(4);
      expect(row.redPoints + row.bluePoints).toBe(row.points);
    }
    // Constant-sum theorem: 6 matches * 3.0 pts = 18.0 total points across all standings rows.
    const totalPts = standings.reduce((sum, r) => sum + r.points, 0);
    expect(totalPts).toBe(18);
  });
});
