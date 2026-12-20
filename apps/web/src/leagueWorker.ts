/// <reference lib="webworker" />

import {
  ArenaEngine,
  MAX_TICKS,
  battleScore,
  createInitialState,
  sanitizeScriptCommands,
  scoreLeagueMatch,
} from '@tankscript/engine';
import type { EndReason, LeagueFixture, LeagueMatchRecord, ScriptCommands, ScriptState, Team } from '@tankscript/engine';

export interface LeagueWorkerJob {
  type: 'run-match';
  fixture: LeagueFixture;
  redCode: string;
  blueCode: string;
  maxTicks?: number;
}

export type LeagueWorkerEvent =
  | { type: 'heartbeat'; matchIndex: number; tick: number; maxTicks: number }
  | { type: 'match-done'; record: LeagueMatchRecord }
  | { type: 'worker-error'; matchIndex: number; message: string };

const workerScope = self as DedicatedWorkerGlobalScope;
const post: (message: LeagueWorkerEvent) => void = workerScope.postMessage.bind(workerScope);

const SENSITIVE_GLOBALS = [
  'postMessage', 'onmessage', 'onmessageerror', 'onerror', 'close', 'addEventListener', 'removeEventListener', 'dispatchEvent',
  'navigator', 'location', 'origin', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'requestAnimationFrame',
  'indexedDB', 'caches', 'fetch', 'XMLHttpRequest', 'WebSocket', 'WebTransport', 'EventSource', 'importScripts',
  'Worker', 'SharedWorker', 'BroadcastChannel', 'MessageChannel', 'MessagePort', 'FileReader', 'FileReaderSync', 'Request', 'Response',
] as const;

function blocked(name: string) {
  return function blockedApi() {
    throw new Error(`${name} is disabled inside TANKScript Arena sandbox`);
  };
}

function lockDownGlobals() {
  for (const name of SENSITIVE_GLOBALS) {
    const stub = blocked(name);
    let target: object | null = workerScope;
    while (target && target !== Object.prototype) {
      if (Object.prototype.hasOwnProperty.call(target, name)) {
        try {
          Object.defineProperty(target, name, { get: () => stub, set: () => undefined, configurable: false });
        } catch {
          /* non-configurable */
        }
      }
      target = Object.getPrototypeOf(target);
    }
    try {
      Object.defineProperty(workerScope, name, { get: () => stub, set: () => undefined, configurable: false });
    } catch {
      /* already locked */
    }
  }
}

type TickFn = (state: ScriptState) => unknown;

function compileSandboxedScript(code: string): { fn: TickFn | null; error?: string } {
  try {
    const sandbox = Object.create(null) as { onTick?: unknown };
    const shadowed = ['self', 'globalThis', 'window', ...SENSITIVE_GLOBALS];
    const evaluate = new Function(
      ...shadowed,
      `${code}\n;return self.onTick ?? (typeof onTick === 'function' ? onTick : undefined);`
    );
    const candidate = evaluate(sandbox, sandbox, undefined, ...SENSITIVE_GLOBALS.map((name) => blocked(name)));
    if (typeof candidate !== 'function') {
      return { fn: null, error: '脚本必须定义 self.onTick(state) 或 onTick(state)' };
    }
    return { fn: candidate as TickFn };
  } catch (err) {
    return { fn: null, error: err instanceof Error ? err.message : String(err) };
  }
}

function buildRecord(
  fixture: LeagueFixture,
  engine: ArenaEngine,
  override: { winner: Team | null; draw: boolean; reason: EndReason } | null,
  durationMs: number
): LeagueMatchRecord {
  const s = engine.state;
  const winner = override ? override.winner : s.winner;
  const draw = override ? override.draw : s.draw;
  const reason: EndReason = override ? override.reason : (s.endReason ?? 'time-limit');
  const scored = scoreLeagueMatch({ winner, draw, reason });
  return {
    matchIndex: fixture.matchIndex,
    round: fixture.round,
    leg: fixture.leg,
    redId: fixture.redId,
    blueId: fixture.blueId,
    winner,
    draw,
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
    durationMs: Math.round(durationMs),
  };
}

function runMatch(job: LeagueWorkerJob): LeagueMatchRecord {
  const started = performance.now();
  const maxTicks = job.maxTicks ?? MAX_TICKS;
  const engine = new ArenaEngine(createInitialState(maxTicks));
  const redCompiled = compileSandboxedScript(job.redCode);
  const blueCompiled = compileSandboxedScript(job.blueCode);

  if (!redCompiled.fn && !blueCompiled.fn) {
    return buildRecord(job.fixture, engine, { winner: null, draw: true, reason: 'script-error' }, performance.now() - started);
  }
  if (!redCompiled.fn) {
    engine.registerScriptTiming('red', 0, true);
    return buildRecord(job.fixture, engine, null, performance.now() - started);
  }
  if (!blueCompiled.fn) {
    engine.registerScriptTiming('blue', 0, true);
    return buildRecord(job.fixture, engine, null, performance.now() - started);
  }

  const redFn = redCompiled.fn;
  const blueFn = blueCompiled.fn;

  while (!engine.state.finished) {
    const redState = engine.getScriptState('red');
    const blueState = engine.getScriptState('blue');

    let redCommands: ScriptCommands = {};
    let redFatal = false;
    const r0 = performance.now();
    try {
      redCommands = sanitizeScriptCommands(redFn(redState));
    } catch {
      redFatal = true;
    }
    const redElapsed = performance.now() - r0;

    let blueCommands: ScriptCommands = {};
    let blueFatal = false;
    const b0 = performance.now();
    try {
      blueCommands = sanitizeScriptCommands(blueFn(blueState));
    } catch {
      blueFatal = true;
    }
    const blueElapsed = performance.now() - b0;

    // Symmetric simultaneous crash handling: neither side gets a check-order advantage.
    if (redFatal && blueFatal) {
      return buildRecord(job.fixture, engine, { winner: null, draw: true, reason: 'script-error' }, performance.now() - started);
    }

    const rRes = engine.registerScriptTiming('red', redElapsed, redFatal);
    if (rRes.finished) break;
    const bRes = engine.registerScriptTiming('blue', blueElapsed, blueFatal);
    if (bRes.finished) break;

    engine.step({ red: redCommands, blue: blueCommands });

    if (engine.state.tick % 250 === 0 && !engine.state.finished) {
      post({ type: 'heartbeat', matchIndex: job.fixture.matchIndex, tick: engine.state.tick, maxTicks });
    }
  }

  return buildRecord(job.fixture, engine, null, performance.now() - started);
}

workerScope.addEventListener('message', (event: MessageEvent<LeagueWorkerJob>) => {
  const data = event.data;
  if (!data || data.type !== 'run-match') return;
  try {
    const record = runMatch(data);
    post({ type: 'match-done', record });
  } catch (err) {
    post({
      type: 'worker-error',
      matchIndex: data.fixture.matchIndex,
      message: err instanceof Error ? err.message : String(err),
    });
  }
});

lockDownGlobals();

export {};
