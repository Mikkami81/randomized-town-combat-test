# 全模式性能对照

从项目根目录启动。模式集合从游戏的 `mapNames` 读取。PUSH 固定 80 个活体，CQB 和随机沙城保留各自的原生初始班组，灯塔保留原生尸群和增援。所有模式沿用固定随机数、环境时间和移动路线。灯塔的活体数量会随模拟变化，因此比较初始快照并记录运行中的规模范围。

```powershell
node scripts/perf/run.mjs --map=all --capture=game-only --rounds=1 --warm=8 --record=20 --out=diagnostics/global-cpu/before
node scripts/perf/run.mjs --map=all --capture=game-only --rounds=1 --warm=8 --record=20 --out=diagnostics/global-cpu/after
node scripts/perf/compare.mjs diagnostics/global-cpu before after
```

对照脚本校验同模式的初始状态、硬件、画质与采集时长。输出按模式列出 CPU、异步 GPU、慢帧和渲染内存。浏览器 GC 事件要在开启 Chromium Trace 的诊断轮里复核，轻量模式的渲染器内存无法替代 JS 堆或 GC 数据。对已经贴近显示器刷新率的场景，优先比较 CPU 回调和子阶段时间。FPS 会受到刷新量化、地图可见范围和动态交火影响。

上一轮的详细采样与定位方法见 [PUSH 基准](README.md)。

## 功能检查与回滚

用独立浏览器会话检查移动、实际射击、死亡和自动重生。随机沙城还通过正常街区切换函数加载相邻世界。

```powershell
node scripts/perf/run.mjs --map=all --case=exercise --capture=game-only --rounds=1 --out=diagnostics/global-cpu/exercise
node scripts/check-spatial-performance.mjs
node scripts/check-shared-cpu.mjs
```

下列独立开关默认启用。需要退回对应路径时，将单个 Vite 环境变量设为 `off` 并重新启动开发服务器或构建。

| 环境变量 | 回退路径 |
|---|---|
| `VITE_CPU_ROAD_INDEX` | 逐条检查同一道路表，继续使用精确道路判定 |
| `VITE_CPU_COVER_CACHE` | 每次查询重新遍历原掩体格并按原顺序去重 |
| `VITE_CPU_STATIC_MATRICES` | Three.js 默认场景树矩阵传播 |
| `VITE_CPU_PARKED_ACTORS` | 隐藏池化模型仍更新矩阵 |

```powershell
$env:VITE_CPU_STATIC_MATRICES = 'off'
node node_modules/vite/bin/vite.js build
Remove-Item Env:VITE_CPU_STATIC_MATRICES
```
