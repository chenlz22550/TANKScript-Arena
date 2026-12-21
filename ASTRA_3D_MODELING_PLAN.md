# TANKScript Arena — 3D 建模与视觉品质全面升级执行计划（交接给 Astra）

> **给 Astra 的任务指令（可直接全文复制发送）**：
>
> 你正在接手开源项目 **TANKScript Arena** 的 3D 战场建模与渲染品质全面升级任务。本项目是一个基于 **React + TypeScript + Three.js (`^0.187.0`)** 的程序化坦克对战竞技场，采用**纯 Three.js 程序化建模（零外部 `.glb`/`.gltf` 模型文件）**。
>
> 请你充分发挥你的 3D 硬表面建模、比例剪影设计、程序化 PBR 纹理生成与 Three.js 渲染优化能力，严格按照下方技术规格书与分阶段路线，**重构并大幅升级全套实战 3D 模型、程序化 PBR 材质、轻量光照/IBL、机械动态反馈及 `?preview=models` 模型检视台**。
>
> 在动手前请先通读现有核心文件：`apps/web/src/tankModels3D.ts`、`apps/web/src/terrainArt3D.ts`、`apps/web/src/battleScene3D.ts`、`apps/web/src/TitanShowcase.tsx`、`apps/web/src/main.tsx` 及 `packages/engine/src/types.ts`。执行时请按 Phase 1 → Phase 6 循序推进，每完成一个阶段运行类型检查与构建验证，最终通过 `?preview=models` 进行多角度与实战俯视角的视觉自检。

---

## 一、项目目标与核心设计共识

### 1.1 优化覆盖范围（全套实战 3D 资产）
1. **三类实战坦克**：轻坦（`light`）、中坦（`medium`）、重坦（`heavy`）的红蓝阵营版本。
2. **战场建筑**：红蓝双方基地总部（`HQ`）及其完整/受损/摧毁分层表现；资源节点（普通采集站 + 中心 `core` 能量反应堆）。
3. **地形与环境道具**：岩石山脊与坡脚碎石、林地松树、高地挡土墙、装甲公路桥梁护栏与桥墩、沼泽岸边细节、沙袋掩体与战区微缩装饰道具。
4. **材质、光照与动态反馈**：高精程序化 PBR 纹理（`map` / `bumpMap` / `roughnessMap`）、程序化沙漠暮色 IBL 环境反射（`PMREMGenerator`）、单位底盘接触阴影圆盘、独立炮管后坐、炮口闪光、传感器微转与低血量冒烟。
5. **专属视觉验收工具**：新增 `?preview=models` 实战模型检视台（含交互转盘 + 静态多宫格快照模式）。

> **不在本次范围**：不修改 `packages/engine` 的任何游戏逻辑/物理数值；不引入外部 `.glb`/`.gltf` 或图片模型资产；不引入重型后期处理管线（如 `EffectComposer` / `UnrealBloomPass`）；**保持现有 `createTitanModel` / `animateTitanModel` / `?preview=titan` 完全兼容可用**。

### 1.2 美术风格与视觉识别原则
- **风格定位**：**硬核近未来军武微缩沙盘风**（延续现有暖暮沙漠战区色调）。
- **微缩精致感**：告别当前简单 `BoxGeometry` + `CylinderGeometry` 的火柴盒拼装，充分运用 `ExtrudeGeometry`（带斜切倒角 bevel）、`LatheGeometry`（炮管/制退器/雷达罩）、自定义斜角梯形/楔形 `BufferGeometry`、装甲接缝、铆钉、散热百叶、负重轮细节、储物篮与战术标识涂装。
- **红蓝同模、高对比识别**：红蓝双方共享同等精度的兵种造型，保证战局信息 100% 清晰；同时通过**高饱和阵营识别带（条纹/装甲标记）、阵营色迷彩与克制的战术微光灯**，确保在实战俯视角（镜头距离 `23 ~ 120` 单位）下红蓝阵营与轻/中/重兵种都能一眼分辨。
- **双视角可读性**：模型必须同时通过两个视角考验：
  - **近景特写（`?preview=models` 距离 3~6 单位）**：结构有机械逻辑，装甲斜面、悬架、炮盾、散热口、管线经得起审视，无穿模/悬空。
  - **实战斜俯视 & 顶视图（`battleScene3D.ts` 距离 23~120 单位）**：体块轮廓（Silhouette）干净利落，轻/中/重坦克的长度、宽度、炮塔形态、武器特征差异明显，不因过碎的高频噪点显得脏乱。

