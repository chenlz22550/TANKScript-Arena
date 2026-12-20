import { useEffect, useMemo, useRef, useState } from 'react'
import type { LeagueEntrant } from '@tankscript/engine'
import { runQuickMatch } from '../../sandboxBenchmark'
import type { QuickMatchResult } from '../../sandboxBenchmark'
import type { SampleScriptItem } from './ScriptSidebar'
import type { WorkbenchLeaderboardEntry } from './WorkbenchTools'
import type { WorkbenchToolsCopy } from './workbenchToolsCopy'

interface TrialMatchCard {
  id: string
  mySide: 'red' | 'blue'
  result: QuickMatchResult
  redEntrant: LeagueEntrant
  blueEntrant: LeagueEntrant
}

interface ChallengeScriptResponse {
  id?: string
  playerName?: string
  scriptName?: string
  modelName?: string
  thinkingEffort?: string
  generatedDate?: string
  note?: string
  scriptCode?: string
}

export interface UseTrialTabOptions {
  language: 'zh' | 'en'
  code: string
  hasCode: boolean
  scriptName: string
  modelName: string | null
  samples: SampleScriptItem[]
  leaderboard: WorkbenchLeaderboardEntry[]
  copy: WorkbenchToolsCopy
  onNotify?: (message: string) => void
}

export function useTrialTabState({
  language,
  code,
  hasCode,
  scriptName,
  modelName,
  samples,
  leaderboard,
  copy,
  onNotify,
}: UseTrialTabOptions) {
  const defaultOpponentKey = samples[0]
    ? `sample:${samples[0].name}`
    : leaderboard[0]
      ? `rank:${leaderboard[0].rank}`
      : ''
  const [opponentKey, setOpponentKey] = useState<string>(defaultOpponentKey)
  const [trialMode, setTrialMode] = useState<'single' | 'both'>('single')
  const [trialRunning, setTrialRunning] = useState(false)
  const [trialStatusText, setTrialStatusText] = useState('')
  const [trialProgressPct, setTrialProgressPct] = useState(0)
  const [trialError, setTrialError] = useState('')
  const [trialCards, setTrialCards] = useState<TrialMatchCard[]>([])
  const matchAbortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    if (!opponentKey && defaultOpponentKey) {
      setOpponentKey(defaultOpponentKey)
    }
  }, [defaultOpponentKey, opponentKey])

  useEffect(() => {
    return () => {
      matchAbortRef.current?.abort()
    }
  }, [])

  const top100Ladder = useMemo(
    () => [...leaderboard].sort((a, b) => a.rank - b.rank).slice(0, 100),
    [leaderboard],
  )

  const handleRunTrial = async () => {
    if (!hasCode) {
      onNotify?.(copy.emptyScriptWarn)
      return
    }
    matchAbortRef.current?.abort()
    const controller = new AbortController()
    matchAbortRef.current = controller
    setTrialRunning(true)
    setTrialError('')
    setTrialCards([])
    setTrialProgressPct(0)

    try {
      let oppEntrant: LeagueEntrant | null = null

      if (opponentKey.startsWith('sample:')) {
        const name = opponentKey.slice('sample:'.length)
        const sample = samples.find((s) => s.name === name) ?? samples[0]
        if (sample) {
          oppEntrant = {
            id: `sample-${sample.name}`,
            rank: 0,
            seedRank: 0,
            playerName: language === 'zh' ? '官方示例' : 'Official Sample',
            scriptName: sample.name,
            modelName: language === 'zh' ? '官方脚本' : 'Official',
            scriptCode: sample.code,
          }
        }
      } else if (opponentKey.startsWith('rank:')) {
        const rank = Number(opponentKey.slice('rank:'.length))
        const row = top100Ladder.find((item) => item.rank === rank)
        setTrialStatusText(copy.loadingOpp)
        try {
          const res = await fetch(`/api/leaderboard/${rank}/challenge-script`, { signal: controller.signal })
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          const payload = (await res.json()) as ChallengeScriptResponse
          if (!payload.scriptCode) throw new Error('empty script')
          oppEntrant = {
            id: payload.id ?? row?.id ?? `rank-${rank}`,
            rank,
            seedRank: rank,
            playerName: payload.playerName ?? row?.playerName ?? `#${rank}`,
            scriptName: payload.scriptName ?? row?.scriptName ?? `Rank #${rank}`,
            modelName: payload.modelName ?? row?.modelName,
            thinkingEffort: payload.thinkingEffort ?? row?.thinkingEffort,
            generatedDate: payload.generatedDate ?? row?.generatedDate,
            note: payload.note ?? row?.note,
            scriptCode: payload.scriptCode,
          }
        } catch (err) {
          if (controller.signal.aborted) return
          void err
          setTrialError(copy.oppFetchFailed)
          return
        }
      }

      if (!oppEntrant || controller.signal.aborted) {
        if (!controller.signal.aborted) setTrialError(copy.oppFetchFailed)
        return
      }

      const meEntrant: LeagueEntrant = {
        id: '__workbench_me__',
        rank: 0,
        seedRank: 0,
        playerName: modelName || (language === 'zh' ? '我的脚本' : 'My Script'),
        scriptName: scriptName || copy.myFallbackName,
        modelName: modelName ?? undefined,
        scriptCode: code,
      }

      const legs: Array<{ mySide: 'red' | 'blue'; red: LeagueEntrant; blue: LeagueEntrant }> =
        trialMode === 'single'
          ? [{ mySide: 'red', red: meEntrant, blue: oppEntrant }]
          : [
              { mySide: 'red', red: meEntrant, blue: oppEntrant },
              { mySide: 'blue', red: oppEntrant, blue: meEntrant },
            ]

      const cards: TrialMatchCard[] = []
      for (let i = 0; i < legs.length; i += 1) {
        if (controller.signal.aborted) break
        const leg = legs[i]
        setTrialStatusText(
          copy.runningLeg
            .replace('{cur}', String(i + 1))
            .replace('{total}', String(legs.length))
            .replace('{tick}', '0')
            .replace('{max}', '3000'),
        )
        const result = await runQuickMatch({
          redCode: leg.red.scriptCode,
          blueCode: leg.blue.scriptCode,
          signal: controller.signal,
          onProgress: (tick, maxTicks) => {
            const overall = ((i + tick / Math.max(1, maxTicks)) / legs.length) * 100
            setTrialProgressPct(Math.min(100, Math.round(overall)))
            setTrialStatusText(
              copy.runningLeg
                .replace('{cur}', String(i + 1))
                .replace('{total}', String(legs.length))
                .replace('{tick}', String(tick))
                .replace('{max}', String(maxTicks)),
            )
          },
        })
        if (controller.signal.aborted || result.aborted) break
        cards.push({
          id: `${leg.mySide}-${i}`,
          mySide: leg.mySide,
          result,
          redEntrant: leg.red,
          blueEntrant: leg.blue,
        })
        setTrialCards([...cards])
      }
      setTrialProgressPct(100)
    } finally {
      if (matchAbortRef.current === controller) {
        matchAbortRef.current = null
        setTrialRunning(false)
      }
    }
  }

  const handleCancelTrial = () => {
    matchAbortRef.current?.abort()
    matchAbortRef.current = null
    setTrialRunning(false)
  }

  const trialSummary = useMemo(() => {
    let wins = 0
    let losses = 0
    let draws = 0
    for (const card of trialCards) {
      if (card.result.draw || !card.result.winner) draws += 1
      else if (card.result.winner === card.mySide) wins += 1
      else losses += 1
    }
    return { wins, losses, draws }
  }, [trialCards])

  return {
    opponentKey,
    setOpponentKey,
    trialMode,
    setTrialMode,
    trialRunning,
    trialStatusText,
    trialProgressPct,
    trialError,
    trialCards,
    top100Ladder,
    trialSummary,
    handleRunTrial,
    handleCancelTrial,
  }
}

