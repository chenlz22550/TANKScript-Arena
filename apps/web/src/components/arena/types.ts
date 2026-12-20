import {
  BASIC_CAPTURE_SCRIPT,
  OFFICIAL_SCRIPTS,
  SCOUT_ARTILLERY_SCRIPT,
  STRATEGIC_CHARGE_THRESHOLD,
  createInitialState,
  createMap,
  incomePerSec,
} from '@tankscript/engine'
import type { TeamCombatStats } from '@tankscript/engine'
import type { StrategicView } from '../../arenaController'
import type { SampleScriptItem } from '../workbench/WorkbenchView'

export type Team = 'red' | 'blue'
export type UnitType = 'light' | 'medium' | 'heavy'
export type VisionMode = 'all' | Team
export type RunMode = '3d' | 'headless'

export interface Unit {
  id: string
  team: Team
  type: UnitType
  x: number
  y: number
  hp: number
  maxHp: number
  cooldown: number
  facing?: number
  turretAngle?: number
  moving?: boolean
  lastFiredTick?: number
}

export interface Base {
  team: Team
  x: number
  y: number
  hp: number
  maxHp: number
}

export interface Node {
  id: string
  x: number
  y: number
  owner: 'neutral' | Team
  income: number
  progress: number
  kind: string
}

export interface MatchOutcome {
  winner: Team | null
  draw: boolean
  reason?: string
  tick: number
}

export interface AttackView {
  id: string
  tick: number
  team: Team
  weapon: 'laser' | 'shell' | 'missile'
  fromX: number
  fromY: number
  toX: number
  toY: number
  damage: number
  travelTicks: number
  killed: boolean
  fromZ?: number
  toZ?: number
  blocked?: boolean
  missed?: boolean
  strategic?: boolean
}

export interface ArenaTiming {
  red: { elapsedMs: number; peakMs: number }
  blue: { elapsedMs: number; peakMs: number }
  timeout: { red: number; blue: number }
}

export interface SpectatorDuelContext {
  redCode: string
  blueCode: string
  redLabel: string
  blueLabel: string
  redModel: string | null
  redEffort: string | null
  redDate: string | null
}

export const UNIT_META: Record<UnitType, { label: string; cost: number; color: string; hp: number }> = {
  light: { label: '轻型', cost: 50, color: '#6abf59', hp: 90 },
  medium: { label: '中型', cost: 100, color: '#d9c39a', hp: 220 },
  heavy: { label: '重炮', cost: 160, color: '#f0a435', hp: 150 },
}

export const SAMPLE_SCRIPTS: Record<string, string> = {
  '官方基础夺点 AI': BASIC_CAPTURE_SCRIPT,
  '官方侦察+重炮协同 AI': SCOUT_ARTILLERY_SCRIPT,
  ...Object.fromEntries(OFFICIAL_SCRIPTS.map(script => [script.name, script.code])),
}

export const SAMPLE_LIST: SampleScriptItem[] = Object.entries(SAMPLE_SCRIPTS).map(([name, code]) => ({
  name,
  code,
}))

export const SAMPLE_NAMES: string[] = SAMPLE_LIST.map(item => item.name)

export const MAP_SIZE = 150
export const ENGINE_TERRAIN = createMap()
export const INITIAL_STATE = createInitialState()

export const INITIAL_NODES: Node[] = INITIAL_STATE.resourceNodes.map(node => ({
  id: node.id,
  x: node.x,
  y: node.y,
  owner: node.owner,
  income: node.incomePerSec,
  progress: Math.abs(node.captureProgress),
  kind: node.kind,
}))

export const INITIAL_UNITS: Unit[] = INITIAL_STATE.units.map(unit => ({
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
}))

export const INITIAL_BASES: Base[] = [
  { team: 'red', x: 12, y: 138, hp: 3600, maxHp: 3600 },
  { team: 'blue', x: 138, y: 12, hp: 3600, maxHp: 3600 },
]

export const INITIAL_INCOME: Record<Team, number> = {
  red: incomePerSec(INITIAL_STATE, 'red'),
  blue: incomePerSec(INITIAL_STATE, 'blue'),
}

export const EMPTY_STRATEGIC: Record<Team, StrategicView> = {
  red: { charge: 0, threshold: STRATEGIC_CHARGE_THRESHOLD, ratePerTick: 0, strikes: 0, damageDealt: 0 },
  blue: { charge: 0, threshold: STRATEGIC_CHARGE_THRESHOLD, ratePerTick: 0, strikes: 0, damageDealt: 0 },
}

export const EMPTY_STATS: Record<Team, TeamCombatStats> = {
  red: { unitDamage: 0, hqDamage: 0, kills: 0, shots: { laser: 0, shell: 0, missile: 0 } },
  blue: { unitDamage: 0, hqDamage: 0, kills: 0, shots: { laser: 0, shell: 0, missile: 0 } },
}

/** Seconds before a finished free-play / spectator match restarts by itself. */
export const AUTO_NEXT_SECONDS = 5

// Same palette as the 3D desert sand table: plain sand, rock, asphalt, pine forest, swamp, sandstone plateau.
export const TERRAIN_COLORS = ['#9c8563', '#4e433a', '#3d3b38', '#435c38', '#4f5946', '#c4a26c']
export const TERRAIN_LEGEND = [
  { kind: 0, zh: '平地', en: 'SAND', detailZh: '高度 0 · 移速 1.0x · 无遮挡', detailEn: 'Elev 0 · Speed 1.0x' },
  { kind: 2, zh: '装甲公路', en: 'ROAD', detailZh: '移速 ×1.35 · 高速推进干道', detailEn: 'Speed ×1.35 · Fast highway' },
  { kind: 1, zh: '岩石山体', en: 'ROCK', detailZh: '掩体高 2.4 · 阻挡激光、平射与溅射', detailEn: 'Cover 2.4 · Blocks laser, flat shell & splash' },
  { kind: 3, zh: '松林掩体', en: 'PINE', detailZh: '移速 ×0.8 · 减伤 30% · 隐蔽 ×0.7', detailEn: 'Speed ×0.8 · -30% DMG · 0.7× stealth' },
  { kind: 4, zh: '泥沼浅滩', en: 'SWAMP', detailZh: '移速 ×0.5 · 受伤 +15%', detailEn: 'Speed ×0.5 · +15% DMG taken' },
  { kind: 5, zh: '砂岩高地', en: 'MESA', detailZh: '高 0.9 · 视野 +4 · 射程 +2 · 攻击 ×1.15', detailEn: 'Elev 0.9 · Vision +4 · Range +2 · ATK ×1.15' },
]

export const TEAM_COLORS = { red: '#e05344', blue: '#4e96c7', neutral: '#d9c39a' }
export const MINIMAP_PX = 128

export function formatTime(tick: number, maxTicks = 3000): string {
  const seconds = Math.max(0, Math.ceil((maxTicks - tick) / 10))
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}
