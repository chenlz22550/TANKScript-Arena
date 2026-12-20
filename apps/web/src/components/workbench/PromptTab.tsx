import { useMemo, useState } from 'react'
import {
  CAPTURE_WEIGHT,
  HQ_DAMAGE_MULTIPLIER,
  MATCHUPS,
  TERRAIN_CONFIGS,
  UNIT_CONFIGS,
} from '@tankscript/engine'
import type { Terrain, UnitType } from '@tankscript/engine'
import { SCRIPT_PROMPT } from '../../scriptPrompt'
import type { WorkbenchToolsCopy } from './workbenchToolsCopy'

const UNIT_ORDER: UnitType[] = ['light', 'medium', 'heavy']
const TERRAIN_ORDER: Terrain[] = [0, 1, 2, 3, 4, 5]

const COMMANDS_EXAMPLE = `return {
  spawns: [
    { nodeId: state.myBase.id, unitType: 'medium' }, // <= 64
  ],
  actions: [
    {
      unitId: u.id,
      move: { dx: targetX - u.x, dy: targetY - u.y }, // 方向向量
      fire: { targetId: enemy.id, highArc: false },   // 或 { x, y, highArc }
    },
  ], // <= 600
  logs: ['t=' + state.tick + ' push core'], // <= 20
}`

