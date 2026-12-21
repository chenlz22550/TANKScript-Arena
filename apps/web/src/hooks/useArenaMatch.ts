import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MutableRefObject } from 'react'
import { BASIC_CAPTURE_SCRIPT } from '@tankscript/engine'
import type { MatchPhase, TeamCombatStats } from '@tankscript/engine'
import { trackFeatureUse } from '../analyticsClient'
import { ArenaController } from '../arenaController'
import type { ArenaSnapshot, StrategicView } from '../arenaController'
import type { SceneProjectile, SceneView } from '../battleScene3D'
import type { TopBarView } from '../components/TopBar'
import {
  AUTO_NEXT_SECONDS,
  EMPTY_STATS,
  EMPTY_STRATEGIC,
  ENGINE_TERRAIN,
  INITIAL_BASES,
  INITIAL_INCOME,
  INITIAL_NODES,
  INITIAL_STATE,
  INITIAL_UNITS,
  SAMPLE_SCRIPTS,
} from '../components/arena/types'
import type {
  ArenaTiming,
  AttackView,
  Base,
  MatchOutcome,
  Node,
  RunMode,
  SpectatorDuelContext,
  Team,
  Unit,
  VisionMode,
} from '../components/arena/types'
import { COPY } from '../i18n'
import type { AppCopy, Language } from '../i18n'
import { parseScriptMeta } from '../scriptMeta'

export interface UseArenaMatchOptions {
  activeView: TopBarView
  script: string
  activeDraftName: string | undefined
  text: AppCopy
  languageRef: MutableRefObject<Language>
  isAdminRef: MutableRefObject<boolean>
  isAdmin: boolean
  challengeActive: boolean
  challengeResultOpen: boolean
  notifyNeedScript: () => void
  showToast: (message: string, duration?: number) => void
  onChallengeVictory: (redModel: string | null, redEffort: string | null) => void
  onDismissChallengeResult: () => void
  onEnterArenaView: () => void
}

