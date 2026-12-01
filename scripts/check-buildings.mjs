import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'vite';
import { PerspectiveCamera } from 'three';

const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
try {
  const { randomCity } = await vite.ssrLoadModule('/src/random-city.ts');
  const { createArena } = await vite.ssrLoadModule('/src/arena.ts');
  const { CqbNavigation } = await vite.ssrLoadModule('/src/cqb-navigation.ts');
  const { buildingDefensePosts } = await vite.ssrLoadModule('/src/building-defense.ts');
  const { buildingCatalogue, buildingAppearance, pushMidriseCatalogue } = await vite.ssrLoadModule('/src/building-assets.ts');
  const { DoorwayIndex, doorwayEnds } = await vite.ssrLoadModule('/src/building-navigation.ts');
  const { generatePushChunk } = await vite.ssrLoadModule('/src/push-map.ts');
  const { InteriorVisuals } = await vite.ssrLoadModule('/src/interior-visuals.ts');
  const catalogue = [...buildingCatalogue, ...pushMidriseCatalogue];
  assert.equal(catalogue.length, 160);
  assert.equal(new Set(catalogue.map(asset => asset.id)).size, catalogue.length);
  assert.ok(catalogue.every(asset => asset.footprint.length >= 1));
  const expanded = new Set(catalogue.filter(asset => asset.form).map(asset => asset.id));
  for (const asset of catalogue.filter(asset => asset.form)) {
    assert.equal(new Set([.125, .375, .625, .875].map(roll => JSON.stringify(buildingAppearance(asset, () => roll)))).size, 4);
  }
  const kinds = new Set();
  const reported = randomCity('a36f6946c9a47022');
  const fixture = reported.interiors.find(prop => prop.kind === 'ceilingLamp');
  const interior = new InteriorVisuals([], undefined, { x: 0, z: 0 });
  interior.addLightSources([fixture]);
  const camera = new PerspectiveCamera();
  camera.position.set(fixture.x, fixture.y - 1, fixture.z);
  interior.update(camera, 1, 1);
  assert.ok(interior.lightRoot.children.every(light => light.intensity === 0), 'Daylight activates the night fixture');
  interior.update(camera, 0, 1);
  assert.ok(interior.lightRoot.children.some(light => light.intensity > 3), 'Night fixture does not illuminate the room');
  const pool = [...interior.lightRoot.children];
  interior.root.visible = false;
  interior.update(camera, 0, 2);
  assert.deepEqual(interior.lightRoot.children, pool, 'Geometry visibility changed the active light pool');
  assert.ok(pool.every(light => light.intensity < .001), 'Hidden interior keeps emitting light');
  interior.dispose();
  assert.ok(!reported.streetProps.some(prop => prop.kind.startsWith('yard-') && prop.height > 1.2),
    'Generated streets must stay free of repeating tall wall segments');
  for (const kind of ['low-crate-stack', 'tall-crate-stack']) {
    assert.ok(reported.streetProps.filter(prop => prop.kind === kind).length > 100,
      `Missing widespread ${kind} placement on the reported city seed`);
  }
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  for (const seed of ['architecture-test', 'be0cd39e20eb2c65', '679f828c4a739253', 'test-42']) {
    const layout = randomCity(seed);
    assert.equal(digest(layout), digest(randomCity(seed)), 'Same seed must reproduce all assets and furniture');
    assert.equal(layout.checkpoints.length, 3);
    assert.ok(layout.packing.occupied / layout.packing.available > .8);
    const buildings = new Map(layout.architecture.map(b => [b.id, b]));
    assert.equal(buildings.size, layout.architecture.length);
    const newBuildings = layout.architecture.filter(b => expanded.has(b.asset));
    assert.ok([1, 2, 3, 4].every(size => newBuildings.some(building => building.cells.length === size)));
    const lamps = new Set(layout.interiors.filter(prop => prop.kind === 'ceilingLamp').map(prop => prop.roomId));
    assert.ok(layout.architecture.every(building => building.rooms.every(room =>
      !room.accessible || room.level >= building.levels || lamps.has(room.id))), 'Every accessible indoor room has a lamp');
    for (const building of buildings.values()) {
      assert.ok(building.levels >= 1 && building.levels <= 7);
      if (building.levels > 3) assert.equal(building.access, 'lobby');
      for (const cell of building.cells) assert.ok(layout.solids.some(s => s.material === building.materialSlots.floor
        && s.x === cell.x && s.z === cell.z && Math.abs(s.base + s.height - building.y - .015) < 1e-6), 'Missing ground-floor slab');
      if (building.access === 'closed') assert.equal(building.rooms.length, 0);
      if (building.access === 'closed') assert.equal(building.doorways.length, 0, 'Sealed building authored a doorway');
    }
    assert.ok([...buildings.values()].some(b => b.levels >= 4), 'Missing shared frontage assets');
    assert.equal(layout.size.road, 7.8);
    assert.ok(layout.roads.some(r => Math.min(r.w, r.d) === 2.8), 'Missing narrow alleys');
    assert.ok(layout.streetProps.some(p => p.kind === 'utility-pole'), 'Missing shared street dressing');
    for (const prop of layout.interiors) {
      kinds.add(prop.kind);
      const room = buildings.get(prop.buildingId).rooms.find(r => r.id === prop.roomId);
      assert.ok(room.accessible, 'Sealed rooms must not contain furniture');
      if (prop.kind !== 'ceilingLamp') {
        assert.ok(Math.abs(prop.x - room.x) + prop.w / 2 <= room.w / 2);
        assert.ok(Math.abs(prop.z - room.z) + prop.d / 2 <= room.d / 2);
      }
    }
    console.log(`${seed}: ${buildings.size} buildings, ${layout.interiors.length} furniture/light instances`);
  }
  for (const kind of ['bed', 'wardrobe', 'sofa', 'diningSet', 'tvCabinet', 'fridge', 'sink', 'toilet', 'shopShelf']) assert.ok(kinds.has(kind), `Missing furniture ${kind}`);
  const arena = await createArena('random', 'architecture-test');
  try {
    let entrances = 0;
    for (const building of arena.layout.architecture) {
      if (building.access === 'closed') continue;
      const e = building.entrance;
      const outside = { x: e.x + e.dx * .85, y: building.y, z: e.z + e.dz * .85 };
      const inside = { x: e.x - e.dx * .85, y: building.y, z: e.z - e.dz * .85 };
      assert.ok(arena.canOccupy(inside.x, inside.y + .06, inside.z), `Blocked entrance: ${building.id}`);
      assert.ok(arena.botSegment(outside, inside), `Unreachable entrance: ${building.id}`);
      entrances++;
    }
    for (const stair of arena.layout.stairs) {
      const base = stair.base ?? 0, direction = Math.sign(stair.to - stair.from);
      const route = [{ x: stair.x, y: base, z: stair.from - direction * .7 },
        ...Array.from({ length: 13 }, (_, i) => ({ x: stair.x, y: base + stair.height * i / 12, z: stair.from + (stair.to - stair.from) * i / 12 })),
        { x: stair.x, y: base + stair.height, z: stair.to + direction * .65 }];
      for (let i = 1; i < route.length; i++) assert.ok(arena.botSegment(route[i - 1], route[i]), `Stair lacks headroom at ${JSON.stringify(stair)}`);
    }
    const nav = new CqbNavigation(arena);
    for (const levels of [1, 2, 3]) {
      const building = arena.layout.architecture.find(b => b.access === 'open' && b.levels === levels);
      const e = building.entrance;
      const cell = building.cells.find(c => Math.abs(c.x - e.x) <= 5.01 && Math.abs(c.z - e.z) <= 5.01);
      const stair = arena.layout.stairs.find(st => Math.abs(st.x - cell.x - 2.55) < .001
        && Math.abs(st.base - building.y - (levels - 1) * 3) < .001 && Math.abs(st.from - cell.z + 3.15) < .001);
      const from = { x: e.x - e.dx * .9, y: building.y, z: e.z - e.dz * .9 };
      const to = { x: stair.x, y: stair.base + 3, z: stair.to + .65 };
      const path = nav.path(from, to, undefined, 12500, performance.now() + 3000);
      assert.ok(path.length, `No ${levels}-storey rooftop route`);
      assert.deepEqual(path.at(-1), to);
      const site = arena.buildingAt(from);
      const posts = buildingDefensePosts(arena, from, site, undefined, undefined, () => false);
      assert.ok(posts.some(post => post.rank === 1), 'Window observation candidates were not generated');
      assert.equal(posts[0]?.rank, 0, 'A reachable roof is preferred over the windows');
      assert.ok(posts.some(post => post.rank === 0 && nav.path(from, post.point, undefined, 12500, performance.now() + 1000).length),
        'No route reaches an authored roof observation point');
    }
    console.log(`${entrances} entrances, ${arena.layout.stairs.length} complete stair flights and 1/2/3-storey rooftop paths passed`);
  } finally { arena.dispose(); }

  function checkDoorRoute(arena, nav, door) {
    const [inner, outer] = doorwayEnds(door);
    const from = { ...outer, doorway: undefined, x: outer.x + door.dz * .6, z: outer.z - door.dx * .6 };
    const to = { ...inner, doorway: undefined, x: inner.x - door.dz * .6, z: inner.z + door.dx * .6 };
    assert.equal(arena.botSegment(from, to), false, 'Diagonal doorway traversal was allowed');
    assert.ok(arena.botSegment(outer, inner), 'Aligned doorway traversal was blocked');
    const path = nav.path(from, to, undefined, 12500, performance.now() + 3000);
    assert.ok(path.some(point => point.doorway), 'Route did not use an authored doorway node');
    assert.ok(path.every((point, i) => arena.botSegment(i ? path[i - 1] : from, point)), 'Route cut across the door frame');
    assert.deepEqual(path.at(-1), to);
  }

  const cqb = await createArena('cqb');
  try {
    const nav = new CqbNavigation(cqb);
    for (const door of [cqb.layout.doorways[0], cqb.layout.doorways.find(door => door.y === 3)]) {
      checkDoorRoute(cqb, nav, door);
    }
    const window = cqb.layout.windows[0];
    const sill = cqb.blocks.find(block => block.x === window.x && block.z === window.z && block.height === window.sill);
    const positions = sill.coverSlots.filter(slot => slot.nz === -1)
      .map(slot => ({ x: window.x + slot.offset, z: window.z - sill.depth / 2 - .43 }));
    assert.ok(positions.length >= 2 && Math.abs(positions[0].x - positions[1].x) >= .8 - 1e-6,
      'Two bots cannot be assigned distinct positions at the same window');
    assert.ok(positions.every(point => cqb.canOccupy(point.x, .06, point.z)), 'Window slots overlap the wall');
    const fence = cqb.blocks.find(block => block.kind === 'fence' && block.width === 13);
    assert.ok(fence.coverSlots.filter(slot => slot.nz === 1).length > 10, 'Exterior fence lacks dense cover slots');
  } finally { cqb.dispose(); }

  const push = await createArena('push', '7cfcac1a15650bb7');
  try {
    const nav = new CqbNavigation(push, true);
    const patch = generatePushChunk(push.layout, 2);
    const staged = push.prepareScenery(patch);
    for (const _ of staged.prepare()) { /* Prepare a district after the navigation graph already exists. */ }
    push.appendScenery(patch, staged);
    const doors = patch.architecture.flatMap(building => building.doorways.filter(door =>
      door.y === building.y && door.x === building.entrance.x && door.z === building.entrance.z));
    const door = doors.find(door => {
      const [a, b] = doorwayEnds(door);
      return push.botSegment(a, b) && push.canOccupy(a.x, a.y + .06, a.z) && push.canOccupy(b.x, b.y + .06, b.z);
    });
    assert.ok(door, 'New PUSH district has no usable doorway');
    checkDoorRoute(push, nav, door);
    const index = new DoorwayIndex();
    index.add(door);
    const [a, b] = doorwayEnds(door);
    assert.equal(index.allows({ ...a, y: a.y + 3 }, { ...b, x: b.x + door.dz * .7, z: b.z - door.dx * .7, y: b.y + 3 }), true,
      'Doorway alignment leaked into the floor above');
  } finally { push.dispose(); }
  console.log('Aligned CQB and streamed PUSH doorways, upper-floor isolation, and dense marked cover passed');
} finally { await vite.close(); }
