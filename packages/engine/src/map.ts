import { TERRAIN_CONFIGS } from './types.js';
import type { ResourceNode, Team, Terrain } from './types.js';

export const MAP_SIZE = 150;
export const TILE_COUNT = MAP_SIZE * MAP_SIZE;

export const TERRAIN = { PLAIN: 0, MOUNTAIN: 1, ROAD: 2, FOREST: 3, SWAMP: 4, HIGHLAND: 5 } as const satisfies Record<string, Terrain>;

export const BASE_POSITIONS: Record<Team, { x: number; y: number }> = {
  red: { x: 12, y: 138 },
  blue: { x: 138, y: 12 }
};

export function tileIndex(x: number, y: number): number { return y * MAP_SIZE + x; }
export function isInside(x: number, y: number): boolean { return x >= 0 && y >= 0 && x < MAP_SIZE && y < MAP_SIZE; }

/** Returns the terrain under a (possibly fractional) map position. Outside the map counts as mountain. */
export function getTerrainAt(terrain: Uint8Array, x: number, y: number): Terrain {
  const tx = Math.floor(x), ty = Math.floor(y);
  if (!isInside(tx, ty)) return TERRAIN.MOUNTAIN;
  return terrain[tileIndex(tx, ty)] as Terrain;
}

/** Mirrors a continuous map position through the map center (75, 75). */
export function mirrorPoint(x: number, y: number): [number, number] { return [MAP_SIZE - x, MAP_SIZE - y]; }

// ---------------------------------------------------------------------------------------------------------------
// Deterministic fractal noise. createMap() evaluates every tile pair (x, y) / (149-x, 149-y) once and writes the
// same value to both, so the arena stays exactly point-symmetric however irregular the noise makes the edges.
// ---------------------------------------------------------------------------------------------------------------

function hash2(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix | 0, 0x27d4eb2d) ^ Math.imul(iy | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise in [-1, 1]. */
function valueNoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed), b = hash2(ix + 1, iy, seed), c = hash2(ix, iy + 1, seed), d = hash2(ix + 1, iy + 1, seed);
  return (a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy) * 2 - 1;
}

/** Fractal Brownian motion in roughly [-1, 1] (deterministic; shared with the renderer for matching ground detail). */
export function fbmNoise(x: number, y: number, seed = 1, octaves = 4, frequency = 1): number {
  let sum = 0, amp = 1, norm = 0, f = frequency;
  for (let o = 0; o < octaves; o++) { sum += valueNoise(x * f, y * f, seed + o * 101) * amp; norm += amp; amp *= 0.5; f *= 2.03; }
  return sum / norm;
}

/** Point-symmetric noise: identical at (x, y) and its mirror (150 - x, 150 - y). */
export function symmetricNoise(x: number, y: number, seed = 1, octaves = 4, frequency = 1): number {
  const [mx, my] = mirrorPoint(x, y);
  return (fbmNoise(x, y, seed, octaves, frequency) + fbmNoise(mx, my, seed, octaves, frequency)) / 2;
}

// ---------------------------------------------------------------------------------------------------------------
// Shapes: polylines / blobs whose edge is pushed in and out by noise (organic ridges, woods, river banks, plateaus).
// ---------------------------------------------------------------------------------------------------------------

interface Feature {
  /** Polyline (one point = blob). */
  pts: Array<[number, number]>;
  r: number;
  /** Edge roughness in tiles (noise amplitude) and its scale. */
  rough: number;
  freq: number;
  seed: number;
}

const feat = (pts: Array<[number, number]>, r: number, rough = 1, freq = 0.16, seed = 7): Feature => ({ pts, r, rough, freq, seed });
const mirrorFeature = (f: Feature): Feature => ({ ...f, pts: f.pts.map(([x, y]) => mirrorPoint(x, y)) });
const withMirror = (fs: Feature[]) => [...fs, ...fs.map(mirrorFeature)];

