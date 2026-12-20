import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CAPTURE_WEIGHT,
  HQ_DAMAGE_MULTIPLIER,
  MATCHUPS,
  TERRAIN_CONFIGS,
  UNIT_CONFIGS,
} from '@tankscript/engine'
import type { EndReason, LeagueEntrant, Terrain, UnitType } from '@tankscript/engine'
import { SCRIPT_PROMPT } from '../../scriptPrompt'
import { runQuickMatch, runSandboxBenchmark } from '../../sandboxBenchmark'
import type { QuickMatchResult, SandboxBenchmarkLog, SandboxBenchmarkResult } from '../../sandboxBenchmark'
import type { SampleScriptItem } from './ScriptSidebar'

export type WorkbenchToolTab = 'prompt' | 'benchmark' | 'trial'

export interface WorkbenchLeaderboardEntry {
  rank: number
  id?: string
  playerName: string
  scriptName: string
  modelName?: string
  thinkingEffort?: string
  generatedDate?: string
  note?: string
}

export interface WorkbenchToolsProps {
  language: 'zh' | 'en'
  code: string
  scriptName: string
  modelName: string | null
  samples: SampleScriptItem[]
  leaderboard: WorkbenchLeaderboardEntry[]
  onJumpToLine: (line: number) => void
  onErrorLineChange?: (line: number | null) => void
  onDeploy3D: () => void
  onDeployHeadless: () => void
  onOpenGauntlet: () => void
  onReplayMatch: (red: LeagueEntrant, blue: LeagueEntrant) => void
  onNotify?: (message: string) => void
}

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

const UNIT_ORDER: UnitType[] = ['light', 'medium', 'heavy']
const TERRAIN_ORDER: Terrain[] = [0, 1, 2, 3, 4, 5]

const COMMANDS_EXAMPLE = `return {
  spawns: [
    { nodeId: state.myBase.id, unitType: 'medium' }, // <= 64
  ],
  actions: [
    {
      unitId: u.id,
      move: { dx: targetX - u.x, dy: targetY - u.y }, // 方向向量
      fire: { targetId: enemy.id, highArc: false },   // 或 { x, y, highArc }
    },
  ], // <= 600
  logs: ['t=' + state.tick + ' push core'], // <= 20
}`

