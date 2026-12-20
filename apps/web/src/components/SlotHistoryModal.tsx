import { useEffect, useState } from 'react'
import type { LeagueEntrant } from '@tankscript/engine'
import type { LeaderboardItem } from './LeaderboardPanel'

interface PublicHistoryEntry {
  id: string
  entryId: string
  modelName: string
  thinkingEffort: string
  playerName: string
  scriptName: string
  contributorName: string
  generatedDate: string
  note: string
  rankAtArchive: number
  wins: number
  defenses: number
  leaguePoints: number | null
  createdAt: string
  archivedAt: string
  scriptCode?: string
}

export interface SlotHistoryModalProps {
  language: 'zh' | 'en'
  item: LeaderboardItem
  isAdmin: boolean
  adminToken: string
  onClose: () => void
  onLeaderboardUpdated: (rows: LeaderboardItem[]) => void
  onReplayMatch: (red: LeagueEntrant, blue: LeagueEntrant) => void
  onToast: (message: string) => void
}

export function SlotHistoryModal({
  language,
  item,
  isAdmin,
  adminToken,
  onClose,
  onLeaderboardUpdated,
  onReplayMatch,
  onToast,
}: SlotHistoryModalProps) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [history, setHistory] = useState<PublicHistoryEntry[]>([])
  const [restoringId, setRestoringId] = useState<string | null>(null)
  const [replayingId, setReplayingId] = useState<string | null>(null)

  const zh = language === 'zh'
  const slotModel = (item.modelName || item.playerName).trim()
  const slotEffort = (item.thinkingEffort || '').trim()

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    const load = async () => {
      try {
        const res =
          isAdmin && adminToken
            ? await fetch(
                `/api/admin/history?modelName=${encodeURIComponent(slotModel)}&thinkingEffort=${encodeURIComponent(slotEffort)}`,
                { headers: { 'x-admin-token': adminToken } },
              )
            : await fetch(`/api/leaderboard/${item.rank}/history`)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data = await res.json()
        const rows: PublicHistoryEntry[] = Array.isArray(data) ? data : (data.history ?? [])
        if (!cancelled) setHistory(rows)
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [item.rank, slotModel, slotEffort, isAdmin, adminToken])

  const handleRestore = async (entry: PublicHistoryEntry) => {
    if (!isAdmin || !adminToken || restoringId) return
    setRestoringId(entry.id)
    try {
      const res = await fetch(`/api/admin/history/${encodeURIComponent(entry.id)}/restore`, {
        method: 'POST',
        headers: { 'x-admin-token': adminToken },
      })
      const body = (await res.json().catch(() => null)) as { leaderboard?: LeaderboardItem[]; error?: string } | null
      if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`)
      if (Array.isArray(body?.leaderboard)) onLeaderboardUpdated(body.leaderboard)
      onToast(zh ? `已恢复历史版本「${entry.scriptName}」，原当前版本已自动归档` : `Restored "${entry.scriptName}" (previous active script archived)`)
      onClose()
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err))
    } finally {
      setRestoringId(null)
    }
  }

  const handleReplayVsCurrent = async (entry: PublicHistoryEntry) => {
    if (!entry.scriptCode || replayingId) return
    setReplayingId(entry.id)
    try {
      const res = await fetch(`/api/leaderboard/${item.rank}/challenge-script`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const current = (await res.json()) as { scriptCode?: string }
      if (!current.scriptCode) throw new Error('Missing current script code')
      const red: LeagueEntrant = {
        id: `hist-${entry.id}`,
        rank: entry.rankAtArchive,
        seedRank: entry.rankAtArchive,
        playerName: `${entry.modelName}${entry.contributorName ? ` (by ${entry.contributorName})` : ''}`,
        scriptName: `${entry.scriptName} [历史]`,
        modelName: entry.modelName,
        thinkingEffort: entry.thinkingEffort,
        generatedDate: entry.generatedDate,
        scriptCode: entry.scriptCode,
      }
      const blue: LeagueEntrant = {
        id: item.id ?? `rank-${item.rank}`,
        rank: item.rank,
        seedRank: item.rank,
        playerName: item.playerName,
        scriptName: item.scriptName,
        modelName: item.modelName,
        thinkingEffort: item.thinkingEffort,
        generatedDate: item.generatedDate,
        scriptCode: current.scriptCode,
      }
      onClose()
      onReplayMatch(red, blue)
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err))
    } finally {
      setReplayingId(null)
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="panel history-modal" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
        <button type="button" className="modal-close" onClick={onClose} aria-label="Close">
          ×
        </button>
        <div className="history-modal-head">
          <span className="eyebrow">{zh ? '模型槽位 · 历史归档时间线' : 'MODEL SLOT // ARCHIVE HISTORY'}</span>
          <h2>
            {slotModel}
            {slotEffort && <em className="effort-chip effort-high">{slotEffort}</em>}
          </h2>
          <p>
            {zh
              ? `当前在榜：#${item.rank}「${item.scriptName}」${item.contributorName ? ` · by ${item.contributorName}` : ''}（历史版本源码默认隔离留存）`
              : `Active: #${item.rank} "${item.scriptName}"${item.contributorName ? ` · by ${item.contributorName}` : ''} (archived sources kept isolated)`}
          </p>
        </div>

        <div className="history-list">
          {loading ? (
            <div className="history-empty">{zh ? '正在加载历史归档…' : 'Loading archive history…'}</div>
          ) : error ? (
            <div className="history-empty error">{error}</div>
          ) : history.length === 0 ? (
            <div className="history-empty">
              {zh ? '该模型+思考强度槽位暂无历史替代记录。' : 'No archived revisions for this model + effort slot yet.'}
            </div>
          ) : (
            history.map((h, idx) => (
              <div className="history-card" key={h.id}>
                <div className="history-card-top">
                  <div className="history-card-title">
                    <span className="history-ver-tag">v-{history.length - idx}</span>
                    <strong>{h.scriptName}</strong>
                    {h.contributorName && (
                      <span className="history-author">by {h.contributorName}</span>
                    )}
                  </div>
                  <div className="history-card-meta">
                    <span>
                      {zh ? `归档时 #${h.rankAtArchive}` : `Archived #${h.rankAtArchive}`}
                    </span>
                    {typeof h.leaguePoints === 'number' && (
                      <span>{zh ? `积分 ${h.leaguePoints}` : `Pts ${h.leaguePoints}`}</span>
                    )}
                    <span>{h.archivedAt.slice(0, 16).replace('T', ' ')}</span>
                  </div>
                </div>
                {h.note && <p className="history-note">{h.note}</p>}
                {isAdmin && h.scriptCode && (
                  <div className="history-admin-actions">
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={replayingId === h.id}
                      onClick={() => void handleReplayVsCurrent(h)}
                    >
                      {replayingId === h.id
                        ? zh
                          ? '载入中…'
                          : 'Loading…'
                        : zh
                          ? '▶ 3D 对比当前版本'
                          : '▶ 3D vs Active'}
                    </button>
                    <button
                      type="button"
                      className="primary-button"
                      disabled={restoringId === h.id}
                      onClick={() => void handleRestore(h)}
                    >
                      {restoringId === h.id
                        ? zh
                          ? '恢复中…'
                          : 'Restoring…'
                        : zh
                          ? '↺ 恢复此版本上线'
                          : '↺ Restore Version'}
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
