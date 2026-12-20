import { classifyModelFamily } from '../scriptMeta'
import type { LeaderboardItem } from './LeaderboardPanel'

export interface ArenaOutcomeSummary {
  winner: 'red' | 'blue' | null
  draw: boolean
  reason?: string
  tick: number
}

export interface ArenaStatusCardProps {
  language: 'zh' | 'en'
  hasScript: boolean
  scriptName: string
  modelName: string | null
  effort?: string | null
  generatedDate?: string | null
  scriptPending?: boolean
  sampleNames: string[]
  selectedSample?: string
  challenge: LeaderboardItem | null
  outcome: ArenaOutcomeSummary | null
  isAdmin: boolean
  onOpenWorkbench: () => void
  onStartBattle: () => void
  onFastRun: () => void
  onSelectSample: (sampleName: string) => void
  onOpenChallengeResult: () => void
  onRechallenge: (target: LeaderboardItem) => void
  onClearChallenge?: () => void
}

const STATUS_COPY = {
  zh: {
    redSide: '红方',
    emptyHint: '尚未配置红方脚本',
    configureBtn: '进入工作台配置',
    samplePlaceholder: '试用官方示例',
    ready: '就绪',
    pending: '已修改待应用',
    pendingTip: '脚本已修改，点击「应用并重开」生效',
    editScript: '编辑脚本 →',
    startBattle: '▶ 开战',
    applyRestart: '▶ 应用并重开',
    fastRun: '⚡ 速跑',
    fastRunTitle: '无头极速跑局 · 约 1 秒结算',
    challengePrefix: '挑战',
    sourceIsolated: '源码隔离',
    claimRank: '查看结算 / 留榜',
    rechallenge: '重新挑战',
    guestOnly: '仅管理员可改榜',
    clearChallenge: '退出挑战',
    customScript: '自定义脚本',
  },
  en: {
    redSide: 'RED',
    emptyHint: 'No Red script loaded',
    configureBtn: 'Configure in Lab',
    samplePlaceholder: 'Try sample',
    ready: 'Ready',
    pending: 'Modified',
    pendingTip: 'Script edited · click Apply & Restart to take effect',
    editScript: 'Edit Script →',
    startBattle: '▶ Battle',
    applyRestart: '▶ Apply & Restart',
    fastRun: '⚡ Fast',
    fastRunTitle: 'Headless fast simulation · result in ~1s',
    challengePrefix: 'Challenge',
    sourceIsolated: 'Isolated',
    claimRank: 'View Result / Claim',
    rechallenge: 'Retry',
    guestOnly: 'Admin only',
    clearChallenge: 'Exit challenge',
    customScript: 'Custom Script',
  },
} as const

