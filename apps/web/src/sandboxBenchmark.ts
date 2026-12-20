import { ArenaEngine, BASIC_CAPTURE_SCRIPT, MAX_TICKS, createInitialState, sanitizeScriptCommands } from '@tankscript/engine'
import type { EndReason, ScriptCommands, ScriptState, Team } from '@tankscript/engine'

export interface SandboxBenchmarkError {
  tick: number
  message: string
  line?: number
}

export interface SandboxBenchmarkLog {
  tick: number
  text: string
}

export interface SandboxBenchmarkOptions {
  code: string
  ticks: 1 | 100 | 300
  opponentCode?: string
  onProgress?: (tick: number, total: number) => void
  signal?: AbortSignal
}

export interface SandboxBenchmarkResult {
  ok: boolean
  ticksRun: number
  totalTicks: number
  avgMs: number
  peakMs: number
  p95Ms: number
  timeouts: number
  errors: SandboxBenchmarkError[]
  logs: SandboxBenchmarkLog[]
  aborted?: boolean
}

export interface QuickMatchOptions {
  redCode: string
  blueCode: string
  signal?: AbortSignal
  onProgress?: (tick: number, maxTicks: number) => void
}

export interface QuickMatchResult {
  winner: Team | null
  draw: boolean
  reason: EndReason
  ticks: number
  redBaseHp: number
  blueBaseHp: number
  redNodes: number
  blueNodes: number
  redKills: number
  blueKills: number
  elapsedMs: number
  aborted?: boolean
}

type WorkerOutput =
  | { type: 'ready' }
  | { type: 'result'; commands: ScriptCommands; elapsedMs: number; timedOut: boolean }
  | { type: 'error'; message: string; stack?: string }

interface InitOutcome {
  ok: boolean
  error?: string
  stack?: string
  timedOut?: boolean
}

interface TickOutcome {
  commands: ScriptCommands
  elapsedMs: number
  error?: string
  stack?: string
  timedOut: boolean
  hardKilled?: boolean
}

const TICK_WATCHDOG_MS = 25
const INIT_WATCHDOG_MS = 3000
const MAX_COLLECTED_LOGS = 500
const MAX_COLLECTED_ERRORS = 50

function roundMs(value: number): number {
  return Math.round(value * 100) / 100
}

function clampLine(rawLine: number, maxLines: number, subtractWrapperOffset: boolean): number | undefined {
  if (!Number.isFinite(rawLine) || rawLine <= 0) return undefined
  const adjusted = subtractWrapperOffset ? rawLine - 2 : rawLine
  const candidate = adjusted >= 1 ? adjusted : rawLine
  if (maxLines <= 0) return candidate
  return Math.min(Math.max(1, candidate), maxLines)
}

/**
 * Extracts a 1-based user-script line number from V8 / SpiderMonkey / WebKit stacks or error messages.
 * `new Function(...args, code)` adds a 2-line function wrapper in V8/Firefox (`function anonymous(\n) {\n`).
 */
export function extractErrorLine(message: string, stack?: string, codeLineCount = 0): number | undefined {
  const stackText = stack ?? ''
  if (stackText) {
    // V8: `<anonymous>:12:5` or `eval at compile (...), <anonymous>:12:5`
    const v8Match = stackText.match(/<anonymous>:(\d+):\d+/)
    if (v8Match) return clampLine(Number(v8Match[1]), codeLineCount, true)

    // Firefox: `Function:12:5`
    const ffMatch = stackText.match(/\bFunction:(\d+):\d+/)
    if (ffMatch) return clampLine(Number(ffMatch[1]), codeLineCount, true)

    // Safari / WebKit: `Function code:12:5` or `eval code:12:5`
    const webkitMatch = stackText.match(/(?:Function|eval) code:(\d+):\d+/i)
    if (webkitMatch) return clampLine(Number(webkitMatch[1]), codeLineCount, true)
  }

  // Fallback for syntax error messages that mention a line explicitly.
  const msgMatch = message.match(/\bline\s+(\d+)\b/i)
  if (msgMatch) return clampLine(Number(msgMatch[1]), codeLineCount, false)

  return undefined
}

