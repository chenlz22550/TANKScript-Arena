import { useCallback, useEffect, useRef, useState } from 'react'
import { getDeviceFingerprintHash } from '../anonFingerprint'
import { ApiError, apiClient } from '../api/client'
import type { LeaderboardItem } from '../components/LeaderboardPanel'
import type { MatchOutcome, Team } from '../components/arena/types'
import type { AppCopy, Language } from '../i18n'
import type { ParsedScriptMeta } from '../scriptMeta'

export interface SubmissionMatchContext {
  appliedScript: string
  appliedRedModel: string | null
  appliedRedEffort: string | null
  appliedRedDate: string | null
  outcome: MatchOutcome | null
  redBaseHp: number
  blueBaseHp: number
  owned: Record<Team, number>
}

export interface UseSubmissionFlowOptions {
  language: Language
  text: AppCopy
  isAdmin: boolean
  parsedMeta: ParsedScriptMeta
  activeDraftName: string | undefined
  onLeaderboardUpdated: (rows: LeaderboardItem[]) => void
  showToast: (message: string, duration?: number) => void
}

export function useSubmissionFlow({
  language,
  text,
  isAdmin,
  parsedMeta,
  activeDraftName,
  onLeaderboardUpdated,
  showToast,
}: UseSubmissionFlowOptions) {
  const challengeTokenRef = useRef<string | null>(null)
  const [challenge, setChallenge] = useState<LeaderboardItem | null>(null)
  const [challengeResult, setChallengeResult] = useState(false)
  const [playerName, setPlayerName] = useState('')
  const [contributorName, setContributorName] = useState('')
  const [submitModelName, setSubmitModelName] = useState('')
  const [submitEffort, setSubmitEffort] = useState('')
  const [scriptName, setScriptName] = useState('我的第一支脚本')
  const [note, setNote] = useState('')
  const [turnstileSiteKey, setTurnstileSiteKey] = useState<string | null>(null)
  const [turnstileEnabled, setTurnstileEnabled] = useState(false)
  const [turnstileToken, setTurnstileToken] = useState('')
  const [turnstileResetKey, setTurnstileResetKey] = useState(0)
  const [submittingScore, setSubmittingScore] = useState(false)

  useEffect(() => {
    apiClient
      .getConfig()
      .then(cfg => {
        if (!cfg) return
        setTurnstileSiteKey(cfg.turnstileSiteKey ?? null)
        setTurnstileEnabled(Boolean(cfg.turnstileEnabled))
      })
      .catch(() => {
        /* ignore offline */
      })
  }, [])

  // Keep claim modal defaults synced with parsed script metadata.
  useEffect(() => {
    if (parsedMeta.model) {
      setPlayerName(prev => (!prev.trim() ? parsedMeta.model! : prev))
    }
    const candidateName = parsedMeta.scriptName ?? activeDraftName
    if (candidateName) {
      setScriptName(prev => (prev === '我的第一支脚本' || !prev.trim() ? candidateName : prev))
    }
  }, [parsedMeta.model, parsedMeta.scriptName, activeDraftName])

  const openChallengeModal = useCallback((appliedRedModel: string | null, appliedRedEffort: string | null) => {
    setSubmitModelName(prev => prev || appliedRedModel || '')
    setSubmitEffort(prev => prev || appliedRedEffort || '')
    setTurnstileToken('')
    setTurnstileResetKey(k => k + 1)
    setChallengeResult(true)
  }, [])

  const handleChallengeVictory = useCallback((redModel: string | null, redEffort: string | null) => {
    setSubmitModelName(redModel ?? '')
    setSubmitEffort(redEffort ?? '')
    setChallengeResult(true)
  }, [])

  const dismissChallengeResult = useCallback(() => {
    setChallengeResult(false)
  }, [])

  const clearChallengeState = useCallback(() => {
    challengeTokenRef.current = null
    setChallenge(null)
    setChallengeResult(false)
  }, [])

  const clearChallengeOnDelete = useCallback(
    (target: LeaderboardItem) => {
      if (challenge && ((target.id && challenge.id === target.id) || challenge.rank === target.rank)) {
        challengeTokenRef.current = null
        setChallenge(null)
        setChallengeResult(false)
      }
    },
    [challenge],
  )

  const submitScore = useCallback(
    async (ctx: SubmissionMatchContext) => {
      if (submittingScore || !challenge) return
      if (!ctx.outcome || ctx.outcome.winner !== 'red' || ctx.outcome.draw) {
        showToast(`${text.submitFailed} · ${text.resultPending}`, 3200)
        return
      }
      const challengeToken = challengeTokenRef.current
      if (!challengeToken) {
        showToast(`${text.submitFailed} · ${text.noChallengeToken}`, 3200)
        return
      }

      const resolvedModel = (submitModelName || ctx.appliedRedModel || '').trim()
      const resolvedEffort = (submitEffort || ctx.appliedRedEffort || '').trim()
      const matchStats = {
        ticks: ctx.outcome.tick,
        winner: ctx.outcome.winner,
        draw: ctx.outcome.draw,
        reason: ctx.outcome.reason,
        redBaseHp: Math.round(ctx.redBaseHp),
        blueBaseHp: Math.round(ctx.blueBaseHp),
        redResourceNodes: ctx.owned.red,
        blueResourceNodes: ctx.owned.blue,
      }

      // Admin direct submit
      if (isAdmin) {
        if (!playerName.trim() || !scriptName.trim()) return
        setSubmittingScore(true)
        try {
          const data = await apiClient.submitLeaderboardDirect({
            targetRank: challenge.rank,
            playerName,
            contributorName: contributorName.trim() || undefined,
            scriptName,
            modelName: resolvedModel || undefined,
            thinkingEffort: resolvedEffort || undefined,
            generatedDate: ctx.appliedRedDate ?? undefined,
            note,
            scriptCode: ctx.appliedScript,
            challengeToken,
            matchStats,
          })
          if (Array.isArray(data)) onLeaderboardUpdated(data)
          challengeTokenRef.current = null
          setChallenge(null)
          setChallengeResult(false)
          showToast(text.listed, 3200)
        } catch (error) {
          if (error instanceof ApiError) {
            const detail =
              error.body && typeof error.body === 'object' && 'error' in error.body
                ? String((error.body as { error?: unknown }).error ?? '')
                : ''
            showToast(`${text.submitFailed} · HTTP ${error.status}${detail ? ` · ${detail}` : ''}`, 3200)
          } else {
            showToast(text.submitOffline, 3200)
          }
        } finally {
          setSubmittingScore(false)
        }
        return
      }

      // Guest anonymous submission -> manual review queue (Turnstile + signed HttpOnly cookie + device fingerprint)
      if (!contributorName.trim() || !resolvedModel || !scriptName.trim()) {
        showToast(
          language === 'zh'
            ? '请填写署名、模型名称与脚本名称'
            : 'Please fill in your attribution name, model name, and script name',
          2600,
        )
        return
      }
      if (turnstileEnabled && !turnstileToken) {
        showToast(
          language === 'zh' ? '请先完成人机安全验证后再提交' : 'Please complete the human verification check first',
          2600,
        )
        return
      }

      setSubmittingScore(true)
      try {
        const fingerprintHash = await getDeviceFingerprintHash()
        const body = await apiClient.createSubmission({
          targetRank: challenge.rank,
          contributorName: contributorName.trim(),
          modelName: resolvedModel,
          thinkingEffort: resolvedEffort,
          scriptName: scriptName.trim(),
          generatedDate: ctx.appliedRedDate ?? undefined,
          note: note.trim(),
          scriptCode: ctx.appliedScript,
          challengeToken,
          matchStats,
          turnstileToken,
          fingerprintHash,
        })
        challengeTokenRef.current = null
        setChallenge(null)
        setChallengeResult(false)
        setTurnstileResetKey(k => k + 1)
        showToast(
          body?.updated
            ? language === 'zh'
              ? '已更新你该模型槽位的待审核投稿，请等待管理员核验上线'
              : 'Updated your pending submission for this model slot; awaiting admin review'
            : language === 'zh'
              ? '投稿已进入人工审核队列！审核通过后将署名上线并保留历史版本'
              : 'Submitted for admin review! Once approved it will go live with your attribution',
          3800,
        )
      } catch (error) {
        setTurnstileResetKey(k => k + 1)
        if (error instanceof ApiError) {
          const detail =
            error.body && typeof error.body === 'object' && 'error' in error.body
              ? String((error.body as { error?: unknown }).error ?? '')
              : ''
          showToast(detail || `${text.submitFailed} · HTTP ${error.status}`, 3400)
        } else {
          showToast(text.submitOffline, 3200)
        }
      } finally {
        setSubmittingScore(false)
      }
    },
    [
      challenge,
      contributorName,
      isAdmin,
      language,
      note,
      onLeaderboardUpdated,
      playerName,
      scriptName,
      showToast,
      submitEffort,
      submitModelName,
      submittingScore,
      text.listed,
      text.noChallengeToken,
      text.resultPending,
      text.submitFailed,
      text.submitOffline,
      turnstileEnabled,
      turnstileToken,
    ],
  )

  return {
    challenge,
    setChallenge,
    challengeTokenRef,
    challengeResult,
    setChallengeResult,
    playerName,
    setPlayerName,
    contributorName,
    setContributorName,
    submitModelName,
    setSubmitModelName,
    submitEffort,
    setSubmitEffort,
    scriptName,
    setScriptName,
    note,
    setNote,
    turnstileSiteKey,
    turnstileEnabled,
    turnstileToken,
    setTurnstileToken,
    turnstileResetKey,
    submittingScore,
    openChallengeModal,
    handleChallengeVictory,
    dismissChallengeResult,
    clearChallengeState,
    clearChallengeOnDelete,
    submitScore,
  }
}
