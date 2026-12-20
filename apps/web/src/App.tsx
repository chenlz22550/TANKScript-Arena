import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  BASIC_CAPTURE_SCRIPT,
  OFFICIAL_SCRIPTS,
  SCOUT_ARTILLERY_SCRIPT,
  STRATEGIC_CHARGE_THRESHOLD,
  createInitialState,
  createMap,
  incomePerSec,
} from '@tankscript/engine'
import type { LeagueEntrant, MatchPhase, TeamCombatStats } from '@tankscript/engine'
import { ArenaController } from './arenaController'
import type { ArenaSnapshot, StrategicView } from './arenaController'
import { LeagueModal } from './LeagueModal'
import { GauntletModal } from './GauntletModal'
import { MapHud } from './MapHud'
import type { MapHudCopy } from './MapHud'
import { TopBar } from './components/TopBar'
import type { TopBarView } from './components/TopBar'
import { AdminStatsView } from './components/AdminStatsView'
import { ArenaStatusCard } from './components/ArenaStatusCard'
import { LeaderboardPanel } from './components/LeaderboardPanel'
import type { LeaderboardItem } from './components/LeaderboardPanel'
import { TurnstileWidget } from './components/TurnstileWidget'
import { SlotHistoryModal } from './components/SlotHistoryModal'
import { ReviewQueueModal } from './components/ReviewQueueModal'
import { getDeviceFingerprintHash } from './anonFingerprint'
import { WorkbenchView } from './components/workbench/WorkbenchView'
import type { SampleScriptItem } from './components/workbench/WorkbenchView'
import { useScriptLibrary } from './hooks/useScriptLibrary'
import { classifyModelFamily, parseScriptMeta, resolveLeaderboardModel } from './scriptMeta'
import { trackFeatureUse, trackPageView, trackTargetEngage } from './analyticsClient'
// Type-only import: the Three.js scene (and three itself) is loaded lazily in BattleCanvas3D.
import type {
  BattleScene3D,
  SceneAttack,
  SceneBase,
  SceneNode,
  SceneProjectile,
  SceneProps,
  SceneUnit,
  SceneView,
} from './battleScene3D'

type Team = 'red' | 'blue'
type UnitType = 'light' | 'medium' | 'heavy'
type VisionMode = 'all' | Team
type RunMode = '3d' | 'headless'
type Language = 'zh' | 'en'

const COPY = {
  zh: {
    live: '● 战斗中',
    paused: 'Ⅱ 已暂停',
    standby: '○ 待命',
    redTeam: '红方',
    blueTeam: '蓝方',
    msUnit: '毫秒',
    speedSuffix: '倍',
    viewTilted: '倾斜',
    viewTop: '俯视',
    godView: '全图视野',
    redFog: '红方迷雾',
    blueFog: '蓝方迷雾',
    spectator: '自动观战模式 · 战斗中禁止人工操控单位',
    dragZoom: '拖拽平移视野 · 滚轮缩放镜头 · Esc 退出全屏',
    debugTitle: '⌁ 脚本调试抽屉',
    debugToggleTip: '打开 / 关闭调试日志抽屉',
    redWorker: '红方沙箱',
    blueWorker: '蓝方沙箱',
    peak: '峰值',
    timeout: '超时',
    startBattle: '▶ 开始战斗',
    needScript: '请先在工作台配置脚本（或选择官方示例）后再开始战斗',
    noScriptLabel: '未载入脚本',
    officialModel: '官方脚本',
    modelLabel: '模型',
    effortLabel: '思考',
    dateLabel: '日期',
    standbyEmpty: '待命中 · 请在右侧选择官方示例或进入脚本工作台配置脚本',
    standbyReady: '脚本已就绪 · 点击开始战斗',
    battleStarted: '战斗已开始',
    theaterOn: '⛶',
    theaterOff: '✕',
    theaterTitle: '全屏 / 退出全屏 (Esc)',
    terrainGuideTip: '地形与操作说明',
    resetMatchTip: '重置当前对局',
    viewToggleTip: '切换三维倾斜 / 垂直俯视',
    playPauseTip: '开始 / 暂停',
    admin: {
      modalEyebrow: '管理员权限验证',
      modalTitle: '切换管理员模式',
      modalDesc: '只有管理员可以替换和调整排行榜模型次序；游客可自由粘贴脚本进行挑战测试。',
      passcodePlaceholder: '输入管理员口令',
      verifyBtn: '验证并进入管理员模式',
      cancelBtn: '保持游客模式',
      loginOk: '已进入管理员模式 · 可替换与调整排行榜次序',
      loginFailed: '管理员口令错误',
      logoutOk: '已切换回游客模式',
      guestWinHint: '挑战测试通过 · 游客仅支持挑战测试，只有管理员可替换排行榜次序',
      guestOnlyBadge: '仅管理员可改榜',
      reorderOk: '排行榜次序已更新',
      reorderFailed: '调整次序失败',
      deleteModalEyebrow: '管理员危险操作',
      deleteModalTitle: '确认从天梯榜删除？',
      deleteModalDesc: '将从百强天梯榜永久移除第 {rank} 名「{player} · {script}」，后续名次将自动顺延上移。',
      deleteConfirmBtn: '确认删除',
      deleteCancelBtn: '取消',
      deleteOk: '已删除第 {rank} 名：{name}',
      deleteFailed: '删除选手失败',
      leagueAdminOnly: '仅管理员可发起一键联赛 · 请先验证管理员口令',
    },
    duel: {
      loading: '正在载入天梯对决脚本…',
      started: '已开战：{red} (红) vs {blue} (蓝)',
      loadFailed: '读取天梯选手脚本失败，请检查服务端连接',
    },
    matchComplete: '对局结束 · 挑战胜利',
    victory: '挑战成功',
    victoryDesc: '你的脚本击败了第 {rank} 名对手。是否留下脚本，占据这个名次？',
    baseRemaining: '基地剩余',
    unitNode: '节点',
    keepWatching: '仅观战',
    keepRank: '留榜占据第 {rank} 名',
    loaded: '已载入',
    challengeLoading: '正在载入第 {rank} 名：{name}',
    listed: '已留榜 · 恭喜进入百强榜',
    phaseNames: { opening: '开局', battle: '交战', pressure: '施压', overtime: '加时' },
    strategic: '战略打击',
    strategicIdle: '未充能',
    draw: '平局',
    drawLog: '双方各项指标完全相同，判定平局',
    submitFailed: '留榜失败',
    submitOffline: '服务器不可用，未能留榜（不会写入本地榜单）',
    noChallengeToken: '缺少挑战令牌，请重新发起挑战',
    resultPending: '对局尚未获胜',
    report: {
      eyebrow: '战后数据战报',
      redWin: '红方胜利',
      blueWin: '蓝方胜利',
      draw: '平局',
      challengeFailed: '挑战失败',
      challengeDraw: '挑战未分胜负',
      reasons: {
        'hq-destroyed': '敌方指挥要塞被摧毁',
        'script-error': '脚本错误判负',
        timeout: '脚本超时判负',
        'time-limit': '时间耗尽 · 综合判定',
      } as Record<string, string>,
      duration: '对局时长',
      seconds: '秒',
      baseHp: '基地剩余',
      nodesHeld: '占领节点',
      kills: '击杀',
      damage: '总伤害',
      hqDamage: '基地伤害',
      nextNow: '立即下一局',
      review: '留场复盘',
      autoNext: '{s} 秒后自动开始下一局',
      rechallenge: '重新挑战',
      reopen: '战报',
      restart: '下一局',
      reviewHint: '留场复盘中 · 可自由缩放拖拽查看残局',
      claimRank: '留榜',
      red: '红方',
      blue: '蓝方',
    },
    headless: {
      mode3d: '3D',
      modeFast: '⚡ 无头',
      quickRun: '⚡ 极速跑局',
      standbyBadge: '无头极速模拟 · 待命（配置脚本后手动开始）',
      runningBadge: '无头极速模拟 · 全速计算中',
      pausedBadge: '无头极速模拟 · 已暂停',
      doneBadge: '模拟完成 · 最终战斗结果',
      speed: '模拟速率',
      speedUnit: '帧/秒',
      elapsed: '已耗时',
      progress: '当前进度',
      totalUnits: '载具总数',
      capLabel: '/ 120 上限',
      resources: '当前资源',
      incomeRate: '资源产出',
      nodes: '占领节点',
      baseHp: '基地血量',
      kills: '击杀',
      damage: '单位伤害',
      hqDamage: '基地伤害',
      workerMs: '脚本耗时',
      pause: '暂停计算',
      resume: '继续计算',
      rerun: '⚡ 再跑一局',
      switch3d: '切回三维观战',
      rechallenge: '⚡ 再次无头挑战',
      claimRank: '✦ 留榜占据名次',
      footerHint: '⚡ 无头模式跳过三维渲染 · 使用完整物理引擎与双独立沙箱全速结算',
    },
  },
  en: {
    live: '● LIVE',
    paused: 'Ⅱ PAUSED',
    standby: '○ STANDBY',
    redTeam: 'RED',
    blueTeam: 'BLUE',
    msUnit: 'ms',
    speedSuffix: 'x',
    viewTilted: 'Tilt',
    viewTop: 'Top',
    godView: 'All Vision',
    redFog: 'Red Fog',
    blueFog: 'Blue Fog',
    spectator: 'Auto spectator mode · unit control locked during match',
    dragZoom: 'Drag to pan · wheel to zoom · Esc to exit fullscreen',
    debugTitle: '⌁ SCRIPT DEBUG DRAWER',
    debugToggleTip: 'Toggle debug telemetry drawer',
    redWorker: 'RED WORKER',
    blueWorker: 'BLUE WORKER',
    peak: 'PEAK',
    timeout: 'TIMEOUT',
    startBattle: '▶ Start Battle',
    needScript: 'Configure a script in AI Script Lab (or pick a sample) before starting battle',
    noScriptLabel: 'No script',
    officialModel: 'TANKScript Official',
    modelLabel: 'AI MODEL',
    effortLabel: 'EFFORT',
    dateLabel: 'DATE',
    standbyEmpty: 'Standby · Pick an official sample or open AI Script Lab to configure a script',
    standbyReady: 'Script ready · Click Start Battle to deploy',
    battleStarted: 'Battle started',
    theaterOn: '⛶',
    theaterOff: '✕',
    theaterTitle: 'Toggle fullscreen (Esc)',
    terrainGuideTip: 'Terrain & camera guide',
    resetMatchTip: 'Reset current match',
    viewToggleTip: 'Toggle 3D tilt / top-down camera',
    playPauseTip: 'Play / Pause',
    admin: {
      modalEyebrow: 'ADMIN ACCESS',
      modalTitle: 'Admin Verification',
      modalDesc: 'Only admins can replace or reorder leaderboard rankings. Guests can freely paste scripts for challenge tests.',
      passcodePlaceholder: 'Admin passcode',
      verifyBtn: 'Unlock Admin Mode',
      cancelBtn: 'Stay as Guest',
      loginOk: 'Admin mode active · leaderboard management unlocked',
      loginFailed: 'Invalid admin passcode',
      logoutOk: 'Switched back to Guest mode',
      guestWinHint: 'Challenge test cleared · Guests can test only; admins can update rankings',
      guestOnlyBadge: 'Admin only',
      reorderOk: 'Leaderboard order updated',
      reorderFailed: 'Reorder failed',
      deleteModalEyebrow: 'ADMIN ACTION',
      deleteModalTitle: 'Remove from ladder?',
      deleteModalDesc: 'Permanently delete rank #{rank} "{player} · {script}" from the Top 100 ladder. Lower ranks will shift up.',
      deleteConfirmBtn: 'Delete',
      deleteCancelBtn: 'Cancel',
      deleteOk: 'Deleted rank #{rank}: {name}',
      deleteFailed: 'Failed to delete entry',
      leagueAdminOnly: 'Admin only · verify admin passcode to launch a league',
    },
    duel: {
      loading: 'Loading ladder matchup scripts…',
      started: 'Match started: {red} (Red) vs {blue} (Blue)',
      loadFailed: 'Failed to load matchup scripts (check server)',
    },
    matchComplete: 'MATCH COMPLETE // VICTORY',
    victory: 'Challenge cleared',
    victoryDesc: 'Your script defeated rank {rank}. Keep the script and claim this position?',
    baseRemaining: 'HQ HP',
    unitNode: 'Nodes',
    keepWatching: 'Keep watching',
    keepRank: 'Claim rank {rank}',
    loaded: 'Loaded',
    challengeLoading: 'Loading rank {rank}: {name}',
    listed: 'Listed · Welcome to Top 100',
    phaseNames: { opening: 'OPENING', battle: 'BATTLE', pressure: 'PRESSURE', overtime: 'OVERTIME' },
    strategic: 'STRATEGIC',
    strategicIdle: 'idle',
    draw: 'Draw',
    drawLog: 'All metrics are identical, the match is a draw',
    submitFailed: 'Submission failed',
    submitOffline: 'Server unavailable, rank not claimed (nothing written locally)',
    noChallengeToken: 'Missing challenge token, please start the challenge again',
    resultPending: 'Not won yet',
    report: {
      eyebrow: 'AFTER ACTION REPORT',
      redWin: 'RED VICTORY',
      blueWin: 'BLUE VICTORY',
      draw: 'DRAW',
      challengeFailed: 'CHALLENGE FAILED',
      challengeDraw: 'CHALLENGE DRAWN',
      reasons: {
        'hq-destroyed': 'Enemy command fortress destroyed',
        'script-error': 'Script error forfeit',
        timeout: 'Script timeout forfeit',
        'time-limit': 'Time limit · judged on merit',
      } as Record<string, string>,
      duration: 'Duration',
      seconds: 's',
      baseHp: 'HQ HP left',
      nodesHeld: 'Nodes held',
      kills: 'Kills',
      damage: 'Total damage',
      hqDamage: 'HQ damage',
      nextNow: 'Next match now',
      review: 'Stay & review',
      autoNext: 'Next match in {s}s',
      rechallenge: 'Challenge again',
      reopen: 'Report',
      restart: 'Next match',
      reviewHint: 'Review mode · pan and zoom freely over the aftermath',
      claimRank: 'Claim rank',
      red: 'Red',
      blue: 'Blue',
    },
    headless: {
      mode3d: '3D',
      modeFast: '⚡ Fast',
      quickRun: '⚡ Fast Sim',
      standbyBadge: 'HEADLESS SIM // STANDBY · CONFIGURE SCRIPT TO START',
      runningBadge: 'HEADLESS FAST SIM // COMPUTING',
      pausedBadge: 'HEADLESS SIM // PAUSED',
      doneBadge: 'SIMULATION COMPLETE // FINAL RESULT',
      speed: 'Sim Speed',
      speedUnit: 't/s',
      elapsed: 'Elapsed',
      progress: 'Progress',
      totalUnits: 'Total Vehicles',
      capLabel: '/ 120 CAP',
      resources: 'Resources',
      incomeRate: 'Income',
      nodes: 'Nodes',
      baseHp: 'HQ HP',
      kills: 'Kills',
      damage: 'Unit DMG',
      hqDamage: 'HQ DMG',
      workerMs: 'Worker',
      pause: 'Pause',
      resume: 'Resume',
      rerun: '⚡ Run Again',
      switch3d: 'Switch to 3D',
      rechallenge: '⚡ Re-challenge Fast',
      claimRank: '✦ Claim Rank',
      footerHint: '⚡ Headless mode skips 3D rendering · full physics engine & sandboxed workers at max speed',
    },
  },
} as const

