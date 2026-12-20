import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { LeagueEntrant, LeagueFixture, LeagueMatchRecord } from '@tankscript/engine'
import { runLeagueTournament } from './leagueRunner'
import type { LeagueProgressSnapshot } from './leagueRunner'
import { resolveLeaderboardModel } from './scriptMeta'

type Language = 'zh' | 'en'

/** Minimal leaderboard row shape needed to pick gauntlet opponents. */
export interface GauntletLeaderboardItem {
  rank: number
  id?: string
  playerName: string
  scriptName: string
  modelName?: string
  thinkingEffort?: string
  generatedDate?: string
  note?: string
}

interface GauntletModalProps {
  language: Language
  scriptCode: string
  myName: string
  myScriptName: string
  myModel?: string | null
  leaderboard: GauntletLeaderboardItem[]
  topN?: number
  onClose: () => void
  onReplayMatch: (red: LeagueEntrant, blue: LeagueEntrant) => void
}

const ME_ID = '__gauntlet_me__'

const COPY = {
  zh: {
    eyebrow: '本地试炼 · 浏览器多线程模拟',
    title: '⚔ 前 {n} 名试炼',
    subtitle: '用当前粘贴的脚本，依次对阵天梯前 {n} 名。每个对手打两场（你执红一场、执蓝一场）以消除红蓝镜像偏差。全部在本机浏览器运算，不会改动排行榜。',
    loading: '正在读取天梯前 {n} 名脚本…',
    loadFailed: '读取天梯脚本失败，请检查服务端连接',
    partialLoad: '有 {k} 个名次脚本读取失败，已跳过',
    running: '多核沙箱并行运算中（{c} 线程）',
    finished: '试炼完成',
    aborted: '试炼已终止',
    stop: '⏹ 终止',
    rerun: '↻ 重新试炼',
    statPts: '总积分',
    statRecord: '胜 / 平 / 负（场）',
    statBeat: '对位击败',
    statRank: '预估名次',
    rankHint: '按对位胜负估算：排在所有对位赢你的对手之后',
    colRank: '名次',
    colOpp: '对手',
    colAsRed: '我执红',
    colAsBlue: '我执蓝',
    colAgg: '对位积分',
    colVerdict: '结果',
    colReplay: '3D 复盘',
    pending: '…',
    win: '胜',
    loss: '负',
    draw: '平',
    ko: 'KO',
    decision: '裁决',
    beat: '击败',
    lost: '不敌',
    tied: '持平',
    replayRed: '红',
    replayBlue: '蓝',
    replayTip: '在三维战场回放这一场',
    official: '官方',
    elapsed: '秒',
    rule: '计分：KO 胜 3 分 ｜ 3000 帧裁决胜 2 分、负 1 分 ｜ 平局各 1.5 分 ｜ 每个对手满分 6 分',
  },
  en: {
    eyebrow: 'LOCAL GAUNTLET // BROWSER WORKER POOL',
    title: '⚔ Top {n} Gauntlet',
    subtitle: 'Runs your current script against each of the ladder Top {n}, twice per opponent (once as Red, once as Blue) to cancel side bias. Everything runs locally in your browser and never touches the leaderboard.',
    loading: 'Loading Top {n} ladder scripts…',
    loadFailed: 'Failed to load ladder scripts (check server connection)',
    partialLoad: '{k} ladder scripts failed to load and were skipped',
    running: 'Parallel worker pool ({c} workers)',
    finished: 'Gauntlet complete',
    aborted: 'Gauntlet aborted',
    stop: '⏹ Stop',
    rerun: '↻ Run again',
    statPts: 'Total points',
    statRecord: 'W / D / L (matches)',
    statBeat: 'Opponents beaten',
    statRank: 'Est. rank',
    rankHint: 'Estimated from head-to-head: placed behind every opponent that beat you',
    colRank: 'Rank',
    colOpp: 'Opponent',
    colAsRed: 'Me as Red',
    colAsBlue: 'Me as Blue',
    colAgg: 'H2H pts',
    colVerdict: 'Result',
    colReplay: '3D replay',
    pending: '…',
    win: 'W',
    loss: 'L',
    draw: 'D',
    ko: 'KO',
    decision: 'DEC',
    beat: 'Beat',
    lost: 'Lost',
    tied: 'Even',
    replayRed: 'R',
    replayBlue: 'B',
    replayTip: 'Replay this match on the 3D battlefield',
    official: 'Official',
    elapsed: 's',
    rule: 'Scoring: KO win 3 | 3000-tick decision 2 : 1 | draw 1.5 each | 6 points max per opponent',
  },
}

