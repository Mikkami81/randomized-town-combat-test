import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'vite';

const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
const fetchAsset = globalThis.fetch;
try {
  const { fixedRegionSeed, loadFixedRegion } = await vite.ssrLoadModule('/src/fixed-region.ts');
  const { createCityPlan, samplePlannedHeight } = await vite.ssrLoadModule('/src/city-plan.ts');
  const { resolveMapSeed } = await vite.ssrLoadModule('/src/map-seed.ts');
  const { createRegionalWorld, regionalBuildings, regionalHeight, RegionalTileSelection } = await vite.ssrLoadModule('/src/regional-world.ts');
  const { RegionalSurface } = await vite.ssrLoadModule('/src/regional-surface.ts');
  const { landcoverSize } = await vite.ssrLoadModule('/src/regional-landcover.ts');
  const { bakeRegionalNight, nightBakeLength, nightWorldSize, nightCitySize } = await vite.ssrLoadModule('/src/regional-night.ts');
  const { createArena } = await vite.ssrLoadModule('/src/arena.ts');
  const { Transport } = await vite.ssrLoadModule('/src/transport.ts');
  const { buildingCatalogue } = await vite.ssrLoadModule('/src/building-assets.ts');
  const { CqbNavigation } = await vite.ssrLoadModule('/src/cqb-navigation.ts');
  const { buildingDefensePosts } = await vite.ssrLoadModule('/src/building-defense.ts');
  const requests = [];
  globalThis.fetch = async url => {
    const name = String(url).split('/').at(-1);
    assert.ok(['fixed-region.bin', 'fixed-landcover.bin', 'fixed-night.bin'].includes(name));
    requests.push(name);
    return new Response(await readFile(new URL('../src/map-assets/' + name, import.meta.url)));
  };
  assert.equal(resolveMapSeed('cityplan', ''), fixedRegionSeed);
  assert.equal(resolveMapSeed('push', ''), fixedRegionSeed);
  assert.equal(resolveMapSeed('elimination', ''), fixedRegionSeed);
  assert.equal(resolveMapSeed('random', 'copied-seed'), 'town:copied-seed');
  assert.match(resolveMapSeed('random', ''), /^town:[0-9a-f]{16}$/);
  const simulation = await loadFixedRegion(false);
  assert.deepEqual(requests, ['fixed-region.bin']);
  const [visual, repeated] = await Promise.all([loadFixedRegion(true), loadFixedRegion(true)]);
  assert.equal(visual.world, simulation.world);
  assert.equal(visual.landcover, repeated.landcover);
  assert.equal(visual.landcover.length, landcoverSize ** 2 * 4);
  assert.equal(visual.night, repeated.night);
  assert.equal(visual.night.length, nightBakeLength);
  assert.equal(requests.length, 3);
  const procedural = createRegionalWorld(createCityPlan(fixedRegionSeed));
  const { world } = visual;
  assert.ok(world.city.coverage.length >= 110 && world.city.coverage.length <= 150);
  assert.equal(world.city.bridges.length, 3);
  assert.ok(world.settlements.length >= 8);
  const lots = world.city.blocks.flatMap(block => block.lots);
  assert.ok(['mosque', 'police', 'government', 'mall'].every(use =>
    lots.some(lot => lot.asset.startsWith(use + '-'))));
  assert.ok(world.coarseTerrain.heights.every(height => height < 300));
  assert.deepEqual(visual.night, bakeRegionalNight(world));
  for (const [size, offset] of [[nightWorldSize, 0], [nightCitySize, nightWorldSize ** 2]]) {
    const pixels = visual.night.subarray(offset, offset + size ** 2);
    assert.ok(pixels.some(x => x > 20) && pixels.some(x => x === 0));
  }
  const { coarseTerrain, ...layout } = world;
  const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  assert.equal(hash(layout), hash(procedural));
  assert.equal(coarseTerrain.heights.length, 257 ** 2);
  const terrain = { step: 2.5, columns: 2, heights: [0, 0, 0, 0] };
  const a = new RegionalSurface(world, { x: 0, z: 0 }, terrain);
  const b = new RegionalSurface(procedural, { x: 0, z: 0 }, terrain);
  for (const region of new RegionalTileSelection().roots) {
    assert.deepEqual(a.build(region).heights, b.build(region).heights);
  }
  for (const x of [-31995, -16013, 3519, 16054, 31995]) {
    for (const z of [-31013, -19182, 3496, 27361]) {
      assert.ok(Math.abs(a.flightHeight(x, z) - b.flightHeight(x, z)) < .00004);
      assert.ok(Math.abs(regionalHeight(world, x, z) - regionalHeight(procedural, x, z)) < .00004);
    }
  }
  const arena = await createArena('cityplan', fixedRegionSeed);
  try {
    assert.equal(arena.layout.plannedGround.fixedRegion.world, world);
    assert.equal(arena.layout.size.length, 1500);
    const { x, z } = arena.layout.worldOrigin;
    assert.equal(arena.ground(0, 0), samplePlannedHeight(world.city, { x, z }));
    assert.equal(arena.playBounds.maxX - arena.playBounds.minX, 64_000);
    assert.equal(arena.playBounds.maxZ - arena.playBounds.minZ, 64_000);
    assert.ok(arena.layout.blocks.every(block => block.kind !== 'boundary'));
    let crossing;
    for (let lane = -650; lane <= 650; lane += 25) {
      const start = { x: 744, y: arena.ground(744, lane), z: lane };
      const end = { x: 756, y: arena.ground(756, lane), z: lane };
      arena.place(start.x, start.y, start.z);
      if (start.y < .2 || end.y < .2 || !arena.canOccupy(start.x, start.y, start.z) || !arena.botSegment(start, end)) continue;
      for (let i = 0; i < 90; i++) arena.move(.14, 0);
      if (arena.position.x > 755) { crossing = lane; break; }
    }
    assert.notEqual(crossing, undefined, 'walk from detailed city terrain into the regional world');
    for (let i = 0; i < 100; i++) arena.move(-.14, 0);
    assert.ok(arena.position.x < 745, 'return on foot to the original city');
    for (const [wx, wz] of [[-29_500, -11_400], [29_000, 14_500], [27_360, -28_120], [-26_470, 29_330]]) {
      const lx = wx - x, lz = wz - z, height = arena.ground(lx, lz);
      arena.place(lx, height, lz);
      assert.ok(Math.abs(arena.groundHeight() - height) < .008, 'remote terrain collision agrees with its sampled height');
      assert.ok(arena.canOccupy(lx, height + .08, lz));
    }
    const remoteBridge = world.city.bridges.find(bridge => Math.abs((bridge.a.z + bridge.b.z) / 2 - z) > 750);
    assert.ok(remoteBridge, 'the fixed region has an outlying bridge');
    const bridgeX = (remoteBridge.a.x + remoteBridge.b.x) / 2 - x;
    const bridgeZ = (remoteBridge.a.z + remoteBridge.b.z) / 2 - z;
    assert.ok(Math.abs(arena.ground(bridgeX, bridgeZ) - remoteBridge.deckY) < .01);
    arena.place(bridgeX, remoteBridge.deckY, bridgeZ);
    assert.ok(Math.abs(arena.groundHeight() - remoteBridge.deckY) < .01, 'the external bridge deck has collision');
    const villageBuilding = [...regionalBuildings(world)].find(house => house.x > 10_000);
    const houseX = villageBuilding.x - x, houseZ = villageBuilding.z - z;
    const houseY = arena.ground(houseX, houseZ);
    arena.place(houseX + villageBuilding.width, houseY, houseZ);
    assert.equal(arena.canOccupy(houseX, houseY + .08, houseZ), false, 'remote village shell blocks entry through the wall');
    const remoteRoad = world.roads.find(road => road.id === 'regional:1:3');
    const roadX = (remoteRoad.a.x + remoteRoad.b.x) / 2 - x, roadZ = (remoteRoad.a.z + remoteRoad.b.z) / 2 - z;
    const yaw = Math.atan2(remoteRoad.a.x - remoteRoad.b.x, remoteRoad.a.z - remoteRoad.b.z);
    assert.ok(arena.isRoadAt(roadX, roadZ, 0, true));
    assert.ok(arena.canPlaceVehicle(roadX, roadZ, yaw, 'xm30'));
    const vehicle = new Transport(arena, roadX, roadZ, yaw, 'xm30');
    try {
      for (let i = 0; i < 280; i++) vehicle.drive(true, false, 0, 1 / 60, 14);
      assert.ok(Math.hypot(vehicle.x - roadX, vehicle.z - roadZ) > 25, 'XM30 drives on the regional highway');
    } finally {
      vehicle.collider.remove();
    }
    const rim = arena.playBounds.maxX - .7, rimZ = 26_000 - z;
    arena.place(rim, arena.ground(rim, rimZ), rimZ);
    arena.move(3, 0);
    assert.ok(arena.position.x <= arena.playBounds.maxX - .29, 'walking remains inside the regional rim');
  } finally {
    arena.dispose();
  }
  for (const mode of ['push', 'elimination']) {
    const arena = await createArena(mode, resolveMapSeed(mode, ''));
    try {
      assert.equal(arena.layout.plannedGround.fixedRegion.world, world);
      assert.ok(arena.layout.streetProps.some(prop => prop.kind === 'lamp'));
      assert.ok(arena.canOccupy(arena.layout.spawn.x, arena.layout.spawn.y + .075, arena.layout.spawn.z));
      assert.equal(arena.layout.checkpoints.length, mode === 'push' ? 6 : 1);
      assert.equal(arena.playBounds.maxX - arena.playBounds.minX, 64_000);
      assert.ok(arena.layout.blocks.every(block => block.kind !== 'boundary'));
      const rim = arena.layout.size.length / 2;
      let crossed = false;
      for (let z = -650; z <= 650 && !crossed; z += 25) {
        const start = { x: rim - 6, y: arena.ground(rim - 6, z), z };
        const end = { x: rim + 6, y: arena.ground(rim + 6, z), z };
        arena.place(start.x, start.y, start.z);
        if (!arena.botSegment(start, end)) continue;
        for (let i = 0; i < 100; i++) arena.move(.14, 0);
        crossed = arena.position.x > rim + 4;
      }
      assert.ok(crossed, mode + ': walking is blocked at the former mission boundary');
      for (let i = 0; i < 110; i++) arena.move(-.14, 0);
      assert.ok(arena.position.x < rim - 4, mode + ': unable to return to the mission area');
      const origin = arena.layout.worldOrigin;
      assert.ok(arena.withinBounds(28_000 - origin.x, 12_000 - origin.z));
      if (mode === 'push') {
        const forms = new Set(buildingCatalogue.filter(asset => asset.form).map(asset => asset.id));
        const newBuildings = arena.layout.architecture.filter(building => forms.has(building.asset) && building.access === 'open');
        assert.ok(newBuildings.length > 100);
        assert.ok(newBuildings.every(building => building.doorways.length > 0 && building.interiorWaypoints.length > 0));
        const navigation = new CqbNavigation(arena, true);
        try {
          let reachable = false;
          for (const building of newBuildings.filter(building => building.levels > 1).slice(0, 12)) {
            const e = building.entrance;
            const inside = { x: e.x - e.dx * .95, y: building.y + .015, z: e.z - e.dz * .95 };
            const site = arena.buildingAt(inside);
            if (!site) continue;
            const posts = buildingDefensePosts(arena, inside, site, undefined, undefined, () => false);
            const reachablePost = (rank, floor) => posts.filter(post =>
              post.rank === rank && (floor === undefined || Math.abs(post.point.y - floor) < .18)).slice(0, 8)
              .some(({ point }) => navigation.path(inside, point, undefined, 12500, performance.now() + 600).length);
            if (reachablePost(1, building.y) && reachablePost(0)) { reachable = true; break; }
          }
          assert.ok(reachable, 'At least one new multistorey PUSH building has working window and roof combat routes');
        } finally { navigation.dispose(); }
        const detail = arena.layout.plannedGround.detailBounds;
        const house = [...regionalBuildings(world)].find(house => house.site
          && house.site.x - origin.x > detail.maxX + 25 && house.site.x - origin.x < rim - 25
          && Math.abs(house.z - origin.z) < 250);
        assert.ok(house, 'PUSH has regional buildings outside its detailed lane');
        const x = house.x - origin.x, z = house.z - origin.z;
        arena.place(x + house.width + 1, arena.ground(x + house.width + 1, z), z);
        assert.equal(arena.canOccupy(x, (house.foundation ?? arena.ground(x, z)) + .06, z), false,
          'A simplified building near the objective area retains physical collision');
      }
    } finally {
      arena.dispose();
    }
  }
  console.log(`Fixed map has ${world.city.coverage.length} city blocks of 500 meters, ${world.settlements.length} settlements and three bridges.`);
  console.log('Fixed regional assets, city seam round trip, remote ground collision and highway driving passed.');
} finally {
  globalThis.fetch = fetchAsset;
  await vite.close();
}
