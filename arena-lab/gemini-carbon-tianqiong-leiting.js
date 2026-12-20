// @model Gemini 4 Carbon
// @effort high
// @date 2026-12-20
// @script 天穹雷霆·全域流场协同

const MAX_W = 150;
const MAX_N = MAX_W * MAX_W;
const INF = 0x3fffffff;
const BUCKETS = 256;
const BMASK = BUCKETS - 1;

// 顶层预分配零 GC 类型化缓冲区（常驻沙箱仅初始化一次）
const SHARED_HEADS = new Int32Array(BUCKETS);
const SHARED_POOL_NODE = new Int32Array(MAX_N * 5);
const SHARED_POOL_NEXT = new Int32Array(MAX_N * 5);
const GRID_HEAD = new Int32Array(225);
const GRID_NEXT = new Int32Array(256);

// 地形寻路代价：0 平地, 1 山体(禁行), 2 装甲公路(x1.35高速), 3 林地(隐蔽减伤), 4 泥沼(高惩罚避让), 5 高地(射程视野伤害加成)
const STEP_COST = new Int32Array([10, 0, 7, 12, 26, 10]);
const DIAG_COST = new Int32Array([14, 0, 10, 17, 36, 14]);

const BASE_NODES_RED = [
  { key: 'mySafe',     x: 28,  y: 120, income: 16, sv: 0, kind: 'safe' },
  { key: 'myExp',      x: 60,  y: 132, income: 20, sv: 1, kind: 'expansion' },
  { key: 'myFlank',    x: 32,  y: 34,  income: 26, sv: 2, kind: 'flank' },
  { key: 'myFront',    x: 58,  y: 92,  income: 30, sv: 2, kind: 'front' },
  { key: 'core',       x: 75,  y: 75,  income: 46, sv: 4, kind: 'core' },
  { key: 'enemyFront', x: 92,  y: 58,  income: 30, sv: 2, kind: 'front' },
  { key: 'enemyFlank', x: 118, y: 116, income: 26, sv: 2, kind: 'flank' },
  { key: 'enemyExp',   x: 90,  y: 18,  income: 20, sv: 1, kind: 'expansion' },
  { key: 'enemySafe',  x: 122, y: 30,  income: 16, sv: 0, kind: 'safe' },
];

// 按战略紧迫度懒加载更新流场，单 tick 最多重算 1~2 张，确保峰值耗时远低于 25ms 红线
const FLOW_BUILD_PRIORITY = [3, 2, 1, 4, 5, 10, 0, 6, 7, 8, 9];

const mem = {
  inited: false,
  team: '',
  enemyTeam: '',
  isRed: true,
  lastTick: -1,
  W: 150,
  N: 22500,
  terrain: new Uint8Array(MAX_N),
  nearWall: new Uint8Array(MAX_N),
  hqBlocked: new Uint8Array(MAX_N),
  anchors: [],
  flows: Array.from({ length: 11 }, () => new Int32Array(MAX_N)),
  flowReady: new Uint8Array(11),
  flowDirty: new Uint8Array(11),
  flowLastBuilt: new Int32Array(11),
  rrCursor: 0,
  enemies: new Map(),
  ghosts: [],
  seenProjs: new Map(),
  inflightShots: [],
  unitMeta: new Map(),
};

function initMemory(state) {
  const W = state.mapSize || 150;
  const N = W * W;
  mem.inited = true;
  mem.team = state.team;
  mem.enemyTeam = state.team === 'red' ? 'blue' : 'red';
  mem.isRed = state.myBase.x < W * 0.5;
  mem.lastTick = state.tick;
  mem.W = W;
  mem.N = N;

  mem.terrain.fill(255);
  mem.nearWall.fill(0);
  mem.hqBlocked.fill(0);

  const ehqX = W - state.myBase.x;
  const ehqY = W - state.myBase.y;

  mem.anchors = [];
  for (let i = 0; i < 9; i++) {
    const bn = BASE_NODES_RED[i];
    const nx = mem.isRed ? bn.x : W - bn.x;
    const ny = mem.isRed ? bn.y : W - bn.y;
    const initOwner = i === 0 ? state.team : (i === 8 ? mem.enemyTeam : 'neutral');
    mem.anchors.push({
      idx: i,
      id: '',
      key: bn.key,
      x: nx,
      y: ny,
      income: bn.income,
      sv: bn.sv,
      kind: bn.kind,
      owner: initOwner,
      progress: i === 0 ? (state.team === 'red' ? 100 : -100) : (i === 8 ? (state.team === 'red' ? -100 : 100) : 0),
      canSpawn: false,
      spawnCooldown: 0,
      visible: false,
      isHQ: false,
    });
  }
  mem.anchors.push({
    idx: 9,
    id: state.myBase.id,
    key: 'myHQ',
    x: state.myBase.x,
    y: state.myBase.y,
    income: 8,
    sv: 0,
    kind: 'hq',
    owner: state.team,
    progress: 100,
    canSpawn: state.myBase.spawnCooldown <= 0,
    spawnCooldown: state.myBase.spawnCooldown,
    visible: true,
    isHQ: true,
  });
  mem.anchors.push({
    idx: 10,
    id: state.team === 'red' ? 'blue-hq' : 'red-hq',
    key: 'enemyHQ',
    x: ehqX,
    y: ehqY,
    income: 8,
    sv: 0,
    kind: 'hq',
    owner: mem.enemyTeam,
    progress: 100,
    canSpawn: false,
    spawnCooldown: 0,
    visible: false,
    isHQ: true,
  });

  const hqR = (state.constants?.ballistics?.baseRadius || 2.4) + 0.45;
  for (const hq of [mem.anchors[9], mem.anchors[10]]) {
    const x0 = Math.max(0, Math.floor(hq.x - hqR - 1));
    const x1 = Math.min(W - 1, Math.ceil(hq.x + hqR + 1));
    const y0 = Math.max(0, Math.floor(hq.y - hqR - 1));
    const y1 = Math.min(W - 1, Math.ceil(hq.y + hqR + 1));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (Math.hypot(x + 0.5 - hq.x, y + 0.5 - hq.y) < hqR) {
          mem.hqBlocked[y * W + x] = 1;
        }
      }
    }
  }

  for (let i = 0; i < 11; i++) {
    mem.flows[i].fill(INF);
    mem.flowReady[i] = 0;
    mem.flowDirty[i] = 1;
    mem.flowLastBuilt[i] = -999;
  }
  mem.rrCursor = 0;

  mem.enemies.clear();
  mem.ghosts = [];
  mem.seenProjs.clear();
  mem.inflightShots = [];
  mem.unitMeta.clear();
}

function setTile(x, y, t) {
  const W = mem.W;
  if (x < 0 || x >= W || y < 0 || y >= W) return false;
  const idx = y * W + x;
  if (mem.terrain[idx] === t) return false;
  mem.terrain[idx] = t;
  if (t === 1) {
    if (x > 0) mem.nearWall[idx - 1] = 1;
    if (x + 1 < W) mem.nearWall[idx + 1] = 1;
    if (y > 0) mem.nearWall[idx - W] = 1;
    if (y + 1 < W) mem.nearWall[idx + W] = 1;
  }
  return true;
}

