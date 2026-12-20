/**
 * Scripts bundled with the engine are plain JavaScript strings. They run in the
 * untrusted script worker, so state that should survive a tick lives in a closure.
 *
 * All official AIs (the three bundled scripts and the 10-level server ladder) are generated from one
 * configurable core so they share the same, battle-tested behaviour:
 * - fire targets are only ever picked from the *currently visible* enemies / enemy HQ (no ghost targets);
 * - remembered enemies expire after a TTL and are dropped as soon as friendly vision covers their last
 *   position without seeing them, so the army never chases dead or stale coordinates;
 * - early capturers fan out to grab nodes, every other unit stages at the forward rally point and is
 *   released in rolling waves that march down real lanes to the mirrored enemy HQ position — they do not
 *   wait for the enemy HQ to be revealed, and they never idle at the unit cap.
 */
import type { ScriptCommands, ScriptState, UnitType } from './types.js';

export type OfficialLane = 'west' | 'center' | 'east';

export interface OfficialAiConfig {
  /** Short label written to the script log. */
  label: string;
  /** Skill level 1..10 (affects reaction details only; the config below carries the real behaviour). */
  level: number;
  /** Units that are released together as one assault wave. */
  waveSize: number;
  /** Units reserved for capturing / re-capturing resource nodes. */
  capturers: number;
  /** Lanes used by assault waves (red-frame names, mirrored automatically for blue). */
  lanes: OfficialLane[];
  /** rotate: each wave takes the next lane; split: every wave spreads its units over all lanes. */
  laneMode: 'rotate' | 'split';
  /** Spawn pattern, cycled. */
  mix: UnitType[];
  /** Spawn attempts happen every N ticks. */
  spawnInterval: number;
  maxSpawnsPerTick: number;
  /** Spread fire by expected damage and avoid overkill. */
  focusFire: boolean;
  /** Skip direct-fire targets behind known mountains. */
  lineOfSight: boolean;
  /** Heavy units back off when an enemy is inside their minimum range. */
  kite: boolean;
  /** Heavy units shoot the enemy HQ before nearby units when both are in range. */
  siegeFirst: boolean;
  /** With at least this many units every staged unit attacks immediately. */
  allInUnits: number;
  /** A partial wave (>= half of waveSize) is released after waiting this many ticks. */
  stagingPatience: number;
  /** Extra chase radius on top of the weapon range. */
  chaseRadius: number;
  /** Resources kept unspent unless the HQ is threatened (difficulty handicap for low ladder levels). */
  reserve: number;
  /** Side-step incoming shells / missiles whose impact point threatens the unit. */
  dodge: boolean;
  /** Shell lead prediction (0 = aim at the current position, 1 = full velocity × flight time). */
  leadAim: number;
  /** Lob shells (highArc) over cover when the flat trajectory is blocked. */
  lobOverCover: boolean;
}

