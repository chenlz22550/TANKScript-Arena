import * as THREE from 'three';
import {
  BASE_POSITIONS,
  createResourceNodes,
  fbmNoise,
  ROAD_PATHS,
  MAP_SIZE as SIZE,
  TERRAIN_CONFIGS,
} from '@tankscript/engine';
import type { Terrain } from '@tankscript/engine';
import { palette, seeded } from './models/constants';
import { disposeObject } from './models/geometry';
import { createFacilities } from './terrainFacilities3D';
import { createRidges } from './terrainRidges3D';
import { TerrainProps } from './terrainProps3D';
import { addSurfaceDetail, addWaterSurface, depthTexture, detailTexture } from './terrainDetail';

export { createTerrainDiorama } from './terrainProps3D';

/** Engine tile heights and road paths anchor the play surface. The albedo, shoreline,
 * layered rock, facilities and batched vegetation are deterministic visual details. */
const HALF = SIZE / 2;
const PX = 10;
const elevationOf = (kind: number) => TERRAIN_CONFIGS[kind as Terrain]?.elevation ?? 0;

type RGB = [number, number, number];
const mix = (a: RGB, b: RGB, t: number): RGB => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

const C: Record<string, RGB> = {
  sandDark: [114, 80, 52],
  sandLight: [174, 141, 96],
  gravel: [98, 82, 66],
  forestDark: [36, 51, 33],
  forestLight: [85, 99, 61],
  bank: [81, 87, 53],
  water: [24, 65, 64],
  plateau: [182, 142, 91],
  plateauDark: [132, 90, 62],
};

/** Deterministic integer hash → [0, 1). */
function hash(x: number, y: number, s: number) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(s | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Bilinear value-noise lattice sampled in pixel space (cell = `cell` px), values in [-1, 1]. */
function lattice(cell: number, seed: number) {
  const n = Math.ceil((SIZE * PX) / cell) + 2;
  const grid = new Float32Array(n * n);
  for (let y = 0; y < n; y += 1) for (let x = 0; x < n; x += 1) grid[y * n + x] = hash(x, y, seed) * 2 - 1;
  return (px: number, py: number) => {
    const gx = px / cell,
      gy = py / cell,
      ix = gx | 0,
      iy = gy | 0,
      fx = gx - ix,
      fy = gy - iy;
    const sx = fx * fx * (3 - 2 * fx),
      sy = fy * fy * (3 - 2 * fy),
      i = iy * n + ix;
    const a = grid[i],
      b = grid[i + 1],
      c = grid[i + n],
      d = grid[i + n + 1];
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };
}

/** Distance (in tiles, 4-neighbour BFS) from every tile of `kind` to the nearest tile of another kind. */
function interiorDepth(terrain: ArrayLike<number>, kind: number) {
  const depth = new Float32Array(SIZE * SIZE).fill(0);
  const queue: number[] = [];
  for (let i = 0; i < SIZE * SIZE; i += 1) if (Number(terrain[i]) === kind) depth[i] = Infinity;
  for (let i = 0; i < SIZE * SIZE; i += 1) {
    if (depth[i] !== Infinity) continue;
    const x = i % SIZE,
      y = (i - x) / SIZE;
    if (
      [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ].some(([dx, dy]) => {
        const nx = x + dx,
          ny = y + dy;
        return nx < 0 || ny < 0 || nx >= SIZE || ny >= SIZE || depth[ny * SIZE + nx] !== Infinity;
      })
    ) {
      depth[i] = 1;
      queue.push(i);
    }
  }
  for (let q = 0; q < queue.length; q += 1) {
    const i = queue[q],
      x = i % SIZE,
      y = (i - x) / SIZE;
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      const nx = x + dx,
        ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= SIZE || ny >= SIZE) continue;
      const j = ny * SIZE + nx;
      if (depth[j] === Infinity) {
        depth[j] = depth[i] + 1;
        queue.push(j);
      }
    }
  }
  return depth;
}