---

## 二、代码库硬约束与必须避开的架构雷区

### 2.1 坐标系、尺寸与引擎常量（绝对红线）
来自 `packages/engine/src/types.ts` 与 `packages/engine/src/ballistics.ts`：
- **局部坐标系**：模型朝前方向为 **`-Z`**，向上为 **`+Y`**，地面为 **`Y = 0`**（模型最低点严格贴合 `Y = 0`，不得悬空或下沉）。
- **朝向约定**：`battleScene3D.ts` 中通过 `model.rotation.y = -(facing + Math.PI / 2)` 控制车体朝向，通过 `turret.rotation.y = -(turretAngle - facing)` 控制炮塔相对旋转。
- **碰撞半径与视觉边界（不可超过碰撞体积）**：
  - `light`：`UNIT_CONFIGS.light.radius = 0.75`（武器：`laser`，高速侦察）
  - `medium`：`UNIT_CONFIGS.medium.radius = 0.92`（武器：`shell`，主力中坦）
  - `heavy`：`UNIT_CONFIGS.heavy.radius = 1.10`（武器：`missile`，远程火箭/导弹车）
  - `HQ`：`BASE_COLLISION_RADIUS = 2.4`
  - 所有坦克与 HQ 仍须经过 `fitFootprint` 缩放，保证视觉包络不超过碰撞半径，且必须准确写入 `group.userData.modelScale` 与 `group.userData.footprintRadius`（`battleScene3D.ts` 的血条 Sprite 依赖 `modelScale` 做逆缩放！）。
- **地形高度基准（`TERRAIN_CONFIGS.elevation`）**：
  - `plain (0)`: `0` | `mountain (1)`: `2.4` | `road (2)`: `0.14` | `forest (3)`: `0.04` | `swamp (4)`: `-0.14` | `highland (5)`: `0.9`
  - 地形装饰物不得大幅突出到可通行平地/公路上方造成碰撞误判（山体边缘岩石突出不超过 `0.22` 格）。

### 2.2 必须保留的公共导出与 `userData` 协议
保留 `apps/web/src/tankModels3D.ts` 作为兼容门面（re-export），确保 `battleScene3D.ts` 与 `TitanShowcase.tsx` 的以下导入均正常工作：
- 导出类型：`TankTeam`, `TankModelType`, `UnitModelType`, `NodeKind`, `TitanRig`
- 导出常量：`TITAN_DEFAULT_RADIUS`
- 导出函数：`createTankModel`, `createTitanModel`, `animateTitanModel`, `createHeadquartersModel`, `createResourceNodeModel`, `footprintRadius`, `disposeModelTextures`（建议新增 `disposeModelAssets()` 统一释放缓存池，并让 `disposeModelTextures()` 委托或兼容调用）。
- `group.userData` 约定：
  - 坦克：`turret`（且子对象 `name = 'turret'`）、`recoilGroup`（独立后坐组件，如炮管/发射箱）、`muzzlePoints`（局部空间炮口坐标数组，用于炮口闪光）、`radar`（可选，轻坦/重坦微转传感器）、`type`、`team`、`accentColor`、`collisionRadius`、`modelScale`、`footprintRadius`。
  - HQ：`team`、`radar`、`radar2`、`lamps`、`lampMat`（注意：必须是每座 HQ 独立材质，防止双基地互相干扰）、`intactGroup` / `wreckGroup`（或分层毁伤句柄）。
  - 资源点：`owner`、`progress`、`ring`、`core`、`halo`（`core` 类型）、`kind`。

### 2.3 致命雷区预警（极重要！）
1. **共享几何体/材质与 `disposeObject` 的冲突**：
   - 现有 `battleScene3D.ts` 的 `disposeObject(object)` 会遍历释放每个 `Mesh` 的 `geometry` 和 `material`。
   - **实行几何体与材质缓存共享后，必须为共享资源打标**（例如 `geometry.userData.shared = true`、`material.userData.shared = true`），并修改 `disposeObject`：**跳过标记为 `shared` 的几何体与材质**，仅释放非共享实例资源；在 `BattleScene3D.dispose()` 结束时统一调用 `disposeModelAssets()` 释放共享池。否则第一辆坦克阵亡时，全场同类坦克都会瞬间消失或触发 WebGL 错误！
