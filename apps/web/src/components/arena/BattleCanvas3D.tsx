import { useEffect, useRef } from 'react'
// Type-only import: the Three.js scene (and three itself) is loaded lazily in BattleCanvas3D.
import type {
  BattleScene3D,
  SceneAttack,
  SceneBase,
  SceneNode,
  SceneProjectile,
  SceneProps,
  SceneUnit,
  SceneView,
} from '../../battleScene3D'
import type { AttackView, Base, Node, Unit, VisionMode } from './types'

export interface BattleCanvas3DProps {
  units: Unit[]
  nodes: Node[]
  bases: Base[]
  terrain: Uint8Array | number[]
  recentAttacks: AttackView[]
  projectiles: SceneProjectile[]
  vision: VisionMode
  tick: number
  view: SceneView
  onZoomChange: (zoom: number) => void
}

export function BattleCanvas3D({
  units,
  nodes,
  bases,
  terrain,
  recentAttacks,
  projectiles,
  vision,
  tick,
  view,
  onZoomChange,
}: BattleCanvas3DProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const sceneRef = useRef<BattleScene3D | null>(null)
  const props: SceneProps = {
    units: units as SceneUnit[],
    nodes: nodes as SceneNode[],
    bases: bases as SceneBase[],
    terrain,
    recentAttacks: recentAttacks as SceneAttack[],
    projectiles,
    vision,
    tick,
    view,
    onZoom: onZoomChange,
  }
  const latestProps = useRef(props)
  latestProps.current = props

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let disposed = false
    let scene: BattleScene3D | null = null
    let observer: ResizeObserver | null = null
    // Three.js lives in its own lazily loaded chunk so the main bundle stays small.
    import('../../battleScene3D')
      .then(({ BattleScene3D: Scene }) => {
        if (disposed) return
        try {
          scene = new Scene(host, latestProps.current)
          sceneRef.current = scene
        } catch {
          host.textContent = 'WebGL unavailable · tactical fallback'
          return
        }
        observer = new ResizeObserver(() => scene?.resize())
        observer.observe(host)
      })
      .catch(() => {
        if (!disposed) host.textContent = '3D scene failed to load'
      })
    return () => {
      disposed = true
      observer?.disconnect()
      scene?.dispose()
      sceneRef.current = null
    }
  }, [])

  useEffect(() => {
    sceneRef.current?.update(latestProps.current)
  }, [units, nodes, bases, terrain, recentAttacks, projectiles, vision, tick, view, onZoomChange])

  return <div ref={hostRef} className="battle-canvas-3d-host" aria-label="Three.js 150乘150三维战场" />
}
