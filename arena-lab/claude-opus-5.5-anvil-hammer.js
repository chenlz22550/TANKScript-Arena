// @model Claude Opus 5.5
// @effort high
// @date 2026-12-20
// @script 铁砧与锤

const P = {wL: 0.1, wM: 0.8, wH: 0.1, counter: 1, cmix: 0.5, heavyFlee: 7.5, strongK: 1.25, hqArmy: 10, spotDiv: 4, groundFire: 0, leash: 12, lr: 3, lead: 1, mvPen: 0, lightMax: 5, lightMin: 2};
const N = 150, NN = N * N;
const mem = {
  init: false,
  T: new Uint8Array(NN).fill(255),      // 255 = unknown
  cost: new Float32Array(NN).fill(1),
  fields: {},                           // key -> Float32Array
  fieldDirty: {},
  fieldQueue: [],
  goals: {},                            // key -> {x,y}
  nodes: {},                            // id -> {id,x,y,owner,value,income,kind,seen}
  pending: new Map(),                   // targetId -> [{dmg, until}]
  enemySeen: new Map(),                 // enemy id -> type
  lastEnemy: new Map(),                 // enemy id -> {x,y,type,tick,hp}
  roles: new Map(),                     // unit id -> role
  capAssign: new Map(),                 // unit id -> node id
  objIdx: 0,
  heapI: new Int32Array(NN * 4),
  heapD: new Float64Array(NN * 4),
  terrainChanged: false,
};
const NODE_TABLE = [
  ['node-red-safe', 28, 120, 16, 'safe', 0, 'red'],
  ['node-blue-safe', 122, 30, 16, 'safe', 0, 'blue'],
  ['node-red-lower', 60, 132, 20, 'expansion', 1, 'neutral'],
  ['node-blue-upper', 90, 18, 20, 'expansion', 1, 'neutral'],
  ['node-red-upper', 32, 34, 26, 'flank', 2, 'neutral'],
  ['node-blue-lower', 118, 116, 26, 'flank', 2, 'neutral'],
  ['node-red-front', 58, 92, 30, 'front', 2, 'neutral'],
  ['node-blue-front', 92, 58, 30, 'front', 2, 'neutral'],
  ['node-core', 75, 75, 46, 'core', 4, 'neutral'],
];
const hyp = Math.hypot;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function initMem(state) {
  mem.init = true;
  for (const [id, x, y, inc, kind, val, owner] of NODE_TABLE) {
    mem.nodes[id] = { id, x, y, owner, value: val, income: inc, kind, seen: -1 };
    mem.goals[id] = { x, y };
  }
  mem.goals.myhq = { x: state.myBase.x, y: state.myBase.y };
  mem.goals.enemyhq = { x: N - state.myBase.x, y: N - state.myBase.y };
  mem.myId = state.myBase.id;
  mem.enemyHqId = state.team === 'red' ? 'blue-hq' : 'red-hq';
  for (const k of Object.keys(mem.goals)) { mem.fieldDirty[k] = true; mem.fieldQueue.push(k); }
  mem.red = state.team === 'red';
}

// ---------- terrain / pathing ----------
const TCOST = [1, Infinity, 0.74, 1.25, 2.0, 1.05];
function recomputeCost(i) {
  const t = mem.T[i];
  if (t === 1) { mem.cost[i] = Infinity; return; }
  let c = t === 255 ? 1.05 : TCOST[t];
  const x = i % N, y = (i - x) / N;
  let near = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const nx = x + dx, ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= N || ny >= N) { near++; continue; }
    if (mem.T[ny * N + nx] === 1) near++;
  }
  if (near) c += 0.9 + near * 0.15;
  mem.cost[i] = c;
}
function addTiles(tiles) {
  if (!tiles.length) return;
  const touched = new Set();
  for (const [x, y, t] of tiles) {
    const i = y * N + x;
    mem.T[i] = t;
    if (t === 1) {
      mem.terrainChanged = true;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < N && ny < N) touched.add(ny * N + nx);
      }
    } else touched.add(i);
  }
  for (const i of touched) recomputeCost(i);
}
function terrAt(x, y) {
  const fx = Math.floor(x), fy = Math.floor(y);
  if (fx < 0 || fy < 0 || fx >= N || fy >= N) return 1;
  const t = mem.T[fy * N + fx];
  return t === 255 ? 0 : t;
}

