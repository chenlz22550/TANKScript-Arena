import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BASIC_CAPTURE_SCRIPT } from '@tankscript/engine'
import type { LeagueEntrant } from '@tankscript/engine'
import { trackFeatureUse, trackPageView, trackTargetEngage } from './analyticsClient'
import { apiClient } from './api/client'
import { AdminStatsView } from './components/AdminStatsView'
import { ArenaStatusCard } from './components/ArenaStatusCard'
import { LeaderboardPanel } from './components/LeaderboardPanel'
import type { LeaderboardItem } from './components/LeaderboardPanel'
import { TopBar } from './components/TopBar'
import type { TopBarView } from './components/TopBar'
import { AppModals } from './components/arena/AppModals'
import type { GauntletTarget } from './components/arena/AppModals'
import { ArenaViewport } from './components/arena/ArenaViewport'
import { SAMPLE_LIST, SAMPLE_NAMES, SAMPLE_SCRIPTS } from './components/arena/types'
import type { RunMode, SpectatorDuelContext } from './components/arena/types'
import { WorkbenchView } from './components/workbench/WorkbenchView'
import { useAdminSession } from './hooks/useAdminSession'
import { useArenaMatch } from './hooks/useArenaMatch'
import { useLeaderboard } from './hooks/useLeaderboard'
import { useScriptLibrary } from './hooks/useScriptLibrary'
import { useSubmissionFlow } from './hooks/useSubmissionFlow'
import { COPY, getMapHudCopy } from './i18n'
import type { Language } from './i18n'
import { parseScriptMeta, resolveLeaderboardModel } from './scriptMeta'

