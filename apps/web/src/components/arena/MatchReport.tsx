import type { TeamCombatStats } from '@tankscript/engine'
import type { ReportCopy } from '../../i18n'
import { AUTO_NEXT_SECONDS } from './types'
import type { Base, MatchOutcome, Team } from './types'

export interface MatchReportProps {
  outcome: MatchOutcome
  stats: Record<Team, TeamCombatStats>
  bases: Record<Team, Base>
  owned: Record<Team, number>
  nodeCount: number
  names: Record<Team, string>
  copy: ReportCopy
  challenge: boolean
  isAdmin: boolean
  guestWinHint?: string
  countdown: number | null
  onNext: () => void
  onRechallenge: () => void
  onReview: () => void
}

export function MatchReport({
  outcome,
  stats,
  bases,
  owned,
  nodeCount,
  names,
  copy,
  challenge,
  isAdmin,
  guestWinHint,
  countdown,
  onNext,
  onRechallenge,
  onReview,
}: MatchReportProps) {
  const title =
    outcome.draw || !outcome.winner
      ? challenge
        ? copy.challengeDraw
        : copy.draw
      : challenge && outcome.winner === 'blue'
        ? copy.challengeFailed
        : outcome.winner === 'red'
          ? copy.redWin
          : copy.blueWin
  const tone = outcome.draw || !outcome.winner ? 'draw' : outcome.winner
  const reason = copy.reasons[outcome.reason ?? 'time-limit'] ?? outcome.reason ?? ''
  const row = (label: string, red: string, blue: string) => (
    <div className="report-row">
      <b className="red-text">{red}</b>
      <span>{label}</span>
      <b className="blue-text">{blue}</b>
    </div>
  )

  return (
    <div className={`match-report tone-${tone}`} role="dialog" aria-live="polite">
      <span className="eyebrow">{copy.eyebrow}</span>
      <h2>{title}</h2>
      <p className="report-reason">
        {reason} · {copy.duration} {outcome.tick} {copy.red === '红方' ? '帧' : 'tick'} / {(outcome.tick / 10).toFixed(1)}
        {copy.seconds}
      </p>
      {challenge && !isAdmin && outcome.winner === 'red' && !outcome.draw && guestWinHint && (
        <div className="guest-win-note">{guestWinHint}</div>
      )}
      <div className="report-grid">
        <div className="report-row report-head">
          <b className="red-text" title={names.red}>{names.red}</b>
          <span />
          <b className="blue-text" title={names.blue}>{names.blue}</b>
        </div>
        {row(copy.baseHp, `${Math.max(0, Math.round(bases.red.hp)).toLocaleString()}`, `${Math.max(0, Math.round(bases.blue.hp)).toLocaleString()}`)}
        {row(copy.nodesHeld, `${owned.red} / ${nodeCount}`, `${owned.blue} / ${nodeCount}`)}
        {row(copy.kills, String(stats.red.kills), String(stats.blue.kills))}
        {row(
          copy.damage,
          Math.round(stats.red.unitDamage + stats.red.hqDamage).toLocaleString(),
          Math.round(stats.blue.unitDamage + stats.blue.hqDamage).toLocaleString(),
        )}
        {row(copy.hqDamage, Math.round(stats.red.hqDamage).toLocaleString(), Math.round(stats.blue.hqDamage).toLocaleString())}
      </div>
      {countdown !== null && (
        <div className="report-countdown">
          <i style={{ width: `${(countdown / AUTO_NEXT_SECONDS) * 100}%` }} />
          <span>{copy.autoNext.replace('{s}', String(countdown))}</span>
        </div>
      )}
      <div className="report-actions">
        {challenge ? (
          <button type="button" className="primary-button" onClick={onRechallenge}>
            {copy.rechallenge}
          </button>
        ) : (
          <button type="button" className="primary-button" onClick={onNext}>
            {copy.nextNow}
          </button>
        )}
        <button type="button" className="secondary-button" onClick={onReview}>
          {copy.review}
        </button>
      </div>
    </div>
  )
}
