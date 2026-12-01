import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'vite';

const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
try {
  const { cityPlanTile, createCityPlan, samplePlannedHeight, tileBounds, worldTile } =
    await vite.ssrLoadModule('/src/city-plan.ts');
  const { cityBattleAttention, cityBattlefieldRoutes } = await vite.ssrLoadModule('/src/city-battlefield.ts');
  const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const fixed = createCityPlan('riverside-01');
  assert.equal(hash(fixed), hash(createCityPlan(fixed.seed)));
  const seen = new Set();
  const key = ({ x, z }) => x + ':' + z;
  const meters = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  const area = outline => Math.abs(outline.reduce((sum, a, i) => {
    const b = outline[(i + 1) % outline.length];
    return sum + a.x * b.z - b.x * a.z;
  }, 0)) / 2;
  for (const seed of [fixed.seed, '617d12d196b83dc2', 'a36f6946c9a47022', ...Array.from({ length: 9 }, (_, i) => 'city-' + i)]) {
    const plan = createCityPlan(seed);
    const west = plan.roads.find(road => road.id === 'bridge:17:west').a;
    const east = plan.roads.find(road => road.id === 'exit:east').b;
    const battleRoutes = cityBattlefieldRoutes(plan);
    const crossing = battleRoutes.route(west, east);
    assert.ok(crossing && new Set(crossing.map(point => key(worldTile(point)))).size >= 8,
      'a cross-city route connects the west-bank approach and eastern exit');
    assert.ok(battleRoutes.approaches.some(point => key(point) === key(west)));
    assert.ok(battleRoutes.approaches.every(point => point.y > plan.river.waterY));
    assert.equal(battleRoutes.route({ x: Infinity, z: Infinity }, east), undefined);
    seen.add(hash(plan.roads));
    assert.ok(plan.coverage.length >= 80 && plan.coverage.length <= 100, 'city extent in 500 m tiles');
    assert.ok(plan.bridges.length >= 2 && plan.bridges.length <= 3);
    assert.ok(plan.blocks.every(block => !block.id.startsWith('block:') || block.lots.length > 0),
      'every planned urban block fits at least one real building');
    assert.equal(new Set(plan.roads.map(road => road.id)).size, plan.roads.length);
    const links = new Map();
    for (const road of plan.roads) for (const [a, b] of [[road.a, road.b], [road.b, road.a]]) {
      if (!links.has(key(a))) links.set(key(a), []);
      links.get(key(a)).push(key(b));
    }
    const connected = new Set();
    const queue = [key(plan.roads[0].a)];
    for (const node of queue) {
      if (connected.has(node)) continue;
      connected.add(node);
      for (const neighbor of links.get(node)) if (!connected.has(neighbor)) queue.push(neighbor);
    }
    assert.equal(connected.size, links.size, 'whole road network is connected');
    const pieces = new Map();
    const tiles = [];
    for (let z = -5; z < 5; z++) for (let x = -5; x < 7; x++) {
      const coordinate = { x, z };
      const bounds = tileBounds(coordinate);
      assert.deepEqual(worldTile({ x: bounds.minX + 250, z: bounds.minZ + 250 }), coordinate);
      const tile = cityPlanTile(plan, coordinate);
      tiles.push(tile);
      for (const point of tile.waterOutline) {
        assert.ok(point.x >= bounds.minX - 1e-7 && point.x <= bounds.maxX + 1e-7);
        assert.ok(point.z >= bounds.minZ - 1e-7 && point.z <= bounds.maxZ + 1e-7);
      }
      for (const segment of tile.roads) {
        if (!pieces.has(segment.id)) pieces.set(segment.id, []);
        pieces.get(segment.id).push(segment);
      }
    }
    const tileWaterArea = tiles.reduce((total, tile) => total + area(tile.waterOutline), 0);
    assert.ok(Math.abs(tileWaterArea - area(plan.river.outline)) < 1e-6, 'water clipping preserves area');
    for (const road of plan.roads) {
      const parts = pieces.get(road.id) ?? [];
      parts.sort((a, b) => meters(a.a, road.a) - meters(b.a, road.a));
      assert.ok(parts.length > 0, road.id);
      let previous = road.a;
      for (const part of parts) {
        assert.ok(meters(previous, part.a) < 1e-7, 'gap or overlap on ' + road.id);
        previous = part.b;
      }
      assert.ok(meters(previous, road.b) < 1e-7, road.id);
      const mid = { x: (road.a.x + road.b.x) / 2, z: (road.a.z + road.b.z) / 2 };
      if (!road.bridgeId) assert.ok(samplePlannedHeight(plan, mid) > plan.river.waterY, road.id + ' crosses water');
    }
    for (const bridge of plan.bridges) {
      assert.ok(links.get(key(bridge.a)).length > 1 && links.get(key(bridge.b)).length > 1);
      const mid = { x: (bridge.a.x + bridge.b.x) / 2, z: (bridge.a.z + bridge.b.z) / 2 };
      assert.ok(samplePlannedHeight(plan, mid) < plan.river.waterY, 'bridge actually crosses water');
      assert.ok(bridge.deckY > samplePlannedHeight(plan, bridge.a) && bridge.deckY > samplePlannedHeight(plan, bridge.b));
    }
    for (const expected of [...tiles].reverse()) assert.deepEqual(cityPlanTile(plan, expected.coordinate), expected);
    if (seed === fixed.seed) console.log(JSON.stringify({
      seed, hash: hash(plan), tiles: plan.coverage.length, areaKm2: plan.coverage.length / 4,
      roads: plan.roads.length, bridges: plan.bridges.length, blocks: plan.blocks.length,
      lots: plan.blocks.reduce((sum, block) => sum + block.lots.length, 0),
    }));
  }
  const origin = { x: 2000, z: -1000 }, body = { x: 250, z: 250 };
  const ground = cityBattleAttention(origin, { ground: body });
  assert.equal(ground(body), 60);
  assert.equal(ground({ x: 750, z: 250 }), 20);
  const indirect = cityBattleAttention(origin, {
    reserve: body, remoteGround: [{ x: 3250, z: 250 }],
    view: { from: { x: 250, z: 1250 }, to: { x: 2250, z: 1250 } },
    air: { from: { x: 250, z: 2250 }, to: { x: 2250, z: 2250 } },
  });
  assert.equal(indirect({ x: 375, z: 250 }), 10, 'remote control reduces priority outside the body reserve');
  assert.equal(indirect(body), 60);
  assert.equal(indirect({ x: 1250, z: 1250 }), 20);
  assert.equal(indirect({ x: 1250, z: 2250 }), 20);
  assert.equal(indirect({ x: 3250, z: 250 }), 60);
  assert.equal(seen.size, 12, 'each seed has distinct roads');
  console.log('City plan verified across 12 seeds.');
  const reportedSeed = '158862b0aa94f968';
  const { createPlannedPush } = await vite.ssrLoadModule('/src/planned-push.ts');
  const { createPlannedCheckpoint } = await vite.ssrLoadModule('/src/planned-checkpoint.ts');
  for (const [mode, layout, witness] of [
    ['PUSH', createPlannedPush(reportedSeed), 'block:8:17'],
    ['Checkpoint', createPlannedCheckpoint(reportedSeed, { x: 0, z: 0 }), 'block:2:18'],
  ]) {
    const blockPopulation = layout.architecture.filter(building => building.id.includes('|' + witness + ':'))
      .reduce((sum, building) => sum + building.cells.length, 0);
    const nearSpawn = layout.buildings.filter(cell => meters(cell, layout.spawn) < 100).length;
    assert.ok(blockPopulation >= 12 && nearSpawn >= 20, mode + ' spawn streets must contain buildings');
    console.log(mode, reportedSeed, { blockPopulation, nearSpawn });
  }
  const screenshotSeed = '824aeffed12463db';
  const { alleyPaving } = await vite.ssrLoadModule('/src/alley-paving.ts');
  const { roadDistance, roadOverlapsRect } = await vite.ssrLoadModule('/src/roads.ts');
  for (const [mode, layout] of [
    ['Checkpoint', createPlannedCheckpoint(screenshotSeed, { x: 0, z: 0 })],
    ['PUSH', createPlannedPush(screenshotSeed)],
  ]) {
    const bySize = [1, 2, 3, 4].map(size => layout.architecture.filter(b => b.cells.length === size).length);
    assert.ok(bySize.every(count => count > 20), mode + ' uses every legacy footprint size');
    const alleys = alleyPaving(layout.buildings).filter(path => Math.min(path.w, path.d) <= 3);
    assert.ok(alleys.length > 100, mode + ' creates narrow alleys between real building walls');
    const frontages = layout.buildings.filter(cell => layout.roads.some(road => {
      const c = Math.cos(road.angle), s = Math.sin(road.angle);
      const along = Math.abs((cell.x - road.x) * c - (cell.z - road.z) * s);
      return along < road.w / 2 && roadDistance(road, cell.x, cell.z) - 5 * (Math.abs(c) + Math.abs(s)) <= 3
        && !roadOverlapsRect(road, cell);
    }));
    assert.ok(frontages.length > 50, mode + ' buildings reach within 3 m of the road edge');
    console.log(mode, screenshotSeed, { bySize, narrowAlleys: alleys.length, frontages: frontages.length });
  }
} finally {
  await vite.close();
}
