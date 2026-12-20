import type { MapHudCopy } from '../../MapHud'
import { MapHud } from '../../MapHud'
import type { AppCopy, Language } from '../../i18n'
import { classifyModelFamily } from '../../scriptMeta'
import type { LeaderboardItem } from '../LeaderboardPanel'
import { BattleCanvas3D } from './BattleCanvas3D'
import { BattleToolbar } from './BattleToolbar'
import { DebugDrawer } from './DebugDrawer'
import { HeadlessArenaPanel } from './HeadlessArenaPanel'
import { HeadlessCompactHud } from './HeadlessCompactHud'
import { MatchReport } from './MatchReport'
import { MiniMap } from './MiniMap'
import { formatTime } from './types'
import type { useArenaMatch } from '../../hooks/useArenaMatch'

export type ArenaMatchState = ReturnType<typeof useArenaMatch>

export interface ArenaViewportProps {
  arena: ArenaMatchState
  language: Language
  copy: AppCopy
  mapHudCopy: MapHudCopy
  hasScript: boolean
  detectedModel: string | null
  hudRedLabel: string
  hudRedModel: string | null
  theater: boolean
  showTerrainGuide: boolean
  showDebugDrawer: boolean
  isAdmin: boolean
  challenge: LeaderboardItem | null
  challengeResultOpen: boolean
  onTerrainGuideChange: (open: boolean) => void
  onToggleTerrainGuide: () => void
  onToggleDebugDrawer: () => void
  onCloseDebugDrawer: () => void
  onToggleTheater: () => void
  onStart3dFromStandby: () => void
  onRechallenge: (target: LeaderboardItem) => void
  onOpenClaim: () => void
}

