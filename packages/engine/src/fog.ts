import type { ArenaState, AttackEvent, ScriptProjectileView, ScriptState, Team, Terrain, UnitState } from './types.js';
import { BASE_COLLISION_RADIUS, MISSILE_LOCK_TICKS, MUZZLE_HEIGHT, SHELL_HIGH_ARC_SPEED, UNIT_TOP_HEIGHT } from './ballistics.js';
import { CAPTURE_WEIGHT, HQ_DAMAGE_MULTIPLIER, MATCHUPS, TERRAIN_CONFIGS, UNIT_CONFIGS } from './types.js';
import { MAP_SIZE, TILE_COUNT, getTerrainAt, tileIndex } from './map.js';

export const BASE_VISION = 20;
export const NODE_VISION = 14;
export const UNIT_CAP = 120;
export const STRATEGIC_CHARGE_THRESHOLD = 300;
export const BASE_INCOME_PER_SEC = 8;

/** Effective vision radius of a unit, including the highland bonus. */
export function unitVision(state: Pick<ArenaState, 'terrain'>, unit: Pick<UnitState, 'type' | 'x' | 'y'>): number {
  return UNIT_CONFIGS[unit.type].vision + TERRAIN_CONFIGS[getTerrainAt(state.terrain, unit.x, unit.y)].visionBonus;
}

/** Stealth multiplier applied to enemy detection radius for a unit at (x, y). */
export function stealthAt(state: Pick<ArenaState, 'terrain'>, x: number, y: number): number {
  return TERRAIN_CONFIGS[getTerrainAt(state.terrain, x, y)].stealthFactor;
}

/** True when `team` can see the point. `stealth` (0..1) shrinks every detection radius (forest = 0.7). */
export function canTeamSee(state: ArenaState, team: Team, x: number, y: number, stealth = 1, aliveOverride?: ReadonlySet<string> | null): boolean {
  const base = state.bases[team];
  const br = BASE_VISION * stealth;
  if ((base.x - x) ** 2 + (base.y - y) ** 2 <= br * br) return true;
  const nr = NODE_VISION * stealth;
  for (const node of state.resourceNodes) if (node.owner === team && (node.x - x) ** 2 + (node.y - y) ** 2 <= nr * nr) return true;
  for (const u of state.units) if (u.team === team && (u.hp > 0 || aliveOverride?.has(u.id))) {
    const r = unitVision(state, u) * stealth;
    if ((u.x - x) ** 2 + (u.y - y) ** 2 <= r * r) return true;
  }
  return false;
}

/** True when `team` can detect `unit`, honoring the forest stealth factor of the unit's tile. */
export function canTeamSeeUnit(state: ArenaState, team: Team, unit: Pick<UnitState, 'x' | 'y'>, aliveOverride?: ReadonlySet<string> | null): boolean {
  return canTeamSee(state, team, unit.x, unit.y, stealthAt(state, unit.x, unit.y), aliveOverride);
}

export class FogOfWar {
  private explored: Record<Team, Uint8Array> = { red: new Uint8Array(TILE_COUNT), blue: new Uint8Array(TILE_COUNT) };
  private known: Record<Team, Array<[number, number, Terrain]>> = { red: [], blue: [] };
  /** Last revealed (tile, radius) key per vision source, so stationary sources are not rescanned every tick. */
  private lastReveal: Record<Team, Map<string, string>> = { red: new Map(), blue: new Map() };