function computeTimingStats(samples: number[]): { avgMs: number; peakMs: number; p95Ms: number } {
  if (samples.length === 0) return { avgMs: 0, peakMs: 0, p95Ms: 0 }
  let sum = 0
  let peak = 0
  for (const ms of samples) {
    sum += ms
    if (ms > peak) peak = ms
  }
  const sorted = samples.slice().sort((a, b) => a - b)
  const p95Idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1))
  return {
    avgMs: roundMs(sum / samples.length),
    peakMs: roundMs(peak),
    p95Ms: roundMs(sorted[p95Idx]),
  }
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, 0)
  })
}

class IsolatedScriptWorker {
  private readonly worker: Worker
  private disposed = false
  private readySettled = false
  private resolveInit: ((outcome: InitOutcome) => void) | null = null
  private initTimer: number | null = null
  private pendingTick: { resolve: (outcome: TickOutcome) => void; timer: number } | null = null
  readonly ready: Promise<InitOutcome>

  constructor(code: string) {
    this.worker = new Worker(new URL('./scriptWorker.ts', import.meta.url), { type: 'module' })
    this.ready = new Promise<InitOutcome>((resolve) => {
      this.resolveInit = resolve
    })

    this.initTimer = window.setTimeout(() => {
      this.settleInit({ ok: false, error: `脚本初始化超时 (>${INIT_WATCHDOG_MS}ms)`, timedOut: true })
      this.dispose()
    }, INIT_WATCHDOG_MS)

    this.worker.onmessage = (event: MessageEvent<WorkerOutput>) => this.handleMessage(event.data)
    this.worker.onerror = (event) => {
      const msg = event.message || 'Worker 运行异常'
      if (!this.readySettled) {
        this.settleInit({ ok: false, error: msg })
      } else if (this.pendingTick) {
        const pending = this.pendingTick
        this.pendingTick = null
        window.clearTimeout(pending.timer)
        pending.resolve({ commands: {}, elapsedMs: TICK_WATCHDOG_MS, error: msg, timedOut: false })
      }
    }

    this.worker.postMessage({ type: 'init', code })
  }

  private settleInit(outcome: InitOutcome) {
    if (this.readySettled) return
    this.readySettled = true
    if (this.initTimer !== null) {
      window.clearTimeout(this.initTimer)
      this.initTimer = null
    }
    this.resolveInit?.(outcome)
    this.resolveInit = null
  }

  private handleMessage(message: WorkerOutput) {
    if (this.disposed) return
    if (message.type === 'ready') {
      this.settleInit({ ok: true })
      return
    }
    if (!this.readySettled && message.type === 'error') {
      this.settleInit({ ok: false, error: message.message, stack: message.stack })
      return
    }
    if (!this.pendingTick) return
    const pending = this.pendingTick
    this.pendingTick = null
    window.clearTimeout(pending.timer)
    if (message.type === 'result') {
      const elapsedMs = typeof message.elapsedMs === 'number' && Number.isFinite(message.elapsedMs) && message.elapsedMs >= 0
        ? message.elapsedMs
        : TICK_WATCHDOG_MS
      try {
        const commands = sanitizeScriptCommands(message.commands)
        pending.resolve({
          commands,
          elapsedMs,
          timedOut: Boolean(message.timedOut) || elapsedMs > TICK_WATCHDOG_MS,
        })
      } catch (err) {
        pending.resolve({
          commands: {},
          elapsedMs,
          error: err instanceof Error ? err.message : String(err),
          timedOut: false,
        })
      }
    } else {
      pending.resolve({
        commands: {},
        elapsedMs: 0,
        error: message.message,
        stack: message.stack,
        timedOut: false,
      })
    }
  }