function todayIsoDate(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

const COPY = {
  zh: {
    tabs: { prompt: 'AI 提示词', benchmark: '沙箱体检', trial: '对战试炼' },
    copyPromptBtn: '⧉ 复制完整 AI 提示词',
    copiedBtn: '✓ 已复制完整提示词',
    charsLabel: '字 · 自包含接口文档',
    copyFallback: '剪贴板不可用，请展开下方完整原文手动复制',
    copyMetaBtn: '⧉ 复制 4 行模板头',
    copiedMeta: '已复制 4 行元信息注释头',
    expandRaw: '展开完整提示词原文',
    collapseRaw: '收起完整提示词原文',
    accMeta: '1. 元信息注释头规范',
    accSandbox: '2. 沙箱红线与 25ms 性能规则',
    accCommands: '3. ScriptCommands 返回值示例',
    accUnits: '4. 兵种属性与克制速查表',
    accTerrains: '5. 六种地形数值速查表',
    metaNote: '将以下 4 行放在脚本最顶部，系统会自动解析模型、思考强度、日期和脚本名：',
    sandboxRules: [
      '节拍与时长：每 tick = 0.1 秒（10 tick/s），单局最长 3000 tick（5 分钟）。',
      '单帧红线：onTick(state) 必须 < 25ms；超时指令作废，连续 15 次或累计 80 次直接判负。',
      '隔离沙箱：禁止 import/export/require、async/Promise、setTimeout、fetch、WebSocket、Worker、DOM。',
      '跨帧状态：脚本在常驻 Worker 中仅初始化一次，请用顶层变量（如 const mem = {}）保存记忆。',
      '异常判负：onTick 抛出未捕获异常或返回值未通过 Schema 校验会立即判负。',
    ],
    commandsNote: 'move 为方向/相对位移向量（非目标坐标）；fire 支持可见敌方 unitId、敌方 HQ id 或对地坐标 { x, y }。',
    unitHeaders: { type: '兵种', cost: '造价', hp: 'HP', spd: '速度', vis: '视野', rng: '射程', atk: '伤/冷', hq: '对HQ', cap: '占点' },
    unitLabels: { light: '轻坦', medium: '中坦', heavy: '重炮' } as Record<UnitType, string>,
    matchupTitle: '克制倍率（行攻 → 列受）',
    terrainHeaders: { name: '地形', elev: '高/掩', spd: '移速', dmg: '受伤', stealth: '隐蔽', bonus: '增益' },
    terrainNames: { 0: '平地', 1: '山体', 2: '公路', 3: '松林', 4: '泥沼', 5: '高地' } as Record<Terrain, string>,
    impassable: '不可通行',
    blocksDirect: '挡直瞄',
    highlandBonus: '视+4 射+2 攻×1.15',
    benchTitle: '沙箱性能与 Schema 体检',
    benchSub: '独立 Worker + 25ms 看门狗',
    bench1: '1 帧快检',
    bench100: '100 帧压测',
    bench300: '300 帧压测',
    benchCancel: '⏹ 取消',
    benchRunning: '体检运行中',
    benchIdle: '点击上方按钮运行沙箱体检，验证编译、Schema 合规、单帧耗时与日志输出。',
    benchPassed: '体检通过',
    benchFailed: '发现异常',
    benchAborted: '体检已取消',
    kpiAvg: '平均耗时',
    kpiPeak: '峰值耗时',
    kpiP95: 'P95 耗时',
    kpiTimeout: '超时 (>25ms)',
    errorsTitle: '错误与诊断',
    jumpLine: '定位行',
    logsTitle: '脚本 logs 输出',
    logsFilterPlaceholder: '过滤日志关键词…',
    logsClear: '清空',
    logsEmpty: '暂无脚本日志（在 onTick 返回 commands.logs 即可在此查看）',
    trialTitle: '快速无头对决',
    trialSub: '浏览器本地极速模拟',
    opponentLabel: '选择对手',
    groupSamples: '官方示例 AI',
    groupLadder: '百强天梯对手',
    modeLabel: '对局模式',
    modeSingle: '单局（红方）',
    modeBoth: '双边（红蓝各 1 局）',
    runTrial: '⚡ 运行无头快测',
    cancelTrial: '⏹ 取消快测',
    loadingOpp: '正在读取天梯对手源码…',
    oppFetchFailed: '读取天梯对手源码失败（可能处于离线状态），请切换官方示例对手或检查服务端连接。',
    runningLeg: '正在计算第 {cur}/{total} 局 · {tick}/{max} 帧',
    summaryBoth: '双边汇总',
    win: '胜利',
    loss: '失利',
    draw: '平局',
    myRed: '我方执红',
    myBlue: '我方执蓝',
    baseHp: '基地血量',
    nodes: '资源节点',
    kills: '击杀数',
    replay3d: '▶ 在 3D 战场复盘',
    reasons: {
      'hq-destroyed': '摧毁基地',
      'script-error': '脚本报错',
      timeout: '脚本超时',
      'time-limit': '时间耗尽裁决',
    } as Record<EndReason, string>,
    gauntletTitle: '◎ 前 20 名试炼',
    gauntletDesc: '用当前脚本在浏览器多线程依次对阵天梯前 20 名（每人红蓝各 1 局），自动统计胜率与估测排名，不改动榜单。',
    gauntletBtn: '◎ 启动前 20 名试炼',
    deploy3d: '▶ 部署并进入 3D 战场',
    deployHeadless: '⚡ 无头极速跑局',
    emptyScriptWarn: '请先输入或载入脚本后再执行',
    myFallbackName: '当前脚本',
  },
  en: {
    tabs: { prompt: 'AI Prompt', benchmark: 'Sandbox Check', trial: 'Match Trial' },
    copyPromptBtn: '⧉ Copy Full AI Prompt',
    copiedBtn: '✓ Full Prompt Copied',
    charsLabel: 'chars · self-contained API spec',
    copyFallback: 'Clipboard unavailable — expand full prompt below to copy manually',
    copyMetaBtn: '⧉ Copy 4-line header',
    copiedMeta: '4-line metadata header copied',
    expandRaw: 'Show Full Prompt Text',
    collapseRaw: 'Hide Full Prompt Text',
    accMeta: '1. Metadata Header Spec',
    accSandbox: '2. Sandbox Limits & 25ms Rule',
    accCommands: '3. ScriptCommands Example',
    accUnits: '4. Unit Stats & Matchup Table',
    accTerrains: '5. Terrain Modifiers Table',
    metaNote: 'Place these 4 lines at the top of your script for automatic model/effort/date/name detection:',
    sandboxRules: [
      'Tick rate & length: 10 ticks/s (0.1s per tick), max 3000 ticks (5 minutes).',
      '25ms budget: onTick(state) must stay under 25ms; 15 consecutive or 80 total timeouts forfeit.',
      'Isolated worker: no import/export/require, async/Promise, timers, fetch, WebSocket, Worker or DOM.',
      'Persistent memory: top-level code runs once per match; keep state in closures (e.g. const mem = {}).',
      'Strict validation: uncaught errors or invalid ScriptCommands schema forfeit immediately.',
    ],
    commandsNote: 'move is a relative direction vector (not target coordinates); fire takes visible unitId, enemy HQ id, or { x, y }.',
    unitHeaders: { type: 'Unit', cost: 'Cost', hp: 'HP', spd: 'Spd', vis: 'Vis', rng: 'Rng', atk: 'Atk/CD', hq: 'HQ', cap: 'Cap' },
    unitLabels: { light: 'Light', medium: 'Med', heavy: 'Heavy' } as Record<UnitType, string>,
    matchupTitle: 'Matchup Multipliers (Row → Col)',
    terrainHeaders: { name: 'Terrain', elev: 'H/Cov', spd: 'Spd', dmg: 'DmgIn', stealth: 'Hide', bonus: 'Bonus' },
    terrainNames: { 0: 'Plain', 1: 'Mountain', 2: 'Road', 3: 'Forest', 4: 'Swamp', 5: 'Highland' } as Record<Terrain, string>,
    impassable: 'Blocked',
    blocksDirect: 'Blocks LOS',
    highlandBonus: 'Vis+4 Rng+2 Atk×1.15',
    benchTitle: 'Sandbox Stress & Schema Check',
    benchSub: 'Isolated Worker + 25ms watchdog',
    bench1: '1-Tick Check',
    bench100: '100-Tick Test',
    bench300: '300-Tick Test',
    benchCancel: '⏹ Cancel',
    benchRunning: 'Benchmarking',
    benchIdle: 'Run a sandbox check above to validate compilation, schema compliance, tick latency and script logs.',
    benchPassed: 'Passed',
    benchFailed: 'Issues found',
    benchAborted: 'Cancelled',
    kpiAvg: 'Avg Latency',
    kpiPeak: 'Peak Latency',
    kpiP95: 'P95 Latency',
    kpiTimeout: 'Timeouts (>25ms)',
    errorsTitle: 'Errors & Diagnostics',
    jumpLine: 'Go to line',
    logsTitle: 'Script Logs',
    logsFilterPlaceholder: 'Filter logs…',
    logsClear: 'Clear',
    logsEmpty: 'No script logs yet (return commands.logs from onTick to inspect here)',
    trialTitle: 'Quick Headless Trial',
    trialSub: 'Fast local simulation',
    opponentLabel: 'Opponent',
    groupSamples: 'Official Sample AIs',
    groupLadder: 'Top 100 Ladder',
    modeLabel: 'Format',
    modeSingle: 'Single (as Red)',
    modeBoth: 'Home & Away (Red + Blue)',
    runTrial: '⚡ Run Headless Trial',
    cancelTrial: '⏹ Cancel Trial',
    loadingOpp: 'Fetching ladder opponent script…',
    oppFetchFailed: 'Failed to load ladder opponent script (server offline or unavailable). Pick an official sample or check server.',
    runningLeg: 'Simulating game {cur}/{total} · tick {tick}/{max}',
    summaryBoth: '2-Game Summary',
    win: 'WIN',
    loss: 'LOSS',
    draw: 'DRAW',
    myRed: 'As Red',
    myBlue: 'As Blue',
    baseHp: 'HQ HP',
    nodes: 'Nodes',
    kills: 'Kills',
    replay3d: '▶ Replay in 3D Arena',
    reasons: {
      'hq-destroyed': 'HQ destroyed',
      'script-error': 'Script error',
      timeout: 'Timeout',
      'time-limit': 'Time limit',
    } as Record<EndReason, string>,
    gauntletTitle: '◎ Top 20 Gauntlet',
    gauntletDesc: 'Test your current script against the ladder Top 20 (Red & Blue vs each) locally in parallel without altering rankings.',
    gauntletBtn: '◎ Launch Top 20 Gauntlet',
    deploy3d: '▶ Deploy to 3D Battlefield',
    deployHeadless: '⚡ Headless Fast Match',
    emptyScriptWarn: 'Please enter or load a script first',
    myFallbackName: 'Current Script',
  },
} as const

export function WorkbenchTools({
  language,
  code,
  scriptName,
  modelName,
  samples,
  leaderboard,
  onJumpToLine,
  onErrorLineChange,
  onDeploy3D,
  onDeployHeadless,
  onOpenGauntlet,
  onReplayMatch,
  onNotify,
}: WorkbenchToolsProps) {
  const copy = COPY[language]
  const hasCode = code.trim().length > 0

  const [activeTab, setActiveTab] = useState<WorkbenchToolTab>('prompt')

  // Tab 1: Prompt & reference state
  const [copiedPrompt, setCopiedPrompt] = useState(false)
  const [copiedMeta, setCopiedMeta] = useState(false)
  const [openAcc, setOpenAcc] = useState<Record<string, boolean>>({
    meta: true,
    sandbox: false,
    commands: false,
    units: false,
    terrains: false,
  })
  const [rawPromptOpen, setRawPromptOpen] = useState(false)

  // Tab 2: Sandbox benchmark state
  const [benchRunning, setBenchRunning] = useState(false)
  const [benchTargetTicks, setBenchTargetTicks] = useState<1 | 100 | 300>(1)
  const [benchProgress, setBenchProgress] = useState({ tick: 0, total: 1 })
  const [benchResult, setBenchResult] = useState<SandboxBenchmarkResult | null>(null)
  const [benchLogs, setBenchLogs] = useState<SandboxBenchmarkLog[]>([])
  const [logFilter, setLogFilter] = useState('')
  const benchAbortRef = useRef<AbortController | null>(null)

  // Tab 3: Trial match state
  const defaultOpponentKey = samples[0] ? `sample:${samples[0].name}` : (leaderboard[0] ? `rank:${leaderboard[0].rank}` : '')
  const [opponentKey, setOpponentKey] = useState<string>(defaultOpponentKey)
  const [trialMode, setTrialMode] = useState<'single' | 'both'>('single')
  const [trialRunning, setTrialRunning] = useState(false)
  const [trialStatusText, setTrialStatusText] = useState('')
  const [trialProgressPct, setTrialProgressPct] = useState(0)
  const [trialError, setTrialError] = useState('')
  const [trialCards, setTrialCards] = useState<TrialMatchCard[]>([])
  const matchAbortRef = useRef<AbortController | null>(null)

  // Ensure opponentKey stays valid if samples/leaderboard load asynchronously
  useEffect(() => {
    if (!opponentKey && defaultOpponentKey) {
      setOpponentKey(defaultOpponentKey)
    }
  }, [defaultOpponentKey, opponentKey])

  // Abort any active workers on unmount
  useEffect(() => {
    return () => {
      benchAbortRef.current?.abort()
      matchAbortRef.current?.abort()
    }
  }, [])

  const metaHeaderSnippet = useMemo(
    () => [
      '// @model Gemini 2.5 Pro',
      '// @effort high',
      `// @date ${todayIsoDate()}`,
      `// @script ${language === 'zh' ? '沙漠闪电战' : 'Desert Blitz'}`,
    ].join('\n'),
    [language],
  )

  const toggleAcc = (key: string) => {
    setOpenAcc((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const handleCopyPrompt = () => {
    if (!navigator.clipboard?.writeText) {
      onNotify?.(copy.copyFallback)
      setRawPromptOpen(true)
      return
    }
    navigator.clipboard.writeText(SCRIPT_PROMPT).then(
      () => {
        setCopiedPrompt(true)
        onNotify?.(`${copy.copiedBtn} · ${SCRIPT_PROMPT.length.toLocaleString()}`)
        window.setTimeout(() => setCopiedPrompt(false), 2000)
      },
      () => {
        onNotify?.(copy.copyFallback)
        setRawPromptOpen(true)
      },
    )
  }

  const handleCopyMeta = () => {
    if (!navigator.clipboard?.writeText) {
      onNotify?.(copy.copyFallback)
      return
    }
    navigator.clipboard.writeText(metaHeaderSnippet).then(
      () => {
        setCopiedMeta(true)
        onNotify?.(copy.copiedMeta)
        window.setTimeout(() => setCopiedMeta(false), 1800)
      },
      () => onNotify?.(copy.copyFallback),
    )
  }

  const handleRunBenchmark = async (ticks: 1 | 100 | 300) => {
    if (!hasCode) {
      onNotify?.(copy.emptyScriptWarn)
      return
    }
    benchAbortRef.current?.abort()
    const controller = new AbortController()
    benchAbortRef.current = controller
    setBenchTargetTicks(ticks)
    setBenchProgress({ tick: 0, total: ticks })
    setBenchRunning(true)

    try {
      const result = await runSandboxBenchmark({
        code,
        ticks,
        opponentCode: samples[0]?.code,
        signal: controller.signal,
        onProgress: (tick, total) => setBenchProgress({ tick, total }),
      })
      if (benchAbortRef.current !== controller) return
      setBenchResult(result)
      setBenchLogs(result.logs)
      const firstLine = result.errors.find((e) => typeof e.line === 'number')?.line ?? null
      onErrorLineChange?.(firstLine)
    } finally {
      if (benchAbortRef.current === controller) {
        benchAbortRef.current = null
        setBenchRunning(false)
      }
    }
  }

  const handleCancelBenchmark = () => {
    benchAbortRef.current?.abort()
    benchAbortRef.current = null
    setBenchRunning(false)
  }

  const filteredLogs = useMemo(() => {
    const q = logFilter.trim().toLowerCase()
    if (!q) return benchLogs
    return benchLogs.filter((entry) => entry.text.toLowerCase().includes(q) || String(entry.tick).includes(q))
  }, [benchLogs, logFilter])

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

  const benchDotState = benchResult ? (benchResult.ok ? 'ok' : 'err') : null

  const peakTone = benchResult
    ? benchResult.peakMs > 25
      ? 'bad'
      : benchResult.peakMs > 18
        ? 'warn'
        : 'ok'
    : ''
  const p95Tone = benchResult
    ? benchResult.p95Ms > 25
      ? 'bad'
      : benchResult.p95Ms > 18
        ? 'warn'
        : 'ok'
    : ''
  const timeoutTone = benchResult ? (benchResult.timeouts > 0 ? 'bad' : 'ok') : ''

  return (
    <aside className="wb-tools" aria-label="Workbench Tools">
      <div className="wb-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'prompt'}
          className={`wb-tab-btn${activeTab === 'prompt' ? ' active' : ''}`}
          onClick={() => setActiveTab('prompt')}
        >
          {copy.tabs.prompt}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'benchmark'}
          className={`wb-tab-btn${activeTab === 'benchmark' ? ' active' : ''}`}
          onClick={() => setActiveTab('benchmark')}
        >
          <span>{copy.tabs.benchmark}</span>
          {benchDotState && <i className={`wb-tab-dot ${benchDotState}`} />}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'trial'}
          className={`wb-tab-btn${activeTab === 'trial' ? ' active' : ''}`}
          onClick={() => setActiveTab('trial')}
        >
          {copy.tabs.trial}
        </button>
      </div>

      <div className="wb-tab-body wb-scroll">
        {activeTab === 'prompt' && (
          <>
            <div className="wb-copy-hero">
              <button type="button" className="wb-btn wb-btn-primary" onClick={handleCopyPrompt}>
                {copiedPrompt ? copy.copiedBtn : copy.copyPromptBtn}
              </button>
              <div className="wb-copy-sub">
                <span>
                  {SCRIPT_PROMPT.length.toLocaleString()} {copy.charsLabel}
                </span>
                {copiedPrompt && <span className="wb-copied-tag">OK</span>}
              </div>
            </div>

            <div className="wb-accordion-list">
              {/* 1. Metadata header spec */}
              <div className={`wb-acc-card${openAcc.meta ? ' open' : ''}`}>
                <button type="button" className="wb-acc-head" onClick={() => toggleAcc('meta')}>
                  <span>{copy.accMeta}</span>
                  <span className="wb-acc-chevron">{openAcc.meta ? '▾' : '▸'}</span>
                </button>
                {openAcc.meta && (
                  <div className="wb-acc-body">
                    <span>{copy.metaNote}</span>
                    <pre className="wb-code-block">{metaHeaderSnippet}</pre>
                    <div className="wb-inline-row">
                      <span className="wb-card-sub">@model / @effort / @date / @script</span>
                      <button type="button" className="wb-btn wb-btn-accent" onClick={handleCopyMeta}>
                        {copiedMeta ? '✓' : copy.copyMetaBtn}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* 2. Sandbox rules & 25ms budget */}
              <div className={`wb-acc-card${openAcc.sandbox ? ' open' : ''}`}>
                <button type="button" className="wb-acc-head" onClick={() => toggleAcc('sandbox')}>
                  <span>{copy.accSandbox}</span>
                  <span className="wb-acc-chevron">{openAcc.sandbox ? '▾' : '▸'}</span>
                </button>
                {openAcc.sandbox && (
                  <div className="wb-acc-body">
                    <ul className="wb-rule-list">
                      {copy.sandboxRules.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              {/* 3. ScriptCommands example */}
              <div className={`wb-acc-card${openAcc.commands ? ' open' : ''}`}>
                <button type="button" className="wb-acc-head" onClick={() => toggleAcc('commands')}>
                  <span>{copy.accCommands}</span>
                  <span className="wb-acc-chevron">{openAcc.commands ? '▾' : '▸'}</span>
                </button>
                {openAcc.commands && (
                  <div className="wb-acc-body">
                    <span>{copy.commandsNote}</span>
                    <pre className="wb-code-block">{COMMANDS_EXAMPLE}</pre>
                  </div>
                )}
              </div>

              {/* 4. Units & Matchup table */}
              <div className={`wb-acc-card${openAcc.units ? ' open' : ''}`}>
                <button type="button" className="wb-acc-head" onClick={() => toggleAcc('units')}>
                  <span>{copy.accUnits}</span>
                  <span className="wb-acc-chevron">{openAcc.units ? '▾' : '▸'}</span>
                </button>
                {openAcc.units && (
                  <div className="wb-acc-body">
                    <div className="wb-table-wrap">
                      <table className="wb-ref-table">
                        <thead>
                          <tr>
                            <th>{copy.unitHeaders.type}</th>
                            <th>{copy.unitHeaders.cost}</th>
                            <th>{copy.unitHeaders.hp}</th>
                            <th>{copy.unitHeaders.spd}</th>
                            <th>{copy.unitHeaders.vis}</th>
                            <th>{copy.unitHeaders.rng}</th>
                            <th>{copy.unitHeaders.atk}</th>
                            <th>{copy.unitHeaders.hq}</th>
                            <th>{copy.unitHeaders.cap}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {UNIT_ORDER.map((type) => {
                            const cfg = UNIT_CONFIGS[type]
                            return (
                              <tr key={type}>
                                <td><strong>{copy.unitLabels[type]}</strong></td>
                                <td>{cfg.cost}</td>
                                <td>{cfg.maxHp}</td>
                                <td>{cfg.speed}</td>
                                <td>{cfg.vision}</td>
                                <td>{cfg.minRange > 0 ? `${cfg.minRange}~${cfg.maxRange}` : `0~${cfg.maxRange}`}</td>
                                <td>{cfg.attack}/{cfg.attackCooldown}</td>
                                <td>×{HQ_DAMAGE_MULTIPLIER[type]}</td>
                                <td>{CAPTURE_WEIGHT[type]}</td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>

                    <div className="wb-card-sub" style={{ marginTop: 4 }}>{copy.matchupTitle}</div>
                    <div className="wb-table-wrap" style={{ marginTop: 0 }}>
                      <table className="wb-ref-table">
                        <thead>
                          <tr>
                            <th>ATK \ DEF</th>
                            {UNIT_ORDER.map((def) => (
                              <th key={def}>{copy.unitLabels[def]}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {UNIT_ORDER.map((atk) => (
                            <tr key={atk}>
                              <td><strong>{copy.unitLabels[atk]}</strong></td>
                              {UNIT_ORDER.map((def) => {
                                const mult = MATCHUPS[atk][def]
                                const cls = mult > 1 ? 'wb-mult-up' : mult < 1 ? 'wb-mult-down' : 'wb-mult-flat'
                                return (
                                  <td key={def} className={cls}>
                                    ×{mult}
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

              {/* 5. Terrains table */}
              <div className={`wb-acc-card${openAcc.terrains ? ' open' : ''}`}>
                <button type="button" className="wb-acc-head" onClick={() => toggleAcc('terrains')}>
                  <span>{copy.accTerrains}</span>
                  <span className="wb-acc-chevron">{openAcc.terrains ? '▾' : '▸'}</span>
                </button>
                {openAcc.terrains && (
                  <div className="wb-acc-body">
                    <div className="wb-table-wrap">
                      <table className="wb-ref-table">
                        <thead>
                          <tr>
                            <th>{copy.terrainHeaders.name}</th>
                            <th>{copy.terrainHeaders.elev}</th>
                            <th>{copy.terrainHeaders.spd}</th>
                            <th>{copy.terrainHeaders.dmg}</th>
                            <th>{copy.terrainHeaders.stealth}</th>
                            <th>{copy.terrainHeaders.bonus}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {TERRAIN_ORDER.map((id) => {
                            const t = TERRAIN_CONFIGS[id]
                            const bonusText =
                              id === 1
                                ? copy.blocksDirect
                                : id === 5
                                  ? copy.highlandBonus
                                  : '—'
                            return (
                              <tr key={id}>
                                <td><strong>{id} {copy.terrainNames[id]}</strong></td>
                                <td>{t.elevation}/{t.coverHeight}</td>
                                <td>{t.passable ? `×${t.speedMultiplier}` : copy.impassable}</td>
                                <td>{t.passable ? `×${t.damageTakenMultiplier}` : '—'}</td>
                                <td>{t.passable ? `×${t.stealthFactor}` : '—'}</td>
                                <td>{bonusText}</td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <button
              type="button"
              className="wb-btn wb-raw-toggle"
              onClick={() => setRawPromptOpen((v) => !v)}
            >
              <span>{rawPromptOpen ? copy.collapseRaw : copy.expandRaw}</span>
              <span>{rawPromptOpen ? '▴' : '▾'}</span>
            </button>

            {rawPromptOpen && (
              <pre className="wb-raw-pre wb-scroll">{SCRIPT_PROMPT}</pre>
            )}
          </>
        )}

        {activeTab === 'benchmark' && (
          <>
            <div className="wb-card">
              <div className="wb-card-head">
                <span className="wb-card-title">{copy.benchTitle}</span>
                <span className="wb-card-sub">{copy.benchSub}</span>
              </div>

              <div className="wb-bench-buttons">
                <button
                  type="button"
                  className={`wb-btn${benchTargetTicks === 1 && benchResult ? ' wb-btn-accent' : ''}`}
                  disabled={!hasCode || benchRunning}
                  onClick={() => void handleRunBenchmark(1)}
                >
                  {copy.bench1}
                </button>
                <button
                  type="button"
                  className={`wb-btn${benchTargetTicks === 100 && benchResult ? ' wb-btn-accent' : ''}`}
                  disabled={!hasCode || benchRunning}
                  onClick={() => void handleRunBenchmark(100)}
                >
                  {copy.bench100}
                </button>
                <button
                  type="button"
                  className={`wb-btn${benchTargetTicks === 300 && benchResult ? ' wb-btn-accent' : ''}`}
                  disabled={!hasCode || benchRunning}
                  onClick={() => void handleRunBenchmark(300)}
                >
                  {copy.bench300}
                </button>
              </div>

              {benchRunning && (
                <div className="wb-progress-wrap">
                  <div className="wb-progress-row">
                    <span>
                      {copy.benchRunning} · {benchProgress.tick}/{benchProgress.total}
                    </span>
                    <button
                      type="button"
                      className="wb-btn wb-btn-danger"
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      onClick={handleCancelBenchmark}
                    >
                      {copy.benchCancel}
                    </button>
                  </div>
                  <div className="wb-progress-bar">
                    <i
                      style={{
                        width: `${Math.round((benchProgress.tick / Math.max(1, benchProgress.total)) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {!benchRunning && !benchResult && (
                <div className="wb-empty-note" style={{ padding: 0 }}>{copy.benchIdle}</div>
              )}

              {benchResult && (
                <div
                  className={`wb-diag-banner ${
                    benchResult.aborted ? 'aborted' : benchResult.ok ? 'ok' : 'err'
                  }`}
                >
                  <span>
                    {benchResult.aborted
                      ? copy.benchAborted
                      : benchResult.ok
                        ? `✓ ${copy.benchPassed}`
                        : `✕ ${copy.benchFailed}`}
                  </span>
                  <span>
                    {benchResult.ticksRun} / {benchResult.totalTicks} ticks
                  </span>
                </div>
              )}

              <div className="wb-kpi-grid">
                <div className={`wb-kpi${benchResult && benchResult.ok ? ' ok' : ''}`}>
                  <span className="wb-kpi-label">{copy.kpiAvg}</span>
                  <span className="wb-kpi-val">
                    {benchResult ? benchResult.avgMs.toFixed(2) : '—'}
                    {benchResult && <em>ms</em>}
                  </span>
                </div>
                <div className={`wb-kpi ${peakTone}`}>
                  <span className="wb-kpi-label">{copy.kpiPeak}</span>
                  <span className="wb-kpi-val">
                    {benchResult ? benchResult.peakMs.toFixed(2) : '—'}
                    {benchResult && <em>ms</em>}
                  </span>
                </div>
                <div className={`wb-kpi ${p95Tone}`}>
                  <span className="wb-kpi-label">{copy.kpiP95}</span>
                  <span className="wb-kpi-val">
                    {benchResult ? benchResult.p95Ms.toFixed(2) : '—'}
                    {benchResult && <em>ms</em>}
                  </span>
                </div>
                <div className={`wb-kpi ${timeoutTone}`}>
                  <span className="wb-kpi-label">{copy.kpiTimeout}</span>
                  <span className="wb-kpi-val">{benchResult ? benchResult.timeouts : '—'}</span>
                </div>
              </div>
            </div>

            {benchResult && benchResult.errors.length > 0 && (
              <div className="wb-card">
                <div className="wb-card-head">
                  <span className="wb-card-title">{copy.errorsTitle}</span>
                  <span className="wb-card-sub">{benchResult.errors.length}</span>
                </div>
                <div className="wb-error-list">
                  {benchResult.errors.map((err, idx) => (
                    <div key={`${err.tick}-${idx}`} className="wb-error-item">
                      <div className="wb-error-meta">
                        <span>Tick #{err.tick}</span>
                        {typeof err.line === 'number' && (
                          <button
                            type="button"
                            className="wb-line-link"
                            onClick={() => onJumpToLine(err.line!)}
                            title={copy.jumpLine}
                          >
                            L{err.line} ↗
                          </button>
                        )}
                      </div>
                      <div className="wb-error-msg">{err.message}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="wb-card">
              <div className="wb-card-head">
                <span className="wb-card-title">{copy.logsTitle}</span>
                <span className="wb-card-sub">{benchLogs.length}</span>
              </div>
              <div className="wb-log-tools">
                <input
                  type="text"
                  className="wb-input wb-log-filter"
                  value={logFilter}
                  onChange={(e) => setLogFilter(e.target.value)}
                  placeholder={copy.logsFilterPlaceholder}
                />
                <button
                  type="button"
                  className="wb-btn"
                  style={{ height: 28, padding: '0 8px', fontSize: 11 }}
                  disabled={benchLogs.length === 0}
                  onClick={() => {
                    setBenchLogs([])
                    setLogFilter('')
                  }}
                >
                  {copy.logsClear}
                </button>
              </div>
              <div className="wb-log-box wb-scroll">
                {filteredLogs.length === 0 ? (
                  <div className="wb-log-empty">{copy.logsEmpty}</div>
                ) : (
                  filteredLogs.map((entry, idx) => (
                    <div key={`${entry.tick}-${idx}`} className="wb-log-line">
                      <span className="wb-log-tick">[{String(entry.tick).padStart(3, '0')}]</span>
                      <span>{entry.text}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </>
        )}

        {activeTab === 'trial' && (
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
        )}
      </div>

      {/* Persistent bottom CTA bar */}
      <div className="wb-action-bar">
        <button
          type="button"
          className="wb-btn wb-btn-primary"
          disabled={!hasCode}
          onClick={onDeploy3D}
        >
          {copy.deploy3d}
        </button>
        <button
          type="button"
          className="wb-btn wb-btn-secondary-full"
          disabled={!hasCode}
          onClick={onDeployHeadless}
        >
          {copy.deployHeadless}
        </button>
      </div>
    </aside>
  )
}
