import { BASE_POSITIONS, createMap, createResourceNodes, getTerrainAt, isPassable, MAP_SIZE, tileIndex } from './map.js';
import { BASE_INCOME_PER_SEC, canTeamSeeUnit, FogOfWar, STRATEGIC_CHARGE_THRESHOLD, UNIT_CAP, enemyNearNode } from './fog.js';
import { CAPTURE_WEIGHT, HQ_DAMAGE_MULTIPLIER, MATCHUPS, TERRAIN_CONFIGS, UNIT_CONFIGS } from './types.js';
import type { ActionCommand, ArenaState, AttackEvent, EndReason, FireCommand, MatchPhase, MatchResult, ProjectileState, ResourceNode, ScriptCommands, Team, TeamCombatStats, UnitState, UnitType, WeaponType } from './types.js';
import {
  arcZ, BASE_COLLISION_RADIUS, BASE_TOP_HEIGHT, elevationAt, MISSILE_GUIDANCE_PER_TICK, MISSILE_LOCK_TICKS, missileArcHeight, MUZZLE_HEIGHT, muzzleZ,
  firstCoverContact, SHELL_HIGH_ARC_SPEED, shellArcHeight, SPLASH_ORIGIN_LIFT, traceLaser3D, TRACE_STEP, UNIT_TOP_HEIGHT
} from './ballistics.js';

export const MAX_UNITS = UNIT_CAP;
export const MAX_TICKS = 3000;
export const TICKS_PER_SECOND = 10;
export const ATTACK_EVENT_TTL = 10;
/** Terrain clearance radius used for passability checks (kept small so heavies fit through roads and passes). */
export const UNIT_RADIUS = 0.45;
/** Extra reach when firing at an HQ: its collision footprint. */
export const BASE_HIT_RADIUS = BASE_COLLISION_RADIUS;
/** Solver settings for the rigid-body separation pass. */
export const COLLISION_ITERATIONS = 8;
export const COLLISION_EPSILON = 1e-3;
export const HQ_MAX_HP = 3600;
export const SPAWN_COOLDOWN_TICKS = 8;
export const NODE_SPAWN_COOLDOWN_TICKS = 20;
export const MAX_CAPTURE_RATE = 3.5;
export const STARTING_RESOURCES = 250;
export const INITIAL_UNITS: UnitType[] = ['light', 'light', 'medium'];
/** Fraction of maxTicks at which the match enters the pressure / overtime phases. */
export const PHASE_THRESHOLDS = { battle: 0.08, pressure: 0.6, overtime: 0.85 } as const;

/**
 * Strategic suppression tuning. Strikes are an anti-turtle / late-game tie-breaker, not the main way to win:
 * - no charge at all during the opening;
 * - before overtime a side only charges while it holds a clear control-value lead (>= minLead), proportional to the lead;
 * - overtime adds a small flat charge for both sides so stalemates still resolve.
 */
export const STRATEGIC_RULES = {
  minLead: 2,
  phaseMultiplier: { opening: 0, battle: 0.5, pressure: 1, overtime: 1.6 } as Record<MatchPhase, number>,
  overtimeFlat: 1,
  baseDamage: 30,
  damagePerLead: 3,
  overtimeBonusDamage: 20
} as const;

export function emptyCombatStats(): TeamCombatStats {
  return { unitDamage: 0, hqDamage: 0, shots: { laser: 0, shell: 0, missile: 0 }, kills: 0 };
}

/** Real income per second of a team: base income plus every owned node's income. */
export function incomePerSec(state: Pick<ArenaState, 'resourceNodes'>, team: Team): number {
  return state.resourceNodes.reduce((sum, n) => sum + (n.owner === team ? n.incomePerSec : 0), BASE_INCOME_PER_SEC);
}

/** Strategic charge a team gains per tick in the current state (0 when it does not charge). */
export function strategicChargeRate(state: Pick<ArenaState, 'resourceNodes' | 'phase'>, team: Team): number {
  const value = controlValue(state, team), lead = value - controlValue(state, otherTeam(team));
  const mul = STRATEGIC_RULES.phaseMultiplier[state.phase] ?? 0;
  if (state.phase === 'overtime') return Math.max(0, lead) * mul + STRATEGIC_RULES.overtimeFlat;
  return lead >= STRATEGIC_RULES.minLead ? lead * mul : 0;
}

const otherTeam = (team: Team): Team => (team === 'red' ? 'blue' : 'red');
const angleTo = (fx: number, fy: number, tx: number, ty: number) => Math.atan2(ty - fy, tx - fx);

export interface InitialStateOptions {
  /** Spawn the free opening squad (2 light + 1 medium) next to each HQ. Default true. */
  initialUnits?: boolean;
}

type Body = Pick<UnitState, 'x' | 'y' | 'hp'> & { type?: UnitType };
const bodyRadius = (u: { type?: UnitType }) => (u.type ? UNIT_CONFIGS[u.type].radius : UNIT_CONFIGS.medium.radius);

/**
 * Finds an open, passable spawn point around (cx, cy), preferring `preferAngle`. The new tank (collision radius
 * `radius`) must not overlap any living unit (distance >= rNew + rOther) nor any HQ footprint. Returns null when
 * every candidate is taken: the spawn is cancelled instead of forcing an overlap.
 */
export function findSpawnPoint(terrain: Uint8Array, units: Body[], cx: number, cy: number, preferAngle = 0, radius = UNIT_CONFIGS.medium.radius, bases: Array<{ x: number; y: number }> = []): { x: number; y: number } | null {
  for (const ring of [2.2, 3.0, 3.6, 4.3, 5.0, 5.8, 6.6, 7.4]) {
    const count = Math.max(12, Math.min(28, Math.round(ring * 2 * Math.PI / (radius * 1.6))));
    for (let k = 0; k < count; k++) {
      // Alternate around the preferred heading: 0, +1, -1, +2, -2 ...
      const step = Math.ceil(k / 2) * (k % 2 === 1 ? 1 : -1);
      const a = preferAngle + step * (2 * Math.PI / count);
      const x = cx + Math.cos(a) * ring, y = cy + Math.sin(a) * ring;
      if (x < 0.5 || y < 0.5 || x > MAP_SIZE - 0.5 || y > MAP_SIZE - 0.5) continue;
      if (!isPassable(terrain, x, y, UNIT_RADIUS)) continue;
      if (bases.some((b) => Math.hypot(b.x - x, b.y - y) < BASE_COLLISION_RADIUS + radius)) continue;
      let free = true;
      for (const u of units) if (u.hp > 0 && Math.hypot(u.x - x, u.y - y) < radius + bodyRadius(u) + 0.02) { free = false; break; }
      if (free) return { x, y };
    }
  }
  return null;
}

