import type { AppCopy, Language } from '../../i18n'
import type { ArenaTiming, RunMode } from './types'

export interface DebugDrawerProps {
  language: Language
  copy: AppCopy
  runMode: RunMode
  timing: ArenaTiming
  logs: string[]
  onClose: () => void
}

export function DebugDrawer({ language, copy, runMode, timing, logs, onClose }: DebugDrawerProps) {
  return (
    <div className={`debug-drawer${runMode === 'headless' ? ' full-width' : ''}`}>
      <div className="debug-drawer-head">
        <span>{copy.debugTitle}</span>
        <button
          type="button"
          className="debug-drawer-close"
          onClick={onClose}
          aria-label={language === 'zh' ? '关闭调试抽屉' : 'Close debug drawer'}
        >
          ×
        </button>
      </div>
      <div className="debug-drawer-body">
        <div className="metric-card">
          <small>{copy.redWorker}</small>
          <strong>
            {timing.red.elapsedMs.toFixed(1)} <em>{copy.msUnit}</em>
          </strong>
          <span>
            {copy.peak} {timing.red.peakMs.toFixed(1)}
            {copy.msUnit} · {copy.timeout} {timing.timeout.red}
          </span>
        </div>
        <div className="metric-card blue-card">
          <small>{copy.blueWorker}</small>
          <strong>
            {timing.blue.elapsedMs.toFixed(1)} <em>{copy.msUnit}</em>
          </strong>
          <span>
            {copy.peak} {timing.blue.peakMs.toFixed(1)}
            {copy.msUnit} · {copy.timeout} {timing.timeout.blue}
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
  )
}
