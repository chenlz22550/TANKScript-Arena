import type { LeaderboardEntry } from '@tankscript/shared'
import { resolveLeaderboardModel } from '../scriptMeta'

export type LeaderboardItem = Pick<
  LeaderboardEntry,
  'rank' | 'playerName' | 'scriptName' | 'note' | 'createdAt' | 'wins' | 'defenses'
> &
  Partial<
    Pick<
      LeaderboardEntry,
      'id' | 'modelName' | 'thinkingEffort' | 'generatedDate' | 'contributorName' | 'historyCount' | 'leaguePoints'
    >
  >

export interface LeaderboardPanelProps {
  language: 'zh' | 'en'
  items: LeaderboardItem[]
  rankQuery: string
  isAdmin: boolean
  duelMode: boolean
  duelRed: LeaderboardItem | null
  duelBlue: LeaderboardItem | null
  duelLoading: boolean
  onRankQueryChange: (value: string) => void
  onRefresh: () => void
  onToggleDuelMode: () => void
  onOpenLeague: () => void
  onSelectDuelRed: (item: LeaderboardItem | null) => void
  onSelectDuelBlue: (item: LeaderboardItem | null) => void
  onSwapDuel: () => void
  onClearDuel: () => void
  onStartDuel: (mode: '3d' | 'headless') => void
  onChallenge: (item: LeaderboardItem, mode: '3d' | 'headless') => void
  onReorder: (fromRank: number, toRank: number) => void
  onRequestDelete: (item: LeaderboardItem) => void
  onOpenHistory?: (item: LeaderboardItem) => void
}

const LEADERBOARD_COPY = {
  zh: {
    ladder: '百强天梯榜',
    locateRank: '名次',
    refreshTitle: '刷新天梯榜',
    rank: '名次',
    playerScript: '选手 / 脚本',
    leaguePoints: '积分',
    leaguePointsTitle: '最近联赛总积分',
    leaguePointsEmpty: '未参加最近联赛',
    challenge: '挑战',
    fastChallengeTitle: '无头极速挑战 · 约 1 秒决胜负',
    officialBadge: '官方',
    clearLocate: '清除定位',
    leagueBtn: '🏆 联赛',
    leagueTip: '发起一键双循环联赛',
    moveUp: '上移一名',
    moveDown: '下移一名',
    deleteEntry: '删除该选手',
    effortLabel: '思考强度',
    dateLabel: '生成日期',
    noteLabel: '备注',
    modelLabel: '模型',
    duel: {
      toggleBtn: '⚔ 选人对战',
      toggleActive: '✕ 退出选人',
      toggleTip: '从百强天梯榜中任选两位选手（红方 vs 蓝方）直接发起对战',
      redSlot: '红方',
      blueSlot: '蓝方',
      pickHint: '点击下方选手选择',
      swap: '⇄ 互换',
      start3d: '▶ 3D 对战',
      startFast: '⚡ 极速对战',
      clear: '清空',
      setRed: '红',
      setBlue: '蓝',
      setRedTip: '设为红方（左下基地）',
      setBlueTip: '设为蓝方（右上基地）',
    },
  },
  en: {
    ladder: 'TOP 100 LADDER',
    locateRank: 'Rank',
    refreshTitle: 'Refresh ladder',
    rank: 'RANK',
    playerScript: 'PLAYER / SCRIPT',
    leaguePoints: 'PTS',
    leaguePointsTitle: 'Latest league total points',
    leaguePointsEmpty: 'Not in latest league',
    challenge: 'Challenge',
    fastChallengeTitle: 'Headless fast challenge · result in ~1s',
    officialBadge: 'OFFICIAL',
    clearLocate: 'Clear',
    leagueBtn: '🏆 League',
    leagueTip: 'Launch round-robin league',
    moveUp: 'Move up',
    moveDown: 'Move down',
    deleteEntry: 'Delete entry',
    effortLabel: 'Effort',
    dateLabel: 'Date',
    noteLabel: 'Note',
    modelLabel: 'Model',
    duel: {
      toggleBtn: '⚔ Matchup',
      toggleActive: '✕ Exit Pick',
      toggleTip: 'Pick any two entries from the ladder (Red vs Blue) to battle',
      redSlot: 'RED',
      blueSlot: 'BLUE',
      pickHint: 'Pick from ladder below',
      swap: '⇄ Swap',
      start3d: '▶ 3D Battle',
      startFast: '⚡ Fast Sim',
      clear: 'Clear',
      setRed: 'R',
      setBlue: 'B',
      setRedTip: 'Assign as Red (SW base)',
      setBlueTip: 'Assign as Blue (NE base)',
    },
  },
} as const

