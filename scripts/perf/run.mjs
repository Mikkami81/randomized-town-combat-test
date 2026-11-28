import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { once } from 'node:events';
import { cpus, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';

const args = Object.fromEntries(process.argv.slice(2).map(arg => arg.replace(/^--/, '').split('=')));
const count = Number(args.rounds ?? 3);
const firstRound = Number(args.start ?? 1);
const warmMs = Number(args.warm ?? 30) * 1000;
const recordMs = Number(args.record ?? 60) * 1000;
const expectedRefreshHz = args['refresh-hz'] === undefined ? undefined : Number(args['refresh-hz']);
const scenario = args.case ?? 'baseline';
const requestedMap = args.map ?? 'push';
const captureMode = args.capture ?? 'full';
const fullCapture = captureMode === 'full';
const countCalls = captureMode === 'call-counts';
if (!['baseline', 'bot-replay', 'sim-worker', 'sim-worker-check', 'webgl-check', 'no-sun', 'no-ssao', 'no-bloom', 'exercise'].includes(scenario) ||
  (['bot-replay', 'sim-worker', 'sim-worker-check', 'webgl-check'].includes(scenario) && requestedMap !== 'push') ||
  !['full', 'game-only', 'call-counts'].includes(captureMode) ||
  !Number.isInteger(count) || count < 1 || !Number.isInteger(firstRound) || firstRound < 1 || firstRound > count ||
  !Number.isFinite(warmMs) || warmMs < 0 ||
  (expectedRefreshHz !== undefined && (!Number.isFinite(expectedRefreshHz) || expectedRefreshHz <= 0)) ||
  !Number.isFinite(recordMs) || recordMs < 1 || recordMs > 120000)
  throw new Error('Usage: node scripts/perf/run.mjs [--rounds=3] [--warm=30] [--record=60] [--case=baseline] [--out=...]');
const output = resolve(args.out ?? `diagnostics/perf-${new Date().toISOString().replace(/[:.]/g, '-')}`);
await mkdir(output, { recursive: true });

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function within(promise, ms, label) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(label + ' timed out')), ms);
    })]);
  } finally { clearTimeout(timer); }
}
const save = (file, value) => writeFile(file, JSON.stringify(value, null, 2));
const categories = 'toplevel,devtools.timeline,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.frame,blink.user_timing,v8,gpu,benchmark';
const index = (await readFile('index.html', 'utf8')).replace('/src/main.ts', '/scripts/perf/entry.ts');
const vite = await createServer({
  plugins: [{ name: 'benchmark-entry', configureServer(server) {
    server.middlewares.use('/__benchmark', async (request, response, next) => {
      try {
        response.setHeader('Content-Type', 'text/html');
        response.end(await server.transformIndexHtml('/__benchmark', index));
      } catch (error) { next(error); }
    });
  } }],
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
});
const executable = args.browser ?? process.env.COVERLAB_BROWSER ??
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
let displayControllers = null;
if (process.platform === 'win32') {
  try {
    displayControllers = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command',
      'Get-CimInstance Win32_VideoController | Select-Object Name,CurrentRefreshRate,CurrentHorizontalResolution,CurrentVerticalResolution,DriverVersion | ConvertTo-Json -Compress'],
    { encoding: 'utf8', windowsHide: true, timeout: 10000 }));
  } catch { /* rAF cadence is measured independently anyway. */ }
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.next = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      const callback = this.pending.get(message.id);
      if (callback) {
        this.pending.delete(message.id);
        if (message.error) callback.reject(Error(message.error.message));
        else callback.resolve(message.result);
      }
      for (const listener of this.listeners.get(message.method) ?? []) listener(message.params, message.sessionId);
    });
    ws.addEventListener('close', () => {
      for (const callback of this.pending.values()) callback.reject(Error('CDP socket closed'));
      this.pending.clear();
    });
  }

  on(method, callback) {
    const listeners = this.listeners.get(method) ?? [];
    listeners.push(callback);
    this.listeners.set(method, listeners);
  }

  call(method, params = {}, sessionId) {
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(Error(`CDP timeout in ${method}`));
      }, 120000);
      this.pending.set(id, {
        resolve: value => { clearTimeout(timeout); resolve(value); },
        reject: error => { clearTimeout(timeout); reject(error); },
      });
      try { this.ws.send(JSON.stringify({ id, method, params, sessionId })); }
      catch (error) {
        clearTimeout(timeout);
        this.pending.delete(id);
        reject(error);
      }
    });
  }
}

