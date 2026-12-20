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
// Capture host primitives before any user code runs; globals are locked down below.
const post: (message: WorkerOutput) => void = workerScope.postMessage.bind(workerScope);
const perfNow: () => number = performance.now.bind(performance);
let tickHandler: ((state: ScriptState) => unknown) | null = null;

/** Globals user scripts must never reach: messaging, network, storage, timers, scheduling and environment info. */
const SENSITIVE_GLOBALS = [
  'postMessage', 'onmessage', 'onmessageerror', 'onerror', 'close', 'addEventListener', 'removeEventListener', 'dispatchEvent',
  'navigator', 'location', 'origin', 'performance', 'scheduler', 'queueMicrotask',
  'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame',
  'indexedDB', 'webkitIndexedDB', 'caches', 'storage', 'locks', 'cookieStore',
  'fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'WebTransport', 'EventSource', 'importScripts',
  'Worker', 'SharedWorker', 'BroadcastChannel', 'MessageChannel', 'MessagePort',
  'FileReader', 'FileReaderSync', 'Request', 'Response', 'Headers', 'URL', 'Blob', 'crypto',
  'WebAssembly', 'Atomics', 'SharedArrayBuffer', 'Notification', 'PushManager',
] as const;

function blocked(name: string) {
  return function blockedApi() { throw new Error(`${name} is disabled inside TANKScript Arena sandbox`); };
}

/**
 * Lexical check that rejects dynamic `import(...)` and `import.meta` expressions outside comments and string
 * literals. `import()` is syntax rather than a global property, so lexical shadowing alone cannot block it.
 */
function assertNoDynamicImport(code: string): void {
  const len = code.length;
  let i = 0;
  let prevSignificant = '';
  const templateBraceDepths: number[] = [];

  const isIdentStart = (ch: string) => /[A-Za-z_$]/.test(ch);
  const isIdentPart = (ch: string) => /[A-Za-z0-9_$]/.test(ch);

  const skipWhitespaceAndComments = (pos: number): number => {
    let p = pos;
    while (p < len) {
      const ch = code[p];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
        p += 1;
      } else if (ch === '/' && code[p + 1] === '/') {
        p += 2;
        while (p < len && code[p] !== '\n' && code[p] !== '\r') p += 1;
      } else if (ch === '/' && code[p + 1] === '*') {
        p += 2;
        while (p < len && !(code[p] === '*' && code[p + 1] === '/')) p += 1;
        p = Math.min(len, p + 2);
      } else {
        break;
      }
    }
    return p;
  };

  while (i < len) {
    const ch = code[i];

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
      i += 1;
      continue;
    }

    // Comments
    if (ch === '/' && code[i + 1] === '/') {
      i += 2;
      while (i < len && code[i] !== '\n' && code[i] !== '\r') i += 1;
      continue;
    }
    if (ch === '/' && code[i + 1] === '*') {
      i += 2;
      while (i < len && !(code[i] === '*' && code[i + 1] === '/')) i += 1;
      i = Math.min(len, i + 2);
      continue;
    }

    // Single / double quoted strings
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < len) {
        if (code[i] === '\\') { i += 2; continue; }
        if (code[i] === quote) { i += 1; break; }
        i += 1;
      }
      prevSignificant = quote;
      continue;
    }

    // Template literal start or continuation after `${ ... }`
    if (ch === '`') {
      i += 1;
      while (i < len) {
        if (code[i] === '\\') { i += 2; continue; }
        if (code[i] === '$' && code[i + 1] === '{') {
          templateBraceDepths.push(0);
          i += 2;
          prevSignificant = '{';
          break;
        }
        if (code[i] === '`') {
          i += 1;
          prevSignificant = '`';
          break;
        }
        i += 1;
      }
      continue;
    }

    if (templateBraceDepths.length > 0) {
      if (ch === '{') {
        templateBraceDepths[templateBraceDepths.length - 1] += 1;
        prevSignificant = '{';
        i += 1;
        continue;
      }
      if (ch === '}') {
        const top = templateBraceDepths[templateBraceDepths.length - 1];
        if (top === 0) {
          templateBraceDepths.pop();
          i += 1;
          // Resume scanning the remainder of the template literal
          while (i < len) {
            if (code[i] === '\\') { i += 2; continue; }
            if (code[i] === '$' && code[i + 1] === '{') {
              templateBraceDepths.push(0);
              i += 2;
              prevSignificant = '{';
              break;
            }
            if (code[i] === '`') {
              i += 1;
              prevSignificant = '`';
              break;
            }
            i += 1;
          }
          continue;
        }
        templateBraceDepths[templateBraceDepths.length - 1] = top - 1;
        prevSignificant = '}';
        i += 1;
        continue;
      }
    }

    // Identifiers & keywords
    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < len && isIdentPart(code[i])) i += 1;
      const word = code.slice(start, i);
      if (word === 'import' && prevSignificant !== '.') {
        const next = skipWhitespaceAndComments(i);
        if (code[next] === '(') {
          throw new Error('动态 import() 在 TANKScript Arena 沙箱中已被禁用');
        }
        if (code[next] === '.') {
          throw new Error('import.meta 在 TANKScript Arena 沙箱中已被禁用');
        }
      }
      prevSignificant = word;
      continue;
    }

    prevSignificant = ch;
    i += 1;
  }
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
  assertNoDynamicImport(code);
  const sandbox = Object.create(null) as { onTick?: unknown };
  const shadowed = ['self', 'globalThis', 'window', ...SENSITIVE_GLOBALS];
  const evaluate = new Function(
    ...shadowed,
    `"use strict"; ${code}\n;return self.onTick ?? (typeof onTick === 'function' ? onTick : undefined);`,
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
    const started = perfNow();
    const raw = tickHandler(data.state);
    const elapsedMs = Math.max(0, perfNow() - started);
    // Strict runtime schema check (also re-validated in the host realm): malformed commands fail the script.
    const commands = sanitizeScriptCommands(raw);
    post({ type: 'result', commands, elapsedMs, timedOut: elapsedMs > 25 });
  } catch (error) {
    reportError(error);
  }
}

workerScope.addEventListener('message', handleMessage);
lockDownGlobals();

export {};
