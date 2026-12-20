// @model GLM-5.3-Flash
// @effort high
// @date 2026-12-20
// @script 中轴钢铁洪流

/* =====================================================================
 * 中轴钢铁洪流 —— TANKScript Arena 战术脚本
 *  1) 轻坦集群抢点铺经济（core / front / lower / upper → 敌方半场），
 *     中重坦组成主力沿公路推进；Dijkstra 流场寻路，道路加权、探图即修正。
 *  2) 克制集火：light→heavy、medium→light、heavy→medium，优先残血与
 *     少 shot 可击杀目标；中坦预判提前量、被山挡住就高抛；重坦保持距离、
 *     射程内优先轰敌方 HQ（导弹溅射顺带削扎堆守军）。
 *  3) 全员读 visibleProjectiles 规避锁定落点；被卡住时侧移脱困。
 *  4) 兵力成型后推掉敌方 front，随后围攻敌方 HQ；HQ 受威胁时全军回防。
 * ===================================================================== */

const SIZE = 150;
const T_MOUNTAIN = 1;
const SPEED_MULT = [1, 0, 1.35, 0.8, 0.5, 0.95];

// 9 个资源点的绝对坐标（对红蓝双方一致；蓝方只是镜像命名）
const NODE_TABLE = [
  { id: 'node-red-safe',   x: 28,  y: 120, income: 16 },
  { id: 'node-red-lower',  x: 60,  y: 132, income: 20 },
  { id: 'node-red-upper',  x: 32,  y: 34,  income: 26 },
  { id: 'node-red-front',  x: 58,  y: 92,  income: 30 },
  { id: 'node-core',       x: 75,  y: 75,  income: 46 },
  { id: 'node-blue-front', x: 92,  y: 58,  income: 30 },
  { id: 'node-blue-lower', x: 118, y: 116, income: 26 },
  { id: 'node-blue-upper', x: 90,  y: 18,  income: 20 },
  { id: 'node-blue-safe',  x: 122, y: 30,  income: 16 }
];
// 开局只有两侧 safe 节点属于本方，其余全部中立（探到后以实际视野修正）
const NODE_START_OWNER = { 'node-red-safe': 'red', 'node-blue-safe': 'blue' };

const mem = {
  ready: false,
  tick: 0,
  terrain: new Uint8Array(SIZE * SIZE),   // 探明的地形表
  costIn: new Float64Array(SIZE * SIZE),  // 进入该格的移动代价（道路更便宜）
  nodes: [],
  nodeById: Object.create(null),
  mhq: { x: 0, y: 0, id: '' },
  ehq: { x: 0, y: 0, id: '' },
  siegeM: { x: 0, y: 0, key: 'siegeM' },
  siegeL: { x: 0, y: 0, key: 'siegeL' },
  fields: new Map(),
  fieldBudget: 2,
  lightTarget: new Map(),
  lightLoad: new Map(),
  lastLightAssign: -999,
  stuck: new Map(),
  goalKey: new Map(),
  mainGoal: { x: 0, y: 0, key: 'rally', siege: false },
  siegeActive: false,
  hqDefUntil: -1,
  ambush: Object.create(null),
  counts: { light: 0, medium: 0, heavy: 0 }
};

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const idxOf = (x, y) => y * SIZE + x;

function hashStr(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h < 0 ? -h : h;
}

function initMem(state) {
  for (const nd of NODE_TABLE) {
    const owner = NODE_START_OWNER[nd.id] || 'neutral';
    const node = {
      id: nd.id, x: nd.x, y: nd.y, income: nd.income, owner,
      progress: owner === 'red' ? 100 : owner === 'blue' ? -100 : 0,
      canSpawn: false, lastSeen: -999
    };
    mem.nodes.push(node);
    mem.nodeById[nd.id] = node;
  }
  mem.costIn.fill(1);
  mem.mhq = { x: state.myBase.x, y: state.myBase.y, id: state.myBase.id };
  const ex = SIZE - state.myBase.x, ey = SIZE - state.myBase.y;
  mem.ehq = { x: ex, y: ey, id: state.team === 'red' ? 'blue-hq' : 'red-hq' };
  // 围攻站位：从敌 HQ 向己方方向收缩 9 / 6.5 格（中重坦 / 轻坦）
  let dx = mem.mhq.x - ex, dy = mem.mhq.y - ey;
  const L = Math.hypot(dx, dy) || 1;
  dx /= L; dy /= L;
  mem.siegeM = { x: clamp(ex + dx * 9, 2, SIZE - 2), y: clamp(ey + dy * 9, 2, SIZE - 2), key: 'siegeM' };
  mem.siegeL = { x: clamp(ex + dx * 6.5, 2, SIZE - 2), y: clamp(ey + dy * 6.5, 2, SIZE - 2), key: 'siegeL' };
  mem.ready = true;
}

