import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
try {
  const { createArena } = await vite.ssrLoadModule('/src/arena.ts');
  const { cityCollisionTiles } = await vite.ssrLoadModule('/src/city-collision-tiles.ts');
  const { cityTerrainMesh } = await vite.ssrLoadModule('/src/city-terrain.ts');
  const { roadPoint } = await vite.ssrLoadModule('/src/roads.ts');
  const { Transport } = await vite.ssrLoadModule('/src/transport.ts');
  const arena = await createArena('cityplan', process.argv[2] ?? 'riverside-01');
  try {
    const { layout } = arena;
    const tiles = cityCollisionTiles(layout);
    assert.equal(tiles.length, 9);
    assert.equal(tiles.flatMap(tile => tile.blocks).length, layout.blocks.length);
    assert.equal(tiles.flatMap(tile => tile.stairs).length, layout.stairs.length);
    const [westTile, eastTile] = tiles;
    const west = cityTerrainMesh(layout.terrain, westTile.terrain);
    const east = cityTerrainMesh(layout.terrain, eastTile.terrain);
    const width = westTile.terrain.width + 1;
    for (let row = 0; row <= westTile.terrain.depth; row++) {
      const leftEnd = (row * width + width - 1) * 3;
      const rightStart = row * (eastTile.terrain.width + 1) * 3;
      assert.deepEqual(west.vertices.slice(leftEnd, leftEnd + 3), east.vertices.slice(rightStart, rightStart + 3));
    }
    for (const seam of [-250, 250]) {
      for (const offset of [-.05, 0, .05]) {
        for (const cross of [-644, -323, -121, 7, 89, 320, 681]) {
          for (const [x, z] of [[seam + offset, cross], [cross, seam + offset]]) {
            const ground = arena.ground(x, z);
            const hit = arena.shotDistance({ x, y: ground + .045, z }, { x: 0, y: -1, z: 0 }, .09);
            assert.ok(hit !== null && Math.abs(hit - .045) < .005, 'terrain triangles remain continuous across the seam');
          }
        }
      }
    }

    const feet = p => ({ ...p, y: arena.ground(p.x, p.z) });
    let dryCrossing;
    for (const road of layout.roads) {
      if (!road.main || road.w < 18) continue;
      const a = roadPoint(road, -road.w / 2), b = roadPoint(road, road.w / 2);
      for (const axis of ['x', 'z']) for (const seam of [-250, 250]) {
        if ((a[axis] - seam) * (b[axis] - seam) >= 0) continue;
        const along = ((seam - a[axis]) / (b[axis] - a[axis]) - .5) * road.w;
        if (Math.abs(along) > road.w / 2 - 5) continue;
        const from = feet(roadPoint(road, along - 4)), to = feet(roadPoint(road, along + 4));
        if (layout.plannedGround.bridges.some(span => Math.hypot(span.road.x - from.x, span.road.z - from.z) < span.road.w / 2 + 12))
          continue;
        if (arena.canOccupy(from.x, from.y, from.z) && arena.botSegment(from, to)) dryCrossing ??= { from, to };
      }
    }
    assert.ok(dryCrossing, 'a dry arterial crosses a terrain seam');
    arena.place(dryCrossing.from.x, dryCrossing.from.y, dryCrossing.from.z);
    for (let tick = 0; tick < 100; tick++) {
      arena.move((dryCrossing.to.x - dryCrossing.from.x) / 100, (dryCrossing.to.z - dryCrossing.from.z) / 100);
    }
    assert.ok(Math.hypot(arena.position.x - dryCrossing.to.x, arena.position.z - dryCrossing.to.z) < .2,
      'the player controller can walk over a dry terrain seam');

    const bridge = layout.plannedGround.bridges.find(span => !span.bankRamp && span.road.d >= 18);
    const { road } = bridge;
    const from = roadPoint(road, -road.w / 2 + 1), to = roadPoint(road, road.w / 2 - 1);
    assert.ok(arena.botSegment(feet(from), feet(to)), 'infantry can route across the bridge');
    const startTile = Math.floor((from.x + 750) / 500);
    assert.notEqual(startTile, Math.floor((to.x + 750) / 500), 'the bridge crosses a physics tile seam');
    const yaw = Math.atan2(from.x - to.x, from.z - to.z);
    const vehicle = new Transport(arena, from.x, from.z, yaw, 'xm30');
    try {
      const ahead = roadPoint(road, -road.w / 2 + 22);
      const vertical = { x: 0, y: -1, z: 0 };
      const ray = point => arena.shotDistance({ ...feet(point), y: feet(point).y + 3.5 }, vertical, 2.5);
      assert.notEqual(ray(from), null);
      arena.startPhysicsProfile(true);
      vehicle.collider.place(ahead.x, ahead.z, yaw);
      assert.equal(arena.physicsSnapshot().steps, 0, 'moving a vehicle does not rebuild the collision world');
      assert.equal(ray(from), null, 'a ray must not hit the old hull location');
      assert.notEqual(ray(ahead), null, 'a ray sees the new hull immediately');
      assert.equal(arena.canOccupy(ahead.x, feet(ahead).y, ahead.z), false, 'occupancy sees the moved hull');
      const approach = feet(roadPoint(road, -road.w / 2 + 17));
      arena.place(approach.x, approach.y, approach.z);
      arena.move((ahead.x - approach.x) * .98, (ahead.z - approach.z) * .98);
      assert.ok(Math.hypot(arena.position.x - ahead.x, arena.position.z - ahead.z) > 1,
        'the player controller stops before the moved hull');
      assert.equal(arena.physicsSnapshot().sources.characterNearVehicle, 1);
      vehicle.collider.place(from.x, from.z, yaw);
      arena.startPhysicsProfile(false);
      const distance = () => Math.hypot(vehicle.x - to.x, vehicle.z - to.z);
      for (let tick = 0; tick < 6000 && distance() > 1; tick++) vehicle.drive(true, false, 0, 1 / 60, 12);
      assert.ok(distance() <= 1, 'XM30 can traverse the same physics seam');
    } finally {
      vehicle.collider.remove();
    }
    console.log('City collision tiles share terrain samples. Infantry and XM30 can cross the bridge in one physics world.');
  } finally {
    arena.dispose();
  }
} finally {
  await vite.close();
}
