import { useCallback, useEffect, useState } from 'react'
import type { MutableRefObject } from 'react'
import { trackFeatureUse, trackTargetEngage } from '../analyticsClient'
import { ApiError, apiClient } from '../api/client'
import type { LeaderboardItem } from '../components/LeaderboardPanel'
import type { RunMode, SpectatorDuelContext } from '../components/arena/types'
import type { AppCopy, Language } from '../i18n'
import { resolveLeaderboardModel } from '../scriptMeta'

export function createLeaderboard(): LeaderboardItem[] {
  const official = ['铁幕协议', '沙丘守望者', '红线指挥官', '雾中猎手', '核心收割机', '三叉戟协议', '地堡编织者', '先知-09', '钢铁协奏', '灰烬重启']
  return Array.from({ length: 100 }, (_, index) => ({
    rank: index + 1,
    playerName: index < official.length ? `官方 AI · ${official[index]}` : `Arena Pilot ${String(index + 1).padStart(2, '0')}`,
    scriptName: index < official.length ? ['重炮封锁', '对称推进', '红线快攻', '视野猎杀', '核心争夺', '三兵种协同', '资源绞杀', '侦察炮阵', '多路压迫', '自适应战术'][index] : '练习脚本',
    note: index < official.length ? '官方阶梯 AI' : '待挑战',
    createdAt: index < official.length ? '2025-06-18' : '2025-06-01',
    wins: 0,
    defenses: 0,
    leaguePoints: null,
  }))
}

export function sameLeaderboardItem(a: LeaderboardItem | null, b: LeaderboardItem): boolean {
  return Boolean(
    a && (a.id && b.id ? a.id === b.id : a.rank === b.rank && a.playerName === b.playerName && a.scriptName === b.scriptName),
  )
}

export interface UseLeaderboardOptions {
  text: AppCopy
  isAdmin: boolean
  languageRef: MutableRefObject<Language>
  isAdminRef: MutableRefObject<boolean>
  onAdminSessionExpired: () => void
  onEntryDeleted?: (target: LeaderboardItem) => void
  onLaunchDuel?: (ctx: SpectatorDuelContext, mode: RunMode) => boolean
  showToast: (message: string, duration?: number) => void
}

