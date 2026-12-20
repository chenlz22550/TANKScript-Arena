/**
 * 3D ballistics shared by the engine, the scripts' constants and the renderer.
 *
 * Height model (z, in tiles): every terrain has a surface `elevation` and a solid `coverHeight`
 * (see TERRAIN_CONFIGS). A tank's muzzle sits at elevation + MUZZLE_HEIGHT and its hull top at
 * elevation + UNIT_TOP_HEIGHT. A laser or projectile is stopped at the exact first point where its path
 * drops to z <= coverHeight(tile) (grid walk, no sampling gaps), except within COVER_EDGE_EXCLUSION tiles of
 * the shooter / aim point (their own platform edge). Hits and missile splash also need line of sight from the
 * blast point to the victim's centre, so nothing is damaged through a mountain.
 */
import { getTerrainAt } from './map.js';
import { TERRAIN_CONFIGS } from './types.js';

export const MUZZLE_HEIGHT = 0.65;
/** Hull top above the ground (matches the ~1 tile tall 3D tank models). */
export const UNIT_TOP_HEIGHT = 1.05;
/** HQ collision radius (matches the 3D HQ plinth) and the height of its structure. */
export const BASE_COLLISION_RADIUS = 2.4;
export const BASE_TOP_HEIGHT = 2.6;
/** Maximum horizontal distance between two trace samples. */
export const TRACE_STEP = 0.25;
/**
 * Samples this close to the shooter / aim point ignore cover (their own platform edge). Kept below the 0.45 terrain
 * clearance so a shot can never cut through the corner of a mountain next to a tank.
 */
export const COVER_EDGE_EXCLUSION = 0.35;
/** Splash and direct-hit line-of-sight checks start this far above the blast point. */
export const SPLASH_ORIGIN_LIFT = 0.3;
/** Default flat shell arc never exceeds this, so a shot fired from flat ground (muzzle 0.65) peaks at <= 1.85 < 2.4. */
export const FLAT_SHELL_MAX_ARC = 1.2;
/** Horizontal speed of a high-angle shell lob (slower than a flat shot, much higher arc). */
export const SHELL_HIGH_ARC_SPEED = 1.1;
/** Missiles fix their ground point once at most this many ticks of flight are left. */
export const MISSILE_LOCK_TICKS = 2;
/** Maximum aim-point correction per tick while a missile is still cruising. */
export const MISSILE_GUIDANCE_PER_TICK = 1.2;

export interface Point3 { x: number; y: number; z: number }

export function elevationAt(terrain: Uint8Array, x: number, y: number): number {
  return TERRAIN_CONFIGS[getTerrainAt(terrain, x, y)].elevation;
}
export function coverAt(terrain: Uint8Array, x: number, y: number): number {
  return TERRAIN_CONFIGS[getTerrainAt(terrain, x, y)].coverHeight;
}
export function muzzleZ(terrain: Uint8Array, x: number, y: number): number { return elevationAt(terrain, x, y) + MUZZLE_HEIGHT; }
export function unitTopZ(terrain: Uint8Array, x: number, y: number): number { return elevationAt(terrain, x, y) + UNIT_TOP_HEIGHT; }

/**
 * Shell arc height for the parabola z = lerp(startZ, endZ, p) + 4·arc·p(1-p).
 * - Flat shot: at most FLAT_SHELL_MAX_ARC above the straight line, so from flat ground it can never clear a mountain.
 *   A shooter standing higher than its target (e.g. on a highland) gets half of the height difference on top, so
 *   the shot still peaks about `arc` above its own muzzle and can clear a 2.4 ridge.
 * - High-angle lob (`highArc`): tall arc that clears mountains (but not a target hugging the far wall).
 */
export function shellArcHeight(distance: number, highArc = false, startZ = 0, endZ = 0): number {
  if (highArc) return Math.max(3.2, distance * 0.5);
  return Math.min(FLAT_SHELL_MAX_ARC, Math.max(0.3, (distance - 3) * 0.12)) + Math.max(0, startZ - endZ) / 2;
}
export function missileArcHeight(distance: number): number {
  return Math.min(18, Math.max(8, distance * 0.42));
}
/** Height on a parabolic trajectory at progress p (0..1). */
export function arcZ(startZ: number, endZ: number, arcHeight: number, p: number): number {
  return startZ + (endZ - startZ) * p + 4 * arcHeight * p * (1 - p);
}

/** True when the sample lies inside solid cover (ignoring the shooter's / target's own platform edge). */
export function sampleBlocked(terrain: Uint8Array, x: number, y: number, z: number, from: { x: number; y: number }, to: { x: number; y: number }): boolean {
  if (z > coverAt(terrain, x, y)) return false;
  if (Math.hypot(x - from.x, y - from.y) < COVER_EDGE_EXCLUSION) return false;
  if (Math.hypot(x - to.x, y - to.y) < COVER_EDGE_EXCLUSION) return false;
  return true;
}

