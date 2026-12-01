import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
try {
  const { createArena } = await vite.ssrLoadModule('/src/arena.ts');
  const { CqbNavigation } = await vite.ssrLoadModule('/src/cqb-navigation.ts');
  const { createPlannedGround } = await vite.ssrLoadModule('/src/planned-ground.ts');
  const { roadPoint } = await vite.ssrLoadModule('/src/roads.ts');
  const { doorwayEnds } = await vite.ssrLoadModule('/src/building-navigation.ts');
  const { Transport } = await vite.ssrLoadModule('/src/transport.ts');
  const { controls } = await vite.ssrLoadModule('/src/config.ts');
  const seeds = process.argv.length > 2 ? process.argv.slice(2) : ['riverside-01', '617d12d196b83dc2', 'a36f6946c9a47022'];
  for (const seed of seeds) {
    const arena = await createArena('cityplan', seed);
    try {
      const { layout } = arena;
      const plan = layout.plannedGround;
      assert.equal(layout.size.length, 1500);
      assert.equal(layout.size.width, 1500);
      assert.ok(layout.architecture.length >= 80 && layout.streetProps.length >= 50);
      assert.ok(layout.interiors.length >= 80 && layout.stairs.length > 0);
      assert.ok(plan.water.length > 0 && plan.bridges.length >= 3);
      assert.ok(arena.canOccupy(layout.spawn.x, layout.spawn.y, layout.spawn.z), 'spawn volume is clear');
      for (const span of plan.bridges) {
        for (let i = 0; i <= 10; i++) {
          const { x, z } = roadPoint(span.road, span.road.w * (i / 10 - .5));
          assert.ok(Math.abs(arena.ground(x, z) - arena.surfaceHeight(x, z, 45)) < .015, 'simulation height agrees with collider');
        }
      }
      const main = plan.bridges.find(span => !span.bankRamp && span.road.d >= 18);
      assert.ok(main);
      const west = plan.bridges.find(span => span.road.d >= 18 && span.bankRamp);
      const east = plan.bridges.findLast(span => span.road.d >= 18 && span.bankRamp);
      const at = (span, f) => {
        const point = roadPoint(span.road, span.road.w * (f - .5));
        return { ...point, y: arena.ground(point.x, point.z) };
      };
      // Start and stop on the bank roads, beyond the deck colliders.
      const start = at(west, -.2), end = at(east, 1.2);
      assert.ok(arena.botSegment(start, end), 'unobstructed infantry route across both ramps');
      let crossesTile = false;
      const yaw = Math.atan2(start.x - end.x, start.z - end.z);
      const vehicle = new Transport(arena, start.x, start.z, yaw, 'xm30');
      try {
        const tileX = x => Math.floor((x + layout.worldOrigin.x) / 500);
        for (const [target, reverse] of [[end, false], [start, true]]) {
          const distance = () => Math.hypot(vehicle.x - target.x, vehicle.z - target.z);
          for (let tick = 0; tick < 5000 && distance() > .5; tick++) {
            const from = tileX(vehicle.x);
            vehicle.drive(!reverse, reverse, 0, 1 / 60, 6);
            crossesTile ||= from !== tileX(vehicle.x);
          }
          assert.ok(distance() <= .5, seed + ' XM30 stopped before reaching the opposite bank '
            + JSON.stringify({ x: vehicle.x, z: vehicle.z, target, reverse }));
        }
      } finally { vehicle.collider.remove(); }
      const crossing = at(main, .5);
      assert.ok(crossing.y > 0 && arena.isRoadAt(crossing.x, crossing.z, 0, true));
      arena.place(start.x, start.y, start.z);
      const stride = controls.sprint / 60;
      const tickLimit = Math.ceil(Math.hypot(end.x - start.x, end.z - start.z) / stride * 1.5);
      for (let i = 0; i < tickLimit && Math.hypot(end.x - arena.position.x, end.z - arena.position.z) > .45; i++) {
        const dx = end.x - arena.position.x, dz = end.z - arena.position.z;
        const distance = Math.hypot(dx, dz);
        arena.move(dx * stride / distance, dz * stride / distance);
      }
      assert.ok(Math.hypot(arena.position.x - end.x, arena.position.z - end.z) < .55,
        seed + ' player stopped before reaching the opposite bank ' + JSON.stringify({ position: arena.position, start, end }));

      const route = new CqbNavigation(arena);
      let tested = 0;
      for (const asset of layout.architecture.filter(b => b.access === 'open').slice(0, 35)) {
        const door = asset.doorways.find(door => Math.abs(door.y - asset.y) < .05);
        if (!door) continue;
        const [inside, outside] = doorwayEnds(door);
        if (!arena.botSegment(outside, inside) || !route.path(outside, inside).length) continue;
        tested++;
      }
      assert.ok(tested >= 24, 'the stock navigation can traverse usable building entrances');
      if (seed === 'riverside-01') {
        const repeat = createPlannedGround(seed);
        assert.deepEqual(repeat.architecture.map(asset => asset.id), layout.architecture.map(asset => asset.id));
        assert.deepEqual(repeat.plannedGround, plan);
      }
      console.log(seed, JSON.stringify({ buildings: layout.architecture.length, props: layout.streetProps.length,
        entrancesTraversed: tested, bridgeCrossesTileBoundary: crossesTile }));
    } finally { arena.dispose(); }
  }
} finally {
  await vite.close();
}