function buildFlow(anchorIdx, tick) {
  const W = mem.W;
  const terrain = mem.terrain;
  const nearWall = mem.nearWall;
  const hqBlocked = mem.hqBlocked;
  const outDist = mem.flows[anchorIdx];
  const heads = SHARED_HEADS;
  const poolNode = SHARED_POOL_NODE;
  const poolNext = SHARED_POOL_NEXT;
  const anchor = mem.anchors[anchorIdx];

  outDist.fill(INF);
  heads.fill(-1);
  let poolPtr = 0;

  const seedR = anchor.isHQ ? 4.3 : 2.2;
  const x0 = Math.max(0, Math.floor(anchor.x - seedR));
  const x1 = Math.min(W - 1, Math.floor(anchor.x + seedR - 1e-6));
  const y0 = Math.max(0, Math.floor(anchor.y - seedR));
  const y1 = Math.min(W - 1, Math.floor(anchor.y + seedR - 1e-6));

  for (let sy = y0; sy <= y1; sy++) {
    for (let sx = x0; sx <= x1; sx++) {
      const idx = sy * W + sx;
      if (terrain[idx] === 1 || hqBlocked[idx] === 1) continue;
      const d = Math.hypot(sx + 0.5 - anchor.x, sy + 0.5 - anchor.y);
      if (d > seedR) continue;
      if (anchor.isHQ && d < 2.9) continue;
      const initD = anchor.isHQ ? Math.max(0, Math.round((d - 2.95) * 10)) : Math.round(d * 8);
      if (initD < outDist[idx]) {
        outDist[idx] = initD;
        const b = initD & BMASK;
        poolNode[poolPtr] = idx;
        poolNext[poolPtr] = heads[b];
        heads[b] = poolPtr++;
      }
    }
  }

  let curCost = 0;
  let active = poolPtr;
  const maxPool = poolNode.length - 16;

  while (active > 0 && poolPtr < maxPool) {
    let b = curCost & BMASK;
    let guard = 0;
    while (heads[b] === -1 && guard < BUCKETS) {
      curCost++;
      b = curCost & BMASK;
      guard++;
    }
    if (heads[b] === -1) break;

    const e = heads[b];
    heads[b] = poolNext[e];
    active--;

    const u = poolNode[e];
    const ud = outDist[u];
    if (ud !== curCost) continue;

    const ux = u % W;
    const uy = (u / W) | 0;

    if (ux + 1 < W) {
      const v = u + 1, t = terrain[v];
      if (t !== 1 && hqBlocked[v] === 0) {
        const nd = ud + (t === 255 ? 11 : STEP_COST[t]) + (nearWall[v] ? 3 : 0);
        if (nd < outDist[v]) {
          outDist[v] = nd;
          const nb = nd & BMASK;
          poolNode[poolPtr] = v; poolNext[poolPtr] = heads[nb]; heads[nb] = poolPtr++; active++;
        }
      }
    }
    if (ux - 1 >= 0) {
      const v = u - 1, t = terrain[v];
      if (t !== 1 && hqBlocked[v] === 0) {
        const nd = ud + (t === 255 ? 11 : STEP_COST[t]) + (nearWall[v] ? 3 : 0);
        if (nd < outDist[v]) {
          outDist[v] = nd;
          const nb = nd & BMASK;
          poolNode[poolPtr] = v; poolNext[poolPtr] = heads[nb]; heads[nb] = poolPtr++; active++;
        }
      }
    }
    if (uy + 1 < W) {
      const v = u + W, t = terrain[v];
      if (t !== 1 && hqBlocked[v] === 0) {
        const nd = ud + (t === 255 ? 11 : STEP_COST[t]) + (nearWall[v] ? 3 : 0);
        if (nd < outDist[v]) {
          outDist[v] = nd;
          const nb = nd & BMASK;
          poolNode[poolPtr] = v; poolNext[poolPtr] = heads[nb]; heads[nb] = poolPtr++; active++;
        }
      }
    }
    if (uy - 1 >= 0) {
      const v = u - W, t = terrain[v];
      if (t !== 1 && hqBlocked[v] === 0) {
        const nd = ud + (t === 255 ? 11 : STEP_COST[t]) + (nearWall[v] ? 3 : 0);
        if (nd < outDist[v]) {
          outDist[v] = nd;
          const nb = nd & BMASK;
          poolNode[poolPtr] = v; poolNext[poolPtr] = heads[nb]; heads[nb] = poolPtr++; active++;
        }
      }
    }

    const rFree = ux + 1 < W && terrain[u + 1] !== 1 && hqBlocked[u + 1] === 0;
    const lFree = ux - 1 >= 0 && terrain[u - 1] !== 1 && hqBlocked[u - 1] === 0;
    const dFree = uy + 1 < W && terrain[u + W] !== 1 && hqBlocked[u + W] === 0;
    const uFree = uy - 1 >= 0 && terrain[u - W] !== 1 && hqBlocked[u - W] === 0;

    if (rFree && dFree) {
      const v = u + W + 1, t = terrain[v];
      if (t !== 1 && hqBlocked[v] === 0) {
        const nd = ud + (t === 255 ? 15 : DIAG_COST[t]) + (nearWall[v] ? 4 : 0);
        if (nd < outDist[v]) {
          outDist[v] = nd;
          const nb = nd & BMASK;
          poolNode[poolPtr] = v; poolNext[poolPtr] = heads[nb]; heads[nb] = poolPtr++; active++;
        }
      }
    }
    if (rFree && uFree) {
      const v = u - W + 1, t = terrain[v];
      if (t !== 1 && hqBlocked[v] === 0) {
        const nd = ud + (t === 255 ? 15 : DIAG_COST[t]) + (nearWall[v] ? 4 : 0);
        if (nd < outDist[v]) {
          outDist[v] = nd;
          const nb = nd & BMASK;
          poolNode[poolPtr] = v; poolNext[poolPtr] = heads[nb]; heads[nb] = poolPtr++; active++;
        }
      }
    }
    if (lFree && dFree) {
      const v = u + W - 1, t = terrain[v];
      if (t !== 1 && hqBlocked[v] === 0) {
        const nd = ud + (t === 255 ? 15 : DIAG_COST[t]) + (nearWall[v] ? 4 : 0);
        if (nd < outDist[v]) {
          outDist[v] = nd;
          const nb = nd & BMASK;
          poolNode[poolPtr] = v; poolNext[poolPtr] = heads[nb]; heads[nb] = poolPtr++; active++;
        }
      }
    }
    if (lFree && uFree) {
      const v = u - W - 1, t = terrain[v];
      if (t !== 1 && hqBlocked[v] === 0) {
        const nd = ud + (t === 255 ? 15 : DIAG_COST[t]) + (nearWall[v] ? 4 : 0);
        if (nd < outDist[v]) {
          outDist[v] = nd;
          const nb = nd & BMASK;
          poolNode[poolPtr] = v; poolNext[poolPtr] = heads[nb]; heads[nb] = poolPtr++; active++;
        }
      }
    }
  }

  mem.flowReady[anchorIdx] = 1;
  mem.flowDirty[anchorIdx] = 0;
  mem.flowLastBuilt[anchorIdx] = tick;
}

// 顶层微热身触发 V8 JIT 编译，消除首帧耗时尖峰
(function jitWarmup() {
  mem.W = 24;
  mem.N = 576;
  mem.terrain.fill(0, 0, 576);
  mem.nearWall.fill(0, 0, 576);
  mem.hqBlocked.fill(0, 0, 576);
  mem.anchors = [{ x: 12, y: 12, isHQ: false }];
  buildFlow(0, -1);
  mem.inited = false;
})();

function getTileTerrain(x, y) {
  const W = mem.W;
  const gx = Math.floor(x), gy = Math.floor(y);
  if (gx < 0 || gx >= W || gy < 0 || gy >= W) return 1;
  return mem.terrain[gy * W + gx];
}

function isPassable(x, y) {
  const W = mem.W;
  const gx = Math.floor(x), gy = Math.floor(y);
  if (gx < 0 || gx >= W || gy < 0 || gy >= W) return false;
  const idx = gy * W + gx;
  return mem.terrain[idx] !== 1 && mem.hqBlocked[idx] === 0;
}

function getFlowVector(anchorIdx, ux, uy) {
  const anchor = mem.anchors[anchorIdx];
  const adx = anchor.x - ux, ady = anchor.y - uy;
  const adist = Math.hypot(adx, ady);
  if ((adist < 3.2 && !anchor.isHQ) || !mem.flowReady[anchorIdx]) {
    return { dx: adx / (adist || 1), dy: ady / (adist || 1), distCost: adist * 10 };
  }

  const W = mem.W;
  const flow = mem.flows[anchorIdx];
  const cx = Math.max(0, Math.min(W - 1, Math.floor(ux)));
  const cy = Math.max(0, Math.min(W - 1, Math.floor(uy)));
  const centerCost = flow[cy * W + cx];
  if (centerCost >= INF) {
    return { dx: adx / (adist || 1), dy: ady / (adist || 1), distCost: adist * 12 };
  }

  let sumX = 0, sumY = 0;
  for (let dy = -2; dy <= 2; dy++) {
    const ny = cy + dy;
    if (ny < 0 || ny >= W) continue;
    for (let dx = -2; dx <= 2; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nx = cx + dx;
      if (nx < 0 || nx >= W) continue;
      const nIdx = ny * W + nx;
      const nc = flow[nIdx];
      if (nc >= INF || nc >= centerCost) continue;

      if (Math.abs(dx) === 2 || Math.abs(dy) === 2) {
        const mx = cx + ((dx / 2) | 0), my = cy + ((dy / 2) | 0);
        const mIdx = my * W + mx;
        if (mem.terrain[mIdx] === 1 || mem.hqBlocked[mIdx] === 1) continue;
        const sx = cx + Math.sign(dx), sy = cy + Math.sign(dy);
        if (mem.terrain[sy * W + cx] === 1 || mem.terrain[cy * W + sx] === 1) continue;
        if (mem.terrain[sy * W + sx] === 1 || mem.hqBlocked[sy * W + sx] === 1) continue;
      } else if (dx !== 0 && dy !== 0) {
        if (mem.terrain[cy * W + nx] === 1 || mem.terrain[ny * W + cx] === 1) continue;
      }

      const wx = nx + 0.5 - ux;
      const wy = ny + 0.5 - uy;
      const wd = Math.hypot(wx, wy) || 1;
      const drop = centerCost - nc;
      const w = (drop * drop) / (wd * wd);
      sumX += (wx / wd) * w;
      sumY += (wy / wd) * w;
    }
  }

  const sl = Math.hypot(sumX, sumY);
  if (sl > 1e-5) {
    return { dx: sumX / sl, dy: sumY / sl, distCost: centerCost };
  }
  return { dx: adx / (adist || 1), dy: ady / (adist || 1), distCost: centerCost };
}

function elevOf(t, terrains) {
  if (t === 255) return 0;
  return terrains[t]?.elevation || 0;
}
function coverOf(t, terrains) {
  if (t === 255) return 0;
  return terrains[t]?.coverHeight || 0;
}

function isShotClear(ax, ay, bx, by, weapon, highArc, terrains, isTargetHQ) {
  const dx = bx - ax, dy = by - ay;
  const dist = Math.hypot(dx, dy);
  if (dist < 0.72) return true;

  const tStart = getTileTerrain(ax, ay);
  const tEnd = getTileTerrain(bx, by);
  const startZ = elevOf(tStart, terrains) + 0.65;
  const endZ = isTargetHQ ? 2.2 : elevOf(tEnd, terrains) + 1.05;

  let arc = 0;
  if (weapon === 'shell') {
    arc = highArc
      ? Math.max(3.2, dist * 0.5)
      : Math.min(1.2, Math.max(0.3, (dist - 3) * 0.12)) + Math.max(0, (startZ - endZ) * 0.5);
  } else if (weapon === 'missile') {
    arc = Math.max(8.0, dist * 0.42);
  }

  const steps = Math.max(3, Math.ceil(dist / 0.20));
  const minP = 0.35 / dist;
  const maxP = isTargetHQ ? Math.max(minP, 1 - 2.42 / dist) : 1 - 0.35 / dist;

  for (let i = 1; i < steps; i++) {
    const p = i / steps;
    if (p <= minP || p >= maxP) continue;
    const sx = ax + dx * p;
    const sy = ay + dy * p;
    const tile = getTileTerrain(sx, sy);
    if (tile === 1 || tile === 5) {
      const cov = coverOf(tile, terrains);
      if (cov > 0) {
        const z = startZ + (endZ - startZ) * p + 4 * arc * p * (1 - p);
        if (z <= cov + 0.04) return false;
      }
    }
  }
  return true;
}

function clampCoord(v, W) {
  return v < 0.8 ? 0.8 : (v > W - 0.8 ? W - 0.8 : v);
}

function myCountCheck(state) {
  return (state.myUnits ? state.myUnits.length : 0) + (state.visibleEnemies ? state.visibleEnemies.length : 0);
}