function distToPolyline(pts: Array<[number, number]>, px: number, py: number): number {
  if (pts.length === 1) return Math.hypot(px - pts[0][0], py - pts[0][1]);
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i - 1], [x2, y2] = pts[i];
    const vx = x2 - x1, vy = y2 - y1, len2 = vx * vx + vy * vy || 1;
    const t = Math.max(0, Math.min(1, ((px - x1) * vx + (py - y1) * vy) / len2));
    best = Math.min(best, Math.hypot(px - (x1 + vx * t), py - (y1 + vy * t)));
  }
  return best;
}

/** Signed distance to a noisy feature edge (negative inside). */
function featureDistance(f: Feature, px: number, py: number): number {
  // Low-frequency domain warp bends straight shapes, the high-frequency term roughens the edge.
  const wx = px + fbmNoise(px, py, f.seed + 11, 2, 0.05) * 1.6 * f.rough;
  const wy = py + fbmNoise(px, py, f.seed + 29, 2, 0.05) * 1.6 * f.rough;
  const edge = fbmNoise(px, py, f.seed, 4, f.freq) * f.rough;
  return distToPolyline(f.pts, wx, wy) - (f.r + edge);
}
const insideAny = (fs: Feature[], px: number, py: number) => fs.some((f) => featureDistance(f, px, py) <= 0);

/** Arc polyline around (cx, cy) from angle a0 to a1 (degrees, screen frame: 0 = +x, 90 = +y). */
function arc(cx: number, cy: number, radius: number, a0: number, a1: number, steps = 6): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i <= steps; i++) { const a = (a0 + (a1 - a0) * i / steps) * Math.PI / 180; out.push([cx + Math.cos(a) * radius, cy + Math.sin(a) * radius]); }
  return out;
}

/** Meandering river centreline through (cx, cy) along the unit direction (ux, uy). */
function meander(cx: number, cy: number, ux: number, uy: number, halfLength: number, amplitude: number, waves: number, phase = 0): Array<[number, number]> {
  const out: Array<[number, number]> = [], vx = -uy, vy = ux, steps = 24;
  for (let i = 0; i <= steps; i++) {
    const s = -halfLength + 2 * halfLength * i / steps;
    const off = Math.sin((s / halfLength) * Math.PI * waves + phase) * amplitude * Math.cos((s / halfLength) * Math.PI / 2);
    out.push([cx + ux * s + vx * off, cy + uy * s + vy * off]);
  }
  return out;
}

// Red-half authored layout; every feature is mirrored through the centre so the arena is point-symmetric.
// Red HQ (12,138) bottom-left, blue HQ (138,12) top-right. The main axis runs along x + y = 150.
const NODE_LAYOUT: Array<Omit<ResourceNode, 'owner' | 'captureProgress' | 'spawnCooldown'> & { owner?: Team }> = [
  { id: 'node-red-safe', x: 28, y: 120, incomePerSec: 16, kind: 'safe', strategicValue: 0, owner: 'red' },
  { id: 'node-blue-safe', x: 122, y: 30, incomePerSec: 16, kind: 'safe', strategicValue: 0, owner: 'blue' },
  { id: 'node-red-lower', x: 60, y: 132, incomePerSec: 20, kind: 'expansion', strategicValue: 1 },
  { id: 'node-blue-upper', x: 90, y: 18, incomePerSec: 20, kind: 'expansion', strategicValue: 1 },
  { id: 'node-red-upper', x: 32, y: 34, incomePerSec: 26, kind: 'flank', strategicValue: 2 },
  { id: 'node-blue-lower', x: 118, y: 116, incomePerSec: 26, kind: 'flank', strategicValue: 2 },
  { id: 'node-red-front', x: 58, y: 92, incomePerSec: 30, kind: 'front', strategicValue: 2 },
  { id: 'node-blue-front', x: 92, y: 58, incomePerSec: 30, kind: 'front', strategicValue: 2 },
  { id: 'node-core', x: 75, y: 75, incomePerSec: 46, kind: 'core', strategicValue: 4 }
];