  async tick(state: ScriptState, timeoutMs = TICK_WATCHDOG_MS): Promise<TickOutcome> {
    if (this.disposed) {
      return { commands: {}, elapsedMs: 0, error: 'worker disposed', timedOut: false, hardKilled: true }
    }
    const init = await this.ready
    if (!init.ok || this.disposed) {
      return {
        commands: {},
        elapsedMs: 0,
        error: init.error ?? 'worker not ready',
        stack: init.stack,
        timedOut: Boolean(init.timedOut),
        hardKilled: this.disposed,
      }
    }
    return new Promise<TickOutcome>((resolve) => {
      const timer = window.setTimeout(() => {
        if (this.pendingTick) {
          this.pendingTick = null
        }
        this.dispose()
        resolve({
          commands: {},
          elapsedMs: timeoutMs,
          error: `脚本执行超过 ${timeoutMs}ms，沙箱已强制终止`,
          timedOut: true,
          hardKilled: true,
        })
      }, timeoutMs)
      this.pendingTick = { resolve, timer }
      this.worker.postMessage({ type: 'tick', state })
    })
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    if (this.initTimer !== null) {
      window.clearTimeout(this.initTimer)
      this.initTimer = null
    }
    if (!this.readySettled) {
      this.settleInit({ ok: false, error: 'worker disposed' })
    }
    if (this.pendingTick) {
      const pending = this.pendingTick
      this.pendingTick = null
      window.clearTimeout(pending.timer)
      pending.resolve({ commands: {}, elapsedMs: 0, error: 'worker disposed', timedOut: false, hardKilled: true })
    }
    this.worker.terminate()
  }
}

