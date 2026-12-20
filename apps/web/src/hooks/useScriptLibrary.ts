import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { SCRIPT_TEMPLATE } from '@tankscript/engine'
import { parseScriptMeta } from '../scriptMeta'

export const SCRIPT_LIBRARY_STORAGE_KEY = 'tankscript-workbench-scripts-v1'

export interface ScriptDraft {
  id: string
  name: string
  code: string
  updatedAt: number
  createdAt: number
  sourceSample?: string
}

export interface CreateDraftOptions {
  name?: string
  code?: string
  sourceSample?: string
}

export interface ScriptLibraryApi {
  drafts: ScriptDraft[]
  activeId: string | null
  activeDraft: ScriptDraft | null
  selectDraft: (id: string) => void
  createDraft: (opts?: CreateDraftOptions) => ScriptDraft
  updateDraftCode: (id: string, code: string) => void
  renameDraft: (id: string, name: string) => void
  duplicateDraft: (id: string) => ScriptDraft | null
  deleteDraft: (id: string) => void
  cloneSample: (sampleName: string, sampleCode: string) => ScriptDraft
  importFile: (fileName: string, content: string) => ScriptDraft
  exportDraft: (draft: { name: string; code: string }) => void
}

interface PersistedLibrary {
  version: 1
  activeId: string | null
  drafts: ScriptDraft[]
}

