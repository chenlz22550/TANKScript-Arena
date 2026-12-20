// @model Gemini Hydrogen
// @effort xhigh
// @date 2026-12-20
// @script 星穹铁骑指挥官

const MAP_SIZE = 150;
const TILE_COUNT = MAP_SIZE * MAP_SIZE;
const UNKNOWN = 255;
const GRID_BINS = 15;

const BASE_NODES_RED = [
  { key: 'ownSafe', x: 28, y: 120, income: 16, val: 0, kind: 'safe' },
  { key: 'ownExp', x: 60, y: 132, income: 20, val: 1, kind: 'expansion' },
  { key: 'ownFlank', x: 32, y: 34, income: 26, val: 2, kind: 'flank' },
  { key: 'ownFront', x: 58, y: 92, income: 30, val: 2, kind: 'front' },
  { key: 'core', x: 75, y: 75, income: 46, val: 4, kind: 'core' },
  { key: 'enemyFront', x: 92, y: 58, income: 30, val: 2, kind: 'front' },
  { key: 'enemyFlank', x: 118, y: 116, income: 26, val: 2, kind: 'flank' },
  { key: 'enemyExp', x: 90, y: 18, income: 20, val: 1, kind: 'expansion' },
  { key: 'enemySafe', x: 122, y: 30, income: 16, val: 0, kind: 'safe' }
];

const DX8 = [1, 1, 0, -1, -1, -1, 0, 1];
const DY8 = [0, 1, 1, 1, 0, -1, -1, -1];
const DCOST8 = [1, Math.SQRT2, 1, Math.SQRT2, 1, Math.SQRT2, 1, Math.SQRT2];

const mem = {
  init: false,
  team: 'red',
  myBase: null,
  enemyBase: null,
  grid: new Uint8Array(TILE_COUNT),
  tileCost: new Float32Array(TILE_COUNT),
  dirtyObs: 0,
  dirtyTotal: 0,
  lastFlowDirtyTick: -999,
  nodes: [],
  nodeMap: new Map(),
  nodeById: new Map(),
  flows: new Map(),
  flowBuildQueue: [],
  flowKeys: [],
  flowCursor: 0,
  usedFlowKeys: new Set(),
  enemyMem: new Map(),
  seenTypes: { light: 0.3, medium: 1.5, heavy: 0.4 },
  inFlight: [],
  openingAssign: new Map(),
  raiderIds: new Set(),
  pushWaveMode: false,
  heapIdx: new Int32Array(TILE_COUNT),
  heapDist: new Float32Array(TILE_COUNT),
  heapPos: new Int32Array(TILE_COUNT),
  closed: new Uint8Array(TILE_COUNT),
  allyBins: Array.from({ length: GRID_BINS * GRID_BINS }, () => []),
  enemyBins: Array.from({ length: GRID_BINS * GRID_BINS }, () => [])
};

mem.grid.fill(UNKNOWN);
mem.tileCost.fill(1.04);

const dist2 = (ax, ay, bx, by) => (ax - bx) * (ax - bx) + (ay - by) * (ay - by);
const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function updateSingleTileCost(x, y, T) {
  if (x < 0 || y < 0 || x >= MAP_SIZE || y >= MAP_SIZE) return;
  const i = y * MAP_SIZE + x;
  const t = mem.grid[i];
  if (t === 1) { mem.tileCost[i] = 1e9; return; }
  const px = x + 0.5, py = y + 0.5;
  if (dist2(px, py, mem.myBase.x, mem.myBase.y) < 9.5 || dist2(px, py, mem.enemyBase.x, mem.enemyBase.y) < 9.5) {
    mem.tileCost[i] = 1e9; return;
  }
  let base = 1.04;
  if (t !== UNKNOWN) {
    if (!T[t].passable) { mem.tileCost[i] = 1e9; return; }
    if (t === 2) base = 0.72;
    else if (t === 0) base = 1.0;
    else if (t === 5) base = 1.06;
    else if (t === 3) base = 1.24;
    else if (t === 4) base = 3.9;
  }
  if (t !== 2) {
    let nearMtn = 0;
    if (x > 0 && mem.grid[i - 1] === 1) nearMtn++;
    if (x < MAP_SIZE - 1 && mem.grid[i + 1] === 1) nearMtn++;
    if (y > 0 && mem.grid[i - MAP_SIZE] === 1) nearMtn++;
    if (y < MAP_SIZE - 1 && mem.grid[i + MAP_SIZE] === 1) nearMtn++;
    if (nearMtn > 0) base += nearMtn * 0.55;
  }
  mem.tileCost[i] = base;
}

function initOnce(state) {
  mem.init = true;
  mem.team = state.team;
  const isRed = state.team === 'red';
  mem.myBase = { id: state.myBase.id, x: state.myBase.x, y: state.myBase.y };
  mem.enemyBase = {
    id: isRed ? 'blue-hq' : 'red-hq',
    x: state.mapSize - state.myBase.x,
    y: state.mapSize - state.myBase.y
  };
  const T = state.constants.terrains;
  for (const b of [mem.myBase, mem.enemyBase]) {
    const cx = Math.floor(b.x), cy = Math.floor(b.y);
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) updateSingleTileCost(cx + dx, cy + dy, T);
    }
  }

  mem.nodes = BASE_NODES_RED.map((bn) => {
    const x = isRed ? bn.x : MAP_SIZE - bn.x;
    const y = isRed ? bn.y : MAP_SIZE - bn.y;
    const owner = bn.key === 'ownSafe' ? state.team : bn.key === 'enemySafe' ? (isRed ? 'blue' : 'red') : 'neutral';
    const node = {
      key: bn.key, id: null, x, y, income: bn.income, val: bn.val, kind: bn.kind,
      owner, captureProgress: owner === 'red' ? 100 : owner === 'blue' ? -100 : 0,
      lastSeen: -1, canSpawn: false, spawnCooldown: 0
    };
    mem.nodeMap.set(bn.key, node);
    return node;
  });

  const flowTargets = [
    { key: 'myHQ', x: mem.myBase.x, y: mem.myBase.y },
    { key: 'enemyHQ', x: mem.enemyBase.x, y: mem.enemyBase.y },
    ...mem.nodes.filter((n) => n.key !== 'ownSafe' && n.key !== 'enemySafe').map((n) => ({ key: n.key, x: n.x, y: n.y }))
  ];
  for (const t of flowTargets) {
    mem.flows.set(t.key, {
      key: t.key, tx: t.x, ty: t.y,
      dir: new Int8Array(TILE_COUNT),
      dist: new Float32Array(TILE_COUNT),
      dirty: true, builtAt: -999
    });
    mem.flowKeys.push(t.key);
  }
  mem.flowBuildQueue = ['ownFront', 'ownExp', 'core', 'enemyHQ', 'ownFlank', 'enemyFlank', 'enemyFront', 'enemyExp', 'myHQ'];

  for (const u of state.myUnits) mem.openingAssign.set(u.id, 'ownFront');
}

function terrainAt(x, y) {
  const tx = Math.floor(x), ty = Math.floor(y);
  if (tx < 0 || ty < 0 || tx >= MAP_SIZE || ty >= MAP_SIZE) return 1;
  return mem.grid[ty * MAP_SIZE + tx];
}