function learnTerrain(state) {
  const tiles = state.newlyExploredTiles;
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    const x = t[0], y = t[1], ter = t[2];
    if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) continue;
    const j = idxOf(x, y);
    mem.terrain[j] = ter;
    mem.costIn[j] = ter === T_MOUNTAIN ? Infinity : 1 / (SPEED_MULT[ter] || 1);
  }
}

function updateNodes(state) {
  const vis = state.visibleResourceNodes;
  for (let i = 0; i < vis.length; i++) {
    const vn = vis[i];
    let n = mem.nodeById[vn.id];
    if (!n) {
      for (let k = 0; k < mem.nodes.length; k++) {
        const m = mem.nodes[k];
        if (Math.abs(m.x - vn.x) < 2 && Math.abs(m.y - vn.y) < 2) {
          n = m; m.id = vn.id; mem.nodeById[vn.id] = m;
          break;
        }
      }
      if (!n) continue;
    }
    n.owner = vn.owner;
    n.progress = vn.captureProgress;
    n.canSpawn = vn.canSpawn === true;
    n.lastSeen = state.tick;
  }
}

function passable(x, y) {
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return false;
  if (mem.terrain[idxOf(x, y)] === T_MOUNTAIN) return false;
  // 绕开两个 HQ 的碰撞圈（半径 2.4 + 车体）
  const dx1 = x + 0.5 - mem.mhq.x, dy1 = y + 0.5 - mem.mhq.y;
  if (dx1 * dx1 + dy1 * dy1 < 12.25) return false;
  const dx2 = x + 0.5 - mem.ehq.x, dy2 = y + 0.5 - mem.ehq.y;
  if (dx2 * dx2 + dy2 * dy2 < 12.25) return false;
  return true;
}

/* ---------- Dijkstra 流场寻路（每 120 tick 刷新，每 tick 最多算 2 张） ---------- */
const NB8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

function computeField(gx, gy) {
  if (!passable(gx, gy)) {
    let found = null;
    for (let r = 1; r <= 3 && !found; r++) {
      for (let oy = -r; oy <= r && !found; oy++) {
        for (let ox = -r; ox <= r && !found; ox++) {
          if (passable(gx + ox, gy + oy)) found = [gx + ox, gy + oy];
        }
      }
    }
    if (!found) return null;
    gx = found[0]; gy = found[1];
  }
  const n = SIZE * SIZE;
  const dist = new Float64Array(n);
  for (let i = 0; i < n; i++) dist[i] = Infinity;
  const hc = [], hx = [];
  const push = (c, cell) => {
    hc.push(c); hx.push(cell);
    let i = hc.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hc[p] <= hc[i]) break;
      const tc = hc[p]; hc[p] = hc[i]; hc[i] = tc;
      const tx = hx[p]; hx[p] = hx[i]; hx[i] = tx;
      i = p;
    }
  };
  const pop = () => {
    const cell = hx[0];
    const lc = hc.pop(), lx = hx.pop();
    const len = hc.length;
    if (len > 0) {
      hc[0] = lc; hx[0] = lx;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < len && hc[l] < hc[m]) m = l;
        if (r < len && hc[r] < hc[m]) m = r;
        if (m === i) break;
        const tc = hc[m]; hc[m] = hc[i]; hc[i] = tc;
        const tx = hx[m]; hx[m] = hx[i]; hx[i] = tx;
        i = m;
      }
    }
    return cell;
  };
  const start = idxOf(gx, gy);
  dist[start] = 0;
  push(0, start);
  while (hc.length) {
    const cell = pop();
    const c = dist[cell];
    const cx = cell % SIZE, cy = (cell - cx) / SIZE;
    for (let k = 0; k < 8; k++) {
      const nx = cx + NB8[k][0], ny = cy + NB8[k][1];
      if (nx < 0 || ny < 0 || nx >= SIZE || ny >= SIZE) continue;
      const ni = idxOf(nx, ny);
      const w = mem.costIn[ni];
      if (w === Infinity) continue;
      const nc = c + (k < 4 ? 1 : 1.41421356) * w;
      if (nc < dist[ni] - 1e-9) { dist[ni] = nc; push(nc, ni); }
    }
  }
  return dist;
}

