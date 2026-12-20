import { SCRIPT_TEMPLATE } from '@tankscript/engine'

/**
 * Self-contained interface document handed to external AIs (GPT / Claude / DeepSeek / Gemini …). It mirrors the
 * real engine: packages/engine/src/{types,commandSchema,fog,map,ballistics,engine}.ts and apps/web/src/scriptWorker.ts.
 * The trailing skeleton is SCRIPT_TEMPLATE, which the engine test-suite runs through the sandbox compile path and
 * sanitizeScriptCommands for a full match.
 */
export const SCRIPT_PROMPT = `# TANKScript Arena · AI 战术脚本接口文档（自包含版）

> 项目开源仓库（供查阅引擎源码与本地测试参考）：https://github.com/chenlz22550/TANKScript-Arena

你是 TANKScript Arena 的资深脚本工程师。请根据本文档（及上述仓库中的引擎实现）编写可以直接运行的 JavaScript 战术脚本；若当前环境可访问本项目仓库（或直接克隆上述 GitHub 仓库），**允许使用项目引擎代码进行本地测试与性能验证**，但**严禁阅读或参考任何内置脚本与排行榜脚本**。

## 0. 输出要求与测试纪律（必须遵守）
- **允许使用项目代码做测试**：若当前环境可访问本项目代码或上述 GitHub 仓库（https://github.com/chenlz22550/TANKScript-Arena ），允许查阅并直接调用项目中的引擎模块（如 \`packages/engine/src/{types,commandSchema,fog,map,ballistics,engine}.ts\`、\`ArenaEngine\`、\`createInitialState\`、\`sanitizeScriptCommands\` 等）在本地运行无头模拟对战、验证语法与 Schema 校验、压测单 tick 耗时（确保 \`< 25ms\`），并可基于测试结果迭代优化；测试产生的临时文件请勿污染项目源码。
- **严禁参考内置脚本（核心红线）**：禁止读取、搜索、借鉴或复用项目中任何内置 AI 脚本、官方阶梯脚本或排行榜选手脚本的源码（包括但不限于 \`packages/engine/src/scripts.ts\`、\`packages/shared/src/featuredModelScripts.ts\`、\`packages/shared/src/seedScripts.ts\`、\`apps/worker/dist/seed.sql\`、\`arena-lab/\` 以及工作区中其他已保存的战术脚本文件）。只允许将引擎用于运行测试，所有战术思路与代码必须严格基于本文档独立原创实现。
- **必须在源码最顶部前四行声明你当前使用的真实模型名称、思考强度、脚本生成日期和本脚本名称**（系统会自动解析并在工作台、战场 HUD 与排行榜中展示；请填真实信息，不要保留尖括号占位符或示例字样）：
  \`\`\`js
  // @model <你当前使用的真实模型名称，例如 GPT-5 / Claude 3.7 Sonnet / DeepSeek-R1 / Grok-3 / Gemini 2.5 Pro>
  // @effort <当前思考强度，例如 low / medium / high / xhigh / none / 默认>
  // @date <脚本生成日期，格式 YYYY-MM-DD，例如 2026-12-20>
  // @script <本战术脚本名称，例如 沙漠闪电战>
  \`\`\`
- 最终回复只输出纯 JavaScript 源码（放在一个 \`\`\`js 代码块里），不要输出代码以外的解释或测试报告。
- 禁止 import / export / require / DOM / window / document；不要使用 async、Promise 等待或任何异步回调。
- 必须定义 function onTick(state) { ... } 或 self.onTick = (state) => { ... }。
- onTick 每个 tick 同步返回一个 ScriptCommands 对象（或 undefined / null 表示本 tick 不下指令）。

## 1. 运行环境（Web Worker 沙箱）
- 脚本在常驻 Web Worker 中只初始化一次：顶层代码只执行一次，之后每个 tick 调用一次 onTick(state)。
- 跨 tick 的记忆（地图、目标分配、单位角色等）请放在顶层闭包变量里，例如 const mem = { ... }。
- 每 tick = 0.1 秒（10 tick/秒），对局最长 3000 tick（5 分钟）。
- 性能红线：单次 onTick 必须 < 25ms。超过 25ms 记一次超时（宿主 25ms 未收到结果时该 tick 指令作废）；连续 15 次或累计 80 次超时直接判负（timeout）。
- 被沙箱拦截的 API（调用即抛错）：fetch、XMLHttpRequest、WebSocket、WebTransport、EventSource、importScripts、
  setTimeout、setInterval、clearTimeout、clearInterval、requestAnimationFrame、postMessage、close、addEventListener、
  navigator、location、indexedDB、caches、Worker、SharedWorker、BroadcastChannel、MessageChannel、FileReader、Request、Response。
  self / globalThis 指向一个空的沙箱对象。可以正常使用 Math、JSON、Array、Map、Set 等纯计算能力。
- onTick 抛出任何异常 = 脚本错误，立即判负（script-error）。

## 2. 返回值 ScriptCommands（严格 Schema 校验）
type ScriptCommands = {
  spawns?: Array<{ nodeId: string; unitType: 'light' | 'medium' | 'heavy' }>;   // 最多 64 条
  actions?: Array<{
    unitId: string;                                  // 己方存活单位 id
    move?: { dx: number; dy: number };               // 方向 / 相对位移向量，不是目标坐标！
    fire?: { targetId: string; highArc?: boolean }   // 目标：可见敌方单位 id，或敌方 HQ id
        | { x: number; y: number; highArc?: boolean }; // 或对地坐标开火
  }>;                                                // 最多 600 条
  logs?: string[];                                   // 最多 20 条，每条截断到 300 字符（引擎每 tick 只记前 5 条）
};
校验规则（任意一条不满足 = script-error 判负）：
- 返回值必须是普通对象 {}（不能是数组、类实例）；spawns / actions / logs 若出现必须是数组且不超过上限。
- spawns[i] 必须是对象：nodeId 为 1~80 字符字符串；unitType 只能是 'light' | 'medium' | 'heavy'。
- actions[i] 必须是对象：unitId 为 1~80 字符字符串；move 若出现必须是 { dx, dy } 且两者都是有限数字（不能 NaN / Infinity）。
- fire 若出现必须是对象，且要么有 targetId（1~80 字符字符串），要么同时有有限数字 x、y；都没有会报错。
- fire.highArc 若出现必须是布尔值；logs 元素必须是字符串（数字 / 布尔会被转成字符串，对象会报错）。
- move / fire / highArc 的值为 undefined 或 null 视为“未设置”，是合法的。
执行语义：
- 每个单位每 tick 只有第一条 action 生效，重复的会被忽略；不属于你或已阵亡的 unitId 会被忽略（不会报错）。
- move：单位按 { dx, dy } 方向移动 min(向量长度, 速度 × 地形移速倍率) 格，所以传短向量可以精确停车。
  引擎会自动沿墙滑行、绕开小障碍，但不会替你做长距离寻路；被其他坦克挡住会缩短步长或停下。
- fire：攻击冷却 attackCooldown 为 0 时才会开火。目标不在射程内、低于最小射程、或 targetId 是看不见的单位时，本次开火被静默忽略（不进入冷却）。
- 开火射向敌方 HQ 时可多算 HQ 半径 2.4 的射程（即距离 ≤ maxRange + 地形射程加成 + 2.4）。HQ 不需要可见也能射击。

## 3. ScriptState（onTick 的入参，全部只读，字段与引擎完全一致）
type Terrain = 0 | 1 | 2 | 3 | 4 | 5;   // 0 平地 1 山体 2 公路 3 林地 4 泥沼 5 高地
type UnitType = 'light' | 'medium' | 'heavy';
interface ScriptState {
  tick: number;                 // 当前 tick，从 0 开始
  maxTicks: number;             // 3000
  team: 'red' | 'blue';
  mapSize: number;              // 150（坐标 0..150，格子 0..149；位置是连续浮点数）
  resources: number;            // 当前资源（浮点数）
  unitCap: number;              // 120，己方存活坦克上限
  phase: 'opening' | 'battle' | 'pressure' | 'overtime';
  constants: {
    units: Record<UnitType, UnitConfig>;
    matchups: Record<UnitType, Record<UnitType, number>>;  // 克制倍率 matchups[攻击方][受击方]
    hqDamageMultiplier: Record<UnitType, number>;          // 对敌方 HQ 伤害倍率（light 0.45 / medium 1.0 / heavy 1.2）
    captureWeight: Record<UnitType, number>;               // 占点权重（light 0.75 / medium 2 / heavy 2）
    terrains: Record<Terrain, TerrainConfig>;
    strategic: { chargeThreshold: 300; baseIncomePerSec: 8 };
    ballistics: { muzzleHeight: 0.65; unitTopHeight: 1.05; baseRadius: 2.4; shellHighArcSpeed: 1.1; missileLockTicks: 2 };
  };
  myBase: { id: string; x: number; y: number; hp: number; maxHp: number; spawnCooldown: number };  // id 为 'red-hq' 或 'blue-hq'
  enemyBase: { id: string; x: number; y: number; hp: number; maxHp: number } | null;            // 看不见时为 null！
  myUnits: Array<{
    id: string; type: UnitType; x: number; y: number; hp: number; maxHp: number;
    attackCooldown: number;     // 剩余冷却 tick，0 才能开火
    facing: number;             // 车体朝向（弧度，atan2(dy, dx)）
    turretAngle: number;        // 炮塔朝向（弧度）
    moving: boolean;            // 上一 tick 是否真的移动了
    terrain: Terrain;           // 脚下地形
    vx: number; vy: number;     // 上一 tick 的实际位移（格/tick）
  }>;
  visibleEnemies: Array<{       // 只包含当前可见的敌方单位（不含 attackCooldown / moving）
    id: string; type: UnitType; x: number; y: number; hp: number; maxHp: number;
    facing: number; turretAngle: number; terrain: Terrain; vx: number; vy: number;   // vx/vy 可用于提前量预判
  }>;
  visibleResourceNodes: Array<{ // 只包含当前可见的节点
    id: string; x: number; y: number;
    owner: 'red' | 'blue' | 'neutral';
    captureProgress: number;    // -100..100：+100 = 红方完全占领，-100 = 蓝方完全占领
    incomePerSec: number; spawnCooldown: number;
    kind: 'safe' | 'expansion' | 'flank' | 'front' | 'core';
    strategicValue: number;     // safe 0 / expansion 1 / flank 2 / front 2 / core 4
    canSpawn: boolean;          // 己方占领 && 冷却为 0 && 10 格内没有敌军 → 本 tick 可在此出兵
  }>;
  newlyExploredTiles: Array<[number, number, Terrain]>;  // 本 tick 新探索到的格子，三元组 [x, y, terrain]（只给一次，请自己存起来）
  strategicCharge: number;      // 己方战略打击充能（到 300 自动发射）
  recentAttacks: AttackEvent[]; // 最近 10 tick 内己方的、或起点 / 终点在己方视野内的攻击事件
  visibleProjectiles: Array<{   // 可见的“敌方”来袭高抛炮弹（highArc）/ 导弹（平射直瞄炮弹不提前暴露落点）
    id: string; weapon: 'shell' | 'missile';
    x: number; y: number; z: number;      // 当前三维位置
    fromX: number; fromY: number;         // 发射点
    toX: number; toY: number;             // 目标落点（导弹锁定前会追踪修正）
    locked: boolean;                      // true = 落点已固定（高抛炮弹始终 true；导弹在最后 2 tick 锁定）
    remainingTicks: number;               // 距落地还剩多少 tick
    hitRadius: number; splashRadius: number;
  }>;
}
interface UnitConfig { cost; maxHp; speed; vision; minRange; maxRange; attack; attackCooldown; ballistic: 'direct' | 'arc';
  weapon: 'laser' | 'shell' | 'missile'; splashRadius; splashRatio; radius; projectileSpeed; hitRadius }
interface TerrainConfig { id; name; label; passable; blocksDirectFire; speedMultiplier; damageTakenMultiplier; stealthFactor;
  visionBonus; rangeBonus; attackMultiplier; elevation; coverHeight }
interface AttackEvent { id; tick; attackerId; team; unitType; weapon; fromX; fromY; toX; toY; targetId?; damage; killed;
  travelTicks; strategic?; fromZ?; toZ?; blocked?: boolean /* 被掩体挡住 */; missed?: boolean /* 落空被躲开 */ }

## 4. 地图与经济
- 地图 150×150，严格中心对称。红方 HQ (12, 138)（左下），蓝方 HQ (138, 12)（右上）；HQ 为 3600 HP 的刚体，碰撞半径 2.4，坦克无法穿过。
  敌方 HQ 坐标永远等于 (150 - myBase.x, 150 - myBase.y)，id 为另一方的 'red-hq' / 'blue-hq'。
- 9 个资源点（红方视角，蓝方为中心对称位置）：
  node-red-safe (28,120) 16/s 开局属于红方 · node-red-lower (60,132) 20/s · node-red-upper (32,34) 26/s ·
  node-red-front (58,92) 30/s · node-core (75,75) 46/s（中立）· node-blue-front (92,58) 30/s · node-blue-lower (118,116) 26/s ·
  node-blue-upper (90,18) 20/s · node-blue-safe (122,30) 16/s 开局属于蓝方。半场 4 点合计 100/s。
- 收入：每秒 8（HQ 基础）+ 已占节点 incomePerSec 之和，按 tick 均摊。初始资源 250。
- 主干装甲公路：HQ → safe → front → core → 对方 front → 对方 safe → 对方 HQ（沿 x + y = 150 对角线），中央核心外围有 4 段弧形岩石掩体，
  公路以十字形穿过；核心两侧是蜿蜒的泥沼河谷（公路桥直跨）；两翼为“高地炮阵 + 松林伏击带”，背靠断续山脊；外圈公路连接各翼节点。
- 出兵：spawns 的 nodeId 用 myBase.id 或己方节点 id。HQ 出兵冷却 8 tick，野外节点出兵冷却 20 tick；野外节点 10 格内有敌军时无法出兵（HQ 不受限）。
  资源不足、到达 120 上限、冷却未好、出生点周围被坦克占满时本次出兵被取消且不扣费。开局双方各有 2 light + 1 medium。
- 占点：节点 5 格内只有一方坦克时推进占领，占点权重 light = 0.75、medium = 2、heavy = 2，速率 = min(3.5, 0.5 + 总权重 × 0.5) / tick；双方都在则停滞。
  中立节点进度到 ±50 即易主并直接置为 ±100；敌方节点需先把进度推回 0（变中立）再继续推进。

## 5. 地形（state.constants.terrains）
| id | 地形 | elevation 地面高度 | coverHeight 掩体顶高 | 移速 | 受伤倍率 | 隐蔽 | 其他 |
| 0 | 平地 plain | 0 | 0 | ×1 | ×1 | 1 | — |
| 1 | 山体 mountain | 2.4 | 2.4 | 不可通行 | — | — | 挡激光与平射炮弹 |
| 2 | 公路 road | 0.14 | 0 | ×1.35 | ×1 | 1 | — |
| 3 | 林地 forest | 0.04 | 0 | ×0.8 | ×0.7 | 0.7 | 敌方发现半径 ×0.7 |
| 4 | 泥沼 swamp | -0.14 | 0 | ×0.5 | ×1.15 | 1 | — |
| 5 | 高地 highland | 0.9 | 0.9 | ×0.95 | ×1 | 1 | 视野 +4、射程 +2、攻击 ×1.15 |
地图边缘之外视为山体。坐标 (x, y) 所在格子 = (Math.floor(x), Math.floor(y))，格子索引 y * 150 + x。

## 6. 兵种（state.constants.units）
| 兵种 | 造价 | HP | 速度(格/tick) | 视野 | 射程 | 武器 | 伤害 | 冷却 | 碰撞半径 | 对 HQ 伤害倍率 |
| light | 60 | 75 | 1.38 | 22 | 0~8 | 激光：瞬发命中，无法躲避 | 9 | 6 | 0.75 | ×0.45 |
| medium | 100 | 220 | 1.05 | 14 | 0~11 | 炮弹：2.6 格/tick 真实飞行，命中半径 0.55 + 目标半径 | 36 | 8 | 0.92 | ×1.0 |
| heavy | 160 | 230 | 0.75 | 10 | 4~20 | 导弹：2.4 格/tick 高抛越山，溅射 2.2 格 × 45% | 78 | 18 | 1.1 | ×1.2 |
- 克制：light→medium ×0.55、light→heavy ×1.6；medium→light ×1.75、medium→heavy ×0.7；heavy→light ×0.7、heavy→medium ×1.6；同类 ×1。
- 单次对单位伤害 = attack × 射手脚下地形 attackMultiplier × matchups[攻][受] × 目标脚下地形 damageTakenMultiplier（四舍五入，至少 1）；对 HQ 伤害 = attack × attackMultiplier × hqDamageMultiplier[攻]（四舍五入，至少 1）。
- 视野：单位视野（高地 +4）、HQ 20、己方节点 14；位于林地的敌人只有在 0.7 倍发现半径内才可见。看不见的单位不能用 targetId 攻击。

## 7. 物理与弹道（3D 掩体模型）
- 坦克是刚体：任意两车中心距离永远 ≥ 半径之和，也不会进入 HQ；挤成一团时会被推开。
- 炮口高度 = 地面 elevation + 0.65，车顶 = elevation + 1.05。弹道（激光直线 / 炮弹与导弹抛物线）在任何位置低于所经格子的
  coverHeight 就会被掩体挡住（blocked，0 伤害）。紧贴山体背面的坦克不会被“提前命中”；导弹溅射需要从爆点到目标中心的视线不被山挡住。
- 激光：瞬发，射线被山挡住就无效；站上高地可以越过低矮遮挡。
- 炮弹：飞行时间 = ceil(距离 / 2.6) tick；落点固定（locked）。平射直瞄炮弹不会出现在 visibleProjectiles 中；平射弧高最多 1.2 格（从平地平射永远翻不过 2.4 的山），
  站在高地上平射会更高；fire 加 highArc: true 为高抛（速度降为 1.1，弧高 max(3.2, 距离 × 0.5)，会暴露在 visibleProjectiles 中），可越过山体，
  但山体正后方紧贴的目标仍打不到。移动中的目标仍可通过走位闪避部分炮弹：请用 vx / vy 做提前量，或对地 { x, y } 预判开火。
- 导弹：飞行时间 = ceil(距离 / 2.4) tick，高抛越山；锁定前会追踪目标修正落点，最后 2 tick 锁定落点。
  直接命中 78 伤害，2.2 格内其他目标受 45% 溅射。轻坦反应及时仍有机会逃离溅射；中坦和重坦难以完全躲开，需注意分散站位或用轻坦切后排。
- 躲弹方法：读取 visibleProjectiles（含来袭导弹与高抛炮弹），若 locked 且落点 (toX, toY) 到自己的距离 < splashRadius + hitRadius + 自身半径，
  立刻朝远离落点（或垂直于弹道）的方向全速移动。

## 8. 阶段、战略打击与胜负
- 阶段：opening（前 8%，tick < 240）→ battle → pressure（≥ 60%，tick ≥ 1800）→ overtime（≥ 85%，tick ≥ 2550）。
- 战略打击：控制值 = 己方节点 strategicValue 之和。opening 不充能；battle / pressure 只有在控制值领先 ≥ 2 时才充能，
  每 tick 充能 = 领先值 × 阶段倍率（battle 0.5 / pressure 1）；overtime 每 tick = max(0, 领先值) × 1.6 + 1（双方都会充能）。
  充满 300 自动对敌方 HQ 发射一次，伤害 = 30 + 3 × 领先值（overtime 再 +20）。它只是破僵局手段，主力仍需坦克推进。
- 胜负：摧毁敌方 HQ 获胜；双方 HQ 同 tick 被毁时按下面的判定顺序比较。
  脚本报错（script-error）或超时（timeout）直接判负。
- 时间耗尽（time-limit）依次比较：战斗得分（对敌 HQ 造成的伤害 + 120 × 控制值 + 0.5 × 击毁敌军造价）→ 己方 HQ 剩余 HP →
  占领节点数 → 击毁造价 → 总伤害 → 存活部队造价；全部相同则判平局。

## 9. 编写建议
- 用 newlyExploredTiles 维护自己的地形表，配合 BFS / A* 做寻路（注意性能，可每隔几 tick 重算或缓存路径）。
- 把单位分组：抢点小队（light 快速占 safe / expansion / flank）、主力（medium + heavy）沿主干公路推进、重炮躲在高地或山后打远程。
- 集火低血量与被克制目标；heavy 保持 ≥ 4 格最小射程；medium 用提前量或高抛；HQ 在射程内时优先输出 HQ。
- enemyBase 为 null 时也可以直接 fire { targetId: 敌方 HQ id }（只要距离足够）。
- 不要每 tick 对所有单位做 O(n²) 以上的重计算；保持 onTick 在几毫秒内完成。

## 10. 最小可运行骨架（可直接运行，已通过真实引擎 + Schema 校验，请在此基础上扩展）
\`\`\`js
${SCRIPT_TEMPLATE}
\`\`\`
`
