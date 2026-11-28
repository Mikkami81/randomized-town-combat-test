import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const root = resolve(process.argv[2] || 'diagnostics/global-cpu');
const stages = process.argv.slice(3);
if (stages.length < 2) throw Error('Pass the baseline and comparison directory names');
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const fields = {
  interval: f => f.frameIntervalMs, callback: f => f.callbackMs,
  simulation: f => f.simulationMs, bots: f => f.simulationDetail.botStepMs,
  navigation: f => f.simulationSteps ? f.navigationMs : 0, physics: f => f.physics.ms,
  animation: f => f.cameraAndAnimationMs, botDraw: f => f.botPrepareMs,
  matrices: f => f.benchmarkRendering?.cpu?.sceneUpdateMs,
  renderList: f => f.benchmarkRendering?.cpu?.renderListMs, submit: f => f.submitMs,
  calls: f => f.calls, memoryMiB: f => f.memory?.total / 2 ** 20,
};
function distribution(input) {
  const a = input.filter(Number.isFinite).sort((x, y) => x - y);
  return [.5, .95, .99].map(p => a[Math.ceil(p * a.length) - 1] ?? null);
}
function summarizeNavigation(frames) {
  const samples = frames.map(f => f.simulationDetail?.navigation).filter(Boolean);
  if (!samples.length) return undefined;
  const duration = frames.reduce((total, f) => total + f.frameIntervalMs, 0) / 1000;
  const total = key => samples.reduce((count, sample) => count + (sample[key] ?? 0), 0);
  const slices = samples.flatMap(sample => sample.slices);
  const completions = samples.flatMap(sample => sample.completions ?? []);
  const waits = samples.flatMap(sample => sample.waits ?? sample.waitsMs?.map(ms => ({ kind: 'unspecified', ms })) ?? []);
  const results = samples.flatMap(sample => sample.streetResults ?? []);
  const arrivals = new Map();
  for (const frame of frames)
    for (const bot of frame.simulationDetail?.navigation?.arrived ?? [])
      if (!arrivals.has(bot)) arrivals.set(bot, frame.atMs);
  return {
    ratesPerSecond: Object.fromEntries(['requests', 'tacticalPlans', 'objectivePlans', 'streetPlans'].map(key => [key, total(key) / duration])),
    totals: Object.fromEntries(['requests', 'ordinary', 'urgent', 'merged', 'cancelled', 'cacheLookups', 'cacheHits',
      'tacticalPlans', 'objectivePlans', 'streetPlans', 'deadlineStops', 'overruns'].map(key => [key, total(key)])),
    cacheHitRate: total('cacheLookups') ? total('cacheHits') / total('cacheLookups') : null,
    reasons: Object.fromEntries(Object.keys(samples[0].reasons).map(key => [
      key, samples.reduce((count, sample) => count + sample.reasons[key], 0),
    ])),
    waitsMs: distribution(waits.map(wait => wait.ms)),
    waitsByKindMs: Object.fromEntries([...new Set(waits.map(wait => wait.kind))].map(kind => [
      kind, distribution(waits.filter(wait => wait.kind === kind).map(wait => wait.ms)),
    ])),
    longestWaitMs: waits.reduce((longest, wait) => Math.max(longest, wait.ms), 0),
    slicesByKind: Object.fromEntries([...new Set(slices.map(slice => slice.kind))].map(kind => {
      const times = slices.filter(slice => slice.kind === kind).map(slice => slice.ms);
      return [kind, { count: times.length, ms: distribution(times), totalMs: times.reduce((sum, ms) => sum + ms, 0) }];
    })),
    completedPlans: Object.fromEntries([...new Set(completions.map(route => route.kind))].map(kind => {
      const routes = completions.filter(route => route.kind === kind);
      return [kind, { count: routes.length, found: routes.filter(route => route.found).length,
        cpuMs: distribution(routes.map(route => route.ms)) }];
    })),
    mainMs: total('cpuMs'),
    budgetMs: samples[0].budgetMs,
    framesOverBudget: samples.filter(sample => sample.frameOverBudget).length,
    framesWithSimulation: samples.length,
    pendingActors: distribution(samples.map(sample => sample.pending)),
    worker: { results: results.length, cpuMs: distribution(results.map(result => result.cpuMs)),
      roundTripMs: distribution(results.map(result => result.roundTripMs)) },
    botFrames: Object.fromEntries(['moving', 'fighting', 'waitingMoving', 'waitingFighting', 'stalled'].map(key => [key, total(key)])),
    arrivalsDuringCaptureMs: Object.fromEntries(arrivals),
  };
}

