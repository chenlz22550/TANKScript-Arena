import type { MatchPhase } from '@tankscript/engine'
import type { AppCopy } from '../../i18n'
import { classifyModelFamily } from '../../scriptMeta'

export interface HeadlessCompactHudProps {
  copy: AppCopy
  redLabel: string
  redModel: string | null
  blueLabel: string
  running: boolean
  matchStarted: boolean
  tick: number
  phase: MatchPhase
  isDraw: boolean
}

export function HeadlessCompactHud({
  copy,
  redLabel,
  redModel,
  blueLabel,
  running,
  matchStarted,
  tick,
  phase,
  isDraw,
}: HeadlessCompactHudProps) {
  return (
    <div className="panel hud-panel hud-headless">
      <div className="match-hud headless-compact">
        <div className="compact-side">
          <span
            className="team-label red"
            title={`${copy.redTeam} · ${redModel ? `[${redModel}] ` : ''}${redLabel}`}
          >
            {copy.redTeam} ·{' '}
            {redModel && (
              <em className={`model-pill family-${classifyModelFamily(redModel)}`}>{redModel}</em>
            )}
            <span>{redLabel}</span>
          </span>
        </div>
        <div className="compact-center">
          <span className={running ? 'live-chip' : 'paused-chip'}>
            {running ? copy.live : matchStarted ? copy.paused : copy.standby}
          </span>
          <strong>{String(tick).padStart(4, '0')}</strong>
          <em className={`phase-badge phase-${phase}`}>
            {isDraw ? copy.draw : copy.phaseNames[phase]}
          </em>
        </div>
        <div className="compact-side blue-side">
          <span className="team-label blue" title={`${copy.blueTeam} · ${blueLabel}`}>
            {copy.blueTeam} · <span>{blueLabel}</span>
          </span>
        </div>
      </div>
    </div>
  )
}
