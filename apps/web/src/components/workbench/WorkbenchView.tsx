import { useCallback, useEffect, useMemo, useState } from 'react'
import type { LeagueEntrant } from '@tankscript/engine'
import { SCRIPT_TEMPLATE } from '@tankscript/engine'
import type { ScriptLibraryApi } from '../../hooks/useScriptLibrary'
import { classifyModelFamily, parseScriptMeta } from '../../scriptMeta'
import { CodeEditor } from './CodeEditor'
import type { CodeEditorJumpTarget } from './CodeEditor'
import { ScriptSidebar } from './ScriptSidebar'
import type { SampleScriptItem } from './ScriptSidebar'
import { WorkbenchTools } from './WorkbenchTools'
import type { WorkbenchLeaderboardEntry } from './WorkbenchTools'
import './workbench.css'

export type { SampleScriptItem, WorkbenchLeaderboardEntry }

export interface WorkbenchViewProps {
  language: 'zh' | 'en'
  library: ScriptLibraryApi
  samples: SampleScriptItem[]
  appliedScript: string
  leaderboard: WorkbenchLeaderboardEntry[]
  onDeploy3D: (code: string, scriptName: string) => void
  onDeployHeadless: (code: string, scriptName: string) => void
  onOpenGauntlet: (code: string, scriptName: string) => void
  onReplayMatch: (red: LeagueEntrant, blue: LeagueEntrant) => void
  onNotify?: (message: string) => void
}

const COPY = {
  zh: {
    untitled: '未命名脚本',
    officialModel: '官方脚本',
    badgeDeployed: '● 出战中',
    badgePending: '● 未部署修改',
    badgeReady: '○ 已就绪',
    badgeReadOnly: '只读示例',
    metaHint: '首行可加 // @model / @effort / @date / @script',
    readonlyBanner: '当前为官方只读示例预览，克隆到草稿即可自由修改',
    cloneToEdit: '克隆到草稿并编辑',
    emptyLead: '当前脚本为空',
    emptyDesc: '复制右侧 AI 提示词让大模型生成脚本后直接粘贴，或快速从模板/示例起步：',
    pasteClipboard: '📋 一键粘贴剪贴板',
    insertTemplate: '+ 填入最小骨架',
    cloneSampleBtn: '克隆官方示例',
    editorPlaceholder: '在此粘贴或编写 JavaScript 战术脚本（需定义 function onTick(state) { ... }）…',
    linesUnit: '行',
    savedLocal: '本地草稿自动保存',
    pendingLocal: '相对战场有未部署修改',
    deployedLocal: '与当前战场脚本一致',
    pasteOverwrite: '📋 粘贴覆盖',
    clearBtn: '清空',
    pasteDenied: '无法访问剪贴板，请直接在编辑器中按 Ctrl/Cmd + V 粘贴',
    pasteEmpty: '剪贴板为空，请先复制 AI 生成的脚本代码',
    pastedOk: '已从剪贴板载入脚本',
    clonedOk: '已克隆到我的草稿',
    importedOk: '已导入脚本文件',
    clearedOk: '已清空当前草稿内容',
  },
  en: {
    untitled: 'Untitled Script',
    officialModel: 'Official',
    badgeDeployed: '● Deployed',
    badgePending: '● Unapplied edits',
    badgeReady: '○ Ready',
    badgeReadOnly: 'Read-Only Sample',
    metaHint: 'Add // @model / @effort / @date / @script on top',
    readonlyBanner: 'Previewing read-only official sample — clone to drafts to edit',
    cloneToEdit: 'Clone to Drafts',
    emptyLead: 'Script is empty',
    emptyDesc: 'Copy the AI Prompt on the right to generate a tactic, paste from clipboard, or start from a template:',
    pasteClipboard: '📋 Paste Clipboard',
    insertTemplate: '+ Insert Skeleton',
    cloneSampleBtn: 'Clone Official Sample',
    editorPlaceholder: 'Paste or write your JavaScript tactic here (must define function onTick(state) { ... })…',
    linesUnit: 'lines',
    savedLocal: 'Auto-saved locally',
    pendingLocal: 'Modified vs deployed arena script',
    deployedLocal: 'Matches deployed arena script',
    pasteOverwrite: '📋 Paste',
    clearBtn: 'Clear',
    pasteDenied: 'Clipboard blocked — press Ctrl/Cmd + V inside the editor',
    pasteEmpty: 'Clipboard is empty — copy a script first',
    pastedOk: 'Script loaded from clipboard',
    clonedOk: 'Cloned to My Drafts',
    importedOk: 'Imported script file',
    clearedOk: 'Cleared current draft',
  },
} as const

function formatByteSize(text: string): string {
  const bytes = new TextEncoder().encode(text).length
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}