function buildFlowField(flow) {
  const dArr = flow.dist;
  const dirArr = flow.dir;
  const cost = mem.tileCost;
  const hIdx = mem.heapIdx;
  const hDist = mem.heapDist;
  const hPos = mem.heapPos;
  const closed = mem.closed;

  dArr.fill(1e9);
  dirArr.fill(-1);
  hPos.fill(-1);
  closed.fill(0);

  let heapSize = 0;
  const pushHeap = (idx, d) => {
    let cur = hPos[idx];
    if (cur === -1) {
      cur = heapSize++;
      hIdx[cur] = idx;
      hPos[idx] = cur;
    } else if (d >= hDist[cur]) return;
    hDist[cur] = d;
    while (cur > 0) {
      const p = (cur - 1) >> 1;
      if (hDist[p] <= d) break;
      const pi = hIdx[p];
      hIdx[cur] = pi;
      hPos[pi] = cur;
      cur = p;
    }
    hIdx[cur] = idx;
    hPos[idx] = cur;
  };

  const cx0 = clamp(Math.floor(flow.tx), 1, MAP_SIZE - 2);
  const cy0 = clamp(Math.floor(flow.ty), 1, MAP_SIZE - 2);
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const nx = cx0 + dx, ny = cy0 + dy;
      if (nx < 0 || ny < 0 || nx >= MAP_SIZE || ny >= MAP_SIZE) continue;
      const ni = ny * MAP_SIZE + nx;
      if (cost[ni] < 1e8) {
        const d0 = Math.hypot(nx + 0.5 - flow.tx, ny + 0.5 - flow.ty);
        if (d0 <= 1.45) { dArr[ni] = d0; pushHeap(ni, d0); }
      }
    }
  }
  if (heapSize === 0) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const nx = cx0 + dx, ny = cy0 + dy;
        if (nx < 0 || ny < 0 || nx >= MAP_SIZE || ny >= MAP_SIZE) continue;
        const ni = ny * MAP_SIZE + nx;
        if (cost[ni] < 1e8) {
          const d0 = Math.hypot(nx + 0.5 - flow.tx, ny + 0.5 - flow.ty);
          dArr[ni] = d0; pushHeap(ni, d0);
        }
      }
    }
  }

  while (heapSize > 0) {
    const u = hIdx[0];
    const ud = hDist[0];
    heapSize--;
    if (heapSize > 0) {
      const lastIdx = hIdx[heapSize];
      const lastD = hDist[heapSize];
      let cur = 0;
      while (true) {
        let l = (cur << 1) + 1;
        if (l >= heapSize) break;
        const r = l + 1;
        if (r < heapSize && hDist[r] < hDist[l]) l = r;
        if (lastD <= hDist[l]) break;
        const ci = hIdx[l];
        hIdx[cur] = ci;
        hDist[cur] = hDist[l];
        hPos[ci] = cur;
        cur = l;
      }
      hIdx[cur] = lastIdx;
      hPos[lastIdx] = cur;
      hDist[cur] = lastD;
    }
    hPos[u] = -1;
    if (closed[u]) continue;
    closed[u] = 1;

    const ux = u % MAP_SIZE;
    const uy = (u - ux) / MAP_SIZE;
    for (let k = 0; k < 8; k++) {
      const nx = ux + DX8[k];
      const ny = uy + DY8[k];
      if (nx < 0 || ny < 0 || nx >= MAP_SIZE || ny >= MAP_SIZE) continue;
      const v = ny * MAP_SIZE + nx;
      if (closed[v] || cost[v] >= 1e8) continue;
      if (DX8[k] !== 0 && DY8[k] !== 0) {
        if (cost[uy * MAP_SIZE + nx] >= 1e8 || cost[ny * MAP_SIZE + ux] >= 1e8) continue;
      }
      const nd = ud + DCOST8[k] * cost[v];
      if (nd < dArr[v]) {
        dArr[v] = nd;
        dirArr[v] = (k + 4) & 7;
        pushHeap(v, nd);
      }
    }
  }
  flow.dirty = false;
}

function isWalkableLine(ax, ay, bx, by, avoidSwamp = true) {
  const dx = bx - ax, dy = by - ay;
  const len = Math.hypot(dx, dy);
  if (len < 0.5) return true;
  const steps = Math.ceil(len * 1.8);
  for (let i = 1; i <= steps; i++) {
    const f = i / steps;
    const px = ax + dx * f, py = ay + dy * f;
    const t = terrainAt(px, py);
    if (t === 1) return false;
    if (avoidSwamp && t === 4) return false;
    if (terrainAt(px + 0.42, py) === 1 || terrainAt(px - 0.42, py) === 1 ||
        terrainAt(px, py + 0.42) === 1 || terrainAt(px, py - 0.42) === 1) return false;
  }
  return true;
}

function getFlowStep(u, flowKey, targetX, targetY) {
  mem.usedFlowKeys.add(flowKey);
  const dDirect = dist(u.x, u.y, targetX, targetY);
  if (dDirect < 6 && isWalkableLine(u.x, u.y, targetX, targetY, false)) {
    return { dx: targetX - u.x, dy: targetY - u.y };
  }
  if (dDirect < 24 && isWalkableLine(u.x, u.y, targetX, targetY, true)) {
    return { dx: targetX - u.x, dy: targetY - u.y };
  }
  const flow = mem.flows.get(flowKey);
  if (!flow || flow.builtAt < 0) {
    return { dx: targetX - u.x, dy: targetY - u.y };
  }
  const cx = clamp(Math.floor(u.x), 0, MAP_SIZE - 1);
  const cy = clamp(Math.floor(u.y), 0, MAP_SIZE - 1);
  const idx = cy * MAP_SIZE + cx;
  const d = flow.dir[idx];
  if (d < 0) {
    let bestD = 1e9, bx = targetX, by = targetY;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = clamp(cx + dx, 0, MAP_SIZE - 1);
        const ny = clamp(cy + dy, 0, MAP_SIZE - 1);
        const ni = ny * MAP_SIZE + nx;
        if (flow.dist[ni] < bestD) { bestD = flow.dist[ni]; bx = nx + 0.5; by = ny + 0.5; }
      }
    }
    return { dx: bx - u.x, dy: by - u.y };
  }
  let px = cx, py = cy;
  let bestLx = cx + 0.5 + DX8[d], bestLy = cy + 0.5 + DY8[d];
  for (let step = 0; step < 6; step++) {
    const k = flow.dir[py * MAP_SIZE + px];
    if (k < 0) break;
    px += DX8[k];
    py += DY8[k];
    const candX = px + 0.5, candY = py + 0.5;
    if (step >= 1 && isWalkableLine(u.x, u.y, candX, candY, true)) {
      bestLx = candX;
      bestLy = candY;
    }
  }
  return { dx: bestLx - u.x, dy: bestLy - u.y };
}

function coverAtTile(state, tx, ty) {
  if (tx < 0 || ty < 0 || tx >= MAP_SIZE || ty >= MAP_SIZE) return 2.4;
  const t = mem.grid[ty * MAP_SIZE + tx];
  if (t === UNKNOWN) return 0;
  return state.constants.terrains[t].coverHeight;
}

