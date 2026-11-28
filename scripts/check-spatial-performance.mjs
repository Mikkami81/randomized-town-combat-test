import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
try {
  const { createArena } = await vite.ssrLoadModule('/src/arena.ts');
  const { mapNames } = await vite.ssrLoadModule('/src/config.ts');
  const { roadLookupFor } = await vite.ssrLoadModule('/src/road-index.ts');
  const { onRoad, roadPoint } = await vite.ssrLoadModule('/src/roads.ts');
  let state = 0x62cf1151, comparisons = 0;
  const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (const map of Object.keys(mapNames)) {
    const arena = await createArena(map, 'ab54f88f3fc96ee0');
    try {
      const { roads, size } = arena.layout;
      const lookup = roadLookupFor(roads);
      assert.equal(lookup, roadLookupFor(roads));
      const probes = Array.from({ length: 24000 }, () => ({
        x: (random() - .5) * (size.length + 40), z: (random() - .5) * (size.width + 40),
      }));
      for (const road of roads) for (const along of [-road.w / 2, 0, road.w / 2])
        for (const across of [-road.d / 2 - 1e-10, -road.d / 2, road.d / 2, road.d / 2 + 1e-10])
          probes.push(roadPoint(road, along, across));
      for (const [inset, main] of [[0, false], [1.55, true], [-1.5, false]]) {
        for (const { x, z } of probes) {
          const expected = roads.some(road => (!main || road.main) && onRoad(road, x, z, inset));
          assert.equal(lookup(x, z, inset, main), expected, `${map}: ${x}, ${z}, inset ${inset}`);
          if (inset === 0) {
            const y = arena.ground(x, z);
            assert.equal(arena.isRoad({ x, y, z }), expected);
            assert.equal(arena.isRoad({ x, y: y + 1, z }), false);
          }
          comparisons++;
        }
      }
      const time = fn => {
        const samples = [];
        let found = 0;
        for (let pass = 0; pass < 6; pass++) {
          const start = performance.now();
          for (const { x, z } of probes) found += Number(fn(x, z));
          if (pass > 0) samples.push(performance.now() - start);
        }
        return { found, ms: samples.sort((a, b) => a - b)[2] };
      };
      const before = time((x, z) => roads.some(road => onRoad(road, x, z)));
      const after = time(lookup);
      assert.equal(after.found, before.found);
      console.log(JSON.stringify({ map, roads: roads.length, probes: probes.length, beforeMs: before.ms, afterMs: after.ms }));
    } finally { arena.dispose(); }
  }
  assert.equal(roadLookupFor([{ x: 0, z: 0, w: 6, d: 4, angle: Math.PI / 3 }])(0, 0), true);
  assert.equal(roadLookupFor([])(0, 0), false);
  console.log(`${comparisons} road comparisons matched`);
} finally { await vite.close(); }
