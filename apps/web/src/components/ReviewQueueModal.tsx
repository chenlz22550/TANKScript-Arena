import { useCallback, useEffect, useRef, useState } from 'react'
import type { LeagueEntrant } from '@tankscript/engine'
import { runQuickMatch, type QuickMatchResult } from '../sandboxBenchmark'
import type { LeaderboardItem } from './LeaderboardPanel'

interface ReviewSubmissionItem {
  id: string
  targetRank: number
  modelName: string
  thinkingEffort: string
  scriptName: string
  contributorName: string
  generatedDate: string
  note: string
  scriptCode: string
  codeHash: string
  matchStats: {
    ticks?: number
    winner?: string | null
    redBaseHp?: number
    blueBaseHp?: number
    redResourceNodes?: number
    blueResourceNodes?: number
  } | null
  anonId: string
  anonSubmissionCount: number
  fingerprintHash: string
  ipHash: string
  userAgent: string
  turnstileVerified: boolean
  status: 'pending' | 'approved' | 'rejected'
  reviewNote: string
  createdAt: string
  updatedAt: string
  reviewedAt: string | null
  existingSlot: {
    rank: number
    id: string
    playerName: string
    scriptName: string
    contributorName: string
    scriptCode: string
  } | null
  targetEntry: {
    rank: number
    id: string
    playerName: string
    scriptName: string
    scriptCode: string
  } | null
}

export interface ReviewQueueModalProps {
  language: 'zh' | 'en'
  onClose: () => void
  onLeaderboardUpdated: (rows: LeaderboardItem[]) => void
  onPendingCountChange: (count: number) => void
  onReplayMatch: (red: LeagueEntrant, blue: LeagueEntrant) => void
  onToast: (message: string) => void
}

