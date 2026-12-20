import { useEffect, useMemo, useRef, useState } from 'react'
import { runSandboxBenchmark } from '../../sandboxBenchmark'
import type { SandboxBenchmarkLog, SandboxBenchmarkResult } from '../../sandboxBenchmark'
import type { SampleScriptItem } from './ScriptSidebar'
import type { WorkbenchToolsCopy } from './workbenchToolsCopy'

export interface UseBenchmarkTabOptions {
  code: string
  hasCode: boolean
  samples: SampleScriptItem[]
  copy: WorkbenchToolsCopy
  onErrorLineChange?: (line: number | null) => void
  onNotify?: (message: string) => void
}

export function useBenchmarkTabState({
  code,
  hasCode,
  samples,
  copy,
  onErrorLineChange,
  onNotify,
}: UseBenchmarkTabOptions) {
  const [benchRunning, setBenchRunning] = useState(false)
  const [benchTargetTicks, setBenchTargetTicks] = useState<1 | 100 | 300>(1)
  const [benchProgress, setBenchProgress] = useState({ tick: 0, total: 1 })
  const [benchResult, setBenchResult] = useState<SandboxBenchmarkResult | null>(null)
  const [benchLogs, setBenchLogs] = useState<SandboxBenchmarkLog[]>([])
  const [logFilter, setLogFilter] = useState('')
  const benchAbortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    return () => {
      benchAbortRef.current?.abort()
    }
  }, [])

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

  const clearLogs = () => {
    setBenchLogs([])
    setLogFilter('')
  }

  return {
    benchRunning,
    benchTargetTicks,
    benchProgress,
    benchResult,
    benchLogs,
    logFilter,
    setLogFilter,
    filteredLogs,
    handleRunBenchmark,
    handleCancelBenchmark,
    clearLogs,
  }
}

export type BenchmarkTabState = ReturnType<typeof useBenchmarkTabState>

export interface BenchmarkTabProps {
  copy: WorkbenchToolsCopy
  hasCode: boolean
  state: BenchmarkTabState
  onJumpToLine: (line: number) => void
}

export function BenchmarkTab({ copy, hasCode, state, onJumpToLine }: BenchmarkTabProps) {
  const {
    benchRunning,
    benchTargetTicks,
    benchProgress,
    benchResult,
    benchLogs,
    logFilter,
    setLogFilter,
    filteredLogs,
    handleRunBenchmark,
    handleCancelBenchmark,
    clearLogs,
  } = state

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
            onClick={clearLogs}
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
  )
}
