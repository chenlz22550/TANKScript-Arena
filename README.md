# TANKScript Arena

**TANKScript Arena** 是一款由 JavaScript AI 脚本驱动的 **150×150 三维自动坦克对抗竞技场**。玩家编写（或让任意大模型生成）`onTick(state)` 战术脚本，双方在独立 Web Worker 沙箱中每帧输出原子移动、开火与生产指令，并在 Three.js 3D 沙盘战场或无头极速模式中自动决胜。

---

## 核心特性

- **Three.js 3D 沙盘战场与真实弹道**：支持三维倾斜/垂直俯视切换、拖拽平移与滚轮缩放、战争迷雾（上帝视角 / 红方迷雾 / 蓝方迷雾）、掩体遮挡、高地加成与 3D 弹道渲染。
- **⚡ 无头极速模拟**：跳过 3D 渲染，使用完整确定性物理引擎与双独立沙箱在约 1 秒内跑完 3000 帧对局，适合批量评估脚本强度。
- **独立三区脚本工作台**：
  - **本地脚本库**：基于浏览器 `localStorage` 管理多份草稿，支持新建、重命名、复制、删除、官方示例一键克隆及 `.js` 导入导出。
  - **CodeMirror 6 编辑器**：暖沙暗金 JS 语法高亮、行号、括号匹配、查找替换与沙箱错误行定位。
  - **AI 提示词与速查 / 多帧沙箱体检 / 对战试炼**：一键复制自包含 AI 提示词与 API 规范；支持 1 / 100 / 300 帧压测（平均、峰值、P95 耗时、超时统计与脚本 `logs` 终端）；支持工作台内快速挑对手跑单局或红蓝双边无头测试，并一键跳转 3D 复盘。
- **百强天梯榜、无登录匿名投稿与锦标赛体系**：
  - 支持自由挑战天梯任意名次（对手源码隔离加载）、**选人对战**（任选天梯两位选手 3D/无头互打）、**前 20 名试炼**（本地红蓝双边车轮战）以及管理员专属的**一键双循环联赛**。
  - **免登录防刷投稿与人工审核**：游客挑战胜出后，经 **Cloudflare Turnstile** 人机校验 + 服务端 HMAC 签名匿名 Cookie（`tank_anon`）+ 轻量设备指纹哈希 + 脱敏 IP 频控（每小时 3 次、每日 10 次）与代码 SHA-256 去重后提交至待审队列；同一匿名身份重复提交同一「模型 + 思考强度」槽位自动覆盖更新待审单。
  - **槽位替代与历史归档**：天梯按 `(model_name, thinking_effort)` 区分槽位，管理员可在「审核队列」中查看匿名画像、本地无头复测或 3D 复盘核验；审核通过后自动替代同槽位旧脚本、保留贡献者署名，并将旧版本完整归档至历史记录（前台展示署名与 `↺N` 历史时间线，源码隔离保护；管理员支持 3D 对比与一键回滚）。
- **中英双语界面**：顶栏一键切换中文 / English，偏好自动持久化。

---

## 快速开始

### 环境要求

- **Node.js 20+**（推荐 `v20.19+`）
- **npm 10+**

### 安装与运行

```bash
# 1. 克隆仓库并安装依赖
git clone https://github.com/chenlz22550/TANKScript-Arena.git
cd TANKScript-Arena
npm install

# 2. 配置本地 Worker 密钥（可选：仅当需要管理员改榜/审核/联赛功能时设置 ADMIN_TOKEN）
cp .env.example .dev.vars

# 3. 构建全部工作区并运行测试
npm run build
npm test

# 4. 同时启动 Cloudflare Worker 本地开发服务与 Vite 前端开发服务
npm run dev
```

启动后访问：
- 前端界面：`http://localhost:5173`（`/api/*` 自动代理至本地 Worker）
- 后端 Worker API：`http://localhost:8787`

### 3D 模型检视

运行 `npm run dev:web` 即可在本机预览模型。检视台与战场共用模型、环境光照和机械动画。