export async function runSandboxBenchmark(options: SandboxBenchmarkOptions): Promise<SandboxBenchmarkResult> {
  const { code, ticks: totalTicks, opponentCode, onProgress, signal } = options
  const codeLineCount = code.split('\n').length
  const samples: number[] = []
  const errors: SandboxBenchmarkError[] = []
  const logs: SandboxBenchmarkLog[] = []
  let timeouts = 0
  let ticksRun = 0

  if (signal?.aborted) {
    return {
      ok: false,
      ticksRun: 0,
      totalTicks,
      avgMs: 0,
      peakMs: 0,
      p95Ms: 0,
      timeouts: 0,
      errors: [],
      logs: [],
      aborted: true,
    }
  }

  const engine = new ArenaEngine(createInitialState())
  const redWorker = new IsolatedScriptWorker(code)
  const blueWorker = totalTicks > 1 ? new IsolatedScriptWorker(opponentCode || BASIC_CAPTURE_SCRIPT) : null

  const onAbort = () => {
    redWorker.dispose()
    blueWorker?.dispose()
  }
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    // 1. Validate initialization of red script first
    const redInit = await redWorker.ready
    if (signal?.aborted) {
      return {
        ok: false,
        ticksRun: 0,
        totalTicks,
        avgMs: 0,
        peakMs: 0,
        p95Ms: 0,
        timeouts: 0,
        errors,
        logs,
        aborted: true,
      }
    }
    if (!redInit.ok) {
      if (redInit.timedOut) timeouts += 1
      errors.push({
        tick: 0,
        message: redInit.error || '脚本初始化失败',
        line: extractErrorLine(redInit.error || '', redInit.stack, codeLineCount),
      })
      return {
        ok: false,
        ticksRun: 0,
        totalTicks,
        avgMs: 0,
        peakMs: 0,
        p95Ms: 0,
        timeouts,
        errors,
        logs,
      }
    }

    if (blueWorker) {
      const blueInit = await blueWorker.ready
      if (signal?.aborted) {
        return {
          ok: false,
          ticksRun: 0,
          totalTicks,
          avgMs: 0,
          peakMs: 0,
          p95Ms: 0,
          timeouts,
          errors,
          logs,
          aborted: true,
        }
      }
      if (!blueInit.ok) {
        errors.push({
          tick: 0,
          message: `陪练对手初始化失败: ${blueInit.error || '未知错误'}`,
        })
        return {
          ok: false,
          ticksRun: 0,
          totalTicks,
          avgMs: 0,
          peakMs: 0,
          p95Ms: 0,
          timeouts,
          errors,
          logs,
        }
      }
    }

    // 2. Single-tick quick check mode
    if (totalTicks === 1) {
      const redState = engine.getScriptState('red')
      const res = await redWorker.tick(redState, TICK_WATCHDOG_MS)
      if (signal?.aborted) {
        return {
          ok: false,
          ticksRun: 0,
          totalTicks,
          avgMs: 0,
          peakMs: 0,
          p95Ms: 0,
          timeouts,
          errors,
          logs,
          aborted: true,
        }
      }

      ticksRun = 1
      samples.push(res.elapsedMs)
      if (res.timedOut) timeouts += 1
      if (res.error) {
        errors.push({
          tick: 1,
          message: res.error,
          line: extractErrorLine(res.error, res.stack, codeLineCount),
        })
      }
      if (Array.isArray(res.commands.logs)) {
        for (const text of res.commands.logs) {
          if (logs.length >= MAX_COLLECTED_LOGS) break
          logs.push({ tick: 1, text: String(text) })
        }
      }
      onProgress?.(1, 1)
      const stats = computeTimingStats(samples)
      return {
        ok: errors.length === 0 && timeouts === 0,
        ticksRun,
        totalTicks,
        ...stats,
        timeouts,
        errors,
        logs,
      }
    }

    // 3. Multi-tick stress benchmark mode (100 / 300 ticks)
    for (let stepIdx = 0; stepIdx < totalTicks; stepIdx += 1) {
      if (signal?.aborted || engine.state.finished) break

      const tickNum = engine.state.tick + 1
      const redState = engine.getScriptState('red')
      const blueState = engine.getScriptState('blue')

      const [redRes, blueRes] = await Promise.all([
        redWorker.tick(redState, TICK_WATCHDOG_MS),
        blueWorker!.tick(blueState, TICK_WATCHDOG_MS),
      ])

      if (signal?.aborted) {
        const stats = computeTimingStats(samples)
        return {
          ok: false,
          ticksRun,
          totalTicks,
          ...stats,
          timeouts,
          errors,
          logs,
          aborted: true,
        }
      }

      ticksRun = stepIdx + 1
      samples.push(redRes.elapsedMs)
      if (redRes.timedOut) timeouts += 1

      if (Array.isArray(redRes.commands.logs) && logs.length < MAX_COLLECTED_LOGS) {
        for (const text of redRes.commands.logs) {
          if (logs.length >= MAX_COLLECTED_LOGS) break
          logs.push({ tick: tickNum, text: String(text) })
        }
      }

      if (redRes.error) {
        if (errors.length < MAX_COLLECTED_ERRORS) {
          errors.push({
            tick: tickNum,
            message: redRes.error,
            line: extractErrorLine(redRes.error, redRes.stack, codeLineCount),
          })
        }
        break
      }

      const redTimingResult = engine.registerScriptTiming(
        'red',
        redRes.timedOut ? Math.max(26, redRes.elapsedMs) : redRes.elapsedMs,
        false,
      )
      if (redTimingResult.finished) {
        if (redTimingResult.reason === 'timeout' && errors.length < MAX_COLLECTED_ERRORS) {
          errors.push({
            tick: tickNum,
            message: '连续或累计超时次数达到引擎判负上限',
          })
        }
        break
      }

      const blueTimingResult = engine.registerScriptTiming(
        'blue',
        blueRes.timedOut ? Math.max(26, blueRes.elapsedMs) : blueRes.elapsedMs,
        Boolean(blueRes.error && !blueRes.timedOut),
      )
      if (blueTimingResult.finished) break

      engine.step({ red: redRes.commands, blue: blueRes.commands })

      if (ticksRun % 5 === 0 || ticksRun === totalTicks) {
        onProgress?.(ticksRun, totalTicks)
      }
      if (ticksRun % 10 === 0) {
        await yieldToUi()
      }
    }

    onProgress?.(ticksRun, totalTicks)
    const stats = computeTimingStats(samples)
    return {
      ok: !signal?.aborted && errors.length === 0 && timeouts === 0 && ticksRun > 0,
      ticksRun,
      totalTicks,
      ...stats,
      timeouts,
      errors,
      logs,
      ...(signal?.aborted ? { aborted: true } : {}),
    }
  } finally {
    signal?.removeEventListener('abort', onAbort)
    redWorker.dispose()
    blueWorker?.dispose()
  }
}

function buildQuickMatchResult(
  engine: ArenaEngine,
  startedAt: number,
  override?: { winner: Team | null; draw: boolean; reason: EndReason; aborted?: boolean },
): QuickMatchResult {
  const s = engine.state
  const redNodes = s.resourceNodes.filter((n) => n.owner === 'red').length
  const blueNodes = s.resourceNodes.filter((n) => n.owner === 'blue').length
  return {
    winner: override ? override.winner : s.winner,
    draw: override ? override.draw : s.draw,
    reason: override ? override.reason : (s.endReason ?? 'time-limit'),
    ticks: s.tick,
    redBaseHp: Math.max(0, Math.round(s.bases.red.hp)),
    blueBaseHp: Math.max(0, Math.round(s.bases.blue.hp)),
    redNodes,
    blueNodes,
    redKills: s.stats.red.kills,
    blueKills: s.stats.blue.kills,
    elapsedMs: Math.round(performance.now() - startedAt),
    ...(override?.aborted ? { aborted: true } : {}),
  }
}

