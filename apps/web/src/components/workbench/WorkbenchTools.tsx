import { useState } from 'react'
import type { LeagueEntrant } from '@tankscript/engine'
import type { SampleScriptItem } from './ScriptSidebar'
import { WORKBENCH_TOOLS_COPY } from './workbenchToolsCopy'
import { PromptTab, usePromptTabState } from './PromptTab'
import { BenchmarkTab, useBenchmarkTabState } from './BenchmarkTab'
import { TrialTab, useTrialTabState } from './TrialTab'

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
  const copy = WORKBENCH_TOOLS_COPY[language]
  const hasCode = code.trim().length > 0
  const [activeTab, setActiveTab] = useState<WorkbenchToolTab>('prompt')

  const promptState = usePromptTabState({ language, copy, onNotify })
  const benchmarkState = useBenchmarkTabState({
    code,
    hasCode,
    samples,
    copy,
    onErrorLineChange,
    onNotify,
  })
  const trialState = useTrialTabState({
    language,
    code,
    hasCode,
    scriptName,
    modelName,
    samples,
    leaderboard,
    copy,
    onNotify,
  })

  const benchDotState = benchmarkState.benchResult
    ? benchmarkState.benchResult.ok
      ? 'ok'
      : 'err'
    : null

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
          <PromptTab copy={copy} state={promptState} />
        )}

        {activeTab === 'benchmark' && (
          <BenchmarkTab
            copy={copy}
            hasCode={hasCode}
            state={benchmarkState}
            onJumpToLine={onJumpToLine}
          />
        )}

        {activeTab === 'trial' && (
          <TrialTab
            copy={copy}
            hasCode={hasCode}
            samples={samples}
            state={trialState}
            onOpenGauntlet={onOpenGauntlet}
            onReplayMatch={onReplayMatch}
          />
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