// Bake a soft falloff around rock faces, tree cover and water. Sampling at sub-tile
// coordinates keeps the ambient shadow and wet soil continuous across terrain boundaries.
function proximity(terrain: ArrayLike<number>, weights: number[], radius: number) {
  const field = new Float32Array(SIZE * SIZE);
  const n = Math.ceil(radius);
  for (let i = 0; i < terrain.length; i++) {
    const weight = weights[terrain[i]];
    if (!weight) continue;
    const x = i % SIZE,
      y = Math.floor(i / SIZE);
    for (let row = Math.max(0, y - n); row <= Math.min(SIZE - 1, y + n); row++) {
      for (let col = Math.max(0, x - n); col <= Math.min(SIZE - 1, x + n); col++) {
        const j = row * SIZE + col;
        const d = Math.sqrt((col - x) ** 2 + (row - y) ** 2);
        field[j] = Math.max(field[j], weight * clamp01(1 - d / radius) ** 2);
      }
    }
  }
  return (u: number, v: number) => {
    const x = Math.max(0, Math.min(u - 0.5, SIZE - 1.001)),
      y = Math.max(0, Math.min(v - 0.5, SIZE - 1.001));
    const i = Math.floor(y) * SIZE + Math.floor(x),
      dx = x % 1,
      dy = y % 1;
    return (
      (field[i] * (1 - dx) + field[i + 1] * dx) * (1 - dy) +
      (field[i + SIZE] * (1 - dx) + field[i + SIZE + 1] * dx) * dy
    );
  };
}

