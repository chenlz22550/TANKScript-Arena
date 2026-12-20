import { describe, expect, it } from 'vitest';
import {
  ArenaEngine, ATTACK_EVENT_TTL, BASE_COLLISION_RADIUS, BASE_INCOME_PER_SEC, BASIC_CAPTURE_SCRIPT, battleScore, CAPTURE_WEIGHT, createInitialState, createMap, createOfficialAiScript,
  createResourceNodes, getTerrainAt, HQ_DAMAGE_MULTIPLIER, HQ_MAX_HP, SCRIPT_TEMPLATE, incomePerSec, isPassable, MAP_SIZE, MATCHUPS, MISSILE_LOCK_TICKS, missileArcHeight, muzzleZ, NODE_SPAWN_COOLDOWN_TICKS, shellArcHeight, SPAWN_COOLDOWN_TICKS, traceArc3D, officialLadderConfig, officialLadderScripts, PHASE_THRESHOLDS,
  sanitizeScriptCommands, SCOUT_ARTILLERY_SCRIPT, ScriptCommandError, STRATEGIC_CHARGE_THRESHOLD, strategicChargeRate, TERRAIN_CONFIGS, THREE_LINE_ASSAULT_SCRIPT, tileIndex, travelTicksFor,
  UNIT_CONFIGS
} from '../src/index';
import type { ArenaState, AttackEvent, ScriptCommands, ScriptState, Team, Terrain, UnitState, UnitType } from '../src/index';

function unit(id: string, team: Team, type: UnitType, x: number, y: number, extra: Partial<UnitState> = {}): UnitState {
  const cfg = UNIT_CONFIGS[type];
  return { id, team, type, x, y, hp: cfg.maxHp, maxHp: cfg.maxHp, attackCooldown: 0, kills: 0, facing: 0, turretAngle: 0, moving: false, lastFiredTick: -1, vx: 0, vy: 0, ...extra };
}

/** Engine with a uniform terrain (no starting squads) for isolated mechanic tests. */
function flatEngine(fill: Terrain = 0, setup?: (s: ArenaState) => void) {
  const state = createInitialState(3000, { initialUnits: false });
  state.terrain.fill(fill);
  setup?.(state);
  return new ArenaEngine(state);
}

function setTile(s: ArenaState, x: number, y: number, t: Terrain) { s.terrain[tileIndex(x, y)] = t; }

/** Steps until every projectile in flight has landed; returns the attack events recorded meanwhile. */
function settle(e: ArenaEngine, commands: () => Partial<Record<Team, ScriptCommands>> = () => ({})): AttackEvent[] {
  const events: AttackEvent[] = [];
  const seen = new Set(e.state.recentAttacks.map((a) => a.id));
  for (let i = 0; i < 40 && e.state.projectiles.length; i++) {
    e.step(commands());
    for (const a of e.state.recentAttacks) if (!seen.has(a.id)) { seen.add(a.id); events.push(a); }
  }
  return events;
}

/** Largest pairwise overlap (rA + rB - distance) between living tanks, and the deepest HQ intrusion. */
function maxOverlap(s: ArenaState): number {
  let worst = 0;
  const alive = s.units.filter((u) => u.hp > 0);
  for (let i = 0; i < alive.length; i++) {
    const a = alive[i];
    for (let j = i + 1; j < alive.length; j++) {
      const b = alive[j];
      worst = Math.max(worst, UNIT_CONFIGS[a.type].radius + UNIT_CONFIGS[b.type].radius - Math.hypot(a.x - b.x, a.y - b.y));
    }
    for (const base of [s.bases.red, s.bases.blue]) worst = Math.max(worst, BASE_COLLISION_RADIUS + UNIT_CONFIGS[a.type].radius - Math.hypot(a.x - base.x, a.y - base.y));
  }
  return worst;
}
function expectNoOverlap(s: ArenaState) { expect(maxOverlap(s)).toBeLessThanOrEqual(1e-2); }

describe('150×150 map and terrain system', () => {
  it('creates a deterministic, fully center-symmetric 150×150 map with all six terrains', () => {
    const a = createMap(), b = createMap();
    expect(MAP_SIZE).toBe(150);
    expect(a.length).toBe(150 * 150);
    expect(Array.from(a)).toEqual(Array.from(b));
    for (let y = 0; y < MAP_SIZE; y++) for (let x = 0; x < MAP_SIZE; x++) expect(a[tileIndex(x, y)]).toBe(a[tileIndex(149 - x, 149 - y)]);
    const present = new Set(Array.from(a));
    for (const t of [0, 1, 2, 3, 4, 5]) expect(present.has(t)).toBe(true);
    for (const v of a) expect(v).toBeLessThanOrEqual(5);
  });

  it('places HQs and nine center-symmetric strategic nodes on open ground, all mutually reachable', () => {
    const s = createInitialState();
    expect([s.bases.red.x, s.bases.red.y]).toEqual([12, 138]);
    expect([s.bases.blue.x, s.bases.blue.y]).toEqual([138, 12]);
    const nodes = createResourceNodes();
    expect(nodes).toHaveLength(9);
    const core = nodes.find((n) => n.id === 'node-core')!;
    expect([core.x, core.y, core.kind]).toEqual([75, 75, 'core']);
    for (const n of nodes) {
      expect(nodes.some((m) => m.x === 150 - n.x && m.y === 150 - n.y && m.incomePerSec === n.incomePerSec)).toBe(true);
      expect(isPassable(s.terrain, n.x, n.y, 0.45)).toBe(true);
    }
    // Flood fill from the red HQ must reach the blue HQ and every node.
    const seen = new Uint8Array(MAP_SIZE * MAP_SIZE); const q = [tileIndex(12, 138)]; seen[q[0]] = 1;
    while (q.length) {
      const i = q.pop()!, x = i % MAP_SIZE, y = (i - x) / MAP_SIZE;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= MAP_SIZE || ny >= MAP_SIZE) continue;
        const j = tileIndex(nx, ny); if (seen[j] || !TERRAIN_CONFIGS[s.terrain[j] as Terrain].passable) continue;
        seen[j] = 1; q.push(j);
      }
    }
    expect(seen[tileIndex(138, 12)]).toBe(1);
    for (const n of nodes) expect(seen[tileIndex(n.x, n.y)]).toBe(1);
    // No isolated passable pockets anywhere.
    for (let i = 0; i < seen.length; i++) if (TERRAIN_CONFIGS[s.terrain[i] as Terrain].passable) expect(seen[i]).toBe(1);
  });

  it('exports terrain configs and getTerrainAt', () => {
    expect(TERRAIN_CONFIGS[2].speedMultiplier).toBe(1.35);
    expect(TERRAIN_CONFIGS[3]).toMatchObject({ speedMultiplier: 0.8, damageTakenMultiplier: 0.7, stealthFactor: 0.7 });
    expect(TERRAIN_CONFIGS[4]).toMatchObject({ speedMultiplier: 0.5, damageTakenMultiplier: 1.15 });
    expect(TERRAIN_CONFIGS[5]).toMatchObject({ speedMultiplier: 0.95, visionBonus: 4, rangeBonus: 2, attackMultiplier: 1.15 });
    expect(TERRAIN_CONFIGS[1]).toMatchObject({ passable: false, blocksDirectFire: true });
    const map = createMap();
    expect(getTerrainAt(map, 12.7, 138.2)).toBe(map[tileIndex(12, 138)]);
    expect(getTerrainAt(map, -1, 5)).toBe(1);
  });

  it('reports real terrain values (0..5) through fog of war and exposes terrains to scripts', () => {
    const e = new ArenaEngine();
    const red = e.getScriptState('red');
    expect(red.mapSize).toBe(150);
    expect(red.constants.terrains[3].name).toBe('forest');
    expect(red.newlyExploredTiles.length).toBeGreaterThan(0);
    for (const [x, y, t] of red.newlyExploredTiles) expect(t).toBe(e.state.terrain[tileIndex(x, y)]);
    expect(new Set(red.newlyExploredTiles.map((t) => t[2])).size).toBeGreaterThan(2);
    expect(red.visibleEnemies).toHaveLength(0);
    expect(red.enemyBase).toBeNull();
    expect(e.getScriptState('red').newlyExploredTiles).toHaveLength(0);
  });
});

