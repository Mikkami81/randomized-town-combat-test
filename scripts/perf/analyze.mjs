import { readFile, readdir, writeFile } from 'node:fs/promises';
import { createGunzip } from 'node:zlib';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { relative, resolve, join, dirname } from 'node:path';
import { cpus, totalmem } from 'node:os';
import { createServer } from 'vite';

const directory = resolve(process.argv[2] ?? 'diagnostics/perf-push-hardware');
const read = async path => JSON.parse(await readFile(path, 'utf8'));
const columns = values => {
  const sorted = [...values].filter(Number.isFinite).sort((a, b) => a - b);
  const at = p => sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)] ?? null;
  return { n: sorted.length, p50: at(.5), p95: at(.95), p99: at(.99) };
};
const fmt = n => Number.isFinite(n) ? n.toFixed(2) : '—';
const stats = v => [v.p50, v.p95, v.p99].map(fmt).join(' / ');
const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const ms = value => value / 1000;
const top = (map, key, n = 20) => [...map.values()].sort((a, b) => b[key] - a[key]).slice(0, n);
const md = text => String(text ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ');

function union(input) {
  const out = [];
  for (const [start, end] of input.sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}
function overlap(intervals, start, end) {
  let low = 0, high = intervals.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (intervals[mid][1] <= start) low = mid + 1;
    else high = mid;
  }
  let total = 0;
  for (let i = low; i < intervals.length && intervals[i][0] < end; i++)
    total += Math.max(0, Math.min(end, intervals[i][1]) - Math.max(start, intervals[i][0]));
  return ms(total);
}

const digits = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function decodeMappings(text) {
  let source = 0, line = 0, column = 0;
  return text.split(';').map(row => {
    let generated = 0;
    return row.split(',').filter(Boolean).map(segment => {
      const values = [];
      let bits = 0, current = 0;
      for (const char of segment) {
        const digit = digits.indexOf(char);
        current += (digit & 31) * 2 ** bits;
        if (digit & 32) bits += 5;
        else {
          values.push((current & 1 ? -1 : 1) * Math.floor(current / 2));
          current = bits = 0;
        }
      }
      generated += values[0];
      if (values.length < 4) return { generated };
      source += values[1]; line += values[2]; column += values[3];
      return { generated, source, line, column };
    });
  });
}

const mapCache = new Map();
const vite = await createServer({
  cacheDir: 'node_modules/.vite-profile-source-maps',
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, watch: null },
});
async function sourceMap(url) {
  if (!mapCache.has(url)) mapCache.set(url, (async () => {
    try {
      const parsed = new URL(url);
      if (!['localhost', '127.0.0.1'].includes(parsed.hostname)) return null;
      const pathname = decodeURIComponent(parsed.pathname);
      const file = pathname.startsWith('/@fs/') ? pathname.slice(5) : resolve('.' + pathname);
      const map = pathname.includes('/node_modules/.vite')
        ? await read(file + '.map')
        : (await vite.transformRequest(pathname + parsed.search))?.map;
      if (!map?.mappings) return null;
      return { file, sources: map.sources, rows: decodeMappings(map.mappings) };
    } catch { return null; }
  })());
  return mapCache.get(url);
}
async function location(frame) {
  const { url, lineNumber, columnNumber } = frame;
  const map = await sourceMap(url);
  const segment = map?.rows[lineNumber]?.findLast(item => item.generated <= columnNumber);
  if (segment?.source !== undefined) {
    const source = map.sources[segment.source];
    const file = source.startsWith('/src/') || source.startsWith('/scripts/') ? resolve('.' + source)
      : resolve(dirname(map.file), source);
    return { file: relative(process.cwd(), file).replaceAll('\\', '/'), line: segment.line + 1, column: segment.column + 1, mapped: true };
  }
  try {
    const parsed = new URL(url);
    if (['127.0.0.1', 'localhost'].includes(parsed.hostname))
      return { file: parsed.pathname.slice(1), line: lineNumber + 1, column: columnNumber + 1, mapped: false };
  } catch {}
  return { file: url || '(V8/宿主)', line: Math.max(0, lineNumber + 1), column: Math.max(0, columnNumber + 1), mapped: false };
}

async function mapCallCounts(capture, wanted) {
  const snapshot = await read(join(capture.folder, 'call-counts.json'));
  const game = await read(join(capture.folder, 'game.json'));
  const countFunction = (suffix, name) => snapshot.result.filter(script => new URL(script.url, 'http://localhost').pathname.endsWith(suffix))
    .flatMap(script => script.functions).filter(fn => fn.functionName === name)
    .reduce((total, fn) => total + fn.ranges[0].count, 0);
  const steps = game.frames.reduce((total, frame) => total + frame.simulationSteps, 0);
  const bots = countFunction('/src/combat.ts', 'stepBots');
  const ticks = countFunction('/src/battlefield.ts', 'tick');
  capture.crossCheck = { gameFrames: game.frames.length, coverageTicks: ticks, gameSimulationSteps: steps, coverageStepBots: bots };
  capture.verified = Math.abs(ticks - game.frames.length) <= 4 && Math.abs(bots - steps) <= 12;
  if (!capture.verified) return [];
  const names = new Set(wanted.map(entry => entry.name));
  const matches = [];
  for (const script of snapshot.result) {
    const source = snapshot.sources[script.scriptId];
    if (!source) continue;
    const offsets = [0];
    for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) offsets.push(i + 1);
    for (const fn of script.functions) {
      const name = fn.functionName || '(anonymous)';
      if (!names.has(name) || !fn.ranges.length) continue;
      const { startOffset, count } = fn.ranges[0];
      let low = 0, high = offsets.length;
      while (low + 1 < high) {
        const mid = (low + high) >>> 1;
        if (offsets[mid] <= startOffset) low = mid;
        else high = mid;
      }
      const where = await location({ url: script.url, lineNumber: low, columnNumber: startOffset - offsets[low] });
      matches.push({ name, ...where, count });
    }
  }
  return matches;
}
const label = data => `${data.name} @ ${data.file}:${data.line}`;
function addFunction(map, node, self, total, activation) {
  let entry = map.get(node.key);
  if (!entry) { entry = { ...node.label, selfMs: 0, totalMs: 0, sampledEntries: 0, samples: 0 }; map.set(node.key, entry); }
  entry.selfMs += self;
  entry.totalMs += total;
  entry.sampledEntries += Number(activation);
  entry.samples += Number(self > 0);
}