function paintGround(terrain: ArrayLike<number>) {
  const W = SIZE * PX;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = W;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(W, W),
    data = img.data;
  const at = (x: number, y: number) =>
    Number(terrain[(y < 0 ? 0 : y >= SIZE ? SIZE - 1 : y) * SIZE + (x < 0 ? 0 : x >= SIZE ? SIZE - 1 : x)] ?? 0);
  const mottle = lattice(5, 37),
    coarse = lattice(22, 41),
    crack = lattice(13, 53),
    strata = lattice(9, 67);
  // Low-frequency colour drift per tile corner (same fractal noise family as the engine's map generator).
  const low = new Float32Array((SIZE + 1) * (SIZE + 1));
  for (let y = 0; y <= SIZE; y += 1)
    for (let x = 0; x <= SIZE; x += 1) low[y * (SIZE + 1) + x] = fbmNoise(x, y, 5, 3, 0.06);
  const lowAt = (u: number, v: number) => {
    const ix = Math.min(SIZE - 1, u | 0),
      iy = Math.min(SIZE - 1, v | 0),
      fx = u - ix,
      fy = v - iy,
      i = iy * (SIZE + 1) + ix;
    return (
      (low[i] * (1 - fx) + low[i + 1] * fx) * (1 - fy) + (low[i + SIZE + 1] * (1 - fx) + low[i + SIZE + 2] * fx) * fy
    );
  };
  const swampDepth = interiorDepth(terrain, 4),
    forestDepth = interiorDepth(terrain, 3);
  const darken = proximity(terrain, [0, 0.64, 0.18, 0.38, 0, 0.37], 4);
  const wetland = proximity(terrain, [0, 0, 0, 0.6, 1, 0], 5.5);
  const dunes = lattice(54, 11);
  for (let py = 0; py < W; py += 1) {
    const v = (py + 0.5) / PX,
      ty = v | 0,
      fy = v - ty;
    for (let px = 0; px < W; px += 1) {
      const u = (px + 0.5) / PX,
        tx = u | 0,
        fx = u - tx;
      const k = at(tx, ty);
      const lo = lowAt(u, v),
        m = mottle(px, py),
        co = coarse(px, py),
        g = hash(px, py, 7) * 2 - 1;
      let c: RGB;
      if (k === 0 || k === 2 || k === 1) {
        const drift = dunes(px, py);
        const swale = Math.sin(u * 0.86 + v * 1.16 + drift * 3.6 + lo * 6.5);
        const wave = Math.sin((u * 0.6 + v + drift + co * 0.23) * 13) * Math.max(0, drift + 0.2);
        c = mix(
          C.sandDark,
          C.sandLight,
          clamp01(0.59 + lo * 0.83 + co * 0.22 + drift * 0.21 + swale * 0.077 + wave * 0.065),
        );
        c = mix(c, C.gravel, clamp01((m + co * 0.6) * 0.53 - 0.1));
        const wet = wetland(u, v);
        if (wet > 0.02) c = mix(c, C.bank, clamp01(wet * (1.15 + m * 0.45 + co * 0.3)));
        const cr = Math.abs(crack(px, py));
        if (cr < 0.035 && lo > -0.05) c = mix(c, [83, 58, 44], 0.48 * (1 - cr / 0.035));
        const n = g * 8;
        if (g > 0.982) c = mix(c, [194, 172, 128], 0.36);
        else if (g < -0.967) c = mix(c, [62, 49, 35], 0.55);
        const light = 1 - darken(u, v) * (0.95 + m * 0.3);
        c = [c[0] * light + n, c[1] * light + n, c[2] * light + n * 0.8];
      } else if (k === 3) {
        const depth = forestDepth[ty * SIZE + tx];
        c = mix(C.forestLight, C.forestDark, clamp01(0.28 + co * 0.42 + Math.min(depth, 4) * 0.12));
        if (m < -0.25) c = mix(c, [52, 46, 34], 0.5);
        if (g > 0.8) c = mix(c, [104, 116, 72], 0.5);
      } else if (k === 4) {
        const d = swampDepth[ty * SIZE + tx];
        const t = clamp01((d - 0.52 + co * 0.6 + m * 0.56) / 2);
        c = mix(C.bank, C.water, t);
        if (t < 0.38 && m > 0.2) c = mix(c, [109, 113, 59], 0.65);
      } else {
        // Wind-scoured bedrock with pale seams and fractured edges on the plateau.
        const seam = Math.sin((u * 0.54 + v * 0.23 + co * 0.23 + m * 0.05) * 7);
        c = mix(C.plateauDark, C.plateau, clamp01(0.6 + lo * 0.59 + co * 0.33 + m * 0.24 + seam * 0.09));
        let edge = 1;
        if (at(tx - 1, ty) !== 5) edge = Math.min(edge, fx);
        if (at(tx + 1, ty) !== 5) edge = Math.min(edge, 1 - fx);
        if (at(tx, ty - 1) !== 5) edge = Math.min(edge, fy);
        if (at(tx, ty + 1) !== 5) edge = Math.min(edge, 1 - fy);
        const joint = Math.abs(crack(px, py) + strata(px, py) * 0.13);
        if (joint < 0.095) c = mix(c, [69, 47, 32], (0.095 - joint) * 6);
        if (edge < 0.33 + 0.16 * m) c = mix(c, [210, 176, 126], clamp01(0.44 - edge + 0.25 * g));
      }
      const i = (py * W + px) * 4;
      data[i] = c[0];
      data[i + 1] = c[1];
      data[i + 2] = c[2];
      data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Irregular impact bowls with a leeward rim and a fan of ejected gravel.
  const rnd = seeded(91);
  const hotspots = createResourceNodes().filter((n) => n.kind === 'front' || n.kind === 'core' || n.kind === 'flank');
  const sites: Array<[number, number, number]> = [];
  for (const n of hotspots)
    for (let i = 0; i < (n.kind === 'core' ? 14 : 8); i += 1) {
      const a = rnd() * Math.PI * 2,
        d = 4.5 + rnd() * 9,
        r = 0.45 + rnd() * 0.8;
      sites.push([n.x + Math.cos(a) * d, n.y + Math.sin(a) * d, r]);
    }
  // The caller raises a rim around exactly the bowls that were painted.
  const craters = sites.filter(([x, y]) => {
    const k = at(Math.floor(x), Math.floor(y));
    return (k === 0 || k === 3) && Math.hypot(x - HALF, y - HALF) >= 6.5;
  });
  for (const [x, y, r] of craters) {
    ctx.save();
    ctx.translate(x * PX, y * PX);
    ctx.scale(PX * r, PX * r * 0.84);
    const scorch = ctx.createRadialGradient(0, 0, 0.03, 0, 0, 2.4);
    scorch.addColorStop(0, 'rgba(35,22,14,.84)');
    scorch.addColorStop(0.25, 'rgba(61,38,23,.72)');
    scorch.addColorStop(0.39, 'rgba(77,52,32,.38)');
    scorch.addColorStop(0.43, 'rgba(190,155,106,.3)');
    scorch.addColorStop(1, 'rgba(76,46,24,0)');
    ctx.fillStyle = scorch;
    ctx.fillRect(-2.4, -2.4, 4.8, 4.8);
    for (let i = 0; i < 45; i++) {
      const a = rnd() * Math.PI * 2,
        d = 0.65 + rnd() ** 2 * 1.2;
      ctx.fillStyle = Math.sin(a) > 0.2 && d < 1.12 ? 'rgba(235,191,138,.42)' : 'rgba(60,40,30,.36)';
      ctx.beginPath();
      ctx.ellipse(Math.cos(a) * d, Math.sin(a) * d, 0.04 + rnd() * 0.19, 0.07, a, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // Armored roads: light shoulders, grained asphalt, steel bridge decks over the swamp, warm dashed centre lines.
  const asphaltTile = document.createElement('canvas');
  asphaltTile.width = asphaltTile.height = 64;
  const actx = asphaltTile.getContext('2d')!;
  const aimg = actx.createImageData(64, 64);
  for (let i = 0; i < aimg.data.length; i += 4) {
    const n = (hash(i, 3, 5) - 0.5) * 18,
      crackle = hash(i, 9, 2) > 0.985 ? -14 : 0;
    aimg.data[i] = 61 + n + crackle;
    aimg.data[i + 1] = 59 + n + crackle;
    aimg.data[i + 2] = 56 + n + crackle;
    aimg.data[i + 3] = 255;
  }
  actx.putImageData(aimg, 0, 0);
  const asphalt = ctx.createPattern(asphaltTile, 'repeat')!;
  const strokePath = (pts: ReadonlyArray<readonly [number, number]>) => {
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x * PX, y * PX) : ctx.moveTo(x * PX, y * PX)));
    ctx.stroke();
  };
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  // A graded gravel shoulder and twin wheel tracks follow the continuous centerlines.
  for (const extra of [9, 5, 1])
    for (const road of ROAD_PATHS) {
      ctx.strokeStyle = extra === 1 ? '#786958' : 'rgba(71,51,35,.26)';
      ctx.lineWidth = road.r * 2 * PX + extra;
      strokePath(road.pts);
    }
  for (const road of ROAD_PATHS) {
    ctx.strokeStyle = asphalt;
    ctx.lineWidth = road.r * 2 * PX - 5;
    strokePath(road.pts);
  }
  for (const road of ROAD_PATHS) {
    ctx.strokeStyle = 'rgba(25,26,25,.3)';
    ctx.lineWidth = road.r * PX;
    strokePath(road.pts);
    ctx.strokeStyle = 'rgba(95,88,76,.54)';
    ctx.lineWidth = road.r * PX * 0.6;
    strokePath(road.pts);
  }
  for (const road of ROAD_PATHS)
    for (const side of [-1, 1]) {
      // Thin white edge lines inside the shoulders.
      const off = (road.r - 0.32) * side;
      const pts = road.pts.map(([x, y], i, all) => {
        const [ax, ay] = all[Math.max(0, i - 1)],
          [bx, by] = all[Math.min(all.length - 1, i + 1)];
        const l = Math.hypot(bx - ax, by - ay) || 1;
        return [x - ((by - ay) / l) * off, y + ((bx - ax) / l) * off] as const;
      });
      ctx.strokeStyle = 'rgba(214,208,192,.55)';
      ctx.lineWidth = 1.1;
      strokePath(pts);
    }
  return { canvas, swampDepth, craters };
}

function buildRoads(props: TerrainProps, at: (x: number, y: number) => number) {
  const h = elevationOf(2);
  const swampNear = (x: number, y: number, r: number) => {
    for (let yy = Math.floor(y - r); yy <= y + r; yy += 1)
      for (let xx = Math.floor(x - r); xx <= x + r; xx += 1)
        if (at(xx, yy) === 4 && Math.hypot(xx + 0.5 - x, yy + 0.5 - y) <= r) return true;
    return false;
  };
  for (const road of ROAD_PATHS)
    for (let s = 1; s < road.pts.length; s += 1) {
      const [x1, y1] = road.pts[s - 1],
        [x2, y2] = road.pts[s];
      const len = Math.hypot(x2 - x1, y2 - y1),
        ux = (x2 - x1) / len,
        uy = (y2 - y1) / len,
        nx = -uy,
        ny = ux;
      const angle = Math.atan2(uy, ux);
      // Leave intersections open. The rails and deck joints share a spacing of 1.05 tiles.
      for (let i = 0; (i + 0.5) * 1.05 < len; i++) {
        const d = (i + 0.5) * 1.05,
          x = x1 + ux * d,
          y = y1 + uy * d;
        const bridge = swampNear(x, y, road.r + 1.16);
        if (i % 2 === 0 && d + 0.42 < len) props.add('marking', x, h + (bridge ? 0.029 : 0.012), y, -angle, 0xd7a24b);
        if (!bridge) continue;
        const half = road.r - 0.08;
        const open = (side: number) =>
          at(Math.floor(x + nx * side * (half + 0.66)), Math.floor(y + ny * side * (half + 0.66))) !== 2;
        if (!open(1) || !open(-1)) continue;
        props.add('bridgeDeck', x, h, y, -angle, 0xffffff, 1, 1, half);
        for (const side of [-1, 1]) props.bridge(x + nx * side * half, h, y + ny * side * half, -angle);
      }
    }
}

function cornerHeight(terrain: ArrayLike<number>, x: number, z: number) {
  const i = z * SIZE + x;
  let road = 0,
    wet = 0,
    forest = 0;
  for (const j of [i, i - 1, i - SIZE, i - SIZE - 1]) {
    if (terrain[j] === 2) road++;
    if (terrain[j] === 3) forest++;
    if (terrain[j] === 4) wet++;
  }
  let h = (elevationOf(3) * forest) / 4;
  if (road) h = elevationOf(2) * (road >= 3 ? 1 : road === 2 ? 0.72 : 0.15);
  else if (wet) h = elevationOf(4) * (wet === 4 ? 1 : wet * 0.23 + (hash(x, z, 47) - 0.5) * 0.14);
  return h;
}

// Barycentric interpolation on the same four triangles as the ground mesh. The simulation
// still uses the exact cell type and elevation for movement, damage and line of sight.
export function surfaceHeight(terrain: ArrayLike<number>, x: number, z: number) {
  const u = Math.floor(x),
    v = Math.floor(z);
  const kind = terrain[v * SIZE + u] ?? 0;
  if (kind === 1 || kind === 5) return elevationOf(kind);
  const dx = x - u - 0.5,
    dz = z - v - 0.5;
  const eastWest = Math.abs(dx) > Math.abs(dz);
  const d = Math.max(Math.abs(dx), Math.abs(dz));
  const offset = eastWest ? dz : dx;
  const bx = eastWest && dx > 0 ? u + 1 : u;
  const bz = !eastWest && dz > 0 ? v + 1 : v;
  const a = cornerHeight(terrain, bx, bz);
  const b = cornerHeight(terrain, eastWest ? bx : bx + 1, eastWest ? bz + 1 : bz);
  return elevationOf(kind) * (1 - 2 * d) + a * (d - offset) + b * (d + offset);
}

// Keep every cell center at the simulation height. Shared heights along the corners
// round the shoulders and banks. Only the exposed rock faces are sheer drops.
export function terrainGeometry(terrain: ArrayLike<number>) {
  const positions: number[] = [],
    uvs: number[] = [],
    indices: number[] = [];
  const corners = new Map<number, number>();
  const vertex = (x: number, z: number, h: number) => {
    const index = positions.length / 3;
    positions.push(x - HALF, h, z - HALF);
    uvs.push(x / SIZE, 1 - z / SIZE);
    return index;
  };
  function corner(x: number, z: number, plateau: boolean) {
    const key = (z * (SIZE + 1) + x) * 2 + Number(plateau);
    const cached = corners.get(key);
    if (cached !== undefined) return cached;
    const h = plateau ? elevationOf(5) : cornerHeight(terrain, x, z);
    const id = vertex(x, z, h);
    corners.set(key, id);
    return id;
  }
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const kind = Number(terrain[y * SIZE + x]);
      if (kind === 1) continue;
      const a = corner(x, y, kind === 5),
        b = corner(x, y + 1, kind === 5);
      const c = corner(x + 1, y + 1, kind === 5),
        d = corner(x + 1, y, kind === 5);
      const level = elevationOf(kind);
      if ([a, b, c, d].every((v) => positions[3 * v + 1] === level)) indices.push(a, b, c, a, c, d);
      else {
        const center = vertex(x + 0.5, y + 0.5, level);
        indices.push(a, b, center, b, c, center, c, d, center, d, a, center);
      }
    }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

// Periodic wave slopes break up the sky reflection. One texture serves all the ponds.
function waveTexture() {
  const n = 128,
    data = new Uint8Array(n * n);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const a = (x / n) * Math.PI * 2,
        b = (y / n) * Math.PI * 2;
      const warp = Math.sin(a * 3 + b) + 0.42 * Math.cos(7 * a - 3 * b);
      data[y * n + x] =
        127 + 56 * Math.sin(12 * b + warp) + 32 * Math.sin(4 * a + 21 * b + warp * 1.8) + 24 * Math.cos(9 * a - 5 * b);
    }
  const tex = new THREE.DataTexture(data, n, n, THREE.RedFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export interface Battlefield {
  update: (now: number) => void;
  group: THREE.Group;
  dispose: () => void;
}

export function buildBattlefield(terrain: ArrayLike<number>, renderer: THREE.WebGLRenderer): Battlefield {
  const group = new THREE.Group();
  group.name = 'battlefield';
  const kindAt = (x: number, y: number) =>
    x < 0 || y < 0 || x >= SIZE || y >= SIZE ? 1 : Number(terrain[y * SIZE + x] ?? 0);
  const textures: THREE.Texture[] = [];

  // One continuous height mesh for all drivable surfaces.
  const { canvas, swampDepth, craters } = paintGround(terrain);
  const sheet = detailTexture();
  textures.push(sheet);
  const clock = { value: 0 };
  const ground = new THREE.CanvasTexture(canvas);
  ground.colorSpace = THREE.SRGBColorSpace;
  ground.anisotropy = renderer.capabilities.getMaxAnisotropy();
  ground.minFilter = THREE.LinearMipmapLinearFilter;
  ground.magFilter = THREE.LinearFilter;
  textures.push(ground);
  const soil = new THREE.MeshStandardMaterial({
    envMapIntensity: 0.35,
    map: ground,
    roughness: 0.93,
    metalness: 0.02,
    bumpMap: ground,
    bumpScale: 0.043,
  });
  addSurfaceDetail(soil, sheet, false);
  const surface = new THREE.Mesh(terrainGeometry(terrain), soil);
  surface.name = 'drivable-surface';
  surface.receiveShadow = true;
  surface.castShadow = true;
  group.add(surface);

  for (const layer of [createRidges(terrain, sheet), createFacilities(terrain)]) {
    layer.position.set(-HALF, 0, -HALF);
    group.add(layer);
  }

  // Swamp water: low-roughness, slightly reflective translucent surface over the murky bed.
  if (swampDepth.some((d) => d > 0)) {
    // Terrain occludes the sheet. The waterline intersects each sloping bank continuously.
    const level = elevationOf(4) + 0.06;
    const geometry = new THREE.PlaneGeometry(SIZE, SIZE).rotateX(-Math.PI / 2).translate(0, level, 0);
    const waves = waveTexture();
    const depth = depthTexture(SIZE, level, (x, z) => surfaceHeight(terrain, x, z));
    textures.push(waves, depth);
    const material = new THREE.MeshStandardMaterial({
      envMapIntensity: 0.5,
      color: 0x174246,
      roughness: 0.24,
      metalness: 0.1,
      transparent: true,
      depthWrite: false,
    });
    addWaterSurface(material, clock, waves, depth, SIZE);
    const water = new THREE.Mesh(geometry, material);
    water.receiveShadow = true;
    water.name = 'swamp-water';
    group.add(water);
  }

  const props = new TerrainProps(clock);
  const rnd = seeded(2024);
  const foliageBase = elevationOf(3);
  const sides = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  const turn = () => rnd() * Math.PI * 2;

  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const kind = kindAt(x, y);
      if (kind === 0) {
        const nearRock = sides.some(([dx, dy]) => kindAt(x + dx, y + dy) === 1);
        // Low scrub gathers around the edges of vegetation and in wind-blown patches.
        const wet = sides.some(([dx, dy]) => [3, 4].includes(kindAt(x + dx, y + dy)));
        const drift = fbmNoise(x, y, 77, 2, 0.14);
        if (rnd() < (wet ? 0.73 : nearRock ? 0.23 : drift > 0.34 ? 0.25 : 0.008) && clear(x + 0.5, y + 0.5, 0.47)) {
          for (let i = 0; i < 3; i++) {
            const size = 0.32 + rnd() * 0.48;
            props.add(
              'reeds',
              x + 0.13 + rnd() * 0.74,
              0,
              y + 0.13 + rnd() * 0.74,
              turn(),
              wet ? 0x646a32 : rnd() > 0.5 ? 0x837337 : 0xb38a45,
              size,
              size * 0.81,
              size,
            );
          }
        }
        if (rnd() < (nearRock ? 0.62 : 0.022)) {
          const count = nearRock ? 2 + Math.floor(rnd() * 3) : 1;
          for (let i = 0; i < count; i++) {
            const s = nearRock ? 0.08 + rnd() * 0.22 : 0.049 + rnd() * 0.046;
            props.rock(x + 0.22 + rnd() * 0.56, s * 0.24, y + 0.22 + rnd() * 0.56, turn(), s, s * 0.42, s * 0.73);
          }
        }
      } else if (kind === 3) {
        const n = (rnd() < 0.74 ? 1 : 0) + (rnd() < 0.17 ? 1 : 0);
        for (let i = 0; i < n; i++)
          props.pine(x + 0.2 + rnd() * 0.6, foliageBase, y + 0.2 + rnd() * 0.6, 0.74 + rnd() * 0.47);
      } else if (kind === 4 && swampDepth[y * SIZE + x] === 1) {
        for (const [dx, dy] of sides) {
          const shore = kindAt(x + dx, y + dy);
          if (shore === 4 || shore === 2) continue;
          const shift = (rnd() - 0.5) * 0.55;
          if (rnd() < 0.54) {
            const size = 0.11 + rnd() * 0.16;
            props.rock(
              x + 0.5 + dx * 0.44 - dy * shift,
              -0.048,
              y + 0.5 + dy * 0.44 - dx * shift,
              turn(),
              size,
              size * 0.51,
              size * 0.79,
            );
          }
          props.add(
            'reeds',
            x + 0.5 + dx * 0.29 + dy * shift,
            elevationOf(4),
            y + 0.5 + dy * 0.29 + dx * shift,
            turn(),
            rnd() < 0.26 ? 0xb6a060 : 0x506135,
            1.08 + rnd() * 0.71,
          );
        }
      }
    }
  buildRoads(props, kindAt);

  // Keep the whole footprint clear of road shoulders, rock, and spawn paths.
  function clear(x: number, z: number, radius: number) {
    for (let row = Math.floor(z - radius); row <= z + radius; row++)
      for (let col = Math.floor(x - radius); col <= x + radius; col++) {
        if (kindAt(col, row) !== 0) return false;
      }
    return true;
  }
  /** Crater lips and war debris. A separate seed leaves the vegetation and rocks where they were. */
  function dressBattlefield() {
    const random = seeded(5077);
    const spin = () => random() * Math.PI * 2;
    for (const [x, z, r] of craters) {
      // Bowls cut by a road or a bank stay flat.
      if (!clear(x, z, r * 1.45)) continue;
      const ground = surfaceHeight(terrain, x, z);
      props.add('crater', x, ground, z, spin(), random() < 0.5 ? 0x8a6544 : 0x79573c, r, r * 0.8, r * 0.88);
      for (let i = 0; i < 4; i++) {
        const a = spin(),
          d = r * (1.1 + random() * 0.6),
          s = 0.05 + random() * 0.07;
        props.rock(x + Math.cos(a) * d, ground + s * 0.3, z + Math.sin(a) * d, spin(), s, s * 0.5, s * 0.8);
      }
    }
    // Keep scenery away from bases and capture points, where fights and spawns need a clean read.
    const landmarks = [...Object.values(BASE_POSITIONS), ...createResourceNodes()];
    const open = (x: number, z: number, radius: number, distance: number) =>
      clear(x, z, radius) && landmarks.every((n) => Math.hypot(n.x - x, n.y - z) > distance);
    const nearRock = (x: number, z: number) => {
      for (let dz = -2; dz <= 2; dz++)
        for (let dx = -2; dx <= 2; dx++) if (kindAt(Math.floor(x) + dx, Math.floor(z) + dz) === 1) return true;
      return false;
    };
    const scatter = (count: number, tries: number, place: (x: number, z: number) => boolean) => {
      for (let i = 0; i < tries && count > 0; i++)
        if (place(3 + random() * (SIZE - 6), 3 + random() * (SIZE - 6))) count--;
    };
    scatter(64, 1500, (x, z) => {
      if (!open(x, z, 0.4, 8)) return false;
      const s = 0.75 + random() * 0.6;
      props.add('deadTree', x, 0, z, spin(), random() < 0.5 ? 0x5e4a3a : 0x6f5b48, s);
      return true;
    });
    // Ruins and pipework lean on existing cover instead of blocking open lanes.
    scatter(26, 5000, (x, z) => {
      if (!nearRock(x, z) || !open(x, z, 0.75, 9)) return false;
      const yaw = Math.round(random() * 4) * (Math.PI / 2) + (random() - 0.5) * 0.3;
      props.add('ruin', x, 0, z, yaw, random() < 0.5 ? 0xa58f73 : 0x968470, 0.85 + random() * 0.35);
      return true;
    });
    scatter(20, 5000, (x, z) => {
      if (!nearRock(x, z) || !open(x, z, 0.7, 9)) return false;
      props.add('pipes', x, 0, z, spin(), 0xffffff, 0.85 + random() * 0.3);
      return true;
    });
    scatter(34, 1500, (x, z) => {
      if (!open(x, z, 0.35, 7)) return false;
      props.add('crates', x, 0, z, spin(), random() < 0.5 ? 0xffffff : 0xd9ccb0, 0.8 + random() * 0.35);
      return true;
    });
    // Lamp posts line the armored roads at even intervals, alternating sides.
    let side = 1;
    for (const road of ROAD_PATHS)
      for (let s = 1; s < road.pts.length; s++) {
        const [x1, z1] = road.pts[s - 1],
          [x2, z2] = road.pts[s];
        const length = Math.hypot(x2 - x1, z2 - z1);
        const ux = (x2 - x1) / length,
          uz = (z2 - z1) / length;
        for (let d = 5.5; d < length - 2; d += 11) {
          side = -side;
          const off = (road.r + 1.15) * side;
          const x = x1 + ux * d - uz * off,
            z = z1 + uz * d + ux * off;
          if (!open(x, z, 0.2, 6.4)) continue;
          // The arm reaches back over the carriageway.
          const yaw = Math.atan2(ux * side, -uz * side) + Math.PI;
          props.lamp(x, 0, z, yaw);
        }
      }
    // Relay masts guard the four corners of each base apron.
    for (const [team, b] of Object.entries(BASE_POSITIONS))
      for (let i = 0; i < 4; i++) {
        const a = Math.PI / 4 + (i * Math.PI) / 2 + 0.36;
        const x = b.x + Math.cos(a) * 6.6,
          z = b.y + Math.sin(a) * 6.6;
        if (clear(x, z, 0.3)) props.mast(x, 0, z, spin(), palette[team as 'red' | 'blue'].light);
      }
  }
  function emplacement(cx: number, cz: number, radius: number, center: number, span: number, equipmentRadius: number) {
    const count = Math.floor((radius * span) / 0.487);
    const step = span / count;
    let previous = false;
    for (let i = 0; i <= count; i++) {
      const a = center - span / 2 + step * i;
      const x = cx + Math.cos(a) * radius,
        z = cz + Math.sin(a) * radius;
      const open = clear(x, z, 0.31);
      if (open) {
        props.bag(x, 0, z, -a - Math.PI / 2);
        const middle = a - step / 2;
        if (previous)
          props.bag(cx + Math.cos(middle) * radius, 0.19, cz + Math.sin(middle) * radius, -middle - Math.PI / 2);
      }
      previous = open;
    }
    if (!equipmentRadius) return;
    for (const sign of [-1, 1]) {
      const a = center + sign * 0.1;
      const x = cx + Math.cos(a) * equipmentRadius,
        z = cz + Math.sin(a) * equipmentRadius;
      if (clear(x, z, 0.53)) props.add(sign < 0 ? 'hedgehog' : 'supplies', x, 0, z, -a, 0xffffff, 0.86);
    }
  }
  for (const [team, b] of Object.entries(BASE_POSITIONS)) {
    const forward = team === 'red' ? -Math.PI / 4 : Math.PI * 0.75;
    for (const side of [-1, 1]) emplacement(b.x, b.y, 5.9, forward + (side * Math.PI) / 2, 0.84, 5.14);
  }
  for (const n of createResourceNodes()) {
    if (n.kind === 'core' || n.kind === 'safe') continue;
    // Flank the central route, leaving the lane facing the enemy open.
    const forward = Math.atan2(HALF - n.y, HALF - n.x);
    emplacement(n.x, n.y, 4.55, forward + 0.79, 0.54, n.kind === 'front' || n.kind === 'flank' ? 5.32 : 0);
  }
  dressBattlefield();
  const decorations = props.build();
  decorations.position.set(-HALF, 0, -HALF);
  group.add(decorations);

  return {
    group,
    update: (now) => {
      clock.value = now / 1000;
    },
    dispose: () => {
      textures.forEach((t) => t.dispose());
      disposeObject(group);
    },
  };
}