const DX = [1, -1, 0, 0, 1, 1, -1, -1], DY = [0, 0, 1, -1, 1, -1, 1, -1], DC = [1, 1, 1, 1, 1.4142, 1.4142, 1.4142, 1.4142];
function computeField(key) {
  const g = mem.goals[key];
  let f = mem.fields[key];
  if (!f) f = mem.fields[key] = new Float64Array(NN);
  f.fill(1e9);
  const hi = mem.heapI, hd = mem.heapD;
  let hs = 0;
  const push = (i, d) => {
    let k = hs++;
    while (k > 0) { const p = (k - 1) >> 1; if (hd[p] <= d) break; hi[k] = hi[p]; hd[k] = hd[p]; k = p; }
    hi[k] = i; hd[k] = d;
  };
  const gx = Math.floor(g.x), gy = Math.floor(g.y);
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const x = gx + dx, y = gy + dy;
    if (x < 0 || y < 0 || x >= N || y >= N) continue;
    const i = y * N + x;
    if (mem.cost[i] === Infinity) continue;
    f[i] = 0; push(i, 0);
  }
  const cost = mem.cost, T = mem.T;
  while (hs > 0) {
    const i = hi[0], d = hd[0];
    hs--;
    if (hs > 0) {
      const li = hi[hs], ld = hd[hs];
      let k = 0;
      for (;;) {
        let c = 2 * k + 1;
        if (c >= hs) break;
        if (c + 1 < hs && hd[c + 1] < hd[c]) c++;
        if (hd[c] >= ld) break;
        hi[k] = hi[c]; hd[k] = hd[c]; k = c;
      }
      hi[k] = li; hd[k] = ld;
    }
    if (d > f[i]) continue;
    const x = i % N, y = (i - x) / N;
    const ci = cost[i];
    for (let k = 0; k < 8; k++) {
      const nx = x + DX[k], ny = y + DY[k];
      if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
      const j = ny * N + nx;
      const cj = cost[j];
      if (cj === Infinity) continue;
      if (k >= 4 && (T[y * N + nx] === 1 || T[ny * N + x] === 1)) continue;
      const nd = d + DC[k] * (ci + cj) * 0.5;
      if (nd < f[j] - 1e-6) { f[j] = nd; if (hs < hi.length) push(j, nd); }
    }
  }
}
function fieldVal(key, x, y) {
  const f = mem.fields[key];
  if (!f) return hyp(mem.goals[key].x - x, mem.goals[key].y - y);
  const fx = clamp(Math.floor(x), 0, N - 1), fy = clamp(Math.floor(y), 0, N - 1);
  const v = f[fy * N + fx];
  return v >= 1e9 ? hyp(mem.goals[key].x - x, mem.goals[key].y - y) * 1.5 : v;
}
// Direction toward goal following the flow field (look-ahead walk).
function steer(key, u, stopDist) {
  const g = mem.goals[key];
  const direct = hyp(g.x - u.x, g.y - u.y);
  if (direct <= (stopDist || 0)) return null;
  const f = mem.fields[key];
  if (!f || direct < 3) return { dx: g.x - u.x, dy: g.y - u.y };
  let x = clamp(Math.floor(u.x), 0, N - 1), y = clamp(Math.floor(u.y), 0, N - 1);
  let cur = f[y * N + x];
  if (cur >= 1e9) return { dx: g.x - u.x, dy: g.y - u.y };
  for (let s = 0; s < 4; s++) {
    let best = cur, bx = -1, by = -1;
    for (let k = 0; k < 8; k++) {
      const nx = x + DX[k], ny = y + DY[k];
      if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
      const v = f[ny * N + nx];
      if (v < best) { best = v; bx = nx; by = ny; }
    }
    if (bx < 0) break;
    x = bx; y = by; cur = best;
  }
  const dx = x + 0.5 - u.x, dy = y + 0.5 - u.y;
  if (dx * dx + dy * dy < 0.01) return { dx: g.x - u.x, dy: g.y - u.y };
  return { dx, dy };
}
// move toward arbitrary point using nearest field key as helper
function toward(u, x, y) { return { dx: x - u.x, dy: y - u.y }; }
function norm(v, len) {
  const l = hyp(v.dx, v.dy);
  if (l < 1e-6) return null;
  return { dx: v.dx / l * len, dy: v.dy / l * len };
}

