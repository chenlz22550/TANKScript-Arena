import {
  ArenaEngine,
  BASIC_CAPTURE_SCRIPT,
  MAX_TICKS,
  STRATEGIC_CHARGE_THRESHOLD,
  createInitialState,
  incomePerSec,
  sanitizeScriptCommands,
  strategicChargeRate,
} from '@tankscript/engine'
import type { ArenaState, MatchPhase, MatchResult, ScriptCommands, ScriptState, Team, TeamCombatStats } from '@tankscript/engine'

export interface WorkerTickResult {
  commands: ScriptCommands
  elapsedMs: number
  error?: string
  timedOut?: boolean
}

export interface ArenaSnapshot {
  tick: number
  units: Array<ArenaState['units'][number] & { facing?: number; turretAngle?: number; moving?: boolean; lastFiredTick?: number }>
  terrain: Uint8Array
  recentAttacks: AttackEventView[]
  /** Shells and missiles currently in flight (real engine positions and heights). */
  projectiles: ProjectileView[]
  bases: ArenaState['bases']
  resourceNodes: ArenaState['resourceNodes']
  resources: ArenaState['resources']
  logs: string[]
  timeout: ArenaState['timeout']
  timing: Record<Team, { elapsedMs: number; peakMs: number }>
  result: MatchResult
  maxTicks: number
  /** Current match phase computed by the engine. */
  phase: MatchPhase
  /** Real income per second (base income + owned nodes) as computed by the engine. */
  incomePerSec: Record<Team, number>
  /** Strategic strike meter per team: charge, threshold, current charge rate per tick, strikes and damage dealt. */
  strategic: Record<Team, StrategicView>
  /** Unit combat statistics per team. */
  stats: Record<Team, TeamCombatStats>
}

export interface StrategicView {
  charge: number
  threshold: number
  ratePerTick: number
  strikes: number
  damageDealt: number
}

export interface AttackEventView {
  id: string
  tick: number
  attackerId?: string
  team: Team
  unitType?: string
  weapon: 'laser' | 'shell' | 'missile'
  fromX: number
  fromY: number
  toX: number
  toY: number
  targetId?: string
  damage: number
  killed: boolean
  travelTicks: number
  fromZ?: number
  toZ?: number
  blocked?: boolean
  missed?: boolean
  strategic?: boolean
}

export interface ProjectileView {
  attackerId?: string
  launchTick?: number
  arcHeight?: number
  id: string
  team: Team
  weapon: 'shell' | 'missile'
  x: number
  y: number
  z: number
  toX: number
  toY: number
  toZ: number
  locked: boolean
  highArc: boolean
  splashRadius: number
}

type WorkerMessage =
  | { type: 'ready' }
  | { type: 'result'; commands: ScriptCommands; elapsedMs: number; timedOut: boolean }
  | { type: 'error'; message: string; stack?: string }

const INIT_TIMEOUT_MS = 3000

class ResidentScriptWorker {
  private readonly worker: Worker
  private ready: Promise<void>
  private resolveReady: (() => void) | null = null
  private rejectReady: ((error: Error) => void) | null = null
  private initTimer: number | null = null
  private pending: { resolve: (result: WorkerTickResult) => void; timer: number; startedAt: number; timeoutMs: number } | null = null

