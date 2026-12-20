import { useEffect, useRef, useState } from 'react'
import { MAP_SIZE, MINIMAP_PX, TEAM_COLORS, TERRAIN_COLORS } from './types'
import type { Node, Unit, VisionMode } from './types'

export interface MiniMapProps {
  units: Unit[]
  nodes: Node[]
  terrain: Uint8Array | number[]
  vision: VisionMode
  zoom: number
  onJump: (x: number, y: number) => void
}

export function MiniMap({ units, nodes, terrain, vision, zoom, onJump }: MiniMapProps) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [center, setCenter] = useState({ x: MAP_SIZE / 2, y: MAP_SIZE / 2 })

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ x: number; y: number }>).detail
      if (detail) setCenter(detail)
    }
    window.addEventListener('arena-camera-target', handler)
    return () => window.removeEventListener('arena-camera-target', handler)
  }, [])

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')!
    ctx.clearRect(0, 0, MINIMAP_PX, MINIMAP_PX)
    ctx.fillStyle = '#120f0c'
    ctx.fillRect(0, 0, MINIMAP_PX, MINIMAP_PX)
    const cell = MINIMAP_PX / MAP_SIZE
    for (let y = 0; y < MAP_SIZE; y += 1) {
      for (let x = 0; x < MAP_SIZE; x += 1) {
        const kind = Number(terrain[y * MAP_SIZE + x] ?? 0)
        ctx.fillStyle = TERRAIN_COLORS[kind] ?? TERRAIN_COLORS[0]
        ctx.fillRect(x * cell, y * cell, cell + 0.4, cell + 0.4)
      }
    }
    nodes.forEach(n => {
      ctx.fillStyle = TEAM_COLORS[n.owner]
      ctx.fillRect(n.x * cell - 1.5, n.y * cell - 1.5, 3, 3)
    })
    units.forEach(u => {
      if (vision !== 'all' && u.team !== vision) return
      ctx.fillStyle = TEAM_COLORS[u.team]
      ctx.fillRect(u.x * cell - 1, u.y * cell - 1, 2, 2)
    })
    const viewport = Math.max(16, Math.min(MINIMAP_PX, MAP_SIZE / Math.max(0.5, zoom)))
    const offsetX = Math.max(0, Math.min(MINIMAP_PX - viewport, (center.x / MAP_SIZE) * MINIMAP_PX - viewport / 2))
    const offsetY = Math.max(0, Math.min(MINIMAP_PX - viewport, (center.y / MAP_SIZE) * MINIMAP_PX - viewport / 2))
    ctx.strokeStyle = 'rgba(242,196,109,.85)'
    ctx.strokeRect(offsetX, offsetY, viewport, viewport)
  }, [units, nodes, terrain, vision, zoom, center])

  return (
    <button
      type="button"
      className="minimap-button"
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect()
        onJump(((event.clientX - rect.left) / rect.width) * MAP_SIZE, ((event.clientY - rect.top) / rect.height) * MAP_SIZE)
      }}
      aria-label="小地图跳转"
    >
      <canvas ref={ref} width={MINIMAP_PX} height={MINIMAP_PX} />
    </button>
  )
}
