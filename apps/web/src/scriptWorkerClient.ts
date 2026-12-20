export interface SandboxRunResult {
  commands?: Record<string, unknown>
  elapsedMs: number
  error?: string
  timedOut?: boolean
}

export function runScriptSandbox(source: string, state: unknown, timeoutMs = 25): Promise<SandboxRunResult> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL('./scriptWorker.ts', import.meta.url), { type: 'module' })
    const started = performance.now()
    let settled = false
    const finish = (result: SandboxRunResult) => {
      if (settled) return
      settled = true
      worker.terminate()
      resolve(result)
    }
    worker.onmessage = (event: MessageEvent<{ kind: string; commands?: Record<string, unknown>; elapsedMs?: number; error?: string }>) => {
      const message = event.data
      if (message.kind === 'ready') {
        worker.postMessage({ kind: 'tick', state })
      } else if (message.kind === 'commands') {
        finish({ commands: message.commands, elapsedMs: message.elapsedMs ?? performance.now() - started })
      } else if (message.kind === 'error') {
        finish({ error: message.error ?? '脚本执行失败', elapsedMs: message.elapsedMs ?? performance.now() - started })
      }
    }
    worker.onerror = (event) => finish({ error: event.message || 'Worker 运行失败', elapsedMs: performance.now() - started })
    worker.postMessage({ kind: 'init', source })
    window.setTimeout(() => finish({ error: `脚本执行超过 ${timeoutMs}ms`, elapsedMs: performance.now() - started, timedOut: true }), timeoutMs)
  })
}
