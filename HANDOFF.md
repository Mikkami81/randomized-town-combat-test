# 项目代码交接

本文依据当前工作区整理，供接手账号定位代码和继续开发。工作区存在大量已修改、删除和未跟踪文件，包含新地图、模式及历史工作。交接时请完整复制整个工作目录及需要保留的本地资产，不要只迁移 Git 已跟踪文件，也不要直接清理或重置工作区。旧文档可能记录已删除的灯塔丧尸模式，实际行为以当前源码为准。

## 启动和构建

项目是 TypeScript、Vite、Three.js 和 Rapier 的浏览器游戏。入口是 index.html 与 src/main.ts，菜单创建战场并进入配装。package.json 提供 dev、typecheck、build、build:single、preview。生产构建输出 dist。环境已有 node_modules 时也可以运行：

    node node_modules/typescript/bin/tsc --noEmit
    node node_modules/vite/bin/vite.js build

本地预览启动器 release/TESTAPP/CoverLab.exe 从项目根目录读取 dist。正式 Windows 包使用启动器旁边的 dist，site-backup 和 sites 是独立的站点资源，构建根目录不会自动更新它们。单文件版本由 vite.single.config.ts 构建。实际使用前检查各发行目录的版本，不要假定它们同步。

## 模式和地图

src/config.ts 定义 MapId、名称与共享参数。src/main.ts 构造单人模式菜单和测试地图菜单。src/arena.ts 的 createArena 依地图和种子选择布局，并负责 Rapier 世界、地形与碰撞索引。

- random 据点攻陷和 encounter 遭遇战共用 src/random-city.ts。town: 种子走新生成器，当前地图 2500×2500 米，城区 500×500 米。种子解析在 src/map-seed.ts。遭遇战两侧各五班、无复活，中央虚拟目标不可占领，十分钟按人数判定。规则在 src/checkpoint.ts 的 EncounterRound 与 src/combat.ts。
- push 沿街推进由 src/push.ts、src/planned-push.ts、src/push-map.ts 和 src/push-district-simulation.ts 实现。关卡、动态区块、增援和载具各自保持独立状态。
- elimination 城区清剿由 src/elimination.ts 创建，双方各 16 班，XM30 使用 src/xm30.ts 的步兵跟随策略。任务和增援由 src/combat.ts 驱动。
- cqb 和 cityplan 是测试入口。cityplan 连接固定区域与 A-10 测试。固定区资源和加载在 src/fixed-region.ts、src/regional-world.ts、src/map-assets/。scripts/bake-fixed-region.mjs 负责生成区域资源，修改数据前先检查现有生成与引用。
- 建筑定义、内部家具、门、楼梯和掩体位主要在 src/building-assets.ts、src/building-navigation.ts、src/building-defense.ts。生成时地形、可见几何、碰撞和 BOT 导航须使用一致坐标。地形采样和分块在 src/city-terrain.ts、src/city-collision-tiles.ts。

## 权威模拟和输入

src/battlefield-authority-worker.ts 是 Worker 入口，src/battlefield-authority.ts 持有权威世界、玩家、战斗、命令和模式状态。src/battlefield-simulation.ts 串联固定步运动、战斗与载具。src/battlefield-authority-protocol.ts 定义消息版本，frame 和 replica 文件负责快照与客户端重建。修改状态时同时检查 Worker 写入、传输、客户端恢复和重置路径。

src/battlefield.ts 负责场景生命周期、输入、HUD 和视角。src/battlefield-frame.ts 管理帧调度和插值。玩家移动及掩体分别在 src/player.ts、src/cover.ts。战斗、伤害与投射物主要在 src/combat.ts。不要把战斗结算只放在渲染端，或把模拟 Tick 和显示帧绑定。

## BOT 和指挥

src/squad-first.ts 保存班组命令、路径、队形、部署和共享敌情。src/cqb-bot.ts 执行成员移动、交战、掩体与紧急反应。src/cqb-navigation.ts 和 src/street-navigation.ts 管理导航队列、街道路网和共享路径，个体寻路用于部署、受阻和紧急情况。修改路径时检查请求取消、重复提交、班长死亡接替、门口和建筑内移动。

HOME 指挥视角和交互在 src/tactical-view.ts、src/tactical-player.ts、src/tactical-visibility.ts，命令最终进入权威模拟。src/transport.ts 管理载具物理和座位，src/xm30.ts 处理驾驶、路线和火控。src/test-flight.ts 是 A-10 固定步飞行，src/test-aircraft-visual.ts 处理外观和相机。操作与用户指挥优先级需要在对应模式分别验证。

## 渲染、灯光与诊断

src/rendering.ts 组织 Three.js 场景，src/modern-rendering.ts、src/modern-materials.ts 支持现代渲染路径。src/desert-visuals.ts 管理城市可见分块、近景和远景合批，街道、家具及室内装饰分别在 src/street-geometry.ts、src/street-visuals.ts、src/interior-visuals.ts。固定大区夜间纹理由 src/regional-night.ts、src/night-lighting.ts 及相关材质使用。路灯点光源有固定槽位，距离设置保存在 src/settings.ts，烘焙光与实时光共同参与显示。

F2 用于道路与 BOT 路径调试，F3 显示渲染指标，F9 导出渲染日志。src/render-log.ts 说明各指标，CPU 提交与 GPU 时间可能重叠，GPU 时间是异步采样。对比性能时应使用相同场景和设置，构建成功不能证明画面、音频或帧率达到目标。

## 回归与交付

用户偏好无需自动化浏览器的回归。可按改动选择 node scripts/check-town-battle.mjs --contact、node scripts/check-elimination.mjs、node scripts/check-push-startup.mjs push 等。生产 Worker 启动检查读取 dist，须先构建。具体脚本参数和可能的旧假设以脚本内容为准。涉及实机画面、操作手感或帧率的改动，保留待用户验收的说明。

本交接整理时沿用已有工作区，并未将历史修改提交或覆盖。下一个账号应先检查 git status、当前运行入口、用户最新反馈及本地文件，再选择适当备份方式和测试范围。