export function ReviewQueueModal({
  language,
  onClose,
  onLeaderboardUpdated,
  onPendingCountChange,
  onReplayMatch,
  onToast,
}: ReviewQueueModalProps) {
  const zh = language === 'zh'
  const [filter, setFilter] = useState<'pending' | 'approved' | 'rejected' | 'all'>('pending')
  const [items, setItems] = useState<ReviewSubmissionItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [rankOverrides, setRankOverrides] = useState<Record<string, string>>({})
  const [noteInputs, setNoteInputs] = useState<Record<string, string>>({})
  const [busyId, setBusyId] = useState<string | null>(null)
  const [testingId, setTestingId] = useState<string | null>(null)
  const [testResults, setTestResults] = useState<Record<string, { vsLabel: string; result: QuickMatchResult }>>({})
  const abortRef = useRef<AbortController | null>(null)

  const fetchQueue = useCallback(
    async (statusFilter: 'pending' | 'approved' | 'rejected' | 'all') => {
      setLoading(true)
      setError('')
      try {
        const res = await fetch(`/api/admin/submissions?status=${statusFilter}`, {
          credentials: 'same-origin',
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data = (await res.json()) as ReviewSubmissionItem[]
        setItems(data)
        if (statusFilter === 'pending') onPendingCountChange(data.length)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setLoading(false)
      }
    },
    [onPendingCountChange],
  )

  useEffect(() => {
    void fetchQueue(filter)
  }, [fetchQueue, filter])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  const pickOpponent = (sub: ReviewSubmissionItem) => {
    if (sub.existingSlot) {
      return {
        label: zh
          ? `原槽位 #${sub.existingSlot.rank} ${sub.existingSlot.scriptName}`
          : `Current slot #${sub.existingSlot.rank} ${sub.existingSlot.scriptName}`,
        rank: sub.existingSlot.rank,
        name: sub.existingSlot.playerName,
        scriptName: sub.existingSlot.scriptName,
        code: sub.existingSlot.scriptCode,
      }
    }
    if (sub.targetEntry) {
      return {
        label: zh
          ? `目标 #${sub.targetEntry.rank} ${sub.targetEntry.playerName}`
          : `Target #${sub.targetEntry.rank} ${sub.targetEntry.playerName}`,
        rank: sub.targetEntry.rank,
        name: sub.targetEntry.playerName,
        scriptName: sub.targetEntry.scriptName,
        code: sub.targetEntry.scriptCode,
      }
    }
    return null
  }

  const handleFastVerify = async (sub: ReviewSubmissionItem) => {
    const opp = pickOpponent(sub)
    if (!opp) {
      onToast(zh ? '未找到可对比的对手脚本' : 'No opponent script found to benchmark against')
      return
    }
    abortRef.current?.abort()
    const ac = new AbortController()
    abortRef.current = ac
    setTestingId(sub.id)
    try {
      const result = await runQuickMatch({
        redCode: sub.scriptCode,
        blueCode: opp.code,
        signal: ac.signal,
      })
      if (!ac.signal.aborted) {
        setTestResults(prev => ({ ...prev, [sub.id]: { vsLabel: opp.label, result } }))
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err))
    } finally {
      if (abortRef.current === ac) setTestingId(null)
    }
  }

  const handleReplay3d = (sub: ReviewSubmissionItem) => {
    const opp = pickOpponent(sub)
    if (!opp) return
    const red: LeagueEntrant = {
      id: `sub-${sub.id}`,
      rank: 0,
      seedRank: 0,
      playerName: `${sub.modelName} (by ${sub.contributorName})`,
      scriptName: `[待审] ${sub.scriptName}`,
      modelName: sub.modelName,
      thinkingEffort: sub.thinkingEffort,
      generatedDate: sub.generatedDate,
      scriptCode: sub.scriptCode,
    }
    const blue: LeagueEntrant = {
      id: `opp-${opp.rank}`,
      rank: opp.rank,
      seedRank: opp.rank,
      playerName: opp.name,
      scriptName: opp.scriptName,
      scriptCode: opp.code,
    }
    onClose()
    onReplayMatch(red, blue)
  }

  const handleApprove = async (sub: ReviewSubmissionItem) => {
    if (busyId) return
    setBusyId(sub.id)
    try {
      const overrideVal = rankOverrides[sub.id]
      const targetRank = overrideVal ? Number(overrideVal) : sub.targetRank
      const res = await fetch(`/api/admin/submissions/${encodeURIComponent(sub.id)}/approve`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'tankscript-arena' },
        body: JSON.stringify({
          targetRank,
          reviewNote: noteInputs[sub.id] ?? '',
        }),
      })
      const body = (await res.json().catch(() => null)) as { leaderboard?: LeaderboardItem[]; archivedEntryId?: string | null; error?: string } | null
      if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`)
      if (Array.isArray(body?.leaderboard)) onLeaderboardUpdated(body.leaderboard)
      onToast(
        body?.archivedEntryId
          ? zh
            ? `已审核通过：替代 ${sub.modelName}${sub.thinkingEffort ? ` [${sub.thinkingEffort}]` : ''} 槽位，旧脚本已自动归档`
            : `Approved: replaced ${sub.modelName} slot (old version archived)`
          : zh
            ? `已审核通过：${sub.modelName} 已上线至 #${targetRank}`
            : `Approved: ${sub.modelName} listed at #${targetRank}`,
      )
      await fetchQueue(filter)
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const handleReject = async (sub: ReviewSubmissionItem, blockSource: boolean) => {
    if (busyId) return
    setBusyId(sub.id)
    try {
      const res = await fetch(`/api/admin/submissions/${encodeURIComponent(sub.id)}/reject`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'tankscript-arena' },
        body: JSON.stringify({
          reviewNote: noteInputs[sub.id] ?? '',
          blockSource,
        }),
      })
      const body = (await res.json().catch(() => null)) as { error?: string } | null
      if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`)
      onToast(
        blockSource
          ? zh
            ? '已驳回投稿并拉黑该匿名来源（Cookie / IP / 设备指纹）'
            : 'Rejected and blocked source identity'
          : zh
            ? '已驳回该投稿'
            : 'Submission rejected',
      )
      await fetchQueue(filter)
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="panel review-modal" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
        <button type="button" className="modal-close" onClick={onClose} aria-label="Close">
          ×
        </button>

        <div className="review-modal-head">
          <div>
            <span className="eyebrow">{zh ? '管理员人工审核台' : 'ADMIN REVIEW QUEUE'}</span>
            <h2>{zh ? '匿名投稿审核与唯一性核验' : 'Anonymous Submissions & Verification'}</h2>
          </div>
          <div className="review-tabs">
            {(['pending', 'approved', 'rejected', 'all'] as const).map(tab => (
              <button
                key={tab}
                type="button"
                className={filter === tab ? 'active' : ''}
                onClick={() => setFilter(tab)}
              >
                {tab === 'pending'
                  ? zh
                    ? '待审核'
                    : 'Pending'
                  : tab === 'approved'
                    ? zh
                      ? '已通过'
                      : 'Approved'
                    : tab === 'rejected'
                      ? zh
                        ? '已驳回'
                        : 'Rejected'
                      : zh
                        ? '全部'
                        : 'All'}
              </button>
            ))}
          </div>
        </div>

        <div className="review-list">
          {loading ? (
            <div className="history-empty">{zh ? '加载投稿队列中…' : 'Loading submissions…'}</div>
          ) : error ? (
            <div className="history-empty error">{error}</div>
          ) : items.length === 0 ? (
            <div className="history-empty">
              {zh ? '当前筛选下没有投稿记录。' : 'No submissions in this queue.'}
            </div>
          ) : (
            items.map(sub => {
              const test = testResults[sub.id]
              const targetVal = rankOverrides[sub.id] ?? String(sub.targetRank)
              return (
                <div className={`review-card status-${sub.status}`} key={sub.id}>
                  <div className="review-card-head">
                    <div className="review-title-group">
                      <span className="review-rank-pill">#{sub.targetRank}</span>
                      <strong>{sub.modelName}</strong>
                      {sub.thinkingEffort && (
                        <em className="effort-chip effort-high">{sub.thinkingEffort}</em>
                      )}
                      <span className="review-script-title">「{sub.scriptName}」</span>
                      <span className="review-contributor">by {sub.contributorName}</span>
                    </div>
                    <span className={`review-status-tag ${sub.status}`}>
                      {sub.status === 'pending'
                        ? zh
                          ? '待审核'
                          : 'PENDING'
                        : sub.status === 'approved'
                          ? zh
                            ? '已通过'
                            : 'APPROVED'
                          : zh
                            ? '已驳回'
                            : 'REJECTED'}
                    </span>
                  </div>

                  {sub.existingSlot ? (
                    <div className="review-slot-notice replace">
                      {zh
                        ? `将替代现有槽位 #${sub.existingSlot.rank}「${sub.existingSlot.scriptName}」${sub.existingSlot.contributorName ? ` (原署名 ${sub.existingSlot.contributorName})` : ''}，原脚本自动归档保留。`
                        : `Replaces slot #${sub.existingSlot.rank} "${sub.existingSlot.scriptName}" (archived automatically).`}
                    </div>
                  ) : (
                    <div className="review-slot-notice fresh">
                      {zh
                        ? `全新「模型 + 思考强度」槽位，通过后将直接插入天梯 #${targetVal}。`
                        : `New model + effort slot; inserts at #${targetVal} on approval.`}
                    </div>
                  )}

                  <div className="review-identity-strip">
                    <span className={sub.turnstileVerified ? 'id-ok' : 'id-warn'}>
                      {sub.turnstileVerified ? '✓ Turnstile' : '○ No Turnstile'}
                    </span>
                    <span title={sub.anonId}>
                      ANON <b>{sub.anonId.slice(0, 8)}</b> ({sub.anonSubmissionCount}
                      {zh ? '次' : 'x'})
                    </span>
                    {sub.ipHash && (
                      <span title={sub.ipHash}>
                        IP <b>{sub.ipHash.slice(0, 8)}</b>
                      </span>
                    )}
                    {sub.fingerprintHash && (
                      <span title={sub.fingerprintHash}>
                        FP <b>{sub.fingerprintHash.slice(0, 8)}</b>
                      </span>
                    )}
                    <span title={sub.codeHash}>
                      SHA <b>{sub.codeHash.slice(0, 8)}</b>
                    </span>
                    <span>{(new Blob([sub.scriptCode]).size / 1024).toFixed(1)} KB</span>
                    <span>{sub.updatedAt.slice(0, 16).replace('T', ' ')}</span>
                  </div>

                  {sub.matchStats && (
                    <div className="review-stats-row">
                      <span>
                        {zh ? '客户端上报战报' : 'Reported'}: {sub.matchStats.ticks ?? '—'}t · HQ{' '}
                        {sub.matchStats.redBaseHp ?? '—'} vs {sub.matchStats.blueBaseHp ?? '—'} ·{' '}
                        {zh ? '节点' : 'Nodes'} {sub.matchStats.redResourceNodes ?? '—'}:
                        {sub.matchStats.blueResourceNodes ?? '—'}
                      </span>
                    </div>
                  )}

                  {sub.note && <p className="review-note-text">{sub.note}</p>}

                  {test && (
                    <div className={`review-verify-result ${test.result.winner === 'red' ? 'win' : 'loss'}`}>
                      <b>
                        {test.result.winner === 'red'
                          ? zh
                            ? '✓ 本地复测胜出'
                            : '✓ Local Verify WIN'
                          : test.result.draw
                            ? zh
                              ? '≈ 本地复测平局'
                              : '≈ Local Verify DRAW'
                            : zh
                              ? '✕ 本地复测落败'
                              : '✕ Local Verify LOSS'}
                      </b>
                      <span>
                        vs {test.vsLabel} · {test.result.ticks}t ({test.result.reason}) · HQ{' '}
                        {Math.round(test.result.redBaseHp)} vs {Math.round(test.result.blueBaseHp)} ·{' '}
                        {(test.result.elapsedMs / 1000).toFixed(2)}s
                      </span>
                    </div>
                  )}

                  <div className="review-card-actions">
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={testingId === sub.id}
                      onClick={() => void handleFastVerify(sub)}
                    >
                      {testingId === sub.id
                        ? zh
                          ? '⚡ 复测中…'
                          : '⚡ Testing…'
                        : zh
                          ? '⚡ 本地无头复测'
                          : '⚡ Verify Headless'}
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => handleReplay3d(sub)}
                    >
                      {zh ? '▶ 3D 复盘核验' : '▶ 3D Verify'}
                    </button>

                    {sub.status === 'pending' && (
                      <>
                        <label className="review-rank-input-wrap">
                          <span>{zh ? '上榜名次 #' : 'Rank #'}</span>
                          <input
                            type="number"
                            min={1}
                            max={100}
                            value={targetVal}
                            onChange={e =>
                              setRankOverrides(prev => ({ ...prev, [sub.id]: e.target.value }))
                            }
                          />
                        </label>
                        <input
                          className="review-note-input"
                          placeholder={zh ? '审核备注（可选）' : 'Review note (optional)'}
                          value={noteInputs[sub.id] ?? ''}
                          onChange={e =>
                            setNoteInputs(prev => ({ ...prev, [sub.id]: e.target.value }))
                          }
                        />
                        <button
                          type="button"
                          className="primary-button"
                          disabled={busyId === sub.id}
                          onClick={() => void handleApprove(sub)}
                        >
                          {zh ? '✓ 通过并上线' : '✓ Approve'}
                        </button>
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={busyId === sub.id}
                          onClick={() => void handleReject(sub, false)}
                        >
                          {zh ? '✕ 驳回' : '✕ Reject'}
                        </button>
                        <button
                          type="button"
                          className="danger-button"
                          disabled={busyId === sub.id}
                          onClick={() => void handleReject(sub, true)}
                        >
                          {zh ? '🚫 驳回并拉黑' : '🚫 Reject & Block'}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
