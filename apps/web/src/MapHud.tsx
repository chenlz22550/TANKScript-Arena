import { useState } from 'react'
import type { ReactNode } from 'react'
import { UNIT_CONFIGS } from '@tankscript/engine'
import type { StrategicView } from './arenaController'

type Team = 'red' | 'blue'
type UnitType = 'light' | 'medium' | 'heavy'

export interface MapHudCopy {
  red: string
  blue: string
  resource: string
  income: string
  nodes: string
  army: string
  strategic: string
  idle: string
  perSec: string
  unitLabels: Record<UnitType, string>
  collapse: string
  expand: string
}

export interface MapHudProps {
  names: Record<Team, string>
  redModel: ReactNode
  hq: Record<Team, { hp: number; maxHp: number }>
  resources: Record<Team, number>
  income: Record<Team, number>
  owned: Record<Team, number>
  nodeCount: number
  counts: Record<Team, Record<UnitType, number>>
  units: Array<{ team: Team; type: UnitType; hp: number; maxHp: number }>
  strategic: Record<Team, StrategicView>
  tick: number
  timeLabel: string
  phaseLabel: string
  phaseClass: string
  statusLabel: string
  statusClass: string
  copy: MapHudCopy
}

const UNIT_ORDER: UnitType[] = ['light', 'medium', 'heavy']

/** Army value: resource cost of every live unit, scaled by its remaining health. */
function armyValue(units: MapHudProps['units'], team: Team) {
  let total = 0
  for (const u of units) {
    if (u.team !== team || u.hp <= 0) continue
    total += UNIT_CONFIGS[u.type].cost * Math.max(0, Math.min(1, u.hp / Math.max(1, u.maxHp)))
  }
  return Math.round(total)
}

function TugRow({ label, red, blue, format, title }: { label: string; red: number; blue: number; format: (v: number) => string; title?: string }) {
  const sum = red + blue
  const redShare = sum > 0 ? (red / sum) * 100 : 50
  const leader: Team | null = red > blue ? 'red' : blue > red ? 'blue' : null
  return (
    <div className={`tug-row${leader ? ` lead-${leader}` : ''}`} title={title ?? `${label} ${format(red)} : ${format(blue)}`}>
      <b className="tug-val red">{format(red)}</b>
      <div className="tug-track">
        <i className="tug-fill red" style={{ width: `${redShare}%` }} />
        <i className="tug-fill blue" style={{ width: `${100 - redShare}%` }} />
        <span className="tug-mid" />
        <span className="tug-knot" style={{ left: `${redShare}%` }} />
        <em className="tug-label">{label}</em>
      </div>
      <b className="tug-val blue">{format(blue)}</b>
    </div>
  )
}

function SideBar({ team, name, model, hq, view, copy }: {
  team: Team; name: string; model?: ReactNode; hq: { hp: number; maxHp: number }; view: StrategicView; copy: MapHudCopy
}) {
  const hpPct = Math.max(0, Math.min(100, (hq.hp / Math.max(1, hq.maxHp)) * 100))
  const charge = Math.max(0, Math.min(100, (view.charge / Math.max(1, view.threshold)) * 100))
  return (
    <div className={`hud-side ${team}${hpPct <= 30 ? ' critical' : ''}`}>
      <span className="hud-team-tag">{team === 'red' ? copy.red : copy.blue}</span>
      {model}
      <span className="hud-side-title" title={name}>{name}</span>
      <span className={`hud-strike${charge >= 100 ? ' ready' : ''}`} title={`${copy.strategic} · ${Math.floor(view.charge)} / ${view.threshold} · ${view.strikes}`}>
        ⚡{view.ratePerTick > 0 || charge > 0 ? `${Math.round(charge)}%` : copy.idle}{view.strikes > 0 && <em>×{view.strikes}</em>}
      </span>
      <strong className="hud-hp">{Math.round(hq.hp).toLocaleString()}</strong>
      <span className="hud-hq-bar"><i style={{ width: `${hpPct}%` }} /></span>
    </div>
  )
}

export function MapHud(props: MapHudProps) {
  const { names, redModel, hq, resources, income, owned, nodeCount, counts, units, strategic, tick, timeLabel, phaseLabel, phaseClass, statusLabel, statusClass, copy } = props
  const [compareOpen, setCompareOpen] = useState(false)
  const army = { red: armyValue(units, 'red'), blue: armyValue(units, 'blue') }
  const unitTotal = (team: Team) => counts[team].light + counts[team].medium + counts[team].heavy
  const int = (v: number) => Math.round(v).toLocaleString()

  const unitTitle = (team: Team) => UNIT_ORDER.map(t => `${copy.unitLabels[t]} ${counts[team][t]}`).join(' · ')

  return (
    <div className="map-hud">
      <div className="map-hud-top">
        <SideBar team="red" name={names.red} model={redModel} hq={hq.red} view={strategic.red} copy={copy} />
        <div className="hud-clock">
          <span className={`hud-status ${statusClass}`} title={statusLabel}>{statusClass === 'live-chip' ? '●' : 'Ⅱ'}</span>
          <strong>{String(tick).padStart(4, '0')}</strong>
          <b>{timeLabel}</b>
          <em className={`phase-badge ${phaseClass}`}>{phaseLabel}</em>
        </div>
        <SideBar team="blue" name={names.blue} hq={hq.blue} view={strategic.blue} copy={copy} />
      </div>
      <div className={`map-hud-compare${compareOpen ? '' : ' collapsed'}`}>
        {compareOpen && <div className="tug-grid">
          <TugRow label={copy.resource} red={resources.red} blue={resources.blue} format={int} />
          <TugRow label={copy.income} red={income.red} blue={income.blue} format={v => `+${int(v)}`} />
          <TugRow label={`${copy.nodes}/${nodeCount}`} red={owned.red} blue={owned.blue} format={int} />
          <TugRow label={`${copy.army} ${unitTotal('red')}v${unitTotal('blue')}`} red={army.red} blue={army.blue} format={int} title={`${copy.army} ${army.red} : ${army.blue}\n${copy.red} ${unitTitle('red')}\n${copy.blue} ${unitTitle('blue')}`} />
        </div>}
        <button type="button" className="tug-toggle" onClick={() => setCompareOpen(v => !v)} title={compareOpen ? copy.collapse : copy.expand}>{compareOpen ? '▴' : '▾'}</button>
      </div>
    </div>
  )
}