async function readTrace(cdp, handle, pathname) {
  const file = createWriteStream(pathname);
  try {
    for (;;) {
      const { data, base64Encoded, eof } = await cdp.call('IO.read', { handle, size: 1024 * 1024 });
      if (data && !file.write(base64Encoded ? Buffer.from(data, 'base64') : data)) await once(file, 'drain');
      if (eof) break;
    }
    file.end();
    await once(file, 'finish');
  } finally {
    file.destroy();
    await cdp.call('IO.close', { handle });
  }
}

function browserProcesses() {
  if (process.platform !== 'win32') {
    return execFileSync('ps', ['-eo', 'pid=,ppid=,lstart=,args='], { encoding: 'utf8' }).trim().split('\n')
      .map(line => line.trim().match(/^(\d+)\s+(\d+)\s+(.{24})\s+(.*)$/)).filter(Boolean)
      .map(([, pid, parent, started, command]) => ({ pid: +pid, parent: +parent, started, command }));
  }
  return JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command',
    '@(Get-CimInstance Win32_Process | ForEach-Object { @{pid=$_.ProcessId; parent=$_.ParentProcessId; started="$($_.CreationDate.Ticks)"; command=$_.CommandLine} }) | ConvertTo-Json -Compress'],
  { encoding: 'utf8', windowsHide: true, timeout: 10000, maxBuffer: 8 * 1024 * 1024 }));
}

function trackBrowser(pid, profileDir) {
  const owned = new Map();
  const scan = () => {
    const processes = [].concat(browserProcesses());
    const known = process => owned.get(process.pid) === process.started;
    const marker = profileDir.toLowerCase();
    for (const process of processes) {
      if (process.command?.toLowerCase().includes(marker) || process.pid === pid && !owned.has(pid)) {
        owned.set(process.pid, process.started);
      }
    }
    // Walk descendants even if CIM returned children before their parents.
    let previous;
    do {
      previous = owned.size;
      const parents = new Set(processes.filter(known).map(process => process.pid));
      for (const process of processes) if (parents.has(process.parent)) owned.set(process.pid, process.started);
    } while (previous !== owned.size);
    return processes.filter(known).map(process => process.pid);
  };
  return { scan, owned };
}

