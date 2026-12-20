/**
 * Minimal runnable script skeleton appended to the AI prompt. It is exercised by the engine test-suite through the
 * same compile path as the Web Worker sandbox and `sanitizeScriptCommands`, so the prompt never ships a broken
 * example. Keep it short (≈30 lines), dependency-free and valid against the real ScriptState / ScriptCommands.
 */
export const SCRIPT_TEMPLATE = String.raw`// @model TANKScript-Template
// @effort medium
// @date 2026-12-20
// @script 沙漠基础战术骨架
// 顶层闭包变量：脚本只初始化一次，跨 tick 的记忆都放这里
const mem = { terrain: new Map() };
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const ORDER = ['light', 'medium', 'heavy', 'medium'];

function onTick(state) {
  for (const [x, y, t] of state.newlyExploredTiles) mem.terrain.set(x + ',' + y, t); // 记图：[x, y, terrain]
  const C = state.constants.units, B = state.constants.ballistics;
  const hq = state.enemyBase || { id: state.team === 'red' ? 'blue-hq' : 'red-hq', x: state.mapSize - state.myBase.x, y: state.mapSize - state.myBase.y };
  // 出兵：优先可出兵的己方节点，否则用 HQ（冷却为 0 时）
  const want = ORDER[state.tick % ORDER.length];
  const at = state.visibleResourceNodes.find((n) => n.canSpawn) || (state.myBase.spawnCooldown <= 0 ? state.myBase : null);
  const spawns = at && state.resources >= C[want].cost && state.myUnits.length < state.unitCap ? [{ nodeId: at.id, unitType: want }] : [];
  const free = state.visibleResourceNodes.filter((n) => n.owner !== state.team);
  const actions = state.myUnits.map((u) => {
    const cfg = C[u.type];
    let target = null, best = Infinity;
    for (const e of state.visibleEnemies) { const d = dist(u, e); if (d >= cfg.minRange && d <= cfg.maxRange && d < best) { best = d; target = e; } }
    const fire = target ? { targetId: target.id } : dist(u, hq) <= cfg.maxRange + B.baseRadius ? { targetId: hq.id } : undefined;
    // 躲弹：锁定的来袭投射物落点会覆盖自己时，朝远离落点方向全速移动
    const threat = state.visibleProjectiles.find((p) => p.locked && Math.hypot(p.toX - u.x, p.toY - u.y) < p.splashRadius + p.hitRadius + cfg.radius + 0.4);
    // move 是方向 / 相对位移向量（不是目标坐标）；长度 ≥ 速度时按满速前进
    const goal = state.myUnits.length >= 12 || !free.length ? hq : free.reduce((a, b) => (dist(u, a) <= dist(u, b) ? a : b));
    let move = { dx: goal.x - u.x, dy: goal.y - u.y };
    if (threat) move = { dx: u.x - threat.toX || 1, dy: u.y - threat.toY };
    else if (target && best < cfg.maxRange * 0.6) move = undefined; // 已在舒适射程内：原地输出
    return { unitId: u.id, move, fire };
  });
  return { spawns, actions, logs: state.tick % 200 === 0 ? ['units ' + state.myUnits.length] : [] };
}`;