export async function runQuickMatch(options: QuickMatchOptions): Promise<QuickMatchResult> {
  const { redCode, blueCode, signal, onProgress } = options
  const startedAt = performance.now()
  const maxTicks = MAX_TICKS
  const engine = new ArenaEngine(createInitialState(maxTicks))

  if (signal?.aborted) {
    return buildQuickMatchResult(engine, startedAt, { winner: null, draw: true, reason: 'time-limit', aborted: true })
  }

  const redWorker = new IsolatedScriptWorker(redCode)
  const blueWorker = new IsolatedScriptWorker(blueCode)

  const onAbort = () => {
    redWorker.dispose()
    blueWorker.dispose()
  }
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    const [redInit, blueInit] = await Promise.all([redWorker.ready, blueWorker.ready])
    if (signal?.aborted) {
      return buildQuickMatchResult(engine, startedAt, { winner: null, draw: true, reason: 'time-limit', aborted: true })
    }

    if (!redInit.ok && !blueInit.ok) {
      return buildQuickMatchResult(engine, startedAt, { winner: null, draw: true, reason: 'script-error' })
    }
    if (!redInit.ok) {
      engine.registerScriptTiming('red', 0, true)
      return buildQuickMatchResult(engine, startedAt)
    }
    if (!blueInit.ok) {
      engine.registerScriptTiming('blue', 0, true)
      return buildQuickMatchResult(engine, startedAt)
    }

    while (!engine.state.finished) {
      if (signal?.aborted) {
        return buildQuickMatchResult(engine, startedAt, { winner: null, draw: true, reason: 'time-limit', aborted: true })
      }

      const redState = engine.getScriptState('red')
      const blueState = engine.getScriptState('blue')

      const [redRes, blueRes] = await Promise.all([
        redWorker.tick(redState, TICK_WATCHDOG_MS),
        blueWorker.tick(blueState, TICK_WATCHDOG_MS),
      ])

      if (signal?.aborted) {
        return buildQuickMatchResult(engine, startedAt, { winner: null, draw: true, reason: 'time-limit', aborted: true })
      }

      const redFatal = Boolean(redRes.error && !redRes.timedOut) || Boolean(redRes.hardKilled)
      const blueFatal = Boolean(blueRes.error && !blueRes.timedOut) || Boolean(blueRes.hardKilled)

      if (redFatal && blueFatal) {
        return buildQuickMatchResult(engine, startedAt, {
          winner: null,
          draw: true,
          reason: redRes.timedOut && blueRes.timedOut ? 'timeout' : 'script-error',
        })
      }

      const redTiming = engine.registerScriptTiming(
        'red',
        redRes.timedOut ? Math.max(26, redRes.elapsedMs) : redRes.elapsedMs,
        redFatal && !redRes.timedOut,
      )
      if (redTiming.finished) break
      if (redRes.hardKilled) {
        return buildQuickMatchResult(engine, startedAt, { winner: 'blue', draw: false, reason: 'timeout' })
      }

      const blueTiming = engine.registerScriptTiming(
        'blue',
        blueRes.timedOut ? Math.max(26, blueRes.elapsedMs) : blueRes.elapsedMs,
        blueFatal && !blueRes.timedOut,
      )
      if (blueTiming.finished) break
      if (blueRes.hardKilled) {
        return buildQuickMatchResult(engine, startedAt, { winner: 'red', draw: false, reason: 'timeout' })
      }

      engine.step({ red: redRes.commands, blue: blueRes.commands })

      if (engine.state.tick % 25 === 0 || engine.state.finished) {
        onProgress?.(engine.state.tick, maxTicks)
      }
      if (engine.state.tick % 40 === 0 && !engine.state.finished) {
        await yieldToUi()
      }
    }

    onProgress?.(engine.state.tick, maxTicks)
    return buildQuickMatchResult(engine, startedAt)
  } finally {
    signal?.removeEventListener('abort', onAbort)
    redWorker.dispose()
    blueWorker.dispose()
  }
}