  constructor(source: string) {
    this.worker = new Worker(new URL('./scriptWorker.ts', import.meta.url), { type: 'module' })
    this.ready = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve
      this.rejectReady = reject
    })
    this.initTimer = window.setTimeout(() => {
      this.initTimer = null
      this.rejectReady?.(new Error(`script init exceeded ${INIT_TIMEOUT_MS}ms`))
      this.resolveReady = null
      this.rejectReady = null
      this.worker.terminate()
    }, INIT_TIMEOUT_MS)
    this.worker.onmessage = (event: MessageEvent<WorkerMessage>) => this.handleMessage(event.data)
    this.worker.onerror = (event) => {
      this.clearInitTimer()
      const error = new Error(event.message || 'Worker failed')
      this.rejectReady?.(error)
      this.rejectReady = null
      this.resolveReady = null
      if (this.pending) {
        window.clearTimeout(this.pending.timer)
        this.pending.resolve({ commands: {}, elapsedMs: 25, error: error.message, timedOut: true })
        this.pending = null
      }
    }
    this.worker.postMessage({ type: 'init', code: source })
  }

  private clearInitTimer() {
    if (this.initTimer !== null) {
      window.clearTimeout(this.initTimer)
      this.initTimer = null
    }
  }

  private handleMessage(message: WorkerMessage) {
    if (!message || typeof message !== 'object') return
    if (message.type === 'ready') {
      this.clearInitTimer()
      this.resolveReady?.()
      this.resolveReady = null
      this.rejectReady = null
      return
    }
    if (message.type === 'error' && !this.pending) {
      this.clearInitTimer()
      this.rejectReady?.(new Error(message.message))
      this.resolveReady = null
      this.rejectReady = null
      return
    }
    if (!this.pending) return
    window.clearTimeout(this.pending.timer)
    const pending = this.pending
    this.pending = null
    if (message.type === 'result') {
      const hostElapsed = Math.max(0, performance.now() - pending.startedAt)
      const workerElapsed = typeof message.elapsedMs === 'number' && Number.isFinite(message.elapsedMs) && message.elapsedMs >= 0
        ? message.elapsedMs
        : hostElapsed
      // Re-validate commands in the trusted host realm to defeat in-worker prototype pollution.
      try {
        const commands = sanitizeScriptCommands(message.commands)
        const timedOut = Boolean(message.timedOut) || workerElapsed > pending.timeoutMs || hostElapsed > pending.timeoutMs + 10
        pending.resolve({ commands, elapsedMs: workerElapsed, timedOut })
      } catch (err) {
        pending.resolve({
          commands: {},
          elapsedMs: workerElapsed,
          error: err instanceof Error ? err.message : String(err),
          timedOut: false,
        })
      }
    } else {
      pending.resolve({ commands: {}, elapsedMs: 25, error: message.message, timedOut: false })
    }
  }

  async tick(state: ScriptState, timeoutMs = 25): Promise<WorkerTickResult> {
    await this.ready
    if (this.pending) throw new Error('Worker tick overlap')
    return new Promise<WorkerTickResult>((resolve) => {
      const startedAt = performance.now()
      const timer = window.setTimeout(() => {
        this.pending = null
        resolve({ commands: {}, elapsedMs: timeoutMs, error: `script exceeded ${timeoutMs}ms`, timedOut: true })
        this.worker.terminate()
      }, timeoutMs)
      this.pending = { resolve, timer, startedAt, timeoutMs }
      this.worker.postMessage({ type: 'tick', state })
    })
  }

  dispose() {
    this.clearInitTimer()
    if (this.rejectReady) {
      this.rejectReady(new Error('worker disposed'))
      this.resolveReady = null
      this.rejectReady = null
    }
    if (this.pending) {
      window.clearTimeout(this.pending.timer)
      this.pending.resolve({ commands: {}, elapsedMs: 25, error: 'worker disposed', timedOut: true })
      this.pending = null
    }
    this.worker.terminate()
  }
}

const perTeam = <T,>(fn: (team: Team) => T): Record<Team, T> => ({ red: fn('red'), blue: fn('blue') })

function snapshot(engine: ArenaEngine, result: MatchResult, timing: Record<Team, { elapsedMs: number; peakMs: number }>): ArenaSnapshot {
  const state = engine.state as ArenaState & { recentAttacks?: AttackEventView[] }
  return {
    tick: engine.state.tick,
    units: engine.state.units.map((unit) => ({ ...unit })),
    terrain: state.terrain,
    recentAttacks: (state.recentAttacks ?? []).map((attack) => ({ ...attack })),
    projectiles: (state.projectiles ?? []).map((p) => ({ id: p.id, attackerId: p.attackerId, launchTick: p.launchTick, arcHeight: p.arcHeight, team: p.team, weapon: p.weapon, x: p.x, y: p.y, z: p.z, toX: p.toX, toY: p.toY, toZ: p.toZ, locked: p.locked, highArc: p.highArc, splashRadius: p.splashRadius })),
    bases: { red: { ...engine.state.bases.red }, blue: { ...engine.state.bases.blue } },
    resourceNodes: engine.state.resourceNodes.map((node) => ({ ...node })),
    resources: { ...engine.state.resources },
    logs: engine.getLogs().slice(-8),
    timeout: {
      red: { ...engine.state.timeout.red },
      blue: { ...engine.state.timeout.blue },
    },
    timing: { red: { ...timing.red }, blue: { ...timing.blue } },
    result: { ...result, finished: state.finished, draw: state.draw },
    maxTicks: state.maxTicks,
    phase: state.phase,
    incomePerSec: perTeam((team) => incomePerSec(state, team)),
    strategic: perTeam((team) => ({
      charge: state.strategic[team].charge,
      threshold: STRATEGIC_CHARGE_THRESHOLD,
      ratePerTick: strategicChargeRate(state, team),
      strikes: state.strategic[team].strikes,
      damageDealt: state.strategic[team].damageDealt,
    })),
    stats: perTeam((team) => ({ ...state.stats[team], shots: { ...state.stats[team].shots } })),
  }
}

