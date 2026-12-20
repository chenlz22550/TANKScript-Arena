// @model stepfun/step-5[1m]
// @effort max
// @date 2026-12-20
// @script 玄甲潮汐
// 独立实现：地形流场、三兵种协同、经济扩张、集火与导弹闪避。
const M = 150;
const TAU = Math.PI * 2;
const mem = {
  team: null, nodes: null, roles: null, terrain: new Uint8Array(M * M), tc: null,
  fields: new Map(), lastFieldTick: -1, units: new Map(),
  defenseUntil: -999, defensePoint: null, enemyX: 0, enemyY: 0, lastBaseHp: 3600
};
const NODE_LAYOUT = [
  ['node-red-safe', 28, 120, 'safe', 0],
  ['node-red-lower', 60, 132, 'expansion', 1],
  ['node-red-upper', 32, 34, 'flank', 2],
  ['node-red-front', 58, 92, 'front', 2],
  ['node-core', 75, 75, 'core', 4],
  ['node-blue-front', 92, 58, 'front', 2],
  ['node-blue-lower', 118, 116, 'flank', 2],
  ['node-blue-upper', 90, 18, 'expansion', 1],
  ['node-blue-safe', 122, 30, 'safe', 0]
];
const DX = [1, -1, 0, 0, 1, 1, -1, -1];
const DY = [0, 0, 1, -1, 1, -1, 1, -1];
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const hash = (s) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967295;
};
function setup(state) {
  if (mem.team === state.team) return;
  const blue = state.team === 'blue';
  mem.team = state.team;
  mem.nodes = {};
  for (const a of NODE_LAYOUT) {
    const id = a[0];
    mem.nodes[id] = {
      id,
      x: blue && id !== 'node-core' ? 150 - a[1] : a[1],
      y: blue && id !== 'node-core' ? 150 - a[2] : a[2],
      kind: a[3],
      value: a[4],
      owner: id.endsWith('red-safe') ? 'red' : id.endsWith('blue-safe') ? 'blue' : 'neutral',
      seen: -1000
    };
  }
  mem.roles = {
    safe: blue ? 'node-blue-safe' : 'node-red-safe',
    lower: blue ? 'node-blue-upper' : 'node-red-lower',
    flank: blue ? 'node-blue-lower' : 'node-red-upper',
    front: blue ? 'node-blue-front' : 'node-red-front',
    core: 'node-core',
    enemyFront: blue ? 'node-red-front' : 'node-blue-front',
    enemyLower: blue ? 'node-red-lower' : 'node-blue-upper',
    enemySafe: blue ? 'node-red-safe' : 'node-blue-safe'
  };
  mem.fields.clear();
}
function openCell(i) { return mem.terrain[i] !== 2; }
function fieldCost(v) {
  if (v === 2) return 65535;
  if (!v) return 4;
  if (v === 4) return 2;
  if (v === 3) return 5;
  if (v === 6) return 5;
  if (v === 5) return 8;
  return 4;
}
function ensureField(gx, gy, tick) {
  gx = clamp(Math.floor(gx), 1, M - 2);
  gy = clamp(Math.floor(gy), 1, M - 2);
  const key = gy * M + gx;
  let f = mem.fields.get(key);
  if (f && tick - f.tick < 16) return f;
  if (tick - mem.lastFieldTick < 1) return f || null;
  mem.lastFieldTick = tick;

  const d = new Int32Array(M * M);
  d.fill(-1);
  const hi = [], lo = [];

  const put = (idx, cost) => {
    hi.push(cost);
    lo.push(idx);
    let i = hi.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hi[p] <= cost) break;
      hi[i] = hi[p];
      lo[i] = lo[p];
      i = p;
    }
    hi[i] = cost;
    lo[i] = idx;
  };

  const pop = () => {
    const idx = lo[0], cost = hi[0];
    const lastC = hi.pop(), lastI = lo.pop();
    if (hi.length) {
      let i = 0;
      while (true) {
        let c = i * 2 + 1;
        if (c >= hi.length) break;
        if (c + 1 < hi.length && hi[c + 1] < hi[c]) c++;
        if (hi[c] >= lastC) break;
        hi[i] = hi[c];
        lo[i] = lo[c];
        i = c;
      }
      hi[i] = lastC;
      lo[i] = lastI;
    }
    return { idx, cost };
  };

  put(key, 0);
  d[key] = 0;
  while (hi.length) {
    const item = pop(), at = item.idx, cost = item.cost;
    if (d[at] !== cost) continue;
    const x = at % M, y = (at - x) / M;
    for (let k = 0; k < 8; k++) {
      const diag = k >= 4;
      const nx = x + DX[k], ny = y + DY[k];
      if (nx < 1 || ny < 1 || nx >= M - 1 || ny >= M - 1) continue;
      const ni = ny * M + nx;
      if (!openCell(ni)) continue;
      if (diag && (!openCell(y * M + nx) || !openCell(ny * M + x))) continue;
      const step = diag ? 6 : 4;
      const nc = cost + step * (fieldCost(mem.terrain[ni]) / 4);
      if (d[ni] < 0 || nc < d[ni]) {
        d[ni] = nc;
        put(ni, nc);
      }
    }
  }

  f = { d, tick };
  mem.fields.set(key, f);
  if (mem.fields.size > 16) {
    let oldestKey = -1, oldest = null;
    for (const entry of mem.fields.entries()) {
      if (!oldest || entry[1].tick < oldest.tick) {
        oldestKey = entry[0];
        oldest = entry[1];
      }
    }
    if (oldestKey >= 0) mem.fields.delete(oldestKey);
  }
  return f;
}
function lineOpen(ax, ay, bx, by, radius) {
  const dx = bx - ax, dy = by - ay;
  const n = Math.max(1, Math.ceil(Math.hypot(dx, dy) / Math.max(0.5, radius)));
  for (let k = 1; k < n; k++) {
    const p = k / n;
    const x = Math.floor(ax + dx * p), y = Math.floor(ay + dy * p);
    if (x < 1 || y < 1 || x >= M - 1 || y >= M - 1) return false;
    if (mem.terrain[y * M + x] === 2) return false;
  }
  return true;
}
function nav(u, gx, gy, tick) {
  let dx = gx - u.x, dy = gy - u.y, dd = Math.hypot(dx, dy);
  if (dd < 0.001) return { dx: 0, dy: 0 };
  let f = null;
  if (dd > 8) f = ensureField(gx, gy, tick);
  if (!f || dd < 8) return { dx: dx / dd, dy: dy / dd };

  const x = clamp(Math.floor(u.x), 1, M - 2);
  const y = clamp(Math.floor(u.y), 1, M - 2);
  const here = y * M + x;
  let best = here;
  let score = (f.d[here] < 0 ? 1e7 : f.d[here]) * 1.04;

  for (let k = 0; k < 8; k++) {
    const nx = x + DX[k], ny = y + DY[k];
    if (nx < 1 || ny < 1 || nx >= M - 1 || ny >= M - 1) continue;
    const ni = ny * M + nx, dv = f.d[ni];
    if (dv < 0 || !openCell(ni)) continue;
    const sc = dv + Math.hypot(nx + 0.5 - gx, ny + 0.5 - gy) * 0.12;
    if (sc < score) {
      score = sc;
      best = ni;
    }
  }

  if (best === here) {
    if (!lineOpen(u.x, u.y, gx, gy, 0.9)) {
      const a = Math.atan2(dy, dx) + (hash(u.id) > 0.5 ? 1.35 : -1.35);
      return { dx: Math.cos(a), dy: Math.sin(a) };
    }
  } else {
    const bx = best % M + 0.5;
    const by = (best - best % M) / M + 0.5;
    dx = bx - u.x;
    dy = by - u.y;
    dd = Math.hypot(dx, dy) || 1;
  }
  return { dx: dx / dd, dy: dy / dd };
}
function shotClear(u, e, cfg, highArc) {
  const dx = e.x - u.x, dy = e.y - u.y, d = Math.hypot(dx, dy);
  if (d < 0.01) return true;
  const tu = mem.tc[u.terrain] || mem.tc[0];
  const te = mem.tc[e.terrain] || mem.tc[0];
  const z0 = tu.elevation + 0.65;
  const z3 = te.elevation + (cfg.weapon === 'laser' ? 1.05 : 0.65);
  let arc = 0;

  if (cfg.weapon === 'shell') {
    highArc = highArc === true;
    arc = highArc
      ? Math.max(3.2, d * 0.5)
      : Math.min(1.2, Math.max(0.3, (d - 3) * 0.12)) + Math.max(0, z0 - z3) * 0.5;
  } else if (cfg.weapon === 'missile') {
    arc = Math.min(18, Math.max(8, d * 0.42));
  }

  const n = Math.max(2, Math.ceil(d / 0.45));
  for (let k = 1; k < n; k++) {
    const p = k / n;
    const x = Math.floor(u.x + dx * p);
    const y = Math.floor(u.y + dy * p);
    if (x < 1 || y < 1 || x >= M - 1 || y >= M - 1) return false;
    const v = mem.terrain[y * M + x];
    if (!v || v === 2) continue;
    const tc = mem.tc[v - 1];
    const z = z0 + (z3 - z0) * p + (arc ? 4 * arc * p * (1 - p) : 0);
    if (z <= tc.coverHeight) {
      const near0 = Math.hypot(u.x + dx * p - u.x, u.y + dy * p - u.y) < 0.34;
      const near1 = Math.hypot(e.x - dx * p, e.y - dy * p) < 0.34;
      if (!near0 && !near1) return false;
    }
  }
  return true;
}
function node(nid) { return mem.nodes[nid]; }
function pickSpawnType(state, counts) {
  const total = state.myUnits.length + counts.issued;
  if (state.tick > 600) {
    const heavyWant = total < 35 ? 2 : Math.floor(total * 0.27);
    if (counts.heavy < heavyWant) return 'heavy';
    if (counts.light < Math.floor(total * 0.30)) return 'light';
    return 'medium';
  }
  const q = ['medium', 'medium', 'light', 'medium', 'heavy', 'medium', 'medium'];
  return q[counts.issued % q.length];
}
function spawnCommands(state, defense) {
  if (state.myUnits.length >= state.unitCap) return [];

  const owned = state.visibleResourceNodes.filter(n => n.owner === state.team && n.canSpawn);
  const rank = n => n.kind === 'front' ? 0 : n.kind === 'core' ? 1 : n.kind === 'flank' ? 2 : n.kind === 'expansion' ? 3 : 4;
  owned.sort((a, b) =>
    rank(a) - rank(b) ||
    Math.hypot(a.x - mem.enemyX, a.y - mem.enemyY) -
    Math.hypot(b.x - mem.enemyX, b.y - mem.enemyY)
  );

  const out = [];
  const counts = { light: 0, medium: 0, heavy: 0, issued: 0 };
  let money = state.resources;
  let baseUsed = false, guards = 0, mediumGuard = false;

  for (const u of state.myUnits) {
    counts[u.type]++;
    const r = mem.units.get(u.id);
    if (r && r.role === 'guard') {
      guards++;
      if (u.type === 'medium') mediumGuard = true;
    }
  }

  if (guards < 1 && state.myBase.spawnCooldown <= 0 && state.tick > 900 && state.tick < 2000) {
    const type = guards === 0 || !mediumGuard ? 'medium' : 'light';
    const cost = state.constants.units[type].cost;
    if (money >= cost) {
      out.push({ nodeId: state.myBase.id, unitType: type });
      money -= cost;
      counts[type]++;
      baseUsed = true;
    }
  }

  const points = state.myBase.spawnCooldown <= 0 && !baseUsed
    ? (defense ? [state.myBase].concat(owned) : owned.concat(state.myBase))
    : owned;

  for (const p of points) {
    if (state.myUnits.length + out.length >= state.unitCap) break;
    const type = pickSpawnType(state, counts);
    const cost = state.constants.units[type].cost;
    if (money < cost) {
      if (state.tick < 180 && state.myUnits.length + out.length < 12 && money >= state.constants.units.light.cost) {
        out.push({ nodeId: p.id, unitType: 'light' });
        money -= state.constants.units.light.cost;
        counts.light++;
        counts.issued++;
      }
      continue;
    }
    out.push({ nodeId: p.id, unitType: type });
    money -= cost;
    counts[type]++;
    counts.issued++;
  }
  return out;
}
function chooseTarget(u, cfg, state, hq, range) {
  let best = null, bestScore = -1e9;
  const prev = mem.units.get(u.id);
  const shots = [];

  for (const e of state.visibleEnemies) {
    const dx = e.x - u.x, dy = e.y - u.y, d = Math.hypot(dx, dy);
    if (d < cfg.minRange - 0.05 || d > range + 0.05) continue;

    const dmg = cfg.attack *
      state.constants.matchups[u.type][e.type] *
      state.constants.terrains[e.terrain].damageTakenMultiplier;
    const hp = Math.max(1, e.hp);
    const enemyCounter = state.constants.matchups[e.type][u.type];

    let score = dmg *
      (0.75 + 1.15 * (1 - hp / e.maxHp)) *
      (1 + enemyCounter * 0.34) /
      (1 + d * 0.05);

    if (dmg >= hp) score *= 1.65;
    if (e.type === 'heavy' && u.type === 'light') score *= 1.20;
    if (e.type === 'light' && u.type === 'medium') score *= 1.15;

    if (cfg.weapon === 'missile') {
      let crowd = 0;
      for (const o of state.visibleEnemies) {
        if (o.id !== e.id && Math.hypot(o.x - e.x, o.y - e.y) <= 3) crowd++;
      }
      score *= 1 + crowd * 0.35;
    }

    if (Math.hypot(e.x - state.myBase.x, e.y - state.myBase.y) < 16) score *= 1.8;
    for (const n of Object.values(mem.nodes)) {
      if (n.owner !== state.team && Math.hypot(e.x - n.x, e.y - n.y) < 7) score *= 1.25;
    }

    if (score > bestScore) {
      bestScore = score;
      best = e;
    }
    shots.push({ e, score, arc: false });
  }

  if (cfg.weapon !== 'missile') {
    shots.sort((a, b) => b.score - a.score);
    best = null;
    for (let i = 0; i < Math.min(8, shots.length); i++) {
      const q = shots[i];
      if (shotClear(u, q.e, cfg, false)) {
        best = q.e;
        break;
      }
      if (cfg.weapon === 'shell' && shotClear(u, q.e, cfg, true)) {
        best = q.e;
        q.arc = true;
        break;
      }
    }
    if (best && cfg.weapon === 'shell') {
      for (const q of shots) {
        if (q.e === best) {
          prev.arc = q.arc;
          break;
        }
      }
    } else if (prev) prev.arc = false;
  } else if (prev) {
    prev.arc = false;
  }

  if (!best) {
    const dh = Math.hypot(hq.x - u.x, hq.y - u.y);
    if (dh <= range + 2.4 && dh >= cfg.minRange &&
        shotClear(u, { x: hq.x, y: hq.y, terrain: 0 }, cfg, false)) {
      best = { id: hq.id, x: hq.x, y: hq.y, hq: true };
    }
  }
  return best;
}
function findThreat(u, cfg, state) {
  let threat = null, urgency = 0;
  const lockTicks = state.constants.ballistics.missileLockTicks || 3;

  for (const p of state.visibleProjectiles) {
    if (!p.locked && p.remainingTicks > lockTicks + 1) continue;
    const d = Math.hypot(p.toX - u.x, p.toY - u.y);
    const danger = p.splashRadius + p.hitRadius + cfg.radius + 0.35;
    if (d > danger + Math.max(0, p.remainingTicks - 1) * cfg.speed) continue;
    const s = danger - d + Math.max(0, 5 - p.remainingTicks);
    if (s > urgency) {
      urgency = s;
      threat = p;
    }
  }
  return threat;
}
function onTick(state) {
  setup(state);
  mem.tc = state.constants.terrains;
  const C = state.constants.units;
  const hq = state.enemyBase || {
    id: state.team === 'red' ? 'blue-hq' : 'red-hq',
    x: state.mapSize - state.myBase.x,
    y: state.mapSize - state.myBase.y
  };

  mem.enemyX = hq.x;
  mem.enemyY = hq.y;

  for (const t of state.newlyExploredTiles) {
    if (t[0] >= 0 && t[1] >= 0 && t[0] < M && t[1] < M) {
      mem.terrain[t[1] * M + t[0]] = t[2] + 1;
    }
  }

  for (const n of state.visibleResourceNodes) {
    const q = node(n.id);
    if (q) {
      q.owner = n.owner;
      q.captureProgress = n.captureProgress;
      q.seen = state.tick;
      q.view = n;
    }
  }

  const alive = new Set();
  for (const u of state.myUnits) {
    alive.add(u.id);
    if (!mem.units.has(u.id)) mem.units.set(u.id, {});
  }
  for (const id of mem.units.keys()) {
    if (!alive.has(id)) mem.units.delete(id);
  }

  const sorted = state.myUnits.slice().sort((a, b) => a.id.localeCompare(b.id));
  let guardCount = 0, guardLight = false;
  let economyCount = 0, flankCount = 0, raiderCount = 0;

  for (const u of sorted) {
    const meta = mem.units.get(u.id);
    if (meta.role === 'guard') {
      guardCount++;
      if (u.type === 'light') guardLight = true;
    }
    if (u.type === 'light' && meta.role === 'economy') economyCount++;
    if (u.type === 'light' && meta.role === 'flank') flankCount++;
    if (u.type === 'light' && meta.role === 'raider') raiderCount++;

    if (!meta.role) {
      if (u.type === 'light') {
        if (state.tick > 900 && guardCount < 1 && !guardLight) meta.role = 'guard';
        else if (economyCount === 0 && state.tick < 135) meta.role = 'economy';
        else if (flankCount === 0 && state.tick < 350) meta.role = 'flank';
        else if (state.tick > 120 && state.tick < 350 && flankCount < 1 && node(mem.roles.flank).owner !== state.team) meta.role = 'flank';
        else if (state.tick > 60 && raiderCount < 4 && node(mem.roles.front).owner === state.team) meta.role = 'raider';
        else meta.role = 'main';

        if (meta.role === 'guard') { guardCount++; guardLight = true; }
        if (meta.role === 'economy') economyCount++;
        if (meta.role === 'flank') flankCount++;
        if (meta.role === 'raider') raiderCount++;
      } else if (u.type === 'medium' && state.tick > 900 && guardCount < 1) {
        meta.role = 'guard';
      } else {
        meta.role = u.type === 'heavy' ? 'artillery' : 'main';
      }
      if (meta.role === 'guard') guardCount++;
    }
  }

  const baseEnemies = state.visibleEnemies.filter(e =>
    Math.hypot(e.x - state.myBase.x, e.y - state.myBase.y) < 36
  );

  if (baseEnemies.length) {
    let px = 0, py = 0;
    for (const e of baseEnemies) {
      px += e.x;
      py += e.y;
    }
    mem.defensePoint = { x: px / baseEnemies.length, y: py / baseEnemies.length };
    mem.defenseUntil = state.tick + 28;
  }

  if (state.myBase.hp < mem.lastBaseHp - 0.5) mem.defenseUntil = state.tick + 45;
  mem.lastBaseHp = state.myBase.hp;

  const activeDefense = state.tick <= mem.defenseUntil && !!mem.defensePoint;
  const defenders = new Set();

  if (activeDefense) {
    const order = state.myUnits.slice().sort((a, b) => {
      const aa = a.type === 'heavy' ? 1.2 : a.type === 'light' ? 0.92 : 1;
      const bb = b.type === 'heavy' ? 1.2 : b.type === 'light' ? 0.92 : 1;
      return Math.hypot(a.x - state.myBase.x, a.y - state.myBase.y) * aa -
             Math.hypot(b.x - state.myBase.x, b.y - state.myBase.y) * bb;
    });
    const critical = state.myBase.hp < state.myBase.maxHp * 0.65;
    const need = critical
      ? clamp(baseEnemies.length + 1, 3, 6)
      : clamp(Math.ceil(baseEnemies.length * 0.65), 1, 3);
    for (let i = 0; i < Math.min(need, order.length); i++) defenders.add(order[i].id);
  }

  let mainId = mem.roles.front;
  if (node(mem.roles.front).owner === state.team) mainId = mem.roles.enemyFront;
  if (node(mem.roles.enemyFront).owner === state.team) mainId = '__hq';
  if (state.myBase.hp < state.myBase.maxHp * 0.55 && state.myBase.hp < hq.hp * 0.85) {
    mainId = '__hq';
  }

  const spawns = spawnCommands(state, activeDefense);
  const actions = [];

  for (const u of sorted) {
    const cfg = C[u.type];
    const meta = mem.units.get(u.id);
    const uc = mem.tc[u.terrain] || mem.tc[0];
    const range = cfg.maxRange + uc.rangeBonus;

    let target = chooseTarget(u, cfg, state, hq, range);
    if (target) meta.aim = target.id;
    else meta.aim = null;

    let closeThreat = null;
    if (!target && u.type === 'heavy') {
      let nearest = 8;
      for (const e of state.visibleEnemies) {
        const d = Math.hypot(e.x - u.x, e.y - u.y);
        if (d < nearest) {
          nearest = d;
          closeThreat = e;
        }
      }
    }

    let gx = hq.x, gy = hq.y, stand = 0, goalNode = null;

    if (defenders.has(u.id) && activeDefense) {
      const dp = mem.defensePoint;
      let be = dp, bd = Infinity;
      for (const e of baseEnemies) {
        const d = Math.hypot(e.x - dp.x, e.y - dp.y);
        if (d < bd) {
          bd = d;
          be = e;
        }
      }
      const dx = be.x - state.myBase.x, dy = be.y - state.myBase.y;
      const db = Math.hypot(dx, dy) || 1;
      const rr = clamp(db * 0.58, 6.5, 20);
      gx = state.myBase.x + dx / db * rr;
      gy = state.myBase.y + dy / db * rr;
    } else if (meta.role === 'guard') {
      const safe = node(mem.roles.safe), front = node(mem.roles.front);
      const dx = front.x - safe.x, dy = front.y - safe.y;
      const dd = Math.hypot(dx, dy) || 1;
      const rr = 9 + hash(u.id + 'g') * 3;
      gx = safe.x + dx / dd * rr;
      gy = safe.y + dy / dd * rr;
    } else if (mainId === '__hq') {
      const a = Math.atan2(u.y - hq.y, u.x - hq.x);
      stand = u.type === 'heavy' ? 19.5 : u.type === 'medium' ? 11.7 : 9;
      gx = hq.x + Math.cos(a) * stand;
      gy = hq.y + Math.sin(a) * stand;
    } else if (meta.role === 'raider') {
      const a = Math.atan2(u.y - hq.y, u.x - hq.x);
      stand = 9;
      gx = hq.x + Math.cos(a) * stand;
      gy = hq.y + Math.sin(a) * stand;
    } else if (meta.role === 'economy' && node(mem.roles.lower).owner !== state.team) {
      goalNode = node(mem.roles.lower);
      gx = goalNode.x;
      gy = goalNode.y;
    } else if (meta.role === 'flank') {
      if (node(mem.roles.flank).owner !== state.team) {
        goalNode = node(mem.roles.flank);
        gx = goalNode.x;
        gy = goalNode.y;
      } else if (node(mem.roles.enemyLower).owner !== state.team && state.tick < 1650) {
        goalNode = node(mem.roles.enemyLower);
        gx = goalNode.x;
        gy = goalNode.y;
      } else {
        const safe = node(mem.roles.enemySafe);
        if (safe.owner !== state.team) {
          goalNode = safe;
          gx = safe.x;
          gy = safe.y;
        } else {
          const a = Math.atan2(u.y - hq.y, u.x - hq.x);
          stand = 9;
          gx = hq.x + Math.cos(a) * stand;
          gy = hq.y + Math.sin(a) * stand;
        }
      }
    } else if (meta.role === 'artillery' && state.tick > 300 &&
               node(mem.roles.core).owner === state.team &&
               (mainId === mem.roles.core || mainId === mem.roles.enemyFront)) {
      goalNode = node(mem.roles.core);
      const a = Math.atan2(hq.y - goalNode.y, hq.x - goalNode.x);
      gx = goalNode.x + Math.cos(a) * 7.5;
      gy = goalNode.y + Math.sin(a) * 7.5;
    } else {
      goalNode = mainId === '__hq' ? null : node(mainId);
      if (goalNode) {
        gx = goalNode.x;
        gy = goalNode.y;
      }
    }

    if (goalNode) {
      const aa = hash(u.id) * TAU;
      const rr = goalNode.owner === state.team
        ? 3.4 + hash(u.id + 'r') * 1.3
        : 1.2 + hash(u.id + 'r') * 2.3;
      gx += Math.cos(aa) * rr;
      gy += Math.sin(aa) * rr;
    }

    let move = null, fire = null;
    const hqDistance = Math.hypot(hq.x - u.x, hq.y - u.y);
    const baseShot = stand > 0 &&
      hqDistance >= cfg.minRange &&
      hqDistance <= range + 2.4 &&
      shotClear(u, { x: hq.x, y: hq.y, terrain: 0 }, cfg, false);

    if (target) {
      const d = Math.hypot(target.x - u.x, target.y - u.y);

      if (u.attackCooldown <= 0) {
        if (baseShot) {
          fire = { targetId: hq.id };
        } else if (!target.hq && u.type === 'medium' &&
                   Math.hypot(target.vx || 0, target.vy || 0) > 0.08) {
          const speed = meta.arc ? 1.1 : cfg.projectileSpeed;
          let px = target.x, py = target.y;
          for (let k = 0; k < 2; k++) {
            const dd = Math.hypot(px - u.x, py - u.y);
            px = target.x + target.vx * Math.max(1, Math.ceil(dd / speed));
            py = target.y + target.vy * Math.max(1, Math.ceil(dd / speed));
          }
          fire = meta.arc ? { x: px, y: py, highArc: true } : { x: px, y: py };
        } else if (meta.arc && u.type === 'medium') {
          fire = { targetId: target.id, highArc: true };
        } else {
          fire = { targetId: target.id };
        }
      }

      const nx = (target.x - u.x) / (d || 1);
      const ny = (target.y - u.y) / (d || 1);
      const inCombatSpace = defenders.has(u.id) ||
        meta.role === 'guard' ||
        mainId === '__hq' ||
        (goalNode && goalNode.owner === state.team &&
         Math.hypot(goalNode.x - u.x, goalNode.y - u.y) < 12);

      if (u.type === 'heavy' && d < cfg.minRange + 1) {
        move = { dx: -nx, dy: -ny };
      } else if (u.type !== 'heavy' &&
                 d < cfg.radius + state.constants.units[target.type || 'medium'].radius + 0.35) {
        move = { dx: -nx * 0.7 - ny * 0.7, dy: -ny * 0.7 + nx * 0.7 };
      } else if (inCombatSpace && u.type === 'light') {
        const side = hash(u.id) > 0.5 ? 1 : -1;
        if (d < 5.3 && u.hp >= u.maxHp * 0.42) {
          move = {
            dx: -nx * 0.9 - ny * side * 0.35,
            dy: -ny * 0.9 + nx * side * 0.35
          };
        } else {
          const radial = d < 5.3 ? 0.75 : d > 7.7 ? -0.4 : 0;
          move = {
            dx: nx * radial - ny * side * 0.9,
            dy: ny * radial + nx * side * 0.9
          };
        }
      } else if (inCombatSpace && u.type === 'medium') {
        if (d < 6.2 && d > 0.01) move = { dx: -nx, dy: -ny };
        else if (d > 10 && d > 0.01) move = { dx: nx, dy: ny };
      } else if (inCombatSpace && u.type === 'heavy') {
        if (d < 11 && d > 0.01) move = { dx: -nx, dy: -ny };
        else if (d > 18.5 && d > 0.01) move = { dx: nx, dy: ny };
      }
    }

    if (closeThreat) {
      const dx = u.x - closeThreat.x, dy = u.y - closeThreat.y;
      const d = Math.hypot(dx, dy) || 1;
      move = { dx: dx / d, dy: dy / d };
    }

    const threat = findThreat(u, cfg, state);
    if (threat) {
      let dx = u.x - threat.toX, dy = u.y - threat.toY;
      let d = Math.hypot(dx, dy);
      if (d < 0.01) { dx = 1; dy = 0; d = 1; }
      move = {
        dx: dx / d * 0.86 - dy / d * 0.5,
        dy: dy / d * 0.86 + dx / d * 0.5
      };
    }

    if (u.hp < 18 && meta.role !== 'raider' && target &&
        Math.hypot(target.x - u.x, target.y - u.y) > range + 3 &&
        !defenders.has(u.id)) {
      const safe = node(mem.roles.safe);
      const a = Math.atan2(safe.y - u.y, safe.x - u.x);
      move = { dx: Math.cos(a), dy: Math.sin(a) };
    } else if (!move) {
      const dv = nav(u, gx, gy, state.tick);
      if (goalNode &&
          Math.hypot(goalNode.x - u.x, goalNode.y - u.y) < 3 &&
          goalNode.owner === state.team &&
          meta.role === 'main') {
        move = null;
      } else {
        move = { dx: dv.dx, dy: dv.dy };
      }
    }

    let sx = 0, sy = 0;
    if (move) {
      for (const o of state.myUnits) {
        if (o.id === u.id) continue;
        const dx = u.x - o.x, dy = u.y - o.y;
        const d2 = dx * dx + dy * dy;
        const lim = cfg.radius + state.constants.units[o.type].radius + 1.25;
        if (d2 < lim * lim && d2 > 0.0001) {
          const d = Math.sqrt(d2);
          const w = (lim - d) / lim;
          sx += dx / d * w;
          sy += dy / d * w;
        }
      }

      let mx = move.dx + sx * 1.3;
      let my = move.dy + sy * 1.3;
      let ml = Math.hypot(mx, my);
      if (ml < 0.01) {
        mx = move.dx;
        my = move.dy;
        ml = Math.hypot(mx, my) || 1;
      }
      move = { dx: mx / ml, dy: my / ml };

      if (Math.abs(meta.x - u.x) + Math.abs(meta.y - u.y) < 0.04) {
        meta.stuck = (meta.stuck || 0) + 1;
      } else {
        meta.stuck = 0;
      }
      if (meta.stuck > 4) {
        const a = Math.atan2(my, mx) + (hash(u.id) > 0.5 ? 1.25 : -1.25);
        move = { dx: Math.cos(a), dy: Math.sin(a) };
        meta.stuck = 0;
      }
    }

    meta.x = u.x;
    meta.y = u.y;

    const action = { unitId: u.id };
    if (move && (move.dx || move.dy)) action.move = { dx: move.dx, dy: move.dy };
    if (fire) action.fire = fire;
    if (action.move || action.fire) actions.push(action);
  }

  return {
    spawns,
    actions,
    logs: state.tick % 500 === 0
      ? ['单位 ' + state.myUnits.length + ' / 资源 ' + Math.floor(state.resources)]
      : []
  };
}