async function indexProfile(profile) {
  const nodes = new Map();
  const parents = new Map();
  await Promise.all(profile.nodes.map(async node => {
    for (const child of node.children ?? []) parents.set(child, node.id);
    const where = await location(node.callFrame);
    const name = node.callFrame.functionName || '(anonymous)';
    nodes.set(node.id, { key: `${name}|${where.file}|${where.line}|${where.column}`, label: { name, ...where } });
  }));
  const stacks = new Map();
  function stack(id) {
    if (!stacks.has(id)) {
      const current = nodes.get(id);
      stacks.set(id, current ? [current, ...stack(parents.get(id))] : []);
    }
    return stacks.get(id);
  }
  let time = profile.startTime;
  return (profile.samples ?? []).map((id, index) => {
    const start = time;
    time += profile.timeDeltas[index];
    return { start, end: time, id, stack: stack(id) };
  });
}
const isJs = sample => !/^\((root|idle|program|garbage collector)\)$/.test(sample.stack[0]?.label.name ?? '(root)');
const renderCommands = /^(beginRenderPass|setPipeline|setBindGroup|setIndexBuffer|setVertexBuffer|draw|drawIndexed|drawIndirect|drawIndexedIndirect|end|finish)$/;

function rangeSamples(samples, start, end, visit) {
  let low = 0, high = samples.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (samples[mid].end <= start) low = mid + 1;
    else high = mid;
  }
  for (let i = low; i < samples.length && samples[i].start < end; i++) {
    const sample = samples[i];
    const weight = ms(Math.max(0, Math.min(sample.end, end) - Math.max(sample.start, start)));
    if (weight > 0 && sample.stack.length) visit(sample, weight);
  }
}
function attribute(samples, start, end, map) {
  let previous = new Set();
  let js = 0;
  let commandEncodeMs = 0, queueSubmitMs = 0;
  const signatures = new Map();
  rangeSamples(samples, start, end, (sample, weight) => {
    if (isJs(sample)) {
      js += weight;
      const leaf = sample.stack[0].label;
      if (leaf.file === '(V8/宿主)' && sample.stack.some(node => node.label.name === '_renderScene')) {
        if (leaf.name === 'submit') queueSubmitMs += weight;
        else if (renderCommands.test(leaf.name)) commandEncodeMs += weight;
      }
      const key = sample.stack.slice(0, 10).map(node => label(node.label)).join(' ← ');
      const entry = signatures.get(key) ?? { stack: key, ms: 0 };
      entry.ms += weight;
      signatures.set(key, entry);
    }
    const active = new Set();
    for (const [depth, node] of sample.stack.entries()) {
      if (active.has(node.key)) continue;
      active.add(node.key);
      addFunction(map, node, depth === 0 ? weight : 0, weight, !previous.has(node.key));
    }
    previous = active;
  });
  return { js, commandEncodeMs, queueSubmitMs, stacks: top(signatures, 'ms', 3) };
}

const cpuFields = {
  '帧间隔': f => f.frameIntervalMs, '对应瞬时 FPS': f => 1000 / f.frameIntervalMs,
  '游戏回调 CPU 墙钟': f => f.callbackMs, '模拟': f => f.simulationMs,
  'BOT 与迫击炮（模拟内）': f => f.simulationDetail.botStepMs,
  'Rapier（模拟内，与 BOT 子阶段可能重叠）': f => f.physics.ms,
  '导航（模拟内，与 BOT 子阶段重叠）': f => f.simulationSteps ? f.navigationMs : 0,
  '弹道（模拟内）': f => f.simulationDetail.projectileMs,
  '相机与玩家动画': f => f.cameraAndAnimationMs,
  'BOT 绘制准备（渲染内）': f => f.botPrepareMs,
  '渲染总耗时': f => f.renderMs, '渲染提交（渲染内）': f => f.submitMs,
  '主场景（提交内，含阴影）': f => f.submitCpuPhases?.worldMs,
  '太阳阴影 CPU（主场景内，未刷新为零）': f => f.shadowPass?.passes.filter(p => p.light === 'sun')
    .reduce((total, pass) => total + pass.cpuMs, 0),
  '叠加层（提交内）': f => f.submitCpuPhases?.overlayMs,
  '后处理（提交内）': f => f.submitCpuPhases?.postMs,
  '提交内未归因': f => f.submitCpuPhases && Math.max(0, f.submitMs
    - f.submitCpuPhases.worldMs - f.submitCpuPhases.overlayMs - f.submitCpuPhases.postMs),
  '场景矩阵（提交内）': f => f.benchmarkRendering?.cpu?.sceneUpdateMs,
  '渲染列表与剔除（提交内）': f => f.benchmarkRendering?.cpu?.renderListMs,
  '渲染后与采集尾段': f => f.tailMs,
  '顶层未归因（包含尾段）': f => f.unattributedMs,
};
const cpuLabels = Object.keys(cpuFields);
const traceEventGroups = {
  gc: /(^|[.:])(MinorGC|MajorGC|GC_|V8.GC)|Scavenge|MarkCompact/i,
  render: /^(UpdateLayoutTree|Layout|PrePaint|Paint|Layerize|CompositeLayers|UpdateLayerTree|Commit)$/,
  compositor: /^(DrawFrame|SubmitCompositorFrame|Display::DrawAndSwap|SwapBuffers|RasterTask)$/,
  worker: /^(RunTask|ThreadControllerImpl::RunTask)$/,
};