export class ArenaController {
  readonly engine: ArenaEngine
  private workers: Record<Team, ResidentScriptWorker>
  private timing: Record<Team, { elapsedMs: number; peakMs: number }> = {
    red: { elapsedMs: 0, peakMs: 0 },
    blue: { elapsedMs: 0, peakMs: 0 },
  }

  constructor(redScript: string, blueScript = BASIC_CAPTURE_SCRIPT, maxTicks = MAX_TICKS) {
    this.engine = new ArenaEngine(createInitialState(maxTicks))
    this.workers = {
      red: new ResidentScriptWorker(redScript),
      blue: new ResidentScriptWorker(blueScript),
    }
  }

  initialSnapshot(): ArenaSnapshot {
    return snapshot(this.engine, { winner: null, loser: null, tick: 0, finished: false, draw: false }, this.timing)
  }

  currentSnapshot(): ArenaSnapshot {
    const s = this.engine.state
    return snapshot(this.engine, { winner: s.winner, loser: s.loser, reason: s.endReason, tick: s.tick, finished: s.finished, draw: s.draw }, this.timing)
  }

  private async stepOne(): Promise<MatchResult> {
    const s = this.engine.state
    if (s.finished) return { winner: s.winner, loser: s.loser, reason: s.endReason, tick: s.tick, finished: true, draw: s.draw }
    const states: Record<Team, ScriptState> = {
      red: this.engine.getScriptState('red'),
      blue: this.engine.getScriptState('blue'),
    }
    const [red, blue] = await Promise.all([
      this.workers.red.tick(states.red).catch((error): WorkerTickResult => ({ commands: {}, elapsedMs: 0, error: error instanceof Error ? error.message : String(error) })),
      this.workers.blue.tick(states.blue).catch((error): WorkerTickResult => ({ commands: {}, elapsedMs: 0, error: error instanceof Error ? error.message : String(error) })),
    ])
    this.timing.red.elapsedMs = red.elapsedMs
    this.timing.red.peakMs = Math.max(this.timing.red.peakMs, red.elapsedMs)
    this.timing.blue.elapsedMs = blue.elapsedMs
    this.timing.blue.peakMs = Math.max(this.timing.blue.peakMs, blue.elapsedMs)
    const redFatal = Boolean(red.error && !red.timedOut)
    const blueFatal = Boolean(blue.error && !blue.timedOut)
    if (redFatal && blueFatal) {
      s.winner = null
      s.loser = null
      s.endReason = 'script-error'
      s.finished = true
      s.draw = true
      return { winner: null, loser: null, reason: 'script-error', tick: s.tick, finished: true, draw: true }
    }
    const redResult = this.engine.registerScriptTiming('red', red.timedOut ? 26 : red.elapsedMs, redFatal)
    if (redResult.finished) return redResult
    const blueResult = this.engine.registerScriptTiming('blue', blue.timedOut ? 26 : blue.elapsedMs, blueFatal)
    if (blueResult.finished) return blueResult
    return this.engine.step({ red: red.commands, blue: blue.commands })
  }

  async step(): Promise<ArenaSnapshot> {
    const result = await this.stepOne()
    return snapshot(this.engine, result, this.timing)
  }

  /**
   * Headless fast simulation: advances ticks back-to-back within a short frame budget so the browser stays
   * responsive and streams live unit / resource counts while finishing a full match in seconds.
   */
  async stepBatch(budgetMs = 28, maxSteps = 24): Promise<{ snapshot: ArenaSnapshot; steps: number }> {
    const started = performance.now()
    let steps = 0
    let result: MatchResult | null = null
    while (steps < maxSteps) {
      result = await this.stepOne()
      steps += 1
      if (result.finished || result.winner) break
      if (performance.now() - started >= budgetMs) break
    }
    const s = this.engine.state
    const finalResult = result ?? { winner: s.winner, loser: s.loser, reason: s.endReason, tick: s.tick, finished: s.finished, draw: s.draw }
    return { snapshot: snapshot(this.engine, finalResult, this.timing), steps }
  }

  dispose() {
    this.workers.red.dispose()
    this.workers.blue.dispose()
  }
}