/** Sub-interval of [lo, hi] (segment parameter) left after removing the disc of radius r around q. */
function removeDisc(intervals: Array<[number, number]>, ax: number, ay: number, dx: number, dy: number, q: { x: number; y: number }, r: number): Array<[number, number]> {
  const A = dx * dx + dy * dy, fx = ax - q.x, fy = ay - q.y;
  const B = 2 * (fx * dx + fy * dy), C = fx * fx + fy * fy - r * r;
  const disc = B * B - 4 * A * C;
  if (A < 1e-12 || disc <= 0) return intervals;
  const sq = Math.sqrt(disc), s0 = (-B - sq) / (2 * A), s1 = (-B + sq) / (2 * A);
  const out: Array<[number, number]> = [];
  for (const [lo, hi] of intervals) {
    if (s1 <= lo || s0 >= hi) { out.push([lo, hi]); continue; }
    if (s0 > lo) out.push([lo, s0]);
    if (s1 < hi) out.push([s1, hi]);
  }
  return out;
}

/**
 * Exact first contact with cover along the horizontal segment (ax, ay) → (bx, by) whose height is z(s), s ∈ [0, 1].
 * z must be linear or concave in s (lasers, parabolic projectiles), so inside every tile the lowest point of a
 * sub-interval is one of its ends: walking the tiles the segment crosses (grid DDA) and checking interval ends is
 * exact — no corner can be skipped between samples. Parts within COVER_EDGE_EXCLUSION of the `exclude` points
 * are ignored. Returns the contact parameter s, or null when the path is clear.
 */
export function firstCoverContact(terrain: Uint8Array, ax: number, ay: number, bx: number, by: number, z: (s: number) => number, exclude: Array<{ x: number; y: number }> = []): number | null {
  const dx = bx - ax, dy = by - ay;
  let cx = Math.floor(ax), cy = Math.floor(ay);
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0, stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const tDeltaX = stepX ? Math.abs(1 / dx) : Infinity, tDeltaY = stepY ? Math.abs(1 / dy) : Infinity;
  let tMaxX = stepX ? ((stepX > 0 ? cx + 1 - ax : ax - cx) * tDeltaX) : Infinity;
  let tMaxY = stepY ? ((stepY > 0 ? cy + 1 - ay : ay - cy) * tDeltaY) : Infinity;
  let s0 = 0;
  for (let guard = 0; guard < 4096 && s0 < 1; guard++) {
    const s1 = Math.min(1, tMaxX, tMaxY);
    const cover = coverAt(terrain, cx + 0.5, cy + 0.5);
    if (s1 > s0 && (z(s0) <= cover || z(s1) <= cover)) {
      let parts: Array<[number, number]> = [[s0, s1]];
      for (const q of exclude) parts = removeDisc(parts, ax, ay, dx, dy, q, COVER_EDGE_EXCLUSION);
      for (const [lo, hi] of parts) {
        if (z(lo) <= cover) return lo;
        if (z(hi) <= cover) {
          // z(lo) > cover >= z(hi): single crossing on a concave / linear profile.
          let a = lo, b = hi;
          for (let i = 0; i < 30; i++) { const m = (a + b) / 2; if (z(m) <= cover) b = m; else a = m; }
          return b;
        }
      }
    }
    if (s1 >= 1) break;
    if (tMaxX < tMaxY) { cx += stepX; tMaxX += tDeltaX; } else { cy += stepY; tMaxY += tDeltaY; }
    s0 = s1;
  }
  return null;
}

export interface TraceResult { blocked: boolean; x: number; y: number; z: number }

/**
 * Straight 3D ray (laser / line of sight) from `from` to `to`. Returns the exact first cover contact, or the end
 * point when the line is clear. `excludeFrom` = false treats cover right next to the origin as solid (used for
 * splash / hit line-of-sight checks whose origin is a blast point, not a tank standing on its own platform).
 */
export function traceLaser3D(terrain: Uint8Array, from: Point3, to: Point3, excludeFrom = true): TraceResult {
  const zf = (t: number) => from.z + (to.z - from.z) * t;
  const s = firstCoverContact(terrain, from.x, from.y, to.x, to.y, zf, excludeFrom ? [from, to] : [to]);
  if (s === null) return { blocked: false, x: to.x, y: to.y, z: to.z };
  return { blocked: true, x: from.x + (to.x - from.x) * s, y: from.y + (to.y - from.y) * s, z: zf(s) };
}

/** Full parabolic path check (used by scripts / tests to predict whether a lob clears cover). */
export function traceArc3D(terrain: Uint8Array, from: Point3, to: Point3, arcHeight: number): TraceResult {
  const zf = (t: number) => arcZ(from.z, to.z, arcHeight, t);
  const s = firstCoverContact(terrain, from.x, from.y, to.x, to.y, zf, [from, to]);
  if (s === null) return { blocked: false, x: to.x, y: to.y, z: to.z };
  return { blocked: true, x: from.x + (to.x - from.x) * s, y: from.y + (to.y - from.y) * s, z: zf(s) };
}