async function examine(name, totals) {
  const folder = join(directory, name);
  const environment = await read(join(folder, 'environment.json'));
  if (!environment.valid) throw Error('Capture failed validity checks: ' + name);
  const log = await read(join(folder, 'game.json'));
  if (log.frames.some(f => f.buffer.join() !== '1922,1081' || f.worldBuffer.join() !== '1922,1081'))
    throw Error('Capture changed physical buffer size: ' + name);
  if (log.frames.some(f => f.antialias !== 'msaa4' || f.ambientOcclusion !== (environment.page.scenario !== 'no-ssao')
    || f.bloom !== (environment.page.scenario !== 'no-bloom')))
    throw Error('Capture quality differs from the requested scenario: ' + name);
  const profile = await read(join(folder, 'main.cpuprofile'));
  const samples = await indexProfile(profile);
  const marks = new Map();
  const threadNames = new Map(), eventCounts = new Map();
  const eventsToClassify = [];
  const stream = createReadStream(join(folder, 'trace.json.gz')).pipe(createGunzip());
  for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
    if (!/"name":"(?:thread_name|perf:frame:|.*(?:RunTask|AnimationFrame|Layout|Paint|Layerize|Composit|Commit|DrawFrame|SwapBuffers|RasterTask|GC|Scavenge|MarkCompact))/.test(line)) continue;
    const candidate = line.trim().replace(/,$/, '');
    if (!candidate.startsWith('{') || !candidate.endsWith('}')) continue;
    const event = JSON.parse(candidate);
    if (event.name === 'thread_name') threadNames.set(`${event.pid}:${event.tid}`, event.args.name);
    const mark = /^perf:frame:(\d+):(begin|end)$/.exec(event.name ?? '');
    if (mark) {
      const id = Number(mark[1]);
      const item = marks.get(id) ?? {};
      item[mark[2]] = event;
      marks.set(id, item);
    }
    if (event.dur > 0) eventsToClassify.push(event);
  }
  const orderedMarks = [...marks].sort((a, b) => a[0] - b[0]).map(([, value]) => value);
  const begin = orderedMarks.find(x => x.begin)?.begin;
  if (!begin) throw Error('Frame correlation markers missing: ' + name);
  const isMain = event => event.pid === begin.pid && event.tid === begin.tid;
  const profileClockAligned = begin.ts >= profile.startTime - 100000 && begin.ts <= profile.startTime + 10000000
    && orderedMarks.at(-1)?.end?.ts <= profile.endTime + 2000;
  if (!profileClockAligned) throw Error('CPU Profile and trace clock failed validation: ' + name);
  const intervals = { gc: [], render: [], compositor: [], worker: [] };
  const longTasks = [];
  for (const event of eventsToClassify) {
    if (typeof event.dur !== 'number' || event.dur <= 0) continue;
    const main = isMain(event);
    const span = [event.ts, event.ts + event.dur];
    if (main) {
      eventCounts.set(event.name, (eventCounts.get(event.name) ?? 0) + 1);
      if (event.name === 'RunTask' && event.dur >= 50000)
        longTasks.push({ atMs: ms(event.ts - begin.ts), durationMs: ms(event.dur), event: event.name });
      for (const key of ['gc', 'render']) if (traceEventGroups[key].test(event.name)) intervals[key].push(span);
    }
    if (!main && traceEventGroups.compositor.test(event.name)) intervals.compositor.push(span);
    if (!main && event.pid === begin.pid && /DedicatedWorker|WorkerThread/i.test(threadNames.get(`${event.pid}:${event.tid}`) ?? '')
      && traceEventGroups.worker.test(event.name)) intervals.worker.push(span);
  }
  for (const key of Object.keys(intervals)) intervals[key] = union(intervals[key]);
  const uniqueGpu = new Map();
  const gpuObservation = new Map();
  const seen = new Set();
  for (const frame of log.frames) {
    const gpu = frame.benchmarkRendering?.gpu;
    if (gpu && !seen.has(gpu.sampleId)) {
      seen.add(gpu.sampleId);
      uniqueGpu.set(gpu.frameId, gpu.values);
      gpuObservation.set(gpu.frameId, { sampleId: gpu.sampleId, firstObservedFrameId: frame.frameId, ageMs: frame.gpu?.ageMs });
    }
  }
  const gpuValues = {};
  for (const values of uniqueGpu.values()) {
    for (const [key, value] of Object.entries(values)) (gpuValues[key] ??= []).push(value);
  }
  const gpuTotal = new Map();
  for (const frame of log.frames) if (frame.gpu?.ms > 0 && seen.has(frame.gpu.sampleId)) gpuTotal.set(frame.gpu.sampleId, frame.gpu.ms);
  gpuValues.threeRenderTotal = [...gpuTotal.values()];
  const groups = { normal: [], slow: [] };
  const events = [];
  const { frames } = log;
  for (let i = 0; i + 1 < frames.length; i++) {
    const frame = frames[i], next = frames[i + 1];
    const currentMark = marks.get(frame.frameId), nextMark = marks.get(next.frameId);
    if (!currentMark?.begin || !currentMark.end || !nextMark?.begin) continue;
    const start = currentMark.begin.ts, end = nextMark.begin.ts, callbackEnd = currentMark.end.ts;
    const group = next.frameIntervalMs >= 20 ? 'slow'
      : next.frameIntervalMs <= 10.5 && end - start <= 10500 && frame.callbackMs <= 10.5 ? 'normal' : null;
    if (group) groups[group].push({ ...frame, frameIntervalMs: next.frameIntervalMs });
    const detail = attribute(samples, start, end, group ? totals[group] : new Map());
    const threadGap = nextMark.begin.tts - currentMark.end.tts;
    const threadCallback = currentMark.end.tts - currentMark.begin.tts;
    events.push({ run: name, frameId: frame.frameId, nextFrameId: next.frameId, atMs: ms(start - begin.ts),
      rafIntervalMs: next.frameIntervalMs, actualIntervalMs: ms(end - start),
      callbackMs: frame.callbackMs, simulationMs: frame.simulationMs, botMs: frame.simulationDetail.botStepMs,
      physicsMs: frame.physics.ms, submitMs: frame.submitMs, afterCallbackMs: ms(end - callbackEnd),
      afterCallbackThreadCpuMs: Number.isFinite(threadGap) ? ms(threadGap) : null,
      callbackThreadCpuMs: Number.isFinite(threadCallback) ? ms(threadCallback) : null,
      rafCallbackDelayMs: next.callbackStartMs - next.rafAtMs,
      unattributedCallbackMs: frame.unattributedMs, jsMs: detail.js, stacks: detail.stacks,
      commandEncodeSampleMs: detail.commandEncodeMs, queueSubmitSampleMs: detail.queueSubmitMs,
      shadowUpdated: frame.shadowUpdated, gpu: uniqueGpu.get(frame.frameId) ?? null,
      gpuObservation: gpuObservation.get(frame.frameId) ?? null,
      gcMs: overlap(intervals.gc, start, end), mainRenderMs: overlap(intervals.render, start, end),
      compositorMs: overlap(intervals.compositor, start, end), workerScheduledMs: overlap(intervals.worker, start, end),
      worker: frame.simulationDetail.perception.batchesThisFrame });
  }
  const last = orderedMarks.at(-1).end.ts;
  attribute(samples, begin.ts, last, totals.all);
  const workerProfiles = [];
  for (const worker of environment.workers ?? []) {
    const p = await read(join(folder, worker.file));
    const samples = await indexProfile(p);
    const functions = new Map();
    const { js } = attribute(samples, Math.max(begin.ts, p.startTime), Math.min(last, p.endTime), functions);
    workerProfiles.push({ ...worker, js, top: top(functions, 'selfMs', 12)
      .filter(entry => !/^\((idle|program|root|garbage collector)\)$/.test(entry.name)).slice(0, 5) });
  }
  const csvFields = ['frameId', 'nextFrameId', 'atMs', 'rafIntervalMs', 'actualIntervalMs', 'callbackMs',
    'callbackThreadCpuMs', 'simulationMs', 'botMs', 'physicsMs', 'submitMs', 'unattributedCallbackMs', 'jsMs',
    'commandEncodeSampleMs', 'queueSubmitSampleMs', 'gcMs', 'mainRenderMs', 'compositorMs', 'workerScheduledMs',
    'afterCallbackMs', 'afterCallbackThreadCpuMs', 'rafCallbackDelayMs', 'shadowUpdated', 'gpu', 'gpuObservation'];
  const csvCell = v => v == null ? '' : typeof v === 'object' ? '"' + JSON.stringify(v).replaceAll('"', '""') + '"' : String(v);
  await writeFile(join(folder, 'correlated-frames.csv'), [csvFields.join(','),
    ...events.map(event => csvFields.map(key => csvCell(event[key])).join(','))].join('\n') + '\n');
  const batches = frames.flatMap(f => f.simulationDetail.perception.batchesThisFrame?.completed ?? []);
  const dispatches = frames.flatMap(f => f.simulationDetail.perception.batchesThisFrame?.dispatches ?? []);
  const workerTiming = Object.fromEntries(['computeMs', 'startDelayMs', 'replyDelayMs', 'idleSincePreviousMs']
    .map(key => [key, columns(batches.map(batch => batch[key]))]));
  const fallbackCounts = {};
  for (const frame of frames) for (const [key, count] of Object.entries(frame.simulationDetail.perception.batchesThisFrame?.fallbacks ?? {}))
    fallbackCounts[key] = (fallbackCounts[key] ?? 0) + count;
  const pickFields = group => Object.fromEntries(Object.entries(cpuFields).map(([key, fn]) => [key, columns(group.map(fn))]));
  const framesById = new Map(frames.map(frame => [frame.frameId, frame]));
  const bestDecile = [...events].sort((a, b) => a.actualIntervalMs - b.actualIntervalMs)
    .slice(0, Math.ceil(events.length * .1)).map(event => framesById.get(event.frameId));
  return { name, scenario: environment.page.scenario, frameCount: frames.length, markerCount: marks.size, environment,
    profileSeconds: (profile.endTime - profile.startTime) / 1e6,
    simulationRange: [frames[0].simulationTime, frames.at(-1).simulationTime],
    counts: {
      simulationSteps: frames.reduce((total, frame) => total + frame.simulationSteps, 0),
      rapierSteps: frames.reduce((total, frame) => total + frame.physics.steps, 0),
      drawCalls: frames.reduce((total, frame) => total + frame.calls, 0),
    },
    fps: 1000 / mean(frames.map(f => f.frameIntervalMs)), cpu: pickFields(frames),
    normal: pickFields(groups.normal), slow: pickFields(groups.slow), bestDecile: pickFields(bestDecile),
    normalCount: groups.normal.length, slowCount: groups.slow.length,
    gpu: Object.fromEntries(Object.entries(gpuValues).map(([key, list]) => [key, columns(list)])),
    gpuReadbackAge: columns([...gpuObservation.values()].map(v => v.ageMs)),
    events, longTasks, workerProfiles, batches, dispatches, workerTiming, fallbackCounts,
    scheduling: Object.fromEntries(['actualIntervalMs','afterCallbackMs','afterCallbackThreadCpuMs','callbackThreadCpuMs','rafCallbackDelayMs',
      'gcMs','mainRenderMs','compositorMs','workerScheduledMs','commandEncodeSampleMs','queueSubmitSampleMs'].map(key => [key, columns(events.map(f => f[key]))])),
    traceCounts: Object.fromEntries([...eventCounts].filter(([name]) => /AnimationFrame|Layout|Paint|GC|RunTask/.test(name))),
  };
}

