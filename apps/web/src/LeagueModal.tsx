import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { selectLeagueEntrants } from '@tankscript/engine'
import type {
  LeagueEntrant,
  LeagueMatchRecord,
  LeagueStandingRow,
  LeagueTiebreakReason,
} from '@tankscript/engine'
import { runLeagueTournament } from './leagueRunner'
import type { LeagueProgressSnapshot } from './leagueRunner'
import { resolveLeaderboardModel } from './scriptMeta'

type Language = 'zh' | 'en'

export interface ServerLeagueScript {
  rank: number
  id: string
  playerName: string
  scriptName: string
  modelName?: string
  thinkingEffort?: string
  generatedDate?: string
  note: string
  scriptCode: string
  wins: number
  defenses: number
  leaguePoints?: number | null
  createdAt: string
}

export interface UpdatedLeaderboardRow {
  rank: number
  id?: string
  playerName: string
  scriptName: string
  modelName?: string
  thinkingEffort?: string
  generatedDate?: string
  note: string
  createdAt: string
  wins: number
  defenses: number
  leaguePoints?: number | null
}

interface LeagueModalProps {
  language: Language
  adminToken: string
  onClose: () => void
  onLeaderboardUpdated: (rows: UpdatedLeaderboardRow[]) => void
  onReplayMatch: (red: LeagueEntrant, blue: LeagueEntrant) => void
  onToast: (msg: string) => void
}