interface Unit {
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

interface Base {
  team: Team
  x: number
  y: number
  hp: number
  maxHp: number
}

interface Node {
  id: string
  x: number
  y: number
  owner: 'neutral' | Team
  income: number
  progress: number
  kind: string
}

const UNIT_META: Record<UnitType, { label: string; cost: number; color: string; hp: number }> = {
  light: { label: '轻型', cost: 50, color: '#6abf59', hp: 90 },
  medium: { label: '中型', cost: 100, color: '#d9c39a', hp: 220 },
  heavy: { label: '重炮', cost: 160, color: '#f0a435', hp: 150 },
}

const SAMPLE_SCRIPTS: Record<string, string> = {
  '官方基础夺点 AI': BASIC_CAPTURE_SCRIPT,
  '官方侦察+重炮协同 AI': SCOUT_ARTILLERY_SCRIPT,
  ...Object.fromEntries(OFFICIAL_SCRIPTS.map(script => [script.name, script.code])),
}

const SAMPLE_LIST: SampleScriptItem[] = Object.entries(SAMPLE_SCRIPTS).map(([name, code]) => ({
  name,
  code,
}))
const SAMPLE_NAMES: string[] = SAMPLE_LIST.map(item => item.name)

const MAP_SIZE = 150
const ENGINE_TERRAIN = createMap()
const INITIAL_STATE = createInitialState()
const INITIAL_NODES: Node[] = INITIAL_STATE.resourceNodes.map(node => ({
  id: node.id,
  x: node.x,
  y: node.y,
  owner: node.owner,
  income: node.incomePerSec,
  progress: Math.abs(node.captureProgress),
  kind: node.kind,
}))
const INITIAL_UNITS: Unit[] = INITIAL_STATE.units.map(unit => ({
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
const EMPTY_STRATEGIC: Record<Team, StrategicView> = {
  red: { charge: 0, threshold: STRATEGIC_CHARGE_THRESHOLD, ratePerTick: 0, strikes: 0, damageDealt: 0 },
  blue: { charge: 0, threshold: STRATEGIC_CHARGE_THRESHOLD, ratePerTick: 0, strikes: 0, damageDealt: 0 },
}

interface MatchOutcome {
  winner: Team | null
  draw: boolean
  reason?: string
  tick: number
}

const EMPTY_STATS: Record<Team, TeamCombatStats> = {
  red: { unitDamage: 0, hqDamage: 0, kills: 0, shots: { laser: 0, shell: 0, missile: 0 } },
  blue: { unitDamage: 0, hqDamage: 0, kills: 0, shots: { laser: 0, shell: 0, missile: 0 } },
}

/** Seconds before a finished free-play / spectator match restarts by itself. */
const AUTO_NEXT_SECONDS = 5

function createLeaderboard(): LeaderboardItem[] {
  const official = ['铁幕协议', '沙丘守望者', '红线指挥官', '雾中猎手', '核心收割机', '三叉戟协议', '地堡编织者', '先知-09', '钢铁协奏', '灰烬重启']
  return Array.from({ length: 100 }, (_, index) => ({
    rank: index + 1,
    playerName: index < official.length ? `官方 AI · ${official[index]}` : `Arena Pilot ${String(index + 1).padStart(2, '0')}`,
    scriptName: index < official.length ? ['重炮封锁', '对称推进', '红线快攻', '视野猎杀', '核心争夺', '三兵种协同', '资源绞杀', '侦察炮阵', '多路压迫', '自适应战术'][index] : '练习脚本',
    note: index < official.length ? '官方阶梯 AI' : '待挑战',
    createdAt: index < official.length ? '2025-06-18' : '2025-06-01',
    wins: 0,
    defenses: 0,
    leaguePoints: null,
  }))
}

function formatTime(tick: number, maxTicks = 3000) {
  const seconds = Math.max(0, Math.ceil((maxTicks - tick) / 10))
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

// Same palette as the 3D desert sand table: plain sand, rock, asphalt, pine forest, swamp, sandstone plateau.
const TERRAIN_COLORS = ['#9c8563', '#4e433a', '#3d3b38', '#435c38', '#4f5946', '#c4a26c']
const TERRAIN_LEGEND = [
  { kind: 0, zh: '平地', en: 'SAND', detailZh: '高度 0 · 移速 1.0x · 无遮挡', detailEn: 'Elev 0 · Speed 1.0x' },
  { kind: 2, zh: '装甲公路', en: 'ROAD', detailZh: '移速 ×1.35 · 高速推进干道', detailEn: 'Speed ×1.35 · Fast highway' },
  { kind: 1, zh: '岩石山体', en: 'ROCK', detailZh: '掩体高 2.4 · 阻挡激光、平射与溅射', detailEn: 'Cover 2.4 · Blocks laser, flat shell & splash' },
  { kind: 3, zh: '松林掩体', en: 'PINE', detailZh: '移速 ×0.8 · 减伤 30% · 隐蔽 ×0.7', detailEn: 'Speed ×0.8 · -30% DMG · 0.7× stealth' },
  { kind: 4, zh: '泥沼浅滩', en: 'SWAMP', detailZh: '移速 ×0.5 · 受伤 +15%', detailEn: 'Speed ×0.5 · +15% DMG taken' },
  { kind: 5, zh: '砂岩高地', en: 'MESA', detailZh: '高 0.9 · 视野 +4 · 射程 +2 · 攻击 ×1.15', detailEn: 'Elev 0.9 · Vision +4 · Range +2 · ATK ×1.15' },
]
const TEAM_COLORS = { red: '#e05344', blue: '#4e96c7', neutral: '#d9c39a' }
const MINIMAP_PX = 128

type AttackView = {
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

function MiniMap({
  units,
  nodes,
  terrain,
  vision,
  zoom,
  onJump,
}: {
  units: Unit[]
  nodes: Node[]
  terrain: Uint8Array | number[]
  vision: VisionMode
  zoom: number
  onJump: (x: number, y: number) => void
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [center, setCenter] = useState({ x: MAP_SIZE / 2, y: MAP_SIZE / 2 })
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ x: number; y: number }>).detail
      if (detail) setCenter(detail)
    }
    window.addEventListener('arena-camera-target', handler)
    return () => window.removeEventListener('arena-camera-target', handler)
  }, [])
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')!
    ctx.clearRect(0, 0, MINIMAP_PX, MINIMAP_PX)
    ctx.fillStyle = '#120f0c'
    ctx.fillRect(0, 0, MINIMAP_PX, MINIMAP_PX)
    const cell = MINIMAP_PX / MAP_SIZE
    for (let y = 0; y < MAP_SIZE; y += 1) {
      for (let x = 0; x < MAP_SIZE; x += 1) {
        const kind = Number(terrain[y * MAP_SIZE + x] ?? 0)
        ctx.fillStyle = TERRAIN_COLORS[kind] ?? TERRAIN_COLORS[0]
        ctx.fillRect(x * cell, y * cell, cell + 0.4, cell + 0.4)
      }
    }
    nodes.forEach(n => {
      ctx.fillStyle = TEAM_COLORS[n.owner]
      ctx.fillRect(n.x * cell - 1.5, n.y * cell - 1.5, 3, 3)
    })
    units.forEach(u => {
      if (vision !== 'all' && u.team !== vision) return
      ctx.fillStyle = TEAM_COLORS[u.team]
      ctx.fillRect(u.x * cell - 1, u.y * cell - 1, 2, 2)
    })
    const viewport = Math.max(16, Math.min(MINIMAP_PX, MAP_SIZE / Math.max(0.5, zoom)))
    const offsetX = Math.max(0, Math.min(MINIMAP_PX - viewport, (center.x / MAP_SIZE) * MINIMAP_PX - viewport / 2))
    const offsetY = Math.max(0, Math.min(MINIMAP_PX - viewport, (center.y / MAP_SIZE) * MINIMAP_PX - viewport / 2))
    ctx.strokeStyle = 'rgba(242,196,109,.85)'
    ctx.strokeRect(offsetX, offsetY, viewport, viewport)
  }, [units, nodes, terrain, vision, zoom, center])
  return (
    <button
      type="button"
      className="minimap-button"
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect()
        onJump(((event.clientX - rect.left) / rect.width) * MAP_SIZE, ((event.clientY - rect.top) / rect.height) * MAP_SIZE)
      }}
      aria-label="小地图跳转"
    >
      <canvas ref={ref} width={MINIMAP_PX} height={MINIMAP_PX} />
    </button>
  )
}