const DEFAULT_UNTITLED_RE = /^(?:未命名脚本|新脚本|草稿|Untitled Script|New Script|Draft)(?:\s*#?\d+)?$/i

function createDraftId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`
}

function isDefaultUntitledName(name: string): boolean {
  const trimmed = name.trim()
  return !trimmed || DEFAULT_UNTITLED_RE.test(trimmed)
}

function uniqueName(base: string, existingNames: Set<string>): string {
  const clean = base.trim() || '未命名脚本'
  if (!existingNames.has(clean)) return clean
  let index = 2
  while (existingNames.has(`${clean} ${index}`)) {
    index += 1
  }
  return `${clean} ${index}`
}

function nextUntitledName(existingNames: Set<string>): string {
  let index = 1
  while (existingNames.has(`未命名脚本 ${index}`)) {
    index += 1
  }
  return `未命名脚本 ${index}`
}

function stripExtension(fileName: string): string {
  return fileName.replace(/\.(?:m?js|cjs|ts|txt)$/i, '').trim()
}

function sanitizeExportFilename(rawName: string): string {
  const base = stripExtension(rawName)
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
  return `${base || 'tankscript-ai'}.js`
}

function normalizeDraft(raw: unknown): ScriptDraft | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  if (typeof item.id !== 'string' || !item.id.trim()) return null
  if (typeof item.code !== 'string') return null
  const now = Date.now()
  const createdAt = typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : now
  const updatedAt = typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : createdAt
  const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : '未命名脚本'
  const draft: ScriptDraft = {
    id: item.id,
    name,
    code: item.code,
    createdAt,
    updatedAt,
  }
  if (typeof item.sourceSample === 'string' && item.sourceSample.trim()) {
    draft.sourceSample = item.sourceSample.trim()
  }
  return draft
}

function loadLibrary(initialCode?: string): PersistedLibrary {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(SCRIPT_LIBRARY_STORAGE_KEY)
      if (raw) {
        const parsed: unknown = JSON.parse(raw)
        let rawDrafts: unknown[] = []
        let storedActiveId: string | null = null
        if (Array.isArray(parsed)) {
          rawDrafts = parsed
        } else if (parsed && typeof parsed === 'object') {
          const obj = parsed as Record<string, unknown>
          if (Array.isArray(obj.drafts)) rawDrafts = obj.drafts
          if (typeof obj.activeId === 'string') storedActiveId = obj.activeId
        }
        const drafts = rawDrafts.map(normalizeDraft).filter((d): d is ScriptDraft => d !== null)
        if (drafts.length > 0) {
          const validActive = storedActiveId && drafts.some((d) => d.id === storedActiveId)
            ? storedActiveId
            : drafts[0].id
          return { version: 1, activeId: validActive, drafts }
        }
      }
    }
  } catch {
    // Ignore storage read/parse failures and fall back to fresh state.
  }

  if (initialCode && initialCode.trim()) {
    const now = Date.now()
    const meta = parseScriptMeta(initialCode)
    const initialDraft: ScriptDraft = {
      id: createDraftId(),
      name: meta.scriptName || '默认脚本',
      code: initialCode,
      createdAt: now,
      updatedAt: now,
    }
    return { version: 1, activeId: initialDraft.id, drafts: [initialDraft] }
  }

  return { version: 1, activeId: null, drafts: [] }
}

function saveLibrary(state: PersistedLibrary): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(SCRIPT_LIBRARY_STORAGE_KEY, JSON.stringify(state))
    }
  } catch {
    // Ignore storage quota or private-mode failures.
  }
}

export function useScriptLibrary(initialCode?: string): ScriptLibraryApi {
  const [library, setLibrary] = useState<PersistedLibrary>(() => loadLibrary(initialCode))
  const draftsRef = useRef<ScriptDraft[]>(library.drafts)
  draftsRef.current = library.drafts

  useEffect(() => {
    saveLibrary(library)
  }, [library])

  const activeDraft = useMemo(
    () => (library.activeId ? library.drafts.find((d) => d.id === library.activeId) ?? null : null),
    [library.activeId, library.drafts],
  )

  const selectDraft = useCallback((id: string) => {
    setLibrary((prev) => {
      if (!prev.drafts.some((d) => d.id === id)) return prev
      if (prev.activeId === id) return prev
      return { ...prev, activeId: id }
    })
  }, [])

  const createDraft = useCallback((opts?: CreateDraftOptions): ScriptDraft => {
    const now = Date.now()
    const code = opts?.code === undefined ? SCRIPT_TEMPLATE : opts.code
    const metaName = parseScriptMeta(code).scriptName
    const existingNames = new Set(draftsRef.current.map((d) => d.name))
    const resolvedName = opts?.name?.trim()
      ? uniqueName(opts.name, existingNames)
      : metaName
        ? uniqueName(metaName, existingNames)
        : nextUntitledName(existingNames)

    const created: ScriptDraft = {
      id: createDraftId(),
      name: resolvedName,
      code,
      createdAt: now,
      updatedAt: now,
      ...(opts?.sourceSample ? { sourceSample: opts.sourceSample } : {}),
    }

    setLibrary((prev) => ({
      version: 1,
      activeId: created.id,
      drafts: [created, ...prev.drafts],
    }))

    return created
  }, [])

  const updateDraftCode = useCallback((id: string, code: string) => {
    const metaName = parseScriptMeta(code).scriptName
    setLibrary((prev) => {
      const idx = prev.drafts.findIndex((d) => d.id === id)
      if (idx < 0) return prev
      const current = prev.drafts[idx]
      if (current.code === code) return prev

      let nextName = current.name
      if (metaName && isDefaultUntitledName(current.name)) {
        const otherNames = new Set(prev.drafts.filter((d) => d.id !== id).map((d) => d.name))
        nextName = uniqueName(metaName, otherNames)
      }

      const nextDrafts = prev.drafts.slice()
      nextDrafts[idx] = {
        ...current,
        name: nextName,
        code,
        updatedAt: Date.now(),
      }
      return { ...prev, drafts: nextDrafts }
    })
  }, [])

  const renameDraft = useCallback((id: string, name: string) => {
    const trimmed = name.trim()
    if (!trimmed) return
    setLibrary((prev) => {
      const idx = prev.drafts.findIndex((d) => d.id === id)
      if (idx < 0) return prev
      const current = prev.drafts[idx]
      if (current.name === trimmed) return prev
      const nextDrafts = prev.drafts.slice()
      nextDrafts[idx] = {
        ...current,
        name: trimmed.slice(0, 60),
        updatedAt: Date.now(),
      }
      return { ...prev, drafts: nextDrafts }
    })
  }, [])

  const duplicateDraft = useCallback((id: string): ScriptDraft | null => {
    const origin = draftsRef.current.find((d) => d.id === id)
    if (!origin) return null
    const now = Date.now()
    const existingNames = new Set(draftsRef.current.map((d) => d.name))
    const copy: ScriptDraft = {
      id: createDraftId(),
      name: uniqueName(`${origin.name} 副本`, existingNames),
      code: origin.code,
      createdAt: now,
      updatedAt: now,
      ...(origin.sourceSample ? { sourceSample: origin.sourceSample } : {}),
    }
    setLibrary((prev) => ({
      version: 1,
      activeId: copy.id,
      drafts: [copy, ...prev.drafts],
    }))
    return copy
  }, [])

  const deleteDraft = useCallback((id: string) => {
    setLibrary((prev) => {
      const nextDrafts = prev.drafts.filter((d) => d.id !== id)
      if (nextDrafts.length === prev.drafts.length) return prev
      const nextActiveId = prev.activeId === id ? (nextDrafts[0]?.id ?? null) : prev.activeId
      return {
        version: 1,
        activeId: nextActiveId,
        drafts: nextDrafts,
      }
    })
  }, [])

  const cloneSample = useCallback((sampleName: string, sampleCode: string): ScriptDraft => {
    return createDraft({
      name: `${sampleName.trim() || '官方示例'} (副本)`,
      code: sampleCode,
      sourceSample: sampleName.trim() || undefined,
    })
  }, [createDraft])

  const importFile = useCallback((fileName: string, content: string): ScriptDraft => {
    const cleanFileName = stripExtension(fileName)
    const metaName = parseScriptMeta(content).scriptName
    return createDraft({
      name: cleanFileName || metaName || undefined,
      code: content,
    })
  }, [createDraft])

  const exportDraft = useCallback((draft: { name: string; code: string }) => {
    if (typeof document === 'undefined' || typeof URL === 'undefined') return
    const metaName = parseScriptMeta(draft.code).scriptName
    const filename = sanitizeExportFilename(metaName || draft.name)
    const blob = new Blob([draft.code], { type: 'text/javascript;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = filename
    anchor.style.display = 'none'
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }, [])

  return {
    drafts: library.drafts,
    activeId: library.activeId,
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
  }
}
