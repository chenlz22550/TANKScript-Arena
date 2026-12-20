export type TopBarView = 'arena' | 'workbench' | 'stats'
export type TopBarLanguage = 'zh' | 'en'

export interface TopBarProps {
  activeView: TopBarView
  language: TopBarLanguage
  isAdmin: boolean
  leagueModalOpen: boolean
  serverOnline?: boolean
  onSelectView: (view: TopBarView) => void
  onOpenLeague: () => void
  onLogoutAdmin: () => void
  onToggleLanguage: () => void
}

const TOPBAR_COPY = {
  zh: {
    arena: '战场观战',
    workbench: '脚本工作台',
    stats: '📊 数据统计',
    league: '🏆 一键联赛',
    online: '在线',
    offline: '离线',
    onlineTip: '服务在线 · 已连接排行榜服务',
    offlineTip: '服务离线 · 当前仅本地试玩可用',
    adminBadge: '🛡 管理员',
    adminTip: '当前为管理员模式：可替换与调整排行榜模型次序（点击退出）',
    langSwitchLabel: '切换为英文',
    langToggleText: 'EN',
  },
  en: {
    arena: 'Battlefield',
    workbench: 'AI Script Lab',
    stats: '📊 Analytics',
    league: '🏆 League',
    online: 'Online',
    offline: 'Offline',
    onlineTip: 'Server online · Leaderboard connected',
    offlineTip: 'Server offline · Local playtest only',
    adminBadge: '🛡 Admin',
    adminTip: 'Admin mode: can replace & reorder leaderboard rankings (click to sign out)',
    langSwitchLabel: 'Switch to Chinese',
    langToggleText: '中文',
  },
} as const

export function TopBar({
  activeView,
  language,
  isAdmin,
  leagueModalOpen,
  serverOnline = true,
  onSelectView,
  onOpenLeague,
  onLogoutAdmin,
  onToggleLanguage,
}: TopBarProps) {
  const copy = TOPBAR_COPY[language]

  return (
    <header className="topbar">
      <div className="brand-mark">
        <span className="brand-icon" aria-hidden="true">◈</span>
        <strong>
          TANK<span>Script</span> Arena
        </strong>
      </div>

      <nav className="top-nav" aria-label={language === 'zh' ? '主导航' : 'Primary navigation'}>
        <button
          type="button"
          className={activeView === 'arena' && !leagueModalOpen ? 'active' : ''}
          onClick={() => onSelectView('arena')}
        >
          {copy.arena}
        </button>
        <button
          type="button"
          className={activeView === 'workbench' && !leagueModalOpen ? 'active' : ''}
          onClick={() => onSelectView('workbench')}
        >
          {copy.workbench}
        </button>
        {isAdmin && (
          <>
            <button
              type="button"
              className={activeView === 'stats' && !leagueModalOpen ? 'active' : ''}
              onClick={() => onSelectView('stats')}
              title={copy.stats}
            >
              {copy.stats}
            </button>
            <button
              type="button"
              className={leagueModalOpen ? 'active' : ''}
              onClick={onOpenLeague}
              title={copy.league}
            >
              {copy.league}
            </button>
          </>
        )}
      </nav>

      <div className="top-meta">
        <span
          className={`server-status${serverOnline ? '' : ' is-offline'}`}
          title={serverOnline ? copy.onlineTip : copy.offlineTip}
        >
          <i aria-hidden="true" />
          <span>{serverOnline ? copy.online : copy.offline}</span>
        </span>
        {isAdmin && (
          <button
            type="button"
            className="role-toggle is-admin"
            title={copy.adminTip}
            onClick={onLogoutAdmin}
          >
            {copy.adminBadge}
          </button>
        )}
        <button
          type="button"
          className="language-toggle"
          onClick={onToggleLanguage}
          aria-label={copy.langSwitchLabel}
        >
          {copy.langToggleText}
        </button>
      </div>
    </header>
  )
}