/** Armored roads: exact widths (paved, no noise). */
type RoadPath = { pts: Array<[number, number]>; r: number };
const roadMirror = (r: RoadPath): RoadPath => ({ ...r, pts: r.pts.map(([x, y]) => mirrorPoint(x, y)) });
const ROADS: RoadPath[] = ([
  // Main armored highway: HQ -> safe -> front -> core (bridges the swamp valley between front and core).
  { pts: [[12, 138], [28, 120], [44, 105], [58, 92], [75, 75]], r: 1.7 },
  // Outer ring: safe -> west edge -> NW flank node -> blue expansion.
  { pts: [[28, 120], [20, 104], [18, 96], [17, 78], [18, 60], [24, 46], [32, 34], [46, 26], [60, 22], [90, 18]], r: 1.5 },
  // Safe -> own expansion along the bottom edge.
  { pts: [[28, 120], [44, 128], [60, 132]], r: 1.5 },
  // Lateral roads through the ridge passes.
  { pts: [[58, 92], [44, 86], [30, 82], [18, 80]], r: 1.3 },
  { pts: [[75, 75], [67, 67], [56, 58], [44, 46], [32, 34]], r: 1.3 },
  { pts: [[92, 58], [82, 47], [74, 38], [60, 22]], r: 1.3 }
] as RoadPath[]).flatMap((r) => [r, roadMirror(r)]);

/** Road centrelines and half-widths (tiles), mirrored; the renderer paints asphalt, lane markings and bridges from them. */
export const ROAD_PATHS: ReadonlyArray<{ readonly pts: ReadonlyArray<readonly [number, number]>; readonly r: number }> = ROADS;

const MOUNTAINS = withMirror([
  // NW ridge (x + y ≈ 112) between the centre lane and the flank: broken into four crags with three passes.
  feat([[15, 97], [20, 92], [26, 86]], 2.2, 1.2, 0.17, 31),
  feat([[33, 79], [38, 73], [43, 69], [48, 64]], 2.3, 1.2, 0.17, 37),
  feat([[57, 55], [62, 51], [66, 46], [70, 42]], 2.3, 1.2, 0.17, 41),
  feat([[78, 34], [82, 30], [86, 26]], 2.1, 1.1, 0.17, 43),
  // Energy-core redoubt: four staggered arcs of rock around (75,75). They stop flat shots and lasers, but leave the
  // diagonal cross of roads open; highland / lob fire still reaches the core.
  feat(arc(75, 75, 9.8, -26, 22), 1.35, 0.55, 0.3, 53),
  feat(arc(75, 75, 10.6, 66, 112), 1.35, 0.55, 0.3, 59),
  // Wing artillery cover: broken ridge backing the flank plateau (NW wing) and a crag beside the front plateau.
  feat([[30, 60], [33, 56], [35, 52]], 1.7, 0.9, 0.2, 61),
  feat([[45, 41], [47, 38]], 1.9, 0.9, 0.2, 67),
  feat([[39, 98], [42, 95]], 1.3, 0.7, 0.22, 71),
  // Corner massif and scattered flank outcrops.
  feat([[3, 3], [10, 2], [2, 10]], 8.5, 2.2, 0.08, 73),
  feat([[5, 108], [8, 104]], 3, 1.2, 0.14, 79),
  feat([[104, 4], [108, 6]], 2.8, 1.1, 0.14, 83),
  feat([[38, 141], [40, 139]], 2.4, 1, 0.16, 89),
  feat([[40, 107]], 2.2, 0.9, 0.18, 97),
  feat([[70, 140], [76, 143]], 2, 1, 0.18, 101)
]);

