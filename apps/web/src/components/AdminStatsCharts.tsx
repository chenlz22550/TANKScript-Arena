import { useId, useMemo, useState } from 'react'

export interface TrendPoint {
  bucket: string
  pv: number
  uv: number
  newUv: number
}

export interface TrendAreaChartProps {
  data: TrendPoint[]
  granularity: 'hour' | 'day'
  labels: {
    pv: string
    uv: string
    newUv: string
    empty: string
  }
}

function niceAxisCeiling(maxVal: number): number {
  if (maxVal <= 0) return 4
  if (maxVal <= 4) return 4
  const magnitude = Math.pow(10, Math.floor(Math.log10(maxVal)))
  const normalized = maxVal / magnitude
  let step = 1
  if (normalized <= 1.2) step = 1.2
  else if (normalized <= 1.5) step = 1.5
  else if (normalized <= 2) step = 2
  else if (normalized <= 2.5) step = 2.5
  else if (normalized <= 3) step = 3
  else if (normalized <= 4) step = 4
  else if (normalized <= 5) step = 5
  else if (normalized <= 6) step = 6
  else if (normalized <= 8) step = 8
  else step = 10
  return Math.ceil(step * magnitude)
}

function formatAxisNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (n >= 10_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k`
  return String(Math.round(n))
}

function formatBucketShort(bucket: string, granularity: 'hour' | 'day'): string {
  if (granularity === 'hour') return bucket
  // YYYY-MM-DD -> MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(bucket)) return bucket.slice(5)
  return bucket
}

interface ChartCoord {
  x: number
  y: number
}

/**
 * Generates a smooth SVG path using Fritsch-Carlson monotone cubic interpolation
 * so curves never overshoot below the baseline or above local extrema.
 */
function buildMonotonePath(points: ChartCoord[]): string {
  const n = points.length
  if (n === 0) return ''
  if (n === 1) return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`
  if (n === 2) {
    return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)} L ${points[1].x.toFixed(2)} ${points[1].y.toFixed(2)}`
  }

  const dx: number[] = new Array(n - 1)
  const slopes: number[] = new Array(n - 1)
  for (let i = 0; i < n - 1; i++) {
    dx[i] = points[i + 1].x - points[i].x
    slopes[i] = dx[i] === 0 ? 0 : (points[i + 1].y - points[i].y) / dx[i]
  }

  const tangents: number[] = new Array(n)
  tangents[0] = slopes[0]
  tangents[n - 1] = slopes[n - 2]
  for (let i = 1; i < n - 1; i++) {
    if (slopes[i - 1] * slopes[i] <= 0) {
      tangents[i] = 0
    } else {
      tangents[i] = (slopes[i - 1] + slopes[i]) / 2
    }
  }

  for (let i = 0; i < n - 1; i++) {
    if (slopes[i] === 0) {
      tangents[i] = 0
      tangents[i + 1] = 0
    } else {
      const a = tangents[i] / slopes[i]
      const b = tangents[i + 1] / slopes[i]
      const h = Math.hypot(a, b)
      if (h > 3) {
        const scale = 3 / h
        tangents[i] = scale * a * slopes[i]
        tangents[i + 1] = scale * b * slopes[i]
      }
    }
  }

  let d = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`
  for (let i = 0; i < n - 1; i++) {
    const seg = dx[i] / 3
    const cp1x = points[i].x + seg
    const cp1y = points[i].y + tangents[i] * seg
    const cp2x = points[i + 1].x - seg
    const cp2y = points[i + 1].y - tangents[i + 1] * seg
    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${points[i + 1].x.toFixed(2)} ${points[i + 1].y.toFixed(2)}`
  }
  return d
}

function buildAreaPath(points: ChartCoord[], baselineY: number): string {
  if (points.length === 0) return ''
  const line = buildMonotonePath(points)
  const first = points[0]
  const last = points[points.length - 1]
  return `${line} L ${last.x.toFixed(2)} ${baselineY.toFixed(2)} L ${first.x.toFixed(2)} ${baselineY.toFixed(2)} Z`
}

export function TrendAreaChart({ data, granularity, labels }: TrendAreaChartProps) {
  const uid = useId().replace(/:/g, '')
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  const width = 720
  const height = 248
  const padLeft = 44
  const padRight = 18
  const padTop = 18
  const padBottom = 34
  const plotW = width - padLeft - padRight
  const plotH = height - padTop - padBottom
  const baselineY = padTop + plotH

  const hasNonZero = useMemo(() => data.some((d) => d.pv > 0 || d.uv > 0), [data])

  const maxVal = useMemo(() => {
    let m = 0
    for (const d of data) {
      if (d.pv > m) m = d.pv
      if (d.uv > m) m = d.uv
    }
    return niceAxisCeiling(m)
  }, [data])

  const yTicks = useMemo(() => {
    return [0, 0.25, 0.5, 0.75, 1].map((ratio) => ({
      ratio,
      value: Math.round(maxVal * ratio),
      y: baselineY - plotH * ratio,
    }))
  }, [maxVal, baselineY, plotH])

  const { pvPoints, uvPoints } = useMemo(() => {
    const n = data.length
    if (n === 0) return { pvPoints: [] as ChartCoord[], uvPoints: [] as ChartCoord[] }

    const toX = (i: number) => (n === 1 ? padLeft + plotW / 2 : padLeft + (plotW * i) / (n - 1))
    const toY = (v: number) => baselineY - (Math.max(0, v) / maxVal) * plotH

    return {
      pvPoints: data.map((d, i) => ({ x: toX(i), y: toY(d.pv) })),
      uvPoints: data.map((d, i) => ({ x: toX(i), y: toY(d.uv) })),
    }
  }, [data, maxVal, padLeft, plotW, plotH, baselineY])

  const pvLinePath = useMemo(() => buildMonotonePath(pvPoints), [pvPoints])
  const pvAreaPath = useMemo(() => buildAreaPath(pvPoints, baselineY), [pvPoints, baselineY])
  const uvLinePath = useMemo(() => buildMonotonePath(uvPoints), [uvPoints])
  const uvAreaPath = useMemo(() => buildAreaPath(uvPoints, baselineY), [uvPoints, baselineY])

  const xLabelIndices = useMemo(() => {
    const n = data.length
    if (n === 0) return new Set<number>()
    if (n <= 8) return new Set(Array.from({ length: n }, (_, i) => i))
    const maxLabels = granularity === 'hour' ? 8 : 7
    const step = Math.ceil((n - 1) / (maxLabels - 1))
    const set = new Set<number>()
    for (let i = 0; i < n; i += step) set.add(i)
    set.add(n - 1)
    return set
  }, [data.length, granularity])

  if (data.length === 0) {
    return <div className="as-chart-empty">{labels.empty}</div>
  }

  const activePoint = hoverIdx !== null && hoverIdx < data.length ? data[hoverIdx] : null
  const activePvCoord = hoverIdx !== null && hoverIdx < pvPoints.length ? pvPoints[hoverIdx] : null
  const activeUvCoord = hoverIdx !== null && hoverIdx < uvPoints.length ? uvPoints[hoverIdx] : null

  const tooltipLeftPercent =
    activePvCoord !== null ? (activePvCoord.x / width) * 100 : 50
  const tooltipAlignRight = tooltipLeftPercent > 66

  const pvGradId = `as-pv-grad-${uid}`
  const uvGradId = `as-uv-grad-${uid}`

  return (
    <div className="as-trend-wrap" onMouseLeave={() => setHoverIdx(null)}>
      <div className="as-chart-legend-row">
        <span className="as-legend-item">
          <i className="as-legend-swatch is-pv" />
          <span>{labels.pv}</span>
        </span>
        <span className="as-legend-item">
          <i className="as-legend-swatch is-uv" />
          <span>{labels.uv}</span>
        </span>
        {!hasNonZero && <span className="as-legend-muted">{labels.empty}</span>}
      </div>

      <div className="as-svg-stage">
        <svg
          className="as-trend-svg"
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`${labels.pv} / ${labels.uv}`}
        >
          <defs>
            <linearGradient id={pvGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.34" />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.02" />
            </linearGradient>
            <linearGradient id={uvGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--green)" stopOpacity="0.28" />
              <stop offset="100%" stopColor="var(--green)" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {/* Horizontal grid lines & Y axis labels */}
          {yTicks.map((tick) => (
            <g key={tick.ratio}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={tick.y}
                y2={tick.y}
                className={tick.ratio === 0 ? 'as-axis-base' : 'as-grid-line'}
              />
              <text x={padLeft - 8} y={tick.y + 3.5} textAnchor="end" className="as-axis-label">
                {formatAxisNumber(tick.value)}
              </text>
            </g>
          ))}

          {/* Area fills */}
          {pvPoints.length > 1 && <path d={pvAreaPath} fill={`url(#${pvGradId})`} />}
          {uvPoints.length > 1 && <path d={uvAreaPath} fill={`url(#${uvGradId})`} />}

          {/* Curves */}
          {pvPoints.length > 1 && <path d={pvLinePath} className="as-line-pv" fill="none" />}
          {uvPoints.length > 1 && <path d={uvLinePath} className="as-line-uv" fill="none" />}

          {/* Single-point markers if only 1 bucket */}
          {pvPoints.length === 1 && (
            <>
              <circle cx={pvPoints[0].x} cy={pvPoints[0].y} r={4.5} className="as-dot-pv" />
              <circle cx={uvPoints[0].x} cy={uvPoints[0].y} r={4.5} className="as-dot-uv" />
            </>
          )}

          {/* Subtle static dots for small series */}
          {pvPoints.length > 1 &&
            pvPoints.length <= 14 &&
            pvPoints.map((pt, i) => (
              <g key={`dots-${i}`}>
                <circle cx={pt.x} cy={pt.y} r={2.4} className="as-dot-pv-subtle" />
                <circle cx={uvPoints[i].x} cy={uvPoints[i].y} r={2.4} className="as-dot-uv-subtle" />
              </g>
            ))}

          {/* Hover crosshair & highlighted dots */}
          {activePvCoord && activeUvCoord && (
            <g className="as-hover-layer">
              <line
                x1={activePvCoord.x}
                x2={activePvCoord.x}
                y1={padTop}
                y2={baselineY}
                className="as-crosshair"
              />
              <circle cx={activePvCoord.x} cy={activePvCoord.y} r={5} className="as-dot-pv" />
              <circle cx={activeUvCoord.x} cy={activeUvCoord.y} r={5} className="as-dot-uv" />
            </g>
          )}

          {/* X axis labels */}
          {data.map((d, i) => {
            if (!xLabelIndices.has(i)) return null
            const pt = pvPoints[i]
            if (!pt) return null
            const anchor =
              i === 0 ? 'start' : i === data.length - 1 && data.length > 1 ? 'end' : 'middle'
            return (
              <text
                key={`x-${d.bucket}-${i}`}
                x={pt.x}
                y={height - 10}
                textAnchor={anchor}
                className="as-axis-label"
              >
                {formatBucketShort(d.bucket, granularity)}
              </text>
            )
          })}

          {/* Invisible interactive hover hit columns */}
          {pvPoints.map((pt, i) => {
            const prevX = i === 0 ? padLeft : (pvPoints[i - 1].x + pt.x) / 2
            const nextX =
              i === pvPoints.length - 1 ? width - padRight : (pt.x + pvPoints[i + 1].x) / 2
            const colW = Math.max(4, nextX - prevX)
            return (
              <rect
                key={`hit-${i}`}
                x={prevX}
                y={padTop}
                width={colW}
                height={plotH}
                fill="transparent"
                className="as-hit-col"
                onMouseEnter={() => setHoverIdx(i)}
                onClick={() => setHoverIdx(i)}
              />
            )
          })}
        </svg>

        {activePoint && activePvCoord && (
          <div
            className={`as-tooltip${tooltipAlignRight ? ' is-right' : ''}`}
            style={{ left: `${tooltipLeftPercent}%` }}
          >
            <div className="as-tooltip-title">{activePoint.bucket}</div>
            <div className="as-tooltip-row">
              <span className="as-tooltip-key">
                <i className="as-legend-swatch is-pv" />
                {labels.pv}
              </span>
              <strong>{activePoint.pv.toLocaleString()}</strong>
            </div>
            <div className="as-tooltip-row">
              <span className="as-tooltip-key">
                <i className="as-legend-swatch is-uv" />
                {labels.uv}
              </span>
              <strong>{activePoint.uv.toLocaleString()}</strong>
            </div>
            <div className="as-tooltip-row">
              <span className="as-tooltip-key">
                <i className="as-legend-swatch is-new" />
                {labels.newUv}
              </span>
              <strong>{activePoint.newUv.toLocaleString()}</strong>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export interface DonutChartItem {
  key: string
  label: string
  count: number
  share: number
  color: string
}

export interface DonutChartProps {
  items: DonutChartItem[]
  centerLabel: string
  centerValue: string
  emptyText: string
  compact?: boolean
}

export function DonutChart({
  items,
  centerLabel,
  centerValue,
  emptyText,
  compact = false,
}: DonutChartProps) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)

  const total = useMemo(() => items.reduce((acc, item) => acc + Math.max(0, item.count), 0), [items])
  const activeItem = useMemo(
    () => (hoveredKey ? items.find((i) => i.key === hoveredKey) ?? null : null),
    [hoveredKey, items],
  )

  const size = compact ? 132 : 156
  const strokeWidth = compact ? 18 : 22
  const radius = (size - strokeWidth) / 2 - 4
  const circumference = 2 * Math.PI * radius
  const cx = size / 2
  const cy = size / 2

  const arcs = useMemo(() => {
    if (total <= 0) return []
    const nonZero = items.filter((item) => item.count > 0)
    const gap = nonZero.length > 1 ? Math.min(3, circumference * 0.012) : 0
    let offset = 0
    return nonZero.map((item) => {
      const frac = item.count / total
      const rawLen = frac * circumference
      const segLen = Math.max(1.5, rawLen - gap)
      const dashOffset = -offset
      offset += rawLen
      return {
        item,
        segLen,
        dashOffset,
      }
    })
  }, [items, total, circumference])

  const displayCenterValue = activeItem
    ? `${(activeItem.share * 100).toFixed(activeItem.share >= 0.1 || activeItem.share === 0 ? 0 : 1)}%`
    : centerValue
  const displayCenterLabel = activeItem ? activeItem.label : centerLabel

  return (
    <div className={`as-donut-layout${compact ? ' is-compact' : ''}`}>
      <div className="as-donut-svg-box">
        <svg
          className="as-donut-svg"
          viewBox={`0 0 ${size} ${size}`}
          width={size}
          height={size}
          role="img"
          aria-label={centerLabel}
        >
          <circle
            cx={cx}
            cy={cy}
            r={radius}
            fill="none"
            className="as-donut-track"
            strokeWidth={strokeWidth}
          />
          <g transform={`rotate(-90 ${cx} ${cy})`}>
            {arcs.map(({ item, segLen, dashOffset }) => {
              const isActive = hoveredKey === item.key
              const isDimmed = hoveredKey !== null && !isActive
              return (
                <circle
                  key={item.key}
                  cx={cx}
                  cy={cy}
                  r={radius}
                  fill="none"
                  stroke={item.color}
                  strokeWidth={isActive ? strokeWidth + 3.5 : strokeWidth}
                  strokeDasharray={`${segLen} ${Math.max(0, circumference - segLen)}`}
                  strokeDashoffset={dashOffset}
                  strokeLinecap="butt"
                  className={`as-donut-arc${isDimmed ? ' is-dimmed' : ''}`}
                  onMouseEnter={() => setHoveredKey(item.key)}
                  onMouseLeave={() => setHoveredKey(null)}
                />
              )
            })}
          </g>
        </svg>
        <div className="as-donut-center" aria-hidden="true">
          <strong>{displayCenterValue}</strong>
          <span title={displayCenterLabel}>{displayCenterLabel}</span>
        </div>
      </div>

      {total <= 0 ? (
        <div className="as-donut-empty">{emptyText}</div>
      ) : (
        <ul className="as-donut-legend">
          {items.map((item) => {
            const isActive = hoveredKey === item.key
            const pct = (item.share * 100).toFixed(item.share > 0 && item.share < 0.01 ? 1 : 0)
            return (
              <li
                key={item.key}
                className={`as-donut-legend-item${isActive ? ' is-active' : ''}`}
                onMouseEnter={() => setHoveredKey(item.key)}
                onMouseLeave={() => setHoveredKey(null)}
              >
                <span className="as-donut-dot" style={{ background: item.color }} />
                <span className="as-donut-label" title={item.label}>
                  {item.label}
                </span>
                <span className="as-donut-count">{item.count.toLocaleString()}</span>
                <span className="as-donut-pct">{pct}%</span>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export interface HorizontalBarSegment {
  key: string
  label: string
  value: number
  color: string
}

export interface HorizontalBarItem {
  key: string
  label: string
  sublabel?: string
  badge?: string
  badgeClass?: string
  count: number
  share?: number
  color?: string
  segments?: HorizontalBarSegment[]
  detailText?: string
}

export interface HorizontalBarListProps {
  items: HorizontalBarItem[]
  emptyText: string
  showRank?: boolean
  maxCount?: number
  countSuffix?: string
}

export function HorizontalBarList({
  items,
  emptyText,
  showRank = false,
  maxCount,
  countSuffix = '',
}: HorizontalBarListProps) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)

  const computedMax = useMemo(() => {
    if (typeof maxCount === 'number' && maxCount > 0) return maxCount
    let m = 0
    for (const item of items) {
      if (item.count > m) m = item.count
    }
    return m
  }, [items, maxCount])

  if (items.length === 0) {
    return <div className="as-bar-empty">{emptyText}</div>
  }

  return (
    <div className="as-bar-list">
      {items.map((item, idx) => {
        const ratio = computedMax > 0 ? Math.min(1, item.count / computedMax) : 0
        const barWidthPct = item.count > 0 ? Math.max(2, ratio * 100) : 0
        const isHovered = hoveredKey === item.key
        const sharePct =
          typeof item.share === 'number'
            ? `${(item.share * 100).toFixed(item.share > 0 && item.share < 0.1 ? 1 : 0)}%`
            : null

        let segmentRects: Array<{ key: string; x: number; w: number; color: string; title: string }> = []
        if (item.segments && item.segments.length > 0 && item.count > 0) {
          let cursor = 0
          segmentRects = item.segments
            .filter((seg) => seg.value > 0)
            .map((seg) => {
              const segW = (seg.value / item.count) * barWidthPct
              const rect = {
                key: seg.key,
                x: cursor,
                w: segW,
                color: seg.color,
                title: `${seg.label}: ${seg.value.toLocaleString()}`,
              }
              cursor += segW
              return rect
            })
        }

        return (
          <div
            key={item.key}
            className={`as-bar-row${isHovered ? ' is-hovered' : ''}`}
            onMouseEnter={() => setHoveredKey(item.key)}
            onMouseLeave={() => setHoveredKey(null)}
          >
            <div className="as-bar-head">
              <div className="as-bar-title-group">
                {showRank && (
                  <span className={`as-rank-pill${idx < 3 ? ` is-top-${idx + 1}` : ''}`}>
                    #{idx + 1}
                  </span>
                )}
                <span className="as-bar-label" title={item.label}>
                  {item.label}
                </span>
                {item.badge && (
                  <span className={`as-model-tag ${item.badgeClass ?? ''}`} title={item.badge}>
                    {item.badge}
                  </span>
                )}
                {item.sublabel && <span className="as-bar-sublabel">{item.sublabel}</span>}
              </div>

              <div className="as-bar-metrics">
                {item.detailText && <span className="as-bar-detail">{item.detailText}</span>}
                <strong className="as-bar-count">
                  {item.count.toLocaleString()}
                  {countSuffix}
                </strong>
                {sharePct !== null && <span className="as-bar-share">{sharePct}</span>}
              </div>
            </div>

            <div className="as-bar-track-wrap">
              <svg
                className="as-bar-svg"
                viewBox="0 0 100 8"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <rect x="0" y="0" width="100" height="8" rx="3" className="as-bar-bg" />
                {segmentRects.length > 0 ? (
                  segmentRects.map((rect) => (
                    <rect
                      key={rect.key}
                      x={rect.x}
                      y="0"
                      width={Math.max(0.5, rect.w)}
                      height="8"
                      fill={rect.color}
                    >
                      <title>{rect.title}</title>
                    </rect>
                  ))
                ) : barWidthPct > 0 ? (
                  <rect
                    x="0"
                    y="0"
                    width={barWidthPct}
                    height="8"
                    rx="3"
                    fill={item.color ?? 'var(--accent)'}
                  />
                ) : null}
              </svg>
            </div>
          </div>
        )
      })}
    </div>
  )
}