function makeUnit(id: string, team: Team, type: UnitType, x: number, y: number, facing: number): UnitState {
  const cfg = UNIT_CONFIGS[type];
  return { id, team, type, x, y, hp: cfg.maxHp, maxHp: cfg.maxHp, attackCooldown: 0, kills: 0, facing, turretAngle: facing, moving: false, lastFiredTick: -1, vx: 0, vy: 0 };
}

export function createInitialState(maxTicks = MAX_TICKS, options: InitialStateOptions = {}): ArenaState {
  const terrain = createMap();
  const state: ArenaState = {
    tick: 0, maxTicks, terrain,
    bases: {
      red: { id: 'red-hq', team: 'red', x: BASE_POSITIONS.red.x, y: BASE_POSITIONS.red.y, hp: HQ_MAX_HP, maxHp: HQ_MAX_HP, spawnCooldown: 0 },
      blue: { id: 'blue-hq', team: 'blue', x: BASE_POSITIONS.blue.x, y: BASE_POSITIONS.blue.y, hp: HQ_MAX_HP, maxHp: HQ_MAX_HP, spawnCooldown: 0 }
    },
    units: [], resourceNodes: createResourceNodes(), resources: { red: STARTING_RESOURCES, blue: STARTING_RESOURCES },
    score: { redKillsCost: 0, blueKillsCost: 0 },
    timeout: { red: { total: 0, consecutive: 0, warnings: 0 }, blue: { total: 0, consecutive: 0, warnings: 0 } }, winner: null, loser: null,
    finished: false, draw: false,
    recentAttacks: [],
    strategic: { red: { charge: 0, strikes: 0, damageDealt: 0 }, blue: { charge: 0, strikes: 0, damageDealt: 0 } },
    phase: 'opening',
    stats: { red: emptyCombatStats(), blue: emptyCombatStats() },
    projectiles: []
  };
  if (options.initialUnits !== false) {
    // Interleave red/blue so both squads are mirror images with symmetric ids (red-s-1 / blue-s-1 ...).
    INITIAL_UNITS.forEach((type, i) => {
      for (const team of ['red', 'blue'] as Team[]) {
        const base = state.bases[team], enemy = state.bases[otherTeam(team)];
        const heading = angleTo(base.x, base.y, enemy.x, enemy.y);
        const p = findSpawnPoint(terrain, state.units, base.x, base.y, heading, UNIT_CONFIGS[type].radius, [state.bases.red, state.bases.blue]);
        if (p) state.units.push(makeUnit(`${team}-s-${i + 1}`, team, type, p.x, p.y, heading));
      }
    });
  }
  return state;
}

/** Weighted strategic value of the nodes a team controls. */
export function controlValue(state: Pick<ArenaState, 'resourceNodes'>, team: Team): number {
  return state.resourceNodes.reduce((s, n) => s + (n.owner === team ? n.strategicValue : 0), 0);
}

/**
 * Time-limit battle score: HQ damage dealt + 120 per strategic node value + half of destroyed enemy cost.
 * Rewards map control and aggression instead of passive HQ health.
 */
export function battleScore(state: ArenaState, team: Team): number {
  const enemy = state.bases[otherTeam(team)];
  const kills = team === 'red' ? state.score.redKillsCost : state.score.blueKillsCost;
  return Math.round((enemy.maxHp - enemy.hp) + 120 * controlValue(state, team) + 0.5 * kills);
}

export function phaseAt(tick: number, maxTicks: number): MatchPhase {
  const f = tick / Math.max(1, maxTicks);
  if (f >= PHASE_THRESHOLDS.overtime) return 'overtime';
  if (f >= PHASE_THRESHOLDS.pressure) return 'pressure';
  if (f >= PHASE_THRESHOLDS.battle) return 'battle';
  return 'opening';
}

export function travelTicksFor(weapon: WeaponType, distance: number): number {
  if (weapon === 'laser') return 1;
  if (weapon === 'shell') return Math.max(2, Math.min(4, 2 + Math.round(distance / 6)));
  return Math.max(5, Math.min(8, 5 + Math.round(distance / 10)));
}

export class ArenaEngine {
  readonly state: ArenaState;
  readonly fog = new FogOfWar();
  private unitSequence = 0;
  private attackSequence = 0;
  private projectileSequence = 0;
  private readonly logs: string[] = [];
  /** Preferred wall-slide direction per unit (+1 / -1) to avoid oscillating at corners. */
  private readonly slideSide = new Map<string, number>();
  /** Active wall-follow tangent per unit (world-space direction, remaining ticks). */
  private readonly wallFollow = new Map<string, { tx: number; ty: number; side: number; ttl: number; clear: number }>();
  constructor(state = createInitialState()) {
    this.state = state;
    // Backfill fields for states built by older callers.
    this.state.recentAttacks ??= [];
    this.state.strategic ??= { red: { charge: 0, strikes: 0, damageDealt: 0 }, blue: { charge: 0, strikes: 0, damageDealt: 0 } };
    this.state.phase ??= phaseAt(this.state.tick, this.state.maxTicks);
    this.state.stats ??= { red: emptyCombatStats(), blue: emptyCombatStats() };
    this.state.finished ??= Boolean(this.state.winner);
    this.state.draw ??= false;
    this.state.projectiles ??= [];
    for (const u of this.state.units) {
      u.facing ??= 0; u.turretAngle ??= u.facing; u.moving ??= false; u.lastFiredTick ??= -1; u.vx ??= 0; u.vy ??= 0;
    }
  }