const FORESTS = withMirror([
  // Pine ambush corridor along the centre side of the NW ridge.
  feat([[30, 89], [36, 84], [42, 79], [48, 73], [52, 68]], 2.5, 1.5, 0.15, 103),
  // NW wing pine belt linking the flank plateau to the flank node.
  feat([[20, 44], [25, 40], [30, 44]], 4, 1.8, 0.12, 107),
  feat([[35, 54], [39, 50]], 3.6, 1.6, 0.13, 109),
  feat([[48, 27], [52, 30]], 3, 1.4, 0.14, 113),
  // Front-line cover groves.
  feat([[46, 100], [49, 103]], 3, 1.4, 0.14, 127),
  feat([[67, 103], [70, 100]], 2.8, 1.3, 0.14, 131),
  feat([[22, 128]], 2.6, 1.2, 0.15, 137),
  feat([[47, 124], [51, 122]], 2.6, 1.2, 0.15, 139),
  // SE ambush belt on the centre side of the SE ridge.
  feat([[70, 113], [76, 107], [82, 100]], 2.4, 1.4, 0.15, 149),
  feat([[96, 140], [102, 137]], 3.6, 1.6, 0.13, 151),
  feat([[108, 128]], 3, 1.4, 0.14, 157),
  feat([[38, 70]], 2.6, 1.2, 0.15, 163),
  feat([[9, 60], [8, 70]], 2.6, 1.4, 0.14, 167)
]);

const SWAMPS = withMirror([
  // Meandering swamp valley across the centre lane between the red front and the core; the highway bridges it.
  feat(meander(65.5, 84.5, Math.SQRT1_2, Math.SQRT1_2, 22, 3.2, 1.5), 2.2, 0.9, 0.2, 173),
  // Side marsh pools.
  feat([[12, 68], [13, 73]], 3.2, 1.3, 0.14, 179),
  feat([[63, 34], [66, 31]], 3, 1.2, 0.15, 181),
  feat([[86, 128], [88, 125]], 2.8, 1.2, 0.15, 191),
  feat([[24, 22], [21, 25]], 2.6, 1.1, 0.16, 193)
]);

const HIGHLANDS = withMirror([
  // Core overwatch plateau (mirror: 86,86) — reaches over the redoubt arcs.
  feat([[61, 63], [65, 61]], 3.6, 1.1, 0.16, 197),
  // Front artillery terrace west of the red front, backed by its crag.
  feat([[42, 92], [45, 95]], 3, 1, 0.17, 199),
  // NW wing artillery plateau, backed by the broken wing ridge, facing the open flank road.
  feat([[37, 62], [41, 58], [44, 54]], 2.7, 1, 0.17, 211),
  feat([[40, 41]], 2.6, 0.9, 0.18, 223),
  // SE approach overlook and flank road overlooks.
  feat([[80, 113], [83, 110]], 2.6, 1, 0.17, 227),
  feat([[25, 72]], 2.6, 0.9, 0.18, 229),
  feat([[100, 134]], 2.6, 0.9, 0.18, 233)
]);

/** Rugged rocky rim along the arena edge (thin, never reaching the HQ / node clearings). */
function rimRock(px: number, py: number): boolean {
  const d = Math.min(px, py, MAP_SIZE - px, MAP_SIZE - py);
  return d < 1.1 + Math.max(0, symmetricNoise(px, py, 241, 3, 0.09)) * 3.2;
}

function generateTerrain(px: number, py: number): Terrain {
  let t: Terrain = TERRAIN.PLAIN;
  if (insideAny(FORESTS, px, py)) t = TERRAIN.FOREST;
  if (insideAny(SWAMPS, px, py)) t = TERRAIN.SWAMP;
  if (insideAny(HIGHLANDS, px, py)) t = TERRAIN.HIGHLAND;
  if (insideAny(MOUNTAINS, px, py) || rimRock(px, py)) t = TERRAIN.MOUNTAIN;
  if (ROADS.some((r) => distToPolyline(r.pts, px, py) <= r.r)) t = TERRAIN.ROAD;
  // Keep strategic points open and clean.
  for (const b of Object.values(BASE_POSITIONS)) if ((px - b.x) ** 2 + (py - b.y) ** 2 <= 7.5 ** 2 && t !== TERRAIN.ROAD) t = TERRAIN.PLAIN;
  for (const n of NODE_LAYOUT) if ((px - n.x) ** 2 + (py - n.y) ** 2 <= 3.5 ** 2 && t !== TERRAIN.ROAD && t !== TERRAIN.HIGHLAND) t = TERRAIN.PLAIN;
  return t;
}

