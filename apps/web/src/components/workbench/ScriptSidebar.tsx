import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, KeyboardEvent } from 'react'
import type { ScriptDraft } from '../../hooks/useScriptLibrary'

export interface SampleScriptItem {
  name: string
  code: string
}

export interface ScriptSidebarProps {
  language: 'zh' | 'en'
  collapsed: boolean
  onToggleCollapse: () => void
  drafts: ScriptDraft[]
  activeDraftId: string | null
  previewSampleName: string | null
  appliedScript: string
  samples: SampleScriptItem[]
  canExport: boolean
  onSelectDraft: (id: string) => void
  onCreateDraft: () => void
  onRenameDraft: (id: string, name: string) => void
  onDuplicateDraft: (id: string) => void
  onDeleteDraft: (id: string) => void
  onPreviewSample: (sample: SampleScriptItem) => void
  onCloneSample: (sample: SampleScriptItem) => void
  onImportFile: (fileName: string, content: string) => void
  onExportCurrent: () => void
}

const COPY = {
  zh: {
    title: '脚本库',
    newBtn: '+ 新建',
    newTip: '新建空白脚本草稿',
    collapseTip: '收起脚本库',
    expandTip: '展开脚本库',
    myDrafts: '我的草稿',
    noDrafts: '暂无本地草稿，可点击「+ 新建」或克隆下方官方示例',
    officialSamples: '官方示例 · 只读',
    activeInArena: '当前出战中',
    renameTip: '重命名（也可双击名称）',
    duplicateTip: '复制草稿',
    deleteTip: '删除草稿',
    confirmDelete: '确认?',
    cloneBtn: '克隆',
    cloneTip: '克隆到我的草稿并编辑',
    previewTip: '点击只读预览源码',
    importBtn: '↑ 导入 .js',
    exportBtn: '↓ 导出 .js',
    importTip: '从本地导入 .js 脚本文件',
    exportTip: '导出当前脚本为 .js 文件',
  },
  en: {
    title: 'Scripts',
    newBtn: '+ New',
    newTip: 'Create new draft from template',
    collapseTip: 'Collapse sidebar',
    expandTip: 'Expand sidebar',
    myDrafts: 'My Drafts',
    noDrafts: 'No local drafts yet. Click "+ New" or clone a sample below.',
    officialSamples: 'Official Samples · RO',
    activeInArena: 'Deployed in arena',
    renameTip: 'Rename (or double-click)',
    duplicateTip: 'Duplicate draft',
    deleteTip: 'Delete draft',
    confirmDelete: 'Del?',
    cloneBtn: 'Clone',
    cloneTip: 'Clone to my drafts to edit',
    previewTip: 'Click to preview read-only source',
    importBtn: '↑ Import',
    exportBtn: '↓ Export',
    importTip: 'Import a .js script file',
    exportTip: 'Export current script as .js',
  },
} as const