function BattleCanvas3D({
  units,
  nodes,
  bases,
  terrain,
  recentAttacks,
  projectiles,
  vision,
  tick,
  view,
  onZoomChange,
}: {
  units: Unit[]
  nodes: Node[]
  bases: Base[]
  terrain: Uint8Array | number[]
  recentAttacks: AttackView[]
  projectiles: SceneProjectile[]
  vision: VisionMode
  tick: number
  view: SceneView
  onZoomChange: (zoom: number) => void
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const sceneRef = useRef<BattleScene3D | null>(null)
  const props: SceneProps = {
    units: units as SceneUnit[],
    nodes: nodes as SceneNode[],
    bases: bases as SceneBase[],
    terrain,
    recentAttacks: recentAttacks as SceneAttack[],
    projectiles,
    vision,
    tick,
    view,
    onZoom: onZoomChange,
  }
  const latestProps = useRef(props)
  latestProps.current = props
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let disposed = false
    let scene: BattleScene3D | null = null
    let observer: ResizeObserver | null = null
    // Three.js lives in its own lazily loaded chunk so the main bundle stays small.
    import('./battleScene3D')
      .then(({ BattleScene3D: Scene }) => {
        if (disposed) return
        try {
          scene = new Scene(host, latestProps.current)
          sceneRef.current = scene
        } catch {
          host.textContent = 'WebGL unavailable · tactical fallback'
          return
        }
        observer = new ResizeObserver(() => scene?.resize())
        observer.observe(host)
      })
      .catch(() => {
        if (!disposed) host.textContent = '3D scene failed to load'
      })
    return () => {
      disposed = true
      observer?.disconnect()
      scene?.dispose()
      sceneRef.current = null
    }
  }, [])
  useEffect(() => {
    sceneRef.current?.update(latestProps.current)
  }, [units, nodes, bases, terrain, recentAttacks, projectiles, vision, tick, view, onZoomChange])
  return <div ref={hostRef} className="battle-canvas-3d-host" aria-label="Three.js 150乘150三维战场" />
}

type ReportCopy = (typeof COPY)[Language]['report']

