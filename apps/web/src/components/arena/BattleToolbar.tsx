import type { SceneView } from '../../battleScene3D'
import type { AppCopy, Language } from '../../i18n'
import { TERRAIN_COLORS, TERRAIN_LEGEND } from './types'
import type { RunMode, VisionMode } from './types'

export interface BattleToolbarProps {
  language: Language
  copy: AppCopy
  runMode: RunMode
  running: boolean
  speed: number
  sceneView: SceneView
  vision: VisionMode
  showTerrainGuide: boolean
  showDebugDrawer: boolean
  theater: boolean
  onEnter3dMode: () => void
  onEnterHeadlessMode: () => void
  onTogglePlayPause: () => void
  onSpeedChange: (speed: number) => void
  onToggleSceneView: () => void
  onVisionChange: (vision: VisionMode) => void
  onTerrainGuideChange: (open: boolean) => void
  onToggleTerrainGuide: () => void
  onToggleDebugDrawer: () => void
  onRestartMatch: () => void
  onToggleTheater: () => void
}

export function BattleToolbar({
  language,
  copy,
  runMode,
  running,
  speed,
  sceneView,
  vision,
  showTerrainGuide,
  showDebugDrawer,
  theater,
  onEnter3dMode,
  onEnterHeadlessMode,
  onTogglePlayPause,
  onSpeedChange,
  onToggleSceneView,
  onVisionChange,
  onTerrainGuideChange,
  onToggleTerrainGuide,
  onToggleDebugDrawer,
  onRestartMatch,
  onToggleTheater,
}: BattleToolbarProps) {
  return (
    <div className="battle-toolbar">
      <div className="toolbar-group toolbar-left">
        <div className="mode-switch" role="group" aria-label={language === 'zh' ? '模拟模式' : 'Simulation mode'}>
          <button type="button" className={runMode === '3d' ? 'active' : ''} onClick={onEnter3dMode}>
            {copy.headless.mode3d}
          </button>
          <button
            type="button"
            className={runMode === 'headless' ? 'active' : ''}
            onClick={onEnterHeadlessMode}
          >
            {copy.headless.modeFast}
          </button>
        </div>

        {runMode === '3d' && (
          <>
            <button
              type="button"
              className="icon-button"
              onClick={onTogglePlayPause}
              title={copy.playPauseTip}
              aria-label={copy.playPauseTip}
            >
              {running ? 'Ⅱ' : '▶'}
            </button>
            <select
              value={speed}
              aria-label={language === 'zh' ? '播放倍速' : 'Playback speed'}
              onChange={event => onSpeedChange(Number(event.target.value))}
            >
              {[1, 2, 4, 8].map(value => (
                <option key={value} value={value}>
                  {value}
                  {copy.speedSuffix}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="icon-button"
              onClick={onToggleSceneView}
              title={copy.viewToggleTip}
            >
              {sceneView === 'tilted' ? copy.viewTilted : copy.viewTop}
            </button>
            <select
              value={vision}
              aria-label={language === 'zh' ? '迷雾视角' : 'Vision mode'}
              onChange={event => onVisionChange(event.target.value as VisionMode)}
            >
              <option value="all">{copy.godView}</option>
              <option value="red">{copy.redFog}</option>
              <option value="blue">{copy.blueFog}</option>
            </select>
          </>
        )}
      </div>

      <div className="toolbar-group toolbar-right">
        {runMode === '3d' && (
          <div className="terrain-guide-wrap" onMouseLeave={() => onTerrainGuideChange(false)}>
            <button
              type="button"
              className={`icon-button${showTerrainGuide ? ' active-toggle' : ''}`}
              title={copy.terrainGuideTip}
              aria-label={copy.terrainGuideTip}
              onMouseEnter={() => onTerrainGuideChange(true)}
              onClick={onToggleTerrainGuide}
            >
              ?
            </button>
            {showTerrainGuide && (
              <div className="terrain-popover">
                {TERRAIN_LEGEND.map(item => (
                  <div className="terrain-popover-row" key={item.kind}>
                    <i style={{ background: TERRAIN_COLORS[item.kind] }} />
                    <b>{language === 'zh' ? item.zh : item.en}</b>
                    <span>{language === 'zh' ? item.detailZh : item.detailEn}</span>
                  </div>
                ))}
                <div className="terrain-popover-foot">
                  <span>{copy.spectator}</span>
                  <span>{copy.dragZoom}</span>
                </div>
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          className={`icon-button${showDebugDrawer ? ' active-toggle' : ''}`}
          onClick={onToggleDebugDrawer}
          title={copy.debugToggleTip}
          aria-label={copy.debugToggleTip}
        >
          ⌁
        </button>
        <button
          type="button"
          className="icon-button"
          onClick={onRestartMatch}
          title={copy.resetMatchTip}
          aria-label={copy.resetMatchTip}
        >
          ↻
        </button>
        <button
          type="button"
          className={`icon-button${theater ? ' active-toggle' : ''}`}
          onClick={onToggleTheater}
          title={copy.theaterTitle}
          aria-label={copy.theaterTitle}
        >
          {theater ? copy.theaterOff : copy.theaterOn}
        </button>
      </div>
    </div>
  )
}