const totals = { all: new Map(), normal: new Map(), slow: new Map() };
let runs;
const controls = [];
const callCounts = [];
try {
  const valid = [];
  for (const child of (await readdir(directory, { withFileTypes: true })).filter(x => x.isDirectory()).map(x => x.name).sort()) {
    if (child.startsWith('rejected-')) continue;
    try {
      const candidate = await read(join(directory, child, 'environment.json'));
      if (candidate.valid && candidate.captureMode === 'call-counts') {
        callCounts.push({ name: child, seconds: candidate.recordMs / 1000, folder: join(directory, child) });
      } else if (candidate.valid && candidate.captureMode === 'game-only') {
        const log = await read(join(directory, child, 'game.json'));
        controls.push({ name: child, fps: 1000 / mean(log.frames.map(frame => frame.frameIntervalMs)),
          interval: columns(log.frames.map(frame => frame.frameIntervalMs)),
          callback: columns(log.frames.map(frame => frame.callbackMs)) });
      } else if (candidate.valid) valid.push(child);
    } catch {}
  }
  if (!valid.length) throw Error('No valid captures found');
  runs = [];
  for (const name of valid) {
    console.log('Analyzing ' + name);
    const result = await examine(name, name.startsWith('baseline-') ? totals :
      { all: new Map(), normal: new Map(), slow: new Map() });
    runs.push(result);
  }
  for (const capture of callCounts) capture.mapped = await mapCallCounts(capture, top(totals.all, 'selfMs', 40));
} finally { await vite.close(); }
const baseline = runs.filter(run => run.scenario === 'baseline');
const analysisRuns = baseline.length ? baseline : runs;
const ranked = top(totals.all, 'selfMs', 40).filter(entry => !/^\((root|idle|program|garbage collector)\)$/.test(entry.name)).slice(0, 20);
for (const entry of ranked) {
  const get = group => [...totals[group].values()].find(other => label(other) === label(entry) && other.column === entry.column);
  entry.normalSelfMs = get('normal')?.selfMs ?? 0;
  entry.slowSelfMs = get('slow')?.selfMs ?? 0;
  entry.preciseCallCounts = callCounts.map(capture => {
    const candidates = capture.mapped.filter(x => x.name === entry.name && x.file === entry.file
      && Math.abs(x.line - entry.line) <= 2).sort((a, b) => Math.abs(a.line - entry.line) - Math.abs(b.line - entry.line));
    return { run: capture.name, count: candidates.length === 1 ? candidates[0].count : null };
  });
}
const worst = analysisRuns.flatMap(r => r.events).sort((a, b) => b.rafIntervalMs - a.rafIntervalMs).slice(0, 20);
const focusedWaits = analysisRuns.flatMap(r => r.events).filter(f => f.rafIntervalMs >= 20 && f.callbackMs <= 8);
const longGaps = analysisRuns.flatMap(r => r.events).filter(f => f.afterCallbackMs >= 10);
const summary = { runs: runs.map(({ events, ...run }) => run), controls, callCounts, topFunctions: ranked, worst,
  focusedWaits: { count: focusedWaits.length, worst: focusedWaits.sort((a, b) => b.rafIntervalMs - a.rafIntervalMs).slice(0, 20) },
  longGaps: { count: longGaps.length, worst: longGaps.sort((a, b) => b.afterCallbackMs - a.afterCallbackMs).slice(0, 20) } };