export function ArenaViewport({
  arena,
  language,
  copy,
  mapHudCopy,
  hasScript,
  detectedModel,
  hudRedLabel,
  hudRedModel,
  theater,
  showTerrainGuide,
  showDebugDrawer,
  isAdmin,
  challenge,
  challengeResultOpen,
  onTerrainGuideChange,
  onToggleTerrainGuide,
  onToggleDebugDrawer,
  onCloseDebugDrawer,
  onToggleTheater,
  onStart3dFromStandby,
  onRechallenge,
  onOpenClaim,
}: ArenaViewportProps) {
  return (
    <section className="left-column">
      {arena.runMode === 'headless' && (
        <HeadlessCompactHud
          copy={copy}
          redLabel={hudRedLabel}
          redModel={hudRedModel}
          blueLabel={arena.appliedBlueName}
          running={arena.running}
          matchStarted={arena.matchStarted}
          tick={arena.tick}
          phase={arena.phase}
          isDraw={Boolean(arena.outcome?.draw)}
        />
      )}

      <div className="panel battle-panel">
        <BattleToolbar
          language={language}
          copy={copy}
          runMode={arena.runMode}
          running={arena.running}
          speed={arena.speed}
          sceneView={arena.sceneView}
          vision={arena.vision}
          showTerrainGuide={showTerrainGuide}
          showDebugDrawer={showDebugDrawer}
          theater={theater}
          onEnter3dMode={arena.enter3dMode}
          onEnterHeadlessMode={() => arena.enterHeadlessMode(false)}
          onTogglePlayPause={arena.togglePlayPause}
          onSpeedChange={arena.setSpeed}
          onToggleSceneView={() => arena.setSceneView(value => (value === 'tilted' ? 'top' : 'tilted'))}
          onVisionChange={arena.setVision}
          onTerrainGuideChange={onTerrainGuideChange}
          onToggleTerrainGuide={onToggleTerrainGuide}
          onToggleDebugDrawer={onToggleDebugDrawer}
          onRestartMatch={() => arena.manualRestartMatch()}
          onToggleTheater={onToggleTheater}
        />

        <div className="canvas-wrap">
          {arena.runMode === '3d' ? (
            <>
              <BattleCanvas3D
                units={arena.units}
                nodes={arena.nodes}
                bases={arena.bases}
                terrain={arena.terrain}
                recentAttacks={arena.recentAttacks}
                projectiles={arena.projectiles}
                vision={arena.vision}
                tick={arena.tick}
                view={arena.sceneView}
                onZoomChange={arena.setZoom}
              />
              <MapHud
                names={{ red: hudRedLabel, blue: arena.appliedBlueName }}
                redModel={
                  hudRedModel ? (
                    <em className={`model-pill family-${classifyModelFamily(hudRedModel)}`}>{hudRedModel}</em>
                  ) : null
                }
                hq={{ red: arena.redBase, blue: arena.blueBase }}
                resources={arena.resources}
                income={arena.income}
                owned={arena.owned}
                nodeCount={arena.nodes.length}
                counts={arena.counts}
                units={arena.units}
                strategic={arena.strategic}
                tick={arena.tick}
                timeLabel={formatTime(arena.tick, arena.maxTicks)}
                phaseLabel={arena.outcome?.draw ? copy.draw : copy.phaseNames[arena.phase]}
                phaseClass={`phase-${arena.phase}`}
                statusLabel={arena.running ? copy.live : arena.matchStarted ? copy.paused : copy.standby}
                statusClass={arena.running ? 'live-chip' : 'paused-chip'}
                copy={mapHudCopy}
              />
              <div className="minimap-wrap">
                <MiniMap
                  units={arena.units}
                  nodes={arena.nodes}
                  terrain={arena.terrain}
                  vision={arena.vision}
                  zoom={arena.zoom}
                  onJump={(x, y) => window.dispatchEvent(new CustomEvent('arena-camera-jump', { detail: { x, y } }))}
                />
              </div>
              {!arena.matchStarted && (
                <div className={`standby-banner${showDebugDrawer ? ' shifted' : ''}`}>
                  <span>
                    {hasScript ? (
                      <>
                        {detectedModel && (
                          <em className={`model-pill family-${classifyModelFamily(detectedModel)}`}>
                            {detectedModel}
                          </em>
                        )}
                        {copy.standbyReady}
                      </>
                    ) : (
                      copy.standbyEmpty
                    )}
                  </span>
                  {hasScript && (
                    <div className="standby-actions">
                      <button type="button" className="accent" onClick={onStart3dFromStandby}>
                        {copy.startBattle}
                      </button>
                      <button type="button" onClick={() => arena.enterHeadlessMode(true)}>
                        {copy.headless.quickRun}
                      </button>
                    </div>
                  )}
                </div>
              )}
              {arena.outcome && arena.reportOpen && (
                <MatchReport
                  outcome={arena.outcome}
                  stats={arena.stats}
                  bases={{ red: arena.redBase, blue: arena.blueBase }}
                  owned={arena.owned}
                  nodeCount={arena.nodes.length}
                  names={{
                    red: arena.appliedRedModel ? `[${arena.appliedRedModel}] ${arena.appliedRedName}` : arena.appliedRedName,
                    blue: arena.appliedBlueName,
                  }}
                  copy={copy.report}
                  challenge={Boolean(challenge)}
                  isAdmin={isAdmin}
                  guestWinHint={copy.admin.guestWinHint}
                  countdown={arena.countdown}
                  onNext={() => arena.manualRestartMatch()}
                  onRechallenge={() => challenge && onRechallenge(challenge)}
                  onReview={arena.stayAndReview}
                />
              )}
              {arena.outcome && !arena.reportOpen && !challengeResultOpen && (
                <div className={`report-badge${showDebugDrawer ? ' shifted' : ''}`}>
                  <span>{copy.report.reviewHint}</span>
                  <button type="button" onClick={() => arena.setReportOpen(true)}>
                    {copy.report.reopen}
                  </button>
                  <button
                    type="button"
                    className="accent"
                    onClick={() => (challenge ? onRechallenge(challenge) : arena.manualRestartMatch())}
                  >
                    {challenge ? copy.report.rechallenge : copy.report.restart}
                  </button>
                </div>
              )}
            </>
          ) : (
            <HeadlessArenaPanel
              started={arena.matchStarted}
              running={arena.running}
              tick={arena.tick}
              maxTicks={arena.maxTicks}
              phase={arena.phase}
              phaseLabel={arena.outcome?.draw ? copy.draw : copy.phaseNames[arena.phase]}
              outcome={arena.outcome}
              stats={arena.stats}
              bases={{ red: arena.redBase, blue: arena.blueBase }}
              resources={arena.resources}
              income={arena.income}
              owned={arena.owned}
              nodeCount={arena.nodes.length}
              counts={arena.counts}
              names={{ red: hudRedLabel, blue: arena.appliedBlueName }}
              redModel={hudRedModel}
              timing={arena.timing}
              simStats={arena.headlessStats}
              language={language}
              copy={copy.headless}
              reportCopy={copy.report}
              challenge={challenge}
              isAdmin={isAdmin}
              guestWinHint={copy.admin.guestWinHint}
              onStart={() => arena.enterHeadlessMode(true)}
              onToggleRun={arena.togglePlayPause}
              onRerun={() => (challenge ? onRechallenge(challenge) : arena.manualRestartMatch())}
              onSwitch3d={arena.enter3dMode}
              onOpenClaim={onOpenClaim}
            />
          )}

          {showDebugDrawer && (
            <DebugDrawer
              language={language}
              copy={copy}
              runMode={arena.runMode}
              timing={arena.timing}
              logs={arena.logs}
              onClose={onCloseDebugDrawer}
            />
          )}
        </div>
      </div>
    </section>
  )
}
