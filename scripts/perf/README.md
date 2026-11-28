# PUSH 性能基准

从仓库根目录运行。需要 Node.js 24、项目依赖、可用的硬件 WebGPU 和可见的 Chromium 窗口。默认启动 Edge，也可通过 `--browser=...` 或 `COVERLAB_BROWSER` 指定 Chromium 可执行文件。测试期间请保留基准窗口可见，避免其他 GPU 或 CPU 密集任务。

```powershell
node scripts/perf/run.mjs --out=diagnostics/perf-push-100fps
node scripts/perf/analyze.mjs diagnostics/perf-push-100fps
```

默认各轮使用新浏览器配置，预热 30 秒，采集 60 秒，连续完成三轮。测试仅绑定本机回环地址，使用生产战斗循环的 Vite 开发入口及源码映射。分析脚本应在与采集时相同的源码和依赖上运行。失败原因与已保存的原始数据会保留在对应轮次。可使用 `--start=2` 从第二轮重试，先把已有的失败轮次移动到另一个目录，以免覆盖证据。

基准固定 PUSH 种子、初始 80 个 BOT、固定日照时间和模拟时钟路线。为使负载保持稳定，基准入口关闭玩家和这 80 个 BOT 的生命伤害。AI、游戏输入、导航、武器处理、环境和物理仍走游戏循环。脚本不扣动玩家扳机，入口不请求鼠标锁定，也不解锁音频。每轮实际 3D 缓冲区必须为 1922×1081。当前方案使用 CDP 固定页面设备尺寸，同时记录实际窗口大小和空载 rAF 节奏。浏览器软件后端和进入隐藏状态的采集会标记失败。

在初步分析后，可以在同一输出目录添加单变量对照。

```powershell
node scripts/perf/run.mjs --rounds=1 --case=no-ssao --out=diagnostics/perf-push-100fps
node scripts/perf/run.mjs --rounds=1 --capture=game-only --out=diagnostics/perf-push-100fps
node scripts/perf/analyze.mjs diagnostics/perf-push-100fps
```

其余可用开关为 `no-bloom` 和 `no-sun`。后者调用现有关闭阴影设置，固定路线始终关闭手电，因而对照里受影响的是太阳阴影。这些选项只在基准入口使用。

`game-only` 保留同一游戏配置、路线及游戏诊断，关闭 CDP CPU Profile 和 Chromium Trace，检查浏览器采集的额外开销。它与三轮完整基线分开列出。

`--capture=call-counts --rounds=1 --record=15` 在独立入口开启 CDP Precise Coverage。分析器将可唯一匹配的 JavaScript 函数计数与基线采样位置关联。这个模式会影响 V8 优化，采集到的帧率仅用于检查运行状态，原生与 WASM 函数通过原始 Profile 查看。

每轮提供 `environment.json`、`game.json`、主线程和可采集 Worker 的 `.cpuprofile`，以及标准 Chromium Event Trace 的 `trace.json.gz`。在 Chrome DevTools 的 Performance 面板加载 Trace，在 JavaScript Profiler 加载 CPU Profile，也可以使用 Perfetto 查看 Trace。分析器根据用户计时标记、帧 ID、CPU Profile 的时间轴和 GPU 样本 ID 生成逐帧关联 CSV、中文报告和 JSON。

游戏 CPU 计时是墙钟时间，Trace 标记的线程 CPU 时间只统计主线程被调度执行的时间。CPU Profile 的自身/总耗时和函数入口次数由抽样估计。GPU 时间戳异步读取，在采集过程中没有逐帧等待队列完成。CPU、GPU、Worker 和浏览器时间轨道会重叠。长的回调间隔需要结合线程 CPU 时钟、GC、合成和相邻帧事件判断。