function sameLeaderboardItem(a: LeaderboardItem | null, b: LeaderboardItem): boolean {
  if (!a) return false
  if (a.id && b.id) return a.id === b.id
  return a.rank === b.rank && a.playerName === b.playerName && a.scriptName === b.scriptName
}

function formatLeaguePoints(points: number | null | undefined): string {
  if (typeof points !== 'number' || !Number.isFinite(points)) return '—'
  return Number.isInteger(points) ? String(points) : points.toFixed(1)
}

function classifyEffortTone(effort: string | undefined): string {
  const s = (effort ?? '').trim().toLowerCase()
  if (!s) return ''
  if (s === 'max' || s === 'xhigh' || s === 'ultra' || s === 'very high') return 'effort-max'
  if (s === 'high') return 'effort-high'
  if (s === 'medium' || s === 'med' || s === 'default' || s === '默认') return 'effort-medium'
  return 'effort-low'
}

export function LeaderboardPanel({
  language,
  items,
  rankQuery,
  isAdmin,
  duelMode,
  duelRed,
  duelBlue,
  duelLoading,
  onRankQueryChange,
  onRefresh,
  onToggleDuelMode,
  onOpenLeague,
  onSelectDuelRed,
  onSelectDuelBlue,
  onSwapDuel,
  onClearDuel,
  onStartDuel,
  onChallenge,
  onReorder,
  onRequestDelete,
  onOpenHistory,
}: LeaderboardPanelProps) {
  const copy = LEADERBOARD_COPY[language]
  const trimmedQuery = rankQuery.trim()
  const displayItems = trimmedQuery
    ? items.filter(item => item.rank === Number(trimmedQuery))
    : items

  const pickDuelEntrant = (item: LeaderboardItem) => {
    if (!duelRed) {
      onSelectDuelRed(item)
      return
    }
    if (!duelBlue) {
      onSelectDuelBlue(item)
      return
    }
    onSelectDuelBlue(item)
  }

  const buildRowTooltip = (item: LeaderboardItem, badgeText: string): string => {
    const lines: string[] = [
      `#${String(item.rank).padStart(2, '0')} ${item.playerName} · ${item.scriptName}`,
    ]
    if (badgeText) lines.push(`${copy.modelLabel}: ${badgeText}`)
    if (item.thinkingEffort) lines.push(`${copy.effortLabel}: ${item.thinkingEffort}`)
    if (item.generatedDate) lines.push(`${copy.dateLabel}: ${item.generatedDate}`)
    if (item.note) lines.push(`${copy.noteLabel}: ${item.note}`)
    return lines.join('\n')
  }

  return (
    <div
      className={`panel side-panel leaderboard-panel${isAdmin && !duelMode ? ' admin-unlocked' : ''}${duelMode ? ' duel-picking' : ''}`}
    >
      <div className="panel-title">
        <span className="eyebrow">{copy.ladder}</span>
        <div className="leaderboard-tools">
          <button
            type="button"
            className={`duel-trigger-btn${duelMode ? ' active' : ''}`}
            onClick={onToggleDuelMode}
            title={copy.duel.toggleTip}
          >
            {duelMode ? copy.duel.toggleActive : copy.duel.toggleBtn}
          </button>
          {isAdmin && (
            <button
              type="button"
              className="league-trigger-btn unlocked"
              onClick={onOpenLeague}
              title={copy.leagueTip}
            >
              {copy.leagueBtn}
            </button>
          )}
          <input
            className="rank-search"
            inputMode="numeric"
            placeholder={copy.locateRank}
            aria-label={copy.locateRank}
            value={rankQuery}
            onChange={event => onRankQueryChange(event.target.value.replace(/\D/g, '').slice(0, 3))}
          />
          <button
            type="button"
            className="refresh-button"
            title={copy.refreshTitle}
            aria-label={copy.refreshTitle}
            onClick={() => {
              onRefresh()
              onRankQueryChange('')
            }}
          >
            ↻
          </button>
        </div>
      </div>

      {duelMode && (
        <div className="duel-bar">
          <div className="duel-slots">
            <div className={`duel-slot red${duelRed ? ' filled' : ''}`}>
              <span className="duel-side-tag red">{copy.duel.redSlot}</span>
              <div className="duel-slot-info">
                {duelRed ? (
                  <>
                    <b>
                      #{String(duelRed.rank).padStart(2, '0')} {duelRed.playerName}
                    </b>
                    <small>{duelRed.scriptName}</small>
                  </>
                ) : (
                  <small>{copy.duel.pickHint}</small>
                )}
              </div>
              {duelRed && (
                <button
                  type="button"
                  className="duel-slot-clear"
                  onClick={() => onSelectDuelRed(null)}
                  aria-label={copy.duel.clear}
                >
                  ×
                </button>
              )}
            </div>

            <button
              type="button"
              className="duel-swap-btn"
              disabled={!duelRed && !duelBlue}
              title={copy.duel.swap}
              onClick={onSwapDuel}
            >
              ⇄
            </button>

            <div className={`duel-slot blue${duelBlue ? ' filled' : ''}`}>
              <span className="duel-side-tag blue">{copy.duel.blueSlot}</span>
              <div className="duel-slot-info">
                {duelBlue ? (
                  <>
                    <b>
                      #{String(duelBlue.rank).padStart(2, '0')} {duelBlue.playerName}
                    </b>
                    <small>{duelBlue.scriptName}</small>
                  </>
                ) : (
                  <small>{copy.duel.pickHint}</small>
                )}
              </div>
              {duelBlue && (
                <button
                  type="button"
                  className="duel-slot-clear"
                  onClick={() => onSelectDuelBlue(null)}
                  aria-label={copy.duel.clear}
                >
                  ×
                </button>
              )}
            </div>
          </div>

          <div className="duel-bar-actions">
            <button
              type="button"
              className="primary-button duel-go-btn"
              disabled={!duelRed || !duelBlue || duelLoading}
              onClick={() => onStartDuel('3d')}
            >
              {copy.duel.start3d}
            </button>
            <button
              type="button"
              className="secondary-button duel-fast-btn"
              disabled={!duelRed || !duelBlue || duelLoading}
              onClick={() => onStartDuel('headless')}
            >
              {copy.duel.startFast}
            </button>
            {(duelRed || duelBlue) && (
              <button
                type="button"
                className="secondary-button duel-clear-btn"
                disabled={duelLoading}
                onClick={onClearDuel}
              >
                {copy.duel.clear}
              </button>
            )}
          </div>
        </div>
      )}

      <div className="leaderboard-head">
        <span>{copy.rank}</span>
        <span>{copy.playerScript}</span>
        <span className="head-pts" title={copy.leaguePointsTitle}>
          {copy.leaguePoints}
        </span>
        <span />
      </div>

      <div className="leaderboard-list">
        {displayItems.map(item => {
          const badge = resolveLeaderboardModel(item)
          const badgeText = badge
            ? badge.family === 'official'
              ? copy.officialBadge
              : badge.label
            : ''
          const isDuplicateModelLabel = Boolean(
            badge &&
              badgeText &&
              item.playerName.trim().toLowerCase() === badgeText.trim().toLowerCase(),
          )
          const effortText = item.thinkingEffort?.trim() || ''
          const hasLeaguePts = typeof item.leaguePoints === 'number' && Number.isFinite(item.leaguePoints)
          const ptsText = formatLeaguePoints(item.leaguePoints)
          const isPickedRed = duelMode && sameLeaderboardItem(duelRed, item)
          const isPickedBlue = duelMode && sameLeaderboardItem(duelBlue, item)
          const rowTooltip = buildRowTooltip(item, badgeText)

          return (
            <div
              key={item.id ?? `${item.rank}-${item.playerName}`}
              className={`leader-row${item.rank <= 3 ? ` top-${item.rank}` : ''}${duelMode ? ' duel-pickable' : ''}${isPickedRed ? ' duel-selected-red' : ''}${isPickedBlue ? ' duel-selected-blue' : ''}`}
              title={rowTooltip}
              onClick={duelMode ? () => pickDuelEntrant(item) : undefined}
            >
              <strong className={`rank-badge${item.rank <= 3 ? ` podium rank-${item.rank}` : ''}`}>
                {String(item.rank).padStart(2, '0')}
              </strong>

              <div>
                <div className="leader-name-line">
                  {badge && isDuplicateModelLabel && (
                    <i className={`family-dot family-${badge.family}`} aria-hidden="true" />
                  )}
                  <b>{item.playerName}</b>
                  {badge && !isDuplicateModelLabel && (
                    <em className={`model-chip family-${badge.family}`} title={badgeText}>
                      {badgeText}
                    </em>
                  )}
                  {effortText && (
                    <em
                      className={`effort-chip ${classifyEffortTone(effortText)}`}
                      title={`${copy.effortLabel}: ${effortText}`}
                    >
                      {effortText}
                    </em>
                  )}
                </div>
                <div className="leader-sub-line">
                  <small>
                    {item.scriptName}
                    {item.contributorName ? ` · by ${item.contributorName}` : ''}
                  </small>
                  {onOpenHistory && (item.historyCount ?? 0) > 0 && (
                    <button
                      type="button"
                      className="history-count-btn"
                      title={
                        language === 'zh'
                          ? `查看 ${item.historyCount} 个历史归档版本`
                          : `View ${item.historyCount} archived revisions`
                      }
                      onClick={e => {
                        e.stopPropagation()
                        onOpenHistory(item)
                      }}
                    >
                      ↺{item.historyCount}
                    </button>
                  )}
                </div>
              </div>

              <span
                className={`leader-pts${hasLeaguePts ? '' : ' empty'}`}
                title={hasLeaguePts ? `${copy.leaguePointsTitle}: ${ptsText}` : copy.leaguePointsEmpty}
              >
                {ptsText}
              </span>

              <div
                className="leader-actions"
                onClick={duelMode ? event => event.stopPropagation() : undefined}
              >
                {duelMode ? (
                  <>
                    <button
                      type="button"
                      className={`duel-pick-btn pick-red${isPickedRed ? ' active' : ''}`}
                      title={copy.duel.setRedTip}
                      onClick={() => onSelectDuelRed(isPickedRed ? null : item)}
                    >
                      {copy.duel.setRed}
                    </button>
                    <button
                      type="button"
                      className={`duel-pick-btn pick-blue${isPickedBlue ? ' active' : ''}`}
                      title={copy.duel.setBlueTip}
                      onClick={() => onSelectDuelBlue(isPickedBlue ? null : item)}
                    >
                      {copy.duel.setBlue}
                    </button>
                  </>
                ) : (
                  <>
                    {isAdmin && (
                      <>
                        <button
                          type="button"
                          className="reorder-btn"
                          disabled={item.rank <= 1}
                          title={copy.moveUp}
                          onClick={() => onReorder(item.rank, item.rank - 1)}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="reorder-btn"
                          disabled={item.rank >= items.length}
                          title={copy.moveDown}
                          onClick={() => onReorder(item.rank, item.rank + 1)}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="delete-entry-btn"
                          title={copy.deleteEntry}
                          aria-label={copy.deleteEntry}
                          onClick={() => onRequestDelete(item)}
                        >
                          ✕
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="challenge-btn"
                      onClick={() => onChallenge(item, '3d')}
                    >
                      {copy.challenge}
                    </button>
                    <button
                      type="button"
                      className="fast-challenge-btn"
                      title={copy.fastChallengeTitle}
                      aria-label={copy.fastChallengeTitle}
                      onClick={() => onChallenge(item, 'headless')}
                    >
                      ⚡
                    </button>
                  </>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {trimmedQuery && (
        <div className="leaderboard-more">
          <span>
            {language === 'zh'
              ? `定位第 ${trimmedQuery} 名 · 共 ${items.length} 名`
              : `Rank #${trimmedQuery} · ${items.length} total`}
          </span>
          <button type="button" onClick={() => onRankQueryChange('')}>
            {copy.clearLocate}
          </button>
        </div>
      )}
    </div>
  )
}
