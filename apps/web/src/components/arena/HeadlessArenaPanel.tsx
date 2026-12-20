import type { MatchPhase, TeamCombatStats } from '@tankscript/engine'
import type { HeadlessCopy, Language, ReportCopy } from '../../i18n'
import { classifyModelFamily } from '../../scriptMeta'
import type { LeaderboardItem } from '../LeaderboardPanel'
import { UNIT_META } from './types'
import type { Base, MatchOutcome, Team, UnitType } from './types'

export interface HeadlessArenaPanelProps {
  started: boolean
  running: boolean
  tick: number
  maxTicks: number
  phase: MatchPhase
  phaseLabel: string
  outcome: MatchOutcome | null
  stats: Record<Team, TeamCombatStats>
  bases: Record<Team, Base>
  resources: Record<Team, number>
  income: Record<Team, number>
  owned: Record<Team, number>
  nodeCount: number
  counts: Record<Team, Record<UnitType, number>>
  names: Record<Team, string>
  redModel: string | null
  timing: { red: { elapsedMs: number; peakMs: number }; blue: { elapsedMs: number; peakMs: number } }
  simStats: { elapsedMs: number; ticksPerSec: number }
  language: Language
  copy: HeadlessCopy
  reportCopy: ReportCopy
  challenge: LeaderboardItem | null
  isAdmin: boolean
  guestWinHint: string
  onStart: () => void
  onToggleRun: () => void
  onRerun: () => void
  onSwitch3d: () => void
  onOpenClaim: () => void
}

