import '../../src/style.css';
import { prepareBattlefield } from '../../src/battlefield';
import { loadSettings } from '../../src/settings';
import { mapNames, presets, type MapId } from '../../src/config';

async function start() {
  // This module is only served by the benchmark runner. The ordinary game entry is untouched.
  let state = 12345;
  Math.random = () => ((state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296);
  const params = new URLSearchParams(location.search);
  const scenario = params.get('case') ?? 'baseline';
  const manual = scenario === 'sim-worker-manual';
  const webglCheck = scenario === 'webgl-check';
  const map = (params.get('map') ?? 'push') as MapId;
  if (!Object.hasOwn(mapNames, map)) throw new Error('Unknown benchmark map');
  if (manual && map !== 'push') throw new Error('手动 Worker 测试仅支持 PUSH');
  const overlay = document.querySelector<HTMLElement>('#overlay')!;
  const showPage = (id: string) => {
    overlay.dataset.page = id;
    for (const panel of overlay.querySelectorAll<HTMLElement>(':scope > .panel')) panel.hidden = panel.id !== id;
  };
  const loadingStage = document.querySelector<HTMLElement>('#loading-stage')!;
  if (manual) showPage('loading-menu');
  const settings = loadSettings();
  Object.assign(settings, {
    renderer: webglCheck ? 'legacy' : 'modern', preset: 'high', scale: 1, showFps: true,
    power: 'high-performance', lod: true, characterLodDistance: 100, lightingDistance: 100,
    antialias: 'msaa4', sharpen: true, ambientOcclusion: scenario !== 'no-ssao',
    bloom: scenario !== 'no-bloom', shadows: scenario === 'no-sun' ? 'off' : 'high', anisotropy: 8,
  });
  const timestamps: number[] = [];
  for (let i = 0; i < 100; i++) timestamps.push(await new Promise(requestAnimationFrame));
  const idleRafMs = timestamps.slice(1).map((t, i) => t - timestamps[i]).sort((a, b) => a - b);
  const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
  canvas.style.cssText = 'display:block; width:1922px; height:1081px';
  const visibility: { at: number; state: string; focused: boolean }[] = [];
  const logVisibility = () => visibility.push({ at: performance.now(), state: document.visibilityState, focused: document.hasFocus() });
  for (const event of ['visibilitychange', 'blur', 'focus']) window.addEventListener(event, logVisibility);
  logVisibility();
  const createSimulationProbe = manual || scenario === 'sim-worker' || scenario === 'sim-worker-check'
    ? (await import('./push-simulation-probe')).createPushSimulationProbe : undefined;
  const battle = await prepareBattlefield(canvas, settings, map, map === 'random' || map === 'push' ? 'ab54f88f3fc96ee0' : '',
    (step, message) => {
      document.title = `${map} benchmark · ${message}`;
      if (manual) {
        loadingStage.textContent = message;
        document.querySelector<HTMLProgressElement>('#loading-progress')!.value = step;
      }
    }, '基准测试',
    undefined, undefined, { environmentTime: 224, displayIntervalMs: idleRafMs[49], viewport: [1922, 1081],
      replayBots: scenario === 'bot-replay', createSimulationProbe, manualInput: manual });
  const renderer = battle.rendering.renderer;
  if (battle.rendering.backend !== (webglCheck ? 'webgl2' : 'webgpu')) throw new Error('Requested graphics backend unavailable');
  const device = 'backend' in renderer
    ? (renderer.backend as unknown as { device?: { adapterInfo: Record<string, string | boolean>; features: Set<string> } }).device
    : undefined;
  const info = device?.adapterInfo ?? {};
  if (info.isFallbackAdapter || /swiftshader|llvmpipe|software|warp/i.test(`${info.vendor} ${info.architecture} ${info.description}`))
    throw new Error('Software WebGPU adapter rejected');
  battle.rendering.benchmarkViewport = [1922, 1081];
  if (manual) {
    showPage('pause-menu');
    const title = document.querySelector<HTMLElement>('#pause-title')!;
    const enter = document.querySelector<HTMLButtonElement>('#enter')!;
    title.textContent = 'PUSH · Worker 手动测试';
    enter.textContent = '进入战场';
    enter.onclick = () => { void battle.play(); };
    for (const item of document.querySelectorAll<HTMLButtonElement>('#pause-menu nav button')) {
      if (item !== enter) item.hidden = true;
    }
    document.querySelector<HTMLElement>('#pause-status')!.textContent = 'WASD 移动，鼠标转向，右键瞄准，左键开火，Esc 暂停。';
    window.addEventListener('pagehide', () => battle.dispose(), { once: true });
  } else battle.benchmark!.start();
  document.title = manual ? 'PUSH · Worker 手动测试' : `${map} hardware benchmark`;
  return {
    exercise: () => battle.benchmark!.exercise(),
    record: () => { performance.mark('perf:capture:start'); battle.benchmark!.record(); },
    stop: () => { performance.mark('perf:capture:stop'); return battle.benchmark!.stop(); },
    info: () => ({
      map, scenario, settings, profile: presets.high, initial: battle.benchmark!.initial,
      backend: battle.rendering.backendLabel, adapter: Object.fromEntries(
        ['vendor', 'architecture', 'device', 'description', 'isFallbackAdapter'].map(k => [k, info[k] ?? null])),
      timestampQuery: device?.features.has('timestamp-query') ?? false,
      userAgent: navigator.userAgent, timeOrigin: performance.timeOrigin, now: performance.now(),
      visible: !document.hidden, focused: document.hasFocus(), visibility,
      screen: [screen.width, screen.height], viewport: [innerWidth, innerHeight],
      dpr: devicePixelRatio, buffer: [canvas.width, canvas.height],
      idleRafMs: [idleRafMs[49], idleRafMs[94]], logicalCores: navigator.hardwareConcurrency,
    }),
  };
}

const benchmark = start();
Object.assign(window, { performanceBenchmark: benchmark });
if (new URLSearchParams(location.search).get('case') === 'sim-worker-manual')
  void benchmark.catch(error => {
    document.querySelector<HTMLElement>('#loading-stage')!.textContent = String(error);
  });
