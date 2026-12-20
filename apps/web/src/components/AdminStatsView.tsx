import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AnalyticsFeature } from '../analyticsClient'
import { classifyModelFamily } from '../scriptMeta'
import type { ModelFamily } from '../scriptMeta'
import { DonutChart, HorizontalBarList, TrendAreaChart } from './AdminStatsCharts'
import type { DonutChartItem, HorizontalBarItem, TrendPoint } from './AdminStatsCharts'
import './admin-stats.css'

export interface AdminStatsViewProps {
  language: 'zh' | 'en'
  adminToken?: string
}

export type StatsRange = 'today' | '7d' | '30d' | 'all'

interface AdminStatsOverview {
  totalPv: number
  totalUv: number
  newVisitors: number
  returningVisitors: number
  todayPv: number
  todayUv: number
  peakBucket: string | null
  peakPv: number
  totalFeatureEvents: number
}

interface AdminStatsFeatureItem {
  feature: string
  count: number
  share: number
}

interface AdminStatsTargetItem {
  id: string
  label: string
  modelName: string
  total: number
  challenges: number
  duels: number
}

interface AdminStatsModelItem {
  modelName: string
  total: number
  challenges: number
  duels: number
}

interface AdminStatsDimItem {
  key: string
  count: number
  share: number
}

interface AdminStatsResponse {
  range: StatsRange
  granularity: 'hour' | 'day'
  generatedAt: string
  retentionDays: number
  overview: AdminStatsOverview
  trend: TrendPoint[]
  features: AdminStatsFeatureItem[]
  topTargets: AdminStatsTargetItem[]
  topModels: AdminStatsModelItem[]
  environment: {
    devices: AdminStatsDimItem[]
    languages: AdminStatsDimItem[]
    countries: AdminStatsDimItem[]
    referrers: AdminStatsDimItem[]
  }
}

type LeaderboardRankTab = 'targets' | 'models'

const ALL_FEATURES: readonly AnalyticsFeature[] = [
  'battle_3d',
  'battle_headless',
  'duel',
  'challenge',
  'workbench',
  'gauntlet',
] as const

const FEATURE_COLORS: Record<string, string> = {
  battle_3d: 'var(--accent)',
  battle_headless: 'var(--amber)',
  challenge: 'var(--red)',
  duel: 'var(--blue)',
  workbench: 'var(--green)',
  gauntlet: '#c084fc',
}

const DEVICE_COLORS: Record<string, string> = {
  desktop: 'var(--accent)',
  mobile: 'var(--green)',
  tablet: 'var(--blue)',
}

const LANGUAGE_COLORS: Record<string, string> = {
  zh: 'var(--accent)',
  en: 'var(--blue)',
  other: '#9b8d7a',
}

const COUNTRY_NAMES: Record<string, { zh: string; en: string }> = {
  CN: { zh: '中国大陆', en: 'China' },
  HK: { zh: '中国香港', en: 'Hong Kong' },
  TW: { zh: '中国台湾', en: 'Taiwan' },
  MO: { zh: '中国澳门', en: 'Macau' },
  US: { zh: '美国', en: 'United States' },
  JP: { zh: '日本', en: 'Japan' },
  SG: { zh: '新加坡', en: 'Singapore' },
  GB: { zh: '英国', en: 'United Kingdom' },
  DE: { zh: '德国', en: 'Germany' },
  FR: { zh: '法国', en: 'France' },
  CA: { zh: '加拿大', en: 'Canada' },
  AU: { zh: '澳大利亚', en: 'Australia' },
  KR: { zh: '韩国', en: 'South Korea' },
  NL: { zh: '荷兰', en: 'Netherlands' },
  IN: { zh: '印度', en: 'India' },
  BR: { zh: '巴西', en: 'Brazil' },
  RU: { zh: '俄罗斯', en: 'Russia' },
  SE: { zh: '瑞典', en: 'Sweden' },
  CH: { zh: '瑞士', en: 'Switzerland' },
  IT: { zh: '意大利', en: 'Italy' },
  ES: { zh: '西班牙', en: 'Spain' },
  PL: { zh: '波兰', en: 'Poland' },
  VN: { zh: '越南', en: 'Vietnam' },
  TH: { zh: '泰国', en: 'Thailand' },
  MY: { zh: '马来西亚', en: 'Malaysia' },
  ID: { zh: '印度尼西亚', en: 'Indonesia' },
  PH: { zh: '菲律宾', en: 'Philippines' },
  NZ: { zh: '新西兰', en: 'New Zealand' },
  IE: { zh: '爱尔兰', en: 'Ireland' },
  LOCAL: { zh: '本地环境', en: 'Local' },
  UNKNOWN: { zh: '未知地区', en: 'Unknown' },
}