function getField(key, gx, gy) {
  let f = mem.fields.get(key);
  if (!f || mem.tick - f.tick > 120 || f.gx !== gx || f.gy !== gy) {
    if (mem.fieldBudget <= 0) return f || null;
    mem.fieldBudget--;
    const d = computeField(gx, gy);
    if (!d) return f || null;
    f = { d, tick: mem.tick, gx, gy };
    mem.fields.set(key, f);
    if (mem.fields.size > 10) {
      let oldestKey = null, oldest = Infinity;
      for (const [k, v] of mem.fields) if (v.tick < oldest) { oldest = v.tick; oldestKey = k; }
      if (oldestKey) mem.fields.delete(oldestKey);
    }
  }
  return f;
}

function invalidateField(key) {
  const f = mem.fields.get(key);
  if (f) f.tick = -9999;
}

/* ---------- 移动 ---------- */
function applyStuck(u, vec, tick) {
  let s = mem.stuck.get(u.id) || 0;
  if (!u.moving) s++; else s = 0;
  mem.stuck.set(u.id, s);
  if (s === 6) invalidateField(mem.goalKey.get(u.id));
  if (s > 6) {
    // 每 10 tick 换一次侧移方向，左右交替脱困
    const sign = (Math.floor(s / 10) % 2 === 0) ? 1 : -1;
    const ang = sign * 1.05;
    const cos = Math.cos(ang), sin = Math.sin(ang);
    const len = Math.hypot(vec.dx, vec.dy) || 1;
    const dx = (vec.dx * cos - vec.dy * sin) / len;
    const dy = (vec.dx * sin + vec.dy * cos) / len;
    return { dx: dx * len, dy: dy * len };
  }
  return vec;
}

function steer(u, gx, gy, key, spd, tick) {
  mem.goalKey.set(u.id, key);
  const dGoal = Math.hypot(gx - u.x, gy - u.y);
  if (dGoal < 1.0) return null;
  const cx = clamp(Math.floor(u.x), 0, SIZE - 1);
  const cy = clamp(Math.floor(u.y), 0, SIZE - 1);
  let vec = null;
  const f = getField(key, clamp(Math.floor(gx), 0, SIZE - 1), clamp(Math.floor(gy), 0, SIZE - 1));
  if (f) {
    const cur = f.d[idxOf(cx, cy)];
    if (isFinite(cur) && cur > 1.6) {
      let bd = null, bestV = Infinity, bestDot = -Infinity;
      const ddx = (gx - u.x) / dGoal, ddy = (gy - u.y) / dGoal;
      for (let k = 0; k < 8; k++) {
        const nx = cx + NB8[k][0], ny = cy + NB8[k][1];
        if (!passable(nx, ny)) continue;
        const v = f.d[idxOf(nx, ny)];
        if (!isFinite(v) || v > cur + 1e-6) continue;
        const ndx = nx + 0.5 - u.x, ndy = ny + 0.5 - u.y;
        const nl = Math.hypot(ndx, ndy) || 1;
        const dot = (ndx / nl) * ddx + (ndy / nl) * ddy;
        if (v < bestV - 1e-4) { bestV = v; bestDot = dot; bd = [ndx / nl, ndy / nl]; }
        else if (v <= bestV + 1e-4 && dot > bestDot) { bestV = Math.min(bestV, v); bestDot = dot; bd = [ndx / nl, ndy / nl]; }
      }
      if (bd && bestV < cur - 1e-4) vec = { dx: bd[0] * spd, dy: bd[1] * spd };
    }
  }
  if (!vec) {
    const L = dGoal || 1;
    vec = { dx: (gx - u.x) / L * spd, dy: (gy - u.y) / L * spd };
  }
  return applyStuck(u, vec, tick);
}