function onTick(state) {
  try {
    if (!mem.inited || state.tick === 0 || state.tick < mem.lastTick || state.team !== mem.team) {
      initMemory(state);
    }
    mem.lastTick = state.tick;

    const W = mem.W;
    const tick = state.tick;
    const myTeam = state.team;
    const enemyTeam = mem.enemyTeam;
    const UCFG = state.constants.units;
    const TCFG = state.constants.terrains;
    const MATCH = state.constants.matchups;
    const BALL = state.constants.ballistics;
    const baseRadius = BALL.baseRadius || 2.4;
    const shellLobSpeed = BALL.shellHighArcSpeed || 1.1;

    // 1. 地形探索与中心旋转对称同步点亮
    let mapChanged = false;
    for (let i = 0; i < state.newlyExploredTiles.length; i++) {
      const entry = state.newlyExploredTiles[i];
      const x = entry[0], y = entry[1], t = entry[2];
      if (setTile(x, y, t)) mapChanged = true;
      if (setTile(W - 1 - x, W - 1 - y, t)) mapChanged = true;
    }
    if (mapChanged) {
      for (let i = 0; i < 11; i++) mem.flowDirty[i] = 1;
    }

    let builtCount = 0;
    const flowBudget = myCountCheck(state) > 90 ? 1 : 2;
    for (let k = 0; k < 11 && builtCount < flowBudget; k++) {
      const idx = FLOW_BUILD_PRIORITY[k];
      if (!mem.flowReady[idx]) {
        buildFlow(idx, tick);
        builtCount++;
      }
    }
    for (let k = 0; k < 11 && builtCount < flowBudget; k++) {
      const idx = FLOW_BUILD_PRIORITY[(mem.rrCursor + k) % 11];
      if (mem.flowDirty[idx] && tick - mem.flowLastBuilt[idx] >= 5) {
        buildFlow(idx, tick);
        builtCount++;
      }
    }
    mem.rrCursor = (mem.rrCursor + flowBudget) % 11;

    // 2. 全图 9 节点与 HQ 态势同步
    for (let i = 0; i < 9; i++) {
      mem.anchors[i].visible = false;
      mem.anchors[i].canSpawn = false;
    }
    for (const vn of state.visibleResourceNodes) {
      let bestIdx = -1, bestD = 9;
      for (let i = 0; i < 9; i++) {
        const d = Math.hypot(vn.x - mem.anchors[i].x, vn.y - mem.anchors[i].y);
        if (d < bestD) { bestD = d; bestIdx = i; }
      }
      if (bestIdx >= 0) {
        const a = mem.anchors[bestIdx];
        a.id = vn.id;
        a.x = vn.x;
        a.y = vn.y;
        a.owner = vn.owner;
        a.progress = vn.captureProgress;
        a.canSpawn = vn.canSpawn;
        a.spawnCooldown = vn.spawnCooldown;
        a.visible = true;
      }
    }
    for (let i = 0; i < 9; i++) {
      const a = mem.anchors[i];
      if (!a.visible && a.owner === myTeam) {
        a.owner = enemyTeam;
        a.progress = enemyTeam === 'red' ? 100 : -100;
      }
    }
    mem.anchors[9].x = state.myBase.x;
    mem.anchors[9].y = state.myBase.y;
    mem.anchors[9].canSpawn = state.myBase.spawnCooldown <= 0;
    mem.anchors[9].spawnCooldown = state.myBase.spawnCooldown;

    const enemyHQ = state.enemyBase
      ? { id: state.enemyBase.id, x: state.enemyBase.x, y: state.enemyBase.y, hp: state.enemyBase.hp, maxHp: state.enemyBase.maxHp }
      : { id: mem.anchors[10].id, x: mem.anchors[10].x, y: mem.anchors[10].y, hp: 3600, maxHp: 3600 };

    // 3. 敌军轨迹窗口、阵亡清理与反炮兵火光雷达
    const killedIds = new Set();
    for (const ev of state.recentAttacks) {
      if (ev.killed && ev.targetId) killedIds.add(ev.targetId);
      if (ev.team === enemyTeam && !ev.strategic && tick - ev.tick <= 3) {
        const nearVis = state.visibleEnemies.some((e) => Math.hypot(e.x - ev.fromX, e.y - ev.fromY) < 2.8);
        if (!nearVis) {
          mem.ghosts.push({
            x: ev.fromX,
            y: ev.fromY,
            type: ev.unitType || (ev.weapon === 'missile' ? 'heavy' : 'medium'),
            tick: ev.tick,
            prio: ev.weapon === 'missile' ? 3 : 1,
          });
        }
      }
    }
    for (const kid of killedIds) mem.enemies.delete(kid);

    for (const e of state.visibleEnemies) {
      const prev = mem.enemies.get(e.id);
      let avgVx = e.vx, avgVy = e.vy;
      let hist = null;
      if (prev && tick - prev.tick <= 3) {
        hist = prev.hist;
        hist.push({ x: e.x, y: e.y, t: tick });
        while (hist.length > 5) hist.shift();
        const oldest = hist[0];
        const dt = tick - oldest.t;
        if (dt >= 2) {
          avgVx = (e.x - oldest.x) / dt;
          avgVy = (e.y - oldest.y) / dt;
        }
      } else {
        hist = [{ x: e.x, y: e.y, t: tick }];
      }
      mem.enemies.set(e.id, {
        id: e.id,
        x: e.x,
        y: e.y,
        vx: e.vx,
        vy: e.vy,
        avgVx,
        avgVy,
        hp: e.hp,
        maxHp: e.maxHp,
        type: e.type,
        terrain: e.terrain,
        tick,
        hist,
      });
    }
    for (const [eid, info] of mem.enemies) {
      if (tick - info.tick > 45) mem.enemies.delete(eid);
    }

    for (const p of state.visibleProjectiles) {
      if (!mem.seenProjs.has(p.id)) {
        mem.seenProjs.set(p.id, tick);
        const nearVis = state.visibleEnemies.some((e) => Math.hypot(e.x - p.fromX, e.y - p.fromY) < 3.0);
        if (!nearVis) {
          mem.ghosts.push({
            x: p.fromX,
            y: p.fromY,
            type: p.weapon === 'missile' ? 'heavy' : 'medium',
            tick,
            prio: p.weapon === 'missile' ? 3 : 1,
          });
        }
      }
    }
    if (tick % 30 === 0) {
      for (const [pid, pt] of mem.seenProjs) {
        if (tick - pt > 35) mem.seenProjs.delete(pid);
      }
    }

    const activeGhosts = [];
    for (let i = mem.ghosts.length - 1; i >= 0; i--) {
      const g = mem.ghosts[i];
      if (tick - g.tick > 16) continue;
      if (state.visibleEnemies.some((e) => Math.hypot(e.x - g.x, e.y - g.y) < 3.0)) continue;
      if (activeGhosts.some((ag) => Math.hypot(ag.x - g.x, ag.y - g.y) < 2.5)) continue;
      activeGhosts.push(g);
    }
    mem.ghosts = activeGhosts;

    for (const info of mem.enemies.values()) {
      const dt = tick - info.tick;
      if (dt >= 1 && dt <= 7) {
        const gx = clampCoord(info.x + info.avgVx * dt * 0.75, W);
        const gy = clampCoord(info.y + info.avgVy * dt * 0.75, W);
        if (isPassable(gx, gy)) {
          activeGhosts.push({ x: gx, y: gy, type: info.type, tick: info.tick, prio: info.hp < 75 ? 3 : 2 });
        }
      }
    }

    // 在途火力预期账本（防重坦跨 tick 过量鞭尸）
    const nextInflight = [];
    const expectedDmg = new Map();
    for (let i = 0; i < mem.inflightShots.length; i++) {
      const s = mem.inflightShots[i];
      if (s.landTick > tick && !killedIds.has(s.targetId)) {
        nextInflight.push(s);
        expectedDmg.set(s.targetId, (expectedDmg.get(s.targetId) || 0) + s.dmg);
      }
    }
    mem.inflightShots = nextInflight;

    // 4. 部队构成与经济统计
    const myUnits = state.myUnits;
    const myCount = myUnits.length;
    let nLight = 0, nMed = 0, nHeavy = 0, myCombatCost = 0;
    const aliveIds = new Set();
    for (const u of myUnits) {
      aliveIds.add(u.id);
      if (u.type === 'light') nLight++;
      else if (u.type === 'medium') nMed++;
      else nHeavy++;
      myCombatCost += UCFG[u.type].cost * (0.4 + 0.6 * (u.hp / u.maxHp));
    }
    for (const uid of mem.unitMeta.keys()) {
      if (!aliveIds.has(uid)) mem.unitMeta.delete(uid);
    }

    let eLight = 0, eMed = 0, eHeavy = 0, enemyKnownCost = 0;
    for (const info of mem.enemies.values()) {
      if (tick - info.tick <= 35) {
        if (info.type === 'light') eLight++;
        else if (info.type === 'medium') eMed++;
        else eHeavy++;
        enemyKnownCost += UCFG[info.type].cost;
      }
    }

    let hqThreatCost = 0;
    let hqThreatTarget = null;
    for (const e of state.visibleEnemies) {
      const dHQ = Math.hypot(e.x - state.myBase.x, e.y - state.myBase.y);
      const dSafe = Math.hypot(e.x - mem.anchors[0].x, e.y - mem.anchors[0].y);
      if (dHQ < 30 || dSafe < 16) {
        hqThreatCost += UCFG[e.type].cost;
        if (!hqThreatTarget || dHQ < Math.hypot(hqThreatTarget.x - state.myBase.x, hqThreatTarget.y - state.myBase.y)) {
          hqThreatTarget = e;
        }
      }
    }

    let myOwnedNodes = 0, myIncome = 8;
    for (let i = 0; i < 9; i++) {
      if (mem.anchors[i].owner === myTeam) {
        myOwnedNodes++;
        myIncome += mem.anchors[i].income;
      }
    }

    // 5. 自适应克制配兵与前线多节点同步爆兵
    const spawns = [];
    let availRes = state.resources;
    let curCap = myCount;

    const spawners = [];
    for (let i = 0; i < 9; i++) {
      const a = mem.anchors[i];
      if (a.canSpawn && a.id) spawners.push(a);
    }
    if (state.myBase.spawnCooldown <= 0) spawners.push(mem.anchors[9]);

    if (spawners.length > 0 && curCap < state.unitCap) {
      if (tick === 0) {
        const safeSp = spawners.find((s) => s.idx === 0);
        const hqSp = spawners.find((s) => s.idx === 9);
        if (safeSp && availRes >= UCFG.medium.cost && curCap < state.unitCap) {
          spawns.push({ nodeId: safeSp.id, unitType: 'medium' });
          availRes -= UCFG.medium.cost;
          curCap++; nMed++;
        }
        if (hqSp && availRes >= UCFG.light.cost && curCap < state.unitCap) {
          spawns.push({ nodeId: hqSp.id, unitType: 'light' });
          availRes -= UCFG.light.cost;
          curCap++; nLight++;
        }
      } else {
        let frontGoal = mem.anchors[4];
        if (mem.anchors[3].owner !== myTeam) frontGoal = mem.anchors[3];
        else if (mem.anchors[4].owner === myTeam && mem.anchors[5].owner !== myTeam) frontGoal = mem.anchors[5];
        else if (mem.anchors[5].owner === myTeam) frontGoal = mem.anchors[10];

        if (hqThreatCost > 0) {
          spawners.sort((a, b) =>
            Math.hypot(a.x - state.myBase.x, a.y - state.myBase.y) -
            Math.hypot(b.x - state.myBase.x, b.y - state.myBase.y)
          );
        } else {
          spawners.sort((a, b) =>
            Math.hypot(a.x - frontGoal.x, a.y - frontGoal.y) -
            Math.hypot(b.x - frontGoal.x, b.y - frontGoal.y)
          );
        }

        for (const sp of spawners) {
          if (curCap >= state.unitCap || spawns.length >= 64) break;

          const total = Math.max(1, nLight + nMed + nHeavy);
          const minLights = tick < 250 ? 3 : (myOwnedNodes < 5 ? 3 : 2);
          const maxLights = Math.max(4, Math.min(10, Math.floor(total * 0.14) + (eHeavy > eMed + 2 ? 3 : 0)));

          let wantHeavyShare = 0.44;
          if (eLight > (eMed + eHeavy) * 0.85 && eLight >= 4) {
            wantHeavyShare = 0.20;
          } else if (eMed >= 4 && eMed >= eLight) {
            wantHeavyShare = 0.52;
          } else if (eHeavy >= 4) {
            wantHeavyShare = 0.48;
          }
          if (tick < 55 || myIncome < 45) wantHeavyShare = 0.0;

          let want = 'medium';
          if (hqThreatCost > 0) {
            want = availRes >= UCFG.heavy.cost && hqThreatTarget?.type === 'medium' ? 'heavy' : 'medium';
          } else if (nLight < minLights) {
            want = 'light';
          } else {
            const curHeavyShare = nHeavy / Math.max(1, nMed + nHeavy);
            if (curHeavyShare < wantHeavyShare && nMed >= Math.max(3, Math.ceil(nHeavy * 0.75))) {
              want = 'heavy';
            } else if (nLight < maxLights && sp.isHQ && availRes >= UCFG.light.cost && availRes < UCFG.medium.cost + 15 && tick > 180 && (nMed + nHeavy) >= 9) {
              want = 'light';
            } else {
              want = 'medium';
            }
          }

          if (want === 'heavy' && availRes < UCFG.heavy.cost) {
            const urgentFight = state.visibleEnemies.some((e) => Math.hypot(e.x - sp.x, e.y - sp.y) < 16);
            if (urgentFight && availRes >= UCFG.medium.cost) {
              want = 'medium';
            } else {
              break;
            }
          }

          if (availRes >= UCFG[want].cost) {
            spawns.push({ nodeId: sp.id, unitType: want });
            availRes -= UCFG[want].cost;
            curCap++;
            if (want === 'light') nLight++;
            else if (want === 'medium') nMed++;
            else nHeavy++;
          }
        }
      }
    }

    if (myCount === 0) {
      return { spawns, actions: [] };
    }

    // 6. 友军空间哈希网格
    GRID_HEAD.fill(-1);
    for (let i = 0; i < myCount; i++) {
      const u = myUnits[i];
      const gx = Math.max(0, Math.min(14, (u.x * 0.1) | 0));
      const gy = Math.max(0, Math.min(14, (u.y * 0.1) | 0));
      const cell = gy * 15 + gx;
      GRID_NEXT[i] = GRID_HEAD[cell];
      GRID_HEAD[cell] = i;

      if (!mem.unitMeta.has(u.id)) {
        const baseSign = (i & 1) === 0 ? 1 : -1;
        mem.unitMeta.set(u.id, {
          role: 'army',
          targetAnchor: 4,
          contestHolder: false,
          lastX: u.x,
          lastY: u.y,
          stuck: 0,
          strafeDir: baseSign,
          nextFlip: tick + 5 + (i % 3),
        });
      } else {
        mem.unitMeta.get(u.id).contestHolder = false;
      }
    }

    // 7. 兵团战略分工与领土守卫体系
    const nodeEnemyCost = new Float32Array(11);
    const nodeEnemyInRing = new Uint8Array(11);
    const nodeHasEnemyMedHeavy = new Uint8Array(11);
    for (const info of mem.enemies.values()) {
      if (tick - info.tick > 28) continue;
      const c = UCFG[info.type].cost;
      for (let i = 0; i < 11; i++) {
        const dn = Math.hypot(info.x - mem.anchors[i].x, info.y - mem.anchors[i].y);
        if (dn < 16.5) {
          nodeEnemyCost[i] += c;
          if (info.type !== 'light') nodeHasEnemyMedHeavy[i] = 1;
          if (dn < 5.6 && tick - info.tick <= 6) nodeEnemyInRing[i] = 1;
        }
      }
    }

    const isFullyOurs = (idx) => {
      const a = mem.anchors[idx];
      return a.owner === myTeam && Math.abs(a.progress) >= 99 && !nodeEnemyInRing[idx];
    };

    let mainTargetIdx = 4;
    if (!isFullyOurs(3)) mainTargetIdx = 3;
    else if (!isFullyOurs(4)) mainTargetIdx = 4;
    else if (!isFullyOurs(5)) mainTargetIdx = 5;
    else mainTargetIdx = 10;

    const canAllOutSiege =
      (enemyHQ.hp <= 1500 && myCombatCost >= 1200) ||
      (isFullyOurs(3) && isFullyOurs(4) && myCount >= 22 && myCombatCost > enemyKnownCost * 1.45) ||
      (state.phase === 'overtime' && enemyHQ.hp < 1800 && myCount >= 20);
    if (canAllOutSiege) mainTargetIdx = 10;

    const assignedSet = new Set();

    // 7A. 基地紧急近卫军
    if (hqThreatCost > 0 && hqThreatTarget) {
      const needCost = hqThreatCost * 1.5 + 120;
      let allocCost = 0;
      const candidates = [...myUnits].sort(
        (a, b) =>
          Math.hypot(a.x - hqThreatTarget.x, a.y - hqThreatTarget.y) -
          Math.hypot(b.x - hqThreatTarget.x, b.y - hqThreatTarget.y)
      );
      for (const u of candidates) {
        if (allocCost >= needCost) break;
        if (Math.hypot(u.x - state.myBase.x, u.y - state.myBase.y) > 65 && myCount > 6) continue;
        const meta = mem.unitMeta.get(u.id);
        meta.role = 'defend';
        meta.targetAnchor = Math.hypot(hqThreatTarget.x - mem.anchors[0].x, hqThreatTarget.y - mem.anchors[0].y) < 15 ? 0 : 9;
        assignedSet.add(u.id);
        allocCost += UCFG[u.type].cost;
      }
    }

    // 7B. 己方领土节点反偷袭与夺回响应
    const nodeAssignedCount = new Int32Array(11);
    for (let i = 0; i <= 3; i++) {
      if (i === mainTargetIdx) continue;
      const a = mem.anchors[i];
      const underAttack = (a.owner === myTeam && (Math.abs(a.progress) < 99 || nodeEnemyInRing[i])) || (tick > 130 && a.owner !== myTeam);
      if (underAttack && nodeEnemyCost[i] > 0 && nodeEnemyCost[i] <= myCombatCost * 0.55) {
        const needDefCost = Math.min(myCombatCost * 0.35, nodeEnemyCost[i] * 1.35 + 80);
        let defAlloc = 0;
        const nearDefenders = myUnits
          .filter((u) => !assignedSet.has(u.id) && u.type !== 'heavy')
          .sort((u1, u2) => Math.hypot(u1.x - a.x, u1.y - a.y) - Math.hypot(u2.x - a.x, u2.y - a.y));
        for (const u of nearDefenders) {
          if (defAlloc >= needDefCost) break;
          if (Math.hypot(u.x - a.x, u.y - a.y) > 58) break;
          const meta = mem.unitMeta.get(u.id);
          meta.role = 'capture';
          meta.targetAnchor = i;
          meta.contestHolder = true;
          assignedSet.add(u.id);
          nodeAssignedCount[i]++;
          defAlloc += UCFG[u.type].cost;
        }
      }
    }

    // 已在圈内占点的单位保持踩满 100%
    for (const u of myUnits) {
      if (assignedSet.has(u.id)) continue;
      for (let i = 0; i < 9; i++) {
        const a = mem.anchors[i];
        if (!isFullyOurs(i) && Math.hypot(u.x - a.x, u.y - a.y) < 4.9 && nodeEnemyCost[i] <= 260) {
          if (nodeAssignedCount[i] < 2) {
            const meta = mem.unitMeta.get(u.id);
            meta.role = 'capture';
            meta.targetAnchor = i;
            meta.contestHolder = true;
            assignedSet.add(u.id);
            nodeAssignedCount[i]++;
            break;
          }
        }
      }
    }

    const sideNodes = [];
    if (!isFullyOurs(1)) sideNodes.push({ idx: 1, want: 1, allowMed: tick < 90 || myCount >= 8 });
    if (!isFullyOurs(2)) sideNodes.push({ idx: 2, want: tick < 95 ? 1 : 2, allowMed: myCount >= 8 });
    if (!isFullyOurs(0)) sideNodes.push({ idx: 0, want: 1, allowMed: true });

    const ownHalfSecured = isFullyOurs(0) && isFullyOurs(1) && isFullyOurs(2) && isFullyOurs(3);
    if ((ownHalfSecured || tick >= 165) && myCount >= 9) {
      if (!isFullyOurs(6) && nodeEnemyCost[6] <= 120) {
        sideNodes.push({ idx: 6, want: nodeHasEnemyMedHeavy[6] ? 2 : 1, allowMed: myCount >= 13 });
      }
      if (!isFullyOurs(7) && nodeEnemyCost[7] <= 120) {
        sideNodes.push({ idx: 7, want: nodeHasEnemyMedHeavy[7] ? 2 : 1, allowMed: myCount >= 13 });
      }
      if (!isFullyOurs(8) && nodeEnemyCost[8] <= 100 && myCount >= 15) {
        sideNodes.push({ idx: 8, want: 1, allowMed: true });
      }
      if (state.phase === 'overtime' || state.phase === 'pressure') {
        if (!isFullyOurs(5) && mainTargetIdx !== 5 && nodeEnemyCost[5] <= 200) {
          sideNodes.push({ idx: 5, want: 2, allowMed: true });
        }
      }
    }

    for (const sn of sideNodes) {
      while (nodeAssignedCount[sn.idx] < sn.want) {
        const anchor = mem.anchors[sn.idx];
        let bestU = null, bestScore = 1e9;
        for (const u of myUnits) {
          if (assignedSet.has(u.id)) continue;
          if (u.type === 'heavy') continue;
          if (u.type === 'medium' && !sn.allowMed) continue;
          if (u.type === 'light' && sn.idx >= 5 && nodeHasEnemyMedHeavy[sn.idx]) continue;
          if (tick < 20 && sn.idx === 1 && u.type === 'medium') {
            if (Math.hypot(u.x - mem.anchors[0].x, u.y - mem.anchors[0].y) < 8) continue;
          }
          const meta = mem.unitMeta.get(u.id);
          const flowCost = mem.flowReady[sn.idx] ? mem.flows[sn.idx][Math.floor(u.y) * W + Math.floor(u.x)] : INF;
          const d = flowCost < INF ? flowCost * 0.1 : Math.hypot(u.x - anchor.x, u.y - anchor.y);
          const stickiness = meta.role === 'capture' && meta.targetAnchor === sn.idx ? -20 : 0;
          const typeBias = u.type === 'light' ? -10 : 0;
          const sc = d + stickiness + typeBias;
          if (sc < bestScore) {
            bestScore = sc;
            bestU = u;
          }
        }
        if (!bestU) break;
        const meta = mem.unitMeta.get(bestU.id);
        meta.role = 'capture';
        meta.targetAnchor = sn.idx;
        assignedSet.add(bestU.id);
        nodeAssignedCount[sn.idx]++;
      }
    }

    // 7C. 前沿侦察眼车
    let spottersAssigned = 0;
    const mainAnchor = mem.anchors[mainTargetIdx];
    const lightCandidates = myUnits
      .filter((u) => !assignedSet.has(u.id) && u.type === 'light')
      .sort((a, b) => Math.hypot(a.x - mainAnchor.x, a.y - mainAnchor.y) - Math.hypot(b.x - mainAnchor.x, b.y - mainAnchor.y));
    for (const u of lightCandidates) {
      if (spottersAssigned >= 2) break;
      const meta = mem.unitMeta.get(u.id);
      meta.role = 'spotter';
      meta.targetAnchor = mainTargetIdx;
      assignedSet.add(u.id);
      spottersAssigned++;
    }

    // 7D. 主战重装集团 + 关键节点踩圈攻坚手
    const armyHeavies = [];
    const armyMediums = [];
    for (const u of myUnits) {
      if (!assignedSet.has(u.id)) {
        const meta = mem.unitMeta.get(u.id);
        meta.role = 'army';
        meta.targetAnchor = mainTargetIdx;
        if (u.type === 'heavy') armyHeavies.push(u);
        else if (u.type === 'medium') armyMediums.push(u);
      }
    }

    if (!mainAnchor.isHQ && !isFullyOurs(mainTargetIdx)) {
      const healthyMeds = armyMediums
        .filter((u) => u.hp >= u.maxHp * 0.42 && Math.hypot(u.x - mainAnchor.x, u.y - mainAnchor.y) < 18)
        .sort((a, b) => Math.hypot(a.x - mainAnchor.x, a.y - mainAnchor.y) - Math.hypot(b.x - mainAnchor.x, b.y - mainAnchor.y));
      const holderLimit = Math.min(3, Math.max(1, Math.ceil(armyMediums.length * 0.5)));
      for (let i = 0; i < healthyMeds.length && i < holderLimit; i++) {
        mem.unitMeta.get(healthyMeds[i].id).contestHolder = true;
      }
    }

    let leadHeavy = null, leadHeavyDist = 1e9;
    for (const h of armyHeavies) {
      const fc = mem.flowReady[mainTargetIdx] ? mem.flows[mainTargetIdx][Math.floor(h.y) * W + Math.floor(h.x)] : INF;
      const d = fc < INF ? fc : Math.hypot(h.x - mainAnchor.x, h.y - mainAnchor.y) * 10;
      if (d < leadHeavyDist) {
        leadHeavyDist = d;
        leadHeavy = h;
      }
    }

    // 8. 协同火控系统（轻坦补刀 -> 中坦点杀 -> 重坦轰集群 + 在途伤害账本 + 射线剪枝）
    const fireMap = new Map();
    const firingOrder = [...myUnits].sort((a, b) => {
      const ra = a.type === 'light' ? 0 : (a.type === 'medium' ? 1 : 2);
      const rb = b.type === 'light' ? 0 : (b.type === 'medium' ? 1 : 2);
      return ra - rb;
    });

    const visEnemies = state.visibleEnemies;
    const visCount = visEnemies.length;
    const hqDistFrom = (u) => Math.hypot(enemyHQ.x - u.x, enemyHQ.y - u.y);

    // 预计算可见敌军周边溅射收益与护卫关系
    const heavySplashR2 = (UCFG.heavy.splashRadius + 0.5) * (UCFG.heavy.splashRadius + 0.5);
    const heavyArmorSplashR2 = (UCFG.heavy.splashRadius + 0.4) * (UCFG.heavy.splashRadius + 0.4);
    const enemySplashValue = new Float32Array(visCount);
    const enemySplashesArmor = new Uint8Array(visCount);
    const enemyHeavyGuarded = new Uint8Array(visCount);

    for (let i = 0; i < visCount; i++) {
      const ei = visEnemies[i];
      let sVal = 0;
      let sArm = 0;
      let hGuard = 0;
      for (let j = 0; j < visCount; j++) {
        if (i === j) continue;
        const ej = visEnemies[j];
        const dx = ej.x - ei.x, dy = ej.y - ei.y;
        const d2 = dx * dx + dy * dy;
        if (d2 <= heavySplashR2) {
          sVal += (UCFG[ej.type].cost / ej.maxHp) * 2.8;
          if (ej.type !== 'light' && d2 <= heavyArmorSplashR2) sArm = 1;
        }
        if (ei.type === 'heavy' && ej.type === 'medium' && d2 < 60.84) {
          hGuard = 1;
        }
      }
      enemySplashValue[i] = sVal;
      enemySplashesArmor[i] = sArm;
      enemyHeavyGuarded[i] = hGuard;
    }

    for (const u of firingOrder) {
      if (u.attackCooldown > 0) continue;

      const cfg = UCFG[u.type];
      const uTerrCfg = TCFG[u.terrain] || TCFG[0];
      const maxR = cfg.maxRange + (uTerrCfg.rangeBonus || 0);
      const minR = cfg.minRange;
      const atkMult = uTerrCfg.attackMultiplier || 1;

      const dEHQ = hqDistFrom(u);
      const canHitEHQ = dEHQ <= maxR + baseRadius && dEHQ >= minR;
      const hqLethalRush = canHitEHQ && enemyHQ.hp <= 850;

      let armoredEnemyNearby = false;
      if (u.type === 'heavy') {
        for (const info of mem.enemies.values()) {
          if (info.type !== 'light' && tick - info.tick <= 10 && Math.hypot(info.x - u.x, info.y - u.y) <= maxR + 5.0) {
            armoredEnemyNearby = true;
            break;
          }
        }
      }

      let bestCmd = undefined;
      let bestScore = -1e9;
      let bestTargetEnemy = null;
      let bestExpectedHit = 0;
      let bestFlightTicks = 0;

      if (hqLethalRush) {
        if (u.type === 'heavy' || isShotClear(u.x, u.y, enemyHQ.x, enemyHQ.y, cfg.weapon, false, TCFG, true)) {
          bestCmd = { targetId: enemyHQ.id };
          bestScore = 1e6;
        } else if (u.type === 'medium' && isShotClear(u.x, u.y, enemyHQ.x, enemyHQ.y, 'shell', true, TCFG, true)) {
          bestCmd = { targetId: enemyHQ.id, highArc: true };
          bestScore = 1e6;
        }
      }

      if (!bestCmd) {
        for (let ei = 0; ei < visCount; ei++) {
          const e = visEnemies[ei];
          const d = Math.hypot(e.x - u.x, e.y - u.y);
          if (d < minR) continue;
          if (d > maxR + (u.type === 'medium' ? 1.2 : 0.02)) continue;

          const alreadyDmg = expectedDmg.get(e.id) || 0;
          const remHp = e.hp - alreadyDmg;
          if (remHp <= 0) continue;

          const eMem = mem.enemies.get(e.id);
          const evx = e.vx || 0, evy = e.vy || 0;
          const instSpeed = Math.hypot(evx, evy);

          if (u.type === 'heavy' && e.type === 'light') {
            if (instSpeed > 0.45 && (armoredEnemyNearby || d > 9.5)) {
              if (!enemySplashesArmor[ei]) continue;
            }
          }

          const eTerrCfg = TCFG[e.terrain] || TCFG[0];
          const rawDmg = Math.max(1, Math.round(cfg.attack * atkMult * MATCH[u.type][e.type] * (eTerrCfg.damageTakenMultiplier || 1)));

          const effDmg = Math.min(remHp, rawDmg);
          const valuePerHp = UCFG[e.type].cost / e.maxHp;
          let baseScore = effDmg * valuePerHp * 3.4;

          if (rawDmg >= remHp) {
            baseScore += 105 + UCFG[e.type].cost * 0.6;
          } else {
            baseScore += (1 - remHp / e.maxHp) * 60;
          }

          if (Math.hypot(e.x - mainAnchor.x, e.y - mainAnchor.y) < 5.5 && !mainAnchor.isHQ) {
            baseScore += 32;
          }

          if (u.type === 'heavy') {
            baseScore += rawDmg * cfg.splashRatio * enemySplashValue[ei];
            if (e.type === 'light') baseScore -= 85;
          } else if (u.type === 'medium' && e.type === 'light') {
            baseScore += 55;
          }
          baseScore += Math.max(0, (maxR - d) * 1.6);

          if (baseScore <= bestScore) continue;

          let candidateCmd = null;
          let hitConfidence = 0.85;
          let estFlight = 0;

          if (u.type === 'light') {
            if (d > maxR) continue;
            if (!isShotClear(u.x, u.y, e.x, e.y, 'laser', false, TCFG, false)) continue;
            candidateCmd = { targetId: e.id };
            hitConfidence = 1.0;
          } else if (u.type === 'medium') {
            let aimX = e.x, aimY = e.y;
            let useCoords = false;
            if (instSpeed > 0.05) {
              const avx = eMem ? eMem.avgVx : evx;
              const avy = eMem ? eMem.avgVy : evy;
              const avgSpd = Math.hypot(avx, avy);
              const straightness = instSpeed > 0.1 ? Math.min(1.0, avgSpd / instSpeed) : 1.0;
              const blendInst = 0.35 + 0.55 * straightness;
              const effVx = evx * blendInst + avx * (1 - blendInst);
              const effVy = evy * blendInst + avy * (1 - blendInst);
              const damp = 0.65 + 0.28 * straightness;

              let px = e.x, py = e.y;
              for (let iter = 0; iter < 3; iter++) {
                const pd = Math.hypot(px - u.x, py - u.y);
                const fTicks = Math.max(1, Math.ceil(pd / cfg.projectileSpeed)) + 0.85;
                px = e.x + effVx * fTicks * damp;
                py = e.y + effVy * fTicks * damp;
              }
              for (let s = 0.25; s <= 1.0; s += 0.25) {
                const cx = clampCoord(e.x + (px - e.x) * s, W);
                const cy = clampCoord(e.y + (py - e.y) * s, W);
                if (!isPassable(cx, cy)) {
                  const prevS = Math.max(0, s - 0.25);
                  px = e.x + (px - e.x) * prevS;
                  py = e.y + (py - e.y) * prevS;
                  break;
                }
              }
              aimX = clampCoord(px, W);
              aimY = clampCoord(py, W);
              useCoords = true;
            }

            const aimDist = Math.hypot(aimX - u.x, aimY - u.y);
            const flatInRange = useCoords ? (aimDist >= minR && aimDist <= maxR - 0.04) : (d <= maxR);
            const tx = useCoords ? aimX : e.x;
            const ty = useCoords ? aimY : e.y;

            if (flatInRange && isShotClear(u.x, u.y, tx, ty, 'shell', false, TCFG, false)) {
              candidateCmd = useCoords ? { x: aimX, y: aimY } : { targetId: e.id };
              hitConfidence = e.type === 'light' ? 0.76 : 0.90;
              estFlight = Math.max(1, Math.ceil((useCoords ? aimDist : d) / cfg.projectileSpeed));
            } else if (d <= maxR && instSpeed < 0.72) {
              let lobX = e.x, lobY = e.y;
              if (instSpeed > 0.06) {
                const avx = eMem ? eMem.avgVx : evx;
                const avy = eMem ? eMem.avgVy : evy;
                const lTicks = Math.max(1, Math.ceil(d / shellLobSpeed)) + 0.8;
                lobX = clampCoord(e.x + avx * lTicks * 0.55, W);
                lobY = clampCoord(e.y + avy * lTicks * 0.55, W);
                if (!isPassable(lobX, lobY) || Math.hypot(lobX - u.x, lobY - u.y) > maxR - 0.05) {
                  lobX = e.x; lobY = e.y;
                }
              }
              if (isShotClear(u.x, u.y, lobX, lobY, 'shell', true, TCFG, false)) {
                candidateCmd = instSpeed > 0.06 ? { x: lobX, y: lobY, highArc: true } : { targetId: e.id, highArc: true };
                hitConfidence = 0.55;
                estFlight = Math.max(2, Math.ceil(d / shellLobSpeed));
              }
            }
          } else {
            if (d > maxR) continue;
            if (!isShotClear(u.x, u.y, e.x, e.y, 'missile', false, TCFG, false)) continue;
            candidateCmd = { targetId: e.id };
            hitConfidence = e.type === 'light' ? 0.30 : (e.type === 'medium' ? 0.82 : 0.92);
            estFlight = Math.max(2, Math.ceil(d / cfg.projectileSpeed));
          }

          if (!candidateCmd) continue;

          const finalScore = baseScore * (0.45 + 0.55 * hitConfidence);
          if (finalScore > bestScore) {
            bestScore = finalScore;
            bestCmd = candidateCmd;
            bestTargetEnemy = e;
            bestExpectedHit = Math.round(rawDmg * hitConfidence);
            bestFlightTicks = estFlight;
          }
        }
      }

      // 反炮兵雷达与入雾敌军盲炸
      if (!bestCmd && (u.type === 'heavy' || u.type === 'medium') && activeGhosts.length > 0) {
        if (!(u.type === 'heavy' && armoredEnemyNearby && visEnemies.some((e) => e.type !== 'light' && Math.hypot(e.x - u.x, e.y - u.y) < maxR + 2.5))) {
          let bestG = null, bestGPrio = -1e9;
          for (const g of activeGhosts) {
            if (u.type === 'heavy' && g.type === 'light' && armoredEnemyNearby) continue;
            const gd = Math.hypot(g.x - u.x, g.y - u.y);
            if (gd < minR || gd > maxR - 0.1) continue;
            const gp = g.prio * 30 - (tick - g.tick) * 2.2 - gd * 0.5;
            if (gp <= bestGPrio) continue;
            if (u.type === 'heavy') {
              if (!isShotClear(u.x, u.y, g.x, g.y, 'missile', false, TCFG, false)) continue;
            } else {
              const flatOk = isShotClear(u.x, u.y, g.x, g.y, 'shell', false, TCFG, false);
              const lobOk = !flatOk && isShotClear(u.x, u.y, g.x, g.y, 'shell', true, TCFG, false);
              if (!flatOk && !lobOk) continue;
            }
            bestGPrio = gp;
            bestG = g;
          }
          if (bestG) {
            const tx = clampCoord(bestG.x, W), ty = clampCoord(bestG.y, W);
            if (u.type === 'heavy') {
              bestCmd = { x: tx, y: ty };
            } else {
              const flatOk = isShotClear(u.x, u.y, tx, ty, 'shell', false, TCFG, false);
              bestCmd = flatOk ? { x: tx, y: ty } : { x: tx, y: ty, highArc: true };
            }
          }
        }
      }

      // 射程覆盖敌方 HQ 时自动输出拆家
      if (!bestCmd && canHitEHQ) {
        if (u.type === 'heavy') {
          if (isShotClear(u.x, u.y, enemyHQ.x, enemyHQ.y, 'missile', false, TCFG, true)) {
            bestCmd = { targetId: enemyHQ.id };
          }
        } else if (u.type === 'medium') {
          if (isShotClear(u.x, u.y, enemyHQ.x, enemyHQ.y, 'shell', false, TCFG, true)) {
            bestCmd = { targetId: enemyHQ.id };
          } else if (isShotClear(u.x, u.y, enemyHQ.x, enemyHQ.y, 'shell', true, TCFG, true)) {
            bestCmd = { targetId: enemyHQ.id, highArc: true };
          }
        } else if (isShotClear(u.x, u.y, enemyHQ.x, enemyHQ.y, 'laser', false, TCFG, true)) {
          bestCmd = { targetId: enemyHQ.id };
        }
      }

      if (bestCmd) {
        fireMap.set(u.id, bestCmd);
        if (bestTargetEnemy) {
          expectedDmg.set(bestTargetEnemy.id, (expectedDmg.get(bestTargetEnemy.id) || 0) + bestExpectedHit);
          if (bestFlightTicks > 0 && bestTargetEnemy.type !== 'light') {
            mem.inflightShots.push({
              targetId: bestTargetEnemy.id,
              landTick: tick + bestFlightTicks,
              dmg: Math.round(bestExpectedHit * 0.72),
            });
          }
        }
      }
    }

    // 9. 全军微操机动引擎（躲弹 + 反溅射展开 + 战区全火力评估 + 锁圈夺点 + 高地吸附）
    const actions = [];
    const projs = state.visibleProjectiles;

    for (let idx = 0; idx < myCount; idx++) {
      const u = myUnits[idx];
      const cfg = UCFG[u.type];
      const meta = mem.unitMeta.get(u.id);
      const uTerrCfg = TCFG[u.terrain] || TCFG[0];
      const maxR = cfg.maxRange + (uTerrCfg.rangeBonus || 0);

      if (tick >= meta.nextFlip) {
        meta.strafeDir = -meta.strafeDir;
        meta.nextFlip = tick + 4 + ((idx + tick) % 3);
      }

      const movedDist = Math.hypot(u.x - meta.lastX, u.y - meta.lastY);
      if (u.moving === false && movedDist < 0.05) meta.stuck = Math.min(12, meta.stuck + 1);
      else if (movedDist > 0.2) meta.stuck = 0;
      meta.lastX = u.x;
      meta.lastY = u.y;

      let moveX = 0, moveY = 0;
      let dodged = false;

      // 9A. 智能躲弹
      if (projs.length > 0) {
        let dodgeVX = 0, dodgeVY = 0;
        for (let pi = 0; pi < projs.length; pi++) {
          const p = projs[pi];
          const dImpact = Math.hypot(u.x - p.toX, u.y - p.toY);
          const dangerR = p.splashRadius + p.hitRadius + cfg.radius + 0.48;

          if (p.locked) {
            if (dImpact < dangerR && p.remainingTicks <= 10) {
              let ex = u.x - p.toX;
              let ey = u.y - p.toY;
              const el = Math.hypot(ex, ey);
              if (el > 0.2) {
                ex /= el; ey /= el;
              } else {
                const fdx = p.toX - p.fromX, fdy = p.toY - p.fromY;
                const fl = Math.hypot(fdx, fdy) || 1;
                ex = (-fdy / fl) * meta.strafeDir;
                ey = (fdx / fl) * meta.strafeDir;
                if (!isPassable(u.x + ex * 1.8, u.y + ey * 1.8)) {
                  ex = -ex; ey = -ey;
                }
              }
              const urgency = (dangerR - dImpact + 1.0) / Math.max(1, p.remainingTicks);
              dodgeVX += ex * urgency * 6;
              dodgeVY += ey * urgency * 6;
              dodged = true;
            }
          } else if (p.weapon === 'missile' && u.type !== 'heavy' && p.remainingTicks <= 5) {
            if (dImpact < cfg.radius + 1.6) {
              const fdx = p.toX - p.fromX, fdy = p.toY - p.fromY;
              const fl = Math.hypot(fdx, fdy) || 1;
              let sx = -fdy / fl, sy = fdx / fl;
              const tA = getTileTerrain(u.x + sx * 2.2, u.y + sy * 2.2);
              const tB = getTileTerrain(u.x - sx * 2.2, u.y - sy * 2.2);
              const scoreT = (t) => (t === 1 ? -99 : t === 2 ? 5 : t === 0 ? 3 : t === 5 ? 2.5 : t === 3 ? 2 : t === 4 ? -2 : 2);
              if (scoreT(tB) > scoreT(tA) + 0.5 || (Math.abs(scoreT(tA) - scoreT(tB)) <= 0.5 && (u.vx * (-sx) + u.vy * (-sy) > 0.2))) {
                sx = -sx; sy = -sy;
              }
              dodgeVX += sx * 4.5;
              dodgeVY += sy * 4.5;
              dodged = true;
            }
          }
        }
        if (dodged) {
          const dl = Math.hypot(dodgeVX, dodgeVY) || 1;
          moveX = (dodgeVX / dl) * 5;
          moveY = (dodgeVY / dl) * 5;
        }
      }

      // 9B. 局部友军反溅射分离 + 22.5 格战区全射程支援火力对比
      let sepX = 0, sepY = 0;
      const gx = Math.max(0, Math.min(14, (u.x * 0.1) | 0));
      const gy = Math.max(0, Math.min(14, (u.y * 0.1) | 0));

      let nearEnemy = null, nearEnemyDist = 1e9;
      let nearMedOrHeavy = null, nearMHDist = 1e9;
      let nearUnescortedHeavy = null, nearUHDist = 1e9;
      let theaterEnemyPower = 0;

      for (let ei = 0; ei < visCount; ei++) {
        const e = visEnemies[ei];
        const d = Math.hypot(e.x - u.x, e.y - u.y);
        if (d < 19.0) {
          theaterEnemyPower += UCFG[e.type].cost * (0.4 + 0.6 * (e.hp / e.maxHp));
        }
        if (d < nearEnemyDist) {
          nearEnemyDist = d;
          nearEnemy = e;
        }
        if (e.type !== 'light' && d < nearMHDist) {
          nearMHDist = d;
          nearMedOrHeavy = e;
        }
        if (u.type === 'light' && e.type === 'heavy' && d < 18 && d < nearUHDist) {
          if (!enemyHeavyGuarded[ei]) {
            nearUHDist = d;
            nearUnescortedHeavy = e;
          }
        }
      }

      let theaterAllyPower = 0;
      for (let j = 0; j < myCount; j++) {
        const o = myUnits[j];
        const dx = o.x - u.x, dy = o.y - u.y;
        if (dx * dx + dy * dy <= 506.25) {
          theaterAllyPower += UCFG[o.type].cost * (0.4 + 0.6 * (o.hp / o.maxHp));
        }
      }

      const inCombatZone = nearEnemyDist < 22 || projs.length > 0;
      const desiredSpace = (inCombatZone && (eHeavy > 0 || u.type === 'heavy')) ? 3.55 : 2.3;

      for (let cy = Math.max(0, gy - 1); cy <= Math.min(14, gy + 1); cy++) {
        for (let cx = Math.max(0, gx - 1); cx <= Math.min(14, gx + 1); cx++) {
          let ptr = GRID_HEAD[cy * 15 + cx];
          while (ptr !== -1) {
            if (ptr !== idx) {
              const o = myUnits[ptr];
              const dx = u.x - o.x, dy = u.y - o.y;
              const d = Math.hypot(dx, dy);
              if (d > 0.001 && d < desiredSpace) {
                const push = ((desiredSpace - d) / desiredSpace) * (inCombatZone ? 1.65 : 0.85);
                sepX += (dx / d) * push;
                sepY += (dy / d) * push;
              }
            }
            ptr = GRID_NEXT[ptr];
          }
        }
      }

      const locallyOutnumbered =
        theaterEnemyPower > 160 &&
        theaterAllyPower < theaterEnemyPower * 0.62 &&
        meta.role !== 'defend';
      const locallyDominant = theaterAllyPower > theaterEnemyPower * 1.45;

      // 9C. 角色与兵种微操走位
      if (!dodged) {
        const goalAnchor = mem.anchors[meta.targetAnchor];
        const dGoal = Math.hypot(goalAnchor.x - u.x, goalAnchor.y - u.y);
        const fv = getFlowVector(meta.targetAnchor, u.x, u.y);

        // 角色 1：占点与侧翼游骑兵
        if (meta.role === 'capture' && !goalAnchor.isHQ && !isFullyOurs(meta.targetAnchor)) {
          if (u.type === 'light' && nearMedOrHeavy && nearMHDist < 12.8 && meta.targetAnchor >= 5) {
            const rx = (u.x - nearMedOrHeavy.x) / (nearMHDist || 1);
            const ry = (u.y - nearMedOrHeavy.y) / (nearMHDist || 1);
            moveX = rx * 2.8 + (-ry * meta.strafeDir) * 1.2 + sepX;
            moveY = ry * 2.8 + (rx * meta.strafeDir) * 1.2 + sepY;
          } else if (locallyOutnumbered && nearEnemy && nearEnemyDist < 12.0 && meta.targetAnchor >= 4) {
            const rx = (u.x - nearEnemy.x) / (nearEnemyDist || 1);
            const ry = (u.y - nearEnemy.y) / (nearEnemyDist || 1);
            moveX = rx * 2.5 + sepX;
            moveY = ry * 2.5 + sepY;
          } else if (dGoal > 3.9) {
            moveX = fv.dx * 3.0 + sepX * 0.7;
            moveY = fv.dy * 3.0 + sepY * 0.7;
          } else {
            const rx = (goalAnchor.x - u.x) / (dGoal || 1);
            const ry = (goalAnchor.y - u.y) / (dGoal || 1);
            const pull = (dGoal - 2.6) * 0.7;
            moveX = rx * pull + (-ry * meta.strafeDir) * 1.65 + sepX * 0.8;
            moveY = ry * pull + (rx * meta.strafeDir) * 1.65 + sepY * 0.8;
          }
        }
        // 角色 2：前沿侦察眼车
        else if (u.type === 'light' && (meta.role === 'spotter' || meta.role === 'army')) {
          if (nearUnescortedHeavy) {
            const dx = nearUnescortedHeavy.x - u.x, dy = nearUnescortedHeavy.y - u.y;
            const d = nearUHDist || 1;
            const rx = dx / d, ry = dy / d;
            const pull = d > 2.6 ? 2.6 : (d < 1.9 ? -1.5 : 0);
            moveX = rx * pull + (-ry * meta.strafeDir) * 2.0;
            moveY = ry * pull + (rx * meta.strafeDir) * 2.0;
          } else if (nearEnemy) {
            const safeDist = nearMedOrHeavy && nearMHDist < 16.5 ? (u.terrain === 3 ? 11.4 : 13.2) : 7.2;
            const threat = (nearMedOrHeavy && nearMHDist < 16.5) ? nearMedOrHeavy : nearEnemy;
            const d = Math.hypot(threat.x - u.x, threat.y - u.y) || 1;
            const rx = (threat.x - u.x) / d, ry = (threat.y - u.y) / d;
            const radial = (d - safeDist) * 1.15;

            let terrX = 0, terrY = 0;
            if (u.terrain !== 3 && u.terrain !== 5 && Math.abs(d - safeDist) < 3.2) {
              for (let oy = -3; oy <= 3; oy += 2) {
                for (let ox = -3; ox <= 3; ox += 2) {
                  const tt = getTileTerrain(u.x + ox, u.y + oy);
                  if (tt === 3 || tt === 5) {
                    const td = Math.hypot(threat.x - (u.x + ox), threat.y - (u.y + oy));
                    if (td >= safeDist - 1.2) {
                      terrX += ox * 0.28;
                      terrY += oy * 0.28;
                    }
                  }
                }
              }
            }
            moveX = rx * radial + (-ry * meta.strafeDir) * 1.45 + terrX + sepX;
            moveY = ry * radial + (rx * meta.strafeDir) * 1.45 + terrY + sepY;
          } else {
            moveX = fv.dx * 2.5 + sepX * 0.7;
            moveY = fv.dy * 2.5 + sepY * 0.7;
          }
        }
        // 角色 3：重装导弹车（高地架炮 + 白嫖射程环 + 开火转移）
        else if (u.type === 'heavy') {
          const dEHQ = hqDistFrom(u);
          const siegePush = meta.targetAnchor === 10 && myCombatCost > enemyKnownCost * 1.8 && dEHQ > maxR + baseRadius - 1.5 && nearEnemyDist > 8.5;
          if (nearEnemy && nearEnemyDist < 19.5 && !siegePush) {
            const idealD = u.terrain === 5 ? 17.6 : 15.6;
            const rx = (nearEnemy.x - u.x) / (nearEnemyDist || 1);
            const ry = (nearEnemy.y - u.y) / (nearEnemyDist || 1);
            let radial = 0;
            if (nearEnemyDist < 6.8) {
              radial = -3.6;
            } else if (nearEnemyDist < idealD || locallyOutnumbered) {
              radial = Math.min(-0.8, (nearEnemyDist - idealD) * 0.95);
            } else if (nearEnemyDist > maxR - 0.8) {
              radial = 1.2;
            }

            let highX = 0, highY = 0;
            if (u.terrain !== 5 && nearEnemyDist > 9.5) {
              let hSumX = 0, hSumY = 0;
              for (let oy = -5; oy <= 5; oy += 2) {
                for (let ox = -5; ox <= 5; ox += 2) {
                  const hx = u.x + ox, hy = u.y + oy;
                  if (getTileTerrain(hx, hy) === 5) {
                    const ed = Math.hypot(nearEnemy.x - hx, nearEnemy.y - hy);
                    if (ed >= 13.0 && ed <= 21.5) {
                      const hd = Math.hypot(ox, oy) || 1;
                      const w = 1 / (hd * hd);
                      hSumX += (ox / hd) * w;
                      hSumY += (oy / hd) * w;
                    }
                  }
                }
              }
              const hl = Math.hypot(hSumX, hSumY);
              if (hl > 1e-4) {
                highX = (hSumX / hl) * 1.15;
                highY = (hSumY / hl) * 1.15;
              }
            }
            const scoot = u.attackCooldown > 8 ? 1.35 : 0.55;
            moveX = rx * radial + (-ry * meta.strafeDir) * scoot + highX + sepX * 1.45;
            moveY = ry * radial + (rx * meta.strafeDir) * scoot + highY + sepY * 1.45;
          } else if (meta.targetAnchor === 10 && dEHQ <= maxR + baseRadius - 1.0) {
            const rx = (enemyHQ.x - u.x) / (dEHQ || 1);
            const ry = (enemyHQ.y - u.y) / (dEHQ || 1);
            const idealSiege = maxR + baseRadius - 2.2;
            moveX = rx * ((dEHQ - idealSiege) * 0.65) + (-ry * meta.strafeDir) * 0.95 + sepX * 1.5;
            moveY = ry * ((dEHQ - idealSiege) * 0.65) + (rx * meta.strafeDir) * 0.95 + sepY * 1.5;
          } else {
            moveX = fv.dx * 2.5 + sepX * 1.1;
            moveY = fv.dy * 2.5 + sepY * 1.1;
          }
        }
        // 角色 4：主战中坦（锁圈夺点攻坚 + 重坦反刺客护卫 + 射程风筝与林地/高地掩护）
        else {
          let divingLight = null, diveD = 1e9;
          if (armyHeavies.length > 0 && !meta.contestHolder) {
            for (const e of visEnemies) {
              if (e.type !== 'light') continue;
              const du = Math.hypot(e.x - u.x, e.y - u.y);
              if (du < 14 && du < diveD) {
                if (armyHeavies.some((h) => Math.hypot(h.x - e.x, h.y - e.y) < 10.5)) {
                  diveD = du;
                  divingLight = e;
                }
              }
            }
          }

          if (meta.contestHolder && !goalAnchor.isHQ && !isFullyOurs(meta.targetAnchor) && !locallyOutnumbered) {
            if (dGoal > 4.2) {
              moveX = fv.dx * 2.8 + sepX * 0.8;
              moveY = fv.dy * 2.8 + sepY * 0.8;
            } else {
              const hqDx = state.myBase.x - goalAnchor.x;
              const hqDy = state.myBase.y - goalAnchor.y;
              const hqL = Math.hypot(hqDx, hqDy) || 1;
              const holdX = goalAnchor.x + (hqDx / hqL) * 3.1;
              const holdY = goalAnchor.y + (hqDy / hqL) * 3.1;
              const pdx = holdX - u.x, pdy = holdY - u.y;
              const tx = -(hqDy / hqL) * meta.strafeDir;
              const ty = (hqDx / hqL) * meta.strafeDir;
              moveX = pdx * 0.85 + tx * 1.65 + sepX * 0.9;
              moveY = pdy * 0.85 + ty * 1.65 + sepY * 0.9;
            }
          } else if (divingLight) {
            const d = diveD || 1;
            const rx = (divingLight.x - u.x) / d, ry = (divingLight.y - u.y) / d;
            const radial = d > 9.6 ? 2.2 : (d < 8.4 ? -1.5 : 0);
            moveX = rx * radial + (-ry * meta.strafeDir) * 1.45 + sepX;
            moveY = ry * radial + (rx * meta.strafeDir) * 1.45 + sepY;
          } else if (nearEnemy && nearEnemyDist < 15.2) {
            const d = nearEnemyDist || 1;
            const rx = (nearEnemy.x - u.x) / d, ry = (nearEnemy.y - u.y) / d;

            let idealD = maxR * 0.84;
            if (locallyOutnumbered) {
              idealD = maxR + 2.5;
            } else if (nearEnemy.type === 'light') {
              idealD = 9.4;
            } else if (nearEnemy.type === 'heavy') {
              idealD = 6.5;
            } else if (locallyDominant && u.hp > u.maxHp * 0.5) {
              idealD = 7.0;
            }
            if (u.hp < u.maxHp * 0.35 && myCount > 4) {
              idealD = Math.max(idealD, maxR - 0.3);
            }

            const lineBlocked = !isShotClear(u.x, u.y, nearEnemy.x, nearEnemy.y, 'shell', false, TCFG, false);
            const radial = (lineBlocked && !locallyOutnumbered) ? 1.5 : (d - idealD) * 0.95;

            let terrX = 0, terrY = 0;
            if (u.terrain === 4 || (u.terrain === 0 && Math.abs(d - idealD) < 2.4)) {
              for (let oy = -2; oy <= 2; oy += 2) {
                for (let ox = -2; ox <= 2; ox += 2) {
                  const tt = getTileTerrain(u.x + ox, u.y + oy);
                  if (tt === 5 || tt === 3) { terrX += ox * 0.38; terrY += oy * 0.38; }
                  else if (u.terrain === 4 && tt !== 4 && tt !== 1) { terrX += ox * 0.5; terrY += oy * 0.5; }
                }
              }
            }

            const strafeAmp = lineBlocked ? 2.25 : 1.65;
            moveX = rx * radial + (-ry * meta.strafeDir) * strafeAmp + terrX + sepX * 1.25;
            moveY = ry * radial + (rx * meta.strafeDir) * strafeAmp + terrY + sepY * 1.25;
          } else if (meta.targetAnchor === 10 && hqDistFrom(u) <= maxR + baseRadius - 1.0) {
            const dEHQ = hqDistFrom(u) || 1;
            const rx = (enemyHQ.x - u.x) / dEHQ, ry = (enemyHQ.y - u.y) / dEHQ;
            const idealSiege = maxR + baseRadius - 2.0;
            moveX = rx * ((dEHQ - idealSiege) * 0.7) + (-ry * meta.strafeDir) * 1.45 + sepX * 1.3;
            moveY = ry * ((dEHQ - idealSiege) * 0.7) + (rx * meta.strafeDir) * 1.45 + sepY * 1.3;
          } else {
            let speedScale = 2.6;
            if (
              meta.role === 'army' &&
              leadHeavy &&
              tick > 95 &&
              dGoal < 36 &&
              nodeEnemyCost[meta.targetAnchor] > 0 &&
              !meta.contestHolder
            ) {
              if (leadHeavyDist - fv.distCost > 90) {
                speedScale = 0.35;
              }
            }
            if (!goalAnchor.isHQ && dGoal < 4.5 && !isFullyOurs(meta.targetAnchor)) {
              const rx = (goalAnchor.x - u.x) / (dGoal || 1), ry = (goalAnchor.y - u.y) / (dGoal || 1);
              moveX = rx * ((dGoal - 2.4) * 0.55) + (-ry * meta.strafeDir) * 1.45 + sepX;
              moveY = ry * ((dGoal - 2.4) * 0.55) + (rx * meta.strafeDir) * 1.45 + sepY;
            } else {
              moveX = fv.dx * speedScale + sepX * 0.9;
              moveY = fv.dy * speedScale + sepY * 0.9;
            }
          }
        }
      }

      // 9D. 防卡死与地形平滑偏转
      if (meta.stuck >= 4 && !dodged) {
        const angle = ((idx * 1.7 + tick * 0.35) % 6.283) + (mem.isRed ? 0 : Math.PI);
        moveX = moveX * 0.3 + Math.cos(angle) * 2.5;
        moveY = moveY * 0.3 + Math.sin(angle) * 2.5;
      }

      const ml = Math.hypot(moveX, moveY);
      let moveCmd = undefined;
      if (ml > 0.04 && Number.isFinite(moveX) && Number.isFinite(moveY)) {
        let ndx = moveX / ml, ndy = moveY / ml;
        const look = Math.min(1.6, cfg.speed * 1.25);
        if (!isPassable(u.x + ndx * look, u.y + ndy * look)) {
          const angles = meta.strafeDir > 0 ? [0.75, -0.75, 1.4, -1.4] : [-0.75, 0.75, -1.4, 1.4];
          for (const a of angles) {
            const ca = Math.cos(a), sa = Math.sin(a);
            const rx = ndx * ca - ndy * sa;
            const ry = ndx * sa + ndy * ca;
            if (isPassable(u.x + rx * look, u.y + ry * look)) {
              ndx = rx; ndy = ry;
              break;
            }
          }
        }
        const stepMag = Math.min(4.0, Math.max(0.25, ml));
        const fx = +(ndx * stepMag).toFixed(4);
        const fy = +(ndy * stepMag).toFixed(4);
        if (Number.isFinite(fx) && Number.isFinite(fy) && (fx !== 0 || fy !== 0)) {
          moveCmd = { dx: fx, dy: fy };
        }
      }

      const fireCmd = fireMap.get(u.id);
      if (moveCmd || fireCmd) {
        const act = { unitId: u.id };
        if (moveCmd) act.move = moveCmd;
        if (fireCmd) act.fire = fireCmd;
        actions.push(act);
      }
    }

    const logs = tick % 250 === 0
      ? [`T${tick} U:${myCount}(L${nLight}/M${nMed}/H${nHeavy}) N:${myOwnedNodes} Inc:${myIncome}/s Goal:${mem.anchors[mainTargetIdx].key}`]
      : [];

    return { spawns, actions, logs };
  } catch (_err) {
    return {};
  }
}
