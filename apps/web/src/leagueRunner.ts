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
import type { LeagueWorkerEvent, LeagueWorkerJob } from './leagueWorker';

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
 * Fallback match runner using two isolated ResidentScriptWorkers (`ArenaController`).
 * Invoked only when a single-worker fast match hangs (e.g. a rogue `while(true)` loop),
 * so the offending script hits its 15-consecutive-tick timeout cleanly while the opponent wins by KO.
 */
async function runIsolatedFallbackMatch(
  fixture: LeagueFixture,
  redCode: string,
  blueCode: string,
  signal?: AbortSignal
): Promise<LeagueMatchRecord> {
  const started = performance.now();
  const controller = new ArenaController(redCode, blueCode);
  try {
    while (!controller.engine.state.finished) {
      if (signal?.aborted) throw new DOMException('League aborted', 'AbortError');
      await controller.stepBatch(32, 32);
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
    controller.dispose();
  }
}

export async function runLeagueTournament(options: RunLeagueOptions): Promise<LeagueProgressSnapshot> {
  const { entrants, maxTicks = MAX_TICKS, watchdogMs = 4500, signal, onProgress } = options;
  const entrantMap = new Map(entrants.map((e) => [e.id, e]));
  const fixtures = options.fixtures ?? createDoubleRoundRobinSchedule(entrants.map((e) => e.id));
  const total = fixtures.length;
  const startedAt = performance.now();

  const hw = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 4;
  const concurrency = Math.max(1, Math.min(options.concurrency ?? Math.max(2, Math.min(6, hw - 1 || 4)), Math.max(1, total)));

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

  let cursor = 0;
  const liveWorkers = new Set<Worker>();
  const fallbackPromises: Promise<void>[] = [];

  return new Promise<LeagueProgressSnapshot>((resolve, reject) => {
    let settled = false;

    const cleanupAll = () => {
      for (const w of liveWorkers) w.terminate();
      liveWorkers.clear();
    };

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanupAll();
      reject(err);
    };

    const checkDone = () => {
      if (settled) return;
      if (completedMatches.length >= total) {
        settled = true;
        cleanupAll();
        resolve(emitProgress());
      }
    };

    if (signal?.aborted) {
      fail(new DOMException('League aborted', 'AbortError'));
      return;
    }
    signal?.addEventListener(
      'abort',
      () => fail(new DOMException('League aborted', 'AbortError')),
      { once: true }
    );

    const recordCompleted = (record: LeagueMatchRecord) => {
      if (settled) return;
      activeByMatch.delete(record.matchIndex);
      completedMatches.push(record);
      latestMatch = record;
      emitProgress();
      checkDone();
    };

    const spawnPoolSlot = () => {
      if (settled) return;
      const worker = new Worker(new URL('./leagueWorker.ts', import.meta.url), { type: 'module' });
      liveWorkers.add(worker);
      let currentFixture: LeagueFixture | null = null;
      let watchdogTimer: number | null = null;

      const clearWatchdog = () => {
        if (watchdogTimer !== null) {
          window.clearTimeout(watchdogTimer);
          watchdogTimer = null;
        }
      };

      const armWatchdog = (fixture: LeagueFixture) => {
        clearWatchdog();
        watchdogTimer = window.setTimeout(() => {
          if (settled || currentFixture?.matchIndex !== fixture.matchIndex) return;
          // Worker hung (infinite loop in one of the two scripts): terminate, replace slot, and isolate culprit.
          liveWorkers.delete(worker);
          worker.terminate();
          currentFixture = null;
          spawnPoolSlot();

          const red = entrantMap.get(fixture.redId)!;
          const blue = entrantMap.get(fixture.blueId)!;
          const p = runIsolatedFallbackMatch(fixture, red.scriptCode, blue.scriptCode, signal)
            .then((rec) => recordCompleted(rec))
            .catch((err) => fail(err));
          fallbackPromises.push(p);
        }, watchdogMs);
      };

      const dispatchNext = () => {
        if (settled) return;
        if (cursor >= fixtures.length) {
          clearWatchdog();
          liveWorkers.delete(worker);
          worker.terminate();
          return;
        }
        const fixture = fixtures[cursor++];
        currentFixture = fixture;
        activeByMatch.set(fixture.matchIndex, {
          matchIndex: fixture.matchIndex,
          round: fixture.round,
          leg: fixture.leg,
          redId: fixture.redId,
          blueId: fixture.blueId,
          tick: 0,
        });
        armWatchdog(fixture);
        const red = entrantMap.get(fixture.redId)!;
        const blue = entrantMap.get(fixture.blueId)!;
        const job: LeagueWorkerJob = {
          type: 'run-match',
          fixture,
          redCode: red.scriptCode,
          blueCode: blue.scriptCode,
          maxTicks,
        };
        worker.postMessage(job);
      };

      worker.onmessage = (event: MessageEvent<LeagueWorkerEvent>) => {
        if (settled) return;
        const msg = event.data;
        if (!msg) return;
        if (msg.type === 'heartbeat') {
          if (currentFixture && msg.matchIndex === currentFixture.matchIndex) {
            armWatchdog(currentFixture);
            const entry = activeByMatch.get(msg.matchIndex);
            if (entry) entry.tick = msg.tick;
          }
          return;
        }
        if (msg.type === 'match-done') {
          clearWatchdog();
          currentFixture = null;
          recordCompleted(msg.record);
          dispatchNext();
          return;
        }
        if (msg.type === 'worker-error') {
          const failedFixture = currentFixture;
          clearWatchdog();
          currentFixture = null;
          if (failedFixture) {
            const red = entrantMap.get(failedFixture.redId)!;
            const blue = entrantMap.get(failedFixture.blueId)!;
            void runIsolatedFallbackMatch(failedFixture, red.scriptCode, blue.scriptCode, signal)
              .then((rec) => recordCompleted(rec))
              .catch((err) => fail(err));
          }
          dispatchNext();
        }
      };

      worker.onerror = () => {
        const failedFixture = currentFixture;
        clearWatchdog();
        liveWorkers.delete(worker);
        worker.terminate();
        currentFixture = null;
        if (settled) return;
        spawnPoolSlot();
        if (failedFixture) {
          const red = entrantMap.get(failedFixture.redId)!;
          const blue = entrantMap.get(failedFixture.blueId)!;
          void runIsolatedFallbackMatch(failedFixture, red.scriptCode, blue.scriptCode, signal)
            .then((rec) => recordCompleted(rec))
            .catch((err) => fail(err));
        }
      };

      dispatchNext();
    };

    for (let i = 0; i < concurrency; i++) {
      spawnPoolSlot();
    }
  });
}
