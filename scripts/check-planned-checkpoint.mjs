import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
try {
  const { BattlefieldAuthority } = await vite.ssrLoadModule('/src/battlefield-authority.ts');
  const { createArena } = await vite.ssrLoadModule('/src/arena.ts');
  const { createPlannedCheckpoint } = await vite.ssrLoadModule('/src/planned-checkpoint.ts');
  const { createPlannedGround } = await vite.ssrLoadModule('/src/planned-ground.ts');
  const { checkpointTimes } = await vite.ssrLoadModule('/src/checkpoint.ts');
  const { loadSettings } = await vite.ssrLoadModule('/src/settings.ts');
  const { CqbNavigation } = await vite.ssrLoadModule('/src/cqb-navigation.ts');
  const { cityGround } = await vite.ssrLoadModule('/src/city-terrain.ts');
  const { createCityPlan, cityPlanTile, worldTile } = await vite.ssrLoadModule('/src/city-plan.ts');
  const { resolveMapSeed } = await vite.ssrLoadModule('/src/map-seed.ts');
  const riverRouteCases = new Map([['riverside-01', 0], ['617d12d196b83dc2', 0], ['f1f4f4e6564144bb', -1]]);
  const clearObjectives = round => {
    for (const name of 'ABC') {
      assert.equal(round.point.name, name);
      assert.equal(round.step(checkpointTimes.capture, true, false), 2);
      assert.equal(round.phase, 'defend');
      round.step(checkpointTimes.defend, true, false);
    }
    assert.equal(round.phase, 'clear');
  };
  const approachEast = (world, z) => {
    const { arena, player } = world;
    // Isolate the exit collider and campaign rules from line-of-sight combat at the approach.
    world.command({ kind: 'clearBots' });
    const start = 245;
    arena.place(start, arena.ground(start, z), z);
    player.yaw = 0;
    world.command({ kind: 'move', action: 'right', down: true });
    for (let tick = 0; tick < 200; tick++) {
      if (tick % 5 === 0) world.beginBatch();
      world.advance();
    }
    world.command({ kind: 'move', action: 'right', down: false });
    assert.equal(world.respawnTick, undefined);
    assert.ok(arena.position.x > 249.55 && arena.position.x < 250, 'player reaches the exit trigger and stops at the wall');
  };
  for (const seed of ['riverside-01', '617d12d196b83dc2', '2c44d2bf8c403672', 'f1f4f4e6564144bb', 'd68c3c45fd10d248', '4285ae5f89632a3d',
    ...Array.from({ length: 3 }, () => resolveMapSeed('random', '').slice('plan:'.length))]) {
    const plan = createCityPlan(seed);
    const { b } = plan.bridges.find(bridge => bridge.id === 'bridge:17');
    const origin = worldTile({ x: b.x + 400, z: b.z });
    const riverTiles = plan.coverage.filter(tile => tile.x === -3 && cityPlanTile(plan, tile).waterOutline.length);
    assert.ok(riverTiles.length > 0);
    for (const tile of riverTiles) {
      const chunk = { x: tile.x - origin.x, z: tile.z - origin.z };
      const layout = createPlannedCheckpoint(seed, chunk);
      assert.ok(layout.spawn.y > plan.river.waterY, seed + ' river tile spawn is on dry land');
      for (const [index, point] of layout.checkpoints.entries()) {
        assert.ok(point.y > plan.river.waterY && Math.abs(point.x) <= 235 && Math.abs(point.z) <= 235,
          seed + ' valid river tile objective ' + JSON.stringify({ tile, point }));
        assert.ok(layout.checkpoints.slice(0, index).every(other => Math.hypot(other.x - point.x, other.z - point.z) >= 60));
      }
      if (riverRouteCases.get(seed) !== tile.z) continue;
      const arena = await createArena('random', 'plan:' + seed, { ...chunk, entry: 'east' });
      const nav = new CqbNavigation(arena, true);
      try {
        assert.deepEqual(arena.layout.checkpoints, layout.checkpoints, 'river objectives stay fixed across entry directions');
        let from = arena.spawn;
        for (const point of arena.layout.checkpoints) {
          const last = nav.path(from, point, undefined, 26000).at(-1) ?? from;
          assert.ok(Math.hypot(last.x - point.x, last.z - point.z) < 6, seed + ' disconnected river objective ' + point.name);
          from = { x: last.x, y: last.y, z: last.z };
        }
      } finally { nav.dispose(); arena.dispose(); }
    }
  }
  for (const seed of ['riverside-01', '617d12d196b83dc2', 'a36f6946c9a47022']) {
    const effects = [];
    const world = await BattlefieldAuthority.create('random', 'plan:' + seed, loadSettings(), 0, effect => effects.push(effect), () => {});
    try {
      const { arena, campaign, combat } = world;
      const layout = arena.layout;
      assert.equal(layout.size.length, 500);
      assert.ok(layout.plannedCampaign && layout.plannedGround);
      assert.equal(combat.checkpoint.points.map(point => point.name).join(''), 'ABC');
      assert.ok(arena.canOccupy(arena.spawn.x, arena.spawn.y, arena.spawn.z));
      for (const team of ['friendly', 'hostile']) assert.ok(combat.targets.some(bot => bot.cqb.team === team), team + ' spawned');
      const opposite = createPlannedCheckpoint(seed, { x: 0, z: 0, entry: 'east', entryAlong: 80 });
      assert.deepEqual(layout.checkpoints, opposite.checkpoints, 'capture areas are invariant under entering from another side');
      if (seed === 'riverside-01') {
        const preview = createPlannedGround(seed);
        const worldPoint = (item, city) => [item.x + city.worldOrigin.x, item.z + city.worldOrigin.z];
        const inCampaignTile = asset => asset.cells.some(cell => {
          const [x, z] = worldPoint(cell, preview);
          return Math.abs(x - layout.worldOrigin.x) < 250 && Math.abs(z - layout.worldOrigin.z) < 250;
        });
        const relevant = preview.architecture.filter(inCampaignTile);
        assert.ok(relevant.length > 40);
        assert.deepEqual(relevant.map(asset => asset.id), layout.architecture.map(asset => asset.id));
        for (const [i, asset] of relevant.entries()) {
          assert.deepEqual(worldPoint(asset.cells[0], preview), worldPoint(layout.architecture[i].cells[0], layout));
          assert.equal(asset.y, layout.architecture[i].y);
        }
      }

      const nav = new CqbNavigation(arena);
      const objective = combat.checkpoint.point;
      const path = nav.path(arena.spawn, objective);
      assert.ok(path.length > 0, 'stock navigation can reach A from ingress');
      assert.equal(world.nextCity(), undefined);
      const eastEdge = layout.plannedCampaign.districts
        .filter(tile => tile.z === 0).sort((a, b) => b.x - a.x)[0];
      assert.equal(campaign.nextChunk(eastEdge, { x: 249.6, y: 0, z: 32 }), undefined, 'ground campaign boundary');
      {
        const order = [5, -5, 8, -8].map(offset => ({ x: arena.spawn.x, z: arena.spawn.z + offset }))
          .map(p => ({ ...p, y: arena.ground(p.x, p.z) }))
          .find(p => arena.canOccupy(p.x, p.y + .06, p.z) && arena.botSegment(arena.spawn, p));
        assert.ok(order);
        world.command({ kind: 'tacticalPlayer', active: true });
        world.command({ kind: 'tacticalMove', unit: { kind: 'player', id: 0 }, point: order, request: 1 });
        const distance = () => Math.hypot(arena.position.x - order.x, arena.position.z - order.z);
        for (let i = 0; i < 420 && distance() > 1.25; i++) {
          if (i % 5 === 0) world.beginBatch();
          world.advance();
        }
        assert.ok(effects.some(event => event.kind === 'tacticalMove' && event.request === 1 && event.point),
          'HOME command was accepted by the authoritative simulation');
        assert.ok(distance() <= 1.25, seed + ' HOME player did not physically reach the commanded area');
        world.command({ kind: 'tacticalPlayer', active: false });
        combat.time = 10;
        world.advance();
        assert.ok(world.simulation.escort?.vehicle.kind === 'xm30', 'checkpoint escort spawns on planned terrain');
      }
      approachEast(world, 32);
      assert.equal(world.nextCity(), undefined, 'the physical exit stays locked before the objectives are secured');
      clearObjectives(combat.checkpoint);
      campaign.clear(world.chunk);
      const next = world.nextCity();
      assert.deepEqual(next, { x: 1, z: 0, entry: 'west', entryAlong: arena.position.z });
      assert.ok(Math.abs(next.entryAlong - 32) < .5);
      await world.travel(next);
      assert.equal(world.arena.layout.worldOrigin.x, layout.worldOrigin.x + 500);
      assert.equal(world.combat.checkpoint.point.name, 'A');
      for (const z of [-250, -123, 0, 142, 250])
        assert.ok(Math.abs(cityGround(layout.terrain, 250, z) - cityGround(world.arena.layout.terrain, -250, z)) < 1e-7,
          'terrain joins at the campaign transition');
      await world.travel({ x: 0, z: 0, entry: 'east' });
      assert.equal(world.combat.checkpoint.phase, 'clear');
      await world.travel({ ...eastEdge, entry: 'west' });
      clearObjectives(world.combat.checkpoint);
      campaign.clear(world.chunk);
      approachEast(world, 32);
      assert.equal(world.nextCity(), undefined, 'cleared tile still cannot transition past the physical campaign boundary');
      const finalTile = layout.plannedCampaign.goal;
      await world.travel({ ...finalTile, entry: 'west' });
      clearObjectives(world.combat.checkpoint);
      const arrival = world.arena.layout.plannedCampaign.arrival;
      assert.ok(world.arena.canOccupy(arrival.x, arrival.y, arrival.z));
      world.arena.place(arrival.x, arrival.y, arrival.z);
      world.advance();
      assert.ok(campaign.won);
      console.log(seed, 'checkpoint authority, navigation, physical exits, outer boundary, and campaign victory verified');
    } finally {
      world.dispose();
    }
  }
} finally {
  await vite.close();
}