describe('terrain effects', () => {
  const travel = (t: Terrain) => {
    const e = flatEngine(t, (s) => s.units.push(unit('m', 'red', 'medium', 75.5, 75.5)));
    e.step({ red: { actions: [{ unitId: 'm', move: { dx: 10, dy: 0 } }] } });
    return e.state.units[0].x - 75.5;
  };
  it('road speeds up, forest and swamp slow down movement', () => {
    const base = UNIT_CONFIGS.medium.speed;
    expect(travel(0)).toBeCloseTo(base, 5);
    expect(travel(2)).toBeCloseTo(base * 1.35, 5);
    expect(travel(3)).toBeCloseTo(base * 0.8, 5);
    expect(travel(4)).toBeCloseTo(base * 0.5, 5);
    expect(travel(5)).toBeCloseTo(base * 0.95, 5);
  });

  const hit = (targetTerrain: Terrain, attackerTerrain: Terrain = 0) => {
    const e = flatEngine(0, (s) => {
      setTile(s, 80, 75, targetTerrain); setTile(s, 75, 75, attackerTerrain);
      s.units.push(unit('a', 'red', 'medium', 75.5, 75.5), unit('t', 'blue', 'medium', 80.5, 75.5));
    });
    e.step({ red: { actions: [{ unitId: 'a', fire: { targetId: 't' } }] } });
    settle(e);
    return UNIT_CONFIGS.medium.maxHp - e.state.units.find((u) => u.id === 't')!.hp;
  };
  it('forest reduces, swamp increases incoming damage, highland boosts outgoing damage', () => {
    const atk = UNIT_CONFIGS.medium.attack;
    expect(hit(0)).toBe(atk);
    expect(hit(3)).toBe(Math.round(atk * 0.7));
    expect(hit(4)).toBe(Math.round(atk * 1.15));
    expect(hit(0, 5)).toBe(Math.round(atk * 1.15));
  });

  it('highland extends range by 2 and vision by 4', () => {
    const shoot = (attackerTerrain: Terrain) => {
      const e = flatEngine(0, (s) => {
        setTile(s, 75, 75, attackerTerrain);
        s.units.push(unit('a', 'red', 'medium', 75.5, 75.5), unit('t', 'blue', 'medium', 75.5 + 12.5, 75.5), unit('spot', 'red', 'light', 85.5, 75.5));
      });
      e.step({ red: { actions: [{ unitId: 'a', fire: { targetId: 't' } }] } });
      return e.state.stats.red.shots.shell;
    };
    expect(shoot(0)).toBe(0); // 12.5 > 11
    expect(shoot(5)).toBe(1); // 12.5 <= 13
    const seeAt = (t: Terrain) => {
      const e = flatEngine(0, (s) => {
        setTile(s, 75, 75, t);
        s.units.push(unit('h', 'red', 'heavy', 75.5, 75.5), unit('e', 'blue', 'light', 75.5 + 12, 75.5));
      });
      return e.getScriptState('red').visibleEnemies.length;
    };
    expect(seeAt(0)).toBe(0); // heavy vision 10
    expect(seeAt(5)).toBe(1); // 10 + 4
  });

  it('forest hides units: detection radius ×0.7 and untargetable while unseen', () => {
    const e = flatEngine(0, (s) => {
      setTile(s, 87, 75, 3);
      s.units.push(unit('scout', 'red', 'medium', 75.5, 75.5), unit('hid', 'blue', 'light', 87.5, 75.5)); // d = 12, vision 14 * 0.7 = 9.8
    });
    expect(e.getScriptState('red').visibleEnemies).toHaveLength(0);
    e.step({ red: { actions: [{ unitId: 'scout', fire: { targetId: 'hid' } }] } });
    expect(e.state.recentAttacks).toHaveLength(0);
    e.state.terrain[tileIndex(87, 75)] = 0;
    expect(e.getScriptState('red').visibleEnemies.map((u) => u.id)).toEqual(['hid']);
    expect(e.getScriptState('red').visibleEnemies[0].terrain).toBe(0);
  });

  it('mountains block laser and flat shells but missiles arc over them', () => {
    const fireAcross = (type: UnitType) => {
      const e = flatEngine(0, (s) => {
        for (let y = 70; y <= 80; y++) setTile(s, 78, y, 1);
        s.units.push(unit('a', 'red', type, 72.5, 75.5), unit('t', 'blue', 'medium', 79.5 + (type === 'heavy' ? 0 : -1) + 2, 75.5), unit('spot', 'red', 'light', 82.5, 72.5));
      });
      e.step({ red: { actions: [{ unitId: 'a', fire: { targetId: 't' } }] } });
      settle(e);
      return UNIT_CONFIGS.medium.maxHp - e.state.units.find((u) => u.id === 't')!.hp;
    };
    expect(fireAcross('light')).toBe(0);
    expect(fireAcross('medium')).toBe(0);
    expect(fireAcross('heavy')).toBeGreaterThan(0);
  });
});

describe('weapons, facing and attack events', () => {
  it('assigns weapon types and ballistics per unit class', () => {
    expect(UNIT_CONFIGS.light).toMatchObject({ weapon: 'laser', ballistic: 'direct' });
    expect(UNIT_CONFIGS.medium).toMatchObject({ weapon: 'shell', ballistic: 'direct' });
    expect(UNIT_CONFIGS.heavy).toMatchObject({ weapon: 'missile', ballistic: 'arc' });
    expect(MATCHUPS.light.heavy).toBe(1.6);
    expect(MATCHUPS.light.medium).toBe(0.55);
    expect(MATCHUPS.medium.light).toBe(1.75);
    expect(MATCHUPS.heavy.medium).toBe(1.6);
  });

  it('lasers hit instantly; shells and missiles fly as projectiles and report impact events', () => {
    const e = flatEngine(0, (s) => {
      s.units.push(
        unit('l', 'red', 'light', 70.5, 70.5), unit('m', 'red', 'medium', 70.5, 74.5), unit('h', 'red', 'heavy', 60.5, 78.5),
        unit('t1', 'blue', 'heavy', 76.5, 70.5), unit('t2', 'blue', 'light', 79.5, 74.5), unit('t3', 'blue', 'medium', 76.5, 78.5)
      );
    });
    e.step({ red: { actions: [{ unitId: 'l', fire: { targetId: 't1' } }, { unitId: 'm', fire: { targetId: 't2' } }, { unitId: 'h', fire: { targetId: 't3' } }] } });
    // Laser: instant hitscan event at tick 0 with 3D endpoints.
    const laser = e.state.recentAttacks.find((a) => a.weapon === 'laser')!;
    expect(laser).toMatchObject({ attackerId: 'l', team: 'red', unitType: 'light', targetId: 't1', travelTicks: 1, damage: Math.round(UNIT_CONFIGS.light.attack * 1.6), killed: false, tick: 0 });
    expect(laser.fromZ).toBeCloseTo(0.65, 5); expect(laser.toZ).toBeCloseTo(0.65, 5);
    // Shell and missile are in flight, nothing has been damaged yet.
    expect(e.state.projectiles.map((p) => p.weapon).sort()).toEqual(['missile', 'shell']);
    expect(e.state.units.find((u) => u.id === 't2')!.hp).toBe(UNIT_CONFIGS.light.maxHp);
    const shellP = e.state.projectiles.find((p) => p.weapon === 'shell')!;
    expect(shellP.flightTicks).toBe(Math.ceil(9 / UNIT_CONFIGS.medium.projectileSpeed));
    const view = e.getScriptState('blue').visibleProjectiles;
    // Flat direct-fire shells are not pre-announced in visibleProjectiles; missiles (and highArc shells) remain visible.
    expect(view.map((p) => p.weapon).sort()).toEqual(['missile']);
    const events = settle(e);
    const shell = events.find((a) => a.weapon === 'shell')!, missile = events.find((a) => a.weapon === 'missile')!;
    expect(shell).toMatchObject({ attackerId: 'm', unitType: 'medium', targetId: 't2', damage: Math.round(UNIT_CONFIGS.medium.attack * MATCHUPS.medium.light) });
    // High-arc shells remain visible in visibleProjectiles.
    const lobE = flatEngine(0, (s) => s.units.push(unit('m', 'red', 'medium', 70.5, 74.5), unit('t2', 'blue', 'light', 79.5, 74.5)));
    lobE.step({ red: { actions: [{ unitId: 'm', fire: { targetId: 't2', highArc: true } }] } });
    expect(lobE.getScriptState('blue').visibleProjectiles.map((p) => p.weapon)).toEqual(['shell']);
    expect(missile).toMatchObject({ attackerId: 'h', unitType: 'heavy', targetId: 't3', fromX: 60.5, fromY: 78.5 });
    expect(missile.damage).toBeGreaterThanOrEqual(Math.round(UNIT_CONFIGS.heavy.attack * 1.6));
    expect(missile.travelTicks).toBe(Math.ceil(16 / UNIT_CONFIGS.heavy.projectileSpeed));
    const l = e.state.units.find((u) => u.id === 'l')!;
    expect(l.lastFiredTick).toBe(0);
    expect(l.turretAngle).toBeCloseTo(0, 5);
    expect(travelTicksFor('laser', 50)).toBe(1);
  });

  it('missiles splash nearby enemies', () => {
    const e = flatEngine(0, (s) => s.units.push(unit('h', 'red', 'heavy', 60.5, 70.5), unit('t', 'blue', 'medium', 72.5, 70.5), unit('n', 'blue', 'medium', 73.5, 72.5), unit('spot', 'red', 'light', 66.5, 70.5)));
    e.step({ red: { actions: [{ unitId: 'h', fire: { targetId: 't' } }] } });
    settle(e);
    expect(e.state.units.find((u) => u.id === 't')!.hp).toBe(UNIT_CONFIGS.medium.maxHp - Math.round(UNIT_CONFIGS.heavy.attack * 1.6));
    expect(e.state.units.find((u) => u.id === 'n')!.hp).toBe(UNIT_CONFIGS.medium.maxHp - Math.round(UNIT_CONFIGS.heavy.attack * UNIT_CONFIGS.heavy.splashRatio * 1.6));
  });

  it('HQ hits set the attack cooldown and record events; events expire after 10 ticks', () => {
    const e = flatEngine(0, (s) => s.units.push(unit('m', 'red', 'medium', 130.5, 12.5)));
    e.step({ red: { actions: [{ unitId: 'm', fire: { targetId: 'blue-hq' } }] } });
    // Cooldown blocks an immediate second shot.
    e.step({ red: { actions: [{ unitId: 'm', fire: { targetId: 'blue-hq' } }] } });
    const events = settle(e);
    expect(e.state.bases.blue.hp).toBe(HQ_MAX_HP - Math.round(UNIT_CONFIGS.medium.attack * HQ_DAMAGE_MULTIPLIER.medium));
    expect(events.find((a) => a.targetId === 'blue-hq')).toMatchObject({ weapon: 'shell', damage: Math.round(UNIT_CONFIGS.medium.attack * HQ_DAMAGE_MULTIPLIER.medium), killed: false });
    // Light lasers deal reduced siege damage to HQs.
    const lightE = flatEngine(0, (s) => s.units.push(unit('l', 'red', 'light', 132.5, 12.5)));
    lightE.step({ red: { actions: [{ unitId: 'l', fire: { targetId: 'blue-hq' } }] } });
    expect(lightE.state.bases.blue.hp).toBe(HQ_MAX_HP - Math.round(UNIT_CONFIGS.light.attack * HQ_DAMAGE_MULTIPLIER.light));
    for (let i = 0; i < ATTACK_EVENT_TTL; i++) e.step();
    expect(e.state.recentAttacks).toHaveLength(0);
  });

  it('tracks chassis facing and moving flag', () => {
    const e = flatEngine(0, (s) => s.units.push(unit('m', 'red', 'medium', 75.5, 75.5)));
    e.step({ red: { actions: [{ unitId: 'm', move: { dx: 0, dy: -5 } }] } });
    const m = e.state.units[0];
    expect(m.moving).toBe(true);
    expect(m.facing).toBeCloseTo(-Math.PI / 2, 5);
    e.step();
    expect(e.state.units[0].moving).toBe(false);
    const view = e.getScriptState('red').myUnits[0];
    expect(view).toMatchObject({ id: 'm', moving: false, terrain: 0 });
    expect(view.facing).toBeCloseTo(-Math.PI / 2, 5);
  });
});