const COPY = {
  zh: {
    eyebrow: 'COMMAND TELEMETRY // 管理员数据舱',
    title: '📊 数据统计',
    retentionBadge: '{days}天明细 + 永久汇总',
    refresh: '刷新',
    refreshing: '刷新中…',
    updatedAt: '更新于 {time}',
    ranges: {
      today: '今日（按小时）',
      '7d': '近 7 天',
      '30d': '近 30 天',
      all: '全部',
    } as Record<StatsRange, string>,
    loading: '正在加载指挥部流量与活跃度数据…',
    errorTitle: '数据加载失败',
    errorAuth: '管理员凭证已失效或无访问权限，请重新验证管理员口令。',
    errorNetwork: '无法连接到统计接口，请检查服务端状态后重试。',
    retry: '重新加载',
    sections: {
      trafficTitle: '核心流量趋势',
      trafficSub: '页面浏览量（PV）、独立访客（UV）与新老访客构成（已自动剔除管理员访问）',
      featuresTitle: '核心功能使用热度',
      featuresSub: '各核心玩法与工作台模块累计触发频次对比',
      rankingTitle: '热门被挑战 / 被选对战排行',
      rankingSub: '天梯选手与 AI 模型被游客发起挑战或选入对抗的热度排行',
      envTitle: '访客环境与来源分布',
      envSub: '设备终端、语言偏好、国家/地区及流量来源 Top 10',
    },
    kpi: {
      totalPv: '总浏览量 (PV)',
      totalUv: '独立访客 (UV)',
      newVisitors: '新访客数',
      peakActivity: '活跃峰值',
      todayPv: '今日 PV {n}',
      todayUv: '今日 UV {n}',
      newShare: '占比 {pct} · 老访客 {ret}',
      peakSub: '峰值时段 {bucket}',
      peakNone: '暂无峰值记录',
      todayPair: '今日 {pv} PV · {uv} UV',
      featureTotal: '功能总触发 {n} 次',
    },
    chart: {
      pv: '浏览量 PV',
      uv: '独立访客 UV',
      newUv: '新增访客',
      trendEmpty: '该时间段内暂无访问流量',
      visitorSplitTitle: '新老访客占比',
      newVisitorLabel: '新访客',
      returningVisitorLabel: '回访老客',
      totalUvCenter: '总 UV',
      visitorEmpty: '暂无访客记录',
    },
    features: {
      battle_3d: '3D 观战',
      battle_headless: '无头极速',
      duel: '选人对战',
      challenge: '天梯挑战',
      workbench: '脚本工作台',
      gauntlet: '闯关挑战',
    } as Record<string, string>,
    featureEmpty: '暂无功能使用记录',
    ranking: {
      tabTargets: '按榜单选手 Top 10',
      tabModels: '按 AI 模型汇总 Top 10',
      challenge: '天梯挑战',
      duel: '选人对战',
      challengeShort: '挑战',
      duelShort: '对战',
      emptyTargets: '该时间段内暂无选手挑战或对战记录',
      emptyModels: '该时间段内暂无 AI 模型互动记录',
      unknownModel: '未标注模型',
    },
    env: {
      devices: '设备类型',
      languages: '语言偏好',
      countries: '国家 / 地区 Top 10',
      referrers: '来源 Referrer Top 10',
      total: '总计',
      empty: '暂无分布数据',
      deviceLabels: {
        desktop: '桌面端',
        mobile: '移动端',
        tablet: '平板',
      } as Record<string, string>,
      langLabels: {
        zh: '中文 (ZH)',
        en: '英文 (EN)',
        other: '其他语言',
      } as Record<string, string>,
      direct: '直接访问 (Direct)',
    },
    granularityHour: '按小时聚合',
    granularityDay: '按日聚合',
  },
  en: {
    eyebrow: 'COMMAND TELEMETRY // ADMIN ANALYTICS',
    title: '📊 Analytics',
    retentionBadge: '{days}d Detail + Permanent Summary',
    refresh: 'Refresh',
    refreshing: 'Refreshing…',
    updatedAt: 'Updated {time}',
    ranges: {
      today: 'Today (Hourly)',
      '7d': '7 Days',
      '30d': '30 Days',
      all: 'All Time',
    } as Record<StatsRange, string>,
    loading: 'Loading site traffic and activity telemetry…',
    errorTitle: 'Failed to Load Analytics',
    errorAuth: 'Admin session expired or unauthorized. Please sign in again.',
    errorNetwork: 'Unable to reach the analytics API. Check server connectivity and retry.',
    retry: 'Retry',
    sections: {
      trafficTitle: 'Core Traffic Trend',
      trafficSub: 'Page views (PV), unique visitors (UV), and new vs. returning split (admin traffic excluded)',
      featuresTitle: 'Core Feature Usage',
      featuresSub: 'Trigger counts and share across battle modes, workbench, and challenges',
      rankingTitle: 'Top Challenged & Dueled Rankings',
      rankingSub: 'Most popular ladder entrants and AI models selected by visitors',
      envTitle: 'Visitor Environment & Sources',
      envSub: 'Devices, language preferences, countries/regions, and top referrer hosts',
    },
    kpi: {
      totalPv: 'Total Page Views (PV)',
      totalUv: 'Unique Visitors (UV)',
      newVisitors: 'New Visitors',
      peakActivity: 'Peak Activity',
      todayPv: 'Today PV {n}',
      todayUv: 'Today UV {n}',
      newShare: '{pct} share · {ret} returning',
      peakSub: 'Peak bucket {bucket}',
      peakNone: 'No peak recorded yet',
      todayPair: 'Today {pv} PV · {uv} UV',
      featureTotal: '{n} feature actions',
    },
    chart: {
      pv: 'Page Views (PV)',
      uv: 'Unique Visitors (UV)',
      newUv: 'New Visitors',
      trendEmpty: 'No traffic recorded in this time range',
      visitorSplitTitle: 'New vs. Returning Visitors',
      newVisitorLabel: 'New',
      returningVisitorLabel: 'Returning',
      totalUvCenter: 'Total UV',
      visitorEmpty: 'No visitors recorded yet',
    },
    features: {
      battle_3d: '3D Spectate',
      battle_headless: 'Headless Fast Sim',
      duel: 'Custom Duel',
      challenge: 'Ladder Challenge',
      workbench: 'AI Script Lab',
      gauntlet: 'Gauntlet Mode',
    } as Record<string, string>,
    featureEmpty: 'No feature usage recorded yet',
    ranking: {
      tabTargets: 'By Entrant Top 10',
      tabModels: 'By AI Model Top 10',
      challenge: 'Challenge',
      duel: 'Duel',
      challengeShort: 'Chal',
      duelShort: 'Duel',
      emptyTargets: 'No entrant challenges or duels recorded in this range',
      emptyModels: 'No AI model engagements recorded in this range',
      unknownModel: 'Unknown Model',
    },
    env: {
      devices: 'Device Type',
      languages: 'Language Preference',
      countries: 'Countries / Regions Top 10',
      referrers: 'Referrer Sources Top 10',
      total: 'Total',
      empty: 'No distribution data yet',
      deviceLabels: {
        desktop: 'Desktop',
        mobile: 'Mobile',
        tablet: 'Tablet',
      } as Record<string, string>,
      langLabels: {
        zh: 'Chinese (ZH)',
        en: 'English (EN)',
        other: 'Other',
      } as Record<string, string>,
      direct: 'Direct',
    },
    granularityHour: 'Hourly buckets',
    granularityDay: 'Daily buckets',
  },
} as const