// ---------- line of fire (approximate engine cover trace with known terrain) ----------
const ELEV = [0, 2.4, 0.14, 0.04, -0.14, 0.9], COVER = [0, 2.4, 0, 0, 0, 0.9];
function laserClear(ax, ay, bx, by) {
  const za = ELEV[terrAt(ax, ay)] + 0.65, zb = ELEV[terrAt(bx, by)] + 0.65;
  const d = hyp(bx - ax, by - ay);
  const n = Math.ceil(d / 0.3);
  for (let i = 1; i < n; i++) {
    const t = i / n, s = t * d;
    if (s < 0.4 || d - s < 0.4) continue;
    const c = COVER[terrAt(ax + (bx - ax) * t, ay + (by - ay) * t)];
    if (c > 0 && za + (zb - za) * t <= c) return false;
  }
  return true;
}
function shellClear(ax, ay, bx, by, high) {
  const za = ELEV[terrAt(ax, ay)] + 0.65, zb = ELEV[terrAt(bx, by)] + 0.65;
  const d = hyp(bx - ax, by - ay);
  const arc = high ? Math.max(3.2, d * 0.5) : Math.min(1.2, Math.max(0.3, (d - 3) * 0.12)) + Math.max(0, za - zb) / 2;
  const n = Math.ceil(d / 0.3);
  for (let i = 1; i < n; i++) {
    const t = i / n, s = t * d;
    if (s < 0.4 || d - s < 0.4) continue;
    const c = COVER[terrAt(ax + (bx - ax) * t, ay + (by - ay) * t)];
    if (c > 0 && za + (zb - za) * t + 4 * arc * t * (1 - t) <= c) return false;
  }
  return true;
}

// ---------- main ----------
function onTick(state) {
  try { return tick(state); } catch (e) {
    return { logs: ['err ' + (e && e.message ? e.message : String(e)).slice(0, 200)] };
  }
}