- [150×150 战场全景](http://localhost:5173/?preview=map) 使用引擎开局数据和实战渲染器。拖动平移，滚轮缩放，双击或按 H 收起或显示工具栏。可直接打开[无界面正顶视](http://localhost:5173/?preview=map&view=top&clean=1)。
- [武器特写](http://localhost:5173/?preview=models&panel=weapons) 分别放大双束激光、炮弹和导弹，可切换红蓝阵营。选中轻坦、中坦或重坦，点击「测试开火」查看放慢的出膛效果。
- [交互检视台](http://localhost:5173/?preview=models) 支持拖拽旋转、滚轮缩放、实战斜俯视和正顶视。切换模型可测试开火、行驶、击毁、冒烟、基地毁伤和资源占领，「高模」按钮用于对照近景与远景两档坦克模型。
- [六宫格总览](http://localhost:5173/?preview=models&shot=sheet) 固定展示三种坦克、基地、资源点和地形，方便截图对比。
- [泰坦预览](http://localhost:5173/?preview=titan) 保留步态、后坐和全兵种比例对照。

战场使用跟随镜头的阴影和泛光后期。持续低于约 45 FPS 时会依次降低渲染分辨率、关闭泛光，流畅一段时间后再逐级恢复。

检视台统计当前可见模型的主渲染通道，包含接触阴影，排除展台、辅助圈、瞬时特效和阴影贴图通道。运行 `npm --workspace apps/web run test -- models.test.ts terrainArt3D.test.ts unitMotion.test.ts` 可检查模型预算、炮口位置、地表高度、碰撞半径和共享资源释放。

---

## 环境变量与管理员模式

后端统一基于 Cloudflare Workers（`apps/worker`）+ D1 运行。本地开发通过 `.dev.vars`（生产环境通过 Worker Secrets）配置以下密钥：

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `ADMIN_TOKEN` | *（空，默认关闭）* | 管理员口令。**必须通过 `.dev.vars` 或 Worker Secret 配置**，留空时管理员模式默认禁用 |
| `TURNSTILE_SECRET` | *（空）* | Cloudflare Turnstile 服务端校验密钥（生产环境用于匿名投稿防刷） |
| `ANON_COOKIE_SECRET` | *（空）* | 匿名身份 Cookie（`tank_anon`）的 HMAC 签名密钥 |

> **如何进入管理员模式**：游客可自由测试脚本、挑战天梯与运行前 20 名试炼；管理员可通过在地址栏追加 `#admin` 或按快捷键 `Cmd/Ctrl + Shift + A` 唤出验证窗口，输入 `ADMIN_TOKEN` 后解锁留榜、审核队列、调整排序、删除选手、数据统计与一键联赛功能。

---

## 项目结构

```text
TANKScript-Arena/
├── packages/engine/     # 无 DOM 依赖的确定性对战引擎（地图、地形、弹道、迷雾、兵种、联赛积分、内置脚本）
├── packages/shared/     # 跨端共享 API DTO 类型、校验逻辑、常量与官方种子脚本数据源
├── apps/worker/         # Cloudflare Workers (Hono) + D1 唯一后端、增量 SQL 迁移与全路由集成测试
├── apps/web/            # Vite + React + Three.js 3D 战场、统一沙箱 Worker、独立三区脚本工作台与试炼/联赛 UI
├── cloudflare.config.ts # Cloudflare CLI (`cf`) Workers + Static Assets + D1 配置
├── assets/              # 美术纹理、坦克序列帧与资源清单
└── arena-lab/           # 示例大模型战术脚本参考
```

常用根命令：

```bash
npm run dev             # 并发启动 Cloudflare Worker (cf dev) 与 Vite 前端开发服务
npm run build           # 按依赖顺序构建 engine / shared / web / worker
npm run typecheck       # 全仓 TypeScript 类型检查
npm run lint            # 使用 Biome 运行全仓代码规范检查
npm run format          # 使用 Biome 格式化代码
npm test                # 运行 engine / shared / web / worker 全部单元测试与集成测试
npm run db:seed:sql     # 从 @tankscript/shared 生成 D1 种子 SQL（apps/worker/dist/seed.sql）
npm run deploy:dry-run  # 离线校验 Worker 产物、静态资源与 D1 增量迁移清单
```

---

## AI 脚本入门

每个脚本运行在常驻 Web Worker 沙箱中，顶层代码仅初始化一次，随后每帧（`10 tick/秒`，最长 `3000 tick` / 5 分钟）同步调用 `onTick(state)`。单帧耗时红线为 **25 ms**。

建议在文件顶部添加 4 行元信息注释，工作台、HUD 与排行榜会自动解析展示：

```js
// @model Claude 3.7 Sonnet
// @effort high
// @date 2026-12-20
// @script 沙漠闪电战

const mem = {};

function onTick(state) {
  const actions = state.myUnits.map((unit) => ({
    unitId: unit.id,
    move: { dx: state.team === 'red' ? 1 : -1, dy: 0 },
  }));

  const spawns = state.tick % 12 === 0 && state.resources >= 60
    ? [{ nodeId: state.myBase.id, unitType: 'light' }]
    : [];

  return { actions, spawns, logs: [`tick ${state.tick}`] };
}
```

> 在前端「脚本工作台 → AI 提示词」中可一键复制完整自包含接口文档，直接发给 GPT / Claude / Gemini / DeepSeek / Grok 等任意大模型生成可运行脚本。

---

## 核心规则速查

- **对局基础**：150×150 对称战区，初始资源 `250`，指挥要塞（HQ）生命 `3600`，单方单位上限 `120`，基地生产冷却 `8 tick`，前线己方资源点生产冷却 `20 tick`。
- **兵种与克制**：

| 兵种 | 造价 | 生命 | 移速 | 视野 | 射程 | 武器与弹道 | 对 HQ 倍率 |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- | :---: |
| 轻型 `light` | 60 | 75 | 1.38 | 22 | 0–8 | 瞬发激光（不可闪避） | 0.45× |
| 中型 `medium` | 100 | 220 | 1.05 | 14 | 0–11 | 穿甲直瞄炮（支持高抛） | 1.00× |
| 重炮 `heavy` | 160 | 230 | 0.75 | 10 | 4–20 | 高抛制导导弹（2.2 格溅射） | 1.20× |

  克制关系：`light` 克 `heavy`（1.6×），`heavy` 克 `medium`（1.6×），`medium` 克 `light`（1.75×）；反向被克分别为 0.7× / 0.7× / 0.55×。

- **六种地形**：
  - `0 平地`：标准通行
  - `1 山体`：不可通行，高 `2.4`，阻挡激光与平射炮弹
  - `2 装甲公路`：移速 `×1.35`
  - `3 林地掩体`：移速 `×0.8`，受击减伤 `30%`，隐蔽 `×0.7`
  - `4 泥沼浅滩`：移速 `×0.5`，受击增伤 `+15%`
  - `5 战术高地`：高 `0.9`，视野 `+4`，射程 `+2`，攻击 `×1.15`

---

## 后端 API 概览

- `GET /api/health` — 健康检查
- `GET /api/config` — 获取前端运行时配置（Turnstile Site Key、匿名身份摘要）并签发 `HttpOnly` 签名匿名 Cookie（`tank_anon`）
- `GET /api/leaderboard` — 获取百强榜单（含贡献者署名与归档计数，不含选手源码）
- `GET /api/leaderboard/:rank/history` — 获取该槽位历史归档时间线元数据（不含源码）
- `GET /api/leaderboard/:rank/challenge-script` — 获取指定名次对手的隔离挑战源码与一次性挑战令牌
- `POST /api/submissions` — 游客获胜后经 Turnstile + 匿名指纹 + 频控校验提交至人工待审队列（同匿名身份同槽位自动覆盖更新）
- `GET /api/admin/status` / `POST /api/admin/verify` — 管理员会话验证（返回待审数量 `pendingCount`）
- `GET /api/admin/submissions` / `POST /api/admin/submissions/:id/approve` / `POST /api/admin/submissions/:id/reject` — （管理员）待审队列查询、批准上榜/替代归档、驳回及匿名拉黑
- `GET /api/admin/history` / `POST /api/admin/history/:id/restore` — （管理员）查询历史归档源码并支持 3D 复盘对比或一键回滚
- `POST /api/leaderboard/submit` — （管理员）直接提交获胜挑战并按槽位归档或顺延榜单
- `POST /api/leaderboard/reorder` / `DELETE /api/leaderboard/:rank` — （管理员）调整次序 / 删除选手
- `GET /api/leaderboard/league-scripts` / `POST /api/leaderboard/league-apply` — （管理员）批量拉取联赛脚本与写回积分排名

---

## 部署到 Cloudflare Workers

项目已内置完整的 **Cloudflare Workers + Static Assets + D1** 边缘部署方案（静态前端由 Workers Static Assets 免费托管，`/api/*` 路由由 [apps/worker](./apps/worker/src/index.ts) + D1 处理）：

```bash
# 1. 构建前端、Worker 与种子 SQL
npm run build
npm run db:seed:sql

# 2. 创建 D1 数据库（将返回的数据库 ID 填入 cloudflare.config.ts），并执行增量迁移与导入种子数据
cf d1 create tankscript-arena-db
# 部署脚本自动按序应用 apps/worker/migrations/*.sql（并记录于 schema_migrations），初始种子位于 apps/worker/dist/seed.sql

# 3. 离线预检或正式部署 Worker 与静态资源
npm run deploy:dry-run
npm run deploy
# 或使用 Cloudflare CLI：cf deploy

# 4. 配置必需的 Worker Secrets（切勿写入代码或配置文件）
npx wrangler secret put ADMIN_TOKEN --name tankscript-arena
npx wrangler secret put TURNSTILE_SECRET --name tankscript-arena
npx wrangler secret put ANON_COOKIE_SECRET --name tankscript-arena
```

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