export function useLeaderboard({
  text,
  isAdmin,
  languageRef,
  isAdminRef,
  onAdminSessionExpired,
  onEntryDeleted,
  onLaunchDuel,
  showToast,
}: UseLeaderboardOptions) {
  const [leaderboard, setLeaderboard] = useState<LeaderboardItem[]>(createLeaderboard)
  const [serverOnline, setServerOnline] = useState(true)
  const [rankQuery, setRankQuery] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<LeaderboardItem | null>(null)
  const [deletingEntry, setDeletingEntry] = useState(false)
  const [duelMode, setDuelMode] = useState(false)
  const [duelRed, setDuelRed] = useState<LeaderboardItem | null>(null)
  const [duelBlue, setDuelBlue] = useState<LeaderboardItem | null>(null)
  const [duelLoading, setDuelLoading] = useState(false)
  const [historyItem, setHistoryItem] = useState<LeaderboardItem | null>(null)

  const refreshLeaderboard = useCallback(() => {
    apiClient
      .getLeaderboard()
      .then(data => {
        setServerOnline(true)
        if (Array.isArray(data) && data.length) setLeaderboard(data)
      })
      .catch(() => setServerOnline(false))
  }, [])

  useEffect(() => {
    refreshLeaderboard()
  }, [refreshLeaderboard])

  // Keep selected duel entrants synced with the latest leaderboard ranks/removals.
  useEffect(() => {
    const syncSelected = (prev: LeaderboardItem | null) => {
      if (!prev) return null
      const found = prev.id
        ? leaderboard.find(item => item.id === prev.id)
        : leaderboard.find(
            item => item.rank === prev.rank && item.playerName === prev.playerName && item.scriptName === prev.scriptName,
          )
      return found ?? null
    }
    setDuelRed(syncSelected)
    setDuelBlue(syncSelected)
  }, [leaderboard])

  const swapDuel = useCallback(() => {
    setDuelRed(duelBlue)
    setDuelBlue(duelRed)
  }, [duelBlue, duelRed])

  const clearDuel = useCallback(() => {
    setDuelRed(null)
    setDuelBlue(null)
  }, [])

  const startLadderDuel = useCallback(
    async (mode: RunMode) => {
      if (!duelRed || !duelBlue || duelLoading || !onLaunchDuel) return
      const redItem = duelRed
      const blueItem = duelBlue
      setDuelLoading(true)
      showToast(text.duel.loading, 4000)
      try {
        const fetchEntryScript = async (item: LeaderboardItem) => {
          const data = await apiClient.getChallengeScript(item.rank)
          if (!data.scriptCode) throw new Error('Missing scriptCode')
          return data.scriptCode
        }
        const sameEntry = sameLeaderboardItem(redItem, blueItem)
        const [redCode, blueCode] = sameEntry
          ? await fetchEntryScript(redItem).then(code => [code, code] as const)
          : await Promise.all([fetchEntryScript(redItem), fetchEntryScript(blueItem)])
        const redLabel = `#${redItem.rank} ${redItem.playerName} · ${redItem.scriptName}`
        const blueLabel = `#${blueItem.rank} ${blueItem.playerName} · ${blueItem.scriptName}`
        const launched = onLaunchDuel(
          {
            redCode,
            blueCode,
            redLabel,
            blueLabel,
            redModel: redItem.modelName ?? null,
            redEffort: redItem.thinkingEffort ?? null,
            redDate: redItem.generatedDate ?? null,
          },
          mode,
        )
        if (launched) {
          trackFeatureUse('duel', { language: languageRef.current, isAdmin: isAdminRef.current })
          for (const target of sameEntry ? [redItem] : [redItem, blueItem]) {
            trackTargetEngage({
              engageKind: 'duel',
              targetId: target.id ?? `rank-${target.rank}`,
              targetLabel: `${target.playerName} · ${target.scriptName}`,
              modelName: resolveLeaderboardModel(target)?.label ?? target.modelName ?? '',
              language: languageRef.current,
              isAdmin: isAdminRef.current,
            })
          }
        }
        showToast(
          text.duel.started
            .replace('{red}', `#${redItem.rank} ${redItem.playerName}`)
            .replace('{blue}', `#${blueItem.rank} ${blueItem.playerName}`),
          2600,
        )
      } catch {
        showToast(text.duel.loadFailed, 2600)
      } finally {
        setDuelLoading(false)
      }
    },
    [duelBlue, duelLoading, duelRed, isAdminRef, languageRef, onLaunchDuel, showToast, text.duel.loadFailed, text.duel.loading, text.duel.started],
  )

  const reorderRank = useCallback(
    async (fromRank: number, toRank: number) => {
      if (!isAdmin) return
      try {
        const data = await apiClient.reorderLeaderboard(fromRank, toRank)
        if (Array.isArray(data)) setLeaderboard(data)
        showToast(text.admin.reorderOk, 1600)
      } catch (error) {
        if (error instanceof ApiError) {
          if (error.status === 403) onAdminSessionExpired()
          showToast(text.admin.reorderFailed, 2200)
        } else {
          showToast(text.submitOffline, 2400)
        }
      }
    },
    [isAdmin, onAdminSessionExpired, showToast, text.admin.reorderFailed, text.admin.reorderOk, text.submitOffline],
  )

  const confirmDeleteEntry = useCallback(async () => {
    if (!isAdmin || !deleteTarget || deletingEntry) return
    const target = deleteTarget
    setDeletingEntry(true)
    try {
      const data = await apiClient.deleteLeaderboardRank(target.rank, target.id)
      if (Array.isArray(data)) {
        setLeaderboard(data)
        if (rankQuery && Number(rankQuery) > data.length) setRankQuery('')
      }
      onEntryDeleted?.(target)
      setDeleteTarget(null)
      showToast(
        text.admin.deleteOk
          .replace('{rank}', String(target.rank))
          .replace('{name}', `${target.playerName} · ${target.scriptName}`),
        2200,
      )
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.status === 403) onAdminSessionExpired()
        const detail =
          error.body && typeof error.body === 'object' && 'error' in error.body
            ? String((error.body as { error?: unknown }).error ?? '')
            : ''
        showToast(`${text.admin.deleteFailed}${detail ? ` · ${detail}` : ''}`, 2600)
        if (error.status === 404 || error.status === 409) refreshLeaderboard()
        setDeleteTarget(null)
      } else {
        showToast(text.submitOffline, 2400)
      }
    } finally {
      setDeletingEntry(false)
    }
  }, [
    deleteTarget,
    deletingEntry,
    isAdmin,
    onAdminSessionExpired,
    onEntryDeleted,
    rankQuery,
    refreshLeaderboard,
    showToast,
    text.admin.deleteFailed,
    text.admin.deleteOk,
    text.submitOffline,
  ])

  return {
    leaderboard,
    setLeaderboard,
    serverOnline,
    rankQuery,
    setRankQuery,
    refreshLeaderboard,
    deleteTarget,
    setDeleteTarget,
    deletingEntry,
    confirmDeleteEntry,
    duelMode,
    setDuelMode,
    duelRed,
    setDuelRed,
    duelBlue,
    setDuelBlue,
    duelLoading,
    setDuelLoading,
    swapDuel,
    clearDuel,
    startLadderDuel,
    reorderRank,
    historyItem,
    setHistoryItem,
  }
}