describe('movement and spawning robustness', () => {
  it('slides along a wall instead of stopping when moving diagonally into it', () => {
    const e = flatEngine(0, (s) => { for (let y = 60; y <= 90; y++) setTile(s, 77, y, 1); s.units.push(unit('m', 'red', 'medium', 76.4, 75.5)); });
    for (let i = 0; i < 5; i++) e.step({ red: { actions: [{ unitId: 'm', move: { dx: 1, dy: -1 } }] } });
    const m = e.state.units[0];
    expect(m.x).toBeLessThan(77);
    expect(75.5 - m.y).toBeGreaterThan(2.5);
  });

  it('walks around a wall even when ordered straight into it', () => {
    const e = flatEngine(0, (s) => { for (let y = 70; y <= 80; y++) setTile(s, 77, y, 1); s.units.push(unit('m', 'red', 'light', 75.6, 75.5)); });
    for (let i = 0; i < 30; i++) e.step({ red: { actions: [{ unitId: 'm', move: { dx: 90 - e.state.units[0].x, dy: 75.5 - e.state.units[0].y } }] } });
    expect(e.state.units[0].x).toBeGreaterThan(78);
  });

  it('naive straight-line movement reaches every node and the enemy HQ from both HQs (no dead ends)', () => {
    const points = [{ id: 'red-hq', x: 12, y: 138 }, { id: 'blue-hq', x: 138, y: 12 }, ...createResourceNodes()];
    for (const type of ['light', 'heavy'] as UnitType[]) for (const from of points.slice(0, 2)) for (const to of points) {
      if (from === to) continue;
      const s = createInitialState(3000, { initialUnits: false });
      s.units.push(unit('u', 'red', type, from.x + 2.5, from.y + (from.id === 'red-hq' ? -2.5 : 2.5)));
      const e = new ArenaEngine(s);
      let t = 0;
      const arrive = to.id.endsWith('-hq') ? BASE_COLLISION_RADIUS + UNIT_CONFIGS[type].radius + 0.8 : 3;
      for (; t < 1200; t++) {
        const u = e.state.units[0];
        if (Math.hypot(to.x - u.x, to.y - u.y) < arrive) break;
        e.step({ red: { actions: [{ unitId: 'u', move: { dx: to.x - u.x, dy: to.y - u.y } }] } });
        e.state.winner = null;
      }
      expect(t, `${type} ${from.id} -> ${to.id}`).toBeLessThan(1200);
    }
  });

  it('spawns on distinct passable points around a cramped HQ', () => {
    const e = flatEngine(0, (s) => {
      for (let y = 130; y < 150; y++) for (let x = 0; x < 25; x++) if (Math.hypot(x + 0.5 - 12, y + 0.5 - 138) > 4.8 && Math.hypot(x + 0.5 - 12, y + 0.5 - 138) < 5.8) setTile(s, x, y, 1);
      s.resources.red = 5000;
    });
    for (let i = 0; i < 8; i++) { e.state.bases.red.spawnCooldown = 0; e.step({ red: { spawns: [{ nodeId: 'red-hq', unitType: 'light' }] } }); }
    const reds = e.state.units.filter((u) => u.team === 'red');
    expect(reds.length).toBe(8);
    for (const u of reds) expect(isPassable(e.state.terrain, u.x, u.y, 0.45)).toBe(true);
    expectNoOverlap(e.state);
  });

  it('starts both sides with a symmetric opening squad', () => {
    const s = createInitialState();
    const red = s.units.filter((u) => u.team === 'red'), blue = s.units.filter((u) => u.team === 'blue');
    expect(red.map((u) => u.type)).toEqual(['light', 'light', 'medium']);
    expect(blue.map((u) => u.type)).toEqual(red.map((u) => u.type));
    red.forEach((u, i) => { expect(blue[i].x).toBeCloseTo(150 - u.x, 6); expect(blue[i].y).toBeCloseTo(150 - u.y, 6); });
  });

  it('applies spawn cost deterministically', () => {
    const e = new ArenaEngine(createInitialState(3000, { initialUnits: false }));
    e.step({ red: { spawns: [{ nodeId: 'red-hq', unitType: 'light' }] } });
    expect(e.state.units).toHaveLength(1);
    expect(e.state.resources.red).toBeLessThan(250);
    expect(e.state.units[0]).toMatchObject({ moving: false, lastFiredTick: -1 });
  });
});