function awayFrom(u, tx, ty, spd, tick) {
  let dx = u.x - tx, dy = u.y - ty;
  let L = Math.hypot(dx, dy);
  if (L < 0.001) { dx = 1; dy = 0; L = 1; }
  return applyStuck(u, { dx: dx / L * spd, dy: dy / L * spd }, tick);
}

/* ---------- 局部兵力评估 ---------- */
function holdFightOk(friends, foes) {
  return friends + 1 >= foes;   // 算上自己不处于明显劣势
}

function crushRetreat(state, u) {
  let foes = 0, friends = 0;
  for (const e of state.visibleEnemies) {
    if (Math.hypot(e.x - u.x, e.y - u.y) < 14) foes++;
  }
  if (foes < 3) return false;
  for (const m of state.myUnits) {
    if (m.id !== u.id && Math.hypot(m.x - u.x, m.y - u.y) < 14) friends++;
  }
  return friends <= 1;
}

/* ---------- 轻坦抢点分配 ---------- */
function assignLights(state) {
  if (state.tick - mem.lastLightAssign < 12) return;
  mem.lastLightAssign = state.tick;
  const lights = [];
  for (const u of state.myUnits) if (u.type === 'light') lights.push(u);
  const alive = Object.create(null);
  for (const u of lights) alive[u.id] = 1;
  for (const id of Object.keys(mem.lightTarget)) if (!alive[id]) mem.lightTarget.delete(id);
  if (!lights.length) { mem.lightLoad = new Map(); return; }
  const w = Math.max(0.25, 0.9 - state.tick * 0.00025);
  const cands = [];
  for (const n of mem.nodes) {
    if (n.owner === state.team) continue;
    let threat = 0;
    for (const e of state.visibleEnemies) if (Math.hypot(e.x - n.x, e.y - n.y) < 13) threat++;
    const dMine = Math.hypot(n.x - mem.mhq.x, n.y - mem.mhq.y);
    const dEnemy = Math.hypot(n.x - mem.ehq.x, n.y - mem.ehq.y);
    let s = n.income * 9 - dMine * w - threat * 55;
    if (n.owner !== 'neutral') s -= 45;                       // 敌方节点要先磨进度，更慢
    if (dEnemy < dMine && state.tick < 700) s -= 60;          // 前期不深入敌方半场
    cands.push({ n, s });
  }
  cands.sort((a, b) => b.s - a.s);
  const load = new Map();
  const remaining = new Set();
  for (const u of lights) remaining.add(u.id);
  // 先保留仍然有效的旧目标，减少来回摇摆
  for (const u of lights) {
    const t = mem.lightTarget.get(u.id);
    const node = t ? mem.nodeById[t] : null;
    if (node && node.owner !== state.team) {
      const l = load.get(node.id) || 0;
      if (l < 3) { load.set(node.id, l + 1); remaining.delete(u.id); }
    }
  }
  for (const c of cands) {
    if (!remaining.size) break;
    const l = load.get(c.n.id) || 0;
    const need = Math.min(3 - l, remaining.size);
    if (need <= 0) continue;
    const arr = [];
    for (const id of remaining) {
      const u = state.myUnits.find((m) => m.id === id);
      if (u) arr.push(u);
    }
    arr.sort((a, b) => Math.hypot(a.x - c.n.x, a.y - c.n.y) - Math.hypot(b.x - c.n.x, b.y - c.n.y));
    for (let i = 0; i < need; i++) {
      mem.lightTarget.set(arr[i].id, c.n.id);
      remaining.delete(arr[i].id);
    }
    load.set(c.n.id, l + need);
  }
  for (const id of remaining) mem.lightTarget.delete(id);
  mem.lightLoad = load;
}