2. **HQ 摧毁时的材质原地修改问题**：
   - 现有 `destroyHeadquarters` 直接遍历 `mat.color.multiplyScalar(0.28)` 修改材质颜色。若 HQ 使用共享材质，会导致另一方未毁的 HQ 以及资源点一并变黑！
   - 解决方案：HQ 的可毁伤部件使用**独立克隆材质**或专门的**毁伤态材质池 + 切换 `intact/wreck` 子结构**，绝对禁止 mutate 共享材质。
3. **`mergeGeometries` 的属性一致性要求**：
   - 使用 `three/examples/jsm/utils/BufferGeometryUtils.js` 的 `mergeGeometries` 合并静态部件前，必须确保所有待合并几何体统一为 `toNonIndexed()`（或统一具备 index），且均拥有完全一致的顶点属性（`position`、`normal`、`uv`），否则合并会返回 `null` 或静默失败。建议封装统一的 `safeMergeGeometries(list)` 工具函数并做运行时校验。

---

## 三、推荐模块架构与性能预算

### 3.1 目录拆分规划
将 `apps/web/src/tankModels3D.ts` 重构为清晰的子模块（位于 `apps/web/src/models/`），由 `tankModels3D.ts` 统一对外兼容导出：

```text
apps/web/src/
├── models/
│   ├── constants.ts        # 阵营色板、材质参数、单位比例常数、种子随机数工具
│   ├── textures.ts         # 程序化 PBR CanvasTexture 生成与缓存（albedo / bump / roughness / track / concrete / hazard / shadow）
│   ├── materials.ts        # 共享 PBR 材质库 + IBL 程序化沙漠天穹环境贴图生成器 + 统一 dispose
│   ├── geometry.ts         # 几何构造辅助（Extrude 斜面装甲、Lathe 炮管、safeMergeGeometries、共享几何缓存池）
│   ├── tanks.ts            # 轻坦 / 中坦 / 重坦精细程序化建模（按材质合并静态零件 + 独立可动子组）
│   ├── structures.ts       # HQ 基地（含分层毁伤结构） + 普通资源站 + 核心反应堆
│   ├── titan.ts            # 从原 tankModels3D.ts 迁出的泰坦机甲（保持原功能完整，顺便复用共享材质工具）
│   └── index.ts            # 汇总导出与 disposeModelAssets()
├── tankModels3D.ts         # 兼容出口（re-export ./models）
├── terrainArt3D.ts         # 战场地形网格 + 升级后的岩石/松树/石墙/桥梁/沙袋/微缩战区道具
├── battleScene3D.ts        # IBL 环境贴图接入、安全 dispose、独立炮管后坐、炮口闪光、低血冒烟、HQ 分层毁伤
├── ModelsShowcase.tsx      # 新增：?preview=models 全套实战 3D 资产交互检视台 & 多宫格快照模式
└── main.tsx                # 接入 ?preview=models 懒加载路由（保留 ?preview=titan）
```

### 3.2 WebGL 性能硬指标（支持同屏 60~80 辆坦克稳定 60 FPS）
- **单辆坦克 Draw Calls**：**`<= 6`（含底盘接触阴影圆盘）**。
  - 实现方式：车体静态零件按材质桶分组合并（`camoHull`、`darkTrackMetal`、`gunmetalWheels`、`stripeAccent`），炮塔静态零件合并，独立可动件仅保留必要的 `recoilGroup`（1~2 mesh）、`radar`（可选 1 mesh）与底部 `contactShadow`（1 mesh）。
  - 同一 `(type, team)` 的几何体模板全局只生成一次并缓存，实例化新坦克时直接共享 `BufferGeometry` 与共享 `Material`（不 clone 几何体）。
- **单辆坦克三角面数预算**：
  - 轻坦：`1,200 ~ 2,200` tris
  - 中坦：`1,600 ~ 2,800` tris
  - 重坦：`1,800 ~ 3,200` tris
- **建筑与地形道具**：
  - HQ / 资源点静态部件同样按材质合并，单建筑 `<= 12` Draw Calls；
  - 地形道具（岩石、松树、挡土墙、沙袋、桥栏、新增战区小道具）全部使用 `THREE.InstancedMesh`。

---

## 四、各模块 3D 建模与视觉升级详规

### 4.1 程序化 PBR 材质与光照/IBL 系统（`models/textures.ts`, `models/materials.ts`, `battleScene3D.ts`）