describe('capture, economy and anti-turtle pressure', () => {
  it('captures nodes and prevents spawning while a node is pressured', () => {
    const e = new ArenaEngine(createInitialState(3000, { initialUnits: false }));
    const node = e.state.resourceNodes.find((n) => n.id === 'node-red-front')!;
    for (let i = 0; i < 5; i++) e.state.units.push(unit(`r${i}`, 'red', 'light', node.x + (i % 2) * 0.5, node.y + i * 0.4));
    for (let i = 0; i < 50; i++) e.step();
    expect(node.owner).toBe('red');
    e.state.units.push(unit('blue-pressure', 'blue', 'light', node.x, node.y));
    const before = e.state.units.length;
    e.step({ red: { spawns: [{ nodeId: node.id, unitType: 'light' }] } });
    expect(e.state.units.length).toBe(before);
  });

  it('keeps blue-held nodes stable (capture progress no longer drifts toward neutral)', () => {
    const e = new ArenaEngine(createInitialState(3000, { initialUnits: false }));
    const node = e.state.resourceNodes.find((n) => n.id === 'node-blue-safe')!;
    e.state.units.push(unit('b', 'blue', 'light', node.x, node.y));
    for (let i = 0; i < 30; i++) e.step();
    expect(node.captureProgress).toBe(-100);
    expect(node.owner).toBe('blue');
  });

  it('strategic strikes need a clear control lead, never charge in the opening and stay a minor damage source', () => {
    const e = new ArenaEngine(createInitialState(3000, { initialUnits: false }));
    for (const n of e.state.resourceNodes) if (n.kind === 'core' || n.id === 'node-red-front') { n.owner = 'red'; n.captureProgress = 100; }
    // Opening: no charge at all, even with a 6-point lead.
    for (let i = 0; i < 50; i++) e.step();
    expect(e.state.strategic.red.charge).toBe(0);
    // Battle phase: lead 6 × 0.5 = 3 charge per tick.
    e.state.tick = Math.ceil(3000 * PHASE_THRESHOLDS.battle);
    let ticks = 0;
    while (e.state.strategic.red.strikes === 0 && ticks++ < STRATEGIC_CHARGE_THRESHOLD) e.step();
    expect(ticks).toBe(Math.ceil(STRATEGIC_CHARGE_THRESHOLD / 3));
    expect(e.state.bases.red.hp).toBe(HQ_MAX_HP);
    const strike = e.state.recentAttacks.find((a) => a.strategic);
    expect(strike).toMatchObject({ team: 'red', weapon: 'missile', unitType: 'heavy', targetId: 'blue-hq', fromX: 75, fromY: 75, toX: 138, toY: 12 });
    expect(strike!.damage).toBe(HQ_MAX_HP - e.state.bases.blue.hp);
    expect(strike!.damage).toBeLessThanOrEqual(60); // a nudge, not an HQ killer
    expect(strike!.travelTicks).toBeGreaterThanOrEqual(5);
    expect(e.state.strategic.blue.strikes).toBe(0);
    expect(e.state.strategic.blue.charge).toBe(0);
    // A one-point lead does not charge before overtime; overtime adds a small flat charge for both sides.
    const s = e.state;
    for (const n of s.resourceNodes) if (n.kind !== 'safe') { n.owner = 'neutral'; n.captureProgress = 0; }
    s.resourceNodes.find((n) => n.id === 'node-red-lower')!.owner = 'red';
    s.phase = 'pressure';
    expect(strategicChargeRate(s, 'red')).toBe(0);
    s.phase = 'overtime';
    expect(strategicChargeRate(s, 'blue')).toBeGreaterThan(0);
    expect(strategicChargeRate(s, 'red')).toBeGreaterThan(strategicChargeRate(s, 'blue'));
  });

  it('reports real income per second (base + owned nodes)', () => {
    const s = createInitialState();
    const safe = s.resourceNodes.find((n) => n.id === 'node-red-safe')!.incomePerSec;
    const core = s.resourceNodes.find((n) => n.id === 'node-core')!;
    expect(incomePerSec(s, 'red')).toBe(BASE_INCOME_PER_SEC + safe);
    // Half-map control (safe + expansion + flank + front + base) equals 100/s.
    for (const id of ['node-red-lower', 'node-red-upper', 'node-red-front']) {
      s.resourceNodes.find((n) => n.id === id)!.owner = 'red';
    }
    expect(incomePerSec(s, 'red')).toBe(100);
    core.owner = 'red';
    expect(incomePerSec(s, 'red')).toBe(100 + core.incomePerSec);
  });

  it('a perfectly mirrored time-limit match is a genuine draw, not a red win', () => {
    const e = new ArenaEngine(createInitialState(20));
    while (!e.state.finished) e.step();
    expect(e.state.draw).toBe(true);
    expect(e.state.winner).toBeNull();
    expect(e.state.loser).toBeNull();
    expect(e.state.endReason).toBe('time-limit');
    const r = e.step();
    expect(r).toMatchObject({ finished: true, draw: true, winner: null, loser: null });
    // The engine stays frozen after a draw.
    expect(e.state.tick).toBe(20);
  });

  it('simultaneous HQ destruction with identical metrics is a draw; a tiebreak edge decides otherwise', () => {
    const e = new ArenaEngine(createInitialState(3000, { initialUnits: false }));
    e.state.bases.red.hp = 0; e.state.bases.blue.hp = 0;
    e.step();
    expect(e.state).toMatchObject({ finished: true, draw: true, winner: null, endReason: 'hq-destroyed' });
    const f = new ArenaEngine(createInitialState(3000, { initialUnits: false }));
    f.state.bases.red.hp = 0; f.state.bases.blue.hp = 0; f.state.score.blueKillsCost = 100;
    f.step();
    expect(f.state).toMatchObject({ finished: true, draw: false, winner: 'blue', loser: 'red' });
  });

  it('time-limit judgement rewards map control over an untouched turtle HQ', () => {
    const e = new ArenaEngine(createInitialState(10, { initialUnits: false }));
    e.state.bases.red.hp = HQ_MAX_HP - 500; // the attacker took some damage
    for (const n of e.state.resourceNodes) if (n.kind === 'core' || n.kind === 'front') { n.owner = 'red'; n.captureProgress = 100; }
    while (!e.state.winner) e.step();
    expect(battleScore(e.state, 'red')).toBeGreaterThan(battleScore(e.state, 'blue'));
    expect(e.state.winner).toBe('red');
    expect(e.state.endReason).toBe('time-limit');
  });

  it('a pure turtle loses to an aggressive script (full simulation)', () => {
    const compile = (code: string) => new Function('self', `${code}\n;return self.onTick;`)(Object.create(null)) as (s: ScriptState) => ScriptCommands;
    const turtle = compile(`self.onTick = (s) => {
      const spawns = s.resources >= 100 ? [{ nodeId: s.myBase.id, unitType: s.tick % 3 === 0 ? 'heavy' : 'medium' }] : [];
      const actions = s.myUnits.map((u, i) => {
        const r = s.constants.units[u.type].maxRange;
        const e = s.visibleEnemies.find(e => Math.hypot(e.x-u.x, e.y-u.y) <= r);
        const a = i * 0.7, hx = s.myBase.x + Math.cos(a) * 6, hy = s.myBase.y + Math.sin(a) * 6;
        return { unitId: u.id, move: { dx: hx-u.x, dy: hy-u.y }, fire: e ? { targetId: e.id } : undefined };
      });
      return { spawns, actions };
    };`);
    const rush = compile(`self.onTick = (s) => {
      const types = ['light','medium','light','heavy'];
      const spawns = s.resources >= 50 ? [{ nodeId: s.myBase.id, unitType: types[s.tick % 4] }] : [];
      const eb = { x: s.mapSize - s.myBase.x, y: s.mapSize - s.myBase.y }, ebId = (s.team === 'red' ? 'blue' : 'red') + '-hq';
      const actions = s.myUnits.map((u) => {
        const c = s.constants.units[u.type];
        const e = s.visibleEnemies.find(e => { const d = Math.hypot(e.x-u.x, e.y-u.y); return d <= c.maxRange && d >= c.minRange; });
        const free = s.visibleResourceNodes.filter(n => n.owner !== s.team).sort((a, b) => Math.hypot(a.x-u.x, a.y-u.y) - Math.hypot(b.x-u.x, b.y-u.y))[0];
        const g = s.myUnits.length > 12 || !free ? eb : free;
        if (e) return { unitId: u.id, move: { dx: g.x-u.x, dy: g.y-u.y }, fire: { targetId: e.id } };
        if (Math.hypot(eb.x-u.x, eb.y-u.y) <= c.maxRange) return { unitId: u.id, fire: { targetId: ebId } };
        return { unitId: u.id, move: { dx: g.x-u.x, dy: g.y-u.y } };
      });
      return { spawns, actions };
    };`);
    for (const [redBot, blueBot, aggressor] of [[turtle, rush, 'blue'], [rush, turtle, 'red']] as const) {
      const e = new ArenaEngine();
      let firstShot = -1;
      while (!e.state.winner) {
        e.step({ red: redBot(e.getScriptState('red')), blue: blueBot(e.getScriptState('blue')) });
        if (firstShot < 0 && e.state.recentAttacks.length) firstShot = e.state.tick;
      }
      expect(e.state.winner).toBe(aggressor);
      expect(e.state.endReason).toBe('hq-destroyed');
      expect(firstShot).toBeGreaterThan(0);
      expect(firstShot).toBeLessThan(300); // contact within the first 30 s
    }
  });

  it('official AIs crush a pure turtle with tank assaults', () => {
    for (const code of [BASIC_CAPTURE_SCRIPT, SCOUT_ARTILLERY_SCRIPT, THREE_LINE_ASSAULT_SCRIPT]) {
      for (const officialSide of ['red', 'blue'] as Team[]) {
        const m = playMatch(officialSide === 'red' ? code : TURTLE_SCRIPT, officialSide === 'red' ? TURTLE_SCRIPT : code);
        expect(m.result.winner).toBe(officialSide);
        expect(m.result.reason).toBe('hq-destroyed');
        expect(m.unitHqShare).toBeGreaterThan(0.5);
      }
    }
  });

  it('declares timeout defeat after 15 consecutive slow ticks', () => {
    const e = new ArenaEngine();
    for (let i = 0; i < 15; i++) e.registerScriptTiming('red', 26);
    expect(e.state.winner).toBe('blue');
    expect(e.state.endReason).toBe('timeout');
  });
});