function tick(state) {
  const t0 = Date.now();
  if (!mem.init) initMem(state);
  addTiles(state.newlyExploredTiles);
  const now = state.tick;
  const C = state.constants.units, M = state.constants.matchups, TR = state.constants.terrains;
  const team = state.team, enemyTeam = team === 'red' ? 'blue' : 'red';
  const myHq = state.myBase;
  const eHq = { id: mem.enemyHqId, x: N - myHq.x, y: N - myHq.y };
  const hqR = state.constants.ballistics.baseRadius || 2.4;

  // node memory
  for (const n of state.visibleResourceNodes) {
    const m = mem.nodes[n.id];
    if (m) { m.owner = n.owner; m.seen = now; m.canSpawn = n.canSpawn; m.prog = n.captureProgress; }
  }
  const visNodeIds = new Set(state.visibleResourceNodes.map((n) => n.id));
  for (const id in mem.nodes) if (!visNodeIds.has(id)) mem.nodes[id].canSpawn = false;

  // enemies memory
  const enemies = state.visibleEnemies;
  for (const e of enemies) { mem.enemySeen.set(e.id, e.type); mem.lastEnemy.set(e.id, { x: e.x, y: e.y, type: e.type, tick: now, hp: e.hp }); }
  if (now % 20 === 0) for (const [id, v] of mem.lastEnemy) if (now - v.tick > 150) mem.lastEnemy.delete(id);
  // pending damage cleanup
  if (now % 10 === 0) for (const [id, arr] of mem.pending) { const k = arr.filter((p) => p.until >= now); if (k.length) mem.pending.set(id, k); else mem.pending.delete(id); }

  // fields: periodic refresh (budgeted)
  if (now % 90 === 0 || (mem.terrainChanged && now % 4 === 0)) {
    if (!mem.fieldQueue.length) { for (const k of Object.keys(mem.goals)) mem.fieldQueue.push(k); mem.terrainChanged = false; }
  }
  let budget = now === 0 ? 1 : 2;
  while (mem.fieldQueue.length && budget > 0 && (budget === 2 || (Date.now() - t0 < 1 && state.myUnits.length < 50))) {
    const k = mem.fieldQueue.shift();
    computeField(k); budget--;
  }

  const units = state.myUnits;
  const myCount = { light: 0, medium: 0, heavy: 0 };
  for (const u of units) myCount[u.type]++;
  const enemyComp = { light: 0, medium: 0, heavy: 0 };
  for (const [, v] of mem.lastEnemy) enemyComp[v.type]++;

  // ---------- strategic picture ----------
  const power = (type, hp, maxHp) => C[type].cost * (0.35 + 0.65 * hp / maxHp);
  let myPower = 0;
  for (const u of units) if (u.type !== 'light') myPower += power(u.type, u.hp, u.maxHp); else myPower += power(u.type, u.hp, u.maxHp) * 0.6;
  let enemyPowerKnown = 0;
  for (const [, v] of mem.lastEnemy) enemyPowerKnown += C[v.type].cost * (v.type === 'light' ? 0.6 : 1);

  // objective ladder (absolute ids)
  const myFront = mem.red ? 'node-red-front' : 'node-blue-front';
  const enFront = mem.red ? 'node-blue-front' : 'node-red-front';
  const ladder = [myFront, 'node-core', enFront, 'enemyhq'];
  const owner = (id) => (id === 'enemyhq' ? enemyTeam : mem.nodes[id].owner);

  // threat to own assets
  let defendKey = null, defendPow = 0;
  {
    const assets = [{ key: 'myhq', x: myHq.x, y: myHq.y, r: 26 }];
    for (const id in mem.nodes) { const n = mem.nodes[id]; if (n.owner === team) assets.push({ key: id, x: n.x, y: n.y, r: 16 }); }
    for (const a of assets) {
      let p = 0;
      for (const e of enemies) if (hyp(e.x - a.x, e.y - a.y) < a.r) p += C[e.type].cost;
      const w = a.key === 'myhq' ? p * 2 : p * (1 + mem.nodes[a.key].value * 0.3);
      if (w > defendPow) { defendPow = w; defendKey = a.key; }
    }
  }

  // army members: mediums + heavies + some lights as spotters
  const army = [], lights = [];
  for (const u of units) (u.type === 'light' ? lights : army).push(u);
  // light roles: capture vs spotter
  const capNeeds = [];
  for (const id in mem.nodes) {
    const n = mem.nodes[id];
    if (n.owner !== team) capNeeds.push(n);
  }
  const spotterQuota = Math.min(lights.length, Math.max(1, Math.round(army.length / P.spotDiv)));
  // assign capture lights greedily to targets by distance; rest spotters
  const capTargets = capNeeds.filter((n) => n.kind !== 'core' && !(n.id === enFront));
  const lightsSorted = lights.slice();
  const roleOf = new Map();
  let spotters = 0;
  // keep existing assignment if valid
  const takenCount = new Map();
  for (const u of lightsSorted) {
    const a = mem.capAssign.get(u.id);
    if (a && capTargets.find((n) => n.id === a) && (takenCount.get(a) || 0) < 2) { roleOf.set(u.id, 'cap:' + a); takenCount.set(a, (takenCount.get(a) || 0) + 1); }
  }
  for (const u of lightsSorted) {
    if (roleOf.has(u.id)) continue;
    if (spotters < spotterQuota && army.length >= 3) { roleOf.set(u.id, 'spot'); spotters++; continue; }
    let best = null, bd = Infinity;
    for (const n of capTargets) {
      const c = takenCount.get(n.id) || 0;
      if (c >= 2) continue;
      const d = fieldVal(n.id, u.x, u.y) * (1 + c) / (1 + n.value * 0.25 + n.income / 60);
      if (d < bd) { bd = d; best = n; }
    }
    if (best) { roleOf.set(u.id, 'cap:' + best.id); takenCount.set(best.id, (takenCount.get(best.id) || 0) + 1); mem.capAssign.set(u.id, best.id); }
    else { roleOf.set(u.id, 'spot'); spotters++; }
  }

  // army objective
  let objKey;
  let armyCx = 0, armyCy = 0, armyN = 0;
  for (const u of army) { armyCx += u.x; armyCy += u.y; armyN++; }
  if (armyN) { armyCx /= armyN; armyCy /= armyN; } else { armyCx = myHq.x; armyCy = myHq.y; }
  // local enemy power around army
  let nearEnemyPow = 0;
  for (const e of enemies) if (hyp(e.x - armyCx, e.y - armyCy) < 30) nearEnemyPow += C[e.type].cost;
  const strong = myPower > P.strongK * Math.max(nearEnemyPow, enemyPowerKnown * 0.6) + 150;
  // first ladder step not owned by us
  let li = 0;
  while (li < ladder.length - 1 && owner(ladder[li]) === team) li++;
  if (ladder[li] === 'enemyhq' && armyN < P.hqArmy && state.phase !== 'overtime') li = Math.max(0, li - 1);
  if (!strong && li > 1) li = Math.max(1, li - 1);
  if (!strong && myPower < enemyPowerKnown * 0.7) li = 0;
  if (P.coreFirst && li === 0 && owner('node-core') !== team && now < 600 && strong) li = 1;
  objKey = ladder[li];
  if (defendKey && defendPow > 250 && (defendKey === 'myhq' || defendPow > nearEnemyPow * 0.8)) objKey = defendKey;
  if (state.phase === 'overtime' && myPower > 2000) objKey = 'enemyhq';
  const objG = mem.goals[objKey];

  // ---------- spawns ----------
  const spawns = [];
  {
    let res = state.resources;
    let cnt = units.length;
    // desired ratios countering enemy composition
    const tot = enemyComp.light + enemyComp.medium + enemyComp.heavy;
    let wL = P.wL, wM = P.wM, wH = P.wH;
    if (tot >= 4 && P.counter) {
      const fl = enemyComp.light / tot, fm = enemyComp.medium / tot, fh = enemyComp.heavy / tot;
      const k = P.cmix; wM = wM * (1 - k) + (0.2 + fl * 0.6) * k; wH = wH * (1 - k) + (0.2 + fm * 0.6) * k; wL = wL * (1 - k) + (0.1 + fh * 0.4) * k;
    }
    const lightNeed = Math.max(P.lightMin, Math.min(P.lightMax, capTargets.length + 1));
    const order = [];
    const counts = { ...myCount };
    const pickType = () => {
      if (counts.light < lightNeed && now < 1500) return 'light';
      const total = counts.light + counts.medium + counts.heavy + 1;
      const def = { light: wL - counts.light / total, medium: wM - counts.medium / total, heavy: wH - counts.heavy / total };
      let best = 'medium', bv = -Infinity;
      for (const k of ['heavy', 'medium', 'light']) if (def[k] > bv) { bv = def[k]; best = k; }
      return best;
    };
    // spawn points sorted by closeness to objective
    const pts = [];
    if (myHq.spawnCooldown <= 0) pts.push({ id: myHq.id, x: myHq.x, y: myHq.y });
    for (const n of state.visibleResourceNodes) if (n.canSpawn) pts.push({ id: n.id, x: n.x, y: n.y });
    pts.sort((a, b) => fieldVal(objKey, a.x, a.y) - fieldVal(objKey, b.x, b.y));
    for (const p of pts) {
      if (cnt >= state.unitCap) break;
      let type = pickType();
      // lights spawn near capture targets: prefer any point; fine
      if (res < C[type].cost) break;
      spawns.push({ nodeId: p.id, unitType: type });
      res -= C[type].cost; counts[type]++; cnt++;
    }
  }

  // ---------- targeting & actions ----------
  const pend = (id) => { const a = mem.pending.get(id); if (!a) return 0; let s = 0; for (const p of a) if (p.until >= now) s += p.dmg; return s; };
  const addPend = (id, dmg, until) => { let a = mem.pending.get(id); if (!a) { a = []; mem.pending.set(id, a); } a.push({ dmg, until }); };
  const enemyById = new Map(enemies.map((e) => [e.id, e]));
  const dmgOf = (u, e) => {
    const att = C[u.type].attack * TR[u.terrain].attackMultiplier;
    return Math.max(1, Math.round(att * M[u.type][e.type] * TR[e.terrain].damageTakenMultiplier));
  };

  // threats: incoming projectiles
  const projs = state.visibleProjectiles;

  // Process order: heavies first (long cooldown, big hits), then mediums, then lights
  const order = units.slice().sort((a, b) => (a.type === b.type ? 0 : a.type === 'heavy' ? -1 : b.type === 'heavy' ? 1 : a.type === 'medium' ? -1 : 1));
  const actions = [];

  for (const u of order) {
    const late = Date.now() - t0 > 11;
    const cfg = C[u.type];
    const rangeBonus = TR[u.terrain].rangeBonus || 0;
    const maxR = cfg.maxRange + rangeBonus;
    let fire, move;

    // nearest enemies
    let nearest = null, nd = Infinity, nearestHeavy = null, nhd = Infinity, nearestMed = null, nmd = Infinity;
    for (const e of enemies) {
      const d = hyp(e.x - u.x, e.y - u.y);
      if (d < nd) { nd = d; nearest = e; }
      if (e.type === 'heavy' && d < nhd) { nhd = d; nearestHeavy = e; }
      if (e.type === 'medium' && d < nmd) { nmd = d; nearestMed = e; }
    }

    // --- fire selection ---
    if (u.attackCooldown <= 0) {
      let best = null, bs = -Infinity, bAim = null;
      for (const e of enemies) {
        const d = hyp(e.x - u.x, e.y - u.y);
        if (d < cfg.minRange || d > maxR) continue;
        const dmg = dmgOf(u, e);
        const left = e.hp - pend(e.id);
        if (left <= 0) continue;
        let sc = Math.min(dmg, left) / C[e.type].cost * 100;
        if (dmg >= left) sc += 40 + C[e.type].cost / 10;
        sc += (1 - left / e.maxHp) * 10;
        sc -= d * 0.3;
        // threat bonus: enemies that counter our units
        if (e.type === 'heavy') sc += 4;
        if (u.type === 'medium' && e.type === 'light' && (Math.abs(e.vx) + Math.abs(e.vy)) > 0.5 && d > 7) sc -= 6; // hard to hit
        if (u.type === 'medium' && P.mvPen) sc -= hyp(e.vx, e.vy) * Math.ceil(d / cfg.projectileSpeed) * P.mvPen;
        if (sc > bs) {
          // line of fire check
          if (u.type === 'light' && !late) { if (!laserClear(u.x, u.y, e.x, e.y)) continue; }
          bs = sc; best = e;
        }
      }
      if (best) {
        const d = hyp(best.x - u.x, best.y - u.y);
        const dmg = dmgOf(u, best);
        if (u.type === 'medium') {
          // lead aim
          let tx = best.x, ty = best.y;
          for (let it = 0; it < 2; it++) {
            const tt = Math.max(1, Math.ceil(hyp(tx - u.x, ty - u.y) / cfg.projectileSpeed));
            tx = best.x + best.vx * tt * P.lead; ty = best.y + best.vy * tt * P.lead;
          }
          const ld = hyp(tx - u.x, ty - u.y);
          const flat = shellClear(u.x, u.y, tx, ty, false);
          if (ld <= maxR && ld >= cfg.minRange) {
            if (flat) fire = { x: tx, y: ty };
            else if (shellClear(u.x, u.y, best.x, best.y, true) && ld <= maxR) fire = { x: best.x, y: best.y, highArc: true };
          } else if (flat) fire = { targetId: best.id };
          if (fire) addPend(best.id, dmg * 0.8, now + Math.ceil(d / cfg.projectileSpeed) + 1);
        } else if (u.type === 'heavy') {
          fire = { targetId: best.id };
          addPend(best.id, dmg, now + Math.ceil(d / cfg.projectileSpeed) + 1);
        } else {
          fire = { targetId: best.id };
          addPend(best.id, dmg, now + 1);
        }
      }
      if (!fire && u.type === 'heavy' && P.groundFire) {
        let gb = null, gbs = 0;
        for (const [id, v] of mem.lastEnemy) {
          if (enemyById.has(id) || now - v.tick > 4 || now - v.tick < 1) continue;
          const d = hyp(v.x - u.x, v.y - u.y);
          if (d < cfg.minRange + 0.5 || d > maxR - 0.5) continue;
          let sc = 0;
          for (const [, w] of mem.lastEnemy) if (now - w.tick <= 4 && hyp(w.x - v.x, w.y - v.y) < 2.6) sc += w.type === 'medium' ? 1.6 : 1;
          if (sc > gbs) { gbs = sc; gb = v; }
        }
        if (gb && gbs >= 1.5) fire = { x: gb.x, y: gb.y };
      }
      if (!fire) {
        const dh = hyp(eHq.x - u.x, eHq.y - u.y);
        if (dh <= maxR + hqR - 0.2 && dh >= cfg.minRange) fire = { targetId: eHq.id };
      }
    }

    // --- dodge ---
    let dodge = null;
    if (u.type !== 'heavy') {
      for (const p of projs) {
        const dd = hyp(p.toX - u.x, p.toY - u.y);
        const danger = p.splashRadius + p.hitRadius + cfg.radius + 0.6;
        if (dd < danger && p.remainingTicks <= 4) {
          let vx = u.x - p.toX, vy = u.y - p.toY;
          if (hyp(vx, vy) < 0.3) { vx = -(p.toY - p.fromY); vy = p.toX - p.fromX; }
          dodge = norm({ dx: vx, dy: vy }, 5);
          break;
        }
      }
    }

    // --- movement ---
    const role = u.type === 'light' ? roleOf.get(u.id) || 'spot' : 'army';
    const retreatVec = (from) => {
      const s = steer('myhq', u, 0);
      const away = norm({ dx: u.x - from.x, dy: u.y - from.y }, 1);
      if (!s) return away ? { dx: away.dx * 5, dy: away.dy * 5 } : null;
      const sn = norm(s, 1);
      return norm({ dx: sn.dx + away.dx * 1.2, dy: sn.dy + away.dy * 1.2 }, 5);
    };

    let outnum = false;
    if (P.lr > 0 && !late && nearest && nd < 16) {
      let fp = 0, ep = 0;
      for (const o of units) { const dd = (o.x - u.x) ** 2 + (o.y - u.y) ** 2; if (dd < 144) fp += power(o.type, o.hp, o.maxHp); }
      for (const e of enemies) { const dd = (e.x - u.x) ** 2 + (e.y - u.y) ** 2; if (dd < 256) ep += power(e.type, e.hp, e.maxHp); }
      outnum = ep > P.lr * fp + 60;
    }
    if (dodge) move = dodge;
    else if (outnum && objKey !== 'myhq' && hyp(u.x - myHq.x, u.y - myHq.y) > 14) move = retreatVec(nearest);
    else if (u.type === 'heavy') {
      // keep threats at range
      let threat = null, td = Infinity;
      for (const e of enemies) {
        if (e.type === 'heavy') continue;
        const d = hyp(e.x - u.x, e.y - u.y);
        if (d < td) { td = d; threat = e; }
      }
      if (threat && td < P.heavyFlee) move = retreatVec(threat);
      else if (nearest && nd <= maxR - 1 && nd >= cfg.minRange + 1) move = null; // hold & shoot
      else if (nearest && nd < maxR + 8) move = norm(toward(u, nearest.x, nearest.y), Math.min(2, nd - (maxR - 2)));
      else {
        // trail behind front: approach objective but stop a bit short
        move = steer(objKey, u, objKey === 'enemyhq' ? maxR + hqR - 1.5 : 7);
      }
    } else if (u.type === 'medium') {
      if (nearest && nearest.type === 'heavy' && nd < 4.5) move = norm(toward(u, nearest.x, nearest.y), Math.max(0, nd - 2.4)) ; // hug heavies (inside min range)
      else if (nearest && nd <= maxR - 2.5) move = null;
      else if (nearest && nd < maxR + 10 && (hyp(u.x - armyCx, u.y - armyCy) < 14 || strong)) move = norm(toward(u, nearest.x, nearest.y), 2);
      else move = steer(objKey, u, objKey === 'enemyhq' ? maxR + hqR - 1.5 : 2.5);
      // leash: if way ahead of army centroid and not strong, wait
      if (!nearest && move && armyN > 3 && hyp(u.x - armyCx, u.y - armyCy) > P.leash && fieldVal(objKey, u.x, u.y) < fieldVal(objKey, armyCx, armyCy) - 6) move = steer(objKey, { x: u.x, y: u.y }, 0) && toward(u, armyCx, armyCy);
    } else {
      // light
      if (nearestMed && nmd < 12 && !(nearestHeavy && nhd < 8)) move = retreatVec(nearestMed);
      else if (nearestHeavy && nhd < 16) {
        // dive inside min range and circle
        const ang = Math.atan2(u.y - nearestHeavy.y, u.x - nearestHeavy.x) + 0.6;
        const tx = nearestHeavy.x + Math.cos(ang) * 2.6, ty = nearestHeavy.y + Math.sin(ang) * 2.6;
        move = norm(toward(u, tx, ty), 5);
      } else if (nearest && nearest.type === 'light' && nd < 10) move = nd > 6 ? norm(toward(u, nearest.x, nearest.y), 2) : { dx: (u.x - nearest.x) * 0.01 + 0.0001, dy: (u.y - nearest.y) * 0.01 };
      else if (role.startsWith('cap:')) {
        const nid = role.slice(4);
        const n = mem.nodes[nid];
        const dn = hyp(n.x - u.x, n.y - u.y);
        move = dn < 2.5 ? null : steer(nid, u, 0);
      } else {
        // spotter: move ahead of the army toward objective, keep ~10 tiles ahead of centroid
        if (armyN && hyp(u.x - armyCx, u.y - armyCy) > P.leash && fieldVal(objKey, u.x, u.y) <= fieldVal(objKey, armyCx, armyCy)) move = toward(u, armyCx, armyCy);
        else move = steer(objKey, u, objKey === 'enemyhq' ? 9 : 3);
      }
    }
    if (move && !(Number.isFinite(move.dx) && Number.isFinite(move.dy))) move = null;
    actions.push({ unitId: u.id, move: move || undefined, fire });
  }
  const logs = [];
  if (now % 300 === 0) logs.push(`t${now} obj=${objKey} units=${units.length} res=${Math.round(state.resources)} pow=${Math.round(myPower)}/${Math.round(enemyPowerKnown)} ${Date.now() - t0}ms`);
  return finalize(spawns, actions, logs);
}
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
function finalize(spawns, actions, logs) {
  const outA = [];
  for (const a of actions) {
    if (!a || typeof a.unitId !== 'string') continue;
    const o = { unitId: a.unitId };
    if (a.move && isNum(a.move.dx) && isNum(a.move.dy) && (a.move.dx !== 0 || a.move.dy !== 0)) o.move = { dx: a.move.dx, dy: a.move.dy };
    const f = a.fire;
    if (f) {
      if (typeof f.targetId === 'string' && f.targetId.length > 0 && f.targetId.length <= 80) o.fire = { targetId: f.targetId };
      else if (isNum(f.x) && isNum(f.y)) o.fire = f.highArc === true ? { x: f.x, y: f.y, highArc: true } : { x: f.x, y: f.y };
    }
    outA.push(o);
    if (outA.length >= 600) break;
  }
  const outS = [];
  for (const sp of spawns) if (sp && typeof sp.nodeId === 'string' && (sp.unitType === 'light' || sp.unitType === 'medium' || sp.unitType === 'heavy') && outS.length < 64) outS.push({ nodeId: sp.nodeId, unitType: sp.unitType });
  const outL = [];
  for (const l of logs) if (typeof l === 'string' && outL.length < 20) outL.push(l.slice(0, 300));
  return { spawns: outS, actions: outA, logs: outL };
}
