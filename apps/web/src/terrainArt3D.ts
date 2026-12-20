import * as THREE from 'three'
import { BASE_POSITIONS, createResourceNodes, fbmNoise, ROAD_PATHS, TERRAIN_CONFIGS } from '@tankscript/engine'
import type { Terrain } from '@tankscript/engine'

/**
 * Realistic desert-war sand table built from the engine's 150×150 terrain array:
 * - one 1500×1500 procedural albedo map (10 px per tile): sand / gravel plain, basalt rock, asphalt roads with lane
 *   markings and steel bridges, pine-needle forest floor, murky swamp, sandstone plateaus with terrace edges, craters;
 * - an exact height mesh (TERRAIN_CONFIGS.elevation) with rock-strata cliff faces and a heavy rock plinth;
 * - instanced rock ridges, layered pines, gravel, sandbag walls and bridge guard rails (purely visual).
 */

const SIZE = 150
const HALF = SIZE / 2
const PX = 10
const elevationOf = (kind: number) => TERRAIN_CONFIGS[kind as Terrain]?.elevation ?? 0

type RGB = [number, number, number]
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
const clamp01 = (v: number) => v < 0 ? 0 : v > 1 ? 1 : v

const C = {
  sand: [156, 133, 99] as RGB, sandDark: [132, 110, 80] as RGB, sandLight: [178, 154, 115] as RGB,
  rock: [86, 73, 62] as RGB, basalt: [64, 61, 58] as RGB, rockLight: [110, 95, 80] as RGB,
  gravel: [118, 108, 94] as RGB,
  forest: [67, 92, 56] as RGB, forestDark: [44, 60, 37] as RGB, forestLight: [88, 104, 64] as RGB,
  bank: [82, 90, 70] as RGB, water: [50, 60, 50] as RGB,
  plateau: [196, 162, 108] as RGB, plateauDark: [176, 141, 92] as RGB, terrace: [218, 192, 142] as RGB, step: [128, 100, 64] as RGB,
}

/** Deterministic integer hash → [0, 1). */
function hash(x: number, y: number, s: number) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(s | 0, 2246822519)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}
function seeded(seed: number) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296 } }

/** Bilinear value-noise lattice sampled in pixel space (cell = `cell` px), values in [-1, 1]. */
function lattice(cell: number, seed: number) {
  const n = Math.ceil(SIZE * PX / cell) + 2
  const grid = new Float32Array(n * n)
  for (let y = 0; y < n; y += 1) for (let x = 0; x < n; x += 1) grid[y * n + x] = hash(x, y, seed) * 2 - 1
  return (px: number, py: number) => {
    const gx = px / cell, gy = py / cell, ix = gx | 0, iy = gy | 0, fx = gx - ix, fy = gy - iy
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy), i = iy * n + ix
    const a = grid[i], b = grid[i + 1], c = grid[i + n], d = grid[i + n + 1]
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy
  }
}

/** Distance (in tiles, 4-neighbour BFS) from every tile of `kind` to the nearest tile of another kind. */
function interiorDepth(terrain: ArrayLike<number>, kind: number) {
  const depth = new Float32Array(SIZE * SIZE).fill(0)
  const queue: number[] = []
  for (let i = 0; i < SIZE * SIZE; i += 1) if (Number(terrain[i]) === kind) depth[i] = Infinity
  for (let i = 0; i < SIZE * SIZE; i += 1) {
    if (depth[i] !== Infinity) continue
    const x = i % SIZE, y = (i - x) / SIZE
    if ([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => { const nx = x + dx, ny = y + dy; return nx < 0 || ny < 0 || nx >= SIZE || ny >= SIZE || depth[ny * SIZE + nx] !== Infinity })) { depth[i] = 1; queue.push(i) }
  }
  for (let q = 0; q < queue.length; q += 1) {
    const i = queue[q], x = i % SIZE, y = (i - x) / SIZE
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= SIZE || ny >= SIZE) continue
      const j = ny * SIZE + nx; if (depth[j] === Infinity) { depth[j] = depth[i] + 1; queue.push(j) }
    }
  }
  return depth
}

interface BridgeRail { x: number; y: number; angle: number }