function elevAtPos(state, x, y) {
  const t = terrainAt(x, y);
  if (t === UNKNOWN) return 0;
  return state.constants.terrains[t].elevation;
}

function removeDisc(intervals, ax, ay, dx, dy, qx, qy, r) {
  const A = dx * dx + dy * dy;
  if (A < 1e-12) return intervals;
  const fx = ax - qx, fy = ay - qy;
  const B = 2 * (fx * dx + fy * dy);
  const C = fx * fx + fy * fy - r * r;
  const disc = B * B - 4 * A * C;
  if (disc <= 0) return intervals;
  const sq = Math.sqrt(disc), s0 = (-B - sq) / (2 * A), s1 = (-B + sq) / (2 * A);
  const out = [];
  for (let i = 0; i < intervals.length; i++) {
    const lo = intervals[i][0], hi = intervals[i][1];
    if (s1 <= lo || s0 >= hi) { out.push([lo, hi]); continue; }
    if (s0 > lo) out.push([lo, s0]);
    if (s1 < hi) out.push([s1, hi]);
  }
  return out;
}

function arcLineClear(state, ax, ay, bx, by, weapon, highArc, isBase) {
  const B = state.constants.ballistics;
  const startZ = elevAtPos(state, ax, ay) + B.muzzleHeight;
  const endZ = elevAtPos(state, bx, by) + (isBase ? 1.0 : B.muzzleHeight);
  const dx = bx - ax, dy = by - ay;
  const d = Math.hypot(dx, dy);
  if (d < 0.8) return true;

  let arcH = 0;
  if (weapon === 'shell') {
    arcH = highArc
      ? Math.max(3.2, d * 0.5)
      : Math.min(1.2, Math.max(0.3, (d - 3) * 0.12)) + Math.max(0, startZ - endZ) * 0.5;
  } else if (weapon === 'missile') {
    arcH = Math.min(18, Math.max(8, d * 0.42));
  }

  let cx = Math.floor(ax), cy = Math.floor(ay);
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const tDX = stepX ? Math.abs(1 / dx) : 1e9;
  const tDY = stepY ? Math.abs(1 / dy) : 1e9;
  let tMX = stepX ? ((stepX > 0 ? cx + 1 - ax : ax - cx) * tDX) : 1e9;
  let tMY = stepY ? ((stepY > 0 ? cy + 1 - ay : ay - cy) * tDY) : 1e9;
  let s0 = 0;
  const zAt = (s) => startZ + (endZ - startZ) * s + 4 * arcH * s * (1 - s);

  for (let guard = 0; guard < 150 && s0 < 1; guard++) {
    const s1 = Math.min(1, tMX, tMY);
    const cov = coverAtTile(state, cx, cy);
    if (cov > 0.05 && s1 > s0 && (zAt(s0) <= cov || zAt(s1) <= cov)) {
      let parts = [[s0, s1]];
      parts = removeDisc(parts, ax, ay, dx, dy, ax, ay, 0.35);
      parts = removeDisc(parts, ax, ay, dx, dy, bx, by, 0.35);
      for (let i = 0; i < parts.length; i++) {
        if (zAt(parts[i][0]) <= cov || zAt(parts[i][1]) <= cov) return false;
      }
    }
    if (s1 >= 1) break;
    if (tMX < tMY) { cx += stepX; tMX += tDX; }
    else { cy += stepY; tMY += tDY; }
    s0 = s1;
  }
  return true;
}

function queryBin(bins, x, y, radius) {
  const r2 = radius * radius;
  const bx0 = clamp(Math.floor((x - radius) / 10), 0, GRID_BINS - 1);
  const bx1 = clamp(Math.floor((x + radius) / 10), 0, GRID_BINS - 1);
  const by0 = clamp(Math.floor((y - radius) / 10), 0, GRID_BINS - 1);
  const by1 = clamp(Math.floor((y + radius) / 10), 0, GRID_BINS - 1);
  const res = [];
  for (let by = by0; by <= by1; by++) {
    for (let bx = bx0; bx <= bx1; bx++) {
      const bin = bins[by * GRID_BINS + bx];
      for (let i = 0; i < bin.length; i++) {
        const a = bin[i];
        if (dist2(x, y, a.x, a.y) <= r2) res.push(a);
      }
    }
  }
  return res;
}

function solveShellLead(u, e, speed, maxRange, state) {
  const dNow = dist(u.x, u.y, e.x, e.y);
  const spd = Math.hypot(e.vx, e.vy);
  const prevMem = mem.enemyMem.get(e.id);
  const prevSpd = prevMem ? Math.hypot(prevMem.pvx ?? e.vx, prevMem.pvy ?? e.vy) : spd;

  if (spd < 0.14 || dNow <= 3.2) {
    if (arcLineClear(state, u.x, u.y, e.x, e.y, 'shell', false, false)) return { cmd: { targetId: e.id }, blocked: false };
    if (arcLineClear(state, u.x, u.y, e.x, e.y, 'shell', true, false)) return { cmd: { targetId: e.id, highArc: true }, blocked: false };
    return { cmd: null, blocked: true };
  }

  let nearStop = false;
  if (prevSpd > 0.1 && (e.vx * (prevMem?.pvx ?? e.vx) + e.vy * (prevMem?.pvy ?? e.vy)) / (spd * prevSpd) < 0.85) {
    nearStop = true;
  }
  if (!nearStop) {
    for (const n of mem.nodes) {
      if (dist2(e.x, e.y, n.x, n.y) < 30 && n.owner !== (state.team === 'red' ? 'blue' : 'red')) { nearStop = true; break; }
    }
  }
  if (!nearStop) {
    const bx0 = clamp(Math.floor(e.x / 10), 0, GRID_BINS - 1);
    const by0 = clamp(Math.floor(e.y / 10), 0, GRID_BINS - 1);
    for (let dy = -1; dy <= 1 && !nearStop; dy++) {
      const by = by0 + dy;
      if (by < 0 || by >= GRID_BINS) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const bx = bx0 + dx;
        if (bx < 0 || bx >= GRID_BINS) continue;
        const bin = mem.allyBins[by * GRID_BINS + bx];
        for (let i = 0; i < bin.length; i++) {
          if (dist2(e.x, e.y, bin[i].x, bin[i].y) < 64) { nearStop = true; break; }
        }
      }
    }
  }

  const rx = e.x - u.x, ry = e.y - u.y;
  const vx = e.vx, vy = e.vy;
  const a = vx * vx + vy * vy - speed * speed;
  const b = 2 * (rx * vx + ry * vy);
  const c = rx * rx + ry * ry;
  let t = dNow / speed;
  if (Math.abs(a) < 1e-6) {
    if (Math.abs(b) > 1e-6) t = Math.max(0.5, -c / b);
  } else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const sq = Math.sqrt(disc);
      const t1 = (-b - sq) / (2 * a);
      const t2 = (-b + sq) / (2 * a);
      const cand = [t1, t2].filter((x) => x > 0);
      if (cand.length) t = Math.min(...cand);
    }
  }

  const scale = nearStop ? 0.52 : 0.88;
  t = clamp(t * scale, 0.3, 4.2);

  let px = e.x + vx * t;
  let py = e.y + vy * t;
  if (terrainAt(px, py) === 1) {
    for (const f of [0.6, 0.3, 0]) {
      const tx = e.x + vx * t * f, ty = e.y + vy * t * f;
      if (terrainAt(tx, ty) !== 1) { px = tx; py = ty; break; }
    }
  }
  px = clamp(px, 0.5, MAP_SIZE - 0.5);
  py = clamp(py, 0.5, MAP_SIZE - 0.5);

  if (dist(u.x, u.y, px, py) <= maxRange && arcLineClear(state, u.x, u.y, px, py, 'shell', false, false)) {
    return { cmd: { x: px, y: py }, blocked: false };
  }
  if (dNow <= maxRange && arcLineClear(state, u.x, u.y, e.x, e.y, 'shell', false, false)) {
    return { cmd: { targetId: e.id }, blocked: false };
  }
  if (spd < 0.35 && dNow <= maxRange && arcLineClear(state, u.x, u.y, e.x, e.y, 'shell', true, false)) {
    return { cmd: { targetId: e.id, highArc: true }, blocked: false };
  }
  return { cmd: null, blocked: true };
}