const OFFICIAL_CORE = String.raw`
// Red-frame map knowledge (blue mirrors through the centre). Lanes follow the armored roads.
const RED_LANES = {
  center: [[28, 120], [58, 92], [75, 75], [92, 58], [122, 30], [138, 12]],
  west: [[28, 120], [18, 96], [18, 60], [32, 34], [60, 22], [90, 18], [138, 12]],
  east: [[28, 120], [60, 132], [90, 128], [118, 116], [132, 90], [132, 54], [138, 12]]
};
const RED_NODES = [[28, 120], [60, 132], [58, 92], [32, 34], [75, 75], [118, 116], [92, 58], [90, 18], [122, 30]];
const ENEMY_TTL = 25;
const memory = {
  ready: false, flip: false, lanes: null, nodes: null, enemyPoint: null,
  terrain: Object.create(null), owners: Object.create(null), enemies: Object.create(null), units: Object.create(null),
  waveSeq: 0, spawnSeq: 0
};
const tileKey = (x, y) => Math.floor(x) + ',' + Math.floor(y);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const terrainScore = (t) => t === 2 ? 4 : t === 5 ? 2 : t === 3 ? 1 : t === 4 ? -4 : t === 1 ? -100 : 0;
const init = (state) => {
  memory.flip = state.myBase.x > state.mapSize / 2;
  const tr = (p) => memory.flip ? { x: state.mapSize - p[0], y: state.mapSize - p[1] } : { x: p[0], y: p[1] };
  memory.lanes = {};
  for (const name of Object.keys(RED_LANES)) memory.lanes[name] = RED_LANES[name].map(tr);
  memory.nodes = RED_NODES.map(tr);
  memory.enemyPoint = { x: state.mapSize - state.myBase.x, y: state.mapSize - state.myBase.y };
  memory.ready = true;
};
// Where the enemy HQ is: the real one when visible, otherwise the point-symmetric mirror of our HQ.
const enemyBasePoint = (state) => state.enemyBase || memory.enemyPoint;
const progressOf = (state, p) => {
  const e = memory.enemyPoint, b = state.myBase, vx = e.x - b.x, vy = e.y - b.y;
  return ((p.x - b.x) * vx + (p.y - b.y) * vy) / (vx * vx + vy * vy);
};

const remember = (state) => {
  for (const tile of state.newlyExploredTiles || []) memory.terrain[tileKey(tile[0], tile[1])] = tile[2];
  for (const node of state.visibleResourceNodes || []) memory.owners[tileKey(node.x, node.y)] = node.owner;
  const seen = Object.create(null);
  for (const e of state.visibleEnemies || []) {
    seen[e.id] = 1;
    memory.enemies[e.id] = { id: e.id, type: e.type, x: e.x, y: e.y, hp: e.hp, maxHp: e.maxHp, at: state.tick };
  }
  for (const a of state.recentAttacks || []) if (a.killed && a.targetId) delete memory.enemies[a.targetId];
  const units = state.myUnits || [], cfgs = state.constants.units;
  for (const id of Object.keys(memory.enemies)) {
    if (seen[id]) continue;
    const old = memory.enemies[id];
    // Expired, or our vision covers its last position (even through forest stealth) and it is gone.
    if (state.tick - old.at > ENEMY_TTL) { delete memory.enemies[id]; continue; }
    for (const u of units) {
      const r = cfgs[u.type].vision * 0.65;
      if ((u.x - old.x) * (u.x - old.x) + (u.y - old.y) * (u.y - old.y) <= r * r) { delete memory.enemies[id]; break; }
    }
  }
};

// 3D cover model (mirrors the engine): a sample with z <= coverHeight(tile) is blocked, except within 0.35 tiles
// of the shooter and of the aim point. Unknown tiles count as open ground.
const terrainCfg = (state, t) => (state.constants.terrains || {})[t] || { elevation: 0, coverHeight: 0 };
const elevAt = (state, p) => terrainCfg(state, memory.terrain[tileKey(p.x, p.y)]).elevation || 0;
const coverAt = (state, x, y) => terrainCfg(state, memory.terrain[tileKey(x, y)]).coverHeight || 0;
const muzzleOf = (state, p) => elevAt(state, p) + ((state.constants.ballistics || {}).muzzleHeight || 0.65);
const pathBlocked = (state, a, b, arc) => {
  const z0 = muzzleOf(state, a), z1 = muzzleOf(state, b);
  const d = dist(a, b), steps = Math.max(1, Math.ceil(d / 0.25));
  for (let i = 1; i < steps; i++) {
    const t = i / steps, x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
    const z = z0 + (z1 - z0) * t + 4 * arc * t * (1 - t);
    if (z > coverAt(state, x, y)) continue;
    if (Math.hypot(x - a.x, y - a.y) < 0.35 || Math.hypot(x - b.x, y - b.y) < 0.35) continue;
    return true;
  }
  return false;
};
// Same arcs as the engine: flat shots stay below 1.2 above the line (+ half the drop when firing downhill).
const shellArc = (d, high, z0, z1) => high ? Math.max(3.2, d * 0.5) : Math.min(1.2, Math.max(0.3, (d - 3) * 0.12)) + Math.max(0, (z0 || 0) - (z1 || 0)) / 2;
// How a unit can hit point b: null when cover blocks every trajectory available to it.
const shotMode = (state, unit, cfg, b) => {
  if (!CFG.lineOfSight) return { highArc: false };
  if (cfg.weapon === 'missile') return pathBlocked(state, unit, b, Math.min(18, Math.max(8, dist(unit, b) * 0.42))) ? null : { highArc: false };
  if (cfg.weapon === 'laser') return pathBlocked(state, unit, b, 0) ? null : { highArc: false };
  const d = dist(unit, b);
  if (!pathBlocked(state, unit, b, shellArc(d, false, muzzleOf(state, unit), muzzleOf(state, b)))) return { highArc: false };
  if (CFG.lobOverCover && !pathBlocked(state, unit, b, shellArc(d, true))) return { highArc: true };
  return null;
};
const reachOf = (state, unit, cfg) => cfg.maxRange + (((state.constants.terrains || {})[unit.terrain] || {}).rangeBonus || 0);

// Only currently visible enemies or the visible enemy HQ are ever fired at.
const pickFire = (state, unit, cfg, focus) => {
  const reach = reachOf(state, unit, cfg), matchups = state.constants.matchups[unit.type] || {};
  const base = state.enemyBase;
  const baseRadius = (state.constants.ballistics || {}).baseRadius || 2.4;
  const baseMode = base && dist(unit, base) >= cfg.minRange && dist(unit, base) <= reach + baseRadius - 0.3 ? shotMode(state, unit, cfg, base) : null;
  const cands = [];
  let closest = Infinity;
  for (const e of state.visibleEnemies || []) {
    const d = dist(unit, e);
    if (d < closest) closest = d;
    if (d < cfg.minRange || d > reach) continue;
    const m = matchups[e.type] || 1;
    let score = m * 40 + (1 - e.hp / e.maxHp) * 30 - d * 0.6;
    // Shells are dodgeable: prefer slow or stationary targets.
    if (cfg.weapon === 'shell') score -= Math.hypot(e.vx || 0, e.vy || 0) * 12 * (1 - CFG.leadAim * 0.6);
    if (CFG.focusFire) {
      const f = focus[e.id] || 0;
      score += f >= e.hp ? -90 : Math.min(f, 160) * 0.2;
    }
    cands.push([score, e, m]);
  }
  if (baseMode && CFG.siegeFirst && unit.type === 'heavy' && closest > 9) return { targetId: base.id, base: true, highArc: baseMode.highArc };
  cands.sort((a, b) => b[0] - a[0]);
  for (let i = 0; i < cands.length && i < 4; i++) {
    const e = cands[i][1];
    let aim = e;
    if (cfg.weapon === 'shell' && CFG.leadAim > 0) {
      // Lead the target: where will it be when the shell lands?
      const speed = cfg.projectileSpeed || 1.5;
      const flight = Math.ceil(dist(unit, e) / speed);
      const p = { x: e.x + (e.vx || 0) * flight * CFG.leadAim, y: e.y + (e.vy || 0) * flight * CFG.leadAim };
      const pd = dist(unit, p);
      if (pd >= cfg.minRange && pd <= reach) aim = p;
    }
    const mode = shotMode(state, unit, cfg, aim);
    if (!mode) continue;
    if (unit.attackCooldown <= 0) focus[e.id] = (focus[e.id] || 0) + cfg.attack * cands[i][2] * (cfg.weapon === 'shell' ? 0.6 : 1);
    return aim === e ? { targetId: e.id, enemy: e, highArc: mode.highArc } : { x: aim.x, y: aim.y, enemy: e, highArc: mode.highArc };
  }
  if (baseMode) return { targetId: base.id, base: true, highArc: baseMode.highArc };
  return null;
};
const fireCommand = (fire) => {
  const out = fire.targetId ? { targetId: fire.targetId } : { x: fire.x, y: fire.y };
  if (fire.highArc) out.highArc = true;
  return out;
};

// Incoming shell / missile whose blast would reach this unit: returns an escape heading or null.
const dodgeMove = (state, unit, cfg, rec) => {
  if (!CFG.dodge) return null;
  const lock = (state.constants.ballistics || {}).missileLockTicks || 3;
  let worst = null, worstScore = -Infinity;
  for (const p of state.visibleProjectiles || []) {
    if (p.weapon === 'missile' && p.remainingTicks > lock + 1) continue;
    const danger = (p.splashRadius || 0) + (cfg.radius || 1) + (p.hitRadius || 0.35) + 0.5;
    const d = Math.hypot(unit.x - p.toX, unit.y - p.toY);
    if (d >= danger) continue;
    const score = danger - d - p.remainingTicks * 0.1;
    if (score > worstScore) { worstScore = score; worst = p; }
  }
  if (!worst) return null;
  let dx = unit.x - worst.toX, dy = unit.y - worst.toY, l = Math.hypot(dx, dy);
  if (l < 0.3) {
    // Standing on the aim point: break sideways, perpendicular to the flight path.
    const fx = worst.toX - worst.fromX, fy = worst.toY - worst.fromY, fl = Math.hypot(fx, fy) || 1;
    const side = rec.slot % 2 ? 1 : -1;
    dx = -fy / fl * side; dy = fx / fl * side; l = 1;
  }
  return { dx: dx / l * 3, dy: dy / l * 3 };
};

const steer = (state, unit, rec, goal) => {
  const moved = rec.lx === undefined ? 1 : Math.hypot(unit.x - rec.lx, unit.y - rec.ly);
  rec.stuck = rec.ordered && moved < 0.06 ? rec.stuck + 1 : Math.max(0, rec.stuck - 1);
  rec.lx = unit.x; rec.ly = unit.y;
  const dx = goal.x - unit.x, dy = goal.y - unit.y, d = Math.hypot(dx, dy);
  if (d < 0.35) { rec.ordered = false; return undefined; }
  let angle = Math.atan2(dy, dx);
  if (rec.stuck > 3) {
    if (!rec.detour || rec.stuck % 14 === 0) rec.detour = rec.detour ? -rec.detour : (rec.slot % 2 ? 1 : -1);
    angle += rec.detour * (0.9 + Math.min(rec.stuck, 30) * 0.03);
  } else if (d > 4) {
    let best = angle, bestScore = -Infinity;
    for (const off of [0, 0.35, -0.35]) {
      const a = angle + off, t = memory.terrain[tileKey(unit.x + Math.cos(a) * 2.2, unit.y + Math.sin(a) * 2.2)];
      const score = terrainScore(t) - Math.abs(off) * 3;
      if (score > bestScore) { bestScore = score; best = a; }
    }
    angle = best;
  }
  rec.ordered = true;
  const len = Math.min(d, 3);
  return { dx: Math.cos(angle) * len, dy: Math.sin(angle) * len };
};

const laneStart = (state, unit, lane) => {
  const path = memory.lanes[lane], here = progressOf(state, unit);
  for (let i = 0; i < path.length; i++) if (progressOf(state, path[i]) > here + 0.03) return i;
  return path.length - 1;
};
const laneGoal = (state, unit, rec) => {
  const path = memory.lanes[rec.lane];
  while (rec.wp < path.length - 1 && (dist(unit, path[rec.wp]) < 5 || rec.stuck > 40)) { rec.wp++; rec.stuck = 0; }
  return rec.wp >= path.length - 1 ? enemyBasePoint(state) : path[rec.wp];
};
const nodeOwner = (p) => memory.owners[tileKey(p.x, p.y)];
const rallyPoint = (state) => {
  let best = null, bestProgress = -Infinity;
  for (const p of memory.nodes) {
    if (nodeOwner(p) !== state.team) continue;
    const pr = progressOf(state, p);
    if (pr <= 0.62 && pr > bestProgress) { bestProgress = pr; best = p; }
  }
  const b = state.myBase, e = memory.enemyPoint;
  if (!best) best = { x: b.x + (e.x - b.x) * 0.2, y: b.y + (e.y - b.y) * 0.2 };
  const len = dist(b, e) || 1;
  return { x: best.x + (e.x - b.x) / len * 4, y: best.y + (e.y - b.y) / len * 4 };
};

// Enemy pressure on our HQ: visible raiders close to it, or the origin of a fresh (non-strategic) HQ hit.
const threatAtHome = (state) => {
  const base = state.myBase;
  let best = null, bestD = 34;
  for (const e of state.visibleEnemies || []) { const d = dist(e, base); if (d < bestD) { bestD = d; best = e; } }
  if (best) return best;
  for (const a of state.recentAttacks || []) {
    if (!a.strategic && a.targetId === base.id && a.tick >= state.tick - 3) return { x: a.fromX, y: a.fromY };
  }
  return null;
};

const spawnPlan = (state, threat) => {
  const units = state.myUnits || [];
  if (state.tick % CFG.spawnInterval !== 0 || units.length >= state.unitCap) return [];
  const target = enemyBasePoint(state);
  const spots = (state.visibleResourceNodes || []).filter((n) => n.owner === state.team && n.canSpawn)
    .sort((a, b) => dist(a, target) - dist(b, target));
  if (state.myBase.spawnCooldown <= 0) { if (threat) spots.unshift(state.myBase); else spots.push(state.myBase); }
  let budget = state.resources - (threat ? 0 : CFG.reserve);
  const out = [];
  for (const spot of spots) {
    if (out.length >= CFG.maxSpawnsPerTick || units.length + out.length >= state.unitCap) break;
    const type = CFG.mix[memory.spawnSeq % CFG.mix.length];
    const cost = state.constants.units[type].cost;
    if (budget < cost) break;
    budget -= cost; memory.spawnSeq++;
    out.push({ nodeId: spot.id, unitType: type });
  }
  return out;
};

const officialTick = (state) => {
  if (!memory.ready) init(state);
  remember(state);
  const units = state.myUnits || [], cfgs = state.constants.units;
  // Unit records: drop the dead, register newcomers.
  const alive = Object.create(null);
  for (const u of units) alive[u.id] = 1;
  for (const id of Object.keys(memory.units)) if (!alive[id]) delete memory.units[id];
  const captureTargets = memory.nodes.filter((p) => nodeOwner(p) !== state.team);
  let capturing = 0;
  for (const id of Object.keys(memory.units)) if (memory.units[id].role === 'capture') capturing++;
  units.forEach((u, i) => {
    if (memory.units[u.id]) return;
    const role = capturing < CFG.capturers && captureTargets.length ? 'capture' : 'stage';
    if (role === 'capture') capturing++;
    memory.units[u.id] = { role, lane: null, wp: 0, since: state.tick, stuck: 0, ordered: false, slot: i, detour: 0 };
  });
  // Rolling waves: release staged units as soon as a wave is ready (or the clock / army size says so).
  const staged = units.filter((u) => memory.units[u.id].role === 'stage');
  const oldest = staged.reduce((m, u) => Math.min(m, memory.units[u.id].since), state.tick);
  const late = state.phase === 'pressure' || state.phase === 'overtime';
  const release = staged.length >= CFG.waveSize ||
    (staged.length >= Math.ceil(CFG.waveSize / 2) && state.tick - oldest >= CFG.stagingPatience) ||
    (staged.length > 0 && (units.length >= CFG.allInUnits || late));
  if (release) {
    staged.forEach((u, i) => {
      const rec = memory.units[u.id];
      rec.role = 'assault';
      rec.wave = memory.waveSeq;
      rec.lane = CFG.laneMode === 'split' ? CFG.lanes[(i + memory.waveSeq) % CFG.lanes.length] : CFG.lanes[memory.waveSeq % CFG.lanes.length];
      rec.wp = laneStart(state, u, rec.lane);
    });
    memory.waveSeq++;
  }
  // Wave cohesion: the leading units of a wave wait for the rest so every wave arrives as one fist.
  const waves = Object.create(null);
  for (const u of units) {
    const rec = memory.units[u.id];
    if (rec.role !== 'assault') continue;
    const w = waves[rec.wave] || (waves[rec.wave] = { sum: 0, n: 0 });
    w.sum += progressOf(state, u); w.n++;
  }
  const rally = rallyPoint(state);
  const homeThreat = threatAtHome(state);
  const claimed = Object.create(null);
  const focus = Object.create(null);
  const actions = [];
  units.forEach((unit, index) => {
    const rec = memory.units[unit.id], cfg = cfgs[unit.type];
    const fire = pickFire(state, unit, cfg, focus);
    const dodge = dodgeMove(state, unit, cfg, rec);
    if (dodge) {
      const action = { unitId: unit.id, move: dodge };
      if (fire) action.fire = fireCommand(fire);
      rec.ordered = false; rec.lx = unit.x; rec.ly = unit.y;
      actions.push(action);
      return;
    }
    let goal = null, hold = false;
    // Nearest visible enemy (for kiting / chasing).
    let near = null, nearD = Infinity;
    for (const e of state.visibleEnemies || []) { const d = dist(unit, e); if (d < nearD) { nearD = d; near = e; } }
    if (CFG.kite && unit.type === 'heavy' && near && nearD < cfg.minRange + 0.8) {
      goal = { x: unit.x + (unit.x - near.x) * 2, y: unit.y + (unit.y - near.y) * 2 };
    } else if (fire && fire.base) {
      hold = true;
    } else if (fire && fire.enemy) {
      if (unit.type === 'heavy') hold = true;
      else {
        // Strafe around the target while firing, so firefights stay mobile.
        const side = (Math.floor(state.tick / 25) + rec.slot) % 2 ? 1 : -1;
        const vx = fire.enemy.x - unit.x, vy = fire.enemy.y - unit.y, l = Math.hypot(vx, vy) || 1;
        const pull = nearD < cfg.maxRange * 0.5 ? -0.12 : 0.12;
        actions.push({ unitId: unit.id, move: { dx: (-vy / l) * side * 0.45 + vx / l * pull, dy: (vx / l) * side * 0.45 + vy / l * pull }, fire: fireCommand(fire) });
        rec.ordered = false; rec.lx = unit.x; rec.ly = unit.y;
        return;
      }
    } else if (homeThreat && (rec.role !== 'assault' || dist(unit, state.myBase) < 45)) {
      goal = homeThreat;
    } else if (near && nearD <= Math.max(cfg.maxRange + CFG.chaseRadius, rec.role === 'assault' ? 18 : 0) && !(unit.type === 'heavy' && nearD < cfg.minRange)) {
      goal = near;
    } else if (state.enemyBase && dist(unit, state.enemyBase) <= 30) {
      // HQ in sight: close in to firing distance, artillery stays outside its minimum range.
      const b = state.enemyBase, d = dist(unit, b);
      if (unit.type === 'heavy' && d < cfg.minRange + 1) goal = { x: unit.x + (unit.x - b.x), y: unit.y + (unit.y - b.y) };
      else goal = b;
    } else if (rec.role === 'capture') {
      let best = null, bestScore = Infinity;
      for (const p of captureTargets) {
        const score = dist(unit, p) + (claimed[tileKey(p.x, p.y)] || 0) * 25;
        if (score < bestScore) { bestScore = score; best = p; }
      }
      if (best) { claimed[tileKey(best.x, best.y)] = (claimed[tileKey(best.x, best.y)] || 0) + 1; goal = best; }
      else { rec.role = 'stage'; rec.since = state.tick; }
    } else if (rec.role === 'assault') {
      const w = waves[rec.wave];
      if (w && w.n > 1 && progressOf(state, unit) > w.sum / w.n + 0.05 && progressOf(state, unit) < 0.8) hold = true;
      else goal = laneGoal(state, unit, rec);
    }
    if (!goal && !hold && rec.role === 'stage') {
      // Hunt fresh contacts near the rally point, otherwise gather there.
      let hunt = null, huntD = 26;
      for (const id of Object.keys(memory.enemies)) { const e = memory.enemies[id], d = dist(e, rally); if (d < huntD) { huntD = d; hunt = e; } }
      goal = hunt || (dist(unit, rally) > 3 + (rec.slot % 4) ? rally : null);
    }
    const action = { unitId: unit.id };
    const move = goal && !hold ? steer(state, unit, rec, goal) : undefined;
    if (!move) { rec.ordered = false; rec.lx = unit.x; rec.ly = unit.y; }
    if (move) action.move = move;
    if (fire) action.fire = fireCommand(fire);
    actions.push(action);
  });
  return { spawns: spawnPlan(state, homeThreat), actions, logs: [CFG.label + ' · wave ' + memory.waveSeq + ' · units ' + units.length] };
};
self.onTick = (state) => officialTick(state);
`;