/* ---------- 林地伏击点 ---------- */
const T_FOREST = 3;
function findAmbush(x, y) {
  // 在节点附近找一块偏向我方半场一侧的林地：受伤 ×0.7 + 隐蔽；林地多半贴着公路，敌军经过时撞进射程
  for (let r = 2; r <= 15; r++) {
    let best = null, bestD = Infinity;
    for (let oy = -r; oy <= r; oy++) {
      for (let ox = -r; ox <= r; ox++) {
        if (Math.max(Math.abs(ox), Math.abs(oy)) !== r) continue;
        const cx = Math.floor(x) + ox, cy = Math.floor(y) + oy;
        if (cx < 1 || cy < 1 || cx >= SIZE - 1 || cy >= SIZE - 1) continue;
        if (mem.terrain[idxOf(cx, cy)] !== T_FOREST || !passable(cx, cy)) continue;
        const px = cx + 0.5, py = cy + 0.5;
        if (Math.hypot(px - mem.ehq.x, py - mem.ehq.y) <= Math.hypot(px - mem.mhq.x, py - mem.mhq.y)) continue;
        const d = Math.hypot(px - x, py - y);
        if (d < bestD) { bestD = d; best = { x: px, y: py }; }
      }
    }
    if (best) return best;
  }
  return null;
}

/* ---------- 主力目标 ---------- */
function computeMainGoal(state) {
  const team = state.team;
  const byId = mem.nodeById;
  const myFront = byId['node-' + team + '-front'];
  const core = byId['node-core'];
  const eFront = byId['node-' + (team === 'red' ? 'blue' : 'red') + '-front'];
  const mine = (n) => n && n.owner === team;
  const army = mem.counts.medium + mem.counts.heavy;

  let nearHQ = Infinity;
  for (const e of state.visibleEnemies) {
    const d = Math.hypot(e.x - mem.mhq.x, e.y - mem.mhq.y);
    if (d < nearHQ) nearHQ = d;
  }
  // 敌军一进入我方半腹（约 safe 节点一线）就开始全军拦截
  const hqThreat = nearHQ < 40 || (mem.hqDefUntil > state.tick && nearHQ < 46);
  if (hqThreat) mem.hqDefUntil = state.tick + 40;

  let def = null;
  const skipDef = mem.siegeActive && state.tick > 1800;
  if (!skipDef) {
    for (const n of mem.nodes) {
      if (n.owner !== team || n.income < 15) continue;
      for (const e of state.visibleEnemies) {
        if (Math.hypot(e.x - n.x, e.y - n.y) < 12) { if (!def || n.income > def.income) def = n; break; }
      }
    }
  }

  const late = state.tick > 2100;
  const ehqLow = state.enemyBase && state.enemyBase.hp < 900;
  let g;
  if (hqThreat) {
    // 前出拦截：全军迎击冲我 HQ 的敌波次（在行军路上集中决战），而不是退回 HQ 角落被逐个吃掉
    let tgt = null, bestD = Infinity;
    for (const e of state.visibleEnemies) {
      const d = Math.hypot(e.x - mem.mhq.x, e.y - mem.mhq.y);
      if (d < bestD) { bestD = d; tgt = e; }
    }
    // 拦截点量化到 4 格，避免流场每 tick 重算（性能红线 25ms）
    const q = (v) => clamp(Math.floor(v / 4) * 4 + 2, 2, SIZE - 3);
    g = tgt && bestD < 45
      ? { x: q(tgt.x), y: q(tgt.y), key: 'hqdef', siege: false }
      : { x: mem.mhq.x, y: mem.mhq.y, key: 'hqdef', siege: false };
  }
  else if (def) {
    const amb = mem.ambush[def.id] !== undefined ? mem.ambush[def.id] : (mem.ambush[def.id] = findAmbush(def.x, def.y));
    g = amb
      ? { x: amb.x, y: amb.y, key: 'amb-' + def.id, siege: false }
      : { x: def.x, y: def.y, key: 'def-' + def.id, siege: false };
  }
  else if (mine(eFront) || late || ehqLow || (mine(core) && army >= 13)) g = { x: mem.siegeM.x, y: mem.siegeM.y, key: 'siegeM', siege: true };
  else if (mine(core) && (army >= 7 || state.tick > 900)) g = { x: eFront.x, y: eFront.y, key: 'efront', siege: false };
  else if (mine(myFront) && army >= 4) g = { x: core.x, y: core.y, key: 'core', siege: false };
  else {
    const amb = mem.ambush[myFront.id] !== undefined ? mem.ambush[myFront.id] : (mem.ambush[myFront.id] = findAmbush(myFront.x, myFront.y));
    g = amb
      ? { x: amb.x, y: amb.y, key: 'amb-' + myFront.id, siege: false }
      : { x: myFront.x, y: myFront.y, key: 'rally', siege: false };
  }

  mem.siegeActive = g.siege;
  mem.mainGoal = g;
}