await writeFile(join(directory, 'analysis.json'), JSON.stringify(summary, null, 2));

const env = analysisRuns[0].environment;
const display = [env.displayControllers].flat().filter(Boolean)
  .map(d => `${d.Name} ${d.CurrentHorizontalResolution}×${d.CurrentVerticalResolution} @ ${d.CurrentRefreshRate} Hz`).join('；');
const rangeText = values => {
  const valid = values.filter(Number.isFinite);
  if (!valid.length) return '—';
  const low = Math.min(...valid), high = Math.max(...valid);
  return low === high ? fmt(low) : `${fmt(low)}–${fmt(high)}`;
};
const cpuMedian = key => rangeText(analysisRuns.map(r => r.cpu[key]?.p50));
const gpuMedian = key => rangeText(analysisRuns.map(r => r.gpu[key]?.p50));
const quantile = (key, q) => rangeText(analysisRuns.map(r => r.scheduling[key]?.[q]));
const caseResults = runs.filter(r => r.scenario !== 'baseline');
const matchedInitial = analysisRuns.every(r => JSON.stringify(r.environment.page.initial) === JSON.stringify(env.page.initial));
const diagnosis = f => {
  if (f.gcMs >= 4) return 'Trace 见到明显 GC 停顿，需与同窗游戏提交、模拟分别考虑。';
  if (f.callbackMs >= f.actualIntervalMs * .65) return f.simulationMs > f.submitMs
    ? '游戏回调占据大部分窗口，模拟是较大的阶段。'
    : '游戏回调占据大部分窗口，渲染提交是较大的阶段。';
  if (f.afterCallbackMs > 10 && (f.afterCallbackThreadCpuMs ?? Infinity) < f.afterCallbackMs / 2)
    return '回调结束后仍有较长间隔，主线程 CPU 时钟只走了一小部分。需要呈现时序或 OS 调度记录才能区分等待原因。';
  return '可见工作分布在多个阶段，现有采样不足以确认单一触发点。';
};
const report = [
  '# PUSH 性能基准与瓶颈报告', '',
  '## 结论与优化顺序', '',
  `本次基线为 **${rangeText(analysisRuns.map(r => r.fps))} FPS**。100 FPS 的 10 ms 预算被 **游戏模拟和渲染提交共同吃完**。回调墙钟中位数 ${cpuMedian('游戏回调 CPU 墙钟')} ms，模拟 ${cpuMedian('模拟')} ms，渲染提交 ${cpuMedian('渲染提交（渲染内）')} ms。以下优先级只针对本次固定 PUSH 场景，正式游戏未应用优化。`, '',
  `1. **BOT 决策、掩体搜索和查询（高可信度）**。BOT/迫击炮子段中位数 ${cpuMedian('BOT 与迫击炮（模拟内）')} ms。CPU 栈集中在 \`RangeCombat.stepBots\`、\`stepCqbBot\`、\`findShelter\` 和 \`arena.isRoad\`。\`isRoad\` 在候选点检查时扫描道路列表。下一次验证可以为道路命中改用空间查询，保持命中结果与原函数逐点一致。Rapier World.step 中位数只有 ${cpuMedian('Rapier（模拟内，与 BOT 子阶段可能重叠）')} ms。另有 Rapier 射线/形状查询成本记在调用它们的游戏系统下。`,
  `2. **Three.js 世界通道 CPU（高可信度）**。世界通道中位数 ${cpuMedian('主场景（提交内，含阴影）')} ms，场景矩阵更新约 ${cpuMedian('场景矩阵（提交内）')} ms。关键路径包括 \`Object3D.updateMatrixWorld\`、\`Matrix4.compose\` 和 \`Renderer._renderObjectDirect\`。应分别量化减少遍历对象和减少 draw/绑定提交的收益。`,
  `3. **SSAO 和主渲染 GPU（通道耗时高可信度，整帧效果的因果置信度取决于对照）**。SSAO P50 为 ${gpuMedian('ssao')} ms，主渲染为 ${gpuMedian('world')} ms。 GPU 执行接近 10 ms 时可能限制渲染余量，先参照独立对照再决定优化优先级。`,
  `4. **浏览器、GC 和 Worker（影响取决于帧）**。常态回调结束到下个实际回调的间隔中位数 ${quantile('afterCallbackMs','p50')} ms，主线程当中实际使用 ${quantile('afterCallbackThreadCpuMs','p50')} ms。尖峰逐帧处理，因果不明的间隔需要 Chromium Frame Timeline 与 Windows Present/ETW 的同窗对照。感知 Worker 的计算和回包延迟单列，主线程 CPU Profile 中没有同步等待它们的强证据。`, '',
  ...caseResults.map(r => `单变量 \`${r.scenario}\` 的独立一轮为 **${fmt(r.fps)} FPS**，回调 P50 ${fmt(r.cpu['游戏回调 CPU 墙钟'].p50)} ms，Three.js GPU P50 ${fmt(r.gpu.threeRenderTotal?.p50)} ms。此为一次对照，结论适用于相同路线与画质设定。`),
  '', '## 环境与复现', '',
  `原始配置为 80 名存活 BOT，1922×1081，100 FPS 目标，High 阴影、MSAA 4×、SSAO、Bloom 和锐化。地图种子为 \`${analysisRuns[0].environment.page.initial ? 'ab54f88f3fc96ee0' : '?'}\`。固定开局日照时间为 224 秒。每 1.5 秒循环右移、左移、前进、后退，并按模拟时间转动视角。BOT 决策、枪火、导航及物理均运行，基准关闭玩家与预置 BOT 的生命伤害以保持 80 个活体。固定路线不扣动玩家扳机，入口不解锁音频。`,
  '', `基线各轮的初始玩家和 BOT 快照${matchedInitial ? '完全一致' : '存在差异'}。渲染缓冲区由 CDP 固定，实际窗口大小与显示缩放记录在环境文件中。每轮独立新建浏览器配置。现场地图随正常游戏逻辑运行。`,
  '', `Chromium ${env.browser.product}。采集主机为 ${env.host?.cpu ?? cpus()[0]?.model ?? '未知 CPU'}、${env.page.logicalCores} 个逻辑处理器、${fmt((env.host?.memoryBytes ?? totalmem())/1024**3)} GiB 内存。WebGPU 适配器 \`${JSON.stringify(env.page.adapter)}\`，浏览器 GPU \`${env.system.gpu.auxAttributes?.glRenderer}\`，空载 rAF P50 为 ${fmt(env.page.idleRafMs[0])} ms（约 ${fmt(1000 / env.page.idleRafMs[0])} Hz）。ANGLE 字符串是 Chromium 的 GL 渲染器信息，当前采集未单独暴露 Dawn 的底层原生 API 枚举。`,
  '', `Windows 显示控制器 ${display || '未取得'}。实际浏览器窗口 ${env.window.bounds.width}×${env.window.bounds.height}，Canvas 和世界通道均逐帧验收为 1922×1081。CDP 记录的 GPU timestamp-query 功能为 ${env.page.timestampQuery ? '启用' : '不可用'}。`,
  '', '## 各轮结果', '',
  '| 轮次 | 预热/记录 | 平均 FPS | 帧间隔 P50/P95/P99 ms | 回调 CPU P50/P95/P99 ms | Three.js GPU P50/P95/P99 ms | ≥20 ms |',
  '|---|---:|---:|---:|---:|---:|---:|',
  ...runs.map(r => `| ${r.name} | ${r.environment.warmMs/1000}/${r.environment.recordMs/1000}s | ${fmt(r.fps)} | ${stats(r.cpu['帧间隔'])} | ${stats(r.cpu['游戏回调 CPU 墙钟'])} | ${r.gpu.threeRenderTotal ? stats(r.gpu.threeRenderTotal) : '—'} | ${r.slowCount}/${r.frameCount} |`),
  '', ...controls.map(control => `关闭浏览器 Trace 和 CPU Profile、保留相同游戏诊断的探针 **${control.name}** 为 ${fmt(control.fps)} FPS。帧间隔 ${stats(control.interval)} ms，回调 CPU ${stats(control.callback)} ms。 [游戏日志](./${control.name}/game.json)`),
  '', '实验对照应和各轮基线的波动一起看。独立重跑的路线由同一脚本控制，Worker 回包时机和实战状态仍可能分歧。',
  '', '## CPU 系统分布', '',
  '下表各列是中位数 / P95 / P99（ms），瞬时 FPS 行除外。有嵌套标记的阶段不可和父阶段相加。正常帧要求下一次 rAF 间隔、实际回调间隔和本帧 CPU 回调都 ≤10.5 ms。慢帧以报告中的 rAF 间隔 ≥20 ms 为准，归因用的是该间隔之前开始的回调。提交内未归因计入共用计时和调度等未划分部分。', '',
];
for (const r of analysisRuns) {
  report.push(`### ${r.name}`, '', `实际达标样本 ${r.normalCount} 帧，慢帧 ${r.slowCount} 帧。追踪窗内游戏固定模拟步 ${r.counts.simulationSteps} 次、Rapier World.step ${r.counts.rapierSteps} 次、渲染 Draw Call ${r.counts.drawCalls} 次。`, '',
    '| 指标 | 全部 | 达标 | 最快 10% | 慢帧 |', '|---|---:|---:|---:|---:|',
    ...cpuLabels.map(k => `| ${k} | ${stats(r.cpu[k])} | ${stats(r.normal[k])} | ${stats(r.bestDecile[k])} | ${stats(r.slow[k])} |`), '');
}
report.push('## GPU 通道', '', '仅统计实际取得时间戳的通道，按采样 ID 去重并归回提交时的帧 ID。阴影只在刷新帧存在。后期通道有各自采样数量。GPU 与 CPU 并行。', '',
  '| 轮次 | 通道 | 样本数 | P50/P95/P99 ms |', '|---|---|---:|---:|',
  ...runs.flatMap(r => Object.entries(r.gpu).map(([k,v]) => `| ${r.name} | ${k} | ${v.n} | ${stats(v)} |`)), '',
  ...runs.map(r => `- ${r.name} 首次见到 GPU 结果的样本年龄 ${stats(r.gpuReadbackAge)} ms。该长度包含异步查询回读和主线程收取结果的延迟。`), '',
  '## JavaScript CPU Profile 前 20', '',
  'Self 与 Total 来自 1 ms CDP 采样估计。Total 为栈内累计并按同一函数去重。采样入口是连续采样段中栈出现的次数。Precise Coverage 单独重跑获得调用次数，该模式会影响 V8 优化，不与基线耗时做除法。原生、WASM 和源码映射有歧义的函数显示未匹配。Performance.mark 属于本次关联采集工具，其成本保留在排行。', '',
  ...callCounts.map(capture => `- ${capture.name} 计数窗 ${capture.seconds} 秒。帧回调与模拟步计数交叉校验${capture.verified ? '通过' : '未通过，原始覆盖计数不用于排行表'}，结果 \`${JSON.stringify(capture.crossCheck)}\`。 [原始调用计数与脚本](./${capture.name}/call-counts.json)`),
  '', '| 函数与位置 | Self ms | Total ms | 自身样本 | 采样入口 | 独立覆盖计数 | 正常/慢帧 Self ms |',
  '|---|---:|---:|---:|---:|---:|---:|',
  ...ranked.map(f => `| ${md(label(f))}${f.mapped ? '' : '（生成位置）'} | ${fmt(f.selfMs)} | ${fmt(f.totalMs)} | ${f.samples} | ${f.sampledEntries} | ${f.preciseCallCounts.map(x => x.count ?? '—').join(' / ') || '—'} | ${fmt(f.normalSelfMs)} / ${fmt(f.slowSelfMs)} |`), '',
  '## 最严重的 20 个掉帧', '',
  '时间窗从本帧开始到下一个回调开始。JS 来自主线程采样，渲染/GC/合成/Worker 是 Trace 区间并集，不能相加。回调后间隔包含浏览器工作、其他任务、调度等待与未观测时间。GPU 样本缺失时显示未采样。',
  '', '| 轮次/帧 | rAF / 实际间隔 | 回调墙钟 / 线程 CPU | JS | 模拟/提交 | GC | 主线程渲染 | 合成 | Worker | 回调后墙钟 / 线程 CPU | GPU |',
  '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|',
  ...worst.map(f => `| ${f.run}/${f.frameId} | ${fmt(f.rafIntervalMs)} / ${fmt(f.actualIntervalMs)} | ${fmt(f.callbackMs)} / ${fmt(f.callbackThreadCpuMs)} | ${fmt(f.jsMs)} | ${fmt(f.simulationMs)} / ${fmt(f.submitMs)} | ${fmt(f.gcMs)} | ${fmt(f.mainRenderMs)} | ${fmt(f.compositorMs)} | ${fmt(f.workerScheduledMs)} | ${fmt(f.afterCallbackMs)} / ${fmt(f.afterCallbackThreadCpuMs)} | ${f.gpu ? md(JSON.stringify(f.gpu)) : '未采样'} |`),
  '', ...worst.flatMap(f => [`### ${f.run} 帧 ${f.frameId}（${fmt(f.atMs)} ms）`, '', diagnosis(f), '',
    ...(f.stacks.length ? f.stacks.map(s => `- ${fmt(s.ms)} ms · ${s.stack}`) : ['- 窗口内没有可定位的 JS 栈。']), '']),
  '## 浏览器调度和 Worker', '',
  `基准中共有 ${focusedWaits.length} 个 ≥20 ms 的 rAF 间隔，其前一游戏回调 ≤8 ms。另有 ${longGaps.length} 个回调结束到下一个实际回调 ≥10 ms 的间隔。这两类窗口和其 Trace 区间保存在 analysis.json。单凭时间差无法判断错过 VSync、Browser/GPU 队列等待或 OS 调度的因果关系。`, '',
  ...analysisRuns.map(r => `- ${r.name} 主线程长任务 ${r.longTasks.length} 个，rAF 对齐帧标记 ${r.markerCount} 个，独立 Worker CPU Profile ${r.workerProfiles.length} 个，感知派发/完成 ${r.dispatches.length}/${r.batches.length}。`),
  '', '| 轮次 | Worker 计算 | 派发到开始 | 结束到主线程收到 | 实际回调间隔 | rAF 时间戳到回调开始 | 回调后主线程 CPU |',
  '|---|---:|---:|---:|---:|---:|---:|',
  ...analysisRuns.map(r => `| ${r.name} | ${stats(r.workerTiming.computeMs)} | ${stats(r.workerTiming.startDelayMs)} | ${stats(r.workerTiming.replyDelayMs)} | ${stats(r.scheduling.actualIntervalMs)} | ${stats(r.scheduling.rafCallbackDelayMs)} | ${stats(r.scheduling.afterCallbackThreadCpuMs)} |`),
  '', ...analysisRuns.map(r => `- ${r.name} 感知回退计数 \`${JSON.stringify(r.fallbackCounts)}\`。`),
  '', ...analysisRuns.flatMap(r => r.workerProfiles.map(w => `- ${r.name} Worker ${w.url.split('/').at(-1)} · 可识别脚本栈约 ${fmt(w.js)} ms · ${w.top.slice(0, 3).map(f => label(f) + ' · ' + fmt(f.selfMs) + ' ms').join('；') || '1 ms 采样未命中可识别函数'}。`)),
  '', '下列底层命令编码与队列提交是主线程 Profile 中可见的原生接口采样子集。归零的分位数可能表示采样没命中。它们已经包含在渲染提交内。',
  '', '| 轮次 | 原生编码采样 ms | GPUQueue.submit 采样 ms |', '|---|---:|---:|',
  ...analysisRuns.map(r => `| ${r.name} | ${stats(r.scheduling.commandEncodeSampleMs)} | ${stats(r.scheduling.queueSubmitSampleMs)} |`),
  '', '## 原始记录', '',
  ...runs.map(r => `- ${r.name} · [环境](./${r.name}/environment.json) · [游戏日志](./${r.name}/game.json) · [逐帧关联 CSV](./${r.name}/correlated-frames.csv) · [主线程 CPU Profile](./${r.name}/main.cpuprofile) · [Chromium Trace](./${r.name}/trace.json.gz)${r.workerProfiles.map(w => ` · [Worker](./${r.name}/${w.file})`).join('')}`),
  '', '机器可读归因和 Worker 批次明细见 [analysis.json](./analysis.json)。',
);
await writeFile(join(directory, 'report.md'), report.join('\n') + '\n');