#### A. 程序化 PBR 贴图套装（分辨率升级至 256×256 ~ 512×512）
1. **军用迷彩装甲贴图组（红/蓝各一套，512×512）**：
   - `map`：延续现有红（砖红/锈红/暗褐红）与蓝（钢蓝/灰蓝/深海蓝）哑光战地迷彩基调，叠加**装甲板拼接线、细微边缘掉漆磨损（edge wear）、微尘泛白与浅铆钉点阵**。
   - `bumpMap`：对应装甲板缝凹槽、检修盖板边框与凸起铆钉（`bumpScale: 0.018 ~ 0.028`）。
   - `roughnessMap`：装甲大面偏哑光（`0.65 ~ 0.82`），边缘磨损/金属露底处偏光滑（`0.35 ~ 0.48`），配合 `metalness: 0.42`。
2. **金属与履带贴图组（256×256）**：
   - **履带贴图（`map` + `bumpMap`）**：横向履带齿块（grouser）、销钉凹槽与泥沙积灰，让履带不再是纯黑方块。
   - **枪钢/机械件贴图（`roughnessMap` + `bumpMap`）**：细微拉丝金属与散热百叶格栅（用于发动机舱盖、炮盾、炮管）。
3. **建筑混凝土与警示贴图（512×512）**：
   - 预制混凝土块拼缝、雨水流痕、底部风沙侵蚀做旧、粗糙度变化。
   - 升级停机坪贴图（带防滑纹路、磨损黄圈、清晰 H 标识与方向刻度）与黑黄斜纹警示贴图。
4. **底盘柔和接触阴影贴图（128×128）**：
   - 中心深褐黑（`rgba(14,10,6,0.55)`）向外平滑羽化到完全透明的椭圆/圆形贴图，铺在每辆坦克与建筑底部（`y = 0.015`，`depthWrite: false`，`polygonOffset` 防 Z-fighting），瞬间消除微缩模型的“漂浮感”。

#### B. 轻量沙漠暮色 IBL 环境贴图（零外部 HDR 文件）
- 在 `models/materials.ts` 中提供 `createDesertEnvMap(renderer: THREE.WebGLRenderer): THREE.Texture`：
  - 利用 `THREE.PMREMGenerator` 渲染一个轻量程序化球壳场景（暖杏色低斜太阳高光斑、暖黄暮色天空梯度、深棕沙漠地面反射与微弱冷青天顶补光），生成标准环境贴图赋值给 `scene.environment`。
  - 适当调优 `battleScene3D.ts` 现有三点光强度与 `envMapIntensity`（装甲 `0.75`、枪钢/金属 `1.15`、地形 `0.35`），确保阴影清晰、金属有冷暖高光对比而不发灰发死，且不引入额外后处理开销。

---

### 4.2 三类实战坦克精细建模蓝图（`models/tanks.ts`）

> **设计铁律**：三类坦克的体块比例、炮塔位置与武器特征必须在顶视图中 0.2 秒区分。
> - **轻坦**：细长低矮、楔形车头、**双联细长激光管 + 旋转环形雷达**
> - **中坦**：敦实匀称、宽大楔形主战炮塔、**单根修长粗壮主炮（带抽烟器与炮口制退器）**
> - **重坦**：加长宽体装甲车盘、前置驾驶室、**后中置大型仰角 2×3 导弹发射箱 + 侧置高耸火控雷达桅杆**

#### 1. 轻坦 `light` — 高速激光侦察战车（碰撞半径 `0.75`）
- **整体姿态**：修长、低矮、前倾攻击姿态（类似现代轮/履带高速侦察车与激光突击车结合体）。
- **行走系统**：
  - 左右双履带单元：带真实倾斜的前后履带轮廓（用 `ExtrudeGeometry` 绘制梯形圆角履带外廓，而非纯立方体！），贴履带齿纹材质；
  - 每侧 4 对凹陷轮毂负重轮 + 前主动齿轮 + 后诱导轮 + 上部托带轮；
  - 镂空/分块式轻型侧裙甲（露出一半负重轮，强化机械感）。
- **车体（Hull）**：
  - 大倾角楔形首上/首下装甲（`ExtrudeGeometry` 侧面轮廓挤出），前部左右嵌装防护罩车灯（微弱暖白自发光）；
  - 尾部倾斜发动机散热百叶甲板 + 双侧后置消音排气管 + 车尾储物箱/拖车钩。