function summarize(frames) {
  const gpu = new Map();
  for (const f of frames) {
    if (f.gpu?.ms > 0 && f.benchmarkRendering?.gpu?.sampleId === f.gpu.sampleId)
      gpu.set(f.gpu.sampleId, f.gpu.ms);
  }
  return {
    frames: frames.length, seconds: frames.at(-1).atMs / 1000,
    fps: frames.length * 1000 / frames.reduce((sum, f) => sum + f.frameIntervalMs, 0),
    ...Object.fromEntries(Object.entries(fields).map(([key, get]) => [key, distribution(frames.map(get))])),
    gpu: distribution([...gpu.values()]), gpuSamples: gpu.size,
    slow20: frames.filter(f => f.frameIntervalMs >= 20).length,
    slow30: frames.filter(f => f.frameIntervalMs >= 30).length,
    population: [Math.min(...frames.map(f => f.aliveBots)), Math.max(...frames.map(f => f.aliveBots))],
    navigationDetail: summarizeNavigation(frames),
  };
}

const groups = [];
for (const stage of stages) {
  const captures = [];
  for (const folder of (await readdir(join(root, stage), { withFileTypes: true })).filter(x => x.isDirectory())) {
    const path = join(root, stage, folder.name);
    const environment = await json(join(path, 'environment.json'));
    const log = await json(join(path, 'game.json'));
    assert.ok(environment.valid && environment.captureMode === 'game-only', path);
    assert.ok(log.frames.every(f => f.buffer.join() === '1922,1081' && f.worldBuffer.join() === '1922,1081' && f.active && !f.documentHidden), path);
    captures.push({ mode: log.metadata.map, seed: log.metadata.seed, folder: folder.name,
      environment, metrics: summarize(log.frames) });
  }
  groups.push({ stage, captures });
}
const baseline = groups[0];
for (const { stage, captures } of groups.slice(1)) {
  assert.deepEqual(captures.map(c => c.mode).sort(), baseline.captures.map(c => c.mode).sort(), stage);
  for (const capture of captures) {
    const first = baseline.captures.find(c => c.mode === capture.mode);
    for (const field of ['initial', 'settings', 'adapter', 'buffer'])
      assert.deepEqual(capture.environment.page[field], first.environment.page[field], stage + '/' + capture.mode + '/' + field);
    for (const field of ['warmMs', 'recordMs'])
      assert.equal(capture.environment[field], first.environment[field], stage + '/' + capture.mode + '/' + field);
    assert.equal(capture.environment.browser.product, first.environment.browser.product);
    assert.equal(capture.seed, first.seed);
  }
}
const fmt = n => Number.isFinite(n) ? n.toFixed(2) : '—';
const triple = a => a.map(fmt).join('/');
const lines = ['# 全模式轻量性能基准', '',
  '单元格为 P50/P95/P99 毫秒，渲染内存为 MiB。GPU 按异步采样 ID 去重，CPU 子阶段不能与父阶段相加。',
  '正式轮关闭 Chromium Trace 和 CPU Profiler。渲染内存与浏览器 JS 堆口径不同。此轮没有独立 GC 事件计数。',
  '', '| 阶段 | 模式 | FPS | 帧间隔 | 回调 CPU | 模拟 | BOT | 矩阵 | 提交 | GPU | ≥20 / ≥30 ms |',
  '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|'];
for (const { stage, captures } of groups) for (const { mode, metrics: m, folder } of captures)
  lines.push(`| [${stage}](./${stage}/${folder}/game.json) | ${mode} | ${fmt(m.fps)} | ${triple(m.interval)} | ${triple(m.callback)} | ${triple(m.simulation)} | ${triple(m.bots)} | ${triple(m.matrices)} | ${triple(m.submit)} | ${triple(m.gpu)} | ${m.slow20} / ${m.slow30} |`);
lines.push('', '| 阶段 / 模式 | 导航 | Rapier step | 相机动画 | BOT 绘制准备 | 渲染列表 | Draw Calls | 渲染内存 MiB | 活体数 |',
  '|---|---:|---:|---:|---:|---:|---:|---:|---:|');
for (const { stage, captures } of groups) for (const { mode, metrics: m } of captures)
  lines.push(`| ${stage} / ${mode} | ${triple(m.navigation)} | ${triple(m.physics)} | ${triple(m.animation)} | ${triple(m.botDraw)} | ${triple(m.renderList)} | ${triple(m.calls)} | ${triple(m.memoryMiB)} | ${m.population.join('–')} |`);
await writeFile(join(root, 'comparison.json'), JSON.stringify(groups, null, 2));
await writeFile(join(root, 'comparison.md'), lines.join('\n') + '\n');