/** Builds a self-contained official AI script from a behaviour config. */
export function createOfficialAiScript(config: OfficialAiConfig): string {
  return `const CFG = ${JSON.stringify(config)};\n${OFFICIAL_CORE}`;
}

export const BASIC_CAPTURE_CONFIG: OfficialAiConfig = {
  label: '基础主动抢点', level: 6, waveSize: 6, capturers: 5, lanes: ['center', 'east', 'west'], laneMode: 'rotate',
  mix: ['light', 'medium', 'light', 'heavy', 'medium', 'light'], spawnInterval: 2, maxSpawnsPerTick: 2,
  focusFire: true, lineOfSight: true, kite: true, siegeFirst: false, allInUnits: 30, stagingPatience: 140, chaseRadius: 6, reserve: 0, dodge: true, leadAim: 0.85, lobOverCover: true
};
export const SCOUT_ARTILLERY_CONFIG: OfficialAiConfig = {
  label: '侦察+重炮协同', level: 6, waveSize: 7, capturers: 4, lanes: ['center', 'west'], laneMode: 'rotate',
  mix: ['light', 'light', 'heavy', 'medium', 'light', 'heavy'], spawnInterval: 2, maxSpawnsPerTick: 2,
  focusFire: true, lineOfSight: true, kite: true, siegeFirst: true, allInUnits: 30, stagingPatience: 150, chaseRadius: 5, reserve: 0, dodge: true, leadAim: 0.85, lobOverCover: true
};
export const THREE_LINE_ASSAULT_CONFIG: OfficialAiConfig = {
  label: '三线协同总攻', level: 6, waveSize: 7, capturers: 4, lanes: ['west', 'center', 'east'], laneMode: 'split',
  mix: ['medium', 'light', 'medium', 'heavy', 'light'], spawnInterval: 2, maxSpawnsPerTick: 2,
  focusFire: true, lineOfSight: true, kite: true, siegeFirst: false, allInUnits: 28, stagingPatience: 150, chaseRadius: 8, reserve: 0, dodge: true, leadAim: 0.85, lobOverCover: true
};