export function HeadlessArenaPanel({
  started,
  running,
  tick,
  maxTicks,
  phase,
  phaseLabel,
  outcome,
  stats,
  bases,
  resources,
  income,
  owned,
  nodeCount,
  counts,
  names,
  redModel,
  timing,
  simStats,
  language,
  copy,
  reportCopy,
  challenge,
  isAdmin,
  guestWinHint,
  onStart,
  onToggleRun,
  onRerun,
  onSwitch3d,
  onOpenClaim,
}: HeadlessArenaPanelProps) {
  const redTotal = counts.red.light + counts.red.medium + counts.red.heavy
  const blueTotal = counts.blue.light + counts.blue.medium + counts.blue.heavy
  const progressPct = Math.min(100, (tick / Math.max(1, maxTicks)) * 100)
  const tone = outcome ? (outcome.draw || !outcome.winner ? 'draw' : outcome.winner) : 'running'
  const resultTitle = outcome
    ? outcome.draw || !outcome.winner
      ? challenge
        ? reportCopy.challengeDraw
        : reportCopy.draw
      : challenge && outcome.winner === 'blue'
        ? reportCopy.challengeFailed
        : outcome.winner === 'red'
          ? reportCopy.redWin
          : reportCopy.blueWin
    : ''
  const resultReason = outcome ? reportCopy.reasons[outcome.reason ?? 'time-limit'] ?? outcome.reason ?? '' : ''
  const unitLabel = (type: UnitType) =>
    language === 'zh' ? UNIT_META[type].label : { light: 'LIGHT', medium: 'MEDIUM', heavy: 'HEAVY' }[type]

  const renderTeamCard = (team: Team) => {
    const isRed = team === 'red'
    const base = bases[team]
    const total = isRed ? redTotal : blueTotal
    const teamCounts = counts[team]
    const hpPct = Math.max(0, Math.min(100, (base.hp / Math.max(1, base.maxHp)) * 100))
    const teamStats = stats[team]
    const wTiming = timing[team]
    const teamPrefix = isRed ? (language === 'zh' ? '红方' : 'RED') : language === 'zh' ? '蓝方' : 'BLUE'
    const msUnit = language === 'zh' ? '毫秒' : 'ms'
    const perSec = language === 'zh' ? '/秒' : '/s'
    return (
      <div className={`headless-team-card ${team}`}>
        <div className="headless-team-head">
          <span
            className={`team-label ${team}`}
            title={`${teamPrefix} · ${isRed && redModel ? `[${redModel}] ` : ''}${names[team]}`}
          >
            {teamPrefix} ·{' '}
            {isRed && redModel && <em className={`model-pill family-${classifyModelFamily(redModel)}`}>{redModel}</em>}
            <span>{names[team]}</span>
          </span>
          <span className="headless-worker-ms">
            {copy.workerMs} {wTiming.elapsedMs.toFixed(1)}
            {msUnit}
          </span>
        </div>

        <div className="headless-primary-metrics">
          <div className="headless-kpi">
            <small>{copy.totalUnits}</small>
            <strong className={isRed ? 'red-text' : 'blue-text'}>{total}</strong>
            <span>{copy.capLabel}</span>
          </div>
          <div className="headless-kpi">
            <small>{copy.resources}</small>
            <strong className="accent-text">{resources[team].toLocaleString()}</strong>
            <span>
              +{Math.round(income[team])}
              {perSec} · {owned[team]}/{nodeCount} {copy.nodes}
            </span>
          </div>
        </div>

        <div className="headless-unit-breakdown">
          {(['light', 'medium', 'heavy'] as UnitType[]).map(type => {
            const n = teamCounts[type]
            const ratio = Math.min(100, (n / Math.max(1, total, 12)) * 100)
            return (
              <div className="headless-unit-row" key={type}>
                <span className="headless-unit-name">
                  <i style={{ background: UNIT_META[type].color }} />
                  {unitLabel(type)}
                </span>
                <div className="headless-unit-bar">
                  <i style={{ width: `${ratio}%`, background: UNIT_META[type].color }} />
                </div>
                <b>{n}</b>
              </div>
            )
          })}
        </div>

        <div className="headless-hq-row">
          <div>
            <small>{copy.baseHp}</small>
            <b>
              {Math.max(0, Math.round(base.hp)).toLocaleString()} <em>/ {base.maxHp.toLocaleString()}</em>
            </b>
          </div>
          <div className={`healthbar ${isRed ? 'red-bar' : 'blue-bar'}`}>
            <i style={{ width: `${hpPct}%` }} />
          </div>
        </div>

        <div className="headless-sub-stats">
          <span>
            {copy.kills} <b>{teamStats.kills}</b>
          </span>
          <span>
            {copy.damage} <b>{Math.round(teamStats.unitDamage).toLocaleString()}</b>
          </span>
          <span>
            {copy.hqDamage} <b>{Math.round(teamStats.hqDamage).toLocaleString()}</b>
          </span>
        </div>
      </div>
    )
  }

  return (
    <div className={`headless-panel tone-${tone}`}>
      <div className="headless-header">
        <div className="headless-status-row">
          <span className={`headless-status-chip ${outcome ? 'done' : !started ? 'paused' : running ? 'live' : 'paused'}`}>
            {outcome
              ? `✓ ${copy.doneBadge}`
              : !started
                ? `○ ${copy.standbyBadge}`
                : running
                  ? `⚡ ${copy.runningBadge}`
                  : `Ⅱ ${copy.pausedBadge}`}
          </span>
          <div className="headless-telemetry">
            <span>
              {copy.progress} <b>{String(tick).padStart(4, '0')}</b> / {maxTicks}
            </span>
            <span>
              {copy.speed} <b>{simStats.ticksPerSec}</b> {copy.speedUnit} ({(simStats.ticksPerSec / 10).toFixed(1)}
              {language === 'zh' ? '倍' : 'x'})
            </span>
            <span>
              {copy.elapsed} <b>{(simStats.elapsedMs / 1000).toFixed(2)}</b>
              {reportCopy.seconds}
            </span>
            <em className={`phase-badge phase-${phase}`}>{phaseLabel}</em>
          </div>
        </div>
        <div className="headless-progress-track">
          <i style={{ width: `${progressPct}%` }} className={outcome ? 'done' : running ? 'live' : 'paused'} />
        </div>
      </div>

      {outcome && (
        <div className={`headless-result-banner tone-${tone}`}>
          <div className="headless-result-main">
            <span className="eyebrow">{reportCopy.eyebrow}</span>
            <h3>{resultTitle}</h3>
            <p>
              {resultReason} · {reportCopy.duration} {outcome.tick} {language === 'zh' ? '帧' : 'tick'} (
              {(outcome.tick / 10).toFixed(1)}
              {reportCopy.seconds}) · {copy.elapsed} {(simStats.elapsedMs / 1000).toFixed(2)}
              {reportCopy.seconds}
            </p>
            {challenge && !isAdmin && outcome.winner === 'red' && !outcome.draw && (
              <p className="guest-win-inline">{guestWinHint}</p>
            )}
          </div>
          <div className="headless-result-actions">
            {challenge && outcome.winner === 'red' && !outcome.draw && (
              <button type="button" className="primary-button" onClick={onOpenClaim}>
                {isAdmin
                  ? copy.claimRank
                  : language === 'zh'
                    ? '✦ 投稿审核'
                    : '✦ Submit Review'}
              </button>
            )}
            <button
              type="button"
              className={challenge && outcome.winner === 'red' && !outcome.draw ? 'secondary-button' : 'primary-button'}
              onClick={onRerun}
            >
              {challenge ? copy.rechallenge : copy.rerun}
            </button>
            <button type="button" className="secondary-button" onClick={onSwitch3d}>
              {copy.switch3d}
            </button>
          </div>
        </div>
      )}

      <div className="headless-teams-grid">
        {renderTeamCard('red')}
        {renderTeamCard('blue')}
      </div>

      <div className="headless-controls">
        <span className="headless-hint">{copy.footerHint}</span>
        <div className="headless-control-buttons">
          {!started ? (
            <button type="button" className="primary-button" onClick={onStart}>
              {copy.quickRun}
            </button>
          ) : (
            !outcome && (
              <button type="button" className="secondary-button" onClick={onToggleRun}>
                {running ? copy.pause : copy.resume}
              </button>
            )
          )}
          {started && (
            <button type="button" className="secondary-button" onClick={onRerun}>
              {challenge ? copy.rechallenge : copy.rerun}
            </button>
          )}
          <button type="button" className="secondary-button" onClick={onSwitch3d}>
            {copy.switch3d}
          </button>
        </div>
      </div>
    </div>
  )
}