  /** Advances one deterministic simulation tick using the two script command snapshots. */
  step(commands: Partial<Record<Team, ScriptCommands>> = {}): MatchResult {
    if (this.state.finished || this.state.winner) return this.result();
    const s = this.state;
    s.recentAttacks = s.recentAttacks.filter((a) => a.tick > s.tick - ATTACK_EVENT_TTL);
    s.phase = phaseAt(s.tick, s.maxTicks);
    s.bases.red.spawnCooldown = Math.max(0, s.bases.red.spawnCooldown - 1);
    s.bases.blue.spawnCooldown = Math.max(0, s.bases.blue.spawnCooldown - 1);
    for (const node of s.resourceNodes) node.spawnCooldown = Math.max(0, node.spawnCooldown - 1);
    for (const u of s.units) u.moving = false;
    const startPos = new Map(s.units.map((u) => [u.id, [u.x, u.y] as const]));

    const red = commands.red ?? {}, blue = commands.blue ?? {};
    this.collectLogs('red', red); this.collectLogs('blue', blue);
    // Spawns alternate between teams so neither side gets systematic priority.
    const rs = Array.isArray(red.spawns) ? red.spawns.slice(0, 64) : [];
    const bs = Array.isArray(blue.spawns) ? blue.spawns.slice(0, 64) : [];
    for (let i = 0; i < Math.max(rs.length, bs.length); i++) {
      if (rs[i]) this.spawn('red', rs[i].nodeId, rs[i].unitType);
      if (bs[i]) this.spawn('blue', bs[i].nodeId, bs[i].unitType);
    }
    const ra = this.dedupe('red', Array.isArray(red.actions) ? red.actions.slice(0, 600) : []);
    const ba = this.dedupe('blue', Array.isArray(blue.actions) ? blue.actions.slice(0, 600) : []);
    // Movement first for both teams, then simultaneous fire, so command order does not decide fights.
    for (const a of [...ra, ...ba]) this.move(a);
    // Shells and missiles in flight advance after movement (so dodging works), before this tick's new shots.
    this.advanceProjectiles();
    const shooters = new Set(s.units.filter((u) => u.hp > 0).map((u) => u.id));
    // Fire is simultaneous: units alive at the start of the fire phase can shoot and be shot this tick.
    this.combatAlive = shooters;
    for (let i = 0; i < Math.max(ra.length, ba.length); i++) {
      for (const a of [ra[i], ba[i]]) {
        if (!a?.fire) continue;
        const unit = this.findUnit(a.unitId);
        if (unit && shooters.has(unit.id) && unit.attackCooldown <= 0) this.fire(unit, a.fire);
      }
    }
    this.combatAlive = null;
    this.resolveCaptures();
    this.collectResources();
    this.resolveStrategic();
    this.resolveCooldowns();
    this.resolveCollisions();
    s.units = s.units.filter((u) => u.hp > 0);
    for (const u of s.units) {
      const start = startPos.get(u.id);
      u.vx = start ? u.x - start[0] : 0; u.vy = start ? u.y - start[1] : 0;
    }
    s.tick++;
    this.checkResult();
    return this.result();
  }

  getScriptState(team: Team) { return this.fog.buildScriptState(this.state, team); }

  registerScriptTiming(team: Team, elapsedMs: number, fatalError = false): MatchResult {
    const tracker = this.state.timeout[team];
    if (elapsedMs > 25 || fatalError) { tracker.total++; tracker.consecutive++; tracker.warnings++; }
    else tracker.consecutive = 0;
    if (this.state.finished) return this.result();
    if (fatalError) { this.finish(otherTeam(team), team, 'script-error'); }
    else if (tracker.total >= 80 || tracker.consecutive >= 15) this.finish(otherTeam(team), team, 'timeout');
    return this.result();
  }

  private collectLogs(team: Team, commands: ScriptCommands) {
    if (Array.isArray(commands.logs)) for (const log of commands.logs.slice(0, 5)) this.logs.push(`[${team}] ${String(log).slice(0, 300)}`);
    if (this.logs.length > 500) this.logs.splice(0, this.logs.length - 500);
  }

  /** Keeps only the first action per own, alive unit (scripts may emit duplicates). */
  private dedupe(team: Team, actions: ActionCommand[]): ActionCommand[] {
    const seen = new Set<string>(); const out: ActionCommand[] = [];
    for (const a of actions) {
      if (!a || typeof a.unitId !== 'string' || seen.has(a.unitId)) continue;
      const unit = this.findUnit(a.unitId);
      if (!unit || unit.team !== team || unit.hp <= 0) continue;
      seen.add(a.unitId); out.push(a);
    }
    return out;
  }

  private combatAlive: Set<string> | null = null;
  private targetable(u: UnitState) { return u.hp > 0 || (this.combatAlive?.has(u.id) ?? false); }

  private findUnit(id: string) { return this.state.units.find((u) => u.id === id); }

  private spawn(team: Team, nodeId: string, type: UnitType): UnitState | null {
    const cfg = typeof type === 'string' && Object.prototype.hasOwnProperty.call(UNIT_CONFIGS, type) ? UNIT_CONFIGS[type] : undefined;
    if (!cfg || this.state.resources[team] < cfg.cost || this.state.units.filter((u) => u.team === team && u.hp > 0).length >= MAX_UNITS) return null;
    const base = this.state.bases[team];
    const node: { x: number; y: number; spawnCooldown: number } | null = nodeId === base.id ? base : this.state.resourceNodes.find((n) => n.id === nodeId && n.owner === team) ?? null;
    if (!node || node.spawnCooldown > 0) return null;
    if (node !== base && enemyNearNode(this.state, node.x, node.y, otherTeam(team))) return null;
    const enemyBase = this.state.bases[otherTeam(team)];
    const heading = angleTo(node.x, node.y, enemyBase.x, enemyBase.y);
    const p = findSpawnPoint(this.state.terrain, this.state.units, node.x, node.y, heading, cfg.radius, [this.state.bases.red, this.state.bases.blue]);
    if (!p) return null;
    this.state.resources[team] -= cfg.cost;
    node.spawnCooldown = node === base ? SPAWN_COOLDOWN_TICKS : NODE_SPAWN_COOLDOWN_TICKS;
    const unit = makeUnit(`${team}-u-${++this.unitSequence}`, team, type, p.x, p.y, heading);
    this.state.units.push(unit); return unit;
  }