const LEAGUE_COPY = {
  zh: {
    eyebrow: '管理员锦标赛 · 双循环定级系统',
    title: '🏆 一键模型循环积分联赛',
    subtitle: '指定前 X 名入围，采用 FIDE 贝格尔主客场双循环消除红蓝镜像偏差，完赛自动按公允积分重排主榜。',
    topXLabel: '入围规模',
    presets: [4, 6, 8, 10] as const,
    topPrefix: '前 ',
    topSuffix: ' 名',
    dedupeLabel: '同名模型去重（每模型仅派最高排名代表）',
    summaryFmt: '已入围 {n} 支模型 · 主客场双循环共 {m} 场对局',
    needTwo: '至少需要 2 支有效参赛脚本才能启动联赛',
    ruleStrip: '计分规则（每场恒和 3 分）：摧毁基地/对手失格 KO 胜 +3 : 0 ｜ 3000 帧满时裁决 +2 : 1 ｜ 绝对平局 +1.5 : 1.5 · 同分破平：净胜战场分 → 相互战绩 → SB 对手含金量 → KO 胜场 → KO 均帧',
    startBtn: '⚡ 一键开赛并自动定级',
    rerunBtn: '⚡ 重新进行联赛',
    stopBtn: '⏹ 终止联赛',
    loadingScripts: '正在读取排行榜参赛脚本…',
    loadFailed: '读取参赛脚本失败，请检查服务端连接或管理员权限',
    runningStatus: '多核沙箱并行运算中（{c} 线程）',
    finishedStatus: '联赛已完赛',
    abortedStatus: '联赛已手动终止',
    syncingBanner: '正在将联赛公允排名原子写回主排行榜…',
    syncedBanner: '✓ 已按本轮联赛公允积分排名自动更新主排行榜前 {n} 名',
    syncFailedBanner: '写回主排行榜失败，可点击右侧重试',
    retrySync: '↻ 重试写回主榜',
    tabStandings: '公允积分总榜',
    tabMatrix: '主客场对阵矩阵（点击单元格 3D 复盘）',
    colRank: '名次',
    colDelta: '升降',
    colModel: '参赛模型 / 脚本',
    colPlayed: '已赛',
    colPts: '总积分',
    colRecord: 'KO胜 / 裁决胜 / 平 / 惜败 / KO负',
    colSidePts: '红 / 蓝得分',
    colSb: 'SB 含金量',
    colNet: '净胜战场分',
    colSpeed: 'KO 均帧',
    officialBadge: '官方',
    seedPrefix: '原 #',
    tiebreakLabels: {
      points: '积分',
      h2h: '破平:相互战绩',
      sb: '破平:SB含金量',
      ko: '破平:KO胜场',
      'net-score': '破平:净胜分',
      speed: '破平:KO速度',
      seed: '破平:原名次',
    } as Record<LeagueTiebreakReason, string>,
    matrixCorner: '红方(行) \\ 蓝方(列)',
    matrixHint: '行代表执红方（左下基地），列代表执蓝方（右上镜像基地）；点击任意已完赛格可直接进入三维战场回放对决。',
    outcomeKo: 'KO',
    outcomeDec: '裁决',
    outcomeDraw: '平局',
    latestPrefix: '最新战报：',
    inFlightPrefix: '并行对战中：',
    elapsedUnit: '秒',
    matchPerSec: '场/秒',
    replayToast: '已载入联赛对决 3D 复盘：{red} (红) vs {blue} (蓝)',
  },
  en: {
    eyebrow: 'ADMIN TOURNAMENT // DOUBLE ROUND-ROBIN',
    title: '🏆 One-Click Model League',
    subtitle: 'Qualify Top-X models into a FIDE Berger home-and-away double round-robin and auto-update the main ladder.',
    topXLabel: 'Qualify Top X',
    presets: [4, 6, 8, 10] as const,
    topPrefix: 'Top ',
    topSuffix: '',
    dedupeLabel: 'Deduplicate models (highest-ranked script per model)',
    summaryFmt: '{n} entrants qualified · {m} double round-robin matches',
    needTwo: 'At least 2 valid scripts are required to run a league',
    ruleStrip: 'Constant-sum 3-2-1-0 scoring: KO win +3:0 | 3000-tick decision +2:1 | True draw +1.5:1.5 · Tie-breaks: Net BattleScore → H2H → Sonneborn-Berger → KO wins → Avg KO ticks',
    startBtn: '⚡ Start League & Auto-Rank',
    rerunBtn: '⚡ Run League Again',
    stopBtn: '⏹ Abort League',
    loadingScripts: 'Loading leaderboard scripts…',
    loadFailed: 'Failed to load scripts (check server & admin session)',
    runningStatus: 'Parallel Worker Pool ({c} workers)',
    finishedStatus: 'Tournament Complete',
    abortedStatus: 'Tournament Aborted',
    syncingBanner: 'Applying fair league rankings to main leaderboard…',
    syncedBanner: '✓ Main leaderboard Top {n} automatically updated to match league standings',
    syncFailedBanner: 'Failed to update main leaderboard',
    retrySync: '↻ Retry Sync',
    tabStandings: 'Fair Points Standings',
    tabMatrix: 'Home/Away Cross-Table (Click cell for 3D Replay)',
    colRank: 'Rank',
    colDelta: 'Δ',
    colModel: 'Model / Script',
    colPlayed: 'P',
    colPts: 'PTS',
    colRecord: 'KO-W / Dec-W / D / Dec-L / KO-L',
    colSidePts: 'Red / Blue PTS',
    colSb: 'SB Score',
    colNet: 'Net Score',
    colSpeed: 'Avg KO',
    officialBadge: 'OFFICIAL',
    seedPrefix: 'Seed #',
    tiebreakLabels: {
      points: 'PTS',
      h2h: 'TB: H2H',
      sb: 'TB: SB',
      ko: 'TB: KO',
      'net-score': 'TB: Net',
      speed: 'TB: Speed',
      seed: 'TB: Seed',
    } as Record<LeagueTiebreakReason, string>,
    matrixCorner: 'Red(Row) \\ Blue(Col)',
    matrixHint: 'Row plays Red (SW base), Column plays Blue (NE base). Click any completed cell to watch the matchup in 3D.',
    outcomeKo: 'KO',
    outcomeDec: 'DEC',
    outcomeDraw: 'DRAW',
    latestPrefix: 'Latest: ',
    inFlightPrefix: 'In flight: ',
    elapsedUnit: 's',
    matchPerSec: 'm/s',
    replayToast: 'Loaded 3D replay: {red} (Red) vs {blue} (Blue)',
  },
} as const