function goalFor(u, state) {
  if (u.type === 'light') {
    const t = mem.lightTarget.get(u.id);
    const node = t ? mem.nodeById[t] : null;
    if (node && node.owner !== state.team && !(mem.siegeActive && Math.hypot(node.x - u.x, node.y - u.y) > 55)) {
      return { x: node.x, y: node.y, key: 'n-' + node.id };
    }
    let best = null, bestD = Infinity;
    for (const n of mem.nodes) {
      if (n.owner === state.team) continue;
      if (mem.siegeActive && Math.hypot(n.x - u.x, n.y - u.y) > 55) continue;
      const load = mem.lightLoad.get(n.id) || 0;
      if (load >= 3 && n.id !== t) continue;
      const d = Math.hypot(n.x - u.x, n.y - u.y);
      if (d < bestD) { bestD = d; best = n; }
    }
    if (best) {
      mem.lightTarget.set(u.id, best.id);
      return { x: best.x, y: best.y, key: 'n-' + best.id };
    }
  }
  const mg = mem.mainGoal;
  if (mg.siege) return u.type === 'light' ? mem.siegeL : mem.siegeM;
  return mg;
}

/* ---------- 索敌与开火 ---------- */
function losBlocked(u, tx, ty) {
  const dx = tx - u.x, dy = ty - u.y;
  const d = Math.hypot(dx, dy);
  const steps = Math.ceil(d / 0.8);
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const x = Math.floor(u.x + dx * t), y = Math.floor(u.y + dy * t);
    if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return true;
    if (mem.terrain[idxOf(x, y)] === T_MOUNTAIN) return true;
  }
  return false;
}

function pickTarget(state, u, cfg, rangeBonus) {
  const M = state.constants.matchups[u.type];
  const TR = state.constants.terrains;
  const maxR = cfg.maxRange + rangeBonus;
  const minR = cfg.minRange;
  let best = null, bestS = -Infinity;
  for (const e of state.visibleEnemies) {
    const d = Math.hypot(e.x - u.x, e.y - u.y);
    if (d > maxR || d < minR) continue;
    const m = M[e.type] || 1;
    let s = 0;
    if (m > 1.01) s += 70; else if (m < 0.99) s -= 70;
    s += (1 - e.hp / e.maxHp) * 55;
    const taken = (TR[e.terrain] && TR[e.terrain].damageTakenMultiplier) || 1;
    const dmg = Math.max(1, cfg.attack * m * taken);
    s -= Math.ceil(e.hp / dmg) * 7;
    s -= d * 1.2;
    if (s > bestS) { bestS = s; best = e; }
  }
  return best;
}

function makeFire(u, cfg, e) {
  if (cfg.weapon !== 'shell') return { targetId: e.id };
  const vx = e.vx || 0, vy = e.vy || 0;
  if (Math.hypot(vx, vy) > 0.3) {
    const ps = cfg.projectileSpeed || 1.5;
    const d0 = Math.hypot(e.x - u.x, e.y - u.y);
    let t = d0 / ps;
    let px = e.x + vx * t, py = e.y + vy * t;
    t = Math.hypot(px - u.x, py - u.y) / ps;
    px = e.x + vx * t; py = e.y + vy * t;
    // 限制在射程内
    const dx = px - u.x, dy = py - u.y;
    const dl = Math.hypot(dx, dy);
    const reach = Math.max(2, cfg.maxRange - 0.5);
    if (dl > reach) { px = u.x + dx / dl * reach; py = u.y + dy / dl * reach; }
    px = clamp(px, 0.5, SIZE - 0.5); py = clamp(py, 0.5, SIZE - 0.5);
    if (isFinite(px) && isFinite(py)) return { x: px, y: py };
  }
  return { targetId: e.id };
}