- **炮塔（`turret`，略微偏中后置）**：
  - 低矮流线型多面体炮塔，两侧贴高对比度**阵营斜切识别条纹**；
  - **独立后坐组（`recoilGroup`）**：双联并行高精度激光炮管（`LatheGeometry` 做出阶梯管身、中段冷却环翅片、前端扩口聚焦发射透镜，内嵌微弱阵营色光圈），附带炮盾与光电瞄准盒；
  - **可动雷达组（`radar`）**：炮塔顶部后偏位置安装精细光电/环形侦察雷达架（底座 + 支臂 + 开口环/双耳传感头），战斗中持续微幅匀速转动或左右扫描；
  - 细长斜置柔性通信天线 + 阵营指示微光灯。

#### 2. 中坦 `medium` — 现代主战坦克 MBT（碰撞半径 `0.92`）
- **整体姿态**：经典均衡的重装主战坦克比例（参考 Leopard 2A7 / M1A2 / T-90M 硬朗复合装甲美学）。
- **行走系统**：
  - 宽厚梯形履带包络，每侧 5 对双缘负重轮 + 主动/诱导轮；
  - 厚重分段式复合装甲侧裙（5 块独立斜切裙板，缝隙清晰可见，前段加厚护甲）。
- **车体（Hull）**：
  - 分层复合首上斜甲，首上加装两排错落有致的**爆炸反应装甲块（ERA）**；
  - 驾驶员潜望镜窗、前挡泥板、车灯护栏、牵引钢缆/挂钩细节；
  - 车尾大型动力舱散热格栅 + 双侧圆柱副油箱或尾储物盒 + 排烟口。
- **炮塔（`turret`，居中偏前）**：
  - 极具辨识度的**大倾角箭头楔形主战炮塔**（用 `ExtrudeGeometry` 勾勒前窄后宽多面体轮廓 + 带倒角顶甲）；
  - 炮塔两侧挂装侧装甲板、醒目**双道阵营识别带**与 2×3 倾斜**烟雾弹发射器**；
  - 炮塔尾部格栅式尾舱储物篮（bustle rack）；
  - 炮塔顶部：车长指挥塔舱盖 + 独立周视瞄准镜（CITV）+ 炮手主瞄准具护罩 + 双斜置通信天线 + 阵营战术灯；
  - **独立后坐组（`recoilGroup`）**：厚重内嵌炮盾 + `LatheGeometry` 精制长身管主炮（炮根护套 → 中段粗壮**抽烟装置/排烟器** → 热护套 → 前端带开槽轮廓的**炮口制退器**）。

#### 3. 重坦 `heavy` — 重型远程导弹/多管火箭发射车（碰撞半径 `1.10`）
- **整体姿态**：厚重敦实、加宽加长履带底盘（类似 TOS-1A / MLRS 重装甲化版本），在战场上极具威慑力。
- **行走系统**：
  - 超宽重型履带轮廓，每侧 6 对重型负重轮 + 加强型前后轮组；
  - 重型分段装甲侧裙 + 车尾双液压驻锄/稳固撑脚（发射车专属工业特征）。
- **车体（Hull）**：
  - **前置低矮装甲驾驶舱**（正面倾斜防弹观察缝带微弱暖琥珀内饰反光 + 车顶装甲百叶护板 + 重型保险杠与车灯）；
  - 中后部宽大回转炮座基盘，两侧外挂液压管路与黑黄警示条带。
- **炮塔/发射系统（`turret`，中后置）**：
  - 重型基座回转平台 + 两侧醒目**阵营涂装装甲侧板** + 黑黄危险警告纹；
  - **独立后坐组（`recoilGroup`）**：带仰角（约 `14° ~ 18°`）的厚重装甲**2×3 六联导弹发射模块**：
    - 外层带加强筋与斜切顶盖的装甲发射箱；
    - 6 个真实内凹的圆形发射井口，井口内隐约可见涂有橙/阵营色导引头的导弹弹头尖端；
    - 发射箱尾部带防焰偏转百叶/排气格栅；
  - **可动雷达组（`radar`）**：发射架一侧安装高耸的**火控相控阵扫描雷达桅杆**（桁架杆 + 倾斜矩形相控阵面板 + 顶部红/蓝警示灯），待机/战斗中缓慢摆扫，提供极强的高价值目标辨识度。

---

### 4.3 基地总部 HQ 与资源节点蓝图（`models/structures.ts`）

#### 1. 基地总部 HQ（`createHeadquartersModel`，碰撞半径 `2.4`）
- **基础防御层**：
  - 阶梯八角重型钢筋混凝土底座（带斜坡防爆护裙、阵营色装甲镶边带、四面装甲防爆闸门/坡道细节）；
  - 四角升级版重型防御碉堡（斜顶复合装甲 + 内凹防弹观察射击缝发光 + 顶部小型防空/观测探头）。