  /**
   * Moves a unit with terrain speed and smooth obstacle handling:
   * direct step → small deflections (±30°/±55°) → axis-aligned slide → wall-following tangent.
   * Wall-following is remembered for a few ticks so units walk around ridges instead of oscillating
   * in front of them when the goal lies straight behind the obstacle.
   */
  private move(action: ActionCommand) {
    const unit = this.findUnit(action.unitId);
    if (!unit || !action.move) return;
    const dx = Number(action.move.dx), dy = Number(action.move.dy);
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return;
    const len = Math.hypot(dx, dy);
    const terrainHere = TERRAIN_CONFIGS[getTerrainAt(this.state.terrain, unit.x, unit.y)];
    // Never overshoot a short move order (lets scripts park precisely).
    const speed = Math.min(len, UNIT_CONFIGS[unit.type].speed * terrainHere.speedMultiplier);
    const ux = dx / len, uy = dy / len;
    const attempt = (vx: number, vy: number, scale: number) => {
      const nx = Math.max(0.5, Math.min(MAP_SIZE - 0.5, unit.x + vx * speed * scale));
      const ny = Math.max(0.5, Math.min(MAP_SIZE - 0.5, unit.y + vy * speed * scale));
      if ((nx === unit.x && ny === unit.y) || !isPassable(this.state.terrain, nx, ny, UNIT_RADIUS)) return 'terrain';
      if (this.bodyBlocked(unit, nx, ny)) return 'body';
      unit.facing = Math.atan2(ny - unit.y, nx - unit.x);
      unit.x = nx; unit.y = ny; unit.moving = true;
      return 'ok';
    };
    // A tank never pushes into another tank or an HQ: if a body is in the way it closes in to contact
    // (shorter steps) and otherwise the deflection / slide fallbacks below steer it around.
    const tryStep = (vx: number, vy: number, scale = 1) => {
      const r = attempt(vx, vy, scale);
      if (r === 'ok') return true;
      if (r === 'body') for (const f of [0.5, 0.25]) if (attempt(vx, vy, scale * f) === 'ok') return true;
      return false;
    };
    const rotate = (vx: number, vy: number, a: number): [number, number] => [vx * Math.cos(a) - vy * Math.sin(a), vx * Math.sin(a) + vy * Math.cos(a)];
    const follow = this.wallFollow.get(unit.id);
    if (tryStep(ux, uy)) {
      // Only leave wall-follow mode once the direct heading is clear for a couple of ticks.
      if (follow && --follow.clear <= 0) this.wallFollow.delete(unit.id);
      return;
    }
    let side = this.slideSide.get(unit.id) ?? 0;
    const sides = side === 0 ? [1, -1] : [side, -side];
    // 1) Continue an active wall-follow along the remembered tangent (bending around corners).
    if (follow && follow.ttl > 0 && follow.tx * ux + follow.ty * uy > -0.85) {
      // Hug the wall: first bend back toward the goal (wraps around corners), then straight, then away.
      for (const deg of [-30, 0, 30, 60]) {
        const [vx, vy] = rotate(follow.tx, follow.ty, follow.side * deg * Math.PI / 180);
        if (tryStep(vx, vy)) { follow.ttl--; follow.tx = vx; follow.ty = vy; follow.clear = 2; return; }
      }
      this.wallFollow.delete(unit.id);
    }
    // 2) Small deflections that still make good progress.
    for (const deg of [30, 55]) for (const sd of sides) {
      const [vx, vy] = rotate(ux, uy, sd * deg * Math.PI / 180);
      if (tryStep(vx, vy)) { this.slideSide.set(unit.id, sd); return; }
    }
    // 3) Axis-aligned slide along the wall (only on an axis that carries real progress).
    const ax = Math.abs(ux), ay = Math.abs(uy);
    const axes: Array<[number, number, number]> = ax >= ay ? [[Math.sign(ux), 0, ax], [0, Math.sign(uy), ay]] : [[0, Math.sign(uy), ay], [Math.sign(ux), 0, ax]];
    for (const [vx, vy, mag] of axes) if (mag >= 0.3 && tryStep(vx, vy, Math.max(0.6, mag))) return;
    // 4) Tangent slide (75°..160°, backing out of concave corners) with a consistent side; remember it as a wall-follow.
    for (const sd of sides) for (const deg of [75, 90, 110, 135, 160]) {
      const [vx, vy] = rotate(ux, uy, sd * deg * Math.PI / 180);
      if (tryStep(vx, vy)) {
        this.slideSide.set(unit.id, sd);
        this.wallFollow.set(unit.id, { tx: vx, ty: vy, side: sd, ttl: Math.ceil(16 / Math.max(0.2, speed)), clear: 2 });
        return;
      }
    }
    // Completely boxed in this tick: flip the preferred side for the next attempt.
    side = side === 0 ? 1 : side; this.slideSide.set(unit.id, -side);
  }

  private nextAttackId() { return `atk-${this.state.tick}-${++this.attackSequence}`; }

  private recordAttack(ev: Omit<AttackEvent, 'id' | 'tick' | 'travelTicks'> & { travelTicks?: number }): AttackEvent {
    const distance = Math.hypot(ev.toX - ev.fromX, ev.toY - ev.fromY);
    const event: AttackEvent = { id: this.nextAttackId(), tick: this.state.tick, travelTicks: ev.travelTicks ?? travelTicksFor(ev.weapon, distance), ...ev };
    this.state.recentAttacks.push(event);
    return event;
  }