async function runRound(index, port, map) {
  const folder = join(output, `${requestedMap === 'push' ? '' : map + '-'}${scenario}${fullCapture ? '' : '-' + captureMode}-${String(index).padStart(2, '0')}`);
  await mkdir(folder);
  const profileDir = await mkdtemp(join(tmpdir(), 'cover-perf-profile-'));
  const child = spawn(executable, ['--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
    '--start-maximized', '--disable-extensions', '--disable-features=msEdgeSidebarV2', `--user-data-dir=${profileDir}`, 'about:blank'],
    { stdio: ['ignore', 'ignore', 'pipe'] });
  let browserError = '';
  child.on('error', error => { browserError += String(error); });
  child.stderr.on('data', data => { browserError = (browserError + data).slice(-200000); });
  let cdp;
  let socket;
  const tracker = trackBrowser(child.pid, profileDir);
  const errors = [];
  let environment;
  try {
    await save(join(folder, 'browser-launch.json'), { pid: child.pid, profileDir });
    tracker.scan();
    let endpoint;
    for (let i = 0; i < 100 && !endpoint; i++) {
      if (child.pid === undefined) throw Error(browserError || 'Browser failed to launch');
      try {
        const [port, path] = (await readFile(join(profileDir, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
        endpoint = `ws://127.0.0.1:${port}${path}`;
      } catch { await sleep(150); }
    }
    if (!endpoint) throw Error('Browser debugger did not start');
    socket = new WebSocket(endpoint);
    await within(new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    }), 5000, 'DevTools connection');
    cdp = new CDP(socket);
    const targets = await cdp.call('Target.getTargets');
    const page = targets.targetInfos.find(target => target.type === 'page');
    if (!page) throw Error('No visible browser page');
    const { sessionId } = await cdp.call('Target.attachToTarget', { targetId: page.targetId, flatten: true });
    const call = (method, params) => cdp.call(method, params, sessionId);
    const evaluate = async expression => {
      const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    };
    let recording = false;
    const workers = new Map();
    const profiles = [];
    const startProfiler = async id => {
      await cdp.call('Profiler.enable', {}, id);
      await cdp.call('Profiler.setSamplingInterval', { interval: 1000 }, id);
      await cdp.call('Profiler.start', {}, id);
    };
    cdp.on('Target.attachedToTarget', event => {
      if (event.targetInfo.type !== 'worker') return;
      const worker = { target: event.targetInfo, session: event.sessionId };
      workers.set(worker.session, worker);
      if (recording) worker.pending = startProfiler(worker.session).catch(error => { worker.error = error.message; });
    });
    cdp.on('Target.detachedFromTarget', event => { const w = workers.get(event.sessionId); if (w) w.detached = true; });
    cdp.on('Runtime.exceptionThrown', event => errors.push(event.exceptionDetails.exception?.description ?? event.exceptionDetails.text));
    await call('Runtime.enable');
    await call('Page.enable');
    if (countCalls) {
      // Start before any battlefield code can tier up, then reset counters after warm-up.
      await call('Profiler.enable');
      await call('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
    }
    await call('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    await call('Page.bringToFront');
    await call('Emulation.setDeviceMetricsOverride', { width: 1922, height: 1081, deviceScaleFactor: 1, mobile: false });
    await call('Page.navigate', { url: `http://127.0.0.1:${port}/__benchmark?case=${scenario}&map=${map}` });
    let ready = false;
    for (let i = 0; i < 120 && !ready; i++) {
      await sleep(500);
      ready = await evaluate('Boolean(window.performanceBenchmark)');
    }
    if (!ready) throw Error('Benchmark entry unavailable');
    await call('Page.bringToFront');
    const info = await evaluate('window.performanceBenchmark.then(x => x.info())');
    const [browser, system, windowInfo] = await Promise.all([cdp.call('Browser.getVersion'),
      cdp.call('SystemInfo.getInfo'), cdp.call('Browser.getWindowForTarget', { targetId: page.targetId })]);
    environment = { browser, system, window: windowInfo, displayControllers, page: info, warmMs, recordMs,
      categories: fullCapture ? categories : null, captureMode, index,
      host: { cpu: cpus()[0]?.model, memoryBytes: totalmem(), platform: process.platform } };
    await save(join(folder, 'environment.json'), environment);
    if (expectedRefreshHz !== undefined && Math.abs(info.idleRafMs[0] * expectedRefreshHz / 1000 - 1) > .08)
      throw Error(`Idle rAF ${info.idleRafMs[0]} ms is outside the ${expectedRefreshHz} Hz comparison tolerance`);
    if (!info.visible || windowInfo.bounds.windowState === 'minimized' || info.buffer.join() !== '1922,1081' ||
        /swiftshader|llvmpipe|software rasterizer/i.test(String(system.gpu.auxAttributes?.glRenderer)))
      throw Error('Visible hardware test environment did not pass preflight. See environment.json.');
    if (['exercise', 'sim-worker-check', 'webgl-check'].includes(scenario)) {
      if (scenario !== 'exercise') await sleep(warmMs);
      const result = await evaluate('window.performanceBenchmark.then(x => x.exercise())');
      if (!result.active || result.hidden) throw Error('Behavior test lost the active battlefield');
      await save(join(folder, 'exercise.json'), result);
      await save(join(folder, 'environment.json'), { ...environment, valid: true, errors });
      console.log(`[${scenario} ${map}] movement and fire passed${scenario !== 'sim-worker-check' ? ', timed respawn passed' : ''}${map === 'random' ? ', adjacent city loaded' : ''}`);
      return;
    }
    console.log(`[${scenario} ${index}/${count}] warm-up ${warmMs / 1000}s, ${info.adapter.vendor} / ${info.adapter.architecture}, idle RAF ${info.idleRafMs[0].toFixed(2)} ms`);
    await sleep(warmMs);
    await call('Page.bringToFront');
    if (!await evaluate('document.visibilityState === "visible"')) throw Error('Game tab hidden after warm-up');
    let traced;
    if (fullCapture) {
      traced = new Promise(resolve => cdp.on('Tracing.tracingComplete', resolve));
      await cdp.call('Tracing.start', { categories, transferMode: 'ReturnAsStream', streamFormat: 'json', streamCompression: 'gzip' });
      recording = true;
      for (const worker of workers.values()) {
        if (!worker.detached) worker.pending = startProfiler(worker.session).catch(error => { worker.error = error.message; });
      }
      await startProfiler(sessionId);
    }
    if (countCalls) {
      await call('Profiler.takePreciseCoverage');
    }
    await evaluate('window.performanceBenchmark.then(x => x.record())');
    console.log(`[${scenario} ${index}/${count}] recording ${recordMs / 1000}s`);
    // Allow for timer quantization and the last animation callback crossing the capture boundary.
    await sleep(recordMs + 500);
    // Close the trace before moving the large game log across CDP.
    await evaluate('window.performanceBenchmark.then(x => { window.performanceGameLog = x.stop(); })');
    recording = false;
    if (traced) {
      const main = await call('Profiler.stop');
      await save(join(folder, 'main.cpuprofile'), main.profile);
      await cdp.call('Tracing.end');
    }
    if (countCalls) {
      const coverage = await call('Profiler.takePreciseCoverage');
      await call('Profiler.stopPreciseCoverage');
      await call('Debugger.enable');
      const sources = {};
      for (const script of coverage.result) {
        if (!script.url.startsWith(`http://127.0.0.1:${port}/`)) continue;
        try { sources[script.scriptId] = (await call('Debugger.getScriptSource', { scriptId: script.scriptId })).scriptSource; }
        catch { /* Retain the raw count and URL if the script is no longer available. */ }
      }
      await save(join(folder, 'call-counts.json'), { ...coverage, sources });
    }
    for (const worker of workers.values()) {
      if (!worker.pending) continue;
      await worker.pending;
      if (worker.detached || worker.error) continue;
      try {
        const result = await cdp.call('Profiler.stop', {}, worker.session);
        const file = `worker-${profiles.length + 1}.cpuprofile`;
        await save(join(folder, file), result.profile);
        profiles.push({ file, url: worker.target.url, targetId: worker.target.targetId });
      } catch (error) { worker.error = error.message; }
    }
    const trace = traced && await within(traced, 60000, 'Chromium trace completion');
    if (trace) {
      if (!trace.stream) throw Error('Trace stream unavailable');
      await readTrace(cdp, trace.stream, join(folder, 'trace.json.gz'));
    }
    const log = await evaluate('window.performanceGameLog');
    await writeFile(join(folder, 'game.json'), JSON.stringify(log));
    const end = await evaluate('window.performanceBenchmark.then(x => x.info())');
    const during = end.visibility.filter(item => item.at >= log.timing.captureStartedAtMs);
    const valid = end.visible && !during.some(x => x.state !== 'visible') &&
      !log.frames.some(x => x.documentHidden || !x.active || (map === 'push' && (x.population !== 80 || x.aliveBots !== 80)) ||
        x.buffer.join() !== '1922,1081' || x.worldBuffer.join() !== '1922,1081' || x.antialias !== 'msaa4' ||
        x.ambientOcclusion !== (scenario !== 'no-ssao') || x.bloom !== (scenario !== 'no-bloom')) &&
      log.frames.at(-1)?.atMs >= recordMs - 250 && !trace?.dataLossOccurred;
    // Record Dawn's native API after the measured window so this page cannot interfere with rAF.
    if (!['baseline', 'bot-replay', 'sim-worker'].includes(scenario)) {
      try {
        await call('Page.navigate', { url: 'edge://gpu/' });
        await sleep(1200);
        const diagnostics = await evaluate(`(() => {
          const gather = node => {
            if (node.nodeType === Node.TEXT_NODE) return node.textContent;
            if (node.matches?.('style,script')) return '';
            return [...(node.shadowRoot ?? node).childNodes].map(gather).join(' ');
          };
          return gather(document.body).replace(/\\s+/g, ' ').slice(0, 150000);
        })()`);
        await writeFile(join(folder, 'browser-gpu-diagnostics.txt'), diagnostics);
      } catch (error) { errors.push('Browser GPU diagnostics: ' + error.message); }
    }
    await save(join(folder, 'environment.json'), { ...environment, end, workers: profiles,
      traceDataLoss: Boolean(trace?.dataLossOccurred), workerFailures: [...workers.values()].filter(w => w.error || w.detached), valid, errors });
    console.log(`[${scenario} ${index}/${count}] ${log.frames.length} frames, valid=${valid} · ${folder}`);
    if (!valid) throw Error('Measurement did not meet capture validity requirements');
  } catch (error) {
    await save(join(folder, 'failure.json'), { error: String(error), errors, environment });
    throw error;
  } finally {
    const cleanup = { pid: child.pid, profileDir, forced: [], remaining: null, errors: [] };
    try { tracker.scan(); } catch (error) { cleanup.errors.push(String(error)); }
    try {
      if (cdp && socket.readyState === WebSocket.OPEN) {
        await Promise.race([cdp.call('Browser.close').catch(() => {}), sleep(2000)]);
      }
    } finally { socket?.close(); }
    try {
      await sleep(700);
      cleanup.remaining = tracker.scan();
      for (let attempt = 0; cleanup.remaining.length && attempt < 3; attempt++) {
        for (const pid of cleanup.remaining) {
          try { process.kill(pid, 'SIGKILL'); cleanup.forced.push(pid); }
          catch (error) { if (error.code !== 'ESRCH') cleanup.errors.push(String(error)); }
        }
        await sleep(400);
        cleanup.remaining = tracker.scan();
      }
      if (!cleanup.remaining.length) await rm(profileDir, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      cleanup.errors.push(String(error));
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    const tracked = [...new Set([child.pid, ...tracker.owned.keys()])].filter(Number.isInteger);
    await save(join(folder, 'browser-cleanup.json'), { ...cleanup, tracked });
    await writeFile(join(folder, 'browser-stderr.txt'), browserError);
    if (!cleanup.remaining || cleanup.remaining.length) throw Error('Test browser cleanup could not be verified');
  }
}

try {
  await vite.listen();
  const { port } = vite.httpServer.address();
  const { mapNames } = await vite.ssrLoadModule('/src/config.ts');
  const maps = requestedMap === 'all' ? Object.keys(mapNames) : [requestedMap];
  for (const map of maps) {
    if (!Object.hasOwn(mapNames, map)) throw new Error('Unknown benchmark map ' + map);
    for (let round = firstRound; round <= count; round++) await runRound(round, port, map);
  }
} finally { await vite.close(); }