- **核心指挥堡垒**：
  - 多层收分式装甲指挥主塔（底层加固墙、中层外露冷却管束与散热百叶、高层环绕式深色防弹玻璃指挥窗带暖黄内光）；
  - 塔身显著位置布置红/蓝阵营涂装装甲盾牌与黑黄警示条；
  - 塔顶护栏围边、通信天线阵与四角警示闪灯（使用独立 `lampMat`）。
- **战术停机坪**：
  - 侧翼架高停机平台，精细 H 标识贴图、四周低矮导引边缘微光灯柱与支撑立柱。
- **双动态雷达系统**：
  - `radar`（主雷达）：顶部中枢旋转支架 + 大型带网格/加强筋的倾斜相控阵平板雷达；
  - `radar2`（副雷达）：侧角高架反旋抛物面碟形卫星天线（`LatheGeometry` 弧面碟体 + 三脚馈源支架）。
- **分层毁伤机制（不污染共享材质！）**：
  - HQ 内部材质（至少受毁伤影响的主体材质）从共享池克隆或单独实例化；
  - 预构建或按需切换**毁伤附加细节**：
    - `HP < 55%`（中度受损）：`battleScene3D.ts` 触发间歇黑烟，警示灯闪烁加快；
    - `HP <= 0`（彻底摧毁）：触发连环爆炸与冲击波后，主塔向一侧塌陷倾斜、主雷达折断歪斜、隐藏完好玻璃/灯光的自发光、切换为焦黑碳化材质并显露废墟碎块/持续黑烟与火星上升。

#### 2. 资源节点（`createResourceNodeModel`）
- **普通资源站（`safe` / `expansion` / `flank` / `front`）**：
  - 带斜边倒角的八角混凝土工业基座 + 地面刻度标线；
  - **真·工业钢构采矿/钻井塔**：四根倾斜主钢柱 + 多层斜交叉 X 型支撑梁 + 顶部检修平台、滑轮组与红/蓝状态信标；
  - **双工业储罐 + 管路连接**：两座带圆顶、爬梯纹、阵营识别箍带及连接主井架的弯头输油/能量管道；
  - 侧面机械泵机组与控制电箱；
  - 底座中心内嵌脉冲旋转的**切割晶体能量核** + 地面随 `progress` 缩放的科技感能量占领环。
- **中心核心节点（`core`）**：
  - 更宏大的双层八角基座 + 地面辐射状导流槽；
  - 主体为高耸**聚变反应堆 containment core**：阶梯式重型屏蔽底座 + 12 片斜切立体冷却装甲鳍片 + 阵营能量箍环；
  - 外围 4 座向心倾斜的**力场约束塔架**（带装甲护壳、顶部能量聚焦发射端）；
  - 塔顶悬浮旋转的**高亮多面体能量核心** + **双层交叉反旋约束光环**（`halo` 与可选次环），成为整张 150×150 战场的视觉地标。

---

### 4.4 战场地形与环境道具升级（`terrainArt3D.ts`）

保持 150×150 精确 `elevation` 高度网格与现有 1500×1500 地表程序化底图逻辑兼容，重点消除“简陋基础几何体”观感：
1. **山体岩石与坡脚碎石（替换规则十二面体）**：
   - 构造 **3 种预生成的自定义风化岩块 `BufferGeometry`**（基于细化球/十二面体做定向噪声扰动 + 水平阶梯沉积切削 + 扁平底部，保留硬朗 `flatShading` 岩石折面），分摊到 3 个 `InstancedMesh` 上，呈现层次丰富的沙漠风蚀岩脊；
   - 坡脚碎石群（`gravel`）同步使用风化碎岩几何。
2. **林地松树（替换简单 3 圆锥）**：
   - 树干微锥形带根部微扩；
   - 树冠用 **3 层带星形波浪锯齿边缘（不规则半径起伏 + 轻微随机倾角）的定制针叶圆锥几何**替代光滑对称 `ConeGeometry`，结合多阶橄榄绿/深松绿色彩变化，在俯视和近景下都更自然。
3. **高地挡土墙（替换纯 `BoxGeometry`）**：
   - 用带顶部加宽压顶石檐（coping stone）与轻微梯形收分的自定义石墙段几何替换纯立方体，边缘更有建筑砂岩台地感。