/* ---------- 出兵 ---------- */
function pickType(counts, state) {
  const total = Math.max(1, counts.light + counts.medium + counts.heavy);
  const t = state.tick;
  const heavyWant = t < 180 ? 0 : Math.min(14, Math.floor(total * 0.17) + (t > 700 ? 1 : 0) + 1);
  const lightWant = Math.min(13, Math.floor(total * 0.3) + 2);
  if (counts.heavy < heavyWant) return 'heavy';
  if (counts.light < lightWant) return 'light';
  return 'medium';
}

function planSpawns(state) {
  const C = state.constants.units;
  const spawns = [];
  if (state.myUnits.length >= state.unitCap - 2) return spawns;
  const counts = { light: mem.counts.light, medium: mem.counts.medium, heavy: mem.counts.heavy };
  // 出兵点：越靠前的己方节点越好（要求本 tick 可出兵）
  let bestNode = null, bestScore = -Infinity;
  for (const n of mem.nodes) {
    if (n.owner !== state.team || !n.canSpawn) continue;
    const s = Math.hypot(n.x - mem.mhq.x, n.y - mem.mhq.y) - Math.hypot(n.x - mem.ehq.x, n.y - mem.ehq.y);
    if (s > bestScore) { bestScore = s; bestNode = n; }
  }
  const spots = [];
  if (bestNode) spots.push(bestNode.id);
  if (state.myBase.spawnCooldown <= 0 && state.myBase.id !== (bestNode && bestNode.id)) spots.push(state.myBase.id);
  let spent = 0;
  for (let i = 0; i < spots.length; i++) {
    const type = pickType(counts, state);
    const cost = C[type].cost;
    if (state.resources - spent < cost) break;
    spawns.push({ nodeId: spots[i], unitType: type });
    counts[type]++;
    spent += cost;
  }
  return spawns;
}