function shortEntrantLabel(e: { modelName?: string; playerName: string; scriptName: string }, officialText: string): string {
  const badge = resolveLeaderboardModel(e)
  if (badge && badge.family !== 'official') return badge.label
  if (badge?.family === 'official') return e.scriptName || officialText
  return e.scriptName || e.playerName
}

function formatPts(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1)
}

export function LeagueModal({
  language,
  adminToken,
  onClose,
  onLeaderboardUpdated,
  onReplayMatch,
  onToast,
}: LeagueModalProps) {
  const copy = LEAGUE_COPY[language]
  const [candidates, setCandidates] = useState<ServerLeagueScript[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [topX, setTopX] = useState(6)
  const [deduplicateModels, setDeduplicateModels] = useState(false)
  const [activeTab, setActiveTab] = useState<'standings' | 'matrix'>('standings')

  const [status, setStatus] = useState<'idle' | 'running' | 'finished' | 'aborted'>('idle')
  const [progress, setProgress] = useState<LeagueProgressSnapshot | null>(null)
  const [lockedEntrants, setLockedEntrants] = useState<LeagueEntrant[] | null>(null)
  const [syncState, setSyncState] = useState<'idle' | 'syncing' | 'synced' | 'failed'>('idle')
  const abortRef = useRef<AbortController | null>(null)

  const fetchCandidates = useCallback(async (): Promise<ServerLeagueScript[] | null> => {
    setLoading(true)
    setLoadError('')
    try {
      const res = await fetch('/api/leaderboard/league-scripts?limit=100', {
        headers: { 'x-admin-token': adminToken },
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const rows = (await res.json()) as ServerLeagueScript[]
      setCandidates(rows)
      setTopX((prev) => Math.max(2, Math.min(prev, rows.length || 2)))
      return rows
    } catch {
      setLoadError(copy.loadFailed)
      return null
    } finally {
      setLoading(false)
    }
  }, [adminToken, copy.loadFailed])

  useEffect(() => {
    void fetchCandidates()
    return () => {
      abortRef.current?.abort()
    }
  }, [fetchCandidates])

  const previewEntrants = useMemo<LeagueEntrant[]>(() => {
    const picked = selectLeagueEntrants(candidates, topX, { deduplicateModels })
    return picked.map((item) => ({
      ...item,
      seedRank: item.rank,
    }))
  }, [candidates, deduplicateModels, topX])

  const displayEntrants = lockedEntrants ?? previewEntrants
  const entrantById = useMemo(() => new Map(displayEntrants.map((e) => [e.id, e])), [displayEntrants])
  const matchCount = displayEntrants.length >= 2 ? displayEntrants.length * (displayEntrants.length - 1) : 0

  const matchMatrix = useMemo(() => {
    const map = new Map<string, LeagueMatchRecord>()
    for (const m of progress?.matches ?? []) {
      map.set(`${m.redId}->${m.blueId}`, m)
    }
    return map
  }, [progress?.matches])

  const syncLeagueToServer = useCallback(
    async (standings: LeagueStandingRow[]) => {
      if (standings.length < 2) return
      setSyncState('syncing')
      try {
        const res = await fetch('/api/leaderboard/league-apply', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-admin-token': adminToken,
          },
          body: JSON.stringify({
            orderedIds: standings.map((s) => s.id),
            leaguePoints: Object.fromEntries(standings.map((s) => [s.id, s.points])),
            statsDelta: standings.map((s) => ({
              id: s.id,
              winsDelta: s.koWins + s.decisionWins,
            })),
          }),
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const updated = (await res.json()) as UpdatedLeaderboardRow[]
        setSyncState('synced')
        onLeaderboardUpdated(updated)
        onToast(copy.syncedBanner.replace('{n}', String(standings.length)))
        // Refresh candidate ranks in the background so a subsequent run starts from the newly applied ranks.
        const refreshed = await fetch('/api/leaderboard/league-scripts?limit=100', {
          headers: { 'x-admin-token': adminToken },
        })
          .then((r) => (r.ok ? (r.json() as Promise<ServerLeagueScript[]>) : null))
          .catch(() => null)
        if (refreshed) setCandidates(refreshed)
      } catch {
        setSyncState('failed')
      }
    },
    [adminToken, copy.syncedBanner, onLeaderboardUpdated, onToast]
  )

  const startLeague = async () => {
    const fresh = await fetchCandidates()
    if (!fresh) return
    const qualified = selectLeagueEntrants(fresh, topX, { deduplicateModels }).map((item) => ({
      ...item,
      seedRank: item.rank,
    }))
    if (qualified.length < 2) return

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLockedEntrants(qualified)
    setStatus('running')
    setSyncState('idle')
    setProgress(null)

    try {
      const finalSnapshot = await runLeagueTournament({
        entrants: qualified,
        signal: controller.signal,
        onProgress: (snap) => setProgress(snap),
      })
      setProgress(finalSnapshot)
      setStatus('finished')
      await syncLeagueToServer(finalSnapshot.standings)
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setStatus('aborted')
      } else {
        setStatus('aborted')
        setLoadError(err instanceof Error ? err.message : String(err))
      }
    }
  }

  const stopLeague = () => {
    abortRef.current?.abort()
    abortRef.current = null
    setStatus('aborted')
  }

  const handleClose = () => {
    if (status === 'running') {
      abortRef.current?.abort()
      abortRef.current = null
    }
    onClose()
  }

  const isRunning = status === 'running'
  const pct = progress && progress.total > 0 ? Math.round((progress.completed / progress.total) * 100) : 0
  const elapsedSec = progress ? (progress.elapsedMs / 1000).toFixed(1) : '0.0'
  const rate =
    progress && progress.elapsedMs > 0
      ? ((progress.completed / progress.elapsedMs) * 1000).toFixed(1)
      : '0.0'

  return (
    <div className="modal-backdrop league-backdrop" role="dialog" aria-modal="true" aria-label={copy.title}>
      <div className="league-modal panel">
        <button className="modal-close" onClick={handleClose} aria-label="Close">
          ×
        </button>

        <div className="league-header">
          <div>
            <span className="eyebrow">{copy.eyebrow}</span>
            <h2>{copy.title}</h2>
            <p className="league-subtitle">{copy.subtitle}</p>
          </div>
        </div>

        <div className="league-config-bar">
          <div className="league-topx-group">
            <span className="league-field-label">{copy.topXLabel}</span>
            <div className="league-preset-pills">
              {copy.presets.map((n) => (
                <button
                  key={n}
                  type="button"
                  disabled={isRunning || candidates.length < 2}
                  className={topX === Math.min(n, Math.max(2, candidates.length)) ? 'active' : ''}
                  onClick={() => {
                    setLockedEntrants(null)
                    setTopX(Math.min(n, Math.max(2, candidates.length)))
                  }}
                >
                  {copy.topPrefix}
                  {n}
                  {copy.topSuffix}
                </button>
              ))}
            </div>
            <input
              type="number"
              className="league-topx-input"
              min={2}
              max={Math.max(2, Math.min(20, candidates.length || 20))}
              disabled={isRunning || candidates.length < 2}
              value={topX}
              onChange={(e) => {
                const raw = Number(e.target.value)
                if (!Number.isFinite(raw)) return
                setLockedEntrants(null)
                setTopX(Math.max(2, Math.min(20, candidates.length || 20, Math.floor(raw))))
              }}
            />
          </div>

          <label className={`league-dedupe-toggle${isRunning ? ' disabled' : ''}`}>
            <input
              type="checkbox"
              disabled={isRunning}
              checked={deduplicateModels}
              onChange={(e) => {
                setLockedEntrants(null)
                setDeduplicateModels(e.target.checked)
              }}
            />
            <span>{copy.dedupeLabel}</span>
          </label>

          <div className="league-summary-meta">
            <span>
              {previewEntrants.length >= 2
                ? copy.summaryFmt
                    .replace('{n}', String((isRunning ? displayEntrants : previewEntrants).length))
                    .replace(
                      '{m}',
                      String(
                        (isRunning ? displayEntrants : previewEntrants).length *
                          ((isRunning ? displayEntrants : previewEntrants).length - 1)
                      )
                    )
                : copy.needTwo}
            </span>
          </div>

          <div className="league-action-slot">
            {isRunning ? (
              <button type="button" className="secondary-button league-stop-btn" onClick={stopLeague}>
                {copy.stopBtn}
              </button>
            ) : (
              <button
                type="button"
                className="primary-button league-start-btn"
                disabled={loading || previewEntrants.length < 2}
                onClick={() => void startLeague()}
              >
                {status === 'finished' ? copy.rerunBtn : copy.startBtn}
              </button>
            )}
          </div>
        </div>

        <div className="league-rule-strip">{copy.ruleStrip}</div>

        {loading && !progress && <div className="league-notice">{copy.loadingScripts}</div>}
        {loadError && <div className="league-notice error">{loadError}</div>}

        {!progress && !loading && previewEntrants.length >= 2 && (
          <div className="league-entrant-preview">
            {previewEntrants.map((e) => {
              const badge = resolveLeaderboardModel(e)
              const badgeText = badge ? (badge.family === 'official' ? copy.officialBadge : badge.label) : ''
              return (
                <span className="league-preview-chip" key={e.id}>
                  <b>#{e.rank}</b>
                  {badge && <em className={`model-chip family-${badge.family}`}>{badgeText}</em>}
                  <span>{e.scriptName}</span>
                </span>
              )
            })}
          </div>
        )}

        {progress && (
          <>
            <div className="league-progress-card">
              <div className="league-progress-top">
                <div className="league-status-line">
                  <strong className={`league-state-badge state-${status}`}>
                    {status === 'running'
                      ? copy.runningStatus.replace('{c}', String(progress.concurrency))
                      : status === 'finished'
                        ? copy.finishedStatus
                        : copy.abortedStatus}
                  </strong>
                  <span>
                    {progress.completed} / {progress.total || matchCount} ({pct}%)
                  </span>
                </div>
                <div className="league-perf-stats">
                  <span>
                    {elapsedSec} {copy.elapsedUnit}
                  </span>
                  <span>
                    {rate} {copy.matchPerSec}
                  </span>
                </div>
              </div>
              <div className="league-progress-track">
                <i style={{ width: `${pct}%` }} />
              </div>
              <div className="league-ticker">
                {progress.latestMatch && (
                  <span className="ticker-latest">
                    {copy.latestPrefix}
                    <b className="red-text">
                      {shortEntrantLabel(
                        entrantById.get(progress.latestMatch.redId) ?? {
                          playerName: '',
                          scriptName: progress.latestMatch.redId,
                        },
                        copy.officialBadge
                      )}
                    </b>{' '}
                    <b>
                      {formatPts(progress.latestMatch.redPoints)} : {formatPts(progress.latestMatch.bluePoints)}
                    </b>{' '}
                    <b className="blue-text">
                      {shortEntrantLabel(
                        entrantById.get(progress.latestMatch.blueId) ?? {
                          playerName: '',
                          scriptName: progress.latestMatch.blueId,
                        },
                        copy.officialBadge
                      )}
                    </b>{' '}
                    <em>
                      ({progress.latestMatch.outcomeKind === 'ko'
                        ? copy.outcomeKo
                        : progress.latestMatch.outcomeKind === 'decision'
                          ? copy.outcomeDec
                          : copy.outcomeDraw}{' '}
                      · {progress.latestMatch.ticks}t)
                    </em>
                  </span>
                )}
                {isRunning && progress.inFlight.length > 0 && (
                  <span className="ticker-inflight">
                    {copy.inFlightPrefix}
                    {progress.inFlight
                      .slice(0, 3)
                      .map((m) => {
                        const r = shortEntrantLabel(
                          entrantById.get(m.redId) ?? { playerName: '', scriptName: m.redId },
                          copy.officialBadge
                        )
                        const b = shortEntrantLabel(
                          entrantById.get(m.blueId) ?? { playerName: '', scriptName: m.blueId },
                          copy.officialBadge
                        )
                        return `${r} vs ${b}${m.tick ? ` (${m.tick}t)` : ''}`
                      })
                      .join(' ｜ ')}
                  </span>
                )}
              </div>
            </div>

            {syncState !== 'idle' && (
              <div className={`league-sync-banner sync-${syncState}`}>
                <span>
                  {syncState === 'syncing'
                    ? copy.syncingBanner
                    : syncState === 'synced'
                      ? copy.syncedBanner.replace('{n}', String(progress.standings.length))
                      : copy.syncFailedBanner}
                </span>
                {syncState === 'failed' && (
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => void syncLeagueToServer(progress.standings)}
                  >
                    {copy.retrySync}
                  </button>
                )}
              </div>
            )}

            <div className="league-tabs">
              <button
                type="button"
                className={activeTab === 'standings' ? 'active' : ''}
                onClick={() => setActiveTab('standings')}
              >
                {copy.tabStandings}
              </button>
              <button
                type="button"
                className={activeTab === 'matrix' ? 'active' : ''}
                onClick={() => setActiveTab('matrix')}
              >
                {copy.tabMatrix}
              </button>
            </div>
          </>
        )}

        {progress && activeTab === 'standings' && (
          <div className="league-table-wrap">
            <table className="league-standings-table">
              <thead>
                <tr>
                  <th>{copy.colRank}</th>
                  <th>{copy.colDelta}</th>
                  <th>{copy.colModel}</th>
                  <th>{copy.colPlayed}</th>
                  <th>{copy.colPts}</th>
                  <th>{copy.colRecord}</th>
                  <th>{copy.colSidePts}</th>
                  <th>{copy.colNet}</th>
                  <th>{copy.colSb}</th>
                  <th>{copy.colSpeed}</th>
                </tr>
              </thead>
              <tbody>
                {progress.standings.map((row) => {
                  const badge = resolveLeaderboardModel(row)
                  const badgeText = badge ? (badge.family === 'official' ? copy.officialBadge : badge.label) : ''
                  return (
                    <tr key={row.id} className={row.leagueRank <= 3 ? `podium-row top-${row.leagueRank}` : ''}>
                      <td>
                        <strong className={`rank-badge${row.leagueRank <= 3 ? ` podium rank-${row.leagueRank}` : ''}`}>
                          {String(row.leagueRank).padStart(2, '0')}
                        </strong>
                      </td>
                      <td>
                        <span
                          className={`delta-chip ${row.rankDelta > 0 ? 'up' : row.rankDelta < 0 ? 'down' : 'flat'}`}
                          title={`${copy.seedPrefix}${row.seedRank}`}
                        >
                          {row.rankDelta > 0 ? `▲${row.rankDelta}` : row.rankDelta < 0 ? `▼${Math.abs(row.rankDelta)}` : '—'}
                        </span>
                      </td>
                      <td className="entrant-cell">
                        <div className="leader-name-line">
                          <b>{row.playerName}</b>
                          {badge && <em className={`model-chip family-${badge.family}`}>{badgeText}</em>}
                          {row.thinkingEffort && <em className="effort-chip">{row.thinkingEffort}</em>}
                        </div>
                        <small>
                          {row.scriptName} · {copy.seedPrefix}
                          {row.seedRank}
                        </small>
                      </td>
                      <td>{row.played}</td>
                      <td className="pts-cell">
                        <strong>{formatPts(row.points)}</strong>
                        {row.tiebreakOverNext && row.tiebreakOverNext !== 'points' && (
                          <em className="tb-chip">{copy.tiebreakLabels[row.tiebreakOverNext]}</em>
                        )}
                      </td>
                      <td className="record-cell">
                        <span className="ko-win">{row.koWins}</span> /{' '}
                        <span className="dec-win">{row.decisionWins}</span> / <span>{row.draws}</span> /{' '}
                        <span className="dec-loss">{row.decisionLosses}</span> /{' '}
                        <span className="ko-loss">{row.koLosses}</span>
                      </td>
                      <td className="side-pts-cell">
                        <span className="red-text">{formatPts(row.redPoints)}</span> /{' '}
                        <span className="blue-text">{formatPts(row.bluePoints)}</span>
                      </td>
                      <td className={row.netBattleScore >= 0 ? 'pos-score' : 'neg-score'}>
                        {row.netBattleScore > 0 ? `+${row.netBattleScore.toLocaleString()}` : row.netBattleScore.toLocaleString()}
                      </td>
                      <td>{row.sonnebornBerger.toFixed(1)}</td>
                      <td>{row.avgKoWinTicks !== null ? `${row.avgKoWinTicks}t` : '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

        {progress && activeTab === 'matrix' && (
          <div className="league-matrix-section">
            <p className="league-matrix-hint">{copy.matrixHint}</p>
            <div className="league-table-wrap">
              <table className="league-matrix-table">
                <thead>
                  <tr>
                    <th className="matrix-corner">{copy.matrixCorner}</th>
                    {progress.standings.map((col) => (
                      <th key={col.id} title={`${col.playerName} · ${col.scriptName}`}>
                        <span className="matrix-head-rank">#{col.leagueRank}</span>
                        <span className="matrix-head-name">{shortEntrantLabel(col, copy.officialBadge)}</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {progress.standings.map((row) => (
                    <tr key={row.id}>
                      <th className="matrix-row-head" title={`${row.playerName} · ${row.scriptName}`}>
                        <span className="matrix-head-rank">#{row.leagueRank}</span>
                        <span className="matrix-head-name">{shortEntrantLabel(row, copy.officialBadge)}</span>
                      </th>
                      {progress.standings.map((col) => {
                        if (row.id === col.id) {
                          return (
                            <td key={col.id} className="matrix-self">
                              —
                            </td>
                          )
                        }
                        const rec = matchMatrix.get(`${row.id}->${col.id}`)
                        if (!rec) {
                          return (
                            <td key={col.id} className="matrix-pending">
                              …
                            </td>
                          )
                        }
                        const redEntrant = entrantById.get(row.id)
                        const blueEntrant = entrantById.get(col.id)
                        const cellTone = rec.draw
                          ? 'draw'
                          : rec.winner === 'red'
                            ? rec.outcomeKind === 'ko'
                              ? 'win-ko'
                              : 'win-dec'
                            : rec.outcomeKind === 'ko'
                              ? 'loss-ko'
                              : 'loss-dec'
                        const tag =
                          rec.outcomeKind === 'ko'
                            ? copy.outcomeKo
                            : rec.outcomeKind === 'decision'
                              ? copy.outcomeDec
                              : copy.outcomeDraw
                        return (
                          <td key={col.id} className={`matrix-cell ${cellTone}`}>
                            <button
                              type="button"
                              disabled={!redEntrant || !blueEntrant}
                              title={`${row.scriptName} (Red) ${formatPts(rec.redPoints)} : ${formatPts(rec.bluePoints)} ${col.scriptName} (Blue)\n${tag} · ${rec.ticks} ticks · Score ${rec.redBattleScore} : ${rec.blueBattleScore} · HQ ${rec.redBaseHp} : ${rec.blueBaseHp}`}
                              onClick={() => {
                                if (!redEntrant || !blueEntrant) return
                                if (status === 'running') stopLeague()
                                onReplayMatch(redEntrant, blueEntrant)
                                onToast(
                                  copy.replayToast
                                    .replace('{red}', shortEntrantLabel(redEntrant, copy.officialBadge))
                                    .replace('{blue}', shortEntrantLabel(blueEntrant, copy.officialBadge))
                                )
                              }}
                            >
                              <strong>
                                {formatPts(rec.redPoints)} : {formatPts(rec.bluePoints)}
                              </strong>
                              <small>
                                {tag} · {rec.ticks}t
                              </small>
                            </button>
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