function updateKnowledge(state) {
  const T = state.constants.terrains;
  for (const [x, y, t] of state.newlyExploredTiles) {
    const i = y * MAP_SIZE + x;
    if (mem.grid[i] === UNKNOWN) {
      const mx = MAP_SIZE - 1 - x, my = MAP_SIZE - 1 - y;
      mem.grid[i] = t;
      mem.grid[my * MAP_SIZE + mx] = t;
      updateSingleTileCost(x, y, T);
      updateSingleTileCost(mx, my, T);
      if (t === 1) {
        updateSingleTileCost(x - 1, y, T); updateSingleTileCost(x + 1, y, T);
        updateSingleTileCost(x, y - 1, T); updateSingleTileCost(x, y + 1, T);
        updateSingleTileCost(mx - 1, my, T); updateSingleTileCost(mx + 1, my, T);
        updateSingleTileCost(mx, my - 1, T); updateSingleTileCost(mx, my + 1, T);
      }
      mem.dirtyTotal += 2;
      if (t === 1 || t === 4) mem.dirtyObs += 2;
    }
  }

  for (let i = 0; i < mem.allyBins.length; i++) {
    mem.allyBins[i].length = 0;
    mem.enemyBins[i].length = 0;
  }
  for (const u of state.myUnits) {
    const bx = clamp(Math.floor(u.x / 10), 0, GRID_BINS - 1);
    const by = clamp(Math.floor(u.y / 10), 0, GRID_BINS - 1);
    mem.allyBins[by * GRID_BINS + bx].push(u);
  }
  for (const e of state.visibleEnemies) {
    const bx = clamp(Math.floor(e.x / 10), 0, GRID_BINS - 1);
    const by = clamp(Math.floor(e.y / 10), 0, GRID_BINS - 1);
    mem.enemyBins[by * GRID_BINS + bx].push(e);
  }

  if (state.tick > 0 && ((mem.dirtyObs >= 10 && state.tick - mem.lastFlowDirtyTick >= 15) || (mem.dirtyTotal >= 80 && state.tick - mem.lastFlowDirtyTick >= 35))) {
    for (const f of mem.flows.values()) f.dirty = true;
    mem.dirtyObs = 0;
    mem.dirtyTotal = 0;
    mem.lastFlowDirtyTick = state.tick;
  }

  if (state.tick >= 1) {
    if (mem.flowBuildQueue.length > 0) {
      const k = mem.flowBuildQueue.shift();
      const f = mem.flows.get(k);
      if (f) { buildFlowField(f); f.builtAt = state.tick; }
    } else {
      for (let step = 0; step < mem.flowKeys.length; step++) {
        const k = mem.flowKeys[(mem.flowCursor + step) % mem.flowKeys.length];
        const f = mem.flows.get(k);
        if (f && f.dirty && (mem.usedFlowKeys.has(k) || k === 'core' || k === 'enemyHQ' || k === 'ownFront')) {
          buildFlowField(f);
          f.builtAt = state.tick;
          mem.flowCursor = (mem.flowCursor + step + 1) % mem.flowKeys.length;
          break;
        }
      }
    }
  }

  for (const vn of state.visibleResourceNodes) {
    let mn = mem.nodeById.get(vn.id);
    if (!mn) {
      mn = mem.nodes.find((n) => dist2(n.x, n.y, vn.x, vn.y) < 4);
      if (mn) { mn.id = vn.id; mem.nodeById.set(vn.id, mn); }
    }
    if (mn) {
      mn.owner = vn.owner;
      mn.captureProgress = vn.captureProgress;
      mn.lastSeen = state.tick;
      mn.canSpawn = vn.canSpawn;
      mn.spawnCooldown = vn.spawnCooldown;
    }
  }
  const visSet = new Set(state.visibleResourceNodes.map((n) => n.id));
  for (const n of mem.nodes) {
    if (n.id && !visSet.has(n.id)) n.canSpawn = false;
  }

  const visEnemies = new Set();
  for (const e of state.visibleEnemies) {
    visEnemies.add(e.id);
    const prev = mem.enemyMem.get(e.id);
    if (!prev) mem.seenTypes[e.type] += 1;
    mem.enemyMem.set(e.id, {
      ...e,
      pvx: prev ? prev.vx : e.vx,
      pvy: prev ? prev.vy : e.vy,
      lastSeen: state.tick
    });
  }
  for (const k of ['light', 'medium', 'heavy']) mem.seenTypes[k] *= 0.996;
  for (const [eid, em] of mem.enemyMem) {
    if (visEnemies.has(eid)) continue;
    let inVision = dist2(em.x, em.y, mem.myBase.x, mem.myBase.y) <= 20 * 20;
    if (!inVision) {
      const bx0 = clamp(Math.floor(em.x / 10), 0, GRID_BINS - 1);
      const by0 = clamp(Math.floor(em.y / 10), 0, GRID_BINS - 1);
      for (let dy = -2; dy <= 2 && !inVision; dy++) {
        const by = by0 + dy; if (by < 0 || by >= GRID_BINS) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const bx = bx0 + dx; if (bx < 0 || bx >= GRID_BINS) continue;
          const bin = mem.allyBins[by * GRID_BINS + bx];
          for (let i = 0; i < bin.length; i++) {
            const u = bin[i];
            const vr = state.constants.units[u.type].vision;
            if (dist2(em.x, em.y, u.x, u.y) <= vr * vr * 0.62) { inVision = true; break; }
          }
          if (inVision) break;
        }
      }
    }
    if (inVision || state.tick - em.lastSeen > 120) mem.enemyMem.delete(eid);
  }

  mem.inFlight = mem.inFlight.filter((p) => p.etaTick >= state.tick);
}