/** Paints the 1500×1500 albedo map; returns the canvas plus bridge rail anchors for the 3D guard rails. */
function paintGround(terrain: ArrayLike<number>): { canvas: HTMLCanvasElement; rails: BridgeRail[] } {
  const W = SIZE * PX
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = W
  const ctx = canvas.getContext('2d')!
  const img = ctx.createImageData(W, W), data = img.data
  const at = (x: number, y: number) => Number(terrain[(y < 0 ? 0 : y >= SIZE ? SIZE - 1 : y) * SIZE + (x < 0 ? 0 : x >= SIZE ? SIZE - 1 : x)] ?? 0)
  const warpA = lattice(6, 11), warpB = lattice(6, 23), mottle = lattice(5, 37), coarse = lattice(22, 41), crack = lattice(13, 53), strata = lattice(9, 67)
  // Low-frequency colour drift per tile corner (same fractal noise family as the engine's map generator).
  const low = new Float32Array((SIZE + 1) * (SIZE + 1))
  for (let y = 0; y <= SIZE; y += 1) for (let x = 0; x <= SIZE; x += 1) low[y * (SIZE + 1) + x] = fbmNoise(x, y, 5, 3, .06)
  const lowAt = (u: number, v: number) => { const ix = Math.min(SIZE - 1, u | 0), iy = Math.min(SIZE - 1, v | 0), fx = u - ix, fy = v - iy, i = iy * (SIZE + 1) + ix; return (low[i] * (1 - fx) + low[i + 1] * fx) * (1 - fy) + (low[i + SIZE + 1] * (1 - fx) + low[i + SIZE + 2] * fx) * fy }
  const swampDepth = interiorDepth(terrain, 4), forestDepth = interiorDepth(terrain, 3)
  const flat = (k: number) => k === 0 || k === 3 || k === 4
  for (let py = 0; py < W; py += 1) {
    const v = (py + .5) / PX, ty = v | 0, fy = v - ty
    for (let px = 0; px < W; px += 1) {
      const u = (px + .5) / PX, tx = u | 0, fx = u - tx
      const own = at(tx, ty)
      // Organic, feathered borders between the flat ground types; plateaus, rock and roads keep their exact tiles.
      let k = own
      if (flat(own)) { const kk = at(Math.floor(u + warpA(px, py) * .6), Math.floor(v + warpB(px, py) * .6)); if (flat(kk)) k = kk }
      const lo = lowAt(u, v), m = mottle(px, py), co = coarse(px, py), g = hash(px, py, 7) * 2 - 1
      let c: RGB
      if (k === 0) {
        c = mix(C.sandDark, C.sandLight, clamp01(.5 + lo * .9 + co * .25))
        c = mix(c, C.gravel, clamp01(m * .5 - .1))
        const cr = Math.abs(crack(px, py))
        if (cr < .035 && lo > -.05) c = mix(c, [96, 78, 56], .55 * (1 - cr / .035))
        const n = g * 7; c = [c[0] + n, c[1] + n, c[2] + n * .8]
        if (g > .955) c = mix(c, [205, 190, 160], .6); else if (g < -.965) c = mix(c, [80, 66, 50], .6)
      } else if (k === 1) {
        c = mix(C.basalt, C.rock, clamp01(.55 + co * .7 + lo * .4))
        c = mix(c, C.rockLight, clamp01(strata(px, py) * .6 + Math.sin((u * .8 + v * .45) * 5 + m * 2) * .25))
        const n = g * 13; c = [c[0] + n, c[1] + n, c[2] + n]
      } else if (k === 2) {
        c = mix(C.gravel, [96, 88, 76], clamp01(.5 + m * .5)); const n = g * 12; c = [c[0] + n, c[1] + n, c[2] + n]
      } else if (k === 3) {
        const depth = forestDepth[ty * SIZE + tx]
        c = mix(C.forestLight, C.forestDark, clamp01(.45 + co * .5 + Math.min(depth, 4) * .08))
        if (m < -.35) c = mix(c, [52, 46, 34], .45) // humus patches
        if (g > .8) c = mix(c, [104, 116, 72], .5); else if (g < -.86) c = mix(c, [34, 44, 28], .6) // needles
      } else if (k === 4) {
        const d = swampDepth[ty * SIZE + tx], t = clamp01((d - 1 + (fx + fy) * .3 + m * .4) / 2.2)
        c = mix(C.bank, C.water, t)
        if (t < .25 && m > .3) c = mix(c, [66, 82, 52], .5) // reeds on the banks
        const n = g * (t > .5 ? 3 : 8); c = [c[0] + n, c[1] + n, c[2] + n]
      } else {
        c = mix(C.plateauDark, C.plateau, clamp01(.55 + lo * .7 + co * .3))
        const n = g * 8; c = [c[0] + n, c[1] + n, c[2] + n * .8]
        // Terrace edge: lighter dressed-stone band with block joints, then a dark step line toward the lower ground.
        let edge = 9
        const lower = (nx: number, ny: number) => { const n2 = at(nx, ny); return n2 !== 5 && n2 !== 1 }
        if (lower(tx - 1, ty)) edge = Math.min(edge, fx); if (lower(tx + 1, ty)) edge = Math.min(edge, 1 - fx)
        if (lower(tx, ty - 1)) edge = Math.min(edge, fy); if (lower(tx, ty + 1)) edge = Math.min(edge, 1 - fy)
        if (edge < .14) { c = mix(c, C.terrace, .75); if (((u * 3.2) | 0) % 2 === ((v * 3.2) | 0) % 2) c = mix(c, C.plateauDark, .2) }
        else if (edge < .2) c = mix(c, C.step, .7)
      }
      const i = (py * W + px) * 4
      data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)

  // Concrete aprons around both HQs.
  for (const b of Object.values(BASE_POSITIONS)) {
    const grad = ctx.createRadialGradient(b.x * PX, b.y * PX, 2.4 * PX, b.x * PX, b.y * PX, 5.6 * PX)
    grad.addColorStop(0, 'rgba(118,111,98,.95)'); grad.addColorStop(.8, 'rgba(118,111,98,.75)'); grad.addColorStop(1, 'rgba(118,111,98,0)')
    ctx.fillStyle = grad; ctx.beginPath(); ctx.arc(b.x * PX, b.y * PX, 5.6 * PX, 0, Math.PI * 2); ctx.fill()
    ctx.strokeStyle = 'rgba(60,54,46,.45)'; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.arc(b.x * PX, b.y * PX, 4.6 * PX, 0, Math.PI * 2); ctx.stroke()
    // Amber hazard ticks on the apron edge.
    ctx.strokeStyle = 'rgba(214,160,62,.7)'; ctx.lineWidth = 2.2
    for (let i = 0; i < 16; i += 1) { const a = i / 16 * Math.PI * 2; ctx.beginPath(); ctx.moveTo(b.x * PX + Math.cos(a) * 4.2 * PX, b.y * PX + Math.sin(a) * 4.2 * PX); ctx.lineTo(b.x * PX + Math.cos(a) * 4.55 * PX, b.y * PX + Math.sin(a) * 4.55 * PX); ctx.stroke() }
  }

  // Scorch marks and shell craters around the contested ground (mirrored, only on open ground).
  const rnd = seeded(91)
  const hotspots = createResourceNodes().filter(n => n.kind === 'front' || n.kind === 'core' || n.kind === 'flank')
  const craters: Array<[number, number, number]> = []
  for (const n of hotspots) for (let i = 0; i < (n.kind === 'core' ? 14 : 8); i += 1) {
    const a = rnd() * Math.PI * 2, d = 4.5 + rnd() * 9, r = .45 + rnd() * .8
    craters.push([n.x + Math.cos(a) * d, n.y + Math.sin(a) * d, r])
  }
  for (const [x, y, r] of craters) {
    const k = at(Math.floor(x), Math.floor(y)); if (k !== 0 && k !== 3) continue
    const scorch = ctx.createRadialGradient(x * PX, y * PX, 0, x * PX, y * PX, r * 3.2 * PX)
    scorch.addColorStop(0, 'rgba(34,26,19,.55)'); scorch.addColorStop(1, 'rgba(34,26,19,0)')
    ctx.fillStyle = scorch; ctx.beginPath(); ctx.arc(x * PX, y * PX, r * 3.2 * PX, 0, Math.PI * 2); ctx.fill()
    ctx.fillStyle = 'rgba(46,36,27,.85)'; ctx.beginPath(); ctx.arc(x * PX, y * PX, r * PX, 0, Math.PI * 2); ctx.fill()
    ctx.strokeStyle = 'rgba(196,172,132,.55)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x * PX, y * PX, r * PX + 1.5, 0, Math.PI * 2); ctx.stroke()
  }

  // Armored roads: light shoulders, grained asphalt, steel bridge decks over the swamp, warm dashed centre lines.
  const asphaltTile = document.createElement('canvas'); asphaltTile.width = asphaltTile.height = 64
  const actx = asphaltTile.getContext('2d')!; const aimg = actx.createImageData(64, 64)
  for (let i = 0; i < aimg.data.length; i += 4) { const n = (hash(i, 3, 5) - .5) * 18, crackle = hash(i, 9, 2) > .985 ? -14 : 0; aimg.data[i] = 61 + n + crackle; aimg.data[i + 1] = 59 + n + crackle; aimg.data[i + 2] = 56 + n + crackle; aimg.data[i + 3] = 255 }
  actx.putImageData(aimg, 0, 0)
  const asphalt = ctx.createPattern(asphaltTile, 'repeat')!
  const strokePath = (pts: ReadonlyArray<readonly [number, number]>) => { ctx.beginPath(); pts.forEach(([x, y], i) => i ? ctx.lineTo(x * PX, y * PX) : ctx.moveTo(x * PX, y * PX)); ctx.stroke() }
  ctx.lineJoin = 'round'; ctx.lineCap = 'round'
  for (const road of ROAD_PATHS) { ctx.strokeStyle = '#8f897d'; ctx.lineWidth = road.r * 2 * PX; strokePath(road.pts) }
  for (const road of ROAD_PATHS) { ctx.strokeStyle = asphalt; ctx.lineWidth = road.r * 2 * PX - 5; strokePath(road.pts) }
  const rails: BridgeRail[] = []
  const swampNear = (x: number, y: number, r: number) => { for (let yy = Math.floor(y - r); yy <= y + r; yy += 1) for (let xx = Math.floor(x - r); xx <= x + r; xx += 1) if (at(xx, yy) === 4 && Math.hypot(xx + .5 - x, yy + .5 - y) <= r) return true; return false }
  for (const road of ROAD_PATHS) for (let s = 1; s < road.pts.length; s += 1) {
    const [x1, y1] = road.pts[s - 1], [x2, y2] = road.pts[s]
    const len = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / len, uy = (y2 - y1) / len, nx = -uy, ny = ux
    for (let d = 0; d < len; d += .35) {
      const x = x1 + ux * d, y = y1 + uy * d
      if (!swampNear(x, y, road.r + 1.4)) continue
      const half = (road.r - .18) * PX
      ctx.fillStyle = '#5b5e61'; ctx.beginPath(); ctx.arc(x * PX, y * PX, half, 0, Math.PI * 2); ctx.fill()
      ctx.strokeStyle = '#3f4144'; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.moveTo(x * PX + nx * half, y * PX + ny * half); ctx.lineTo(x * PX - nx * half, y * PX - ny * half); ctx.stroke()
      if (Math.abs(d % 1.05) < .35) for (const side of [-1, 1]) rails.push({ x: x + nx * side * (road.r - .1), y: y + ny * side * (road.r - .1), angle: Math.atan2(uy, ux) })
    }
  }
  for (const road of ROAD_PATHS) for (const side of [-1, 1]) {
    // Thin white edge lines inside the shoulders.
    const off = (road.r - .32) * side
    const pts = road.pts.map(([x, y], i, all) => { const [ax, ay] = all[Math.max(0, i - 1)], [bx, by] = all[Math.min(all.length - 1, i + 1)]; const l = Math.hypot(bx - ax, by - ay) || 1; return [x - (by - ay) / l * off, y + (bx - ax) / l * off] as const })
    ctx.strokeStyle = 'rgba(214,208,192,.55)'; ctx.lineWidth = 1.1; strokePath(pts)
  }
  ctx.setLineDash([13, 11]); ctx.strokeStyle = 'rgba(226,182,86,.9)'; ctx.lineWidth = 1.7
  for (const road of ROAD_PATHS) strokePath(road.pts)
  ctx.setLineDash([])
  return { canvas, rails }
}

function strataTexture() {
  const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 256
  const ctx = canvas.getContext('2d')!
  const rnd = seeded(13)
  const bands = ['#3d342c', '#5a4a3c', '#4a3f35', '#6b5844', '#3a3532', '#584a3e', '#7a6650', '#463b31']
  let y = 0
  while (y < 256) { const h = 6 + rnd() * 22; ctx.fillStyle = bands[(rnd() * bands.length) | 0]; ctx.fillRect(0, y, 64, h + 1); y += h }
  const img = ctx.getImageData(0, 0, 64, 256)
  for (let i = 0; i < img.data.length; i += 4) { const n = (rnd() - .5) * 26; img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n }
  ctx.putImageData(img, 0, 0)
  const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace; texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  return texture
}

/** Exact tile-step height mesh: textured tops (group 0) and rock-strata cliff faces (group 1). */
function terrainGeometry(terrain: ArrayLike<number>) {
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], top: number[] = [], side: number[] = []
  let vertex = 0
  const quad = (target: number[], p: number[][], n: number[], uv: number[][]) => {
    for (const q of p) positions.push(q[0], q[1], q[2])
    for (let i = 0; i < 4; i += 1) normals.push(n[0], n[1], n[2])
    for (const t of uv) uvs.push(t[0], t[1])
    target.push(vertex, vertex + 1, vertex + 2, vertex, vertex + 2, vertex + 3); vertex += 4
  }
  const heightAt = (x: number, y: number) => (x < 0 || y < 0 || x >= SIZE || y >= SIZE) ? -.35 : elevationOf(Number(terrain[y * SIZE + x] ?? 0))
  const sideUv = (a: number, b: number, h0: number, h1: number) => [[a * .5, (h0 + .4) / 2.8], [a * .5, (h1 + .4) / 2.8], [b * .5, (h1 + .4) / 2.8], [b * .5, (h0 + .4) / 2.8]]
  for (let y = 0; y < SIZE; y += 1) for (let x = 0; x < SIZE; x += 1) {
    const h = heightAt(x, y)
    const x0 = x - HALF, x1 = x + 1 - HALF, z0 = y - HALF, z1 = y + 1 - HALF
    const u0 = x / SIZE, u1 = (x + 1) / SIZE, v0 = 1 - y / SIZE, v1 = 1 - (y + 1) / SIZE
    quad(top, [[x0, h, z0], [x0, h, z1], [x1, h, z1], [x1, h, z0]], [0, 1, 0], [[u0, v0], [u0, v1], [u1, v1], [u1, v0]])
    const hN = heightAt(x, y - 1); if (h > hN + .01) quad(side, [[x1, h, z0], [x1, hN, z0], [x0, hN, z0], [x0, h, z0]], [0, 0, -1], sideUv(x + 1, x, h, hN))
    const hS = heightAt(x, y + 1); if (h > hS + .01) quad(side, [[x0, h, z1], [x0, hS, z1], [x1, hS, z1], [x1, h, z1]], [0, 0, 1], sideUv(x, x + 1, h, hS))
    const hW = heightAt(x - 1, y); if (h > hW + .01) quad(side, [[x0, h, z0], [x0, hW, z0], [x0, hW, z1], [x0, h, z1]], [-1, 0, 0], sideUv(y, y + 1, h, hW))
    const hE = heightAt(x + 1, y); if (h > hE + .01) quad(side, [[x1, h, z1], [x1, hE, z1], [x1, hE, z0], [x1, h, z0]], [1, 0, 0], sideUv(y + 1, y, h, hE))
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setIndex([...top, ...side])
  geometry.addGroup(0, top.length, 0); geometry.addGroup(top.length, side.length, 1)
  geometry.computeBoundingSphere()
  return geometry
}

export interface Battlefield { group: THREE.Group; dispose: () => void }

export function buildBattlefield(terrain: ArrayLike<number>, renderer: THREE.WebGLRenderer): Battlefield {
  const group = new THREE.Group(); group.name = 'battlefield'
  const kindAt = (x: number, y: number) => (x < 0 || y < 0 || x >= SIZE || y >= SIZE) ? 1 : Number(terrain[y * SIZE + x] ?? 0)
  const textures: THREE.Texture[] = []
  const world = (x: number, y: number, h: number) => new THREE.Vector3(x - HALF, h, y - HALF)

  // Ground: albedo + strata cliffs.
  const { canvas, rails } = paintGround(terrain)
  const ground = new THREE.CanvasTexture(canvas); ground.colorSpace = THREE.SRGBColorSpace; ground.anisotropy = renderer.capabilities.getMaxAnisotropy(); ground.minFilter = THREE.LinearMipmapLinearFilter; ground.magFilter = THREE.LinearFilter
  const strata = strataTexture(); textures.push(ground, strata)
  const surface = new THREE.Mesh(terrainGeometry(terrain), [
    new THREE.MeshStandardMaterial({ map: ground, roughness: .93, metalness: .02 }),
    new THREE.MeshStandardMaterial({ map: strata, roughness: .97, metalness: .02 }),
  ])
  surface.receiveShadow = true; surface.castShadow = true; group.add(surface)

  // Heavy rock sand-table plinth with a dark basalt lip.
  const plinthStrata = strata.clone(); plinthStrata.repeat.set(20, 1.6); plinthStrata.needsUpdate = true; textures.push(plinthStrata)
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(SIZE + 5, 7, SIZE + 5), new THREE.MeshStandardMaterial({ map: plinthStrata, color: 0xb8a48c, roughness: .96 }))
  plinth.position.y = -.35 - 3.5; plinth.receiveShadow = true; group.add(plinth)
  const lip = new THREE.Mesh(new THREE.BoxGeometry(SIZE + 2.6, .5, SIZE + 2.6), new THREE.MeshStandardMaterial({ color: 0x2e2822, roughness: .9, metalness: .1 }))
  lip.position.y = -.42; lip.receiveShadow = true; group.add(lip)

  // Swamp water: low-roughness, slightly reflective translucent surface over the murky bed.
  const water: number[] = [], waterIdx: number[] = []
  for (let y = 0; y < SIZE; y += 1) for (let x = 0; x < SIZE; x += 1) if (kindAt(x, y) === 4) {
    const h = elevationOf(4) + .06, b = water.length / 3
    water.push(x - HALF, h, y - HALF, x - HALF, h, y + 1 - HALF, x + 1 - HALF, h, y + 1 - HALF, x + 1 - HALF, h, y - HALF)
    waterIdx.push(b, b + 1, b + 2, b, b + 2, b + 3)
  }
  if (water.length) {
    const geometry = new THREE.BufferGeometry(); geometry.setAttribute('position', new THREE.Float32BufferAttribute(water, 3)); geometry.setIndex(waterIdx); geometry.computeVertexNormals()
    const sheet = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0x3e4c3e, roughness: .1, metalness: .45, transparent: true, opacity: .58, depthWrite: false }))
    sheet.receiveShadow = true; sheet.name = 'swamp-water'; group.add(sheet)
  }

  const dummy = new THREE.Object3D(), color = new THREE.Color()
  const instanced = (geometry: THREE.BufferGeometry, material: THREE.Material, items: Array<{ p: THREE.Vector3; r: THREE.Euler; s: THREE.Vector3; c?: number }>, shadows = true) => {
    if (!items.length) return null
    const mesh = new THREE.InstancedMesh(geometry, material, items.length)
    items.forEach((item, i) => { dummy.position.copy(item.p); dummy.rotation.copy(item.r); dummy.scale.copy(item.s); dummy.updateMatrix(); mesh.setMatrixAt(i, dummy.matrix); if (item.c !== undefined) mesh.setColorAt(i, color.setHex(item.c)) })
    mesh.instanceMatrix.needsUpdate = true; if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    mesh.castShadow = shadows; mesh.receiveShadow = true; group.add(mesh)
    return mesh
  }
  const rnd = seeded(2024)

  // Layered desert rock ridges: flattened, randomly rotated dodecahedra packed inside the mountain tiles.
  const rockColors = [0x5a4c40, 0x4e433a, 0x3f3d3b, 0x665648, 0x4a4038, 0x57504a]
  const rocks: Array<{ p: THREE.Vector3; r: THREE.Euler; s: THREE.Vector3; c: number }> = []
  const gravel: typeof rocks = []
  const walls: typeof rocks = []
  const wallTones = [0xa98a5c, 0x9b7d52, 0xb59668, 0x8f744c]
  for (let y = 0; y < SIZE; y += 1) for (let x = 0; x < SIZE; x += 1) {
    const kind = kindAt(x, y)
    if (kind === 1) {
      let n8 = 0
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) if ((dx || dy) && kindAt(x + dx, y + dy) === 1) n8 += 1
      const interior = n8 / 8, count = 1 + (rnd() < .65 ? 1 : 0) + (interior === 1 && rnd() < .5 ? 1 : 0)
      for (let i = 0; i < count; i += 1) {
        const edge = interior < 1
        const sx = Math.min(edge ? .48 : .95, (.34 + rnd() * .26) * (.85 + interior * .55)), sz = Math.min(edge ? .48 : .95, (.34 + rnd() * .26) * (.85 + interior * .55))
        const sy = (.3 + rnd() * .35) * (.8 + interior * .5)
        const spread = edge ? Math.max(0, .5 - Math.max(sx, sz)) : .3
        rocks.push({ p: world(x + .5 + (rnd() * 2 - 1) * spread, y + .5 + (rnd() * 2 - 1) * spread, 2.4 - sy * .25), r: new THREE.Euler(rnd() * .6, rnd() * Math.PI * 2, rnd() * .6), s: new THREE.Vector3(sx, sy, sz), c: rockColors[(rnd() * rockColors.length) | 0] })
      }
      // Cliff boulders: break up every exposed tile face with stacked rocks that bulge at most 0.22 tiles out of it
      // (well inside the clearance tanks keep from rock), so ridges read as craggy slopes instead of stepped blocks.
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (kindAt(x + dx, y + dy) === 1) continue
        const ex = x + .5 + dx * .5, ey = y + .5 + dy * .5
        for (const along of [.27, .73]) for (const tier of [0, 1]) {
          const sn = .26 + rnd() * .14, se = .3 + rnd() * .2, sy = tier ? .55 + rnd() * .3 : .75 + rnd() * .35
          const out = .1 + rnd() * .12, t = along - .5 + (rnd() - .5) * .12
          const px = ex + dx * (out - sn) + (dy !== 0 ? t : 0), py = ey + dy * (out - sn) + (dx !== 0 ? t : 0)
          const h = tier ? 2.4 - sy * .35 : sy * .7
          const s3 = dx !== 0 ? new THREE.Vector3(sn, sy, se) : new THREE.Vector3(se, sy, sn)
          rocks.push({ p: world(px, py, h), r: new THREE.Euler((rnd() - .5) * .5, (rnd() - .5) * .6, (rnd() - .5) * .5), s: s3, c: rockColors[(rnd() * rockColors.length) | 0] })
        }
      }
    } else if (kind === 5) {
      // Sandstone plateau: dressed-stone retaining wall blocks along every exposed terrace edge.
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nk = kindAt(x + dx, y + dy); if (nk === 5 || nk === 1) continue
        for (const along of [.25, .75]) {
          const ex = x + .5 + dx * .5 + (dy !== 0 ? along - .5 : 0), ey = y + .5 + dy * .5 + (dx !== 0 ? along - .5 : 0)
          const len = .46 + rnd() * .06, depth = .16, h = .82 + rnd() * .12
          const s3 = dx !== 0 ? new THREE.Vector3(depth, h, len) : new THREE.Vector3(len, h, depth)
          walls.push({ p: world(ex + dx * .02, ey + dy * .02, h / 2 + .02), r: new THREE.Euler(0, (rnd() - .5) * .06, 0), s: s3, c: wallTones[(rnd() * wallTones.length) | 0] })
        }
      }
    } else if (kind === 0) {
      // Gravel and talus: denser at the foot of the rock ridges.
      let nearRock = false
      for (let dy = -1; dy <= 1 && !nearRock; dy += 1) for (let dx = -1; dx <= 1; dx += 1) if (kindAt(x + dx, y + dy) === 1) { nearRock = true; break }
      if (rnd() < (nearRock ? .55 : .035)) for (let i = 0, n = 1 + ((rnd() * 3) | 0); i < n; i += 1) {
        const s = (nearRock ? .1 : .06) + rnd() * (nearRock ? .14 : .07)
        gravel.push({ p: world(x + .1 + rnd() * .8, y + .1 + rnd() * .8, s * .25), r: new THREE.Euler(rnd() * 3, rnd() * 3, rnd() * 3), s: new THREE.Vector3(s, s * .6, s), c: rockColors[(rnd() * rockColors.length) | 0] })
      }
    }
  }
  const rockMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .95, metalness: .04, flatShading: true })
  instanced(new THREE.DodecahedronGeometry(1, 0), rockMat, rocks)
  instanced(new THREE.DodecahedronGeometry(1, 0), rockMat.clone(), gravel, false)
  instanced(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .92, metalness: .02 }), walls)

  // Layered pines: brown trunk + three staggered crowns, each its own InstancedMesh.
  const trees: Array<{ x: number; y: number; h: number; rot: number; tone: number }> = []
  for (let y = 0; y < SIZE; y += 1) for (let x = 0; x < SIZE; x += 1) if (kindAt(x, y) === 3) {
    const n = (rnd() < .78 ? 1 : 0) + (rnd() < .3 ? 1 : 0)
    for (let i = 0; i < n; i += 1) trees.push({ x: x + .2 + rnd() * .6, y: y + .2 + rnd() * .6, h: .8 + rnd() * .45, rot: rnd() * Math.PI * 2, tone: (rnd() * 5) | 0 })
  }
  const crownTones = [0x2f4a2a, 0x3a5531, 0x445c36, 0x2a4026, 0x4b5d37]
  const base = elevationOf(3)
  const trunkItems = trees.map(t => ({ p: world(t.x, t.y, base + .32 * t.h), r: new THREE.Euler(0, t.rot, 0), s: new THREE.Vector3(1, t.h, 1), c: 0x5b4330 }))
  instanced(new THREE.CylinderGeometry(.06, .095, .64, 6), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .95 }), trunkItems)
  const layers: Array<[number, number, number, number]> = [[.62, .9, .5, .92], [.47, .78, .92, .97], [.31, .62, 1.28, 1.04]]
  layers.forEach(([radius, height, at, shade]) => {
    const items = trees.map(t => {
      color.setHex(crownTones[t.tone]).multiplyScalar(shade)
      return { p: world(t.x, t.y, base + (at + height / 2) * t.h), r: new THREE.Euler(0, t.rot, 0), s: new THREE.Vector3(t.h, t.h, t.h), c: color.getHex() }
    })
    instanced(new THREE.ConeGeometry(radius, height, 7), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .88, flatShading: true }), items)
  })

  // Bridge guard rails / reflector posts where the armored road crosses the swamp.
  const roadTop = elevationOf(2)
  const posts = rails.map(r => ({ p: world(r.x, r.y, roadTop + .17), r: new THREE.Euler(0, -r.angle, 0), s: new THREE.Vector3(1, 1, 1), c: 0x55585b }))
  instanced(new THREE.BoxGeometry(.08, .34, .08), new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: .7, roughness: .4 }), posts)
  const caps = rails.map(r => ({ p: world(r.x, r.y, roadTop + .36), r: new THREE.Euler(0, -r.angle, 0), s: new THREE.Vector3(1, 1, 1) }))
  instanced(new THREE.BoxGeometry(.09, .05, .09), new THREE.MeshStandardMaterial({ color: 0xf0a435, emissive: 0xf0a435, emissiveIntensity: .9 }), caps, false)
  const beams = rails.map(r => ({ p: world(r.x, r.y, roadTop + .27), r: new THREE.Euler(0, -r.angle, 0), s: new THREE.Vector3(1, 1, 1), c: 0x8d9297 }))
  instanced(new THREE.BoxGeometry(1.08, .06, .04), new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: .8, roughness: .35 }), beams)

  // Sandbag arc walls flanking the HQs and the contested front / flank sites.
  const bags: Array<{ p: THREE.Vector3; r: THREE.Euler; s: THREE.Vector3; c: number }> = []
  const bagTones = [0xa38c63, 0x968056, 0xae976c, 0x8c774f]
  const arcWall = (cx: number, cy: number, radius: number, center: number, span: number) => {
    const step = .5 / radius
    for (let row = 0; row < 2; row += 1) for (let a = center - span / 2 + (row ? step / 2 : 0); a <= center + span / 2; a += step) {
      const x = cx + Math.cos(a) * radius, y = cy + Math.sin(a) * radius, k = kindAt(Math.floor(x), Math.floor(y))
      if (k === 1 || k === 2 || k === 4) continue
      bags.push({ p: world(x, y, elevationOf(k) + .11 + row * .2), r: new THREE.Euler(0, -a + (rnd() - .5) * .15, 0), s: new THREE.Vector3(1, 1, 1), c: bagTones[(rnd() * bagTones.length) | 0] })
    }
  }
  for (const [team, b] of Object.entries(BASE_POSITIONS)) {
    const toEnemy = team === 'red' ? -Math.PI / 4 : Math.PI * 3 / 4
    arcWall(b.x, b.y, 6.3, toEnemy + Math.PI / 2, .9); arcWall(b.x, b.y, 6.3, toEnemy - Math.PI / 2, .9)
  }
  for (const n of createResourceNodes()) {
    if (n.kind === 'core' || n.kind === 'safe') continue
    arcWall(n.x, n.y, 4.4, Math.atan2(75 - n.y, 75 - n.x), n.kind === 'front' ? 1.2 : .9)
  }
  instanced(new THREE.CapsuleGeometry(.11, .28, 2, 6).rotateZ(Math.PI / 2).scale(1, .9, 1.25), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .97 }), bags)

  return {
    group,
    dispose: () => {
      textures.forEach(t => t.dispose())
      group.traverse(item => { const mesh = item as THREE.Mesh; mesh.geometry?.dispose?.(); const mat = mesh.material as THREE.Material | THREE.Material[] | undefined; if (Array.isArray(mat)) mat.forEach(m => m.dispose()); else mat?.dispose?.() })
    },
  }
}