const compileScript = (code: string) => new Function('self', `${code}\n;return self.onTick;`)(Object.create(null)) as (s: ScriptState) => ScriptCommands;

const TURTLE_SCRIPT = `self.onTick = (s) => {
  const spawns = s.resources >= 100 ? [{ nodeId: s.myBase.id, unitType: s.tick % 3 === 0 ? 'heavy' : 'medium' }] : [];
  const actions = s.myUnits.map((u, i) => {
    const r = s.constants.units[u.type].maxRange;
    const e = s.visibleEnemies.find(e => Math.hypot(e.x-u.x, e.y-u.y) <= r);
    const a = i * 0.7, hx = s.myBase.x + Math.cos(a) * 6, hy = s.myBase.y + Math.sin(a) * 6;
    return { unitId: u.id, move: { dx: hx-u.x, dy: hy-u.y }, fire: e ? { targetId: e.id } : undefined };
  });
  return { spawns, actions };
};`;

/** Plays a full match between two scripts and gathers combat metrics. */
function playMatch(redCode: string, blueCode: string) {
  const bots = { red: compileScript(redCode), blue: compileScript(blueCode) };
  const e = new ArenaEngine();
  let fireTicks = 0, firstContact = -1, peakUnits = 0, maxMs = 0, overlap = 0;
  while (!e.state.finished) {
    const commands: Partial<Record<Team, ScriptCommands>> = {};
    for (const team of ['red', 'blue'] as Team[]) {
      const view = e.getScriptState(team);
      const t0 = performance.now();
      commands[team] = bots[team](view);
      maxMs = Math.max(maxMs, performance.now() - t0);
    }
    e.step(commands);
    if (e.state.recentAttacks.some((a) => !a.strategic && a.tick === e.state.tick - 1)) { fireTicks++; if (firstContact < 0) firstContact = e.state.tick; }
    peakUnits = Math.max(peakUnits, e.state.units.length);
    overlap = Math.max(overlap, maxOverlap(e.state));
  }
  const s = e.state;
  const unitHq = s.stats.red.hqDamage + s.stats.blue.hqDamage;
  const strategicHq = s.strategic.red.damageDealt + s.strategic.blue.damageDealt;
  const shots = (w: 'laser' | 'shell' | 'missile') => s.stats.red.shots[w] + s.stats.blue.shots[w];
  return {
    result: { winner: s.winner, reason: s.endReason, draw: s.draw, tick: s.tick },
    fireRatio: fireTicks / s.tick, firstContact, peakUnits, maxMs, unitHq, strategicHq, overlap,
    unitHqShare: unitHq / Math.max(1, unitHq + strategicHq),
    unitDamage: s.stats.red.unitDamage + s.stats.blue.unitDamage,
    shots: { laser: shots('laser'), shell: shots('shell'), missile: shots('missile') }
  };
}

describe('official AI combat regression (no more idle armies or missile-decided matches)', () => {
  const matchups: Array<[string, string, string]> = [
    ['basic vs artillery', BASIC_CAPTURE_SCRIPT, SCOUT_ARTILLERY_SCRIPT],
    ['basic vs line', BASIC_CAPTURE_SCRIPT, THREE_LINE_ASSAULT_SCRIPT],
    ['artillery vs line', SCOUT_ARTILLERY_SCRIPT, THREE_LINE_ASSAULT_SCRIPT],
    ['line vs basic', THREE_LINE_ASSAULT_SCRIPT, BASIC_CAPTURE_SCRIPT],
    ['basic mirror', BASIC_CAPTURE_SCRIPT, BASIC_CAPTURE_SCRIPT]
  ];
  for (const [name, red, blue] of matchups) {
    it(`${name}: tanks fight most of the match and destroy the HQ themselves`, () => {
      const m = playMatch(red, blue);
      expect(m.result.reason).toBe('hq-destroyed');
      expect(m.fireRatio).toBeGreaterThanOrEqual(0.15);
      expect(m.firstContact).toBeGreaterThan(0);
      expect(m.firstContact).toBeLessThan(300);
      // Units, not strategic strikes, take the HQ down.
      expect(m.unitHqShare).toBeGreaterThan(0.5);
      expect(m.unitHq).toBeGreaterThan(1500);
      // Every weapon class is really fired by units.
      expect(m.shots.laser).toBeGreaterThanOrEqual(20);
      expect(m.shots.shell).toBeGreaterThanOrEqual(20);
      expect(m.shots.missile).toBeGreaterThanOrEqual(5);
      expect(m.unitDamage).toBeGreaterThan(1000);
      // Scripts stay far below the 25 ms watchdog.
      expect(m.maxMs).toBeLessThan(25);
      // Tanks never overlap each other or an HQ at any tick of the match.
      expect(m.overlap).toBeLessThanOrEqual(1e-2);
    });
  }

  it('ladder scripts are generated per level and push as well', () => {
    expect(officialLadderScripts()).toHaveLength(10);
    expect(officialLadderConfig(1).reserve).toBeGreaterThan(officialLadderConfig(10).reserve);
    const m = playMatch(createOfficialAiScript(officialLadderConfig(10)), createOfficialAiScript(officialLadderConfig(1)));
    expect(m.result.reason).toBe('hq-destroyed');
    expect(m.fireRatio).toBeGreaterThanOrEqual(0.15);
    expect(m.unitHqShare).toBeGreaterThan(0.5);
  });

  it('never fires at invisible or stale targets', () => {
    const bot = compileScript(BASIC_CAPTURE_SCRIPT);
    const e = new ArenaEngine();
    const blue = compileScript(BASIC_CAPTURE_SCRIPT);
    for (let i = 0; i < 700 && !e.state.finished; i++) {
      const view = e.getScriptState('red');
      const cmds = bot(view);
      const visible = new Set(view.visibleEnemies.map((v) => v.id));
      if (view.enemyBase) visible.add(view.enemyBase.id);
      for (const a of cmds.actions ?? []) if (a.fire?.targetId) expect(visible.has(a.fire.targetId)).toBe(true);
      e.step({ red: cmds, blue: blue(e.getScriptState('blue')) });
    }
  });
});

describe('script command schema', () => {
  it('accepts valid commands and returns a clean primitive copy', () => {
    const raw = {
      spawns: [{ nodeId: 'red-hq', unitType: 'light', extra: () => 1 }],
      actions: [{ unitId: 'u1', move: { dx: 1, dy: -2 }, fire: { targetId: 'blue-hq' } }, { unitId: 'u2', fire: { x: 10, y: 12, highArc: true } }, { unitId: 'u3', move: undefined, fire: undefined }],
      logs: ['hi', 42],
      unknown: 'ignored'
    };
    expect(sanitizeScriptCommands(raw)).toEqual({
      spawns: [{ nodeId: 'red-hq', unitType: 'light' }],
      actions: [{ unitId: 'u1', move: { dx: 1, dy: -2 }, fire: { targetId: 'blue-hq' } }, { unitId: 'u2', fire: { x: 10, y: 12, highArc: true } }, { unitId: 'u3' }],
      logs: ['hi', '42']
    });
    expect(sanitizeScriptCommands(undefined)).toEqual({});
    expect(sanitizeScriptCommands(null)).toEqual({});
  });

  it('rejects malformed commands as script errors', () => {
    const bad: unknown[] = [
      42, 'x', [], new Map(),
      { spawns: {} }, { spawns: [{ nodeId: 'a', unitType: 'tank' }] }, { spawns: [{ nodeId: 7, unitType: 'light' }] },
      { actions: [null] }, { actions: [{ unitId: '' }] }, { actions: [{ unitId: 'u', move: { dx: NaN, dy: 0 } }] },
      { actions: [{ unitId: 'u', move: { dx: Infinity, dy: 0 } }] }, { actions: [{ unitId: 'u', move: { dx: '1', dy: 0 } }] },
      { actions: [{ unitId: 'u', fire: {} }] }, { actions: [{ unitId: 'u', fire: { x: 1 } }] },
      { actions: Array.from({ length: 601 }, (_, i) => ({ unitId: `u${i}` })) },
      { logs: [{}] }, { logs: 'text' }, { actions: [{ unitId: 'u', fire: { targetId: 't', highArc: 'yes' } }] }
    ];
    for (const b of bad) expect(() => sanitizeScriptCommands(b)).toThrow(ScriptCommandError);
  });
});

