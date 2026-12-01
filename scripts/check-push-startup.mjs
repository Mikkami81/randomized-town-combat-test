import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import { createServer } from 'vite';

const directory = new URL('../dist/assets/', import.meta.url);
const bundles = (await readdir(directory)).filter(name => /^battlefield-authority-worker-.*\.js$/.test(name));
assert.equal(bundles.length, 1, 'Build the production Worker before running this check');
const bundle = new URL(bundles[0], directory).href;
const map = process.argv[2] ?? 'push';
const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
let worker;
try {
  const { loadSettings } = await vite.ssrLoadModule('/src/settings.ts');
  const { battlefieldAuthorityVersion: version } = await vite.ssrLoadModule('/src/battlefield-authority-protocol.ts');
  worker = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    const { readFile } = require('node:fs/promises');
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, ...rest) => {
      const url = input instanceof URL ? input : new URL(input, workerData);
      return url.protocol === 'file:' ? new Response(await readFile(url)) : originalFetch(input, ...rest);
    };
    globalThis.self = globalThis;
    globalThis.postMessage = (message, options) => parentPort.postMessage(message, options?.transfer ?? []);
    globalThis.close = () => parentPort.close();
    import(workerData).then(() => parentPort.on('message', data => self.onmessage({ data })));
  `, { eval: true, workerData: bundle });
  const began = performance.now(), stages = [];
  let receivedInitialFrame = false, readyAt;
  await new Promise((resolve, reject) => {
    const watchProgress = () => setTimeout(() => finish(new Error(map + ' startup timed out: ' + stages.join(' → '))), 45_000);
    let timeout = watchProgress();
    const finish = error => {
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve();
    };
    worker.on('error', finish);
    worker.on('message', message => {
      if (message.kind === 'error') finish(new Error(message.message + ' · ' + stages.join(' → ')));
      if (message.kind === 'progress') {
        stages.push(message.message);
        clearTimeout(timeout);
        timeout = watchProgress();
      }
      if (message.kind === 'frame') {
        const { tick, buffer, bots, vehicles } = message.frame;
        if (tick === 0 && map === 'elimination') {
          assert.equal(bots.length, 256);
          assert.equal(vehicles.filter(vehicle => vehicle.kind === 'xm30').length, 4);
        }
        if (tick === 0 && map === 'encounter') {
          assert.equal(bots.length, 80);
          assert.equal(vehicles.length, 0);
        }
        receivedInitialFrame ||= tick === 0;
        worker.postMessage({ version, kind: 'recycle', buffer }, [buffer]);
        if (readyAt !== undefined && tick >= 60) finish();
      }
      if (message.kind === 'ready') {
        if (!receivedInitialFrame) { finish(new Error('Missing first Worker snapshot for ' + map)); return; }
        readyAt = performance.now() - began;
        worker.postMessage({ version, kind: 'run', running: true });
      }
    });
    worker.postMessage({ version, kind: 'init', map, seed: map === 'push' || map === 'elimination' || map === 'cityplan' ? 'fixed-region' : map === 'random' || map === 'encounter' ? 'town:production-check' : '', settings: loadSettings(), environmentTime: 0 });
  });
  if (map === 'push') assert.ok(stages.includes('城区碰撞就绪'));
  console.log(`Production ${map} Worker ready in ${Math.round(readyAt)} ms and ran 60 ticks.`);
} finally {
  await worker?.terminate();
  await vite.close();
}