function decideSpawns(state, homeThreat, myCount, enemyMemCount) {
  const C = state.constants.units;
  if (myCount >= state.unitCap) return [];

  const counts = { light: 0, medium: 0, heavy: 0 };
  for (const u of state.myUnits) counts[u.type]++;

  const eSum = mem.seenTypes.light + mem.seenTypes.medium + mem.seenTypes.heavy + 0.01;
  const eL = mem.seenTypes.light / eSum;
  const eM = mem.seenTypes.medium / eSum;
  const pureLightRush = eL > 0.60 && eM < 0.32;

  let wM = 0.65, wH = 0.35;
  if (state.tick < 110 || pureLightRush || homeThreat.urgent) {
    wM = 1.0; wH = 0.0;
  } else if (eM > 0.50) {
    wM = 0.62; wH = 0.38;
  }

  const spawnSites = [];
  if (state.myBase.spawnCooldown <= 0) {
    spawnSites.push({ id: mem.myBase.id, x: mem.myBase.x, y: mem.myBase.y, isBase: true, safety: 100 });
  }
  for (const n of state.visibleResourceNodes) {
    if (!n.canSpawn) continue;
    let minEnemyD = 999;
    for (const e of mem.enemyMem.values()) {
      const d = dist(n.x, n.y, e.x, e.y);
      if (d < minEnemyD) minEnemyD = d;
    }
    spawnSites.push({ id: n.id, x: n.x, y: n.y, isBase: false, safety: minEnemyD });
  }
  if (!spawnSites.length) return [];

  let res = state.resources;
  if (state.tick === 0 && res >= 200) {
    const safeNode = spawnSites.find((s) => !s.isBase);
    const hqSite = spawnSites.find((s) => s.isBase);
    if (safeNode && hqSite) {
      return [
        { nodeId: safeNode.id, unitType: 'medium' },
        { nodeId: hqSite.id, unitType: 'medium' }
      ];
    }
  }

  let curIncome = state.constants.strategic.baseIncomePerSec;
  for (const n of mem.nodes) if (n.owner === state.team) curIncome += n.income;
  const coreNode = mem.nodeMap.get('core');
  const coreSecure = coreNode.owner === state.team || curIncome >= 70;

  const pickNeededType = () => {
    const canHeavy = wH > 0 && curIncome >= 55 && counts.medium >= Math.max(4, counts.heavy * 2 + 1);
    if (!canHeavy) return 'medium';
    const totalMH = Math.max(1, counts.medium + counts.heavy);
    const defM = wM - counts.medium / totalMH;
    const defH = wH - counts.heavy / totalMH;
    return defH >= defM ? 'heavy' : 'medium';
  };

  let want = pickNeededType();
  if (want === 'heavy' && res < C.heavy.cost) {
    const shouldWait = coreSecure && myCount >= enemyMemCount && res >= 112 && !pureLightRush;
    if (shouldWait) return [];
    if (res >= C.medium.cost) want = 'medium';
    else return [];
  }
  if (res < C[want].cost) return [];

  const focus = homeThreat.urgent ? homeThreat.pos : mem.enemyBase;
  const pickSiteFor = (uType) => {
    let best = null, bestScore = -1e9;
    for (let i = 0; i < spawnSites.length; i++) {
      const s = spawnSites[i];
      if (!s) continue;
      if (uType === 'heavy' && !s.isBase && s.safety < 14) continue;
      let score = 200 - dist(s.x, s.y, focus.x, focus.y);
      if (uType === 'heavy') score += Math.min(s.safety, 30) * 1.4;
      if (!s.isBase) score += 20;
      if (score > bestScore) { bestScore = score; best = i; }
    }
    if (best === null) return null;
    const chosen = spawnSites[best];
    spawnSites[best] = null;
    return chosen;
  };

  const spawns = [];
  for (let k = 0; k < 4; k++) {
    if (myCount + spawns.length >= state.unitCap) break;
    const uType = k === 0 ? want : pickNeededType();
    if (res < C[uType].cost) break;
    const site = pickSiteFor(uType);
    if (!site) break;
    spawns.push({ nodeId: site.id, unitType: uType });
    res -= C[uType].cost;
    counts[uType]++;
  }
  return spawns;
}

function effectiveThreatAgainst(myType, e, M) {
  const base = e.type === 'light' ? 1.0 : e.type === 'medium' ? 2.6 : 3.2;
  return base * (M[e.type][myType] / M[myType][e.type]) * (0.35 + 0.65 * (e.hp / e.maxHp));
}

function unitPower(type, hpRatio) {
  const base = type === 'light' ? 1.0 : type === 'medium' ? 2.5 : 3.4;
  return base * (0.35 + 0.65 * hpRatio);
}

function findNearestHighland(x, y, enemyX, enemyY, minEnemyDist) {
  const cx = Math.floor(x), cy = Math.floor(y);
  let best = null, bestD2 = 49;
  for (let dy = -6; dy <= 6; dy += 2) {
    const ty = cy + dy;
    if (ty < 1 || ty >= MAP_SIZE - 1) continue;
    for (let dx = -6; dx <= 6; dx += 2) {
      const tx = cx + dx;
      if (tx < 1 || tx >= MAP_SIZE - 1) continue;
      if (mem.grid[ty * MAP_SIZE + tx] !== 5) continue;
      const hx = tx + 0.5, hy = ty + 0.5;
      const d2 = dist2(x, y, hx, hy);
      if (d2 < bestD2 && (enemyX == null || dist(hx, hy, enemyX, enemyY) >= minEnemyDist)) {
        bestD2 = d2;
        best = { x: hx, y: hy };
      }
    }
  }
  return best;
}

