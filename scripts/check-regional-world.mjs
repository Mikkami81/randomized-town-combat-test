import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { Color, Frustum, Vector3 } from 'three';

const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
try {
  const { createCityPlan, samplePlannedHeight } = await vite.ssrLoadModule('/src/city-plan.ts');
  const { createRegionalWorld, regionalHeight, regionalRiver, regionalTileKey, regionalChildren, RegionalTileSelection } =
    await vite.ssrLoadModule('/src/regional-world.ts');
  const { RegionalSurface, sampleRegionalTile } = await vite.ssrLoadModule('/src/regional-surface.ts');
  const { RegionalScenery } = await vite.ssrLoadModule('/src/regional-scenery.ts');
  const { createLandcover, landcoverSize, landcoverUv } = await vite.ssrLoadModule('/src/regional-landcover.ts');
  const close = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) <= tolerance, a + ' != ' + b);
  const origin = { x: -250, z: 250 }, columns = 201, step = 2.5;
  for (const seed of ['riverside-01', '617d12d196b83dc2', 'a36f6946c9a47022']) {
    const city = createCityPlan(seed), world = createRegionalWorld(city);
    assert.deepEqual(world, createRegionalWorld(createCityPlan(seed)));
    assert.equal(world.settlements.length, 4);
    assert.equal(world.oases.length, 4);
    assert.ok(world.hills.every(hill => hill.height >= 100 && hill.height <= 300));
    for (const side of [-1, 1]) {
      const source = city.roads.find(road => road.id === (side === 1 ? 'exit:east' : 'bridge:17:west'));
      const highway = world.roads.filter(road => road.id.startsWith('regional:' + side + ':'));
      assert.deepEqual(highway[0].a, side === 1 ? source.b : source.a);
      for (let i = 1; i < highway.length; i++) assert.deepEqual(highway[i].a, highway[i - 1].b);
      assert.equal(highway.at(-1).b.x, side * 32000);
    }
    for (const z of [-2500, 2500]) {
      const inside = regionalRiver(world, z), outside = regionalRiver(world, z + Math.sign(z) * .001);
      close(inside.x, outside.x);
      close(inside.width, outside.width);
    }
    for (const [x, z] of [[32000, 2000], [-32000, -2000], [24000, 32000], [68000, 45000]])
      close(regionalHeight(world, x, z), 11);

    const heights = Array.from({ length: columns * columns }, (_, index) => {
      const x = index % columns * step - 250 + origin.x;
      const z = Math.floor(index / columns) * step - 250 + origin.z;
      return samplePlannedHeight(city, { x, z });
    });
    const terrain = { columns, step, heights };
    const surface = new RegionalSurface(world, origin, terrain);
    let area = 0;
    for (let i = 0; i < surface.apron.length; i += 9) {
      const [ax, ay, az, bx, by, bz, cx, cy, cz] = surface.apron.slice(i, i + 9);
      area += Math.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax)) * .5;
      close(surface.apronHeight(origin.x + (ax + bx + cx) / 3, origin.z + (az + bz + cz) / 3),
        (ay + by + cy) / 3, .00001);
    }
    close(area, 1000 ** 2 - 500 ** 2);
    const apronRoot = { x: 0, z: 0, size: 4000 };
    const apronFine = { x: 250, z: 0, size: 250 };
    const rootFromApron = surface.build(apronRoot), fineFromApron = surface.build(apronFine);
    for (let i = 0; i <= 16; i++) {
      const z = i * 250 / 16;
      const border = surface.apronHeight(surface.outer.maxX, z);
      close(sampleRegionalTile(apronRoot, rootFromApron.heights, surface.outer.maxX, z), border, .00005);
      close(sampleRegionalTile(apronFine, fineFromApron.heights, surface.outer.maxX, z), border, .00005);
    }
    const west = { x: -4000, z: 0, size: 4000 };
    const east = { x: 0, z: 0, size: 4000 };
    const a = surface.build(west);
    for (const child of regionalChildren(east).filter(tile => tile.x === 0)) {
      for (const leaf of [child, ...regionalChildren(child).filter(tile => tile.x === 0)]) {
        const b = surface.build(leaf);
        for (let i = 0; i <= 16; i++) {
          const z = leaf.z + leaf.size / 16 * i;
          close(sampleRegionalTile(west, a.heights, 0, z), sampleRegionalTile(leaf, b.heights, 0, z), .00005);
        }
      }
    }
    const selection = new RegionalTileSelection();
    const loaded = new Set(selection.roots.map(regionalTileKey));
    let built = 0;
    const cover = visible => {
      assert.equal(visible.reduce((sum, tile) => sum + tile.size ** 2, 0), 64000 ** 2);
      for (const tile of visible) assert.ok(loaded.has(regionalTileKey(tile)));
      for (const tile of visible.filter(t => t.size < 4000)) {
        for (const size of [1000, 4000].filter(s => s > tile.size)) assert.ok(!visible.some(ancestor =>
          ancestor.size === size && ancestor.x === Math.floor(tile.x / size) * size && ancestor.z === Math.floor(tile.z / size) * size));
      }
    };
    const flight = Array.from({ length: 640 }, (_, i) => {
      const step = i < 320 ? i : 640 - i;
      return { x: origin.x + 80 * step, z: origin.z + 20 * step, y: i < 20 || i > 620 ? 6 : 175,
        speedX: (i < 320 ? 1 : -1) * 320, speedZ: (i < 320 ? 1 : -1) * 80 };
    });
    const start = performance.now();
    for (const observer of flight) {
      const { visible, wanted } = selection.select(observer, key => loaded.has(key));
      cover(visible);
      const job = wanted.find(tile => !loaded.has(regionalTileKey(tile)));
      if (job) { surface.build(job); loaded.add(regionalTileKey(job)); built++; }
    }
    const high = new RegionalTileSelection().select({ x: origin.x, y: 6500, z: origin.z }, key => loaded.has(key));
    const low = selection.select({ x: origin.x, y: 5, z: origin.z }, key => loaded.has(key));
    assert.ok(low.wanted.length > high.wanted.length, 'ground and high-altitude observers refine different footprints');
    if (seed === 'riverside-01') {
      const scenery = new RegionalScenery(seed, origin, terrain);
      const atlas = scenery.root.children[0].material.map;
      assert.equal(atlas.image.width, landcoverSize);
      assert.ok(atlas.generateMipmaps, 'distant ground uses mipmapped coverage');
      assert.deepEqual(atlas.image.data, createLandcover(world), 'land cover is deterministic for the world seed');
      const sample = (x, z) => {
        const offset = (Math.floor(landcoverUv(z, 'z') * landcoverSize) * landcoverSize
          + Math.floor(landcoverUv(x) * landcoverSize)) * 4;
        return atlas.image.data.slice(offset, offset + 3);
      };
      const oasis = world.oases[0], oasisColor = sample(oasis.x, oasis.z);
      assert.ok(oasisColor[1] > oasisColor[0] + 15, 'oasis has a visible vegetation patch');
      let canal = 0, crops = 0;
      const pixels = atlas.image.data;
      for (let i = 4; i < pixels.length; i += 4) {
        const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
        if (g > r + 24 && b > r + 20) canal++;
        if (g > r + 12 && b + 13 < g) crops++;
      }
      assert.ok(canal > 1000 && crops > canal, 'water channels and cultivated tones are both visible');
      const roadColors = ['#655e54', '#988574'].map(color => new Color(color));
      const roadColor = (attribute, index) => roadColors.some(color => Math.abs(attribute.getX(index) - color.r) < 1e-6
        && Math.abs(attribute.getY(index) - color.g) < 1e-6 && Math.abs(attribute.getZ(index) - color.b) < 1e-6);
      let roadTriangles = 0;
      const checked = new Set();
      const assertRoadClearance = tile => {
        const key = regionalTileKey(tile);
        if (checked.has(key)) return;
        checked.add(key);
        const { geometry } = scenery.patches.get(key).mesh;
        const p = geometry.getAttribute('position'), c = geometry.getAttribute('color');
        const { heights } = surface.build(tile);
        for (let i = 0; i < geometry.index.count; i += 3) {
          const a = geometry.index.getX(i), b = geometry.index.getX(i + 1), d = geometry.index.getX(i + 2);
          if (!roadColor(c, a)) continue;
          const x = origin.x + (p.getX(a) + p.getX(b) + p.getX(d)) / 3;
          const z = origin.z + (p.getZ(a) + p.getZ(b) + p.getZ(d)) / 3;
          const y = (p.getY(a) + p.getY(b) + p.getY(d)) / 3;
          assert.ok(y - sampleRegionalTile(tile, heights, x, z) > .43, 'road triangle intersects regional terrain');
          roadTriangles++;
        }
      };
      for (const tile of selection.roots) assertRoadClearance(tile);
      assert.ok(roadTriangles > 1000, 'regression samples visible road triangles across the region');
      const apronMesh = scenery.root.children[0];
      const positions = apronMesh.geometry.getAttribute('position');
      const colors = apronMesh.geometry.getAttribute('color');
      const uvs = apronMesh.geometry.getAttribute('uv');
      close(uvs.getX(0), landcoverUv(positions.getX(0) + origin.x));
      close(uvs.getY(0), landcoverUv(positions.getZ(0) + origin.z, 'z'));
      const wallColors = new Set();
      let roofs = 0;
      for (const { mesh } of scenery.patches.values()) {
        const uv = mesh.geometry.getAttribute('uv'), tint = mesh.geometry.getAttribute('color');
        for (let i = 0; i < uv.count; i++) {
          if (uv.getY(i) <= landcoverUv(32000, 'z')) continue;
          if (uv.getX(i) > .5) roofs++;
          else wallColors.add([tint.getX(i), tint.getY(i), tint.getZ(i)].join(':'));
        }
      }
      assert.ok(roofs > 0 && wallColors.size > 1, 'Regional buildings use textured roofs and varying facade tints');
      const edge = surface.outer.maxX - origin.x;
      const onEastEdge = [];
      let apronRoadVertices = 0;
      for (let i = 0; i < positions.count; i++) {
        if (!roadColor(colors, i)) continue;
        close(uvs.getX(i), .5 / landcoverSize);
        close(uvs.getY(i), .5 / landcoverSize);
        const x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i);
        const ground = surface.apronHeight(origin.x + x, origin.z + z);
        const radius = Math.max(Math.abs(x), Math.abs(z));
        const lift = .16 + .29 * Math.max(0, Math.min(1, (radius - 250) / 250));
        assert.ok(y >= ground + lift - .0002, 'apron pavement follows the rendered height surface');
        if (Math.abs(x - edge) < 1e-5 && Math.abs(y - ground - .45) < .0002) onEastEdge.push(z);
        apronRoadVertices++;
      }
      assert.ok(apronRoadVertices > 1000 && onEastEdge.length > 3, 'roads reach the apron seam at the shared regional height offset');
      const apronIndices = apronMesh.geometry.index;
      for (let i = 0; i < apronIndices.count; i += 3) {
        const a = apronIndices.getX(i), b = apronIndices.getX(i + 1), d = apronIndices.getX(i + 2);
        if (!roadColor(colors, a)) continue;
        const x = (positions.getX(a) + positions.getX(b) + positions.getX(d)) / 3;
        const y = (positions.getY(a) + positions.getY(b) + positions.getY(d)) / 3;
        const z = (positions.getZ(a) + positions.getZ(b) + positions.getZ(d)) / 3;
        assert.ok(y - surface.apronHeight(origin.x + x, origin.z + z) >= .1598, 'apron road triangle cuts through the ground');
      }
      // Exercise the same Three.js geometry path used by the game, without a browser or GPU.
      const frustum = new Frustum();
      const cameraPosition = new Vector3();
      for (let i = 0; i < 1440; i++) {
        const distance = i < 720 ? i : 1440 - i;
        const direction = i < 720 ? 1 : -1;
        cameraPosition.set(distance * 32, 150, distance * 19);
        assert.ok(scenery.update(cameraPosition, frustum, i * 140, true, { speedX: direction * 228, speedZ: direction * 136 }) >= 256);
        assert.ok(scenery.diagnostics.cached <= 640);
        if (i % 36 === 0) {
          for (const tile of scenery.visible.filter(tile => tile.size < 4000)) assertRoadClearance(tile);
          const selected = new Set(scenery.visible.map(regionalTileKey));
          assert.ok(scenery.coarseBatches.some(batch => batch.mesh.visible), 'distant terrain uses merged submissions');
          for (const { keys, mesh, parts } of scenery.coarseBatches) {
            if (mesh.visible) {
              assert.ok(keys.every(key => selected.has(key)));
              assert.ok(parts.every(part => !part.visible));
              assert.equal(mesh.geometry.index.count, parts.reduce((sum, part) => sum + part.geometry.index.count, 0));
            } else for (const [index, key] of keys.entries()) {
              assert.equal(parts[index].visible, selected.has(key), 'refining a tile keeps its siblings visible');
            }
          }
        }
      }
      assert.ok(scenery.diagnostics.evictions > 0, 'flight tests actual cache pressure and releases old geometry');
      assert.ok(scenery.root.children.some(mesh => mesh.visible && mesh.geometry.getAttribute('color').count
        === mesh.geometry.getAttribute('position').count));
      scenery.dispose();
      assert.equal(scenery.root.children.length, 0);
    }
    console.log(seed, 'regional coverage, aprons, cross-LOD edges and 52 km round trip passed',
      JSON.stringify({ loadedDuringFlight: built, elapsedMs: Math.round(performance.now() - start) }));
  }
} finally {
  await vite.close();
}
