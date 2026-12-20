import type { AppCopy, Language } from '../../i18n'
import type { LeaderboardItem } from '../LeaderboardPanel'
import { TurnstileWidget } from '../TurnstileWidget'
import type { MatchOutcome } from './types'

export interface ChallengeResultModalProps {
  language: Language
  copy: AppCopy
  isAdmin: boolean
  challenge: LeaderboardItem | null
  leaderboard: LeaderboardItem[]
  outcome: MatchOutcome | null
  tick: number
  redBaseHp: number
  ownedRed: number
  nodeCount: number
  appliedRedModel: string | null
  appliedRedEffort: string | null
  playerName: string
  contributorName: string
  submitModelName: string
  submitEffort: string
  scriptName: string
  note: string
  turnstileEnabled: boolean
  turnstileSiteKey: string | null
  turnstileToken: string
  turnstileResetKey: number
  submittingScore: boolean
  onPlayerNameChange: (value: string) => void
  onContributorNameChange: (value: string) => void
  onSubmitModelNameChange: (value: string) => void
  onSubmitEffortChange: (value: string) => void
  onScriptNameChange: (value: string) => void
  onNoteChange: (value: string) => void
  onTurnstileTokenChange: (token: string) => void
  onClose: () => void
  onSubmit: () => void
}

export function ChallengeResultModal({
  language,
  copy,
  isAdmin,
  challenge,
  leaderboard,
  outcome,
  tick,
  redBaseHp,
  ownedRed,
  nodeCount,
  appliedRedModel,
  appliedRedEffort,
  playerName,
  contributorName,
  submitModelName,
  submitEffort,
  scriptName,
  note,
  turnstileEnabled,
  turnstileSiteKey,
  turnstileToken,
  turnstileResetKey,
  submittingScore,
  onPlayerNameChange,
  onContributorNameChange,
  onSubmitModelNameChange,
  onSubmitEffortChange,
  onScriptNameChange,
  onNoteChange,
  onTurnstileTokenChange,
  onClose,
  onSubmit,
}: ChallengeResultModalProps) {
  const effModel = (submitModelName || appliedRedModel || '').trim().toLowerCase()
  const effThinking = (submitEffort || appliedRedEffort || '').trim().toLowerCase()
  const matchedSlot = effModel
    ? leaderboard.find(
        item =>
          (item.modelName || item.playerName).trim().toLowerCase() === effModel &&
          (item.thinkingEffort || '').trim().toLowerCase() === effThinking,
      )
    : null

  return (
    <div className="modal-backdrop">
      <div className="result-modal panel">
        <span className="result-mark">✦</span>
        <span className="eyebrow">
          {isAdmin
            ? copy.matchComplete
            : language === 'zh'
              ? '挑战胜利 · 匿名投稿审核'
              : 'VICTORY // ANONYMOUS SUBMISSION'}
        </span>
        <h2>{copy.victory}</h2>
        <p>
          {isAdmin
            ? copy.victoryDesc.replace('{rank}', String(challenge?.rank ?? '—'))
            : language === 'zh'
              ? `你的脚本击败了第 ${challenge?.rank ?? '—'} 名对手！无需登录，填写署名与模型信息即可提交人工审核上榜。`
              : `Your script defeated rank #${challenge?.rank ?? '—'}! Submit for admin review with your attribution—no account required.`}
        </p>
        <div className="result-stats">
          <span>
            {copy.baseRemaining} <b>{Math.round(redBaseHp).toLocaleString()}</b>
          </span>
          <span>
            {language === 'zh' ? '耗时' : 'Tick'}{' '}
            <b>
              {outcome?.tick ?? tick}
              {language === 'zh' ? ' 帧' : ''}
            </b>
          </span>
          <span>
            {copy.unitNode} <b>{ownedRed} / {nodeCount}</b>
          </span>
        </div>
        {matchedSlot && (
          <div className="slot-replace-hint">
            {language === 'zh'
              ? `槽位提示：当前天梯 #${matchedSlot.rank} 已有「${matchedSlot.modelName || matchedSlot.playerName}${matchedSlot.thinkingEffort ? ` · ${matchedSlot.thinkingEffort}` : ''}」，通过后将替代该版本并署名给你，原脚本自动归档保留。`
              : `Slot notice: #${matchedSlot.rank} already holds "${matchedSlot.modelName || matchedSlot.playerName}". Approval replaces it with your attribution and archives the old script.`}
          </div>
        )}
        {isAdmin ? (
          <input
            placeholder={language === 'zh' ? '榜单显示名称（通常为模型名）' : 'Display / Model name'}
            value={playerName}
            onChange={event => onPlayerNameChange(event.target.value)}
          />
        ) : null}
        <input
          placeholder={language === 'zh' ? '你的署名（如昵称 / GitHub ID，将展示在榜单）' : 'Your attribution name (shown on ladder)'}
          value={contributorName}
          onChange={event => onContributorNameChange(event.target.value)}
        />
        <div className="result-two-col">
          <input
            placeholder={language === 'zh' ? '模型名称（如 Claude Opus 5.5）' : 'Model name (e.g. Claude Opus 5.5)'}
            value={submitModelName}
            onChange={event => onSubmitModelNameChange(event.target.value)}
          />
          <input
            placeholder={language === 'zh' ? '思考强度（如 xhigh / high / max）' : 'Thinking effort (e.g. high / max)'}
            value={submitEffort}
            onChange={event => onSubmitEffortChange(event.target.value)}
          />
        </div>
        <input
          placeholder={language === 'zh' ? '脚本名称' : 'Script name'}
          value={scriptName}
          onChange={event => onScriptNameChange(event.target.value)}
        />
        <input
          placeholder={language === 'zh' ? '战术思路或备注（可选）' : 'Tactic note (optional)'}
          value={note}
          onChange={event => onNoteChange(event.target.value)}
        />
        {!isAdmin && turnstileEnabled && turnstileSiteKey && (
          <TurnstileWidget
            siteKey={turnstileSiteKey}
            action="leaderboard_submit"
            resetKey={turnstileResetKey}
            language={language}
            onTokenChange={onTurnstileTokenChange}
          />
        )}
        <div className="modal-actions">
          <button
            type="button"
            className="secondary-button"
            disabled={submittingScore}
            onClick={onClose}
          >
            {copy.keepWatching}
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={submittingScore || (!isAdmin && turnstileEnabled && !turnstileToken)}
            onClick={onSubmit}
          >
            {submittingScore
              ? language === 'zh'
                ? '提交中…'
                : 'Submitting…'
              : isAdmin
                ? copy.keepRank.replace('{rank}', String(challenge?.rank ?? '—'))
                : language === 'zh'
                  ? '✦ 提交人工审核'
                  : '✦ Submit for Review'}
          </button>
        </div>
      </div>
    </div>
  )
}