function onTick(state) {
  if (!mem.init) initOnce(state);
  updateKnowledge(state);

  const C = state.constants.units;
  const B = state.constants.ballistics;
  const M = state.constants.matchups;
  const T = state.constants.terrains;
  const hq = state.enemyBase || mem.enemyBase;
  const units = state.myUnits;

  const ownSafe = mem.nodeMap.get('ownSafe');
  const ownExp = mem.nodeMap.get('ownExp');
  const ownFlank = mem.nodeMap.get('ownFlank');
  const ownFront = mem.nodeMap.get('ownFront');
  const coreNode = mem.nodeMap.get('core');
  const enemyFront = mem.nodeMap.get('enemyFront');
  const enemyFlank = mem.nodeMap.get('enemyFlank');
  const enemyExp = mem.nodeMap.get('enemyExp');

  let homeThreatCount = 0;
  let homeThreatPower = 0;
  let homeThreatTarget = null;
  let minHomeD = 999;
  let criticalBaseThreat = false;
  for (const e of mem.enemyMem.values()) {
    const dBase = dist(e.x, e.y, mem.myBase.x, mem.myBase.y);
    const dSafe = dist(e.x, e.y, ownSafe.x, ownSafe.y);
    const dExp = dist(e.x, e.y, ownExp.x, ownExp.y);
    const dMin = Math.min(dBase, dSafe);
    if (dBase < 26) criticalBaseThreat = true;
    if (dBase < 38 || dSafe < 20 || (ownExp.owner === state.team && dExp < 14)) {
      homeThreatCount++;
      homeThreatPower += unitPower(e.type, e.hp / e.maxHp);
      if (dMin < minHomeD) { minHomeD = dMin; homeThreatTarget = e; }
    }
  }
  const homeThreat = {
    urgent: homeThreatCount > 0,
    critical: criticalBaseThreat,
    power: homeThreatPower,
    pos: homeThreatTarget || mem.myBase
  };

  const spawns = decideSpawns(state, homeThreat, units.length, mem.enemyMem.size);

  let myTotalPower = 0, enemyVisPower = 0;
  for (const u of units) myTotalPower += unitPower(u.type, u.hp / u.maxHp);
  for (const e of mem.enemyMem.values()) enemyVisPower += unitPower(e.type, e.hp / e.maxHp);

  let coreEnemyPower = 0;
  for (const e of mem.enemyMem.values()) {
    if (dist2(e.x, e.y, coreNode.x, coreNode.y) < 20 * 20) {
      coreEnemyPower += unitPower(e.type, e.hp / e.maxHp);
    }
  }

  if (!mem.pushWaveMode) {
    if (
      state.tick < 115 ||
      units.length >= 12 ||
      (myTotalPower >= Math.max(11, enemyVisPower * 1.15) && units.length >= 8) ||
      state.phase === 'pressure' ||
      state.phase === 'overtime'
    ) {
      mem.pushWaveMode = true;
    }
  } else {
    if (state.tick >= 120 && units.length < 7 && (coreEnemyPower > myTotalPower * 1.1 || enemyVisPower > myTotalPower * 1.25) && state.phase === 'battle') {
      mem.pushWaveMode = false;
    }
  }
  const aggroPush = mem.pushWaveMode;

  const assignedGoal = new Map();
  const freeUnits = new Set(units.map((u) => u.id));
  const captureWeight = state.constants.captureWeight;
  const assignedWeightByNode = new Map();

  const assignUnit = (u, flowKey, x, y, mode) => {
    assignedGoal.set(u.id, { flowKey, x, y, mode });
    freeUnits.delete(u.id);
    if (mode === 'capture') {
      assignedWeightByNode.set(flowKey, (assignedWeightByNode.get(flowKey) || 0) + captureWeight[u.type]);
    }
  };

  if (state.tick < 60) {
    let expAssigned = false;
    for (const u of units) {
      if (mem.openingAssign.get(u.id) === 'ownExp') expAssigned = true;
    }
    for (const u of units) {
      let key = mem.openingAssign.get(u.id);
      if (!key) {
        if (!expAssigned && dist(u.x, u.y, ownSafe.x, ownSafe.y) < 12 && ownExp.owner !== state.team) {
          key = 'ownExp';
          expAssigned = true;
        } else {
          key = 'ownFront';
        }
        mem.openingAssign.set(u.id, key);
      }
      const targetNode = mem.nodeMap.get(key);
      if (targetNode && targetNode.owner !== state.team) {
        assignUnit(u, key, targetNode.x, targetNode.y, 'capture');
      }
    }
  }

  if (homeThreat.urgent) {
    let defPower = 0;
    const cands = units
      .filter((u) => {
        if (homeThreat.critical) return true;
        const g = assignedGoal.get(u.id);
        if (g && g.mode === 'capture' && dist(u.x, u.y, g.x, g.y) < 6.5) return false;
        return freeUnits.has(u.id) || (g && g.mode === 'capture');
      })
      .sort((a, b) => dist(a.x, a.y, homeThreat.pos.x, homeThreat.pos.y) - dist(b.x, b.y, homeThreat.pos.x, homeThreat.pos.y));
    for (const u of cands) {
      if (defPower >= homeThreat.power * 1.4 + 2.5) break;
      assignedGoal.set(u.id, { flowKey: 'myHQ', x: homeThreat.pos.x, y: homeThreat.pos.y, mode: 'defend' });
      freeUnits.delete(u.id);
      defPower += unitPower(u.type, u.hp / u.maxHp);
    }
  }

  for (const rid of mem.raiderIds) {
    if (!freeUnits.has(rid)) mem.raiderIds.delete(rid);
  }
  if (state.tick >= 165 && !homeThreat.urgent) {
    const raidTargets = [ownFlank, enemyFlank, enemyExp].filter((n) => n.owner !== state.team);
    if (raidTargets.length > 0) {
      const canSpareMed = units.length >= 18 && myTotalPower >= enemyVisPower * 1.15;
      const wantRaiders = canSpareMed ? 2 : 1;
      while (mem.raiderIds.size < wantRaiders) {
        let bestU = null, bestD = 1e9;
        for (const u of units) {
          if (!freeUnits.has(u.id) || mem.raiderIds.has(u.id) || u.type === 'heavy') continue;
          if (!canSpareMed && u.type !== 'light') continue;
          const d = Math.min(...raidTargets.map((rt) => dist(u.x, u.y, rt.x, rt.y))) + (u.type === 'light' ? -25 : 0);
          if (d < bestD) { bestD = d; bestU = u; }
        }
        if (!bestU) break;
        mem.raiderIds.add(bestU.id);
      }
      for (const rid of mem.raiderIds) {
        const u = units.find((x) => x.id === rid);
        if (!u) { mem.raiderIds.delete(rid); continue; }
        const rt = raidTargets.slice().sort((a, b) => dist(u.x, u.y, a.x, a.y) - dist(u.x, u.y, b.x, b.y))[0];
        assignUnit(u, rt.key, rt.x, rt.y, 'capture');
      }
    }
  }

  const nodeTasks = [];
  for (const n of mem.nodes) {
    if (n.key === 'ownSafe' && n.owner === state.team) continue;
    let prio = 0;
    const dMy = dist(n.x, n.y, mem.myBase.x, mem.myBase.y);
    if (n.owner !== state.team) {
      if (!aggroPush && (n.key === 'core' || n.key === 'enemyFront' || n.key === 'enemySafe')) continue;
      prio = n.income * 1.1 + n.val * 16 - dMy * 0.35;
      if (n.key === 'ownExp') prio += 78;
      if (n.key === 'ownFront') prio += 72;
      if (n.key === 'ownFlank' && (state.tick > 135 || !aggroPush)) prio += 36;
      if (n.key === 'core') prio += (ownFront.owner === state.team ? 56 : 18);
      if (n.key === 'enemyFlank' && state.tick > 150) prio += 16;
      if (n.owner !== 'neutral') prio += 10;
    } else {
      for (const e of mem.enemyMem.values()) {
        if (dist2(e.x, e.y, n.x, n.y) < 15 * 15) { prio = 80 + n.val * 15; break; }
      }
    }
    if (prio > 0) {
      nodeTasks.push({
        node: n, prio,
        assignedWeight: assignedWeightByNode.get(n.key) || 0,
        targetWeight: n.key === 'core' ? 6 : (n.key === 'ownExp' || n.key === 'ownFlank') ? 2.0 : 3.5
      });
    }
  }
  nodeTasks.sort((a, b) => b.prio - a.prio);

  for (const nt of nodeTasks) {
    const n = nt.node;
    for (const u of units) {
      if (!freeUnits.has(u.id)) continue;
      if (dist2(u.x, u.y, n.x, n.y) <= 36) {
        assignUnit(u, n.key, n.x, n.y, 'capture');
        nt.assignedWeight += captureWeight[u.type];
      }
    }
    if (nt.assignedWeight >= nt.targetWeight) continue;

    const cands = [];
    for (const u of units) {
      if (!freeUnits.has(u.id)) continue;
      if (u.type === 'heavy' && n.key !== 'core' && n.key !== 'ownFront' && n.key !== 'enemyFront') continue;
      const d = dist(u.x, u.y, n.x, n.y);
      cands.push({ u, score: d + (u.type === 'light' ? -14 : 0) });
    }
    cands.sort((a, b) => a.score - b.score);
    for (const c of cands) {
      if (nt.assignedWeight >= nt.targetWeight) break;
      if ((n.key === 'ownFlank' || n.key === 'enemyFlank') && nt.assignedWeight >= 0.75 && c.score > 48) break;
      assignUnit(c.u, n.key, n.x, n.y, 'capture');
      nt.assignedWeight += captureWeight[c.u.type];
    }
  }

  const rallyPos = {
    x: ownFront.x + (ownSafe.x - ownFront.x) * 0.14,
    y: ownFront.y + (ownSafe.y - ownFront.y) * 0.14
  };
  let mainFlowKey = 'ownFront';
  let mainGoal = ownFront.owner === state.team ? rallyPos : ownFront;
  let mainMode = aggroPush ? 'push' : 'rally';

  if (aggroPush) {
    if (ownFront.owner !== state.team) { mainFlowKey = 'ownFront'; mainGoal = ownFront; }
    else if (coreNode.owner !== state.team && units.length < 15) { mainFlowKey = 'core'; mainGoal = coreNode; }
    else if (enemyFront.owner !== state.team && units.length < 16) { mainFlowKey = 'enemyFront'; mainGoal = enemyFront; }
    else { mainFlowKey = 'enemyHQ'; mainGoal = hq; }
  }

  let medCx = 0, medCy = 0, medCnt = 0;
  for (const u of units) {
    if (!freeUnits.has(u.id)) continue;
    assignedGoal.set(u.id, { flowKey: mainFlowKey, x: mainGoal.x, y: mainGoal.y, mode: mainMode });
    if (u.type === 'medium') { medCx += u.x; medCy += u.y; medCnt++; }
  }
  if (medCnt > 0) { medCx /= medCnt; medCy /= medCnt; }

  const pendingDmg = new Map();
  for (const p of mem.inFlight) {
    pendingDmg.set(p.targetId, (pendingDmg.get(p.targetId) || 0) + p.dmg * (p.isMissile ? 0.85 : 0.55));
  }

  const enemyNearbyVal = new Map();
  for (const e of state.visibleEnemies) {
    let cluster = 0;
    const near = queryBin(mem.enemyBins, e.x, e.y, 4.0);
    for (let i = 0; i < near.length; i++) {
      const o = near[i];
      if (o === e) continue;
      if (dist(e.x, e.y, o.x, o.y) <= 2.2 + C[o.type].radius) cluster += 0.45;
    }
    enemyNearbyVal.set(e.id, cluster);
  }

  const actions = [];
  const unitOrder = units.slice().sort((a, b) => {
    const o = { heavy: 0, medium: 1, light: 2 };
    return o[a.type] - o[b.type];
  });

  for (const u of unitOrder) {
    if (actions.length >= 600) break;
    const cfg = C[u.type];
    const tCfg = T[u.terrain];
    const maxR = cfg.maxRange + tCfg.rangeBonus;
    const minR = cfg.minRange;

    const localEnemies = queryBin(mem.enemyBins, u.x, u.y, Math.max(maxR + 1, 17));

    let fire;
    if (u.attackCooldown <= 0) {
      const cands = [];
      for (let i = 0; i < localEnemies.length; i++) {
        const e = localEnemies[i];
        const d = dist(u.x, u.y, e.x, e.y);
        if (d < minR || d > maxR) continue;
        const mul = M[u.type][e.type];
        const eTake = T[e.terrain].damageTakenMultiplier;
        const estDmg = Math.max(1, Math.round(cfg.attack * tCfg.attackMultiplier * mul * eTake));
        const alreadyIncoming = pendingDmg.get(e.id) || 0;
        const effHp = e.hp - alreadyIncoming;

        let score = mul * 100;
        if (effHp <= 0) score -= 500;
        else if (effHp <= estDmg) score += 190;
        else score += (1 - effHp / e.maxHp) * 95;

        if (u.type === 'heavy') {
          score += (enemyNearbyVal.get(e.id) || 0) * 145;
          if (e.type === 'light' && Math.hypot(e.vx, e.vy) > 0.6) score -= 110;
        }
        score -= d * 0.7;
        cands.push({ e, score, estDmg });
      }
      if (cands.length > 1) cands.sort((a, b) => b.score - a.score);

      let chosenTarget = null, chosenDmg = 0, chosenScore = -1e9;
      for (let ci = 0; ci < cands.length; ci++) {
        const c = cands[ci];
        if (cfg.weapon === 'laser') {
          if (!arcLineClear(state, u.x, u.y, c.e.x, c.e.y, 'laser', false, false)) continue;
          fire = { targetId: c.e.id };
        } else if (cfg.weapon === 'shell') {
          const res = solveShellLead(u, c.e, cfg.projectileSpeed, maxR, state);
          if (res.blocked || !res.cmd) continue;
          fire = res.cmd;
        } else {
          if (!arcLineClear(state, u.x, u.y, c.e.x, c.e.y, 'missile', false, false)) continue;
          fire = { targetId: c.e.id };
        }
        chosenTarget = c.e;
        chosenDmg = c.estDmg;
        chosenScore = c.score;
        break;
      }

      const dHQ = dist(u.x, u.y, hq.x, hq.y);
      if (dHQ >= minR && dHQ <= maxR + B.baseRadius) {
        let hqCmd = null;
        if (cfg.weapon === 'laser') {
          if (arcLineClear(state, u.x, u.y, hq.x, hq.y, 'laser', false, true)) hqCmd = { targetId: hq.id };
        } else if (cfg.weapon === 'shell') {
          if (arcLineClear(state, u.x, u.y, hq.x, hq.y, 'shell', false, true)) hqCmd = { targetId: hq.id };
          else if (arcLineClear(state, u.x, u.y, hq.x, hq.y, 'shell', true, true)) hqCmd = { targetId: hq.id, highArc: true };
        } else {
          hqCmd = { targetId: hq.id };
        }
        if (hqCmd && (!chosenTarget || (hq.hp <= 750 && u.type !== 'light') || chosenScore < -100)) {
          fire = hqCmd;
          chosenTarget = null;
        }
      }

      if (fire && chosenTarget) {
        pendingDmg.set(chosenTarget.id, (pendingDmg.get(chosenTarget.id) || 0) + chosenDmg);
        if (cfg.weapon !== 'laser') {
          const ft = Math.ceil(dist(u.x, u.y, chosenTarget.x, chosenTarget.y) / cfg.projectileSpeed);
          mem.inFlight.push({ targetId: chosenTarget.id, etaTick: state.tick + ft, dmg: chosenDmg, isMissile: cfg.weapon === 'missile' });
        }
      }
    }

    let move;
    let dodged = false;
    let worstThreat = null, worstUrgency = -1;
    for (const p of state.visibleProjectiles) {
      const dangerR = (p.splashRadius > 0 ? p.splashRadius : 0) + p.hitRadius + cfg.radius + 0.45;
      const dp = dist(u.x, u.y, p.toX, p.toY);
      if (dp < dangerR && (p.locked || p.remainingTicks <= 3)) {
        const urg = (dangerR - dp) / Math.max(1, p.remainingTicks);
        if (urg > worstUrgency) { worstUrgency = urg; worstThreat = p; }
      }
    }

    if (worstThreat) {
      let dx = u.x - worstThreat.toX, dy = u.y - worstThreat.toY;
      if (Math.hypot(dx, dy) < 0.05) {
        dx = -(worstThreat.toY - worstThreat.fromY);
        dy = worstThreat.toX - worstThreat.fromX;
      }
      const len = Math.hypot(dx, dy) || 1;
      dx /= len; dy /= len;
      const spd = cfg.speed * tCfg.speedMultiplier;
      const nxtT = terrainAt(u.x + dx * spd, u.y + dy * spd);
      if (nxtT === 1 || nxtT === 4) {
        const ang = Math.atan2(dy, dx);
        for (const da of [0.8, -0.8, 1.5, -1.5, 2.2, -2.2]) {
          const tx = Math.cos(ang + da), ty = Math.sin(ang + da);
          const tt = terrainAt(u.x + tx * spd, u.y + ty * spd);
          if (tt !== 1 && tt !== 4) { dx = tx; dy = ty; break; }
        }
      }
      move = { dx: dx * 3, dy: dy * 3 };
      dodged = true;
    }

    const nearAllies = queryBin(mem.allyBins, u.x, u.y, 16);
    if (!dodged) {
      const goal = assignedGoal.get(u.id) || { flowKey: 'core', x: coreNode.x, y: coreNode.y, mode: 'push' };
      let nearE = null, nearED = 999;
      let localDanger = 0, localAllyPwr = 0, hasNearHeavyAlly = false;
      for (let i = 0; i < localEnemies.length; i++) {
        const e = localEnemies[i];
        const d = dist(u.x, u.y, e.x, e.y);
        if (d < nearED) { nearED = d; nearE = e; }
        if (d < 16) localDanger += effectiveThreatAgainst(u.type, e, M);
      }
      for (let i = 0; i < nearAllies.length; i++) {
        const a = nearAllies[i];
        localAllyPwr += unitPower(a.type, a.hp / a.maxHp);
        if (a.type === 'heavy') hasNearHeavyAlly = true;
      }

      if (u.type === 'heavy') {
        if (nearE && nearED < 8.2) {
          let rx = u.x - nearE.x, ry = u.y - nearE.y;
          const rl = Math.hypot(rx, ry) || 1;
          rx /= rl; ry /= rl;
          const bx = mem.myBase.x - u.x, by = mem.myBase.y - u.y;
          const bl = Math.hypot(bx, by) || 1;
          move = { dx: (rx * 0.72 + (bx / bl) * 0.28) * 3, dy: (ry * 0.72 + (by / bl) * 0.28) * 3 };
        } else if (fire && (!nearE || nearED >= 8.8)) {
          if (u.terrain !== 5) {
            const bestH = findNearestHighland(u.x, u.y, nearE?.x, nearE?.y, 8.8);
            if (bestH) move = { dx: bestH.x - u.x, dy: bestH.y - u.y };
          }
          if (!move && nearE && nearED > 17.0) move = { dx: nearE.x - u.x, dy: nearE.y - u.y };
        } else if (nearE && nearED <= maxR + 3 && !fire && goal.mode !== 'rally') {
          move = getFlowStep(u, goal.flowKey, nearE.x, nearE.y);
        } else {
          if (medCnt > 0 && goal.mode === 'push') {
            const uAdv = dist(mem.myBase.x, mem.myBase.y, u.x, u.y);
            const medAdv = dist(mem.myBase.x, mem.myBase.y, medCx, medCy);
            if (uAdv > medAdv + 3.0) {
              move = { dx: medCx - u.x, dy: medCy - u.y };
            } else {
              move = getFlowStep(u, goal.flowKey, goal.x, goal.y);
            }
          } else {
            move = getFlowStep(u, goal.flowKey, goal.x, goal.y);
          }
        }
      } else if (u.type === 'medium') {
        const trulyAlone = nearAllies.length <= 2 && !hasNearHeavyAlly && dist(u.x, u.y, coreNode.x, coreNode.y) > 14;
        const soloDanger = goal.mode !== 'defend' && trulyAlone && nearE && localDanger > localAllyPwr * 1.55 && nearED < 13 && u.hp < u.maxHp * 0.65;
        if (soloDanger) {
          move = getFlowStep(u, 'myHQ', mem.myBase.x, mem.myBase.y);
        } else if (goal.mode === 'rally' && dist(u.x, u.y, goal.x, goal.y) < 5.0) {
          move = undefined;
        } else if (nearE && nearED <= 14) {
          if (nearE.type === 'heavy' && nearED > 3.2 && localAllyPwr >= localDanger * 0.8 && goal.mode !== 'rally') {
            move = { dx: nearE.x - u.x, dy: nearE.y - u.y };
          } else if (nearE.type === 'light' && nearED > 5.0 && goal.mode !== 'rally') {
            move = { dx: nearE.x - u.x, dy: nearE.y - u.y };
          } else if (fire && nearED <= 9.0 && goal.mode !== 'capture') {
            move = undefined;
          } else if (fire && dist(u.x, u.y, goal.x, goal.y) < 4.5) {
            move = undefined;
          } else {
            move = getFlowStep(u, goal.flowKey, goal.x, goal.y);
          }
        } else {
          move = getFlowStep(u, goal.flowKey, goal.x, goal.y);
        }
      } else {
        if (nearE && nearE.type === 'medium' && nearED < 11.8 && goal.mode !== 'defend' && localAllyPwr < localDanger * 1.2) {
          move = { dx: u.x - nearE.x, dy: u.y - nearE.y };
        } else if (nearE && nearE.type === 'heavy' && nearED < 14 && nearED > 3.0) {
          move = { dx: nearE.x - u.x, dy: nearE.y - u.y };
        } else if (fire && nearE && nearE.type === 'heavy' && nearED <= 3.5) {
          move = undefined;
        } else {
          move = getFlowStep(u, goal.flowKey, goal.x, goal.y);
        }
      }

      if (move && (nearE || units.length > 8)) {
        let sx = 0, sy = 0;
        const minSep = u.type === 'heavy' ? 3.2 : 2.6;
        const minSep2 = minSep * minSep;
        for (let i = 0; i < nearAllies.length; i++) {
          const o = nearAllies[i];
          if (o === u) continue;
          const dx = u.x - o.x, dy = u.y - o.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > 0.01 && d2 < minSep2) {
            const d = Math.sqrt(d2);
            const f = (minSep - d) / minSep;
            sx += (dx / d) * f;
            sy += (dy / d) * f;
          }
        }
        if (sx !== 0 || sy !== 0) {
          const ml = Math.hypot(move.dx, move.dy) || 1;
          const ux = move.dx / ml, uy = move.dy / ml;
          const mx = ux * Math.min(ml, 2.0) + sx * 0.95;
          const my = uy * Math.min(ml, 2.0) + sy * 0.95;
          if (terrainAt(u.x + mx * 0.6, u.y + my * 0.6) !== 1) {
            move = { dx: mx, dy: my };
          }
        }
      }
    }

    const act = { unitId: u.id };
    if (move && Number.isFinite(move.dx) && Number.isFinite(move.dy) && (move.dx !== 0 || move.dy !== 0)) {
      act.move = { dx: move.dx, dy: move.dy };
    }
    if (fire) act.fire = fire;
    actions.push(act);
  }

  return { spawns, actions };
}