/** Tactics of the 10-level official ladder (rank 1 = strongest is decided by the server, level = 11 - rank is not assumed). */
export const OFFICIAL_LADDER_TACTICS = [
  '主动巡逻抢点', '上下翼高速侦察', '公路装甲突击', '中路炮火推进', '林地伏击拉扯',
  '高地导弹阵压制', '三线协同推进', '重装总攻拆家', '节点包抄歼灭', '终局全军冲锋'
] as const;

/** Behaviour config for ladder level 1..10: higher levels spawn faster, focus fire, check line of sight and kite. */
export function officialLadderConfig(level: number): OfficialAiConfig {
  const L = Math.max(1, Math.min(10, Math.round(level)));
  const tactic = OFFICIAL_LADDER_TACTICS[L - 1];
  const base: OfficialAiConfig = {
    label: `${tactic} / level ${L}`, level: L,
    waveSize: 9 - Math.floor(L / 4), capturers: 2 + Math.floor(L / 3), lanes: ['center', 'west', 'east'], laneMode: 'rotate',
    mix: ['light', 'medium', 'light', 'heavy'], spawnInterval: L <= 2 ? 6 : L <= 4 ? 4 : L <= 7 ? 3 : 2, maxSpawnsPerTick: L >= 6 ? 2 : 1,
    focusFire: L >= 4, lineOfSight: L >= 3, kite: L >= 5, siegeFirst: false,
    allInUnits: 40 - L, stagingPatience: 260 - L * 12, chaseRadius: 4 + Math.floor(L / 2), reserve: (10 - L) * 30,
    dodge: L >= 3, leadAim: L <= 2 ? 0 : Math.min(0.9, 0.2 + L * 0.075), lobOverCover: L >= 5
  };
  const overlay: Partial<OfficialAiConfig>[] = [
    { lanes: ['center'], mix: ['heavy', 'medium'] },
    { lanes: ['west', 'east'], laneMode: 'split', mix: ['medium', 'heavy', 'light'] },
    { lanes: ['center'], mix: ['medium', 'light', 'medium'] },
    { lanes: ['center', 'east'], mix: ['medium', 'light', 'heavy', 'light'] },
    { lanes: ['west', 'center'], mix: ['light', 'medium', 'light'], chaseRadius: 10 },
    { lanes: ['center', 'west'], mix: ['light', 'heavy', 'light', 'medium'], siegeFirst: true },
    { lanes: ['west', 'center', 'east'], laneMode: 'split', mix: ['medium', 'light', 'heavy', 'light'] },
    { lanes: ['center', 'east'], mix: ['light', 'heavy', 'light', 'medium'], siegeFirst: true, waveSize: 8 },
    { lanes: ['west', 'east'], capturers: 6, mix: ['light', 'medium', 'light', 'heavy'] },
    { lanes: ['west', 'center', 'east'], laneMode: 'split', mix: ['light', 'medium', 'light', 'heavy', 'light'], allInUnits: 18, waveSize: 6 }
  ];
  return { ...base, ...overlay[L - 1] };
}

/** Self-contained scripts of the 10 official ladder levels (index 0 = level 1). */
export function officialLadderScripts(): string[] {
  return OFFICIAL_LADDER_TACTICS.map((_, i) => createOfficialAiScript(officialLadderConfig(i + 1)));
}

export const BASIC_CAPTURE_SCRIPT = createOfficialAiScript(BASIC_CAPTURE_CONFIG);
export const SCOUT_ARTILLERY_SCRIPT = createOfficialAiScript(SCOUT_ARTILLERY_CONFIG);
export const THREE_LINE_ASSAULT_SCRIPT = createOfficialAiScript(THREE_LINE_ASSAULT_CONFIG);

export const OFFICIAL_SCRIPTS = [
  { name: '基础主动抢点', code: BASIC_CAPTURE_SCRIPT },
  { name: '侦察+重炮协同', code: SCOUT_ARTILLERY_SCRIPT },
  { name: '三线协同总攻', code: THREE_LINE_ASSAULT_SCRIPT }
];

// Keep the imported types part of this module's public type surface for existing consumers.
export type OfficialScriptState = ScriptState;
export type OfficialScriptCommands = ScriptCommands;