  /** True when moving `unit` to (nx, ny) would overlap another living tank or an HQ footprint (moving apart is allowed). */
  private bodyBlocked(unit: UnitState, nx: number, ny: number): boolean {
    const r = UNIT_CONFIGS[unit.type].radius;
    for (const b of [this.state.bases.red, this.state.bases.blue]) {
      const min = BASE_COLLISION_RADIUS + r;
      const dNew = Math.hypot(nx - b.x, ny - b.y);
      if (dNew < min && dNew <= Math.hypot(unit.x - b.x, unit.y - b.y)) return true;
    }
    for (const o of this.state.units) {
      if (o === unit || o.hp <= 0) continue;
      const min = r + UNIT_CONFIGS[o.type].radius;
      const dx = nx - o.x, dy = ny - o.y;
      if (dx >= min || dx <= -min || dy >= min || dy <= -min) continue;
      const d2 = dx * dx + dy * dy;
      if (d2 < min * min && d2 <= (unit.x - o.x) ** 2 + (unit.y - o.y) ** 2) return true;
    }
    return false;
  }

  private damageBy(src: { team: Team; unitType: UnitType; attackerId: string }, target: UnitState, raw: number): number {
    const dmg = Math.max(1, Math.round(raw * MATCHUPS[src.unitType][target.type] * TERRAIN_CONFIGS[getTerrainAt(this.state.terrain, target.x, target.y)].damageTakenMultiplier));
    const wasAlive = target.hp > 0;
    if (wasAlive) this.state.stats[src.team].unitDamage += Math.min(dmg, target.hp);
    target.hp -= dmg;
    if (wasAlive && target.hp <= 0) {
      const attacker = this.findUnit(src.attackerId);
      if (attacker) attacker.kills++;
      this.state.stats[src.team].kills++;
      this.state.score[src.team === 'red' ? 'redKillsCost' : 'blueKillsCost'] += UNIT_CONFIGS[target.type].cost;
    }
    return dmg;
  }

  private damageBase(team: Team, dmg: number): number {
    const base = this.state.bases[otherTeam(team)];
    const applied = Math.min(base.hp, dmg);
    base.hp = Math.max(0, base.hp - dmg);
    this.state.stats[team].hqDamage += applied;
    return applied;
  }

  /**
   * Fires a weapon. Lasers are instant 3D rays (blocked by cover, impossible to dodge). Shells and missiles
   * become real projectiles that fly over the next ticks (see advanceProjectiles).
   */
  private fire(attacker: UnitState, fire: FireCommand) {
    const s = this.state;
    const cfg = UNIT_CONFIGS[attacker.type];
    const enemyTeam = otherTeam(attacker.team);
    const enemyBase = s.bases[enemyTeam];
    const here = TERRAIN_CONFIGS[getTerrainAt(s.terrain, attacker.x, attacker.y)];
    const maxRange = cfg.maxRange + here.rangeBonus;
    let target: UnitState | undefined;
    let hitBase = false;
    let tx: number | undefined, ty: number | undefined;
    if (fire.targetId === enemyBase.id) { hitBase = true; tx = enemyBase.x; ty = enemyBase.y; }
    else if (fire.targetId) {
      target = s.units.find((u) => u.id === fire.targetId && u.team === enemyTeam && this.targetable(u));
      if (!target || !canTeamSeeUnit(s, attacker.team, target, this.combatAlive)) return;
      tx = target.x; ty = target.y;
    } else if (Number.isFinite(fire.x) && Number.isFinite(fire.y)) { tx = Number(fire.x); ty = Number(fire.y); }
    if (tx == null || ty == null) return;
    const distance = Math.hypot(tx - attacker.x, ty - attacker.y);
    const reach = hitBase ? maxRange + BASE_HIT_RADIUS : maxRange;
    if (distance < cfg.minRange || distance > reach) return;

    attacker.attackCooldown = cfg.attackCooldown;
    attacker.lastFiredTick = s.tick;
    attacker.turretAngle = angleTo(attacker.x, attacker.y, tx, ty);
    s.stats[attacker.team].shots[cfg.weapon]++;
    const raw = cfg.attack * here.attackMultiplier;
    const from = { x: attacker.x, y: attacker.y, z: muzzleZ(s.terrain, attacker.x, attacker.y) };
    const toZ = hitBase ? elevationAt(s.terrain, tx, ty) + 1 : muzzleZ(s.terrain, tx, ty);
    const src = { team: attacker.team, unitType: attacker.type, attackerId: attacker.id };

    if (cfg.weapon === 'laser') {
      const trace = traceLaser3D(s.terrain, from, { x: tx, y: ty, z: toZ });
      let damage = 0, killed = false, targetId: string | undefined = target?.id ?? (hitBase ? enemyBase.id : undefined), missed = false;
      if (!trace.blocked) {
        if (!target && !hitBase) {
          // Ground fire: snap to a visible enemy at the aim point, or the enemy HQ footprint.
          let best = Infinity;
          for (const u of s.units) if (u.team === enemyTeam && this.targetable(u)) {
            const d = Math.hypot(u.x - tx, u.y - ty);
            if (d <= UNIT_CONFIGS[u.type].radius + 0.35 && d < best && canTeamSeeUnit(s, attacker.team, u, this.combatAlive)) { best = d; target = u; }
          }
          if (!target && Math.hypot(enemyBase.x - tx, enemyBase.y - ty) <= BASE_COLLISION_RADIUS) hitBase = true;
          targetId = target?.id ?? (hitBase ? enemyBase.id : undefined);
        }
        if (target) { damage = this.damageBy(src, target, raw); killed = target.hp <= 0; }
        else if (hitBase) { damage = this.damageBase(attacker.team, Math.max(1, Math.round(raw * HQ_DAMAGE_MULTIPLIER[attacker.type]))); killed = enemyBase.hp <= 0; }
        else missed = true;
      }
      this.recordAttack({
        attackerId: attacker.id, team: attacker.team, unitType: attacker.type, weapon: 'laser', fromX: from.x, fromY: from.y, fromZ: from.z,
        toX: trace.x, toY: trace.y, toZ: trace.z, targetId, damage, killed, travelTicks: 1,
        ...(trace.blocked ? { blocked: true } : {}), ...(missed ? { missed: true } : {})
      });
      return;
    }

    const shell = cfg.weapon === 'shell';
    const highArc = shell && fire.highArc === true;
    const speed = highArc ? SHELL_HIGH_ARC_SPEED : cfg.projectileSpeed;
    const flightTicks = Math.max(1, Math.ceil(distance / speed));
    const projectile: ProjectileState = {
      id: `prj-${s.tick}-${++this.projectileSequence}`, team: attacker.team, attackerId: attacker.id, unitType: attacker.type,
      weapon: shell ? 'shell' : 'missile', fromX: from.x, fromY: from.y, fromZ: from.z, x: from.x, y: from.y, z: from.z,
      toX: tx, toY: ty, toZ, arcHeight: shell ? shellArcHeight(distance, highArc, from.z, toZ) : missileArcHeight(distance),
      launchTick: s.tick, flightTicks, ticksLeft: flightTicks, targetId: target?.id ?? (hitBase ? enemyBase.id : undefined),
      locked: shell || hitBase || !target || flightTicks <= MISSILE_LOCK_TICKS, highArc,
      damage: raw, hitRadius: cfg.hitRadius, splashRadius: cfg.splashRadius, splashRatio: cfg.splashRatio
    };
    s.projectiles.push(projectile);
  }