4. **装甲桥梁与沼泽细节**：
   - 沼泽水面保留半透明反光，并在沼泽浅滩边缘（`swampDepth === 1`）实例化一批**低矮深绿/枯黄芦苇草丛**（交叉折片几何，不遮挡单位）；
   - 跨越沼泽的桥梁除立柱、反光帽和护栏横梁外，补充**外侧低矮钢制桥缘/工字钢侧梁与桥墩基座**。
5. **沙袋阵地与战区微缩装饰（纯视觉，不挡视线/通道）**：
   - 沙袋弧墙改为更有压扁饱满感的自定义枕形几何，交错垒砌并带微幅自然歪斜；
   - 在 HQ 混凝土停机坪外围与前线（`front` / `flank`）资源点沙袋旁，小规模实例化点缀**反坦克钢制拒马（Czech hedgehogs）与战术油桶/补给箱组**（严格避开公路、山体与单位高频通行中心，尺寸克制）。

---

### 4.5 战场场景交互与机械动态升级（`battleScene3D.ts`）

严格不改变 `SceneProps` 对外数据契约，仅利用现有传入字段升级动态表现：
1. **接入 IBL 环境贴图**：构造函数中调用 `createDesertEnvMap(this.renderer)` 赋值给 `this.scene.environment`，并在 `dispose()` 时释放。
2. **独立炮管后坐替代整座炮塔平移**：
   - 当前代码把 `turret.position.z = recoil * 0.24`（导致整座炮塔脱节滑移）；
   - 改为驱动 `record.object.userData.recoilGroup` 沿局部 `+Z` 快速后退并阻尼回弹（`baseZ + recoil * recoilDist`），同时在开火瞬间于 `muzzlePoints` 位置生成短暂的**3D 炮口闪光（Muzzle Flash，80~120ms 衰减）**。
3. **传感器/雷达微转**：
   - 帧循环中若 `unit.userData.radar` 存在，轻坦侦察雷达匀速旋转，重坦火控雷达做优雅的左右往复扇形扫描。
4. **低血量战斗受损反馈**：
   - 当存活单位 `hp / maxHp < 0.4` 时，按节流周期（如每 `320 ~ 480ms`）从车尾引擎舱上方飘出少量深灰受损黑烟（血量低于 `20%` 时偶尔夹杂一缕暖橙火星），复用轻量烟雾粒子，控制总并发数量避免卡顿。
5. **HQ 分层毁伤联动**：
   - 中度受损（`hp / maxHp < 0.55`）开始冒出少量零星烟雾；归零时调用升级版 `destroyHeadquarters`（不修改共享材质，安全切换毁伤态）。
6. **安全共享资源释放**：
   - 改造 `disposeObject(object)`，严格检查 `geometry.userData?.shared` 与 `material.userData?.shared`，绝不销毁共享池资源；在 `BattleScene3D.dispose()` 末尾统一清理模型缓存池与环境贴图。

---

## 五、模型检视台规格（`?preview=models`）

在 `apps/web/src/main.tsx` 中扩展路由检测（保留 `?preview=titan`）：
- `?preview=models` → 懒加载 `apps/web/src/ModelsShowcase.tsx`
- `?preview=models&shot=sheet` → 静态 6 宫格/4 宫格对照总览模式（方便一键截图对比验收）

### 交互检视台功能要求（`ModelsShowcase.tsx`）
1. **展示对象切换**：
   - `全坦克红蓝队列`（6 辆同框：红/蓝 轻、中、重坦，附带地面尺寸标尺环与碰撞半径参考圈开关）
   - `轻坦特写` / `中坦特写` / `重坦特写`
   - `基地 HQ`（支持按钮切换 **完好 / 受损冒烟 / 彻底摧毁** 三种状态）
   - `资源节点`（普通采矿站 + 核心反应堆同框，支持切换 中立 / 红方 / 蓝方 与占领进度滑块）
   - `地形道具集`（迷你沙漠沙盘展示台：展示升级后的岩石、松树、砂岩挡土墙、桥梁段、沙袋与拒马道具）
2. **镜头与交互控制**：
   - 鼠标拖拽轨道旋转 + 滚轮缩放；
   - 快捷视角预设：`英雄3/4近景`、`背面细节`、`侧面轮廓`、**`实战斜俯视`（模拟主战场真实仰角与距离，专用于检验战场可读性！）**、`正顶视`；
   - 动作调试按钮：`切换红/蓝`、`测试开火（触发炮管后坐+炮口闪光）`、`模拟低血冒烟`、`显示/隐藏碰撞半径圈`、`实时统计面板（显示当前模型 Draw Calls 与三角面数）`。