function MatchReport({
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
}: {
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
}) {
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

type HeadlessCopy = (typeof COPY)[Language]['headless']

function HeadlessArenaPanel({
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
}: {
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
}) {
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

  const [activeView, setActiveView] = useState<TopBarView>('arena')
  const [theater, setTheater] = useState(false)
  const [showTerrainGuide, setShowTerrainGuide] = useState(false)
  const [showDebugDrawer, setShowDebugDrawer] = useState(false)
  const [serverOnline, setServerOnline] = useState(true)

  const [isAdmin, setIsAdmin] = useState(false)
  const [adminCheckDone, setAdminCheckDone] = useState(false)
  const isAdminRef = useRef(isAdmin)
  isAdminRef.current = isAdmin
  const pageViewTrackedRef = useRef(false)
  const [adminModalOpen, setAdminModalOpen] = useState(false)
  const [adminInput, setAdminInput] = useState('')
  const [leagueModalOpen, setLeagueModalOpen] = useState(false)
  const [gauntletTarget, setGauntletTarget] = useState<{ code: string; name: string; model: string | null } | null>(null)

  // Clean up any legacy plaintext admin token that earlier versions persisted in sessionStorage.
  useEffect(() => {
    try {
      window.sessionStorage.removeItem('tankscript-admin-token')
    } catch {
      /* ignore */
    }
  }, [])

  // Hidden admin entry: open the login dialog via the #admin URL hash or Cmd/Ctrl+Shift+A.
  useEffect(() => {
    const openFromHash = () => {
      if (window.location.hash.toLowerCase() !== '#admin') return
      setAdminModalOpen(true)
      history.replaceState(null, '', window.location.pathname + window.location.search)
    }
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'a') {
        event.preventDefault()
        setAdminModalOpen(true)
      }
    }
    openFromHash()
    window.addEventListener('hashchange', openFromHash)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('hashchange', openFromHash)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  const [deleteTarget, setDeleteTarget] = useState<LeaderboardItem | null>(null)
  const [deletingEntry, setDeletingEntry] = useState(false)
  const [duelMode, setDuelMode] = useState(false)
  const [duelRed, setDuelRed] = useState<LeaderboardItem | null>(null)
  const [duelBlue, setDuelBlue] = useState<LeaderboardItem | null>(null)
  const [duelLoading, setDuelLoading] = useState(false)
  const [isSpectatorDuel, setIsSpectatorDuel] = useState(false)
  const spectatorDuelRef = useRef<{
    redCode: string
    blueCode: string
    redLabel: string
    blueLabel: string
    redModel: string | null
    redEffort: string | null
    redDate: string | null
  } | null>(null)
  const pendingOpenLeagueRef = useRef(false)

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
  const [bases, setBases] = useState<Base[]>([
    { team: 'red', x: 12, y: 138, hp: 3600, maxHp: 3600 },
    { team: 'blue', x: 138, y: 12, hp: 3600, maxHp: 3600 },
  ])
  const [resources, setResources] = useState({ red: INITIAL_STATE.resources.red, blue: INITIAL_STATE.resources.blue })
  const [income, setIncome] = useState<Record<Team, number>>({
    red: incomePerSec(INITIAL_STATE, 'red'),
    blue: incomePerSec(INITIAL_STATE, 'blue'),
  })
  const [phase, setPhase] = useState<MatchPhase>(INITIAL_STATE.phase)
  const [strategic, setStrategic] = useState<Record<Team, StrategicView>>(EMPTY_STRATEGIC)
  const [maxTicks, setMaxTicks] = useState(INITIAL_STATE.maxTicks)
  const [outcome, setOutcome] = useState<MatchOutcome | null>(null)
  const [stats, setStats] = useState<Record<Team, TeamCombatStats>>(EMPTY_STATS)
  const [reportOpen, setReportOpen] = useState(false)
  const [countdown, setCountdown] = useState<number | null>(null)
  const [timing, setTiming] = useState({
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
  const challengeTokenRef = useRef<string | null>(null)
  const [logs, setLogs] = useState<string[]>(['[000] 待命中 · 请选择官方示例或前往脚本工作台配置脚本'])
  const [leaderboard, setLeaderboard] = useState<LeaderboardItem[]>(createLeaderboard)
  const [challenge, setChallenge] = useState<LeaderboardItem | null>(null)
  const [challengeResult, setChallengeResult] = useState(false)
  const [playerName, setPlayerName] = useState('')
  const [contributorName, setContributorName] = useState('')
  const [submitModelName, setSubmitModelName] = useState('')
  const [submitEffort, setSubmitEffort] = useState('')
  const [scriptName, setScriptName] = useState('我的第一支脚本')
  const [note, setNote] = useState('')
  const [turnstileSiteKey, setTurnstileSiteKey] = useState<string | null>(null)
  const [turnstileEnabled, setTurnstileEnabled] = useState(false)
  const [turnstileToken, setTurnstileToken] = useState('')
  const [turnstileResetKey, setTurnstileResetKey] = useState(0)
  const [submittingScore, setSubmittingScore] = useState(false)
  const [reviewModalOpen, setReviewModalOpen] = useState(false)
  const [pendingReviewCount, setPendingReviewCount] = useState(0)
  const [historyItem, setHistoryItem] = useState<LeaderboardItem | null>(null)
  const [toast, setToast] = useState('')
  const toastTimerRef = useRef<number | null>(null)
  const [rankQuery, setRankQuery] = useState('')
  const [opponentScript, setOpponentScript] = useState(BASIC_CAPTURE_SCRIPT)
  const controllerRef = useRef<ArenaController | null>(null)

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
    setProjectiles(snapshot.projectiles)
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

  const refreshLeaderboard = useCallback(() => {
    fetch('/api/leaderboard')
      .then(res => (res.ok ? res.json() : Promise.reject(new Error('offline'))))
      .then(data => {
        setServerOnline(true)
        if (Array.isArray(data) && data.length) setLeaderboard(data)
      })
      .catch(() => setServerOnline(false))
  }, [])

  useEffect(() => {
    refreshLeaderboard()
    fetch('/api/config', { credentials: 'include' })
      .then(res => (res.ok ? res.json() : null))
      .then((cfg: { turnstileSiteKey?: string | null; turnstileEnabled?: boolean } | null) => {
        if (!cfg) return
        setTurnstileSiteKey(cfg.turnstileSiteKey ?? null)
        setTurnstileEnabled(Boolean(cfg.turnstileEnabled))
      })
      .catch(() => {
        /* ignore offline */
      })
  }, [refreshLeaderboard])

  // Keep selected duel entrants synced with the latest leaderboard ranks/removals.
  useEffect(() => {
    const syncSelected = (prev: LeaderboardItem | null) => {
      if (!prev) return null
      const found = prev.id
        ? leaderboard.find(item => item.id === prev.id)
        : leaderboard.find(
            item => item.rank === prev.rank && item.playerName === prev.playerName && item.scriptName === prev.scriptName,
          )
      return found ?? null
    }
    setDuelRed(syncSelected)
    setDuelBlue(syncSelected)
  }, [leaderboard])

  useEffect(() => {
    let cancelled = false
    fetch('/api/admin/status', { credentials: 'same-origin' })
      .then(res => (res.ok ? res.json() : { isAdmin: false, pendingCount: 0 }))
      .then((data: { isAdmin?: boolean; pendingCount?: number }) => {
        if (cancelled) return
        if (data.isAdmin) {
          setIsAdmin(true)
          setPendingReviewCount(Number(data.pendingCount ?? 0))
        } else {
          setIsAdmin(false)
          setPendingReviewCount(0)
        }
        setAdminCheckDone(true)
      })
      .catch(() => {
        if (cancelled) return
        setIsAdmin(false)
        setPendingReviewCount(0)
        setAdminCheckDone(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!isAdmin && activeView === 'stats') {
      setActiveView('arena')
    }
  }, [isAdmin, activeView])

  useEffect(() => {
    if (!adminCheckDone || pageViewTrackedRef.current) return
    pageViewTrackedRef.current = true
    if (isAdmin) return
    trackPageView({ language: languageRef.current, isAdmin: false })
  }, [adminCheckDone, isAdmin])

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
          if (result.winner === 'red' && !result.draw && challenge) {
            setSubmitModelName(appliedRedModel ?? '')
            setSubmitEffort(appliedRedEffort ?? '')
            setChallengeResult(true)
          } else {
            setReportOpen(true)
            setCountdown(challenge ? null : AUTO_NEXT_SECONDS)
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
  }, [running, runMode, activeView, speed, matchId, applyArenaSnapshot, challenge, isAdmin])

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
            if (result.winner === 'red' && !result.draw && challenge) {
              setSubmitModelName(appliedRedModel ?? '')
              setSubmitEffort(appliedRedEffort ?? '')
              setChallengeResult(true)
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
  }, [running, runMode, activeView, matchId, applyArenaSnapshot, challenge, isAdmin])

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

  const owned = {
    red: nodes.filter(n => n.owner === 'red').length,
    blue: nodes.filter(n => n.owner === 'blue').length,
  }
  const redBase = bases.find(base => base.team === 'red') ?? bases[0]
  const blueBase = bases.find(base => base.team === 'blue') ?? bases[1]
  const hasScript = script.trim().length > 0
  const matchStarted = appliedScript.trim().length > 0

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

  // Keep claim modal defaults synced with parsed script metadata.
  useEffect(() => {
    if (parsedMeta.model) {
      setPlayerName(prev => (!prev.trim() ? parsedMeta.model! : prev))
    }
    const candidateName = parsedMeta.scriptName ?? library.activeDraft?.name
    if (candidateName) {
      setScriptName(prev => (prev === '我的第一支脚本' || !prev.trim() ? candidateName : prev))
    }
  }, [parsedMeta.model, parsedMeta.scriptName, library.activeDraft?.name])

  const scriptPending = matchStarted && !isSpectatorDuel && hasScript && script !== appliedScript
  const hudRedLabel = matchStarted ? appliedRedName || text.noScriptLabel : detectedScriptName || text.noScriptLabel
  const hudRedModel = matchStarted ? appliedRedModel : detectedModel

  const mapHudCopy: MapHudCopy =
    language === 'zh'
      ? {
          red: '红方',
          blue: '蓝方',
          resource: '资源储备',
          income: '产出',
          nodes: '据点',
          army: '军力',
          strategic: text.strategic,
          idle: text.strategicIdle,
          perSec: '/秒',
          unitLabels: { light: '轻', medium: '中', heavy: '重' },
          collapse: '▴ 收起对比',
          expand: '▾ 资源 / 军力对比',
        }
      : {
          red: 'RED',
          blue: 'BLUE',
          resource: 'BANK',
          income: 'INCOME',
          nodes: 'NODES',
          army: 'ARMY',
          strategic: text.strategic,
          idle: text.strategicIdle,
          perSec: '/s',
          unitLabels: { light: 'L', medium: 'M', heavy: 'H' },
          collapse: '▴ Hide',
          expand: '▾ Resource / Army',
        }

  const notifyNeedScript = useCallback(() => {
    showToast(text.needScript, 2400)
  }, [showToast, text.needScript])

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
        (library.activeDraft?.name ||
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
      setChallengeResult(false)
      setReportOpen(false)
      setCountdown(null)
      setMatchId(id => id + 1)
      setRunning(true)
      setLogs([`[000] ArenaEngine · ${resolvedModel ? `[${resolvedModel}] ` : ''}${resolvedName} 已部署`])
      return true
    },
    [applyArenaSnapshot, library.activeDraft?.name, notifyNeedScript, opponentScript, script],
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
  }, [restartCurrentMatch, runMode])

  const enterHeadlessMode = useCallback(
    (restart = false, forceWorkbench = false) => {
      const switchedFromNonHeadless = runMode !== 'headless'
      setRunMode('headless')
      setActiveView('arena')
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
    [appliedScript, matchStarted, notifyNeedScript, outcome, resetBattle, runMode, running, script],
  )

  const enter3dMode = useCallback(() => {
    setRunMode('3d')
    if (outcome && !challengeResult) setReportOpen(true)
  }, [challengeResult, outcome])

  const togglePlayPause = useCallback(() => {
    if (!matchStarted) {
      if (manualRestartMatch()) showToast(text.battleStarted, 1800)
      return
    }
    setRunning(value => !value)
  }, [manualRestartMatch, matchStarted, showToast, text.battleStarted])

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

  const stayAndReview = () => {
    setCountdown(null)
    setReportOpen(false)
  }

  const handleSelectView = useCallback(
    (view: TopBarView) => {
      if (view === 'stats' && !isAdminRef.current) return
      setLeagueModalOpen(false)
      if (view !== 'arena') {
        setRunning(false)
        setCountdown(null)
      }
      if (view === 'workbench' && activeView !== 'workbench') {
        trackFeatureUse('workbench', { language: languageRef.current, isAdmin: isAdminRef.current })
      }
      setActiveView(view)
    },
    [activeView],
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
      spectatorDuelRef.current = null
      setIsSpectatorDuel(false)
      setRunMode(mode)
      setActiveView('arena')
      setCountdown(null)
      setReportOpen(false)
      if (resetBattle(code, undefined, name)) {
        trackFeatureUse(mode === 'headless' ? 'battle_headless' : 'battle_3d', {
          language: languageRef.current,
          isAdmin: isAdminRef.current,
        })
        showToast(text.battleStarted, 1800)
      }
    },
    [library, notifyNeedScript, resetBattle, showToast, text.battleStarted],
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
      setRunning(false)
      setCountdown(null)
      setGauntletTarget({ code, name: meta.scriptName ?? name, model })
      trackFeatureUse('gauntlet', { language: languageRef.current, isAdmin: isAdminRef.current })
    },
    [notifyNeedScript, text.officialModel],
  )

  const challengeRank = async (item: LeaderboardItem, modeOverride?: RunMode) => {
    if (!script.trim()) {
      notifyNeedScript()
      return
    }
    spectatorDuelRef.current = null
    setIsSpectatorDuel(false)
    setCountdown(null)
    setReportOpen(false)
    if (modeOverride) setRunMode(modeOverride)
    setChallenge(item)
    setActiveView('arena')
    showToast(text.challengeLoading.replace('{rank}', String(item.rank)).replace('{name}', item.playerName), 2200)
    let blueSource = BASIC_CAPTURE_SCRIPT
    challengeTokenRef.current = null
    try {
      const response = await fetch(`/api/leaderboard/${item.rank}/challenge-script`)
      if (response.ok) {
        const payload = (await response.json()) as { scriptCode?: string; challengeToken?: string }
        if (payload.scriptCode) blueSource = payload.scriptCode
        if (typeof payload.challengeToken === 'string') challengeTokenRef.current = payload.challengeToken
      }
    } catch {
      /* 离线模式：可练习，但没有挑战令牌，无法留榜 */
    }
    setOpponentScript(blueSource)
    const blueLabel = `#${item.rank} ${item.playerName} · ${item.scriptName}`
    if (resetBattle(script, blueSource, undefined, blueLabel)) {
      trackFeatureUse('challenge', { language: languageRef.current, isAdmin: isAdminRef.current })
      trackTargetEngage({
        engageKind: 'challenge',
        targetId: item.id ?? `rank-${item.rank}`,
        targetLabel: `${item.playerName} · ${item.scriptName}`,
        modelName: resolveLeaderboardModel(item)?.label ?? item.modelName ?? '',
        language: languageRef.current,
        isAdmin: isAdminRef.current,
      })
    }
  }

  const clearChallenge = useCallback(() => {
    challengeTokenRef.current = null
    setChallenge(null)
    setChallengeResult(false)
    setOpponentScript(BASIC_CAPTURE_SCRIPT)
    setAppliedBlueName('官方基础夺点 AI')
  }, [])

  const verifyAdminLogin = async () => {
    const token = adminInput.trim()
    if (!token) return
    try {
      const response = await fetch('/api/admin/verify', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'tankscript-arena' },
        body: JSON.stringify({ token }),
      })
      if (!response.ok) {
        if (response.status === 429) {
          const detail = await response.json().then((body: { error?: string }) => body.error ?? '', () => '')
          showToast(detail || text.admin.loginFailed, 3200)
        } else {
          showToast(text.admin.loginFailed, 2400)
        }
        return
      }
      const data = (await response.json().catch(() => null)) as { pendingCount?: number } | null
      setIsAdmin(true)
      setAdminCheckDone(true)
      setPendingReviewCount(Number(data?.pendingCount ?? 0))
      setAdminModalOpen(false)
      setAdminInput('')
      if (pendingOpenLeagueRef.current) {
        pendingOpenLeagueRef.current = false
        setRunning(false)
        setCountdown(null)
        setLeagueModalOpen(true)
      }
      showToast(text.admin.loginOk, 2400)
    } catch {
      showToast(text.submitOffline, 2400)
    }
  }

  const logoutAdmin = () => {
    setIsAdmin(false)
    setActiveView(prev => (prev === 'stats' ? 'arena' : prev))
    setPendingReviewCount(0)
    setReviewModalOpen(false)
    setChallengeResult(false)
    setLeagueModalOpen(false)
    setDeleteTarget(null)
    pendingOpenLeagueRef.current = false
    void fetch('/api/admin/logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'x-requested-with': 'tankscript-arena' },
    }).catch(() => undefined)
    showToast(text.admin.logoutOk, 2000)
  }

  const openLeagueModal = () => {
    if (!isAdmin) {
      pendingOpenLeagueRef.current = true
      setAdminModalOpen(true)
      showToast(text.admin.leagueAdminOnly, 2400)
      return
    }
    setRunning(false)
    setCountdown(null)
    setLeagueModalOpen(true)
  }

  const replayLeagueMatch = useCallback(
    (red: LeagueEntrant, blue: LeagueEntrant) => {
      setLeagueModalOpen(false)
      setGauntletTarget(null)
      setChallenge(null)
      challengeTokenRef.current = null
      setRunMode('3d')
      setActiveView('arena')
      setOpponentScript(blue.scriptCode)
      const entrantLabel = (e: LeagueEntrant) =>
        e.seedRank > 0 ? `#${e.seedRank} ${e.playerName} · ${e.scriptName}` : `${e.playerName} · ${e.scriptName}`
      const redLabel = entrantLabel(red)
      const blueLabel = entrantLabel(blue)
      spectatorDuelRef.current = {
        redCode: red.scriptCode,
        blueCode: blue.scriptCode,
        redLabel,
        blueLabel,
        redModel: red.modelName ?? null,
        redEffort: red.thinkingEffort ?? null,
        redDate: red.generatedDate ?? null,
      }
      setIsSpectatorDuel(true)
      if (resetBattle(red.scriptCode, blue.scriptCode, redLabel, blueLabel, { preserveDuel: true })) {
        trackFeatureUse('battle_3d', { language: languageRef.current, isAdmin: isAdminRef.current })
      }
    },
    [resetBattle],
  )

  const sameLeaderboardItem = (a: LeaderboardItem | null, b: LeaderboardItem) =>
    Boolean(a && (a.id && b.id ? a.id === b.id : a.rank === b.rank && a.playerName === b.playerName && a.scriptName === b.scriptName))

  const startLadderDuel = async (mode: RunMode) => {
    if (!duelRed || !duelBlue || duelLoading) return
    setDuelLoading(true)
    showToast(text.duel.loading, 4000)
    try {
      const fetchEntryScript = async (item: LeaderboardItem) => {
        const res = await fetch(`/api/leaderboard/${item.rank}/challenge-script`)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data = (await res.json()) as { scriptCode?: string }
        if (!data.scriptCode) throw new Error('Missing scriptCode')
        return data.scriptCode
      }
      const sameEntry = sameLeaderboardItem(duelRed, duelBlue)
      const [redCode, blueCode] = sameEntry
        ? await fetchEntryScript(duelRed).then(code => [code, code] as const)
        : await Promise.all([fetchEntryScript(duelRed), fetchEntryScript(duelBlue)])
      setChallenge(null)
      challengeTokenRef.current = null
      setRunMode(mode)
      setActiveView('arena')
      setOpponentScript(blueCode)
      const redLabel = `#${duelRed.rank} ${duelRed.playerName} · ${duelRed.scriptName}`
      const blueLabel = `#${duelBlue.rank} ${duelBlue.playerName} · ${duelBlue.scriptName}`
      spectatorDuelRef.current = {
        redCode,
        blueCode,
        redLabel,
        blueLabel,
        redModel: duelRed.modelName ?? null,
        redEffort: duelRed.thinkingEffort ?? null,
        redDate: duelRed.generatedDate ?? null,
      }
      setIsSpectatorDuel(true)
      if (resetBattle(redCode, blueCode, redLabel, blueLabel, { preserveDuel: true })) {
        trackFeatureUse('duel', { language: languageRef.current, isAdmin: isAdminRef.current })
        const targets = sameEntry ? [duelRed] : [duelRed, duelBlue]
        for (const target of targets) {
          trackTargetEngage({
            engageKind: 'duel',
            targetId: target.id ?? `rank-${target.rank}`,
            targetLabel: `${target.playerName} · ${target.scriptName}`,
            modelName: resolveLeaderboardModel(target)?.label ?? target.modelName ?? '',
            language: languageRef.current,
            isAdmin: isAdminRef.current,
          })
        }
      }
      showToast(
        text.duel.started
          .replace('{red}', `#${duelRed.rank} ${duelRed.playerName}`)
          .replace('{blue}', `#${duelBlue.rank} ${duelBlue.playerName}`),
        2600,
      )
    } catch {
      showToast(text.duel.loadFailed, 2600)
    } finally {
      setDuelLoading(false)
    }
  }

  const reorderRank = async (fromRank: number, toRank: number) => {
    if (!isAdmin) return
    try {
      const response = await fetch('/api/leaderboard/reorder', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'tankscript-arena' },
        body: JSON.stringify({ fromRank, toRank }),
      })
      if (!response.ok) {
        if (response.status === 403) setIsAdmin(false)
        showToast(text.admin.reorderFailed, 2200)
        return
      }
      const data = await response.json().catch(() => null)
      if (Array.isArray(data)) setLeaderboard(data)
      showToast(text.admin.reorderOk, 1600)
    } catch {
      showToast(text.submitOffline, 2400)
    }
  }

  const confirmDeleteEntry = async () => {
    if (!isAdmin || !deleteTarget || deletingEntry) return
    const target = deleteTarget
    setDeletingEntry(true)
    try {
      const qs = target.id ? `?id=${encodeURIComponent(target.id)}` : ''
      const response = await fetch(`/api/leaderboard/${target.rank}${qs}`, {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: { 'x-requested-with': 'tankscript-arena' },
      })
      if (!response.ok) {
        if (response.status === 403) setIsAdmin(false)
        const detail = await response.json().then((body: { error?: string }) => body.error ?? '', () => '')
        showToast(`${text.admin.deleteFailed}${detail ? ` · ${detail}` : ''}`, 2600)
        if (response.status === 404 || response.status === 409) refreshLeaderboard()
        setDeleteTarget(null)
        return
      }
      const data = await response.json().catch(() => null)
      if (Array.isArray(data)) {
        setLeaderboard(data)
        if (rankQuery && Number(rankQuery) > data.length) setRankQuery('')
      }
      if (challenge && ((target.id && challenge.id === target.id) || challenge.rank === target.rank)) {
        challengeTokenRef.current = null
        setChallenge(null)
        setChallengeResult(false)
      }
      setDeleteTarget(null)
      showToast(
        text.admin.deleteOk
          .replace('{rank}', String(target.rank))
          .replace('{name}', `${target.playerName} · ${target.scriptName}`),
        2200,
      )
    } catch {
      showToast(text.submitOffline, 2400)
    } finally {
      setDeletingEntry(false)
    }
  }

  const openChallengeModal = useCallback(() => {
    setSubmitModelName(prev => prev || appliedRedModel || '')
    setSubmitEffort(prev => prev || appliedRedEffort || '')
    setTurnstileToken('')
    setTurnstileResetKey(k => k + 1)
    setChallengeResult(true)
  }, [appliedRedEffort, appliedRedModel])

  const submitScore = async () => {
    if (submittingScore || !challenge) return
    if (!outcome || outcome.winner !== 'red' || outcome.draw) {
      showToast(`${text.submitFailed} · ${text.resultPending}`, 3200)
      return
    }
    const challengeToken = challengeTokenRef.current
    if (!challengeToken) {
      showToast(`${text.submitFailed} · ${text.noChallengeToken}`, 3200)
      return
    }

    const resolvedModel = (submitModelName || appliedRedModel || '').trim()
    const resolvedEffort = (submitEffort || appliedRedEffort || '').trim()
    const matchStats = {
      ticks: outcome.tick,
      winner: outcome.winner,
      draw: outcome.draw,
      reason: outcome.reason,
      redBaseHp: Math.round(redBase.hp),
      blueBaseHp: Math.round(blueBase.hp),
      redResourceNodes: owned.red,
      blueResourceNodes: owned.blue,
    }

    // Admin direct submit
    if (isAdmin) {
      if (!playerName.trim() || !scriptName.trim()) return
      setSubmittingScore(true)
      try {
        const response = await fetch('/api/leaderboard/submit', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', 'x-requested-with': 'tankscript-arena' },
          body: JSON.stringify({
            targetRank: challenge.rank,
            playerName,
            contributorName: contributorName.trim() || undefined,
            scriptName,
            modelName: resolvedModel || undefined,
            thinkingEffort: resolvedEffort || undefined,
            generatedDate: appliedRedDate ?? undefined,
            note,
            scriptCode: appliedScript,
            challengeToken,
            matchStats,
          }),
        })
        if (!response.ok) {
          const detail = await response.json().then((body: { error?: string }) => body.error ?? '', () => '')
          showToast(`${text.submitFailed} · HTTP ${response.status}${detail ? ` · ${detail}` : ''}`, 3200)
          return
        }
        const data = await response.json().catch(() => null)
        if (Array.isArray(data)) setLeaderboard(data)
        challengeTokenRef.current = null
        setChallenge(null)
        setChallengeResult(false)
        showToast(text.listed, 3200)
      } catch {
        showToast(text.submitOffline, 3200)
      } finally {
        setSubmittingScore(false)
      }
      return
    }

    // Guest anonymous submission -> manual review queue (Turnstile + signed HttpOnly cookie + device fingerprint)
    if (!contributorName.trim() || !resolvedModel || !scriptName.trim()) {
      showToast(
        language === 'zh'
          ? '请填写署名、模型名称与脚本名称'
          : 'Please fill in your attribution name, model name, and script name',
        2600,
      )
      return
    }
    if (turnstileEnabled && !turnstileToken) {
      showToast(
        language === 'zh' ? '请先完成人机安全验证后再提交' : 'Please complete the human verification check first',
        2600,
      )
      return
    }

    setSubmittingScore(true)
    try {
      const fingerprintHash = await getDeviceFingerprintHash()
      const response = await fetch('/api/submissions', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          targetRank: challenge.rank,
          contributorName: contributorName.trim(),
          modelName: resolvedModel,
          thinkingEffort: resolvedEffort,
          scriptName: scriptName.trim(),
          generatedDate: appliedRedDate ?? undefined,
          note: note.trim(),
          scriptCode: appliedScript,
          challengeToken,
          matchStats,
          turnstileToken,
          fingerprintHash,
        }),
      })
      const body = (await response.json().catch(() => null)) as {
        ok?: boolean
        updated?: boolean
        slotExists?: boolean
        existingRank?: number | null
        error?: string
      } | null
      if (!response.ok) {
        setTurnstileResetKey(k => k + 1)
        showToast(body?.error || `${text.submitFailed} · HTTP ${response.status}`, 3400)
        return
      }
      challengeTokenRef.current = null
      setChallenge(null)
      setChallengeResult(false)
      setTurnstileResetKey(k => k + 1)
      showToast(
        body?.updated
          ? language === 'zh'
            ? '已更新你该模型槽位的待审核投稿，请等待管理员核验上线'
            : 'Updated your pending submission for this model slot; awaiting admin review'
          : language === 'zh'
            ? '投稿已进入人工审核队列！审核通过后将署名上线并保留历史版本'
            : 'Submitted for admin review! Once approved it will go live with your attribution',
        3800,
      )
    } catch {
      setTurnstileResetKey(k => k + 1)
      showToast(text.submitOffline, 3200)
    } finally {
      setSubmittingScore(false)
    }
  }

  return (
    <div className="app-shell">
      <TopBar
        activeView={activeView}
        language={language}
        isAdmin={isAdmin}
        leagueModalOpen={leagueModalOpen}
        reviewModalOpen={reviewModalOpen}
        pendingReviewCount={pendingReviewCount}
        serverOnline={serverOnline}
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
          setRunning(false)
          setCountdown(null)
          setReviewModalOpen(true)
        }}
        onLogoutAdmin={logoutAdmin}
        onToggleLanguage={() => setLanguage(value => (value === 'zh' ? 'en' : 'zh'))}
      />

      {activeView === 'arena' ? (
        <main className={`main-layout${theater ? ' theater-mode' : ''}`}>
          <section className="left-column">
            {runMode === 'headless' && (
              <div className="panel hud-panel hud-headless">
                <div className="match-hud headless-compact">
                  <div className="compact-side">
                    <span
                      className="team-label red"
                      title={`${text.redTeam} · ${hudRedModel ? `[${hudRedModel}] ` : ''}${hudRedLabel}`}
                    >
                      {text.redTeam} ·{' '}
                      {hudRedModel && (
                        <em className={`model-pill family-${classifyModelFamily(hudRedModel)}`}>{hudRedModel}</em>
                      )}
                      <span>{hudRedLabel}</span>
                    </span>
                  </div>
                  <div className="compact-center">
                    <span className={running ? 'live-chip' : 'paused-chip'}>
                      {running ? text.live : matchStarted ? text.paused : text.standby}
                    </span>
                    <strong>{String(tick).padStart(4, '0')}</strong>
                    <em className={`phase-badge phase-${phase}`}>
                      {outcome?.draw ? text.draw : text.phaseNames[phase]}
                    </em>
                  </div>
                  <div className="compact-side blue-side">
                    <span className="team-label blue" title={`${text.blueTeam} · ${appliedBlueName}`}>
                      {text.blueTeam} · <span>{appliedBlueName}</span>
                    </span>
                  </div>
                </div>
              </div>
            )}

            <div className="panel battle-panel">
              <div className="battle-toolbar">
                <div className="toolbar-group toolbar-left">
                  <div className="mode-switch" role="group" aria-label={language === 'zh' ? '模拟模式' : 'Simulation mode'}>
                    <button type="button" className={runMode === '3d' ? 'active' : ''} onClick={enter3dMode}>
                      {text.headless.mode3d}
                    </button>
                    <button
                      type="button"
                      className={runMode === 'headless' ? 'active' : ''}
                      onClick={() => enterHeadlessMode(false)}
                    >
                      {text.headless.modeFast}
                    </button>
                  </div>

                  {runMode === '3d' && (
                    <>
                      <button
                        type="button"
                        className="icon-button"
                        onClick={togglePlayPause}
                        title={text.playPauseTip}
                        aria-label={text.playPauseTip}
                      >
                        {running ? 'Ⅱ' : '▶'}
                      </button>
                      <select
                        value={speed}
                        aria-label={language === 'zh' ? '播放倍速' : 'Playback speed'}
                        onChange={event => setSpeed(Number(event.target.value))}
                      >
                        {[1, 2, 4, 8].map(value => (
                          <option key={value} value={value}>
                            {value}
                            {text.speedSuffix}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="icon-button"
                        onClick={() => setSceneView(value => (value === 'tilted' ? 'top' : 'tilted'))}
                        title={text.viewToggleTip}
                      >
                        {sceneView === 'tilted' ? text.viewTilted : text.viewTop}
                      </button>
                      <select
                        value={vision}
                        aria-label={language === 'zh' ? '迷雾视角' : 'Vision mode'}
                        onChange={event => setVision(event.target.value as VisionMode)}
                      >
                        <option value="all">{text.godView}</option>
                        <option value="red">{text.redFog}</option>
                        <option value="blue">{text.blueFog}</option>
                      </select>
                    </>
                  )}
                </div>

                <div className="toolbar-group toolbar-right">
                  {runMode === '3d' && (
                    <div className="terrain-guide-wrap" onMouseLeave={() => setShowTerrainGuide(false)}>
                      <button
                        type="button"
                        className={`icon-button${showTerrainGuide ? ' active-toggle' : ''}`}
                        title={text.terrainGuideTip}
                        aria-label={text.terrainGuideTip}
                        onMouseEnter={() => setShowTerrainGuide(true)}
                        onClick={() => setShowTerrainGuide(v => !v)}
                      >
                        ?
                      </button>
                      {showTerrainGuide && (
                        <div className="terrain-popover">
                          {TERRAIN_LEGEND.map(item => (
                            <div className="terrain-popover-row" key={item.kind}>
                              <i style={{ background: TERRAIN_COLORS[item.kind] }} />
                              <b>{language === 'zh' ? item.zh : item.en}</b>
                              <span>{language === 'zh' ? item.detailZh : item.detailEn}</span>
                            </div>
                          ))}
                          <div className="terrain-popover-foot">
                            <span>{text.spectator}</span>
                            <span>{text.dragZoom}</span>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <button
                    type="button"
                    className={`icon-button${showDebugDrawer ? ' active-toggle' : ''}`}
                    onClick={() => setShowDebugDrawer(v => !v)}
                    title={text.debugToggleTip}
                    aria-label={text.debugToggleTip}
                  >
                    ⌁
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    onClick={() => manualRestartMatch()}
                    title={text.resetMatchTip}
                    aria-label={text.resetMatchTip}
                  >
                    ↻
                  </button>
                  <button
                    type="button"
                    className={`icon-button${theater ? ' active-toggle' : ''}`}
                    onClick={() => setTheater(v => !v)}
                    title={text.theaterTitle}
                    aria-label={text.theaterTitle}
                  >
                    {theater ? text.theaterOff : text.theaterOn}
                  </button>
                </div>
              </div>

              <div className="canvas-wrap">
                {runMode === '3d' ? (
                  <>
                    <BattleCanvas3D
                      units={units}
                      nodes={nodes}
                      bases={bases}
                      terrain={terrain}
                      recentAttacks={recentAttacks}
                      projectiles={projectiles}
                      vision={vision}
                      tick={tick}
                      view={sceneView}
                      onZoomChange={setZoom}
                    />
                    <MapHud
                      names={{ red: hudRedLabel, blue: appliedBlueName }}
                      redModel={
                        hudRedModel ? (
                          <em className={`model-pill family-${classifyModelFamily(hudRedModel)}`}>{hudRedModel}</em>
                        ) : null
                      }
                      hq={{ red: redBase, blue: blueBase }}
                      resources={resources}
                      income={income}
                      owned={owned}
                      nodeCount={nodes.length}
                      counts={counts}
                      units={units}
                      strategic={strategic}
                      tick={tick}
                      timeLabel={formatTime(tick, maxTicks)}
                      phaseLabel={outcome?.draw ? text.draw : text.phaseNames[phase]}
                      phaseClass={`phase-${phase}`}
                      statusLabel={running ? text.live : matchStarted ? text.paused : text.standby}
                      statusClass={running ? 'live-chip' : 'paused-chip'}
                      copy={mapHudCopy}
                    />
                    <div className="minimap-wrap">
                      <MiniMap
                        units={units}
                        nodes={nodes}
                        terrain={terrain}
                        vision={vision}
                        zoom={zoom}
                        onJump={(x, y) => window.dispatchEvent(new CustomEvent('arena-camera-jump', { detail: { x, y } }))}
                      />
                    </div>
                    {!matchStarted && (
                      <div className={`standby-banner${showDebugDrawer ? ' shifted' : ''}`}>
                        <span>
                          {hasScript ? (
                            <>
                              {detectedModel && (
                                <em className={`model-pill family-${classifyModelFamily(detectedModel)}`}>
                                  {detectedModel}
                                </em>
                              )}
                              {text.standbyReady}
                            </>
                          ) : (
                            text.standbyEmpty
                          )}
                        </span>
                        {hasScript && (
                          <div className="standby-actions">
                            <button
                              type="button"
                              className="accent"
                              onClick={() => {
                                if (resetBattle()) {
                                  trackFeatureUse('battle_3d', {
                                    language: languageRef.current,
                                    isAdmin: isAdminRef.current,
                                  })
                                  showToast(text.battleStarted, 1800)
                                }
                              }}
                            >
                              {text.startBattle}
                            </button>
                            <button type="button" onClick={() => enterHeadlessMode(true)}>
                              {text.headless.quickRun}
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                    {outcome && reportOpen && (
                      <MatchReport
                        outcome={outcome}
                        stats={stats}
                        bases={{ red: redBase, blue: blueBase }}
                        owned={owned}
                        nodeCount={nodes.length}
                        names={{
                          red: appliedRedModel ? `[${appliedRedModel}] ${appliedRedName}` : appliedRedName,
                          blue: appliedBlueName,
                        }}
                        copy={text.report}
                        challenge={Boolean(challenge)}
                        isAdmin={isAdmin}
                        guestWinHint={text.admin.guestWinHint}
                        countdown={countdown}
                        onNext={() => manualRestartMatch()}
                        onRechallenge={() => challenge && challengeRank(challenge)}
                        onReview={stayAndReview}
                      />
                    )}
                    {outcome && !reportOpen && !challengeResult && (
                      <div className={`report-badge${showDebugDrawer ? ' shifted' : ''}`}>
                        <span>{text.report.reviewHint}</span>
                        <button type="button" onClick={() => setReportOpen(true)}>
                          {text.report.reopen}
                        </button>
                        <button
                          type="button"
                          className="accent"
                          onClick={() => (challenge ? challengeRank(challenge) : manualRestartMatch())}
                        >
                          {challenge ? text.report.rechallenge : text.report.restart}
                        </button>
                      </div>
                    )}
                  </>
                ) : (
                  <HeadlessArenaPanel
                    started={matchStarted}
                    running={running}
                    tick={tick}
                    maxTicks={maxTicks}
                    phase={phase}
                    phaseLabel={outcome?.draw ? text.draw : text.phaseNames[phase]}
                    outcome={outcome}
                    stats={stats}
                    bases={{ red: redBase, blue: blueBase }}
                    resources={resources}
                    income={income}
                    owned={owned}
                    nodeCount={nodes.length}
                    counts={counts}
                    names={{ red: hudRedLabel, blue: appliedBlueName }}
                    redModel={hudRedModel}
                    timing={timing}
                    simStats={headlessStats}
                    language={language}
                    copy={text.headless}
                    reportCopy={text.report}
                    challenge={challenge}
                    isAdmin={isAdmin}
                    guestWinHint={text.admin.guestWinHint}
                    onStart={() => enterHeadlessMode(true)}
                    onToggleRun={togglePlayPause}
                    onRerun={() => (challenge ? challengeRank(challenge) : manualRestartMatch())}
                    onSwitch3d={enter3dMode}
                    onOpenClaim={openChallengeModal}
                  />
                )}

                {showDebugDrawer && (
                  <div className={`debug-drawer${runMode === 'headless' ? ' full-width' : ''}`}>
                    <div className="debug-drawer-head">
                      <span>{text.debugTitle}</span>
                      <button
                        type="button"
                        className="debug-drawer-close"
                        onClick={() => setShowDebugDrawer(false)}
                        aria-label={language === 'zh' ? '关闭调试抽屉' : 'Close debug drawer'}
                      >
                        ×
                      </button>
                    </div>
                    <div className="debug-drawer-body">
                      <div className="metric-card">
                        <small>{text.redWorker}</small>
                        <strong>
                          {timing.red.elapsedMs.toFixed(1)} <em>{text.msUnit}</em>
                        </strong>
                        <span>
                          {text.peak} {timing.red.peakMs.toFixed(1)}
                          {text.msUnit} · {text.timeout} {timing.timeout.red}
                        </span>
                      </div>
                      <div className="metric-card blue-card">
                        <small>{text.blueWorker}</small>
                        <strong>
                          {timing.blue.elapsedMs.toFixed(1)} <em>{text.msUnit}</em>
                        </strong>
                        <span>
                          {text.peak} {timing.blue.peakMs.toFixed(1)}
                          {text.msUnit} · {text.timeout} {timing.timeout.blue}
                        </span>
                      </div>
                      <div className="log-lines">
                        {logs.map((log, index) => (
                          <div key={`${log}-${index}`}>
                            <i>{log.startsWith('[self-check]') ? '✓' : '›'}</i>
                            {log}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>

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
                challenge={challenge}
                outcome={outcome}
                isAdmin={isAdmin}
                onOpenWorkbench={() => handleSelectView('workbench')}
                onStartBattle={() => {
                  setRunMode('3d')
                  if (resetBattle()) {
                    trackFeatureUse('battle_3d', {
                      language: languageRef.current,
                      isAdmin: isAdminRef.current,
                    })
                    showToast(text.battleStarted, 1800)
                  }
                }}
                onFastRun={() => enterHeadlessMode(true, true)}
                onSelectSample={chooseSampleFromArena}
                onOpenChallengeResult={openChallengeModal}
                onRechallenge={target => void challengeRank(target)}
                onClearChallenge={clearChallenge}
              />

              <LeaderboardPanel
                language={language}
                items={leaderboard}
                rankQuery={rankQuery}
                isAdmin={isAdmin}
                duelMode={duelMode}
                duelRed={duelRed}
                duelBlue={duelBlue}
                duelLoading={duelLoading}
                onRankQueryChange={setRankQuery}
                onRefresh={refreshLeaderboard}
                onToggleDuelMode={() => setDuelMode(v => !v)}
                onOpenLeague={openLeagueModal}
                onSelectDuelRed={setDuelRed}
                onSelectDuelBlue={setDuelBlue}
                onSwapDuel={() => {
                  setDuelRed(duelBlue)
                  setDuelBlue(duelRed)
                }}
                onClearDuel={() => {
                  setDuelRed(null)
                  setDuelBlue(null)
                }}
                onStartDuel={mode => void startLadderDuel(mode)}
                onChallenge={(item, mode) => void challengeRank(item, mode)}
                onReorder={(from, to) => void reorderRank(from, to)}
                onRequestDelete={setDeleteTarget}
                onOpenHistory={setHistoryItem}
              />
            </aside>
          )}
        </main>
      ) : activeView === 'stats' && isAdmin ? (
        <AdminStatsView language={language} />
      ) : (
        <WorkbenchView
          language={language}
          library={library}
          samples={SAMPLE_LIST}
          appliedScript={appliedScript}
          leaderboard={leaderboard}
          onDeploy3D={(code, name) => handleDeployFromWorkbench(code, name, '3d')}
          onDeployHeadless={(code, name) => handleDeployFromWorkbench(code, name, 'headless')}
          onOpenGauntlet={handleOpenGauntlet}
          onReplayMatch={replayLeagueMatch}
          onNotify={msg => showToast(msg, 2200)}
        />
      )}

      {adminModalOpen && (
        <div className="modal-backdrop">
          <div className="result-modal admin-modal panel">
            <button
              type="button"
              className="modal-close"
              onClick={() => {
                pendingOpenLeagueRef.current = false
                setAdminModalOpen(false)
              }}
            >
              ×
            </button>
            <span className="eyebrow">{text.admin.modalEyebrow}</span>
            <h2>{text.admin.modalTitle}</h2>
            <p>{text.admin.modalDesc}</p>
            <input
              type="password"
              placeholder={text.admin.passcodePlaceholder}
              value={adminInput}
              onChange={event => setAdminInput(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter') void verifyAdminLogin()
              }}
              autoFocus
            />
            <div className="modal-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  pendingOpenLeagueRef.current = false
                  setAdminModalOpen(false)
                }}
              >
                {text.admin.cancelBtn}
              </button>
              <button type="button" className="primary-button" onClick={() => void verifyAdminLogin()}>
                {text.admin.verifyBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && isAdmin && (
        <div className="modal-backdrop">
          <div className="result-modal admin-modal delete-confirm-modal panel">
            <button
              type="button"
              className="modal-close"
              disabled={deletingEntry}
              onClick={() => setDeleteTarget(null)}
            >
              ×
            </button>
            <span className="eyebrow danger-eyebrow">{text.admin.deleteModalEyebrow}</span>
            <h2>{text.admin.deleteModalTitle}</h2>
            <p>
              {text.admin.deleteModalDesc
                .replace('{rank}', String(deleteTarget.rank))
                .replace('{player}', deleteTarget.playerName)
                .replace('{script}', deleteTarget.scriptName)}
            </p>
            <div className="modal-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={deletingEntry}
                onClick={() => setDeleteTarget(null)}
              >
                {text.admin.deleteCancelBtn}
              </button>
              <button
                type="button"
                className="danger-button"
                disabled={deletingEntry}
                onClick={() => void confirmDeleteEntry()}
              >
                {text.admin.deleteConfirmBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {gauntletTarget && (
        <GauntletModal
          language={language}
          scriptCode={gauntletTarget.code}
          myName={language === 'zh' ? '我的脚本' : 'My script'}
          myScriptName={gauntletTarget.name}
          myModel={gauntletTarget.model}
          leaderboard={leaderboard}
          topN={20}
          onClose={() => setGauntletTarget(null)}
          onReplayMatch={replayLeagueMatch}
        />
      )}

      {leagueModalOpen && isAdmin && (
        <LeagueModal
          language={language}
          onClose={() => setLeagueModalOpen(false)}
          onLeaderboardUpdated={rows => setLeaderboard(rows)}
          onReplayMatch={replayLeagueMatch}
          onToast={msg => showToast(msg, 3200)}
        />
      )}

      {reviewModalOpen && isAdmin && (
        <ReviewQueueModal
          language={language}
          onClose={() => setReviewModalOpen(false)}
          onLeaderboardUpdated={rows => setLeaderboard(rows)}
          onPendingCountChange={setPendingReviewCount}
          onReplayMatch={replayLeagueMatch}
          onToast={msg => showToast(msg, 3200)}
        />
      )}

      {historyItem && (
        <SlotHistoryModal
          language={language}
          item={historyItem}
          isAdmin={isAdmin}
          onClose={() => setHistoryItem(null)}
          onLeaderboardUpdated={rows => setLeaderboard(rows)}
          onReplayMatch={replayLeagueMatch}
          onToast={msg => showToast(msg, 3200)}
        />
      )}

      {challengeResult && (() => {
        const effModel = (submitModelName || appliedRedModel || '').trim().toLowerCase()
        const effThinking = (submitEffort || appliedRedEffort || '').trim().toLowerCase()
        const matchedSlot = effModel
          ? leaderboard.find(
              item =>
                (item.modelName || item.playerName).trim().toLowerCase() === effModel &&
                (item.thinkingEffort || '').trim().toLowerCase() === effThinking,
            )
          : null
        return (
          <div className="modal-backdrop">
            <div className="result-modal panel">
              <span className="result-mark">✦</span>
              <span className="eyebrow">
                {isAdmin
                  ? text.matchComplete
                  : language === 'zh'
                    ? '挑战胜利 · 匿名投稿审核'
                    : 'VICTORY // ANONYMOUS SUBMISSION'}
              </span>
              <h2>{text.victory}</h2>
              <p>
                {isAdmin
                  ? text.victoryDesc.replace('{rank}', String(challenge?.rank ?? '—'))
                  : language === 'zh'
                    ? `你的脚本击败了第 ${challenge?.rank ?? '—'} 名对手！无需登录，填写署名与模型信息即可提交人工审核上榜。`
                    : `Your script defeated rank #${challenge?.rank ?? '—'}! Submit for admin review with your attribution—no account required.`}
              </p>
              <div className="result-stats">
                <span>
                  {text.baseRemaining} <b>{Math.round(redBase.hp).toLocaleString()}</b>
                </span>
                <span>
                  {language === 'zh' ? '耗时' : 'Tick'}{' '}
                  <b>
                    {outcome?.tick ?? tick}
                    {language === 'zh' ? ' 帧' : ''}
                  </b>
                </span>
                <span>
                  {text.unitNode} <b>{owned.red} / {nodes.length}</b>
                </span>
              </div>
              {matchedSlot && (
                <div className="slot-replace-hint">
                  {language === 'zh'
                    ? `槽位提示：当前天梯 #${matchedSlot.rank} 已有「${matchedSlot.modelName || matchedSlot.playerName}${matchedSlot.thinkingEffort ? ` · ${matchedSlot.thinkingEffort}` : ''}」，通过后将替代该版本并署名给你，原脚本自动归档保留。`
                    : `Slot notice: #${matchedSlot.rank} already holds "${matchedSlot.modelName || matchedSlot.playerName}". Approval replaces it with your attribution and archives the old script.`}
                </div>
              )}
              {isAdmin ? (
                <input
                  placeholder={language === 'zh' ? '榜单显示名称（通常为模型名）' : 'Display / Model name'}
                  value={playerName}
                  onChange={event => setPlayerName(event.target.value)}
                />
              ) : null}
              <input
                placeholder={language === 'zh' ? '你的署名（如昵称 / GitHub ID，将展示在榜单）' : 'Your attribution name (shown on ladder)'}
                value={contributorName}
                onChange={event => setContributorName(event.target.value)}
              />
              <div className="result-two-col">
                <input
                  placeholder={language === 'zh' ? '模型名称（如 Claude Opus 5.5）' : 'Model name (e.g. Claude Opus 5.5)'}
                  value={submitModelName}
                  onChange={event => setSubmitModelName(event.target.value)}
                />
                <input
                  placeholder={language === 'zh' ? '思考强度（如 xhigh / high / max）' : 'Thinking effort (e.g. high / max)'}
                  value={submitEffort}
                  onChange={event => setSubmitEffort(event.target.value)}
                />
              </div>
              <input
                placeholder={language === 'zh' ? '脚本名称' : 'Script name'}
                value={scriptName}
                onChange={event => setScriptName(event.target.value)}
              />
              <input
                placeholder={language === 'zh' ? '战术思路或备注（可选）' : 'Tactic note (optional)'}
                value={note}
                onChange={event => setNote(event.target.value)}
              />
              {!isAdmin && turnstileEnabled && turnstileSiteKey && (
                <TurnstileWidget
                  siteKey={turnstileSiteKey}
                  action="leaderboard_submit"
                  resetKey={turnstileResetKey}
                  language={language}
                  onTokenChange={setTurnstileToken}
                />
              )}
              <div className="modal-actions">
                <button
                  type="button"
                  className="secondary-button"
                  disabled={submittingScore}
                  onClick={() => setChallengeResult(false)}
                >
                  {text.keepWatching}
                </button>
                <button
                  type="button"
                  className="primary-button"
                  disabled={submittingScore || (!isAdmin && turnstileEnabled && !turnstileToken)}
                  onClick={() => void submitScore()}
                >
                  {submittingScore
                    ? language === 'zh'
                      ? '提交中…'
                      : 'Submitting…'
                    : isAdmin
                      ? text.keepRank.replace('{rank}', String(challenge?.rank ?? '—'))
                      : language === 'zh'
                        ? '✦ 提交人工审核'
                        : '✦ Submit for Review'}
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}

export default App