  /**
   * Integrates every projectile one tick along its 3D parabola. Each tick's path is sampled every TRACE_STEP
   * tiles: cover (z <= coverHeight) stops it harmlessly, an enemy tank / HQ body at low enough height is hit
   * directly, otherwise it lands on its aim point (shells miss, missiles splash). Missiles steer toward their
   * target during cruise and lock the ground point for the last MISSILE_LOCK_TICKS ticks.
   */
  private advanceProjectiles() {
    const s = this.state;
    const keep: ProjectileState[] = [];
    for (const p of s.projectiles) {
      if (!p.locked && p.targetId) {
        const t = s.units.find((u) => u.id === p.targetId && u.hp > 0);
        if (t) {
          const dx = t.x - p.toX, dy = t.y - p.toY, d = Math.hypot(dx, dy);
          const k = d > MISSILE_GUIDANCE_PER_TICK ? MISSILE_GUIDANCE_PER_TICK / d : 1;
          p.toX += dx * k; p.toY += dy * k; p.toZ = muzzleZ(s.terrain, p.toX, p.toY);
        }
      }
      const p0 = (p.flightTicks - p.ticksLeft) / p.flightTicks;
      const remaining = Math.hypot(p.toX - p.x, p.toY - p.y);
      const stepLen = remaining / Math.max(1, p.ticksLeft);
      const dirX = remaining > 0 ? (p.toX - p.x) / remaining : 0, dirY = remaining > 0 ? (p.toY - p.y) / remaining : 0;
      p.ticksLeft--;
      const p1 = (p.flightTicks - p.ticksLeft) / p.flightTicks;
      const n = Math.max(1, Math.ceil(stepLen / TRACE_STEP));
      const enemyTeam = otherTeam(p.team), enemyBase = s.bases[enemyTeam];
      const baseTop = elevationAt(s.terrain, enemyBase.x, enemyBase.y) + BASE_TOP_HEIGHT;
      const from = { x: p.fromX, y: p.fromY }, aim = { x: p.toX, y: p.toY };
      const zAt = (f: number) => arcZ(p.fromZ, p.toZ, p.arcHeight, p0 + (p1 - p0) * f);
      // Exact cover contact along this tick's path; bodies can only be hit before it.
      const contact = firstCoverContact(s.terrain, p.x, p.y, p.x + dirX * stepLen, p.y + dirY * stepLen, zAt, [from, aim]);
      const limit = contact ?? 1;
      let done = false;
      for (let i = 1; i <= n + 1 && !done; i++) {
        const f = Math.min(i / n, limit);
        const x = p.x + dirX * stepLen * f, y = p.y + dirY * stepLen * f;
        const z = zAt(f);
        let hit: UnitState | undefined, best = Infinity;
        for (const u of s.units) {
          if (u.team !== enemyTeam || u.hp <= 0) continue;
          const d = Math.hypot(u.x - x, u.y - y);
          if (d > UNIT_CONFIGS[u.type].radius + p.hitRadius || d >= best) continue;
          const ground = elevationAt(s.terrain, u.x, u.y);
          // A body behind cover is never hit "early": the sample must see the target's centre.
          if (z <= ground + UNIT_TOP_HEIGHT && z >= ground - 0.3 && this.clearLine(x, y, z, u.x, u.y)) { best = d; hit = u; }
        }
        if (hit) { this.detonate(p, x, y, z, 'hit', hit); done = true; break; }
        if (Math.hypot(enemyBase.x - x, enemyBase.y - y) <= BASE_COLLISION_RADIUS + p.hitRadius && z <= baseTop && this.clearLine(x, y, z, enemyBase.x, enemyBase.y)) { this.detonate(p, x, y, z, 'base'); done = true; break; }
        if (contact !== null && f >= contact) { this.detonate(p, x, y, z, 'blocked'); done = true; break; }
        if (f >= 1) break;
      }
      if (done) continue;
      p.x += dirX * stepLen; p.y += dirY * stepLen; p.z = arcZ(p.fromZ, p.toZ, p.arcHeight, p1);
      if (p.ticksLeft <= 0) { this.detonate(p, p.toX, p.toY, p.toZ, 'ground'); continue; }
      if (!p.locked && p.ticksLeft <= MISSILE_LOCK_TICKS) p.locked = true;
      keep.push(p);
    }
    s.projectiles = keep;
  }

  /** Line of sight from a point (x, y, z) to a body centre at muzzle height: false when cover is in between. */
  private clearLine(x: number, y: number, z: number, tx: number, ty: number): boolean {
    return !traceLaser3D(this.state.terrain, { x, y, z }, { x: tx, y: ty, z: elevationAt(this.state.terrain, tx, ty) + MUZZLE_HEIGHT }, false).blocked;
  }