/* ---------- 主循环 ---------- */
function planActions(state) {
  const C = state.constants.units;
  const TR = state.constants.terrains;
  const actions = [];
  for (const u of state.myUnits) {
    const cfg = C[u.type];
    const terr = TR[u.terrain] || TR[0];
    const spd = Math.min(2.5, cfg.speed * (terr.speedMultiplier || 1));
    const rangeBonus = terr.rangeBonus || 0;

    // 1) 规避已锁定的来袭火力
    let dodge = null;
    for (const p of state.visibleProjectiles) {
      if (p.locked !== true) continue;
      const dd = Math.hypot(p.toX - u.x, p.toY - u.y);
      if (dd < p.splashRadius + p.hitRadius + cfg.radius + 0.6) { dodge = p; break; }
    }

    // 2) 最近敌人（供重坦拉开距离 / 残血轻坦脱离）
    let ne = null, neD = Infinity;
    for (const e of state.visibleEnemies) {
      const d = Math.hypot(e.x - u.x, e.y - u.y);
      if (d < neD) { neD = d; ne = e; }
    }

    const target = pickTarget(state, u, cfg, rangeBonus);
    const blocked = target && u.type !== 'heavy' ? losBlocked(u, target.x, target.y) : false;

    // 3) 开火决策
    const hqD = Math.hypot(mem.ehq.x - u.x, mem.ehq.y - u.y);
    const canHQ = hqD <= cfg.maxRange + rangeBonus + 2.4;
    let fire;
    if (u.type === 'heavy') {
      if (canHQ) fire = { targetId: mem.ehq.id };
      else if (target && neD >= cfg.minRange) fire = { targetId: target.id };
    } else if (target && !blocked) {
      fire = makeFire(u, cfg, target);
    } else if (target && u.type === 'medium') {
      fire = { targetId: target.id, highArc: true };   // 被山挡住 → 高抛
    } else if (canHQ && !(u.type === 'light' && losBlocked(u, mem.ehq.x, mem.ehq.y))) {
      fire = { targetId: mem.ehq.id };
    }

    const g0 = goalFor(u, state);
    // 局部兵力对比：劣势时继续向目标行军集中（且战且走），均势/优势才驻停对射
    let friends = 0, foes = 0;
    for (const m of state.myUnits) {
      if (m.id !== u.id && Math.hypot(m.x - u.x, m.y - u.y) < 16) friends++;
    }
    for (const e of state.visibleEnemies) {
      if (Math.hypot(e.x - u.x, e.y - u.y) < 16) foes++;
    }
    const isDefGoal = g0 && (g0.key === 'hqdef' || g0.key.startsWith('def-') || g0.key.startsWith('amb-') || g0.key.startsWith('rally'));
    const gDist = g0 ? Math.hypot(g0.x - u.x, g0.y - u.y) : Infinity;
    const marchHard = u.type !== 'light' && g0 && (!holdFightOk(friends, foes) || (isDefGoal && gDist > 14));

    // 4) 移动决策
    let move = null;
    if (dodge) {
      move = awayFrom(u, dodge.toX, dodge.toY, spd, state.tick);
    } else if (u.type === 'heavy' && ne && neD < cfg.minRange + 2.2) {
      move = awayFrom(u, ne.x, ne.y, spd, state.tick);   // 重坦保持最小射程
    } else if (u.type === 'light' && ne && u.hp <= u.maxHp * 0.45 &&
               ((ne.type === 'medium' && neD < 9) || neD < 7)) {
      move = awayFrom(u, ne.x, ne.y, spd, state.tick);   // 残血轻坦脱离
    } else if (ne && u.hp <= u.maxHp * 0.7 && neD < 14 && crushRetreat(state, u)) {
      move = awayFrom(u, ne.x, ne.y, spd, state.tick);   // 被围殴且没队友：撤
    } else if (target && !marchHard && (u.type === 'heavy' || !blocked || u.type === 'medium')) {
      mem.stuck.set(u.id, 0);
      // 交火：中坦在装填时横向摆动躲炮，其余原地输出
      if (u.type === 'medium' && u.attackCooldown > 3 && neD > 2.5) {
        let dx = target.x - u.x, dy = target.y - u.y;
        const dl = Math.hypot(dx, dy) || 1;
        dx /= dl; dy /= dl;
        const phase = ((hashStr(u.id) + Math.floor(state.tick / 16)) % 2 === 0) ? 1 : -1;
        move = { dx: -dy * phase * spd * 0.65, dy: dx * phase * spd * 0.65 };
      }
    } else {
      if (g0) move = steer(u, g0.x, g0.y, g0.key, spd, state.tick);
      if (!move) mem.stuck.set(u.id, 0);
    }

    const act = { unitId: u.id };
    if (move) act.move = move;
    if (fire) act.fire = fire;
    actions.push(act);
  }
  return actions;
}

function onTick(state) {
  try {
    mem.tick = state.tick;
    mem.fieldBudget = 2;
    if (!mem.ready) initMem(state);
    learnTerrain(state);
    updateNodes(state);
    let nL = 0, nM = 0, nH = 0;
    for (const u of state.myUnits) {
      if (u.type === 'light') nL++; else if (u.type === 'medium') nM++; else nH++;
    }
    mem.counts = { light: nL, medium: nM, heavy: nH };
    computeMainGoal(state);
    assignLights(state);
    const spawns = planSpawns(state);
    const actions = planActions(state);
    const logs = state.tick % 100 === 0
      ? ['t' + state.tick + ' u' + state.myUnits.length + ' L' + nL + '/M' + nM + '/H' + nH + ' r' + Math.floor(state.resources) + ' g' + mem.mainGoal.key]
      : [];
    return { spawns, actions, logs };
  } catch (err) {
    return { spawns: [], actions: [], logs: ['ERR ' + (err && err.message)] };
  }
}