function todayIsoDate(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export interface UsePromptTabOptions {
  language: 'zh' | 'en'
  copy: WorkbenchToolsCopy
  onNotify?: (message: string) => void
}

export function usePromptTabState({ language, copy, onNotify }: UsePromptTabOptions) {
  const [copiedPrompt, setCopiedPrompt] = useState(false)
  const [copiedMeta, setCopiedMeta] = useState(false)
  const [openAcc, setOpenAcc] = useState<Record<string, boolean>>({
    meta: true,
    sandbox: false,
    commands: false,
    units: false,
    terrains: false,
  })
  const [rawPromptOpen, setRawPromptOpen] = useState(false)

  const metaHeaderSnippet = useMemo(
    () => [
      '// @model Gemini 2.5 Pro',
      '// @effort high',
      `// @date ${todayIsoDate()}`,
      `// @script ${language === 'zh' ? '沙漠闪电战' : 'Desert Blitz'}`,
    ].join('\n'),
    [language],
  )

  const toggleAcc = (key: string) => {
    setOpenAcc((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const handleCopyPrompt = () => {
    if (!navigator.clipboard?.writeText) {
      onNotify?.(copy.copyFallback)
      setRawPromptOpen(true)
      return
    }
    navigator.clipboard.writeText(SCRIPT_PROMPT).then(
      () => {
        setCopiedPrompt(true)
        onNotify?.(`${copy.copiedBtn} · ${SCRIPT_PROMPT.length.toLocaleString()}`)
        window.setTimeout(() => setCopiedPrompt(false), 2000)
      },
      () => {
        onNotify?.(copy.copyFallback)
        setRawPromptOpen(true)
      },
    )
  }

  const handleCopyMeta = () => {
    if (!navigator.clipboard?.writeText) {
      onNotify?.(copy.copyFallback)
      return
    }
    navigator.clipboard.writeText(metaHeaderSnippet).then(
      () => {
        setCopiedMeta(true)
        onNotify?.(copy.copiedMeta)
        window.setTimeout(() => setCopiedMeta(false), 1800)
      },
      () => onNotify?.(copy.copyFallback),
    )
  }

  const toggleRawPrompt = () => {
    setRawPromptOpen((v) => !v)
  }

  return {
    copiedPrompt,
    copiedMeta,
    openAcc,
    rawPromptOpen,
    metaHeaderSnippet,
    toggleAcc,
    handleCopyPrompt,
    handleCopyMeta,
    toggleRawPrompt,
  }
}

export type PromptTabState = ReturnType<typeof usePromptTabState>

export interface PromptTabProps {
  copy: WorkbenchToolsCopy
  state: PromptTabState
}

export function PromptTab({ copy, state }: PromptTabProps) {
  const {
    copiedPrompt,
    copiedMeta,
    openAcc,
    rawPromptOpen,
    metaHeaderSnippet,
    toggleAcc,
    handleCopyPrompt,
    handleCopyMeta,
    toggleRawPrompt,
  } = state

  return (
    <>
      <div className="wb-copy-hero">
        <button type="button" className="wb-btn wb-btn-primary" onClick={handleCopyPrompt}>
          {copiedPrompt ? copy.copiedBtn : copy.copyPromptBtn}
        </button>
        <div className="wb-copy-sub">
          <span>
            {SCRIPT_PROMPT.length.toLocaleString()} {copy.charsLabel}
          </span>
          {copiedPrompt && <span className="wb-copied-tag">OK</span>}
        </div>
      </div>

      <div className="wb-accordion-list">
        {/* 1. Metadata header spec */}
        <div className={`wb-acc-card${openAcc.meta ? ' open' : ''}`}>
          <button type="button" className="wb-acc-head" onClick={() => toggleAcc('meta')}>
            <span>{copy.accMeta}</span>
            <span className="wb-acc-chevron">{openAcc.meta ? '▾' : '▸'}</span>
          </button>
          {openAcc.meta && (
            <div className="wb-acc-body">
              <span>{copy.metaNote}</span>
              <pre className="wb-code-block">{metaHeaderSnippet}</pre>
              <div className="wb-inline-row">
                <span className="wb-card-sub">@model / @effort / @date / @script</span>
                <button type="button" className="wb-btn wb-btn-accent" onClick={handleCopyMeta}>
                  {copiedMeta ? '✓' : copy.copyMetaBtn}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* 2. Sandbox rules & 25ms budget */}
        <div className={`wb-acc-card${openAcc.sandbox ? ' open' : ''}`}>
          <button type="button" className="wb-acc-head" onClick={() => toggleAcc('sandbox')}>
            <span>{copy.accSandbox}</span>
            <span className="wb-acc-chevron">{openAcc.sandbox ? '▾' : '▸'}</span>
          </button>
          {openAcc.sandbox && (
            <div className="wb-acc-body">
              <ul className="wb-rule-list">
                {copy.sandboxRules.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* 3. ScriptCommands example */}
        <div className={`wb-acc-card${openAcc.commands ? ' open' : ''}`}>
          <button type="button" className="wb-acc-head" onClick={() => toggleAcc('commands')}>
            <span>{copy.accCommands}</span>
            <span className="wb-acc-chevron">{openAcc.commands ? '▾' : '▸'}</span>
          </button>
          {openAcc.commands && (
            <div className="wb-acc-body">
              <span>{copy.commandsNote}</span>
              <pre className="wb-code-block">{COMMANDS_EXAMPLE}</pre>
            </div>
          )}
        </div>

        {/* 4. Units & Matchup table */}
        <div className={`wb-acc-card${openAcc.units ? ' open' : ''}`}>
          <button type="button" className="wb-acc-head" onClick={() => toggleAcc('units')}>
            <span>{copy.accUnits}</span>
            <span className="wb-acc-chevron">{openAcc.units ? '▾' : '▸'}</span>
          </button>
          {openAcc.units && (
            <div className="wb-acc-body">
              <div className="wb-table-wrap">
                <table className="wb-ref-table">
                  <thead>
                    <tr>
                      <th>{copy.unitHeaders.type}</th>
                      <th>{copy.unitHeaders.cost}</th>
                      <th>{copy.unitHeaders.hp}</th>
                      <th>{copy.unitHeaders.spd}</th>
                      <th>{copy.unitHeaders.vis}</th>
                      <th>{copy.unitHeaders.rng}</th>
                      <th>{copy.unitHeaders.atk}</th>
                      <th>{copy.unitHeaders.hq}</th>
                      <th>{copy.unitHeaders.cap}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {UNIT_ORDER.map((type) => {
                      const cfg = UNIT_CONFIGS[type]
                      return (
                        <tr key={type}>
                          <td><strong>{copy.unitLabels[type]}</strong></td>
                          <td>{cfg.cost}</td>
                          <td>{cfg.maxHp}</td>
                          <td>{cfg.speed}</td>
                          <td>{cfg.vision}</td>
                          <td>{cfg.minRange > 0 ? `${cfg.minRange}~${cfg.maxRange}` : `0~${cfg.maxRange}`}</td>
                          <td>{cfg.attack}/{cfg.attackCooldown}</td>
                          <td>×{HQ_DAMAGE_MULTIPLIER[type]}</td>
                          <td>{CAPTURE_WEIGHT[type]}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>

              <div className="wb-card-sub" style={{ marginTop: 4 }}>{copy.matchupTitle}</div>
              <div className="wb-table-wrap" style={{ marginTop: 0 }}>
                <table className="wb-ref-table">
                  <thead>
                    <tr>
                      <th>ATK \ DEF</th>
                      {UNIT_ORDER.map((def) => (
                        <th key={def}>{copy.unitLabels[def]}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {UNIT_ORDER.map((atk) => (
                      <tr key={atk}>
                        <td><strong>{copy.unitLabels[atk]}</strong></td>
                        {UNIT_ORDER.map((def) => {
                          const mult = MATCHUPS[atk][def]
                          const cls = mult > 1 ? 'wb-mult-up' : mult < 1 ? 'wb-mult-down' : 'wb-mult-flat'
                          return (
                            <td key={def} className={cls}>
                              ×{mult}
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* 5. Terrains table */}
        <div className={`wb-acc-card${openAcc.terrains ? ' open' : ''}`}>
          <button type="button" className="wb-acc-head" onClick={() => toggleAcc('terrains')}>
            <span>{copy.accTerrains}</span>
            <span className="wb-acc-chevron">{openAcc.terrains ? '▾' : '▸'}</span>
          </button>
          {openAcc.terrains && (
            <div className="wb-acc-body">
              <div className="wb-table-wrap">
                <table className="wb-ref-table">
                  <thead>
                    <tr>
                      <th>{copy.terrainHeaders.name}</th>
                      <th>{copy.terrainHeaders.elev}</th>
                      <th>{copy.terrainHeaders.spd}</th>
                      <th>{copy.terrainHeaders.dmg}</th>
                      <th>{copy.terrainHeaders.stealth}</th>
                      <th>{copy.terrainHeaders.bonus}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {TERRAIN_ORDER.map((id) => {
                      const t = TERRAIN_CONFIGS[id]
                      const bonusText =
                        id === 1
                          ? copy.blocksDirect
                          : id === 5
                            ? copy.highlandBonus
                            : '—'
                      return (
                        <tr key={id}>
                          <td><strong>{id} {copy.terrainNames[id]}</strong></td>
                          <td>{t.elevation}/{t.coverHeight}</td>
                          <td>{t.passable ? `×${t.speedMultiplier}` : copy.impassable}</td>
                          <td>{t.passable ? `×${t.damageTakenMultiplier}` : '—'}</td>
                          <td>{t.passable ? `×${t.stealthFactor}` : '—'}</td>
                          <td>{bonusText}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>

      <button
        type="button"
        className="wb-btn wb-raw-toggle"
        onClick={toggleRawPrompt}
      >
        <span>{rawPromptOpen ? copy.collapseRaw : copy.expandRaw}</span>
        <span>{rawPromptOpen ? '▴' : '▾'}</span>
      </button>

      {rawPromptOpen && (
        <pre className="wb-raw-pre wb-scroll">{SCRIPT_PROMPT}</pre>
      )}
    </>
  )
}