  private detonate(p: ProjectileState, x: number, y: number, z: number, kind: 'blocked' | 'hit' | 'base' | 'ground', direct?: UnitState) {
    const s = this.state;
    const src = { team: p.team, unitType: p.unitType, attackerId: p.attackerId };
    const enemyTeam = otherTeam(p.team), enemyBase = s.bases[enemyTeam];
    let damage = 0, killed = false, targetId: string | undefined;
    if (kind !== 'blocked') {
      if (p.weapon === 'shell') {
        if (kind === 'hit' && direct) { damage = this.damageBy(src, direct, p.damage); killed = direct.hp <= 0; targetId = direct.id; }
        else if (kind === 'base') { damage = this.damageBase(p.team, Math.max(1, Math.round(p.damage * HQ_DAMAGE_MULTIPLIER[p.unitType]))); killed = enemyBase.hp <= 0; targetId = enemyBase.id; }
      } else {
        // Missile: full damage to the directly hit body, splash to everything else in the blast. Every victim
        // (and the HQ) needs line of sight from just above the blast point: mountains / ridges absorb the splash.
        const sz = z + SPLASH_ORIGIN_LIFT;
        if (!direct && kind !== 'base') {
          let best = Infinity;
          for (const u of s.units) if (u.team === enemyTeam && u.hp > 0) {
            const d = Math.hypot(u.x - x, u.y - y);
            if (d <= UNIT_CONFIGS[u.type].radius + p.hitRadius && d < best && this.clearLine(x, y, sz, u.x, u.y)) { best = d; direct = u; }
          }
        }
        if (direct) { damage += this.damageBy(src, direct, p.damage); killed = direct.hp <= 0; targetId = direct.id; }
        for (const u of s.units) if (u !== direct && u.team === enemyTeam && u.hp > 0 && Math.hypot(u.x - x, u.y - y) <= p.splashRadius + UNIT_CONFIGS[u.type].radius && this.clearLine(x, y, sz, u.x, u.y)) {
          damage += this.damageBy(src, u, p.damage * p.splashRatio);
          if (!targetId) targetId = u.id;
        }
        const db = Math.hypot(enemyBase.x - x, enemyBase.y - y);
        const hqMul = HQ_DAMAGE_MULTIPLIER[p.unitType];
        if (kind === 'base' || db <= BASE_COLLISION_RADIUS + p.hitRadius) { damage += this.damageBase(p.team, Math.max(1, Math.round(p.damage * hqMul))); targetId ??= enemyBase.id; killed ||= enemyBase.hp <= 0; }
        else if (db <= BASE_COLLISION_RADIUS + p.splashRadius && this.clearLine(x, y, sz, enemyBase.x, enemyBase.y)) { damage += this.damageBase(p.team, Math.max(1, Math.round(p.damage * p.splashRatio * hqMul))); targetId ??= enemyBase.id; killed ||= enemyBase.hp <= 0; }
      }
    }
    const missed = kind !== 'blocked' && damage === 0;
    this.recordAttack({
      attackerId: p.attackerId, team: p.team, unitType: p.unitType, weapon: p.weapon, fromX: p.fromX, fromY: p.fromY, fromZ: p.fromZ,
      toX: x, toY: y, toZ: z, targetId: targetId ?? p.targetId, damage, killed, travelTicks: p.flightTicks,
      ...(kind === 'blocked' ? { blocked: true } : {}), ...(missed ? { missed: true } : {})
    });
  }

  /**
   * Strategic suppression: a clear control-value lead charges a meter; at the threshold a missile strike hits
   * the enemy HQ. Charge starts after the opening, scales with the lead and accelerates in pressure / overtime,
   * so it breaks turtles and late stalemates without replacing tank assaults (see STRATEGIC_RULES).
   */
  private resolveStrategic() {
    const s = this.state;
    for (const team of ['red', 'blue'] as Team[]) {
      const rate = strategicChargeRate(s, team);
      if (rate <= 0) continue;
      const st = s.strategic[team];
      st.charge += rate;
      if (st.charge < STRATEGIC_CHARGE_THRESHOLD) continue;
      st.charge -= STRATEGIC_CHARGE_THRESHOLD;
      const enemy = s.bases[otherTeam(team)];
      const origin: { x: number; y: number } = s.resourceNodes
        .filter((n) => n.owner === team)
        .sort((a, b) => b.strategicValue - a.strategicValue || a.id.localeCompare(b.id))[0] ?? s.bases[team];
      const lead = Math.max(0, controlValue(s, team) - controlValue(s, otherTeam(team)));
      const damage = Math.round(STRATEGIC_RULES.baseDamage + STRATEGIC_RULES.damagePerLead * lead + (s.phase === 'overtime' ? STRATEGIC_RULES.overtimeBonusDamage : 0));
      const applied = Math.min(enemy.hp, damage);
      enemy.hp = Math.max(0, enemy.hp - damage);
      st.strikes++; st.damageDealt += applied;
      this.recordAttack({
        attackerId: `strategic-${team}`, team, unitType: 'heavy', weapon: 'missile', fromX: origin.x, fromY: origin.y,
        toX: enemy.x, toY: enemy.y, targetId: enemy.id, damage, killed: enemy.hp <= 0, strategic: true
      });
    }
  }

  private resolveCooldowns() { for (const unit of this.state.units) unit.attackCooldown = Math.max(0, unit.attackCooldown - 1); }