export function useArenaMatch({
  activeView,
  script,
  activeDraftName,
  text,
  languageRef,
  isAdminRef,
  isAdmin,
  challengeActive,
  challengeResultOpen,
  notifyNeedScript,
  showToast,
  onChallengeVictory,
  onDismissChallengeResult,
  onEnterArenaView,
}: UseArenaMatchOptions) {
  const [runMode, setRunMode] = useState<RunMode>(() => {
    try {
      return new URLSearchParams(window.location.search).get('mode') === 'headless' ? 'headless' : '3d'
    } catch {
      return '3d'
    }
  })
  const [matchId, setMatchId] = useState(0)
  const [headlessStats, setHeadlessStats] = useState({ elapsedMs: 0, ticksPerSec: 0 })
  const [running, setRunning] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [zoom, setZoom] = useState(2.2)
  const [sceneView, setSceneView] = useState<SceneView>('tilted')
  const [vision, setVision] = useState<VisionMode>('all')
  const [tick, setTick] = useState(0)
  const [units, setUnits] = useState<Unit[]>(INITIAL_UNITS)
  const [terrain, setTerrain] = useState<Uint8Array | number[]>(ENGINE_TERRAIN)
  const [recentAttacks, setRecentAttacks] = useState<AttackView[]>([])
  const [projectiles, setProjectiles] = useState<SceneProjectile[]>([])
  const [nodes, setNodes] = useState<Node[]>(INITIAL_NODES)
  const [bases, setBases] = useState<Base[]>(INITIAL_BASES)
  const [resources, setResources] = useState({ red: INITIAL_STATE.resources.red, blue: INITIAL_STATE.resources.blue })
  const [income, setIncome] = useState<Record<Team, number>>(INITIAL_INCOME)
  const [phase, setPhase] = useState<MatchPhase>(INITIAL_STATE.phase)
  const [strategic, setStrategic] = useState<Record<Team, StrategicView>>(EMPTY_STRATEGIC)
  const [maxTicks, setMaxTicks] = useState(INITIAL_STATE.maxTicks)
  const [outcome, setOutcome] = useState<MatchOutcome | null>(null)
  const [stats, setStats] = useState<Record<Team, TeamCombatStats>>(EMPTY_STATS)
  const [reportOpen, setReportOpen] = useState(false)
  const [countdown, setCountdown] = useState<number | null>(null)
  const [timing, setTiming] = useState<ArenaTiming>({
    red: { elapsedMs: 0, peakMs: 0 },
    blue: { elapsedMs: 0, peakMs: 0 },
    timeout: { red: 0, blue: 0 },
  })
  const [appliedScript, setAppliedScript] = useState('')
  const [appliedRedName, setAppliedRedName] = useState('')
  const [appliedRedModel, setAppliedRedModel] = useState<string | null>(null)
  const [appliedRedEffort, setAppliedRedEffort] = useState<string | null>(null)
  const [appliedRedDate, setAppliedRedDate] = useState<string | null>(null)
  const [appliedBlueName, setAppliedBlueName] = useState('官方基础夺点 AI')
  const [opponentScript, setOpponentScript] = useState(BASIC_CAPTURE_SCRIPT)
  const [logs, setLogs] = useState<string[]>(['[000] 待命中 · 请选择官方示例或前往脚本工作台配置脚本'])
  const [isSpectatorDuel, setIsSpectatorDuel] = useState(false)

  const spectatorDuelRef = useRef<SpectatorDuelContext | null>(null)
  const controllerRef = useRef<ArenaController | null>(null)
  const appliedRedMetaRef = useRef<{ model: string | null; effort: string | null }>({ model: null, effort: null })
  appliedRedMetaRef.current = { model: appliedRedModel, effort: appliedRedEffort }
  const onChallengeVictoryRef = useRef(onChallengeVictory)
  onChallengeVictoryRef.current = onChallengeVictory

  const applyArenaSnapshot = useCallback((snapshot: ArenaSnapshot) => {
    setTick(snapshot.tick)
    setUnits(
      snapshot.units.map(unit => ({
        id: unit.id,
        team: unit.team,
        type: unit.type,
        x: unit.x,
        y: unit.y,
        hp: unit.hp,
        maxHp: unit.maxHp,
        cooldown: unit.attackCooldown,
        facing: unit.facing,
        turretAngle: unit.turretAngle,
        moving: unit.moving,
        lastFiredTick: unit.lastFiredTick,
      })),
    )
    setTerrain(snapshot.terrain)
    setRecentAttacks(snapshot.recentAttacks)
    // No more ticks will advance these rounds. Leave the impact and HQ collapse visible.
    setProjectiles(snapshot.result.finished ? [] : snapshot.projectiles)
    setBases([
      { team: 'red', x: snapshot.bases.red.x, y: snapshot.bases.red.y, hp: snapshot.bases.red.hp, maxHp: snapshot.bases.red.maxHp },
      { team: 'blue', x: snapshot.bases.blue.x, y: snapshot.bases.blue.y, hp: snapshot.bases.blue.hp, maxHp: snapshot.bases.blue.maxHp },
    ])
    setNodes(
      snapshot.resourceNodes.map(node => ({
        id: node.id,
        x: node.x,
        y: node.y,
        owner: node.owner,
        income: node.incomePerSec,
        progress: node.owner === 'blue' ? Math.abs(node.captureProgress) : Math.max(0, node.captureProgress),
        kind: node.kind,
      })),
    )
    setResources({ red: Math.floor(snapshot.resources.red), blue: Math.floor(snapshot.resources.blue) })
    setIncome(snapshot.incomePerSec)
    setPhase(snapshot.phase)
    setStrategic(snapshot.strategic)
    setMaxTicks(snapshot.maxTicks)
    setStats(snapshot.stats)
    setTiming({
      red: snapshot.timing.red,
      blue: snapshot.timing.blue,
      timeout: { red: snapshot.timeout.red.total, blue: snapshot.timeout.blue.total },
    })
    if (snapshot.logs.length) setLogs(snapshot.logs)
  }, [])

  useEffect(() => {
    return () => {
      controllerRef.current?.dispose()
      controllerRef.current = null
    }
  }, [])

  // 3D simulation loop
  useEffect(() => {
    if (!running || runMode !== '3d' || activeView !== 'arena') return
    let cancelled = false
    let inFlight = false
    const controller = controllerRef.current
    if (!controller) return
    const timer = window.setInterval(async () => {
      if (cancelled || inFlight || controllerRef.current !== controller) return
      inFlight = true
      try {
        const snapshot = await controller.step()
        if (cancelled || controllerRef.current !== controller) return
        applyArenaSnapshot(snapshot)
        if (snapshot.result.finished || snapshot.result.winner) {
          const result = snapshot.result
          setRunning(false)
          setOutcome({ winner: result.winner, draw: Boolean(result.draw), reason: result.reason, tick: result.tick })
          if (result.winner === 'red' && !result.draw && challengeActive) {
            onChallengeVictoryRef.current(appliedRedMetaRef.current.model, appliedRedMetaRef.current.effort)
          } else {
            setReportOpen(true)
            setCountdown(challengeActive ? null : AUTO_NEXT_SECONDS)
          }
          const line = result.draw
            ? `[match] draw reason=${result.reason ?? 'time-limit'} · ${COPY[languageRef.current].drawLog}`
            : `[match] winner=${result.winner} reason=${result.reason ?? 'time-limit'}`
          setLogs(previous => [line, ...previous].slice(0, 8))
        }
      } catch (error) {
        if (!cancelled && controllerRef.current === controller) {
          setRunning(false)
          setLogs(previous => [`[engine] ${error instanceof Error ? error.message : String(error)}`, ...previous].slice(0, 8))
        }
      } finally {
        inFlight = false
      }
    }, Math.max(20, 100 / speed))
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [running, runMode, activeView, speed, matchId, applyArenaSnapshot, challengeActive, isAdmin, languageRef])

  // Headless simulation loop
  useEffect(() => {
    if (!running || runMode !== 'headless' || activeView !== 'arena') return
    let cancelled = false
    const controller = controllerRef.current
    if (!controller) return
    const startedAt = performance.now()
    const startTick = controller.engine.state.tick
    const pump = async () => {
      while (!cancelled && controllerRef.current === controller) {
        try {
          const { snapshot } = await controller.stepBatch(28, 24)
          if (cancelled || controllerRef.current !== controller) return
          const elapsed = Math.max(1, performance.now() - startedAt)
          const doneTicks = Math.max(0, snapshot.tick - startTick)
          setHeadlessStats({ elapsedMs: elapsed, ticksPerSec: Math.round((doneTicks / elapsed) * 1000) })
          applyArenaSnapshot(snapshot)
          if (snapshot.result.finished || snapshot.result.winner) {
            const result = snapshot.result
            setRunning(false)
            setOutcome({ winner: result.winner, draw: Boolean(result.draw), reason: result.reason, tick: result.tick })
            setCountdown(null)
            if (result.winner === 'red' && !result.draw && challengeActive) {
              onChallengeVictoryRef.current(appliedRedMetaRef.current.model, appliedRedMetaRef.current.effort)
            }
            const line = result.draw
              ? `[headless] draw reason=${result.reason ?? 'time-limit'} · ${(elapsed / 1000).toFixed(2)}s`
              : `[headless] winner=${result.winner} reason=${result.reason ?? 'time-limit'} · ${result.tick}t in ${(elapsed / 1000).toFixed(2)}s`
            setLogs(previous => [line, ...previous].slice(0, 8))
            return
          }
        } catch (error) {
          if (!cancelled && controllerRef.current === controller) {
            setRunning(false)
            setLogs(previous => [`[headless] ${error instanceof Error ? error.message : String(error)}`, ...previous].slice(0, 8))
          }
          return
        }
        await new Promise<void>(resolve => window.setTimeout(resolve, 0))
      }
    }
    void pump()
    return () => {
      cancelled = true
    }
  }, [running, runMode, activeView, matchId, applyArenaSnapshot, challengeActive, isAdmin])

  useEffect(() => {
    if (tick >= maxTicks) setRunning(false)
  }, [tick, maxTicks])

  const counts = useMemo(
    () => ({
      red: {
        light: units.filter(u => u.team === 'red' && u.type === 'light').length,
        medium: units.filter(u => u.team === 'red' && u.type === 'medium').length,
        heavy: units.filter(u => u.team === 'red' && u.type === 'heavy').length,
      },
      blue: {
        light: units.filter(u => u.team === 'blue' && u.type === 'light').length,
        medium: units.filter(u => u.team === 'blue' && u.type === 'medium').length,
        heavy: units.filter(u => u.team === 'blue' && u.type === 'heavy').length,
      },
    }),
    [units],
  )

  const owned = useMemo(
    () => ({
      red: nodes.filter(n => n.owner === 'red').length,
      blue: nodes.filter(n => n.owner === 'blue').length,
    }),
    [nodes],
  )

  const redBase = bases.find(base => base.team === 'red') ?? bases[0]
  const blueBase = bases.find(base => base.team === 'blue') ?? bases[1]
  const matchStarted = appliedScript.trim().length > 0

  const clearSpectatorDuel = useCallback(() => {
    spectatorDuelRef.current = null
    setIsSpectatorDuel(false)
  }, [])

  const setSpectatorDuel = useCallback((ctx: SpectatorDuelContext) => {
    spectatorDuelRef.current = ctx
    setIsSpectatorDuel(true)
  }, [])

  const resetBattle = useCallback(
    (
      redSource?: string,
      blueSource?: string,
      redLabel?: string,
      blueLabel?: string,
      opts?: { preserveDuel?: boolean },
    ) => {
      const activeDuel = opts?.preserveDuel ? spectatorDuelRef.current : null
      if (!opts?.preserveDuel && redSource === undefined) {
        spectatorDuelRef.current = null
        setIsSpectatorDuel(false)
      }
      const resolvedRedSource = redSource ?? activeDuel?.redCode ?? script
      const resolvedBlueSource = blueSource ?? activeDuel?.blueCode ?? opponentScript
      const resolvedRedLabelArg = redLabel ?? activeDuel?.redLabel
      const resolvedBlueLabelArg = blueLabel ?? activeDuel?.blueLabel
      if (!resolvedRedSource.trim()) {
        notifyNeedScript()
        return false
      }
      const meta = parseScriptMeta(resolvedRedSource)
      const matched = Object.entries(SAMPLE_SCRIPTS).find(([, source]) => source === resolvedRedSource)?.[0] ?? null
      const resolvedModel = activeDuel?.redModel ?? meta.model ?? (matched ? COPY[languageRef.current].officialModel : null)
      const resolvedName =
        resolvedRedLabelArg ??
        meta.scriptName ??
        matched ??
        (activeDraftName ||
          (resolvedModel ? `${resolvedModel} AI` : languageRef.current === 'zh' ? '自定义脚本' : 'Custom Script'))

      controllerRef.current?.dispose()
      const controller = new ArenaController(resolvedRedSource, resolvedBlueSource)
      controllerRef.current = controller
      applyArenaSnapshot(controller.initialSnapshot())
      setAppliedScript(resolvedRedSource)
      setAppliedRedName(resolvedName)
      setAppliedRedModel(resolvedModel)
      setAppliedRedEffort(activeDuel?.redEffort ?? meta.effort)
      setAppliedRedDate(activeDuel?.redDate ?? meta.generatedDate)
      if (resolvedBlueLabelArg !== undefined) setAppliedBlueName(resolvedBlueLabelArg)
      setHeadlessStats({ elapsedMs: 0, ticksPerSec: 0 })
      setOutcome(null)
      onDismissChallengeResult()
      setReportOpen(false)
      setCountdown(null)
      setMatchId(id => id + 1)
      setRunning(true)
      setLogs([`[000] ArenaEngine · ${resolvedModel ? `[${resolvedModel}] ` : ''}${resolvedName} 已部署`])
      return true
    },
    [activeDraftName, applyArenaSnapshot, languageRef, notifyNeedScript, onDismissChallengeResult, opponentScript, script],
  )

  const restartCurrentMatch = useCallback(() => {
    if (spectatorDuelRef.current) {
      return resetBattle(undefined, undefined, undefined, undefined, { preserveDuel: true })
    }
    return resetBattle()
  }, [resetBattle])

  const manualRestartMatch = useCallback(() => {
    if (!restartCurrentMatch()) return false
    trackFeatureUse(runMode === 'headless' ? 'battle_headless' : 'battle_3d', {
      language: languageRef.current,
      isAdmin: isAdminRef.current,
    })
    return true
  }, [isAdminRef, languageRef, restartCurrentMatch, runMode])

  const enterHeadlessMode = useCallback(
    (restart = false, forceWorkbench = false) => {
      const switchedFromNonHeadless = runMode !== 'headless'
      setRunMode('headless')
      onEnterArenaView()
      setCountdown(null)
      setReportOpen(false)
      if (forceWorkbench) {
        spectatorDuelRef.current = null
        setIsSpectatorDuel(false)
      }
      if (!forceWorkbench && spectatorDuelRef.current) {
        if (restart || !matchStarted || outcome) {
          if (resetBattle(undefined, undefined, undefined, undefined, { preserveDuel: true })) {
            trackFeatureUse('battle_headless', { language: languageRef.current, isAdmin: isAdminRef.current })
          }
        } else {
          if (!running) setRunning(true)
          if (switchedFromNonHeadless) {
            trackFeatureUse('battle_headless', { language: languageRef.current, isAdmin: isAdminRef.current })
          }
        }
        return
      }
      if (!script.trim()) {
        if (restart) notifyNeedScript()
        return
      }
      if (restart || !matchStarted || outcome || script !== appliedScript) {
        if (resetBattle()) {
          trackFeatureUse('battle_headless', { language: languageRef.current, isAdmin: isAdminRef.current })
        }
      } else {
        if (!running) setRunning(true)
        if (switchedFromNonHeadless) {
          trackFeatureUse('battle_headless', { language: languageRef.current, isAdmin: isAdminRef.current })
        }
      }
    },
    [appliedScript, isAdminRef, languageRef, matchStarted, notifyNeedScript, onEnterArenaView, outcome, resetBattle, runMode, running, script],
  )

  const enter3dMode = useCallback(() => {
    setRunMode('3d')
    if (outcome && !challengeResultOpen) setReportOpen(true)
  }, [challengeResultOpen, outcome])

  const togglePlayPause = useCallback(() => {
    if (!matchStarted) {
      if (manualRestartMatch()) showToast(text.battleStarted, 1800)
      return
    }
    setRunning(value => !value)
  }, [manualRestartMatch, matchStarted, showToast, text.battleStarted])

  const pauseMatch = useCallback(() => {
    setRunning(false)
    setCountdown(null)
  }, [])

  // Auto-next countdown for non-challenge matches
  useEffect(() => {
    if (countdown === null) return
    if (countdown <= 0) {
      restartCurrentMatch()
      return
    }
    const timer = window.setTimeout(() => setCountdown(value => (value === null ? null : value - 1)), 1000)
    return () => window.clearTimeout(timer)
  }, [countdown, restartCurrentMatch])

  const stayAndReview = useCallback(() => {
    setCountdown(null)
    setReportOpen(false)
  }, [])

  const resetOpponentToDefault = useCallback(() => {
    setOpponentScript(BASIC_CAPTURE_SCRIPT)
    setAppliedBlueName('官方基础夺点 AI')
  }, [])

  return {
    runMode,
    setRunMode,
    headlessStats,
    running,
    setRunning,
    speed,
    setSpeed,
    zoom,
    setZoom,
    sceneView,
    setSceneView,
    vision,
    setVision,
    tick,
    units,
    terrain,
    recentAttacks,
    projectiles,
    nodes,
    bases,
    redBase,
    blueBase,
    resources,
    income,
    phase,
    strategic,
    maxTicks,
    outcome,
    stats,
    reportOpen,
    setReportOpen,
    countdown,
    setCountdown,
    timing,
    logs,
    counts,
    owned,
    matchStarted,
    appliedScript,
    appliedRedName,
    appliedRedModel,
    appliedRedEffort,
    appliedRedDate,
    appliedBlueName,
    setOpponentScript,
    isSpectatorDuel,
    clearSpectatorDuel,
    setSpectatorDuel,
    resetBattle,
    restartCurrentMatch,
    manualRestartMatch,
    enterHeadlessMode,
    enter3dMode,
    togglePlayPause,
    pauseMatch,
    stayAndReview,
    resetOpponentToDefault,
  }
}