3. **光照一致性**：
   - 与 `BattleScene3D` 共用同一套 `createDesertEnvMap` IBL 与暖暮色三点光，保证检视台看到的效果与实战战场完全一致。

---

## 六、分阶段实施路线（供 Astra 逐步执行）

### Phase 1：基础架构、PBR 纹理与 IBL 设施
- 创建 `apps/web/src/models/` 目录及 `constants.ts`、`textures.ts`、`materials.ts`、`geometry.ts`；
- 实现 512×512 迷彩/凹凸/粗糙度贴图、履带贴图、混凝土贴图、底盘接触阴影贴图；
- 实现 `createDesertEnvMap(renderer)` 程序化沙漠暮色 IBL；
- 实现 `safeMergeGeometries` 与共享缓存池机制，全部共享几何/材质打上 `userData.shared = true` 标记；
- 迁移 `titan.ts` 并搭建 `tankModels3D.ts` 兼容出口。

### Phase 2：三类实战坦克精细重构（`models/tanks.ts`）
- 依次实现轻坦（`light`）、中坦（`medium`）、重坦（`heavy`）的全新高精度程序化模型；
- 静态部件按材质分组合并并缓存，严格验证单辆坦克 `Draw Calls <= 6` 且满足 `fitFootprint` 碰撞半径约束；
- 配备 `recoilGroup`、`muzzlePoints`、`radar`（轻/重坦）与底盘接触阴影圆盘。

### Phase 3：HQ 基地与资源节点重构（`models/structures.ts`）
- 重构 HQ 堡垒（含独立克隆/毁伤态机制、升级停机坪、双差异化雷达、碉堡与指挥塔）；
- 重构普通工业采矿站与中心 `core` 聚变反应堆；
- 验证 HQ 摧毁与新对局重建过程无材质污染、无内存泄漏。

### Phase 4：战场地形道具升级（`terrainArt3D.ts`）
- 升级 3 种自定义风化岩块与碎石实例；
- 升级锯齿多层次松树、压顶砂岩挡土墙、沼泽岸边芦苇、桥梁钢梁与桥墩；
- 升级饱满沙袋掩体并克制点缀拒马/战术补给道具。

### Phase 5：战场渲染与动态反馈接入（`battleScene3D.ts`）
- 接入 `createDesertEnvMap` IBL；
- 修复 `disposeObject` 保护共享池资源；
- 接入独立炮管后坐、炮口闪光、传感器微转、低血量受损冒烟与 HQ 分层毁伤。

### Phase 6：模型检视台与全链路验收（`ModelsShowcase.tsx`, `main.tsx`）
- 实现 `?preview=models` 交互检视台与 `?preview=models&shot=sheet` 多宫格快照页；
- 运行自动化校验与视觉自检，根据俯视可读性与近景细节做最后一轮比例/色值/光影微调。

---

## 七、验收标准（Definition of Done）

完成所有阶段后，必须逐项满足以下条件方可交付：

1. **代码质量与构建通过（零报错）**：
   - `npm run typecheck` 通过（所有 workspace 无 TS 错误）
   - `npm run build` 通过（包含 `apps/web` Vite 生产构建）
   - `npm run test` 通过
   - `npm run lint`（Biome）无新增错误
2. **性能与资源安全**：
   - 在 `?preview=models` 统计面板中确认：单辆坦克 Draw Calls `<= 6`，三角面数在预算范围内；
   - 在实战中击毁多辆坦克并重开对局，**无共享几何/材质被误销毁导致的黑块/透明/WebGL 警告**；
   - 一方 HQ 被摧毁变黑塌陷时，另一方 HQ 与所有资源点颜色、材质完全不受影响。
3. **视觉与几何规范验收**：
   - 所有坦克、HQ、资源点严格贴地（`minY ≈ 0`），无悬空、无明显穿模；
   - 所有坦克与 HQ 视觉包络严格落在引擎碰撞半径内，相邻停靠不穿插；
   - `turret` 绕中心旋转顺畅，开火时仅炮管/发射箱后坐并触发炮口闪光，炮塔本体不再整体滑移；
   - 在**近景 3/4 视角**下装甲斜面、负重轮、散热格栅、炮管细节、接触阴影和 IBL 金属反光质感显著提升；
   - 在**实战斜俯视 & 正顶视**下，红蓝阵营与轻/中/重兵种剪影一眼可辨，地形岩石/松树/桥梁/掩体与单位和谐融合、不干扰战术视野；
   - 原 `?preview=titan` 泰坦预览页保持完好可用。