export function ArenaStatusCard({
  language,
  hasScript,
  scriptName,
  modelName,
  effort,
  generatedDate,
  scriptPending = false,
  sampleNames,
  selectedSample = '',
  challenge,
  outcome,
  isAdmin,
  onOpenWorkbench,
  onStartBattle,
  onFastRun,
  onSelectSample,
  onOpenChallengeResult,
  onRechallenge,
  onClearChallenge,
}: ArenaStatusCardProps) {
  const copy = STATUS_COPY[language]
  const displayScriptName = scriptName.trim() || copy.customScript
  const identityTooltip = [
    modelName ? `${language === 'zh' ? '模型' : 'Model'}: ${modelName}` : null,
    displayScriptName,
    effort ? `${language === 'zh' ? '思考' : 'Effort'}: ${effort}` : null,
    generatedDate ? `${language === 'zh' ? '日期' : 'Date'}: ${generatedDate}` : null,
  ]
    .filter(Boolean)
    .join(' · ')

  const canClaimRank = Boolean(
    challenge && outcome && outcome.winner === 'red' && !outcome.draw,
  )

  return (
    <div
      className={`panel side-panel arena-status-card${hasScript ? ' is-ready' : ' is-empty'}${scriptPending ? ' is-pending' : ''}${challenge ? ' has-challenge' : ''}`}
    >
      {!hasScript ? (
        <div className="arena-status-main empty-state">
          <div className="arena-status-head">
            <span className="arena-empty-hint">
              <i className="status-indicator idle" aria-hidden="true" />
              {copy.emptyHint}
            </span>
          </div>
          <div className="arena-status-actions empty-actions">
            <button
              type="button"
              className="primary-button status-cta-btn"
              onClick={onOpenWorkbench}
            >
              {copy.configureBtn}
            </button>
            <select
              className="status-sample-select"
              value={selectedSample}
              aria-label={copy.samplePlaceholder}
              onChange={event => {
                const value = event.target.value
                if (value) onSelectSample(value)
              }}
            >
              <option value="">{copy.samplePlaceholder}</option>
              {sampleNames.map(name => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        </div>
      ) : (
        <div className="arena-status-main ready-state">
          <div className="arena-status-head">
            <div className="arena-status-identity" title={identityTooltip}>
              <span className="status-team-badge">{copy.redSide}</span>
              {modelName && (
                <em className={`model-pill family-${classifyModelFamily(modelName)}`}>
                  {modelName}
                </em>
              )}
              {effort?.trim() && (
                <em
                  className={`effort-chip ${
                    ['max', 'xhigh', 'ultra'].includes(effort.trim().toLowerCase())
                      ? 'effort-max'
                      : effort.trim().toLowerCase() === 'high'
                        ? 'effort-high'
                        : effort.trim().toLowerCase() === 'medium'
                          ? 'effort-medium'
                          : 'effort-low'
                  }`}
                >
                  {effort.trim()}
                </em>
              )}
              <strong className="status-script-name">{displayScriptName}</strong>
              <span
                className={`status-state-pill${scriptPending ? ' pending' : ' ready'}`}
                title={scriptPending ? copy.pendingTip : copy.ready}
              >
                <i className={`status-indicator${scriptPending ? ' pending' : ' ready'}`} aria-hidden="true" />
                {scriptPending ? copy.pending : copy.ready}
              </span>
            </div>
            <button
              type="button"
              className="status-edit-link"
              onClick={onOpenWorkbench}
            >
              {copy.editScript}
            </button>
          </div>

          <div className="arena-status-actions">
            <button
              type="button"
              className="primary-button status-action-btn"
              onClick={onStartBattle}
            >
              {scriptPending ? copy.applyRestart : copy.startBattle}
            </button>
            <button
              type="button"
              className="secondary-button fast-run-button status-action-btn"
              title={copy.fastRunTitle}
              onClick={onFastRun}
            >
              {copy.fastRun}
            </button>
          </div>
        </div>
      )}

      {challenge && (
        <div className="arena-challenge-strip" role="status">
          <div
            className="challenge-strip-info"
            title={`#${challenge.rank} ${challenge.playerName} · ${challenge.scriptName}`}
          >
            <strong>
              {copy.challengePrefix} #{String(challenge.rank).padStart(2, '0')} {challenge.playerName}
            </strong>
            <small>· {copy.sourceIsolated}</small>
          </div>
          <div className="challenge-strip-actions">
            {canClaimRank && (
              <button
                type="button"
                className="primary-button challenge-strip-btn"
                onClick={onOpenChallengeResult}
              >
                {isAdmin
                  ? copy.claimRank
                  : language === 'zh'
                    ? '✦ 投稿审核'
                    : '✦ Submit Review'}
              </button>
            )}
            {!isAdmin && !canClaimRank && (
              <span className="challenge-guest-tag">
                {language === 'zh' ? '获胜可投稿' : 'Win to submit'}
              </span>
            )}
            {outcome && (
              <button
                type="button"
                className="secondary-button challenge-strip-btn"
                onClick={() => onRechallenge(challenge)}
              >
                {copy.rechallenge}
              </button>
            )}
            {onClearChallenge && (
              <button
                type="button"
                className="challenge-strip-close"
                aria-label={copy.clearChallenge}
                title={copy.clearChallenge}
                onClick={onClearChallenge}
              >
                ×
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