  /**
   * Iterative rigid-body separation: tanks keep at least rA + rB between centres and stay outside HQ footprints.
   * Movement and spawning never create overlaps; this pass repairs anything left over (e.g. hand-built states).
   * When one body is pinned against terrain, the remaining separation goes to the other body.
   */
  private resolveCollisions() {
    const units = this.state.units.filter((u) => u.hp > 0);
    const bases = [this.state.bases.red, this.state.bases.blue];
    for (let iter = 0; iter < COLLISION_ITERATIONS; iter++) {
      let worst = 0;
      for (let i = 0; i < units.length; i++) for (let j = i + 1; j < units.length; j++) {
        const a = units[i], b = units[j];
        const minD = UNIT_CONFIGS[a.type].radius + UNIT_CONFIGS[b.type].radius;
        const dx = a.x - b.x, dy = a.y - b.y;
        if (dx >= minD || dx <= -minD || dy >= minD || dy <= -minD) continue;
        let d = Math.hypot(dx, dy);
        if (d >= minD) continue;
        let nx: number, ny: number;
        if (d < 1e-9) { const ang = ((i * 37 + j * 91) % 360) * Math.PI / 180; nx = Math.cos(ang); ny = Math.sin(ang); d = 0; } else { nx = dx / d; ny = dy / d; }
        const overlap = minD - d;
        worst = Math.max(worst, overlap);
        const movedA = this.nudge(a, nx * overlap / 2, ny * overlap / 2);
        let rest = overlap - movedA;
        rest -= this.nudge(b, -nx * rest, -ny * rest);
        if (rest > 1e-6) this.nudge(a, nx * rest, ny * rest);
      }
      for (const u of units) for (const base of bases) {
        const minD = BASE_COLLISION_RADIUS + UNIT_CONFIGS[u.type].radius;
        const dx = u.x - base.x, dy = u.y - base.y, d = Math.hypot(dx, dy);
        if (d >= minD) continue;
        worst = Math.max(worst, minD - d);
        const nx = d < 1e-9 ? 1 : dx / d, ny = d < 1e-9 ? 0 : dy / d;
        const moved = this.nudge(u, nx * (minD - d), ny * (minD - d));
        if (moved < minD - d - 1e-6) {
          // Pinned against terrain: slide tangentially around the HQ instead.
          this.nudge(u, -ny * (minD - d), nx * (minD - d));
        }
      }
      if (worst < COLLISION_EPSILON) break;
    }
  }
  /** Moves a unit by (dx, dy) where terrain allows (falling back to single axes); returns the distance moved along (dx, dy). */
  private nudge(u: UnitState, dx: number, dy: number): number {
    const len = Math.hypot(dx, dy);
    if (len < 1e-12) return 0;
    const ox = u.x, oy = u.y;
    const x = Math.max(0.5, Math.min(MAP_SIZE - 0.5, u.x + dx)), y = Math.max(0.5, Math.min(MAP_SIZE - 0.5, u.y + dy));
    if (isPassable(this.state.terrain, x, y, UNIT_RADIUS)) { u.x = x; u.y = y; }
    else if (isPassable(this.state.terrain, x, u.y, UNIT_RADIUS)) u.x = x;
    else if (isPassable(this.state.terrain, u.x, y, UNIT_RADIUS)) u.y = y;
    return Math.max(0, ((u.x - ox) * dx + (u.y - oy) * dy) / len);
  }

  private resolveCaptures() {
    for (const node of this.state.resourceNodes) {
      let red = 0, blue = 0;
      for (const u of this.state.units) if (u.hp > 0 && (u.x - node.x) ** 2 + (u.y - node.y) ** 2 <= 25) {
        const w = CAPTURE_WEIGHT[u.type];
        if (u.team === 'red') red += w; else blue += w;
      }
      if ((red > 0) === (blue > 0)) continue;
      const team: Team = red ? 'red' : 'blue';
      const rate = Math.min(MAX_CAPTURE_RATE, 0.5 + Math.max(red, blue) * 0.5);
      captureStep(node, team, rate);
    }
  }

  private collectResources() {
    const base = BASE_INCOME_PER_SEC / TICKS_PER_SECOND;
    this.state.resources.red += base; this.state.resources.blue += base;
    for (const node of this.state.resourceNodes) if (node.owner !== 'neutral') this.state.resources[node.owner] += node.incomePerSec / TICKS_PER_SECOND;
  }

  /**
   * Ordered tie-break metrics for a team (higher is better). Used for simultaneous HQ destruction and the time limit.
   * When every metric is equal (e.g. a perfectly mirrored match) the result is a genuine draw.
   */
  tiebreakMetrics(team: Team): number[] {
    const s = this.state;
    const army = s.units.filter((u) => u.team === team && u.hp > 0).reduce((sum, u) => sum + UNIT_CONFIGS[u.type].cost, 0);
    const nodes = s.resourceNodes.filter((n) => n.owner === team).length;
    const kills = team === 'red' ? s.score.redKillsCost : s.score.blueKillsCost;
    const st = s.stats[team];
    const damage = Math.round(st.unitDamage + st.hqDamage + s.strategic[team].damageDealt);
    return [battleScore(s, team), Math.round(s.bases[team].hp), nodes, kills, damage, army];
  }

  private decide(reason: EndReason) {
    const r = this.tiebreakMetrics('red'), b = this.tiebreakMetrics('blue');
    for (let i = 0; i < r.length; i++) if (r[i] !== b[i]) { this.finish(r[i] > b[i] ? 'red' : 'blue', r[i] > b[i] ? 'blue' : 'red', reason); return; }
    this.finish(null, null, reason);
  }

  private checkResult() {
    const s = this.state;
    if (s.bases.red.hp <= 0 && s.bases.blue.hp <= 0) this.decide('hq-destroyed');
    else if (s.bases.red.hp <= 0) this.finish('blue', 'red', 'hq-destroyed');
    else if (s.bases.blue.hp <= 0) this.finish('red', 'blue', 'hq-destroyed');
    else if (s.tick >= s.maxTicks) this.decide('time-limit');
  }
  private finish(winner: Team | null, loser: Team | null, reason: EndReason) {
    this.state.winner = winner; this.state.loser = loser; this.state.endReason = reason;
    this.state.finished = true; this.state.draw = winner === null;
  }
  private result(): MatchResult {
    const s = this.state;
    return { winner: s.winner, loser: s.loser, reason: s.endReason, tick: s.tick, finished: s.finished, draw: s.draw };
  }
  getLogs() { return [...this.logs]; }
}

function captureStep(node: ResourceNode, team: Team, rate: number) {
  if (node.owner === team) { node.captureProgress = team === 'red' ? Math.min(100, node.captureProgress + rate) : Math.max(-100, node.captureProgress - rate); return; }
  node.captureProgress += team === 'red' ? rate : -rate;
  if (node.owner === 'red' && node.captureProgress <= 0) node.owner = 'neutral';
  if (node.owner === 'blue' && node.captureProgress >= 0) node.owner = 'neutral';
  if (node.owner === 'neutral' && node.captureProgress >= 50) { node.owner = 'red'; node.captureProgress = 100; }
  if (node.owner === 'neutral' && node.captureProgress <= -50) { node.owner = 'blue'; node.captureProgress = -100; }
}