export function ScriptSidebar({
  language,
  collapsed,
  onToggleCollapse,
  drafts,
  activeDraftId,
  previewSampleName,
  appliedScript,
  samples,
  canExport,
  onSelectDraft,
  onCreateDraft,
  onRenameDraft,
  onDuplicateDraft,
  onDeleteDraft,
  onPreviewSample,
  onCloneSample,
  onImportFile,
  onExportCurrent,
}: ScriptSidebarProps) {
  const copy = COPY[language]
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const renameInputRef = useRef<HTMLInputElement | null>(null)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingValue, setEditingValue] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  useEffect(() => {
    if (!editingId) return
    const el = renameInputRef.current
    if (el) {
      el.focus()
      el.select()
    }
  }, [editingId])

  useEffect(() => {
    if (!confirmDeleteId) return
    const timer = window.setTimeout(() => setConfirmDeleteId(null), 3200)
    return () => window.clearTimeout(timer)
  }, [confirmDeleteId])

  const hasApplied = appliedScript.trim().length > 0

  const startRename = (draft: ScriptDraft) => {
    setConfirmDeleteId(null)
    setEditingId(draft.id)
    setEditingValue(draft.name)
  }

  const commitRename = () => {
    if (!editingId) return
    const next = editingValue.trim()
    if (next) onRenameDraft(editingId, next)
    setEditingId(null)
    setEditingValue('')
  }

  const cancelRename = () => {
    setEditingId(null)
    setEditingValue('')
  }

  const onRenameKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      commitRename()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      cancelRename()
    }
  }

  const triggerImport = () => {
    fileInputRef.current?.click()
  }

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onImportFile(file.name, reader.result)
      }
    }
    reader.readAsText(file)
  }

  return (
    <aside className={`wb-sidebar${collapsed ? ' collapsed' : ''}`} aria-label={copy.title}>
      <input
        ref={fileInputRef}
        type="file"
        accept=".js,.mjs,.txt,text/javascript"
        className="wb-file-input"
        onChange={handleFileChange}
      />

      {collapsed ? (
        <div className="wb-sidebar-rail">
          <button
            type="button"
            className="wb-rail-btn"
            onClick={onToggleCollapse}
            title={copy.expandTip}
            aria-label={copy.expandTip}
          >
            »
          </button>
          <button
            type="button"
            className="wb-rail-btn"
            onClick={onCreateDraft}
            title={copy.newTip}
            aria-label={copy.newTip}
          >
            +
          </button>
          <div className="wb-rail-spacer" />
          <button
            type="button"
            className="wb-rail-btn"
            onClick={triggerImport}
            title={copy.importTip}
            aria-label={copy.importTip}
          >
            ↑
          </button>
          <button
            type="button"
            className="wb-rail-btn"
            onClick={onExportCurrent}
            disabled={!canExport}
            title={copy.exportTip}
            aria-label={copy.exportTip}
          >
            ↓
          </button>
        </div>
      ) : (
        <>
          <div className="wb-sidebar-head">
            <span className="wb-sidebar-title">{copy.title}</span>
            <div className="wb-sidebar-head-actions">
              <button
                type="button"
                className="wb-btn wb-btn-accent wb-new-btn"
                onClick={onCreateDraft}
                title={copy.newTip}
              >
                {copy.newBtn}
              </button>
              <button
                type="button"
                className="wb-icon-btn"
                onClick={onToggleCollapse}
                title={copy.collapseTip}
                aria-label={copy.collapseTip}
              >
                «
              </button>
            </div>
          </div>

          <div className="wb-sidebar-body wb-scroll">
            <section>
              <div className="wb-section-head">
                <span>{copy.myDrafts}</span>
                <span className="wb-section-count">{drafts.length}</span>
              </div>
              {drafts.length === 0 ? (
                <div className="wb-empty-note">{copy.noDrafts}</div>
              ) : (
                <div className="wb-list">
                  {drafts.map((draft) => {
                    const isActive = previewSampleName === null && draft.id === activeDraftId
                    const isDeployed = hasApplied && draft.code === appliedScript
                    const isEditing = editingId === draft.id
                    const isConfirming = confirmDeleteId === draft.id

                    return (
                      <div
                        key={draft.id}
                        className={`wb-draft-item${isActive ? ' active' : ''}${isConfirming ? ' confirming' : ''}`}
                        onClick={() => {
                          if (!isEditing) {
                            setConfirmDeleteId(null)
                            onSelectDraft(draft.id)
                          }
                        }}
                      >
                        <span
                          className="wb-draft-indicator"
                          title={isDeployed ? copy.activeInArena : undefined}
                        >
                          {isDeployed ? <i className="wb-live-dot" aria-label={copy.activeInArena} /> : null}
                        </span>

                        {isEditing ? (
                          <input
                            ref={renameInputRef}
                            type="text"
                            className="wb-rename-input"
                            value={editingValue}
                            maxLength={60}
                            onChange={(e) => setEditingValue(e.target.value)}
                            onKeyDown={onRenameKeyDown}
                            onBlur={commitRename}
                            onClick={(e) => e.stopPropagation()}
                          />
                        ) : (
                          <span
                            className="wb-draft-name"
                            title={draft.name}
                            onDoubleClick={(e) => {
                              e.stopPropagation()
                              startRename(draft)
                            }}
                          >
                            {draft.name}
                          </span>
                        )}

                        {!isEditing && (
                          <div className="wb-draft-actions" onClick={(e) => e.stopPropagation()}>
                            {isConfirming ? (
                              <button
                                type="button"
                                className="wb-confirm-del"
                                onClick={() => {
                                  setConfirmDeleteId(null)
                                  onDeleteDraft(draft.id)
                                }}
                              >
                                {copy.confirmDelete}
                              </button>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  className="wb-icon-btn"
                                  title={copy.renameTip}
                                  aria-label={copy.renameTip}
                                  onClick={() => startRename(draft)}
                                >
                                  ✎
                                </button>
                                <button
                                  type="button"
                                  className="wb-icon-btn"
                                  title={copy.duplicateTip}
                                  aria-label={copy.duplicateTip}
                                  onClick={() => onDuplicateDraft(draft.id)}
                                >
                                  ⧉
                                </button>
                                <button
                                  type="button"
                                  className="wb-icon-btn danger"
                                  title={copy.deleteTip}
                                  aria-label={copy.deleteTip}
                                  onClick={() => setConfirmDeleteId(draft.id)}
                                >
                                  ✕
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </section>

            <section>
              <div className="wb-section-head">
                <span>{copy.officialSamples}</span>
                <span className="wb-section-count">{samples.length}</span>
              </div>
              <div className="wb-list">
                {samples.map((sample) => {
                  const isPreviewing = previewSampleName === sample.name
                  const isDeployed = hasApplied && sample.code === appliedScript
                  return (
                    <div
                      key={sample.name}
                      className={`wb-sample-item${isPreviewing ? ' active' : ''}`}
                      title={copy.previewTip}
                      onClick={() => onPreviewSample(sample)}
                    >
                      <span
                        className="wb-draft-indicator"
                        title={isDeployed ? copy.activeInArena : undefined}
                      >
                        {isDeployed ? <i className="wb-live-dot" aria-label={copy.activeInArena} /> : null}
                      </span>
                      <span className="wb-sample-name" title={sample.name}>
                        {sample.name}
                      </span>
                      <button
                        type="button"
                        className="wb-clone-btn"
                        title={copy.cloneTip}
                        onClick={(e) => {
                          e.stopPropagation()
                          onCloneSample(sample)
                        }}
                      >
                        {copy.cloneBtn}
                      </button>
                    </div>
                  )
                })}
              </div>
            </section>
          </div>

          <div className="wb-sidebar-foot">
            <button
              type="button"
              className="wb-btn"
              onClick={triggerImport}
              title={copy.importTip}
            >
              {copy.importBtn}
            </button>
            <button
              type="button"
              className="wb-btn"
              onClick={onExportCurrent}
              disabled={!canExport}
              title={copy.exportTip}
            >
              {copy.exportBtn}
            </button>
          </div>
        </>
      )}
    </aside>
  )
}