describe('rigid tank bodies (zero overlap)', () => {
  it('dense spawning never overlaps: spawns are cancelled once the area is full', () => {
    const e = flatEngine(0, (s) => { s.resources.red = 1e6; });
    let last = 0, stalled = 0;
    for (let i = 0; i < 400; i++) {
      e.state.bases.red.spawnCooldown = 0;
      e.step({ red: { spawns: [{ nodeId: 'red-hq', unitType: (['light', 'medium', 'heavy'] as UnitType[])[i % 3] }] } });
      expectNoOverlap(e.state);
      const n = e.state.units.length;
      stalled = n === last ? stalled + 1 : 0; last = n;
    }
    expect(e.state.units.length).toBeGreaterThan(20);
    expect(stalled).toBeGreaterThan(10); // the ring around the HQ filled up and further spawns were refused
  });

  it('head-on charges of two blobs never interpenetrate', () => {
    const e = flatEngine(0, (s) => {
      for (let i = 0; i < 20; i++) {
        const type = (['light', 'medium', 'heavy'] as UnitType[])[i % 3];
        s.units.push(unit(`r${i}`, 'red', type, 60 + (i % 4) * 2.4, 66 + Math.floor(i / 4) * 2.4));
        s.units.push(unit(`b${i}`, 'blue', type, 84 + (i % 4) * 2.4, 66 + Math.floor(i / 4) * 2.4));
      }
    });
    expectNoOverlap(e.state);
    for (let t = 0; t < 80; t++) {
      const actions = e.state.units.map((u) => ({ unitId: u.id, move: { dx: (u.team === 'red' ? 90 : 60) - u.x, dy: 71 - u.y } }));
      e.step({ red: { actions: actions.filter((a) => a.unitId.startsWith('r')) }, blue: { actions: actions.filter((a) => a.unitId.startsWith('b')) } });
      expectNoOverlap(e.state);
    }
    // They really met in the middle and pushed against each other.
    const reds = e.state.units.filter((u) => u.team === 'red');
    expect(Math.max(...reds.map((u) => u.x))).toBeGreaterThan(70);
  });

  it('a column squeezed against a mountain wall stays separated and on passable ground', () => {
    const e = flatEngine(0, (s) => {
      for (let y = 10; y <= 140; y++) setTile(s, 82, y, 1);
      for (let i = 0; i < 24; i++) s.units.push(unit(`r${i}`, 'red', (['heavy', 'medium', 'light'] as UnitType[])[i % 3], 66 + (i % 3) * 2.5, 66 + Math.floor(i / 3) * 2.5));
    });
    for (let t = 0; t < 40; t++) {
      e.step({ red: { actions: e.state.units.map((u) => ({ unitId: u.id, move: { dx: 10, dy: (75 - u.y) * 0.3 } })) } });
      expectNoOverlap(e.state);
    }
    for (const u of e.state.units) { expect(isPassable(e.state.terrain, u.x, u.y, 0.45)).toBe(true); expect(u.x).toBeLessThan(82); }
  });

  it('tanks cannot drive into an HQ and overlapping hand-built states are separated by the solver', () => {
    const e = flatEngine(0, (s) => {
      s.units.push(unit('a', 'red', 'heavy', 70, 70), unit('b', 'blue', 'heavy', 70, 70), unit('c', 'red', 'medium', 70.3, 70.2), unit('d', 'red', 'light', 130.5, 12.5));
    });
    for (let t = 0; t < 30; t++) e.step({ red: { actions: [{ unitId: 'd', move: { dx: 138 - e.state.units.find((u) => u.id === 'd')!.x, dy: 12 - e.state.units.find((u) => u.id === 'd')!.y } }] } });
    expectNoOverlap(e.state);
    const d = e.state.units.find((u) => u.id === 'd')!;
    expect(Math.hypot(d.x - 138, d.y - 12)).toBeGreaterThanOrEqual(BASE_COLLISION_RADIUS + UNIT_CONFIGS.light.radius - 1e-2);
  });

  it('exposes collision radii, projectile speeds and terrain heights to scripts', () => {
    const view = new ArenaEngine().getScriptState('red');
    expect(view.constants.units.heavy.radius).toBe(1.1);
    expect(view.constants.units.medium.projectileSpeed).toBe(2.6);
    expect(view.constants.hqDamageMultiplier).toEqual(HQ_DAMAGE_MULTIPLIER);
    expect(view.constants.captureWeight).toEqual(CAPTURE_WEIGHT);
    expect(view.constants.terrains[1]).toMatchObject({ elevation: 2.4, coverHeight: 2.4 });
    expect(view.constants.terrains[5]).toMatchObject({ elevation: 0.9, coverHeight: 0.9 });
    expect(view.constants.ballistics.baseRadius).toBe(BASE_COLLISION_RADIUS);
    expect(view.constants.ballistics.missileLockTicks).toBe(MISSILE_LOCK_TICKS);
    expect(view.visibleProjectiles).toEqual([]);
    // Base vs field node spawn cooldowns.
    const se = new ArenaEngine(createInitialState(100, { initialUnits: false }));
    se.state.resources.red = 500;
    se.step({ red: { spawns: [{ nodeId: 'red-hq', unitType: 'light' }, { nodeId: 'node-red-safe', unitType: 'light' }] } });
    expect(se.state.bases.red.spawnCooldown).toBe(SPAWN_COOLDOWN_TICKS);
    expect(se.state.resourceNodes.find((n) => n.id === 'node-red-safe')!.spawnCooldown).toBe(NODE_SPAWN_COOLDOWN_TICKS);
  });
});

describe('cover blocks damage (3D height model)', () => {
  /** Plain arena with a one-tile mountain wall at x = 78 (y 60..90) and an always-visible blue target. */
  const coverEngine = (shooter: UnitState, targetX: number, setup?: (s: ArenaState) => void) => flatEngine(0, (s) => {
    for (let y = 60; y <= 90; y++) setTile(s, 78, y, 1);
    setup?.(s);
    s.units.push(shooter, unit('t', 'blue', 'medium', targetX, 75.5), unit('spot', 'red', 'light', targetX + 3, 70.5));
  });
  const shoot = (e: ArenaEngine, fire: Record<string, unknown> = {}) => {
    e.step({ red: { actions: [{ unitId: 'a', fire: { targetId: 't', ...fire } }] } });
    const events = [...e.state.recentAttacks.filter((a) => a.attackerId === 'a'), ...settle(e)];
    const ev = events.find((a) => a.attackerId === 'a')!;
    return { ev, damage: UNIT_CONFIGS.medium.maxHp - e.state.units.find((u) => u.id === 't')!.hp };
  };

  it('a laser is stopped on the mountain face: 0 damage, blocked, endpoint inside the wall', () => {
    const { ev, damage } = shoot(coverEngine(unit('a', 'red', 'light', 72.5, 75.5), 80.5));
    expect(damage).toBe(0);
    expect(ev).toMatchObject({ weapon: 'laser', blocked: true, damage: 0 });
    expect(ev.toX).toBeGreaterThanOrEqual(78); expect(ev.toX).toBeLessThan(79);
    expect(ev.toZ!).toBeLessThanOrEqual(TERRAIN_CONFIGS[1].coverHeight);
  });

  it('a flat shell explodes against the mountain mid-flight and its trajectory is cut there', () => {
    const e = coverEngine(unit('a', 'red', 'medium', 72.5, 75.5), 80.5);
    const { ev, damage } = shoot(e);
    expect(damage).toBe(0);
    expect(ev).toMatchObject({ weapon: 'shell', blocked: true, damage: 0 });
    expect(ev.toX).toBeGreaterThanOrEqual(78); expect(ev.toX).toBeLessThan(79);
    expect(e.state.projectiles).toHaveLength(0);
  });

  it('a high-arc lob flies over the mountain and hits the target behind it', () => {
    const lob = shoot(coverEngine(unit('a', 'red', 'medium', 72.5, 75.5), 80.5), { highArc: true });
    expect(lob.ev.blocked).toBeUndefined();
    expect(lob.damage).toBe(UNIT_CONFIGS.medium.attack);
  });

  it('a target hugging the far side of the mountain is still protected from a lob', () => {
    const { ev, damage } = shoot(coverEngine(unit('a', 'red', 'medium', 72.5, 75.5), 79.6), { highArc: true });
    expect(damage).toBe(0);
    expect(ev.blocked).toBe(true);
  });

  it('missiles arc high over the mountain; a lower highland ridge blocks low lasers aimed past it', () => {
    const missile = shoot(coverEngine(unit('a', 'red', 'heavy', 60.5, 75.5), 80.5));
    expect(missile.damage).toBeGreaterThan(0);
    expect(missile.ev.blocked).toBeUndefined();
    // Highland ridge (cover 0.9) between two plain tanks blocks the laser at muzzle height 0.65.
    const ridge = flatEngine(0, (s) => {
      for (let y = 70; y <= 80; y++) for (let x = 75; x <= 76; x++) setTile(s, x, y, 5);
      s.units.push(unit('a', 'red', 'light', 71.5, 75.5), unit('t', 'blue', 'medium', 79.5, 75.5));
    });
    ridge.step({ red: { actions: [{ unitId: 'a', fire: { targetId: 't' } }] } });
    expect(ridge.state.recentAttacks[0]).toMatchObject({ blocked: true, damage: 0 });
  });
});