/** Removes 1-tile mountain specks / single-tile notches left by the noise (keeps the symmetric pairing). */
function cleanSpecks(map: Uint8Array) {
  const copy = new Uint8Array(map);
  for (let y = 1; y < MAP_SIZE - 1; y++) for (let x = 1; x < MAP_SIZE - 1; x++) {
    const i = tileIndex(x, y), t = copy[i];
    let same = 0;
    const counts = new Map<number, number>();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const n = copy[tileIndex(x + dx, y + dy)];
      if (n === t) same++;
      counts.set(n, (counts.get(n) ?? 0) + 1);
    }
    if (same > 0) continue;
    let best = t, bestCount = 0;
    counts.forEach((c, k) => { if (c > bestCount) { best = k; bestCount = c; } });
    map[i] = best; map[tileIndex(MAP_SIZE - 1 - x, MAP_SIZE - 1 - y)] = best;
  }
}

let cachedMap: Uint8Array | null = null;

/** Creates the deterministic, center-symmetric 150×150 arena (terrain values 0..5). */
export function createMap(): Uint8Array {
  if (cachedMap) return new Uint8Array(cachedMap);
  const map = new Uint8Array(TILE_COUNT);
  for (let y = 0; y < MAP_SIZE; y++) for (let x = 0; x < MAP_SIZE; x++) {
    const mx = MAP_SIZE - 1 - x, my = MAP_SIZE - 1 - y;
    if (tileIndex(x, y) > tileIndex(mx, my)) continue;
    const t = generateTerrain(x + 0.5, y + 0.5);
    map[tileIndex(x, y)] = t; map[tileIndex(mx, my)] = t;
  }
  cleanSpecks(map);
  // Seal unreachable pockets so no unit can ever spawn or drift into a dead enclave.
  const reach = new Uint8Array(TILE_COUNT);
  const start = tileIndex(BASE_POSITIONS.red.x, BASE_POSITIONS.red.y);
  const queue = [start]; reach[start] = 1;
  while (queue.length) {
    const i = queue.pop()!; const x = i % MAP_SIZE, y = (i - x) / MAP_SIZE;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy; if (!isInside(nx, ny)) continue;
      const j = tileIndex(nx, ny);
      if (!reach[j] && TERRAIN_CONFIGS[map[j] as Terrain].passable) { reach[j] = 1; queue.push(j); }
    }
  }
  for (let i = 0; i < TILE_COUNT; i++) if (!reach[i]) map[i] = TERRAIN.MOUNTAIN;
  cachedMap = map;
  return new Uint8Array(map);
}

export function createResourceNodes(): ResourceNode[] {
  return NODE_LAYOUT.map(({ owner, ...n }) => ({
    ...n,
    owner: owner ?? 'neutral',
    captureProgress: owner === 'red' ? 100 : owner === 'blue' ? -100 : 0,
    spawnCooldown: 0
  }));
}

export function isPassableTile(terrain: Uint8Array, tx: number, ty: number): boolean {
  return isInside(tx, ty) && TERRAIN_CONFIGS[terrain[tileIndex(tx, ty)] as Terrain].passable;
}

export function isPassable(terrain: Uint8Array, x: number, y: number, radius = 0): boolean {
  if (!isInside(x, y)) return false;
  const checks = radius <= 0 ? [[x, y]] : [[x, y], [x + radius, y], [x - radius, y], [x, y + radius], [x, y - radius]];
  return checks.every(([cx, cy]) => isPassableTile(terrain, Math.floor(cx), Math.floor(cy)));
}