function App() {
  const [language, setLanguage] = useState<Language>(() => {
    try {
      return window.localStorage.getItem('tankscript-language') === 'en' ? 'en' : 'zh'
    } catch {
      return 'zh'
    }
  })
  const text = COPY[language]
  const languageRef = useRef(language)
  languageRef.current = language

  const library = useScriptLibrary()
  const script = library.activeDraft?.code ?? ''
  const hasScript = script.trim().length > 0

  const [activeView, setActiveView] = useState<TopBarView>('arena')
  const [theater, setTheater] = useState(false)
  const [showTerrainGuide, setShowTerrainGuide] = useState(false)
  const [showDebugDrawer, setShowDebugDrawer] = useState(false)
  const [leagueModalOpen, setLeagueModalOpen] = useState(false)
  const [reviewModalOpen, setReviewModalOpen] = useState(false)
  const [gauntletTarget, setGauntletTarget] = useState<GauntletTarget | null>(null)
  const [toast, setToast] = useState('')
  const toastTimerRef = useRef<number | null>(null)
  const pageViewTrackedRef = useRef(false)
  const pendingOpenLeagueRef = useRef(false)
  const pauseMatchRef = useRef<() => void>(() => undefined)
  const onAdminLogoutCleanupRef = useRef<() => void>(() => undefined)
  const onDeleteChallengeRef = useRef<(target: LeaderboardItem) => void>(() => undefined)
  const launchDuelRef = useRef<(ctx: SpectatorDuelContext, mode: RunMode) => boolean>(() => false)

  const showToast = useCallback((message: string, duration = 2200) => {
    setToast(message)
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => {
      setToast('')
      toastTimerRef.current = null
    }, duration)
  }, [])

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    }
  }, [])

  useEffect(() => {
    try {
      window.localStorage.setItem('tankscript-language', language)
    } catch {
      /* storage may be unavailable */
    }
  }, [language])

  useEffect(() => {
    if (!theater) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTheater(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [theater])

  const handleAdminVerified = useCallback(() => {
    if (pendingOpenLeagueRef.current) {
      pendingOpenLeagueRef.current = false
      pauseMatchRef.current()
      setLeagueModalOpen(true)
    }
  }, [])

  const handleAdminLoggedOut = useCallback(() => {
    setActiveView(prev => (prev === 'stats' ? 'arena' : prev))
    setReviewModalOpen(false)
    setLeagueModalOpen(false)
    pendingOpenLeagueRef.current = false
    onAdminLogoutCleanupRef.current()
  }, [])

  const admin = useAdminSession({
    text,
    showToast,
    onAdminVerified: handleAdminVerified,
    onAdminLoggedOut: handleAdminLoggedOut,
  })

  useEffect(() => {
    if (!admin.isAdmin && activeView === 'stats') {
      setActiveView('arena')
    }
  }, [admin.isAdmin, activeView])

  useEffect(() => {
    if (!admin.adminCheckDone || pageViewTrackedRef.current) return
    pageViewTrackedRef.current = true
    if (admin.isAdmin) return
    trackPageView({ language: languageRef.current, isAdmin: false })
  }, [admin.adminCheckDone, admin.isAdmin])

  const handleAdminSessionExpired = useCallback(() => {
    admin.setIsAdmin(false)
  }, [admin])

  const handleEntryDeleted = useCallback((target: LeaderboardItem) => {
    onDeleteChallengeRef.current(target)
  }, [])

  const handleLaunchDuel = useCallback((ctx: SpectatorDuelContext, mode: RunMode) => {
    return launchDuelRef.current(ctx, mode)
  }, [])

  const board = useLeaderboard({
    text,
    isAdmin: admin.isAdmin,
    languageRef,
    isAdminRef: admin.isAdminRef,
    onAdminSessionExpired: handleAdminSessionExpired,
    onEntryDeleted: handleEntryDeleted,
    onLaunchDuel: handleLaunchDuel,
    showToast,
  })

  const parsedMeta = useMemo(() => parseScriptMeta(script), [script])
  const matchedSample = useMemo(
    () => Object.entries(SAMPLE_SCRIPTS).find(([, source]) => source === script)?.[0] ?? null,
    [script],
  )
  const detectedModel = parsedMeta.model ?? (matchedSample ? text.officialModel : null)
  const detectedEffort = parsedMeta.effort
  const detectedDate = parsedMeta.generatedDate
  const detectedScriptName =
    parsedMeta.scriptName ??
    library.activeDraft?.name ??
    matchedSample ??
    (hasScript ? (language === 'zh' ? '自定义脚本' : 'Custom Script') : '')

  const submission = useSubmissionFlow({
    language,
    text,
    isAdmin: admin.isAdmin,
    parsedMeta,
    activeDraftName: library.activeDraft?.name,
    onLeaderboardUpdated: board.setLeaderboard,
    showToast,
  })

  onDeleteChallengeRef.current = submission.clearChallengeOnDelete
  onAdminLogoutCleanupRef.current = () => {
    submission.setChallengeResult(false)
    board.setDeleteTarget(null)
  }

  const notifyNeedScript = useCallback(() => {
    showToast(text.needScript, 2400)
  }, [showToast, text.needScript])

  const enterArenaView = useCallback(() => {
    setActiveView('arena')
  }, [])

  const arena = useArenaMatch({
    activeView,
    script,
    activeDraftName: library.activeDraft?.name,
    text,
    languageRef,
    isAdminRef: admin.isAdminRef,
    isAdmin: admin.isAdmin,
    challengeActive: Boolean(submission.challenge),
    challengeResultOpen: submission.challengeResult,
    notifyNeedScript,
    showToast,
    onChallengeVictory: submission.handleChallengeVictory,
    onDismissChallengeResult: submission.dismissChallengeResult,
    onEnterArenaView: enterArenaView,
  })

  pauseMatchRef.current = arena.pauseMatch

  const scriptPending = arena.matchStarted && !arena.isSpectatorDuel && hasScript && script !== arena.appliedScript
  const hudRedLabel = arena.matchStarted ? arena.appliedRedName || text.noScriptLabel : detectedScriptName || text.noScriptLabel
  const hudRedModel = arena.matchStarted ? arena.appliedRedModel : detectedModel
  const mapHudCopy = useMemo(() => getMapHudCopy(language), [language])

  const handleSelectView = useCallback(
    (view: TopBarView) => {
      if (view === 'stats' && !admin.isAdminRef.current) return
      setLeagueModalOpen(false)
      if (view !== 'arena') arena.pauseMatch()
      if (view === 'workbench' && activeView !== 'workbench') {
        trackFeatureUse('workbench', { language: languageRef.current, isAdmin: admin.isAdminRef.current })
      }
      setActiveView(view)
    },
    [activeView, admin.isAdminRef, arena],
  )

  const chooseSampleFromArena = useCallback(
    (name: string) => {
      if (!name || !(name in SAMPLE_SCRIPTS)) return
      library.cloneSample(name, SAMPLE_SCRIPTS[name])
      showToast(`${text.loaded}「${name}」`, 1800)
    },
    [library, showToast, text.loaded],
  )

  const handleDeployFromWorkbench = useCallback(
    (code: string, name: string, mode: RunMode) => {
      if (!code.trim()) {
        notifyNeedScript()
        return
      }
      if (!library.activeDraft || library.activeDraft.code !== code) {
        const existing = library.drafts.find(draft => draft.code === code)
        if (existing) library.selectDraft(existing.id)
        else library.createDraft({ name, code })
      }
      arena.clearSpectatorDuel()
      arena.setRunMode(mode)
      setActiveView('arena')
      arena.setCountdown(null)
      arena.setReportOpen(false)
      if (arena.resetBattle(code, undefined, name)) {
        trackFeatureUse(mode === 'headless' ? 'battle_headless' : 'battle_3d', {
          language: languageRef.current,
          isAdmin: admin.isAdminRef.current,
        })
        showToast(text.battleStarted, 1800)
      }
    },
    [admin.isAdminRef, arena, library, notifyNeedScript, showToast, text.battleStarted],
  )

  const handleOpenGauntlet = useCallback(
    (code: string, name: string) => {
      if (!code.trim()) {
        notifyNeedScript()
        return
      }
      const meta = parseScriptMeta(code)
      const matched = Object.entries(SAMPLE_SCRIPTS).find(([, source]) => source === code)?.[0] ?? null
      const model = meta.model ?? (matched ? text.officialModel : null)
      arena.pauseMatch()
      setGauntletTarget({ code, name: meta.scriptName ?? name, model })
      trackFeatureUse('gauntlet', { language: languageRef.current, isAdmin: admin.isAdminRef.current })
    },
    [admin.isAdminRef, arena, notifyNeedScript, text.officialModel],
  )

  const challengeRank = async (item: LeaderboardItem, modeOverride?: RunMode) => {
    if (!script.trim()) {
      notifyNeedScript()
      return
    }
    arena.clearSpectatorDuel()
    arena.setCountdown(null)
    arena.setReportOpen(false)
    if (modeOverride) arena.setRunMode(modeOverride)
    submission.setChallenge(item)
    setActiveView('arena')
    showToast(text.challengeLoading.replace('{rank}', String(item.rank)).replace('{name}', item.playerName), 2200)
    let blueSource = BASIC_CAPTURE_SCRIPT
    submission.challengeTokenRef.current = null
    try {
      const payload = await apiClient.getChallengeScript(item.rank)
      if (payload.scriptCode) blueSource = payload.scriptCode
      if (typeof payload.challengeToken === 'string') submission.challengeTokenRef.current = payload.challengeToken
    } catch {
      /* 离线模式：可练习，但没有挑战令牌，无法留榜 */
    }
    arena.setOpponentScript(blueSource)
    const blueLabel = `#${item.rank} ${item.playerName} · ${item.scriptName}`
    if (arena.resetBattle(script, blueSource, undefined, blueLabel)) {
      trackFeatureUse('challenge', { language: languageRef.current, isAdmin: admin.isAdminRef.current })
      trackTargetEngage({
        engageKind: 'challenge',
        targetId: item.id ?? `rank-${item.rank}`,
        targetLabel: `${item.playerName} · ${item.scriptName}`,
        modelName: resolveLeaderboardModel(item)?.label ?? item.modelName ?? '',
        language: languageRef.current,
        isAdmin: admin.isAdminRef.current,
      })
    }
  }

  const clearChallenge = useCallback(() => {
    submission.clearChallengeState()
    arena.resetOpponentToDefault()
  }, [arena, submission])

  const openLeagueModal = () => {
    if (!admin.isAdmin) {
      pendingOpenLeagueRef.current = true
      admin.setAdminModalOpen(true)
      showToast(text.admin.leagueAdminOnly, 2400)
      return
    }
    arena.pauseMatch()
    setLeagueModalOpen(true)
  }

  const replayLeagueMatch = useCallback(
    (red: LeagueEntrant, blue: LeagueEntrant) => {
      setLeagueModalOpen(false)
      setGauntletTarget(null)
      submission.setChallenge(null)
      submission.challengeTokenRef.current = null
      arena.setRunMode('3d')
      setActiveView('arena')
      arena.setOpponentScript(blue.scriptCode)
      const entrantLabel = (e: LeagueEntrant) =>
        e.seedRank > 0 ? `#${e.seedRank} ${e.playerName} · ${e.scriptName}` : `${e.playerName} · ${e.scriptName}`
      const redLabel = entrantLabel(red)
      const blueLabel = entrantLabel(blue)
      arena.setSpectatorDuel({
        redCode: red.scriptCode,
        blueCode: blue.scriptCode,
        redLabel,
        blueLabel,
        redModel: red.modelName ?? null,
        redEffort: red.thinkingEffort ?? null,
        redDate: red.generatedDate ?? null,
      })
      if (arena.resetBattle(red.scriptCode, blue.scriptCode, redLabel, blueLabel, { preserveDuel: true })) {
        trackFeatureUse('battle_3d', { language: languageRef.current, isAdmin: admin.isAdminRef.current })
      }
    },
    [admin.isAdminRef, arena, submission],
  )

  launchDuelRef.current = (ctx, mode) => {
    submission.setChallenge(null)
    submission.challengeTokenRef.current = null
    arena.setRunMode(mode)
    setActiveView('arena')
    arena.setOpponentScript(ctx.blueCode)
    arena.setSpectatorDuel(ctx)
    return arena.resetBattle(ctx.redCode, ctx.blueCode, ctx.redLabel, ctx.blueLabel, { preserveDuel: true })
  }

  const start3dBattle = useCallback(() => {
    arena.setRunMode('3d')
    if (arena.resetBattle()) {
      trackFeatureUse('battle_3d', { language: languageRef.current, isAdmin: admin.isAdminRef.current })
      showToast(text.battleStarted, 1800)
    }
  }, [admin.isAdminRef, arena, showToast, text.battleStarted])

  const handleOpenChallengeModal = useCallback(() => {
    submission.openChallengeModal(arena.appliedRedModel, arena.appliedRedEffort)
  }, [arena.appliedRedEffort, arena.appliedRedModel, submission])

  const handleSubmitScore = useCallback(() => {
    void submission.submitScore({
      appliedScript: arena.appliedScript,
      appliedRedModel: arena.appliedRedModel,
      appliedRedEffort: arena.appliedRedEffort,
      appliedRedDate: arena.appliedRedDate,
      outcome: arena.outcome,
      redBaseHp: arena.redBase.hp,
      blueBaseHp: arena.blueBase.hp,
      owned: arena.owned,
    })
  }, [arena, submission])

  return (
    <div className="app-shell">
      <TopBar
        activeView={activeView}
        language={language}
        isAdmin={admin.isAdmin}
        leagueModalOpen={leagueModalOpen}
        reviewModalOpen={reviewModalOpen}
        pendingReviewCount={admin.pendingReviewCount}
        serverOnline={board.serverOnline}
        onSelectView={view => {
          setReviewModalOpen(false)
          handleSelectView(view)
        }}
        onOpenLeague={() => {
          setReviewModalOpen(false)
          openLeagueModal()
        }}
        onOpenReview={() => {
          setLeagueModalOpen(false)
          arena.pauseMatch()
          setReviewModalOpen(true)
        }}
        onLogoutAdmin={admin.logoutAdmin}
        onToggleLanguage={() => setLanguage(value => (value === 'zh' ? 'en' : 'zh'))}
      />

      {activeView === 'arena' ? (
        <main className={`main-layout${theater ? ' theater-mode' : ''}`}>
          <ArenaViewport
            arena={arena}
            language={language}
            copy={text}
            mapHudCopy={mapHudCopy}
            hasScript={hasScript}
            detectedModel={detectedModel}
            hudRedLabel={hudRedLabel}
            hudRedModel={hudRedModel}
            theater={theater}
            showTerrainGuide={showTerrainGuide}
            showDebugDrawer={showDebugDrawer}
            isAdmin={admin.isAdmin}
            challenge={submission.challenge}
            challengeResultOpen={submission.challengeResult}
            onTerrainGuideChange={setShowTerrainGuide}
            onToggleTerrainGuide={() => setShowTerrainGuide(v => !v)}
            onToggleDebugDrawer={() => setShowDebugDrawer(v => !v)}
            onCloseDebugDrawer={() => setShowDebugDrawer(false)}
            onToggleTheater={() => setTheater(v => !v)}
            onStart3dFromStandby={start3dBattle}
            onRechallenge={target => void challengeRank(target)}
            onOpenClaim={handleOpenChallengeModal}
          />

          {!theater && (
            <aside className="right-column">
              <ArenaStatusCard
                language={language}
                hasScript={hasScript}
                scriptName={detectedScriptName}
                modelName={detectedModel}
                effort={detectedEffort}
                generatedDate={detectedDate}
                scriptPending={scriptPending}
                sampleNames={SAMPLE_NAMES}
                challenge={submission.challenge}
                outcome={arena.outcome}
                isAdmin={admin.isAdmin}
                onOpenWorkbench={() => handleSelectView('workbench')}
                onStartBattle={start3dBattle}
                onFastRun={() => arena.enterHeadlessMode(true, true)}
                onSelectSample={chooseSampleFromArena}
                onOpenChallengeResult={handleOpenChallengeModal}
                onRechallenge={target => void challengeRank(target)}
                onClearChallenge={clearChallenge}
              />

              <LeaderboardPanel
                language={language}
                items={board.leaderboard}
                rankQuery={board.rankQuery}
                isAdmin={admin.isAdmin}
                duelMode={board.duelMode}
                duelRed={board.duelRed}
                duelBlue={board.duelBlue}
                duelLoading={board.duelLoading}
                onRankQueryChange={board.setRankQuery}
                onRefresh={board.refreshLeaderboard}
                onToggleDuelMode={() => board.setDuelMode(v => !v)}
                onOpenLeague={openLeagueModal}
                onSelectDuelRed={board.setDuelRed}
                onSelectDuelBlue={board.setDuelBlue}
                onSwapDuel={board.swapDuel}
                onClearDuel={board.clearDuel}
                onStartDuel={mode => void board.startLadderDuel(mode)}
                onChallenge={(item, mode) => void challengeRank(item, mode)}
                onReorder={(from, to) => void board.reorderRank(from, to)}
                onRequestDelete={board.setDeleteTarget}
                onOpenHistory={board.setHistoryItem}
              />
            </aside>
          )}
        </main>
      ) : activeView === 'stats' && admin.isAdmin ? (
        <AdminStatsView language={language} />
      ) : (
        <WorkbenchView
          language={language}
          library={library}
          samples={SAMPLE_LIST}
          appliedScript={arena.appliedScript}
          leaderboard={board.leaderboard}
          onDeploy3D={(code, name) => handleDeployFromWorkbench(code, name, '3d')}
          onDeployHeadless={(code, name) => handleDeployFromWorkbench(code, name, 'headless')}
          onOpenGauntlet={handleOpenGauntlet}
          onReplayMatch={replayLeagueMatch}
          onNotify={msg => showToast(msg, 2200)}
        />
      )}

      <AppModals
        language={language}
        copy={text}
        admin={admin}
        board={board}
        arena={arena}
        submission={submission}
        gauntletTarget={gauntletTarget}
        leagueModalOpen={leagueModalOpen}
        reviewModalOpen={reviewModalOpen}
        onCloseAdminModal={() => {
          pendingOpenLeagueRef.current = false
          admin.setAdminModalOpen(false)
        }}
        onCloseGauntlet={() => setGauntletTarget(null)}
        onCloseLeague={() => setLeagueModalOpen(false)}
        onCloseReview={() => setReviewModalOpen(false)}
        onReplayMatch={replayLeagueMatch}
        onSubmitScore={handleSubmitScore}
        onToast={msg => showToast(msg, 3200)}
      />

      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}

export default App