describe('dodge gradient: lasers cannot be dodged, shells can, missiles barely', () => {
  it('lasers always hit a fast-moving target but deal the lowest damage per tick', () => {
    // The target circles the shooter at full light-tank speed (1.5 tiles / tick) at a 6-tile radius.
    const e = flatEngine(0, (s) => s.units.push(unit('a', 'red', 'light', 70.5, 70.5), unit('t', 'blue', 'light', 76.5, 70.5)));
    let shots = 0;
    for (let t = 0; t < 40; t++) {
      const tgt = e.state.units.find((u) => u.id === 't')!;
      const ang = Math.atan2(tgt.y - 70.5, tgt.x - 70.5) + 0.25;
      const move = { dx: 70.5 + Math.cos(ang) * 6 - tgt.x, dy: 70.5 + Math.sin(ang) * 6 - tgt.y };
      e.step({ red: { actions: [{ unitId: 'a', fire: { targetId: 't' } }] }, blue: { actions: [{ unitId: 't', move }] } });
      expect(e.state.units.find((u) => u.id === 't')!.moving).toBe(true);
      for (const a of e.state.recentAttacks) if (a.tick === e.state.tick - 1 && a.attackerId === 'a') { shots++; expect(a.damage).toBeGreaterThan(0); expect(a.missed).toBeUndefined(); }
    }
    expect(shots).toBeGreaterThanOrEqual(6);
    const dps = (t: UnitType) => UNIT_CONFIGS[t].attack / UNIT_CONFIGS[t].attackCooldown;
    expect(dps('light')).toBeLessThan(dps('medium'));
    expect(dps('light')).toBeLessThan(dps('heavy'));
    expect(UNIT_CONFIGS.light.attack).toBeLessThan(UNIT_CONFIGS.medium.attack);
  });

  const runAt = (weapon: 'medium' | 'heavy', targetType: UnitType, moving: boolean, fill: Terrain = 0) => {
    const shooterX = weapon === 'medium' ? 70.5 : 60.5, targetX = 78.5;
    const e = flatEngine(fill, (s) => s.units.push(unit('a', 'red', weapon, shooterX, 75.5), unit('t', 'blue', targetType, targetX, 75.5), unit('spot', 'red', 'light', 74.5, 68.5)));
    const move = () => ({ blue: moving ? { actions: [{ unitId: 't', move: { dx: 0, dy: 3 } }] } : {} });
    e.step({ ...move(), red: { actions: [{ unitId: 'a', fire: { targetId: 't' } }] } });
    const events = settle(e, move);
    return { damage: UNIT_CONFIGS[targetType].maxHp - (e.state.units.find((u) => u.id === 't')?.hp ?? 0), ev: events.find((a) => a.attackerId === 'a')! };
  };

  it('shells hit stationary tanks but every tank class dodges by moving sideways', () => {
    expect(runAt('medium', 'heavy', false).damage).toBeGreaterThan(0);
    for (const type of ['light', 'medium', 'heavy'] as UnitType[]) {
      const r = runAt('medium', type, true);
      expect(r.damage, type).toBe(0);
      expect(r.ev).toMatchObject({ weapon: 'shell', missed: true, damage: 0 });
    }
  });

  it('missiles: a full-speed light tank (or a medium on a road) just escapes; slow or stationary tanks are hit', () => {
    expect(runAt('heavy', 'light', true).damage).toBe(0);
    expect(runAt('heavy', 'medium', true, 2).damage).toBe(0);
    expect(runAt('heavy', 'medium', false).damage).toBeGreaterThan(0);
    expect(runAt('heavy', 'heavy', true).damage).toBeGreaterThan(0);
  });

  it('missiles lock their ground point for the final ticks; scripts see incoming projectiles', () => {
    const e = flatEngine(0, (s) => s.units.push(unit('a', 'red', 'heavy', 60.5, 75.5), unit('t', 'blue', 'light', 78.5, 75.5), unit('spot', 'red', 'light', 70.5, 68.5)));
    e.step({ red: { actions: [{ unitId: 'a', fire: { targetId: 't' } }] } });
    const p = e.state.projectiles[0];
    expect(p).toMatchObject({ weapon: 'missile', locked: false, targetId: 't' });
    let lockedAt = -1;
    while (e.state.projectiles.length) {
      const before = e.getScriptState('blue').visibleProjectiles[0];
      expect(before).toBeDefined();
      if (before.locked && lockedAt < 0) lockedAt = before.remainingTicks;
      e.step({ blue: { actions: [{ unitId: 't', move: { dx: 0, dy: 3 } }] } });
    }
    expect(lockedAt).toBe(MISSILE_LOCK_TICKS);
  });
});