export function WorkbenchView({
  language,
  library,
  samples,
  appliedScript,
  leaderboard,
  onDeploy3D,
  onDeployHeadless,
  onOpenGauntlet,
  onReplayMatch,
  onNotify,
}: WorkbenchViewProps) {
  const copy = COPY[language]
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [previewSample, setPreviewSample] = useState<SampleScriptItem | null>(null)
  const [errorLine, setErrorLine] = useState<number | null>(null)
  const [jumpToLine, setJumpToLine] = useState<CodeEditorJumpTarget | null>(null)

  const {
    drafts,
    activeId,
    activeDraft,
    selectDraft,
    createDraft,
    updateDraftCode,
    renameDraft,
    duplicateDraft,
    deleteDraft,
    cloneSample,
    importFile,
    exportDraft,
  } = library

  const isReadOnly = previewSample !== null
  const displayedCode = previewSample ? previewSample.code : (activeDraft?.code ?? '')
  const displayedName = previewSample
    ? previewSample.name
    : (activeDraft?.name ?? copy.untitled)

  const hasCode = displayedCode.trim().length > 0
  const hasApplied = appliedScript.trim().length > 0
  const isDeployed = hasCode && hasApplied && displayedCode === appliedScript
  const isPending = hasCode && hasApplied && displayedCode !== appliedScript

  const parsedMeta = useMemo(() => parseScriptMeta(displayedCode), [displayedCode])
  const detectedModel = parsedMeta.model ?? (previewSample ? copy.officialModel : null)
  const modelFamily = classifyModelFamily(detectedModel)
  const resolvedScriptName = parsedMeta.scriptName || displayedName

  const lineCount = useMemo(() => {
    if (!displayedCode) return 0
    return displayedCode.split('\n').length
  }, [displayedCode])

  const byteSizeLabel = useMemo(() => formatByteSize(displayedCode), [displayedCode])

  // Clear stale error highlight when switching documents
  useEffect(() => {
    setErrorLine(null)
  }, [activeId, previewSample?.name])

  const handleSelectDraft = useCallback(
    (id: string) => {
      setPreviewSample(null)
      selectDraft(id)
    },
    [selectDraft],
  )

  const handleCreateDraft = useCallback(() => {
    setPreviewSample(null)
    createDraft()
  }, [createDraft])

  const handleCloneSample = useCallback(
    (sample: SampleScriptItem) => {
      cloneSample(sample.name, sample.code)
      setPreviewSample(null)
      onNotify?.(`${copy.clonedOk} · ${sample.name}`)
    },
    [cloneSample, copy.clonedOk, onNotify],
  )

  const handleImportFile = useCallback(
    (fileName: string, content: string) => {
      importFile(fileName, content)
      setPreviewSample(null)
      onNotify?.(`${copy.importedOk} · ${fileName}`)
    },
    [copy.importedOk, importFile, onNotify],
  )

  const handleExportCurrent = useCallback(() => {
    if (!hasCode) return
    exportDraft({ name: resolvedScriptName, code: displayedCode })
  }, [displayedCode, exportDraft, hasCode, resolvedScriptName])

  const handleEditorChange = useCallback(
    (next: string) => {
      if (previewSample) return
      setErrorLine(null)
      if (activeDraft) {
        updateDraftCode(activeDraft.id, next)
      } else if (next.length > 0) {
        createDraft({ code: next })
      }
    },
    [activeDraft, createDraft, previewSample, updateDraftCode],
  )

  const handlePasteFromClipboard = useCallback(async () => {
    if (!navigator.clipboard?.readText) {
      onNotify?.(copy.pasteDenied)
      return
    }
    try {
      const clip = await navigator.clipboard.readText()
      if (!clip.trim()) {
        onNotify?.(copy.pasteEmpty)
        return
      }
      setErrorLine(null)
      if (previewSample || !activeDraft) {
        createDraft({ code: clip })
        setPreviewSample(null)
      } else {
        updateDraftCode(activeDraft.id, clip)
      }
      onNotify?.(copy.pastedOk)
    } catch {
      onNotify?.(copy.pasteDenied)
    }
  }, [activeDraft, copy.pasteDenied, copy.pasteEmpty, copy.pastedOk, createDraft, onNotify, previewSample, updateDraftCode])

  const handleInsertSkeleton = useCallback(() => {
    setErrorLine(null)
    if (previewSample || !activeDraft) {
      createDraft({ code: SCRIPT_TEMPLATE })
      setPreviewSample(null)
    } else {
      updateDraftCode(activeDraft.id, SCRIPT_TEMPLATE)
    }
  }, [activeDraft, createDraft, previewSample, updateDraftCode])

  const handleClearCode = useCallback(() => {
    if (previewSample || !activeDraft) return
    setErrorLine(null)
    updateDraftCode(activeDraft.id, '')
    onNotify?.(copy.clearedOk)
  }, [activeDraft, copy.clearedOk, onNotify, previewSample, updateDraftCode])

  const handleJumpToLine = useCallback((line: number) => {
    setErrorLine(line)
    setJumpToLine((prev) => ({ line, seq: (prev?.seq ?? 0) + 1 }))
  }, [])

  return (
    <div className="wb-root">
      <ScriptSidebar
        language={language}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
        drafts={drafts}
        activeDraftId={activeId}
        previewSampleName={previewSample?.name ?? null}
        appliedScript={appliedScript}
        samples={samples}
        canExport={hasCode}
        onSelectDraft={handleSelectDraft}
        onCreateDraft={handleCreateDraft}
        onRenameDraft={renameDraft}
        onDuplicateDraft={(id) => {
          setPreviewSample(null)
          duplicateDraft(id)
        }}
        onDeleteDraft={deleteDraft}
        onPreviewSample={(sample) => setPreviewSample(sample)}
        onCloneSample={handleCloneSample}
        onImportFile={handleImportFile}
        onExportCurrent={handleExportCurrent}
      />

      <main className="wb-main">
        {/* Compact top metadata bar */}
        <div className="wb-meta-bar">
          <div className="wb-meta-left">
            <span className="wb-doc-title" title={resolvedScriptName}>
              {resolvedScriptName}
            </span>
            {detectedModel && (
              <span className={`wb-badge family-${modelFamily}`} title={detectedModel}>
                {detectedModel}
              </span>
            )}
            {parsedMeta.effort && <span className="wb-badge">{parsedMeta.effort}</span>}
            {parsedMeta.generatedDate && <span className="wb-badge">{parsedMeta.generatedDate}</span>}
          </div>

          <div className="wb-meta-right">
            {hasCode && !detectedModel && !previewSample && (
              <span className="wb-meta-hint">{copy.metaHint}</span>
            )}
            {isReadOnly && <span className="wb-badge wb-badge-readonly">{copy.badgeReadOnly}</span>}
            {isDeployed ? (
              <span className="wb-badge wb-badge-live">{copy.badgeDeployed}</span>
            ) : isPending ? (
              <span className="wb-badge wb-badge-pending">{copy.badgePending}</span>
            ) : hasCode ? (
              <span className="wb-badge">{copy.badgeReady}</span>
            ) : null}
          </div>
        </div>

        {/* Read-only sample preview notice */}
        {previewSample && (
          <div className="wb-readonly-banner">
            <span>{copy.readonlyBanner}</span>
            <button
              type="button"
              className="wb-btn wb-btn-accent"
              onClick={() => handleCloneSample(previewSample)}
            >
              {copy.cloneToEdit}
            </button>
          </div>
        )}

        {/* Empty-state quick-start bar */}
        {!isReadOnly && !hasCode && (
          <div className="wb-empty-bar">
            <div className="wb-empty-bar-text">
              <strong>{copy.emptyLead}</strong>
              {copy.emptyDesc}
            </div>
            <div className="wb-empty-bar-actions">
              <button
                type="button"
                className="wb-btn wb-btn-primary"
                onClick={() => void handlePasteFromClipboard()}
              >
                {copy.pasteClipboard}
              </button>
              <button type="button" className="wb-btn" onClick={handleInsertSkeleton}>
                {copy.insertTemplate}
              </button>
              {samples[0] && (
                <button
                  type="button"
                  className="wb-btn wb-btn-accent"
                  onClick={() => handleCloneSample(samples[0])}
                >
                  {copy.cloneSampleBtn}
                </button>
              )}
            </div>
          </div>
        )}

        {/* CodeMirror 6 editor host */}
        <div className="wb-editor-wrap">
          <CodeEditor
            value={displayedCode}
            onChange={handleEditorChange}
            readOnly={isReadOnly}
            placeholder={copy.editorPlaceholder}
            errorLine={errorLine}
            jumpToLine={jumpToLine}
            className="wb-editor-host"
          />
        </div>

        {/* Lightweight editor status bar */}
        <div className="wb-status-bar">
          <div className="wb-status-left">
            <span>JS</span>
            <span className="wb-status-sep">·</span>
            <span>
              {lineCount} {copy.linesUnit}
            </span>
            <span className="wb-status-sep">·</span>
            <span>{byteSizeLabel}</span>
            <span className="wb-status-sep">·</span>
            <span className={isPending ? 'wb-status-pending' : undefined}>
              {isDeployed ? copy.deployedLocal : isPending ? copy.pendingLocal : copy.savedLocal}
            </span>
          </div>

          <div className="wb-status-right">
            <button
              type="button"
              className="wb-status-btn"
              onClick={() => void handlePasteFromClipboard()}
            >
              {copy.pasteOverwrite}
            </button>
            <button
              type="button"
              className="wb-status-btn"
              disabled={isReadOnly || !hasCode}
              onClick={handleClearCode}
            >
              {copy.clearBtn}
            </button>
          </div>
        </div>
      </main>

      <WorkbenchTools
        language={language}
        code={displayedCode}
        scriptName={resolvedScriptName}
        modelName={detectedModel}
        samples={samples}
        leaderboard={leaderboard}
        onJumpToLine={handleJumpToLine}
        onErrorLineChange={setErrorLine}
        onDeploy3D={() => onDeploy3D(displayedCode, resolvedScriptName)}
        onDeployHeadless={() => onDeployHeadless(displayedCode, resolvedScriptName)}
        onOpenGauntlet={() => onOpenGauntlet(displayedCode, resolvedScriptName)}
        onReplayMatch={onReplayMatch}
        onNotify={onNotify}
      />
    </div>
  )
}
