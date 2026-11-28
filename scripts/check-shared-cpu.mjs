import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { Group, Object3D, Scene, Vector3 } from 'three';
import RAPIER from '@dimforge/rapier3d-compat';

const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
try {
  const { createArena } = await vite.ssrLoadModule('/src/arena.ts');
  const { coverNeighborhoods, coverCellSize } = await vite.ssrLoadModule('/src/cover-neighborhood.ts');
  const { StaticGeometryGroup } = await vite.ssrLoadModule('/src/static-geometry-group.ts');
  const { ParkedActorGroup } = await vite.ssrLoadModule('/src/parked-actor-group.ts');
  const { mapNames } = await vite.ssrLoadModule('/src/config.ts');
  let state = 659031, covers = 0;
  const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);

  function insert(grid, block) {
    if (block.kind === 'boundary' || block.kind === 'structure') return;
    for (let x = Math.floor((block.x - block.width / 2) / coverCellSize); x <= Math.floor((block.x + block.width / 2) / coverCellSize); x++)
      for (let z = Math.floor((block.z - block.depth / 2) / coverCellSize); z <= Math.floor((block.z + block.depth / 2) / coverCellSize); z++) {
        const key = `${x}:${z}`;
        const cell = grid.get(key);
        if (cell) cell.push(block);
        else grid.set(key, [block]);
      }
  }
  function reference(grid, x, z, reach) {
    const found = new Set();
    for (let ix = Math.floor((x - reach) / 16); ix <= Math.floor((x + reach) / 16); ix++)
      for (let iz = Math.floor((z - reach) / 16); iz <= Math.floor((z + reach) / 16); iz++)
        for (const block of grid.get(`${ix}:${iz}`) ?? []) found.add(block);
    return [...found];
  }
  for (const mode of Object.keys(mapNames)) {
    const a = await createArena(mode, 'ab54f88f3fc96ee0');
    try {
      const grid = new Map();
      const cache = coverNeighborhoods();
      for (const block of a.blocks) insert(grid, block);
      const { length, width } = a.layout.size;
      const probes = Array.from({ length: 800 }, (_, i) => [(random() - .5) * length, (random() - .5) * width,
        [1, 4, 16, 22, 55, 72, 100][i % 7]]);
      for (const probe of probes) {
        const expected = reference(grid, ...probe);
        assert.deepEqual(cache.candidates(grid, ...probe), expected);
        assert.deepEqual([...a.nearbyCover(...probe)], expected);
        covers++;
      }
      // The same index transition used by staged PUSH navigation and scenery commits.
      const local = { kind: 'house', x: 0, y: 1, z: 0, width: 4, height: 2, depth: 4 };
      const original = cache.candidates(grid, 0, 0, 1);
      assert.equal(cache.candidates(grid, 0, 0, 1), original);
      const staged = new Map();
      insert(staged, local);
      assert.deepEqual(cache.candidates(staged, 0, 0, 1), [local]);
      assert.equal(cache.candidates(grid, 0, 0, 1), original);
      insert(grid, local);
      cache.invalidate(grid);
      assert.deepEqual(cache.candidates(grid, 0, 0, 1), reference(grid, 0, 0, 1));
    } finally { a.dispose(); }
  }

  const scene = new Scene(), left = new Group(), right = new Group();
  const cached = new StaticGeometryGroup(), branch = new Group(), leaf = new Object3D();
  const moving = new Object3D();
  scene.add(left, right);
  left.add(cached); cached.add(branch); branch.add(leaf);
  cached.addDynamic(moving);
  left.position.set(8, 0, 0); right.position.set(-2, 0, 0);
  branch.position.set(0, 3, 0); leaf.position.set(1, 0, 1);
  let leafUpdates = 0;
  const update = leaf.updateMatrixWorld;
  leaf.updateMatrixWorld = function (force) { leafUpdates++; return update.call(this, force); };
  scene.updateMatrixWorld(true);
  assert.deepEqual(new Vector3().setFromMatrixPosition(leaf.matrixWorld).toArray(), [9, 3, 1]);
  for (let i = 0; i < 120; i++) { moving.position.x = i; scene.updateMatrixWorld(true); }
  assert.equal(leafUpdates, 1);
  assert.equal(moving.matrixWorld.elements[12], 127);
  left.position.x = 12;
  cached.updateWorldMatrix(true, false);
  scene.updateMatrixWorld(true);
  assert.deepEqual(new Vector3().setFromMatrixPosition(leaf.matrixWorld).toArray(), [13, 3, 1]);
  right.add(cached); scene.updateMatrixWorld();
  assert.deepEqual(new Vector3().setFromMatrixPosition(leaf.matrixWorld).toArray(), [-1, 3, 1]);
  const added = new Object3D(); cached.add(added); scene.updateMatrixWorld();
  assert.equal(added.matrixWorld.elements[12], -2);
  const parked = new ParkedActorGroup(), pose = new Object3D();
  scene.add(parked); parked.add(pose); parked.visible = false;
  for (let i = 0; i < 120; i++) { pose.position.x = i; scene.updateMatrixWorld(true); }
  assert.equal(pose.matrixWorld.elements[12], 0);
  assert.equal(pose.getWorldPosition(new Vector3()).x, 119);
  pose.position.x = 125;
  parked.visible = true; scene.updateMatrixWorld(true);
  assert.equal(pose.matrixWorld.elements[12], 125);
  console.log(`${covers} ordered cover neighborhoods matched, and static matrix propagation passed`);

  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 });
  try {
    const player = world.createCollider(RAPIER.ColliderDesc.cuboid(.5, 1, .5));
    for (let x = -48; x <= 48; x += 4) for (let z = -48; z <= 48; z += 4)
      world.createCollider(RAPIER.ColliderDesc.cuboid(1, 2, 1).setTranslation(x, 0, z));
    world.step();
    const rays = Array.from({ length: 12000 }, () => {
      const angle = random() * Math.PI * 2;
      return new RAPIER.Ray({ x: (random() - .5) * 110, y: 1.1, z: (random() - .5) * 110 },
        { x: Math.cos(angle), y: 0, z: Math.sin(angle) });
    });
    const legacy = ray => world.castRay(ray, 38, true, undefined, undefined, player, undefined, () => true);
    const unrestricted = ray => world.castRay(ray, 38, true, undefined, undefined, player);
    for (const ray of rays) {
      const a = legacy(ray), b = unrestricted(ray);
      assert.deepEqual(a && [a.collider.handle, a.timeOfImpact], b && [b.collider.handle, b.timeOfImpact]);
    }
    const time = fn => {
      const samples = [];
      for (let i = 0; i < 7; i++) {
        const start = performance.now();
        for (const ray of rays) fn(ray);
        if (i > 1) samples.push(performance.now() - start);
      }
      return samples.sort((a, b) => a - b)[2];
    };
    console.log(JSON.stringify({ rays: rays.length, legacyMs: time(legacy), predicateFreeMs: time(unrestricted) }));
  } finally { world.free(); }
} finally { await vite.close(); }