export type TrialTabState = ReturnType<typeof useTrialTabState>

export interface TrialTabProps {
  copy: WorkbenchToolsCopy
  hasCode: boolean
  samples: SampleScriptItem[]
  state: TrialTabState
  onOpenGauntlet: () => void
  onReplayMatch: (red: LeagueEntrant, blue: LeagueEntrant) => void
}

export function TrialTab({
  copy,
  hasCode,
  samples,
  state,
  onOpenGauntlet,
  onReplayMatch,
}: TrialTabProps) {
  const {
    opponentKey,
    setOpponentKey,
    trialMode,
    setTrialMode,
    trialRunning,
    trialStatusText,
    trialProgressPct,
    trialError,
    trialCards,
    top100Ladder,
    trialSummary,
    handleRunTrial,
    handleCancelTrial,
  } = state

  return (
    <>
      <div className="wb-card">
        <div className="wb-card-head">
          <span className="wb-card-title">{copy.trialTitle}</span>
          <span className="wb-card-sub">{copy.trialSub}</span>
        </div>

        <div className="wb-field">
          <label htmlFor="wb-opp-select">{copy.opponentLabel}</label>
          <select
            id="wb-opp-select"
            className="wb-select"
            value={opponentKey}
            disabled={trialRunning}
            onChange={(e) => setOpponentKey(e.target.value)}
          >
            {samples.length > 0 && (
              <optgroup label={copy.groupSamples}>
                {samples.map((s) => (
                  <option key={s.name} value={`sample:${s.name}`}>
                    {s.name}
                  </option>
                ))}
              </optgroup>
            )}
            {top100Ladder.length > 0 && (
              <optgroup label={copy.groupLadder}>
                {top100Ladder.map((item) => (
                  <option key={`${item.rank}-${item.id ?? item.playerName}`} value={`rank:${item.rank}`}>
                    #{String(item.rank).padStart(2, '0')} {item.playerName} · {item.scriptName}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>

        <div className="wb-field">
          <label>{copy.modeLabel}</label>
          <div className="wb-segment">
            <button
              type="button"
              className={trialMode === 'single' ? 'active' : ''}
              disabled={trialRunning}
              onClick={() => setTrialMode('single')}
            >
              {copy.modeSingle}
            </button>
            <button
              type="button"
              className={trialMode === 'both' ? 'active' : ''}
              disabled={trialRunning}
              onClick={() => setTrialMode('both')}
            >
              {copy.modeBoth}
            </button>
          </div>
        </div>

        {trialRunning ? (
          <div className="wb-progress-wrap">
            <div className="wb-progress-row">
              <span>{trialStatusText}</span>
              <button
                type="button"
                className="wb-btn wb-btn-danger"
                style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                onClick={handleCancelTrial}
              >
                {copy.cancelTrial}
              </button>
            </div>
            <div className="wb-progress-bar">
              <i style={{ width: `${trialProgressPct}%` }} />
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="wb-btn wb-btn-accent"
            disabled={!hasCode || !opponentKey}
            onClick={() => void handleRunTrial()}
          >
            {copy.runTrial}
          </button>
        )}

        {trialError && <div className="wb-match-notice">{trialError}</div>}

        {trialCards.length > 1 && (
          <div className="wb-match-summary">
            <span>{copy.summaryBoth}</span>
            <strong>
              {trialSummary.wins}W / {trialSummary.draws}D / {trialSummary.losses}L
            </strong>
          </div>
        )}

        {trialCards.map((card) => {
          const { result, mySide } = card
          const verdict: 'win' | 'loss' | 'draw' =
            result.draw || !result.winner
              ? 'draw'
              : result.winner === mySide
                ? 'win'
                : 'loss'
          const myHp = mySide === 'red' ? result.redBaseHp : result.blueBaseHp
          const oppHp = mySide === 'red' ? result.blueBaseHp : result.redBaseHp
          const myNodes = mySide === 'red' ? result.redNodes : result.blueNodes
          const oppNodes = mySide === 'red' ? result.blueNodes : result.redNodes
          const myKills = mySide === 'red' ? result.redKills : result.blueKills
          const oppKills = mySide === 'red' ? result.blueKills : result.redKills

          return (
            <div key={card.id} className={`wb-result-card ${verdict}`}>
              <div className="wb-result-top">
                <span className={`wb-verdict ${verdict}`}>
                  {copy[verdict]}
                </span>
                <span className={`wb-side-pill ${mySide}`}>
                  {mySide === 'red' ? copy.myRed : copy.myBlue}
                </span>
              </div>

              <div className="wb-result-reason">
                {copy.reasons[result.reason] ?? result.reason} · {result.ticks}t ({(result.ticks / 10).toFixed(1)}s) · {(result.elapsedMs / 1000).toFixed(2)}s sim
              </div>

              <div className="wb-result-stats">
                <div className="wb-stat-cell">
                  <span>{copy.baseHp}</span>
                  <b>{myHp} : {oppHp}</b>
                </div>
                <div className="wb-stat-cell">
                  <span>{copy.nodes}</span>
                  <b>{myNodes} : {oppNodes}</b>
                </div>
                <div className="wb-stat-cell">
                  <span>{copy.kills}</span>
                  <b>{myKills} : {oppKills}</b>
                </div>
              </div>

              <button
                type="button"
                className="wb-btn"
                onClick={() => onReplayMatch(card.redEntrant, card.blueEntrant)}
              >
                {copy.replay3d}
              </button>
            </div>
          )
        })}
      </div>

      <div className="wb-gauntlet-card">
        <div className="wb-card-head">
          <span className="wb-card-title">{copy.gauntletTitle}</span>
          <span className="wb-card-sub">Top 20 × 2</span>
        </div>
        <p className="wb-gauntlet-desc">{copy.gauntletDesc}</p>
        <button
          type="button"
          className="wb-btn wb-btn-accent"
          disabled={!hasCode}
          onClick={onOpenGauntlet}
        >
          {copy.gauntletBtn}
        </button>
      </div>
    </>
  )
}