function formatLocalTime(iso: string | undefined): string {
  if (!iso) return '--:--:--'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '--:--:--'
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
}

function formatCountryLabel(code: string, language: 'zh' | 'en'): string {
  const upper = (code || 'UNKNOWN').trim().toUpperCase()
  const entry = COUNTRY_NAMES[upper]
  if (!entry) return upper
  if (upper === 'LOCAL' || upper === 'UNKNOWN') return entry[language]
  return `${entry[language]} (${upper})`
}

function modelFamilyBadgeClass(modelName: string): string {
  const family: ModelFamily = classifyModelFamily(modelName)
  return `as-model-family-${family}`
}

function normalizeShare(share: number): number {
  if (!Number.isFinite(share) || share <= 0) return 0
  return share > 1 ? Math.min(1, share / 100) : share
}

export function AdminStatsView({ language, adminToken }: AdminStatsViewProps) {
  const copy = COPY[language]
  const [range, setRange] = useState<StatsRange>('7d')
  const [rankTab, setRankTab] = useState<LeaderboardRankTab>('targets')
  const [data, setData] = useState<AdminStatsResponse | null>(null)
  const [loading, setLoading] = useState<boolean>(true)
  const [errorKind, setErrorKind] = useState<'auth' | 'network' | null>(null)
  const [errorDetail, setErrorDetail] = useState<string>('')
  const abortRef = useRef<AbortController | null>(null)

  const fetchStats = useCallback(
    async (targetRange: StatsRange) => {
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller

      setLoading(true)
      setErrorKind(null)
      setErrorDetail('')

      try {
        const tzOffset = new Date().getTimezoneOffset()
        const qs = new URLSearchParams({
          range: targetRange,
          tzOffset: String(tzOffset),
        })
        const headers: Record<string, string> = {}
        if (adminToken) headers['x-admin-token'] = adminToken
        const res = await fetch(`/api/admin/stats?${qs.toString()}`, {
          method: 'GET',
          credentials: 'same-origin',
          headers,
          signal: controller.signal,
        })

        if (res.status === 401 || res.status === 403) {
          setErrorKind('auth')
          setErrorDetail(`HTTP ${res.status}`)
          return
        }

        if (!res.ok) {
          let detail = `HTTP ${res.status}`
          try {
            const errJson = (await res.json()) as { error?: string }
            if (errJson?.error) detail = errJson.error
          } catch {
            // ignore non-json error body
          }
          setErrorKind('network')
          setErrorDetail(detail)
          return
        }

        const json = (await res.json()) as AdminStatsResponse
        if (!controller.signal.aborted) {
          setData(json)
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return
        setErrorKind('network')
        setErrorDetail((err as Error)?.message || '')
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false)
        }
      }
    },
    [adminToken],
  )

  useEffect(() => {
    void fetchStats(range)
    return () => {
      abortRef.current?.abort()
    }
  }, [fetchStats, range])

  const retentionDays = data?.retentionDays ?? 90
  const overview = data?.overview

  // 1) New vs Returning Visitor Donut
  const visitorDonutItems: DonutChartItem[] = useMemo(() => {
    if (!overview) return []
    const newCount = Math.max(0, overview.newVisitors)
    const retCount = Math.max(0, overview.returningVisitors)
    const sum = newCount + retCount
    if (sum <= 0) return []
    return [
      {
        key: 'new',
        label: copy.chart.newVisitorLabel,
        count: newCount,
        share: newCount / sum,
        color: 'var(--accent)',
      },
      {
        key: 'returning',
        label: copy.chart.returningVisitorLabel,
        count: retCount,
        share: retCount / sum,
        color: 'var(--green)',
      },
    ]
  }, [overview, copy.chart.newVisitorLabel, copy.chart.returningVisitorLabel])

  // 2) Core Features Horizontal Bars (always includes all 6 canonical features sorted desc)
  const featureBarItems: HorizontalBarItem[] = useMemo(() => {
    const incoming = data?.features ?? []
    const map = new Map<string, { count: number; share: number }>()
    for (const item of incoming) {
      map.set(item.feature, {
        count: Math.max(0, item.count),
        share: normalizeShare(item.share),
      })
    }

    const keys = Array.from(new Set([...ALL_FEATURES, ...incoming.map((f) => f.feature)]))
    const totalCount = keys.reduce((acc, key) => acc + (map.get(key)?.count ?? 0), 0)

    return keys
      .map((featureKey) => {
        const entry = map.get(featureKey)
        const count = entry?.count ?? 0
        const share = entry && totalCount > 0 ? entry.share : totalCount > 0 ? count / totalCount : 0
        return {
          key: featureKey,
          label: copy.features[featureKey] ?? featureKey,
          count,
          share,
          color: FEATURE_COLORS[featureKey] ?? 'var(--accent)',
        }
      })
      .sort((a, b) => b.count - a.count)
  }, [data?.features, copy.features])

  // 3) Top Targets / Top Models Horizontal Stacked Bars
  const rankingBarItems: HorizontalBarItem[] = useMemo(() => {
    if (!data) return []
    if (rankTab === 'targets') {
      return data.topTargets.slice(0, 10).map((item, idx) => {
        const modelLabel = item.modelName?.trim() || ''
        return {
          key: item.id || `target-${idx}`,
          label: item.label || item.id,
          badge: modelLabel || undefined,
          badgeClass: modelLabel ? modelFamilyBadgeClass(modelLabel) : undefined,
          count: item.total,
          detailText: `${copy.ranking.challengeShort} ${item.challenges} · ${copy.ranking.duelShort} ${item.duels}`,
          segments: [
            {
              key: 'challenge',
              label: copy.ranking.challenge,
              value: item.challenges,
              color: 'var(--accent)',
            },
            {
              key: 'duel',
              label: copy.ranking.duel,
              value: item.duels,
              color: 'var(--blue)',
            },
          ],
        }
      })
    }

    return data.topModels.slice(0, 10).map((item, idx) => {
      const modelLabel = item.modelName?.trim() || copy.ranking.unknownModel
      return {
        key: `${modelLabel}-${idx}`,
        label: modelLabel,
        badge: classifyModelFamily(modelLabel).toUpperCase(),
        badgeClass: modelFamilyBadgeClass(modelLabel),
        count: item.total,
        detailText: `${copy.ranking.challengeShort} ${item.challenges} · ${copy.ranking.duelShort} ${item.duels}`,
        segments: [
          {
            key: 'challenge',
            label: copy.ranking.challenge,
            value: item.challenges,
            color: 'var(--accent)',
          },
          {
            key: 'duel',
            label: copy.ranking.duel,
            value: item.duels,
            color: 'var(--blue)',
          },
        ],
      }
    })
  }, [data, rankTab, copy.ranking])

  // 4) Environment distributions
  const deviceDonutItems: DonutChartItem[] = useMemo(() => {
    const raw = data?.environment?.devices ?? []
    const total = raw.reduce((acc, r) => acc + r.count, 0)
    return raw.map((item) => ({
      key: item.key,
      label: copy.env.deviceLabels[item.key] ?? item.key,
      count: item.count,
      share: total > 0 ? normalizeShare(item.share) || item.count / total : 0,
      color: DEVICE_COLORS[item.key] ?? '#9b8d7a',
    }))
  }, [data?.environment?.devices, copy.env.deviceLabels])

  const languageDonutItems: DonutChartItem[] = useMemo(() => {
    const raw = data?.environment?.languages ?? []
    const total = raw.reduce((acc, r) => acc + r.count, 0)
    return raw.map((item) => ({
      key: item.key,
      label: copy.env.langLabels[item.key] ?? item.key.toUpperCase(),
      count: item.count,
      share: total > 0 ? normalizeShare(item.share) || item.count / total : 0,
      color: LANGUAGE_COLORS[item.key] ?? '#c084fc',
    }))
  }, [data?.environment?.languages, copy.env.langLabels])

  const countryBarItems: HorizontalBarItem[] = useMemo(() => {
    const raw = data?.environment?.countries ?? []
    return raw.slice(0, 10).map((item) => ({
      key: item.key,
      label: formatCountryLabel(item.key, language),
      count: item.count,
      share: normalizeShare(item.share),
      color: 'var(--accent)',
    }))
  }, [data?.environment?.countries, language])

  const referrerBarItems: HorizontalBarItem[] = useMemo(() => {
    const raw = data?.environment?.referrers ?? []
    return raw.slice(0, 10).map((item) => ({
      key: item.key,
      label: item.key === 'direct' ? copy.env.direct : item.key,
      count: item.count,
      share: normalizeShare(item.share),
      color: item.key === 'direct' ? 'var(--green)' : 'var(--blue)',
    }))
  }, [data?.environment?.referrers, copy.env.direct])

  const newVisitorPctText = useMemo(() => {
    if (!overview) return '0%'
    const denom = overview.totalUv > 0 ? overview.totalUv : overview.newVisitors + overview.returningVisitors
    if (denom <= 0) return '0%'
    return `${Math.round((overview.newVisitors / denom) * 100)}%`
  }, [overview])

  const deviceTotal = useMemo(
    () => deviceDonutItems.reduce((acc, item) => acc + item.count, 0),
    [deviceDonutItems],
  )
  const languageTotal = useMemo(
    () => languageDonutItems.reduce((acc, item) => acc + item.count, 0),
    [languageDonutItems],
  )

  return (
    <main className="admin-stats-view" aria-label={copy.title}>
      <div className="admin-stats-inner">
        {/* Top Toolbar */}
        <header className="as-toolbar">
          <div className="as-toolbar-left">
            <span className="as-eyebrow">{copy.eyebrow}</span>
            <div className="as-title-row">
              <h1>{copy.title}</h1>
              <span className="as-retention-badge">
                <i aria-hidden="true" />
                {copy.retentionBadge.replace('{days}', String(retentionDays))}
              </span>
              {data && (
                <span className="as-granularity-chip">
                  {data.granularity === 'hour' ? copy.granularityHour : copy.granularityDay}
                </span>
              )}
            </div>
          </div>

          <div className="as-toolbar-right">
            <div className="as-range-group" role="tablist" aria-label="Time range">
              {(['today', '7d', '30d', 'all'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  role="tab"
                  aria-selected={range === r}
                  className={`as-range-btn${range === r ? ' is-active' : ''}`}
                  onClick={() => setRange(r)}
                >
                  {copy.ranges[r]}
                </button>
              ))}
            </div>

            <div className="as-refresh-group">
              {data?.generatedAt && (
                <span className="as-updated-time">
                  {copy.updatedAt.replace('{time}', formatLocalTime(data.generatedAt))}
                </span>
              )}
              <button
                type="button"
                className={`as-refresh-btn${loading ? ' is-loading' : ''}`}
                disabled={loading}
                onClick={() => void fetchStats(range)}
              >
                <span className="as-refresh-icon" aria-hidden="true">
                  ↻
                </span>
                <span>{loading ? copy.refreshing : copy.refresh}</span>
              </button>
            </div>
          </div>
        </header>

        {/* Initial Loading State */}
        {loading && !data && !errorKind && (
          <section className="as-state-card" aria-busy="true">
            <div className="as-spinner" aria-hidden="true" />
            <p>{copy.loading}</p>
          </section>
        )}

        {/* Error State */}
        {errorKind && (
          <section className="as-state-card is-error" role="alert">
            <strong>{copy.errorTitle}</strong>
            <p>{errorKind === 'auth' ? copy.errorAuth : copy.errorNetwork}</p>
            {errorDetail && <code className="as-error-code">{errorDetail}</code>}
            <button
              type="button"
              className="as-retry-btn"
              onClick={() => void fetchStats(range)}
            >
              {copy.retry}
            </button>
          </section>
        )}

        {/* Dashboard Body */}
        {data && overview && (
          <div className={`as-dashboard-body${loading ? ' is-refreshing' : ''}`}>
            {/* Section 1: Core Traffic Trend */}
            <section className="as-section">
              <div className="as-section-head">
                <div>
                  <h2>
                    <span className="as-section-num">01</span>
                    {copy.sections.trafficTitle}
                  </h2>
                  <p>{copy.sections.trafficSub}</p>
                </div>
              </div>

              {/* 4 KPI Cards */}
              <div className="as-kpi-grid">
                <article className="as-kpi-card is-accent">
                  <span className="as-kpi-label">{copy.kpi.totalPv}</span>
                  <strong className="as-kpi-value">{overview.totalPv.toLocaleString()}</strong>
                  <span className="as-kpi-sub">
                    {copy.kpi.todayPv.replace('{n}', overview.todayPv.toLocaleString())}
                  </span>
                </article>

                <article className="as-kpi-card is-green">
                  <span className="as-kpi-label">{copy.kpi.totalUv}</span>
                  <strong className="as-kpi-value">{overview.totalUv.toLocaleString()}</strong>
                  <span className="as-kpi-sub">
                    {copy.kpi.todayUv.replace('{n}', overview.todayUv.toLocaleString())}
                  </span>
                </article>

                <article className="as-kpi-card is-blue">
                  <span className="as-kpi-label">{copy.kpi.newVisitors}</span>
                  <div className="as-kpi-value-row">
                    <strong className="as-kpi-value">{overview.newVisitors.toLocaleString()}</strong>
                    <span className="as-kpi-pill">{newVisitorPctText}</span>
                  </div>
                  <span className="as-kpi-sub">
                    {copy.kpi.newShare
                      .replace('{pct}', newVisitorPctText)
                      .replace('{ret}', overview.returningVisitors.toLocaleString())}
                  </span>
                </article>

                <article className="as-kpi-card is-amber">
                  <span className="as-kpi-label">{copy.kpi.peakActivity}</span>
                  <div className="as-kpi-value-row">
                    <strong className="as-kpi-value">{overview.peakPv.toLocaleString()}</strong>
                    {overview.peakBucket && (
                      <span className="as-kpi-bucket">{overview.peakBucket}</span>
                    )}
                  </div>
                  <span className="as-kpi-sub">
                    {overview.peakBucket
                      ? copy.kpi.todayPair
                          .replace('{pv}', overview.todayPv.toLocaleString())
                          .replace('{uv}', overview.todayUv.toLocaleString())
                      : copy.kpi.peakNone}
                  </span>
                </article>
              </div>

              {/* Trend Chart + New/Returning Donut */}
              <div className="as-traffic-charts">
                <div className="as-card as-trend-card">
                  <TrendAreaChart
                    data={data.trend}
                    granularity={data.granularity}
                    labels={{
                      pv: copy.chart.pv,
                      uv: copy.chart.uv,
                      newUv: copy.chart.newUv,
                      empty: copy.chart.trendEmpty,
                    }}
                  />
                </div>

                <div className="as-card as-donut-card">
                  <div className="as-card-head">
                    <h3>{copy.chart.visitorSplitTitle}</h3>
                  </div>
                  <DonutChart
                    items={visitorDonutItems}
                    centerLabel={copy.chart.totalUvCenter}
                    centerValue={overview.totalUv.toLocaleString()}
                    emptyText={copy.chart.visitorEmpty}
                  />
                </div>
              </div>
            </section>

            {/* Section 2 & 3: Features + Popular Targets/Models */}
            <div className="as-two-col-sections">
              {/* Section 2: Core Feature Usage */}
              <section className="as-section as-card">
                <div className="as-section-head">
                  <div>
                    <h2>
                      <span className="as-section-num">02</span>
                      {copy.sections.featuresTitle}
                    </h2>
                    <p>{copy.sections.featuresSub}</p>
                  </div>
                  <span className="as-count-chip">
                    {copy.kpi.featureTotal.replace(
                      '{n}',
                      overview.totalFeatureEvents.toLocaleString(),
                    )}
                  </span>
                </div>

                <HorizontalBarList
                  items={featureBarItems}
                  emptyText={copy.featureEmpty}
                />
              </section>

              {/* Section 3: Popular Challenged / Dueled Ranking */}
              <section className="as-section as-card">
                <div className="as-section-head is-wrap">
                  <div>
                    <h2>
                      <span className="as-section-num">03</span>
                      {copy.sections.rankingTitle}
                    </h2>
                    <p>{copy.sections.rankingSub}</p>
                  </div>

                  <div className="as-segmented" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={rankTab === 'targets'}
                      className={`as-seg-btn${rankTab === 'targets' ? ' is-active' : ''}`}
                      onClick={() => setRankTab('targets')}
                    >
                      {copy.ranking.tabTargets}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={rankTab === 'models'}
                      className={`as-seg-btn${rankTab === 'models' ? ' is-active' : ''}`}
                      onClick={() => setRankTab('models')}
                    >
                      {copy.ranking.tabModels}
                    </button>
                  </div>
                </div>

                <div className="as-split-legend">
                  <span className="as-legend-item">
                    <i className="as-legend-swatch is-pv" />
                    <span>{copy.ranking.challenge}</span>
                  </span>
                  <span className="as-legend-item">
                    <i className="as-legend-swatch is-blue" />
                    <span>{copy.ranking.duel}</span>
                  </span>
                </div>

                <HorizontalBarList
                  items={rankingBarItems}
                  showRank
                  emptyText={
                    rankTab === 'targets'
                      ? copy.ranking.emptyTargets
                      : copy.ranking.emptyModels
                  }
                />
              </section>
            </div>

            {/* Section 4: Visitor Environment & Sources */}
            <section className="as-section">
              <div className="as-section-head">
                <div>
                  <h2>
                    <span className="as-section-num">04</span>
                    {copy.sections.envTitle}
                  </h2>
                  <p>{copy.sections.envSub}</p>
                </div>
              </div>

              <div className="as-env-grid">
                <article className="as-card">
                  <div className="as-card-head">
                    <h3>{copy.env.devices}</h3>
                  </div>
                  <DonutChart
                    items={deviceDonutItems}
                    centerLabel={copy.env.total}
                    centerValue={deviceTotal.toLocaleString()}
                    emptyText={copy.env.empty}
                    compact
                  />
                </article>

                <article className="as-card">
                  <div className="as-card-head">
                    <h3>{copy.env.languages}</h3>
                  </div>
                  <DonutChart
                    items={languageDonutItems}
                    centerLabel={copy.env.total}
                    centerValue={languageTotal.toLocaleString()}
                    emptyText={copy.env.empty}
                    compact
                  />
                </article>

                <article className="as-card">
                  <div className="as-card-head">
                    <h3>{copy.env.countries}</h3>
                  </div>
                  <HorizontalBarList
                    items={countryBarItems}
                    showRank
                    emptyText={copy.env.empty}
                  />
                </article>

                <article className="as-card">
                  <div className="as-card-head">
                    <h3>{copy.env.referrers}</h3>
                  </div>
                  <HorizontalBarList
                    items={referrerBarItems}
                    showRank
                    emptyText={copy.env.empty}
                  />
                </article>
              </div>
            </section>
          </div>
        )}
      </div>
    </main>
  )
}
