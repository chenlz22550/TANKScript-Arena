/// <reference lib="webworker" />

import { sanitizeScriptCommands } from '@tankscript/engine';
import type { ScriptCommands, ScriptState } from '@tankscript/engine';

type WorkerInput =
  | { type: 'init'; code: string }
  | { type: 'tick'; state: ScriptState };

type WorkerOutput =
  | { type: 'ready' }
  | { type: 'result'; commands: ScriptCommands; elapsedMs: number; timedOut: boolean }
  | { type: 'error'; message: string; stack?: string };

const workerScope = self as DedicatedWorkerGlobalScope;
// Capture the real messaging primitives before any user code runs; the globals are locked down below.
const post: (message: WorkerOutput) => void = workerScope.postMessage.bind(workerScope);
let tickHandler: ((state: ScriptState) => unknown) | null = null;

/** Globals user scripts must never reach: messaging, network, storage, timers and environment info. */
const SENSITIVE_GLOBALS = [
  'postMessage', 'onmessage', 'onmessageerror', 'onerror', 'close', 'addEventListener', 'removeEventListener', 'dispatchEvent',
  'navigator', 'location', 'origin', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'requestAnimationFrame',
  'indexedDB', 'caches', 'fetch', 'XMLHttpRequest', 'WebSocket', 'WebTransport', 'EventSource', 'importScripts',
  'Worker', 'SharedWorker', 'BroadcastChannel', 'MessageChannel', 'MessagePort', 'FileReader', 'FileReaderSync', 'Request', 'Response',
] as const;

function blocked(name: string) {
  return function blockedApi() { throw new Error(`${name} is disabled inside TANKScript Arena sandbox`); };
}

/**
 * Replaces every sensitive global on the worker scope and its prototype chain with an inert stub, so even code
 * that escapes the lexical shadowing (e.g. via `Function('return this')()`) cannot post forged messages to the
 * host, open connections or schedule work. Our own handlers hold private references captured above.
 */
function lockDownGlobals() {
  for (const name of SENSITIVE_GLOBALS) {
    const stub = blocked(name);
    let target: object | null = workerScope;
    while (target && target !== Object.prototype) {
      if (Object.prototype.hasOwnProperty.call(target, name)) {
        try { Object.defineProperty(target, name, { get: () => stub, set: () => undefined, configurable: false }); } catch { /* non-configurable */ }
      }
      target = Object.getPrototypeOf(target);
    }
    try { Object.defineProperty(workerScope, name, { get: () => stub, set: () => undefined, configurable: false }); } catch { /* already locked */ }
  }
}

function compile(code: string) {
  const sandbox = Object.create(null) as { onTick?: unknown };
  const shadowed = ['self', 'globalThis', 'window', ...SENSITIVE_GLOBALS];
  const evaluate = new Function(
    ...shadowed,
    `${code}\n;return self.onTick ?? (typeof onTick === 'function' ? onTick : undefined);`,
  );
  const candidate = evaluate(sandbox, sandbox, undefined, ...SENSITIVE_GLOBALS.map((name) => blocked(name)));
  if (typeof candidate !== 'function') throw new Error('脚本必须定义 self.onTick(state) 或 onTick(state)');
  tickHandler = candidate as (state: ScriptState) => unknown;
}

function reportError(error: unknown) {
  post({
    type: 'error',
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
  });
}

function handleMessage(event: MessageEvent<WorkerInput>) {
  try {
    const data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'init') {
      compile(String(data.code ?? ''));
      post({ type: 'ready' });
      return;
    }
    if (data.type !== 'tick') return;
    if (!tickHandler) throw new Error('脚本尚未初始化');
    const started = performance.now();
    const raw = tickHandler(data.state);
    const elapsedMs = performance.now() - started;
    // Strict runtime schema check: malformed commands are reported as a script error.
    const commands = sanitizeScriptCommands(raw);
    post({ type: 'result', commands, elapsedMs, timedOut: elapsedMs > 25 });
  } catch (error) {
    reportError(error);
  }
}

workerScope.addEventListener('message', handleMessage);
lockDownGlobals();

export {};
