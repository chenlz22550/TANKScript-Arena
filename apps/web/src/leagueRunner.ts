import {
  MAX_TICKS,
  battleScore,
  computeLeagueStandings,
  createDoubleRoundRobinSchedule,
  scoreLeagueMatch,
} from '@tankscript/engine';
import type {
  LeagueEntrant,
  LeagueFixture,
  LeagueMatchRecord,
  LeagueStandingRow,
} from '@tankscript/engine';
import { ArenaController } from './arenaController';

export interface ActiveLeagueMatch {
  matchIndex: number;
  round: number;
  leg: 1 | 2;
  redId: string;
  blueId: string;
  tick: number;
}

export interface LeagueProgressSnapshot {
  completed: number;
  total: number;
  concurrency: number;
  elapsedMs: number;
  inFlight: ActiveLeagueMatch[];
  latestMatch: LeagueMatchRecord | null;
  matches: LeagueMatchRecord[];
  standings: LeagueStandingRow[];
}

export interface RunLeagueOptions {
  entrants: LeagueEntrant[];
  /** Custom fixture list (e.g. a one-vs-many gauntlet). Defaults to a full double round-robin over `entrants`. */
  fixtures?: LeagueFixture[];
  maxTicks?: number;
  concurrency?: number;
  watchdogMs?: number;
  signal?: AbortSignal;
  onProgress?: (snapshot: LeagueProgressSnapshot) => void;
}

/**
 * Runs a single match with strict sandbox isolation: red and blue scripts execute in separate
 * dedicated Web Workers (never sharing a JS realm with each other or with ArenaEngine), and both
 * workers are terminated immediately when the match finishes so state or prototype mutations can
 * never leak across matches.
 */
async function runIsolatedMatch(
  fixture: LeagueFixture,
  redCode: string,
  blueCode: string,
  maxTicks: number,
  signal?: AbortSignal,
  onTick?: (tick: number) => void
): Promise<LeagueMatchRecord> {
  const started = performance.now();
  const controller = new ArenaController(redCode, blueCode, maxTicks);
  const onAbort = () => controller.dispose();
  signal?.addEventListener('abort', onAbort, { once: true });
  let lastReportedTick = 0;

  try {
    while (!controller.engine.state.finished) {
      if (signal?.aborted) throw new DOMException('League aborted', 'AbortError');
      await controller.stepBatch(24, 24);
      const currentTick = controller.engine.state.tick;
      if (currentTick - lastReportedTick >= 100 && !controller.engine.state.finished) {
        lastReportedTick = currentTick;
        onTick?.(currentTick);
      }
      // Yield to keep UI responsive when multiple isolated matches run concurrently.
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    }

    const s = controller.engine.state;
    const reason = s.endReason ?? 'time-limit';
    const scored = scoreLeagueMatch({ winner: s.winner, draw: s.draw, reason });
    return {
      matchIndex: fixture.matchIndex,
      round: fixture.round,
      leg: fixture.leg,
      redId: fixture.redId,
      blueId: fixture.blueId,
      winner: s.winner,
      draw: s.draw,
      reason,
      ticks: Math.max(1, s.tick),
      outcomeKind: scored.outcomeKind,
      redPoints: scored.redPoints,
      bluePoints: scored.bluePoints,
      redBattleScore: battleScore(s, 'red'),
      blueBattleScore: battleScore(s, 'blue'),
      redBaseHp: Math.max(0, Math.round(s.bases.red.hp)),
      blueBaseHp: Math.max(0, Math.round(s.bases.blue.hp)),
      redKills: s.stats.red.kills,
      blueKills: s.stats.blue.kills,
      durationMs: Math.round(performance.now() - started),
    };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    controller.dispose();
  }
}

export async function runLeagueTournament(options: RunLeagueOptions): Promise<LeagueProgressSnapshot> {
  const { entrants, maxTicks = MAX_TICKS, signal, onProgress } = options;
  const entrantMap = new Map(entrants.map((e) => [e.id, e]));
  const fixtures = options.fixtures ?? createDoubleRoundRobinSchedule(entrants.map((e) => e.id));
  const total = fixtures.length;
  const startedAt = performance.now();

  const hw = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 4;
  // Each match spawns 2 isolated workers (red + blue), so cap concurrent matches sensibly.
  const defaultConcurrency = Math.max(2, Math.min(4, Math.floor(hw / 2) || 2));
  const concurrency = Math.max(1, Math.min(options.concurrency ?? defaultConcurrency, Math.max(1, total)));

  const completedMatches: LeagueMatchRecord[] = [];
  const activeByMatch = new Map<number, ActiveLeagueMatch>();
  let latestMatch: LeagueMatchRecord | null = null;

  const emitProgress = () => {
    const sortedMatches = [...completedMatches].sort((a, b) => a.matchIndex - b.matchIndex);
    const snapshot: LeagueProgressSnapshot = {
      completed: completedMatches.length,
      total,
      concurrency,
      elapsedMs: Math.max(1, Math.round(performance.now() - startedAt)),
      inFlight: [...activeByMatch.values()].sort((a, b) => a.matchIndex - b.matchIndex),
      latestMatch,
      matches: sortedMatches,
      standings: computeLeagueStandings(entrants, sortedMatches),
    };
    onProgress?.(snapshot);
    return snapshot;
  };

  // Emit initial 0-match standings immediately so the UI populates before match 1 finishes.
  const initial = emitProgress();
  if (total === 0) return initial;

  if (signal?.aborted) {
    throw new DOMException('League aborted', 'AbortError');
  }

  let cursor = 0;

  const runSlot = async (): Promise<void> => {
    while (cursor < fixtures.length) {
      if (signal?.aborted) throw new DOMException('League aborted', 'AbortError');
      const fixture = fixtures[cursor++];
      activeByMatch.set(fixture.matchIndex, {
        matchIndex: fixture.matchIndex,
        round: fixture.round,
        leg: fixture.leg,
        redId: fixture.redId,
        blueId: fixture.blueId,
        tick: 0,
      });
      emitProgress();

      const red = entrantMap.get(fixture.redId)!;
      const blue = entrantMap.get(fixture.blueId)!;
      const record = await runIsolatedMatch(
        fixture,
        red.scriptCode,
        blue.scriptCode,
        maxTicks,
        signal,
        (tick) => {
          const entry = activeByMatch.get(fixture.matchIndex);
          if (entry) {
            entry.tick = tick;
            emitProgress();
          }
        }
      );

      activeByMatch.delete(fixture.matchIndex);
      completedMatches.push(record);
      latestMatch = record;
      emitProgress();
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => runSlot()));
  return emitProgress();
}
