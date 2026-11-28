import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
try {
  const { BattlefieldFrame } = await vite.ssrLoadModule('/src/battlefield-frame.ts');
  const { controls } = await vite.ssrLoadModule('/src/config.ts');
  const frame = new BattlefieldFrame(10);
  const run = (now, steps) => {
    frame.begin(now);
    frame.queueSimulation(controls.fixedStep * steps);
    let simulated = 0;
    while (frame.stepReady) {
      frame.finishStep();
      simulated++;
    }
    return simulated;
  };
  assert.equal(run(90, 5.25), 3);
  assert.equal(frame.interpolation, 1);
  assert.equal(run(100, 0.5), 2);
  assert.ok(Math.abs(frame.interpolation - 0.75) < 1e-9);
  frame.resetSimulation();
  assert.equal(run(110, 0.5), 0);
  assert.equal(run(120, 0.5), 1);
  console.log('Fixed-step catch-up, interpolation and reset passed');
} finally {
  await vite.close();
}