describe('cover regressions from the physics review', () => {
  const ARC_FLAT_MAX_Z = 0.65 + 1.2;
  /** Plain arena, mountain tiles at the given x columns (y 40..110); blue targets are always visible via a spotter. */
  const walled = (cols: number[], extra?: (s: ArenaState) => void) => flatEngine(0, (s) => {
    for (const x of cols) for (let y = 40; y <= 110; y++) setTile(s, x, y, 1);
    extra?.(s);
  });

  it('missile splash never reaches a tank or an HQ on the other side of a 1- or 2-tile mountain', () => {
    for (const cols of [[75], [75, 76]]) {
      const eastX = 75 + cols.length + 0.5;
      const e = walled(cols, (s) => s.units.push(unit('h', 'red', 'heavy', 60.5, 75.5), unit('spot', 'red', 'light', 68.5, 70.5), unit('A', 'blue', 'medium', 74.4, 75.5), unit('B', 'blue', 'medium', eastX, 75.5)));
      e.step({ red: { actions: [{ unitId: 'h', fire: { targetId: 'A' } }] } });
      settle(e);
      expect(e.state.units.find((u) => u.id === 'A')!.hp, `${cols.length}-tile wall`).toBe(UNIT_CONFIGS.medium.maxHp - Math.round(UNIT_CONFIGS.heavy.attack * 1.6));
      expect(e.state.units.find((u) => u.id === 'B')!.hp, `${cols.length}-tile wall`).toBe(UNIT_CONFIGS.medium.maxHp);
    }
    // Control: without the wall B is inside the blast and takes splash.
    const open = flatEngine(0, (s) => s.units.push(unit('h', 'red', 'heavy', 60.5, 75.5), unit('spot', 'red', 'light', 68.5, 70.5), unit('A', 'blue', 'medium', 74.4, 75.5), unit('B', 'blue', 'medium', 76.5, 75.5)));
    open.step({ red: { actions: [{ unitId: 'h', fire: { targetId: 'A' } }] } });
    settle(open);
    expect(open.state.units.find((u) => u.id === 'B')!.hp).toBeLessThan(UNIT_CONFIGS.medium.maxHp);
    // HQ: a missile landing next to the blue HQ behind a mountain wall does not splash it; without the wall it does.
    const hqSplash = (wall: boolean) => {
      const e = flatEngine(0, (s) => {
        if (wall) for (let y = 0; y <= 30; y++) setTile(s, 134, y, 1);
        s.units.push(unit('h', 'red', 'heavy', 118.5, 12.5), unit('spot', 'red', 'light', 124.5, 18.5), unit('A', 'blue', 'light', 133.5, 12));
      });
      e.step({ red: { actions: [{ unitId: 'h', fire: { targetId: 'A' } }] } });
      settle(e);
      return HQ_MAX_HP - e.state.bases.blue.hp;
    };
    expect(hqSplash(true)).toBe(0);
    expect(hqSplash(false)).toBe(Math.round(UNIT_CONFIGS.heavy.attack * UNIT_CONFIGS.heavy.splashRatio * HQ_DAMAGE_MULTIPLIER.heavy));
  });

  it('tanks hugging a mountain are never hit "early" through it (flat shell, lob, missile)', () => {
    // Real-map repro of the reviewer's case: a flat shell at a tank tucked against a rock. The shell meets the rock
    // only 0.4 tiles from the target's centre — inside its hit cylinder — and must still do no damage.
    const real = createInitialState(3000, { initialUnits: false });
    real.units.push(unit('a', 'red', 'medium', 48.3, 19.05), unit('t', 'blue', 'medium', 52.2, 16.8));
    const re = new ArenaEngine(real);
    re.step({ red: { actions: [{ unitId: 'a', fire: { x: 52.2, y: 16.8 } }] } });
    const impact = settle(re).find((a) => a.attackerId === 'a')!;
    expect(impact.blocked).toBe(true);
    expect(Math.hypot(impact.toX - 52.2, impact.toY - 16.8)).toBeLessThan(UNIT_CONFIGS.medium.radius + UNIT_CONFIGS.medium.hitRadius);
    expect(re.state.units.find((u) => u.id === 't')!.hp).toBe(UNIT_CONFIGS.medium.maxHp);
    // Property sweep on the real map: whenever the full trajectory to a tank next to a mountain is blocked, it takes 0 damage.
    const map = createMap();
    const near: Array<[number, number]> = [];
    for (let y = 2; y < 148; y++) for (let x = 2; x < 148; x++) {
      if (!isPassable(map, x + 0.5, y + 0.5, 0.45)) continue;
      let wall = false;
      for (let dy = -2; dy <= 2 && !wall; dy++) for (let dx = -2; dx <= 2; dx++) if (map[tileIndex(x + dx, y + dy)] === 1) { wall = true; break; }
      if (wall) near.push([x + 0.5, y + 0.5]);
    }
    let seed = 20261220;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const tally = { blocked: 0, leaks: 0 };
    for (const [type, highArc] of [['medium', false], ['medium', true], ['heavy', false]] as Array<[UnitType, boolean]>) {
      for (let k = 0, shots = 0; k < 2000 && shots < 250; k++) {
        const [tx, ty] = near[Math.floor(rnd() * near.length)];
        const cfg = UNIT_CONFIGS[type], d = cfg.minRange + 1 + rnd() * (cfg.maxRange - cfg.minRange - 1), a = rnd() * Math.PI * 2;
        const sx = tx + Math.cos(a) * d, sy = ty + Math.sin(a) * d;
        if (!isPassable(map, sx, sy, 0.45)) continue;
        const st = createInitialState(3000, { initialUnits: false });
        st.units.push(unit('a', 'red', type, sx, sy), unit('t', 'blue', 'heavy', tx, ty));
        const e = new ArenaEngine(st);
        const from = { x: sx, y: sy, z: muzzleZ(map, sx, sy) }, to = { x: tx, y: ty, z: muzzleZ(map, tx, ty) };
        const dist = Math.hypot(tx - sx, ty - sy);
        const arc = type === 'heavy' ? missileArcHeight(dist) : shellArcHeight(dist, highArc, from.z, to.z);
        e.step({ red: { actions: [{ unitId: 'a', fire: { x: tx, y: ty, ...(highArc ? { highArc: true } : {}) } }] } });
        if (!e.state.projectiles.length) continue;
        shots++;
        settle(e);
        if (traceArc3D(map, from, to, arc).blocked) { tally.blocked++; if (e.state.stats.red.unitDamage > 0) tally.leaks++; }
      }
    }
    expect(tally.blocked).toBeGreaterThan(30);
    expect(tally.leaks).toBe(0);
  });

  it('an 11-tile flat shot from the plain is stopped by a 1-tile mountain; a highland shot or a high-arc lob clears it', () => {
    // Flat arcs are capped: from flat ground the shell never rises above 0.65 + 1.2.
    for (let d = 1; d <= 20; d++) expect(0.65 + shellArcHeight(d)).toBeLessThanOrEqual(ARC_FLAT_MAX_Z);
    const fire = (highland: boolean, highArc: boolean) => {
      const e = walled([75], (s) => {
        if (highland) for (let y = 74; y <= 76; y++) for (let x = 69; x <= 71; x++) setTile(s, x, y, 5);
        s.units.push(unit('a', 'red', 'medium', 70.5, 75.5), unit('t', 'blue', 'medium', 81.5, 75.5), unit('spot', 'red', 'light', 84.5, 70.5));
      });
      e.step({ red: { actions: [{ unitId: 'a', fire: { targetId: 't', ...(highArc ? { highArc: true } : {}) } }] } });
      const events = settle(e);
      return { ev: events.find((a) => a.attackerId === 'a')!, damage: UNIT_CONFIGS.medium.maxHp - e.state.units.find((u) => u.id === 't')!.hp };
    };
    const flat = fire(false, false);
    expect(flat.ev).toMatchObject({ blocked: true, damage: 0 });
    expect(flat.ev.toX).toBeGreaterThanOrEqual(75); expect(flat.ev.toX).toBeLessThan(76);
    const fromHighland = fire(true, false);
    expect(fromHighland.ev.blocked).toBeUndefined();
    expect(fromHighland.damage).toBe(Math.round(UNIT_CONFIGS.medium.attack * TERRAIN_CONFIGS[5].attackMultiplier));
    const lob = fire(false, true);
    expect(lob.ev.blocked).toBeUndefined();
    expect(lob.damage).toBe(UNIT_CONFIGS.medium.attack);
  });

  it('with 2-tick missile lock, a road-boosted light tank fleeing on lock escapes; one tick late or a flat-ground medium is splashed', () => {
    const flee = (unitType: UnitType, terrain: Terrain, delay: number) => {
      const e = flatEngine(terrain, (s) => s.units.push(unit('h', 'red', 'heavy', 60.5, 75.5), unit('t', 'blue', unitType, 78.5, 75.5), unit('spot', 'red', 'light', 70.5, 68.5)));
      e.step({ red: { actions: [{ unitId: 'h', fire: { targetId: 't' } }] } });
      let lockedSeen = -1, t = 0;
      while (e.state.projectiles.length && t++ < 40) {
        const incoming = e.getScriptState('blue').visibleProjectiles[0];
        if (incoming?.locked && lockedSeen < 0) lockedSeen = t;
        const run = lockedSeen >= 0 && t >= lockedSeen + delay;
        e.step({ blue: run ? { actions: [{ unitId: 't', move: { dx: 0, dy: 3 } }] } : {} });
      }
      expect(lockedSeen).toBeGreaterThan(0);
      return UNIT_CONFIGS[unitType].maxHp - e.state.units.find((u) => u.id === 't')!.hp;
    };
    expect(flee('light', 2, 0)).toBe(0);
    expect(flee('light', 2, 1)).toBe(Math.round(UNIT_CONFIGS.heavy.attack * UNIT_CONFIGS.heavy.splashRatio * MATCHUPS.heavy.light));
    expect(flee('medium', 0, 0)).toBe(Math.round(UNIT_CONFIGS.heavy.attack * UNIT_CONFIGS.heavy.splashRatio * MATCHUPS.heavy.medium));
    expect(UNIT_CONFIGS.heavy.splashRadius).toBe(2.2);
    expect(UNIT_CONFIGS.medium.hitRadius).toBe(0.55);
  });
});

describe('AI prompt skeleton template', () => {
  it('compiles like the Worker sandbox and plays a full match with schema-valid commands (no script errors)', () => {
    const lines = SCRIPT_TEMPLATE.split('\n').length;
    expect(lines).toBeGreaterThanOrEqual(25);
    expect(lines).toBeLessThanOrEqual(35);
    // Same compile path as apps/web/src/scriptWorker.ts: sandbox object as `self`, network / timers shadowed.
    const blockedNames = ['globalThis', 'window', 'postMessage', 'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'setTimeout', 'setInterval', 'navigator', 'location'];
    const compileSandboxed = (code: string) => {
      const sandbox = Object.create(null) as { onTick?: unknown };
      const fn = new Function('self', ...blockedNames, `${code}\n;return self.onTick ?? (typeof onTick === 'function' ? onTick : undefined);`);
      const handler = fn(sandbox, ...blockedNames.map((n) => () => { throw new Error(`${n} blocked`); }));
      expect(typeof handler).toBe('function');
      return handler as (s: ScriptState) => unknown;
    };
    for (const side of ['red', 'blue'] as Team[]) {
      const template = compileSandboxed(SCRIPT_TEMPLATE), official = compileScript(BASIC_CAPTURE_SCRIPT);
      const e = new ArenaEngine();
      let maxMs = 0, issued = 0;
      while (!e.state.finished) {
        const commands: Partial<Record<Team, ScriptCommands>> = {};
        for (const team of ['red', 'blue'] as Team[]) {
          const view = e.getScriptState(team);
          if (team === side) {
            const t0 = performance.now();
            const raw = template(view);
            maxMs = Math.max(maxMs, performance.now() - t0);
            commands[team] = sanitizeScriptCommands(raw); // throws on any schema violation
            issued += commands[team]!.actions?.length ?? 0;
          } else commands[team] = official(view) as ScriptCommands;
        }
        e.step(commands);
      }
      expect(e.state.endReason).not.toBe('script-error');
      expect(issued).toBeGreaterThan(100);
      expect(e.state.stats[side].shots.laser + e.state.stats[side].shots.shell + e.state.stats[side].shots.missile).toBeGreaterThan(20);
      expect(maxMs).toBeLessThan(25);
    }
  });

  it('ignores prototype keys in spawn unitType and inherited properties in sanitizeScriptCommands', () => {
    const engine = new ArenaEngine();
    const beforeCount = engine.state.units.length;
    const beforeResources = engine.state.resources.red;
    engine.step({
      red: {
        spawns: [{ nodeId: engine.state.bases.red.id, unitType: 'toString' as unknown as 'light' }],
      },
    });
    expect(engine.state.units.length).toBe(beforeCount);
    expect(engine.state.resources.red).toBeGreaterThanOrEqual(beforeResources);

    expect(() => sanitizeScriptCommands({ spawns: [{ nodeId: 'red-hq', unitType: 'toString' }] })).toThrow();
  });
});
