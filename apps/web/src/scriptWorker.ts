/// <reference lib="webworker" />

import { sanitizeScriptCommands } from '@tankscript/engine';
import type { ScriptCommands, ScriptState } from '@tankscript/engine';
import { compileSandboxedScript, lockDownFunctionConstructors, lockDownGlobals } from './sandbox';
import type { TickFn } from './sandbox';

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
let tickHandler: TickFn | null = null;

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
      const compiled = compileSandboxedScript(String(data.code ?? ''));
      if (!compiled.fn) {
        post({ type: 'error', message: compiled.error, stack: compiled.stack });
        return;
      }
      tickHandler = compiled.fn;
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
lockDownGlobals(workerScope);
lockDownFunctionConstructors();

export {};