  reveal(state: ArenaState, team: Team): Array<[number, number, Terrain]> {
    const base = state.bases[team];
    const circles: Array<[string, number, number, number]> = [[base.id, base.x, base.y, BASE_VISION]];
    for (const node of state.resourceNodes) if (node.owner === team) circles.push([node.id, node.x, node.y, NODE_VISION]);
    for (const unit of state.units) if (unit.team === team && unit.hp > 0) circles.push([unit.id, unit.x, unit.y, unitVision(state, unit)]);
    const newly: Array<[number, number, Terrain]> = [];
    const cache = this.lastReveal[team];
    const live = new Set<string>();
    for (const [id, cx, cy, radius] of circles) {
      live.add(id);
      const key = `${Math.floor(cx)},${Math.floor(cy)},${radius}`;
      if (cache.get(id) === key) continue;
      cache.set(id, key);
      const minX = Math.max(0, Math.floor(cx - radius)), maxX = Math.min(MAP_SIZE - 1, Math.ceil(cx + radius));
      const minY = Math.max(0, Math.floor(cy - radius)), maxY = Math.min(MAP_SIZE - 1, Math.ceil(cy + radius));
      for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
        if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 > radius ** 2) continue;
        const i = tileIndex(x, y);
        if (this.explored[team][i] === 0) {
          const terrain = state.terrain[i] as Terrain;
          this.explored[team][i] = terrain + 1;
          newly.push([x, y, terrain]);
          this.known[team].push([x, y, terrain]);
        }
      }
    }
    if (cache.size > live.size * 2 + 32) for (const id of [...cache.keys()]) if (!live.has(id)) cache.delete(id);
    return newly;
  }

  buildScriptState(state: ArenaState, team: Team): ScriptState {
    const newlyExploredTiles = this.reveal(state, team);
    const myBase = state.bases[team];
    const enemyTeam: Team = team === 'red' ? 'blue' : 'red';
    const enemyBase = canTeamSee(state, team, state.bases[enemyTeam].x, state.bases[enemyTeam].y) ? state.bases[enemyTeam] : null;
    const terrainOf = (x: number, y: number) => getTerrainAt(state.terrain, x, y);
    const myUnits = state.units.filter((u) => u.team === team && u.hp > 0).map((u) => ({
      id: u.id, type: u.type, x: u.x, y: u.y, hp: u.hp, maxHp: u.maxHp, attackCooldown: u.attackCooldown,
      facing: u.facing, turretAngle: u.turretAngle, moving: u.moving, terrain: terrainOf(u.x, u.y), vx: u.vx ?? 0, vy: u.vy ?? 0
    }));
    const visibleEnemies = state.units.filter((u) => u.team === enemyTeam && u.hp > 0 && canTeamSeeUnit(state, team, u)).map((u) => ({
      id: u.id, type: u.type, x: u.x, y: u.y, hp: u.hp, maxHp: u.maxHp, facing: u.facing, turretAngle: u.turretAngle, terrain: terrainOf(u.x, u.y),
      vx: u.vx ?? 0, vy: u.vy ?? 0
    }));
    // Enemy high-arc shells and missiles in flight are visible when their current position or aim point is in sight.
    // Flat direct-fire shells are not pre-announced so light swarms cannot trivially auto-dodge every tank cannon shot.
    const visibleProjectiles: ScriptProjectileView[] = (state.projectiles ?? [])
      .filter((p) => p.team === enemyTeam && (p.weapon === 'missile' || p.highArc) && (canTeamSee(state, team, p.x, p.y) || canTeamSee(state, team, p.toX, p.toY)))
      .map((p) => ({
        id: p.id, weapon: p.weapon, x: p.x, y: p.y, z: p.z, fromX: p.fromX, fromY: p.fromY, toX: p.toX, toY: p.toY,
        locked: p.locked, remainingTicks: p.ticksLeft, hitRadius: p.hitRadius, splashRadius: p.splashRadius
      }));
    const visibleResourceNodes = state.resourceNodes.filter((n) => canTeamSee(state, team, n.x, n.y)).map((n) => ({
      id: n.id, x: n.x, y: n.y, owner: n.owner, captureProgress: n.captureProgress, incomePerSec: n.incomePerSec, spawnCooldown: n.spawnCooldown,
      kind: n.kind, strategicValue: n.strategicValue,
      canSpawn: n.owner === team && n.spawnCooldown <= 0 && !enemyNearNode(state, n.x, n.y, enemyTeam)
    }));
    const recentAttacks: AttackEvent[] = state.recentAttacks
      .filter((a) => a.team === team || canTeamSee(state, team, a.fromX, a.fromY) || canTeamSee(state, team, a.toX, a.toY))
      .map((a) => ({ ...a }));
    return {
      tick: state.tick, maxTicks: state.maxTicks, team, mapSize: MAP_SIZE, resources: state.resources[team], unitCap: UNIT_CAP, phase: state.phase,
      constants: {
        units: cloneRecord(UNIT_CONFIGS), matchups: cloneRecord(MATCHUPS),
        hqDamageMultiplier: { ...HQ_DAMAGE_MULTIPLIER }, captureWeight: { ...CAPTURE_WEIGHT },
        terrains: cloneRecord(TERRAIN_CONFIGS),
        strategic: { chargeThreshold: STRATEGIC_CHARGE_THRESHOLD, baseIncomePerSec: BASE_INCOME_PER_SEC },
        ballistics: { muzzleHeight: MUZZLE_HEIGHT, unitTopHeight: UNIT_TOP_HEIGHT, baseRadius: BASE_COLLISION_RADIUS, shellHighArcSpeed: SHELL_HIGH_ARC_SPEED, missileLockTicks: MISSILE_LOCK_TICKS }
      },
      myBase: { id: myBase.id, x: myBase.x, y: myBase.y, hp: myBase.hp, maxHp: myBase.maxHp, spawnCooldown: myBase.spawnCooldown },
      enemyBase: enemyBase ? { id: enemyBase.id, x: enemyBase.x, y: enemyBase.y, hp: enemyBase.hp, maxHp: enemyBase.maxHp } : null,
      myUnits, visibleEnemies, visibleResourceNodes, newlyExploredTiles,
      strategicCharge: state.strategic[team].charge, recentAttacks, visibleProjectiles
    };
  }
  getExplored(team: Team): Array<[number, number, Terrain]> { return [...this.known[team]]; }
}

export function enemyNearNode(state: ArenaState, x: number, y: number, enemy: Team): boolean {
  return state.units.some((u) => u.team === enemy && u.hp > 0 && (u.x - x) ** 2 + (u.y - y) ** 2 <= 100);
}

function cloneRecord<K extends string | number, V extends object>(record: Record<K, V>): Record<K, V> {
  const out = {} as Record<K, V>;
  for (const key of Object.keys(record) as unknown as K[]) out[key] = { ...record[key] };
  return out;
}