type Status = 'loading' | 'running' | 'finished' | 'aborted' | 'error'

interface ChallengeScriptPayload {
  id?: string
  playerName?: string
  scriptName?: string
  modelName?: string
  thinkingEffort?: string
  generatedDate?: string
  note?: string
  scriptCode?: string
}

function fmtPts(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}

/** Result of one match from the gauntlet player's point of view. */
function myResult(record: LeagueMatchRecord | undefined, mySide: 'red' | 'blue') {
  if (!record) return null
  const points = mySide === 'red' ? record.redPoints : record.bluePoints
  const outcome: 'win' | 'loss' | 'draw' = record.draw || !record.winner ? 'draw' : record.winner === mySide ? 'win' : 'loss'
  return { points, outcome, kind: record.outcomeKind, ticks: record.ticks }
}

export function GauntletModal({ language, scriptCode, myName, myScriptName, myModel, leaderboard, topN = 20, onClose, onReplayMatch }: GauntletModalProps) {
  const copy = COPY[language]
  const n = Math.min(topN, leaderboard.length)
  const [status, setStatus] = useState<Status>('loading')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [opponents, setOpponents] = useState<LeagueEntrant[]>([])
  const [progress, setProgress] = useState<LeagueProgressSnapshot | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const me = useMemo<LeagueEntrant>(() => ({
    id: ME_ID,
    rank: 0,
    seedRank: 0,
    playerName: myName,
    scriptName: myScriptName,
    modelName: myModel ?? undefined,
    scriptCode,
  }), [myModel, myName, myScriptName, scriptCode])

  const run = useCallback(async () => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setStatus('loading')
    setError('')
    setNotice('')
    setProgress(null)

    const targets = [...leaderboard].sort((a, b) => a.rank - b.rank).slice(0, n)
    const loaded = await Promise.all(targets.map(async (item): Promise<LeagueEntrant | null> => {
      try {
        const res = await fetch(`/api/leaderboard/${item.rank}/challenge-script`, { signal: controller.signal })
        if (!res.ok) return null
        const data = await res.json() as ChallengeScriptPayload
        if (!data.scriptCode) return null
        return {
          id: data.id ?? item.id ?? `rank-${item.rank}`,
          rank: item.rank,
          seedRank: item.rank,
          playerName: data.playerName ?? item.playerName,
          scriptName: data.scriptName ?? item.scriptName,
          modelName: data.modelName ?? item.modelName,
          thinkingEffort: data.thinkingEffort ?? item.thinkingEffort,
          generatedDate: data.generatedDate ?? item.generatedDate,
          note: data.note ?? item.note,
          scriptCode: data.scriptCode,
        }
      } catch {
        return null
      }
    }))
    if (controller.signal.aborted) return
    const opps = loaded.filter((e): e is LeagueEntrant => e !== null)
    if (!opps.length) {
      setStatus('error')
      setError(copy.loadFailed)
      return
    }
    if (opps.length < targets.length) setNotice(copy.partialLoad.replace('{k}', String(targets.length - opps.length)))
    setOpponents(opps)

    const fixtures: LeagueFixture[] = opps.flatMap((opp, i) => [
      { matchIndex: i * 2, round: i + 1, leg: 1 as const, redId: ME_ID, blueId: opp.id },
      { matchIndex: i * 2 + 1, round: i + 1, leg: 2 as const, redId: opp.id, blueId: ME_ID },
    ])
    setStatus('running')
    try {
      const final = await runLeagueTournament({
        entrants: [me, ...opps],
        fixtures,
        signal: controller.signal,
        onProgress: snap => setProgress(snap),
      })
      setProgress(final)
      setStatus('finished')
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setStatus('aborted')
      } else {
        setStatus('error')
        setError(err instanceof Error ? err.message : String(err))
      }
    }
  }, [copy.loadFailed, copy.partialLoad, leaderboard, me, n])

  useEffect(() => {
    void run()
    return () => abortRef.current?.abort()
    // Run once on open; "Run again" re-invokes explicitly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const stop = () => {
    abortRef.current?.abort()
    abortRef.current = null
    setStatus('aborted')
  }

  const handleClose = () => {
    abortRef.current?.abort()
    onClose()
  }

  const rows = useMemo(() => {
    const byKey = new Map<string, LeagueMatchRecord>()
    for (const m of progress?.matches ?? []) byKey.set(`${m.redId}->${m.blueId}`, m)
    return opponents.map(opp => {
      const asRed = myResult(byKey.get(`${ME_ID}->${opp.id}`), 'red')
      const asBlue = myResult(byKey.get(`${opp.id}->${ME_ID}`), 'blue')
      const done = Boolean(asRed && asBlue)
      const myPts = (asRed?.points ?? 0) + (asBlue?.points ?? 0)
      const oppPts = (asRed ? 3 - asRed.points : 0) + (asBlue ? 3 - asBlue.points : 0)
      const verdict: 'beat' | 'lost' | 'tied' | null = done ? (myPts > oppPts ? 'beat' : myPts < oppPts ? 'lost' : 'tied') : null
      return { opp, asRed, asBlue, myPts, oppPts, verdict }
    })
  }, [opponents, progress?.matches])

  const summary = useMemo(() => {
    let pts = 0, w = 0, d = 0, l = 0, beat = 0, lost = 0, played = 0
    for (const r of rows) {
      for (const res of [r.asRed, r.asBlue]) {
        if (!res) continue
        played += 1
        pts += res.points
        if (res.outcome === 'win') w += 1
        else if (res.outcome === 'loss') l += 1
        else d += 1
      }
      if (r.verdict === 'beat') beat += 1
      if (r.verdict === 'lost') lost += 1
    }
    return { pts, w, d, l, beat, lost, played }
  }, [rows])

  const total = progress?.total ?? opponents.length * 2
  const pct = total > 0 && progress ? Math.round((progress.completed / total) * 100) : 0
  const allDone = status === 'finished'
  const statusLabel = status === 'loading'
    ? copy.loading.replace('{n}', String(n))
    : status === 'running'
      ? copy.running.replace('{c}', String(progress?.concurrency ?? 1))
      : status === 'finished' ? copy.finished : status === 'aborted' ? copy.aborted : error

  const resultChip = (res: ReturnType<typeof myResult>) => {
    if (!res) return <span className="gauntlet-chip pending">{copy.pending}</span>
    const label = res.outcome === 'win' ? copy.win : res.outcome === 'loss' ? copy.loss : copy.draw
    const kind = res.kind === 'ko' ? copy.ko : res.kind === 'decision' ? copy.decision : ''
    return <span className={`gauntlet-chip ${res.outcome}`} title={`${res.ticks} ticks`}>{label}{kind && <small>{kind}</small>}<em>+{fmtPts(res.points)}</em></span>
  }

  return (
    <div className="modal-backdrop league-backdrop" role="dialog" aria-modal="true" aria-label={copy.title.replace('{n}', String(n))}>
      <div className="league-modal gauntlet-modal panel">
        <button className="modal-close" onClick={handleClose} aria-label="Close">×</button>
        <div className="league-header">
          <span className="eyebrow">{copy.eyebrow}</span>
          <h2>{copy.title.replace('{n}', String(n))}</h2>
          <p className="league-subtitle">{copy.subtitle.replace('{n}', String(n))}</p>
        </div>

        <div className="league-rule-strip">{copy.rule}</div>
        {notice && <div className="league-notice">{notice}</div>}
        {status === 'error' && <div className="league-notice error">{error}</div>}

        <div className="league-progress-card">
          <div className="league-progress-top">
            <div className="league-status-line">
              <strong className={`league-state-badge state-${status === 'loading' ? 'running' : status === 'error' ? 'aborted' : status}`}>{statusLabel}</strong>
              {progress && <span>{progress.completed} / {total} · {(progress.elapsedMs / 1000).toFixed(1)}{copy.elapsed}</span>}
            </div>
            <div className="league-action-slot">
              {status === 'running' || status === 'loading'
                ? <button type="button" className="secondary-button league-stop-btn" onClick={stop}>{copy.stop}</button>
                : <button type="button" className="primary-button league-start-btn" onClick={() => void run()}>{copy.rerun}</button>}
            </div>
          </div>
          <div className="league-progress-track"><i style={{ width: `${pct}%` }} /></div>
        </div>

        <div className="gauntlet-stats">
          <div><span>{copy.statPts}</span><b>{fmtPts(summary.pts)}<small> / {summary.played * 3}</small></b></div>
          <div><span>{copy.statRecord}</span><b><i className="win">{summary.w}</i> / {summary.d} / <i className="loss">{summary.l}</i></b></div>
          <div><span>{copy.statBeat}</span><b>{summary.beat}<small> / {opponents.length}</small></b></div>
          <div title={copy.rankHint}><span>{copy.statRank}</span><b>{allDone ? `#${summary.lost + 1}` : '—'}</b></div>
        </div>

        <div className="league-table-wrap">
          <table className="league-standings-table gauntlet-table">
            <thead>
              <tr>
                <th>{copy.colRank}</th>
                <th>{copy.colOpp}</th>
                <th>{copy.colAsRed}</th>
                <th>{copy.colAsBlue}</th>
                <th>{copy.colAgg}</th>
                <th>{copy.colVerdict}</th>
                <th>{copy.colReplay}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ opp, asRed, asBlue, myPts, oppPts, verdict }) => {
                const badge = resolveLeaderboardModel(opp)
                const badgeText = badge ? (badge.family === 'official' ? copy.official : badge.label) : ''
                return (
                  <tr key={opp.id} className={verdict ? `verdict-${verdict}` : ''}>
                    <td><strong className={`rank-badge${opp.rank <= 3 ? ` podium rank-${opp.rank}` : ''}`}>{String(opp.rank).padStart(2, '0')}</strong></td>
                    <td className="entrant-cell">
                      <div className="leader-name-line"><b>{opp.playerName}</b>{badge && <em className={`model-chip family-${badge.family}`}>{badgeText}</em>}</div>
                      <small>{opp.scriptName}</small>
                    </td>
                    <td>{resultChip(asRed)}</td>
                    <td>{resultChip(asBlue)}</td>
                    <td className="pts-cell">{asRed || asBlue ? `${fmtPts(myPts)} : ${fmtPts(oppPts)}` : '—'}</td>
                    <td>{verdict ? <span className={`gauntlet-verdict ${verdict}`}>{copy[verdict]}</span> : <span className="gauntlet-chip pending">{copy.pending}</span>}</td>
                    <td className="gauntlet-replay">
                      <button type="button" disabled={!asRed} title={copy.replayTip} onClick={() => onReplayMatch(me, opp)}>{copy.replayRed}</button>
                      <button type="button" disabled={!asBlue} title={copy.replayTip} onClick={() => onReplayMatch(opp, me)}>{copy.replayBlue}</button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
