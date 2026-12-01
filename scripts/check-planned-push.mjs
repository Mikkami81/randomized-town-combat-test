import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { readFile } from 'node:fs/promises';

const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
const originalFetch = globalThis.fetch;
try {
  globalThis.fetch = async (...args) => {
    const name = String(args[0]).split('/').at(-1);
    return name === 'fixed-region.bin'
      ? new Response(await readFile(new URL('../src/map-assets/' + name, import.meta.url))) : originalFetch(...args);
  };
  const { BattlefieldAuthority } = await vite.ssrLoadModule('/src/battlefield-authority.ts');
  const { createArena } = await vite.ssrLoadModule('/src/arena.ts');
  const { resolveMapSeed } = await vite.ssrLoadModule('/src/map-seed.ts');
  const { cityTileSize } = await vite.ssrLoadModule('/src/city-plan.ts');
  const { createPlannedCheckpoint } = await vite.ssrLoadModule('/src/planned-checkpoint.ts');
  const { loadSettings } = await vite.ssrLoadModule('/src/settings.ts');
  const { pushDistrictBounds, pushRules } = await vite.ssrLoadModule('/src/push.ts');
  const { advancePushDistrict } = await vite.ssrLoadModule('/src/push-district-simulation.ts');
  const { CqbNavigation } = await vite.ssrLoadModule('/src/cqb-navigation.ts');
  for (const map of ['random', 'push']) {
    const fresh = resolveMapSeed(map, '  ');
    if (map === 'random') assert.match(fresh, /^town:[0-9a-f]{16}$/);
    else assert.equal(fresh, 'fixed-region');
    assert.equal(resolveMapSeed(map, fresh), fresh, 'copying a displayed seed reproduces it exactly');
    assert.equal(resolveMapSeed(map, '  617d12d196b83dc2 '), map === 'random' ? 'town:617d12d196b83dc2' : '617d12d196b83dc2');
  }
  assert.equal(resolveMapSeed('cqb', 'planned'), '');
  assert.equal(resolveMapSeed('cityplan', ''), 'fixed-region');
  const seeds = process.argv.length > 2 ? process.argv.slice(2) : ['riverside-01', '617d12d196b83dc2', 'a36f6946c9a47022'];
  for (const seed of seeds) {
    const replies = new Map();
    const world = await BattlefieldAuthority.create('push', seed === 'fixed-region' ? seed : 'plan:' + seed, loadSettings(), 0, effect => {
      if (effect.kind === 'tacticalMove') replies.set(effect.request, effect.point);
    }, () => {});
    try {
      const { arena, combat } = world;
      const { layout } = arena;
      assert.ok(layout.plannedGround);
      const { loaded, entries, enemySpawns } = layout.push;
      assert.deepEqual(loaded, [0, 1, 2, 3, 4, 5]);
      assert.equal(layout.checkpoints.map(point => point.name).join(''), 'ABCDEF');
      assert.ok(world.simulation.escort?.vehicle.kind === 'xm30');
      assert.ok(combat.targets.some(bot => bot.cqb.team === 'friendly'));
      assert.ok(combat.targets.some(bot => bot.cqb.team === 'hostile'));
      const checkpointStart = createPlannedCheckpoint(seed, { x: 0, z: 0 });
      const offset = { x: (layout.worldOrigin.x - checkpointStart.worldOrigin.x) / cityTileSize,
        z: (layout.worldOrigin.z - checkpointStart.worldOrigin.z) / cityTileSize };
      const otherMode = createPlannedCheckpoint(seed, offset);
      const buildings = new Map(layout.architecture.map(asset => [asset.id, asset]));
      let matches = 0;
      for (const asset of otherMode.architecture) {
        const shared = buildings.get(asset.id);
        if (!shared) continue;
        matches++;
        const point = (cell, map) => [cell.x + map.worldOrigin.x, cell.z + map.worldOrigin.z];
        assert.deepEqual(point(asset.cells[0], otherMode), point(shared.cells[0], layout));
        assert.equal(asset.y, shared.y);
        assert.deepEqual(asset.materialSlots, shared.materialSlots);
      }
      assert.ok(matches >= 45, 'same seed shares city geometry across mission modes');

      const round = combat.pushRound;
      const navigation = new CqbNavigation(arena, true);
      const escort = world.simulation.escort;
      const gap = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
      const walk = (goal, reached, onStep = () => {}) => {
        const path = navigation.path({ ...arena.position }, goal, undefined, 26000);
        assert.ok(path.length || reached(), seed + ' cannot plan infantry route to ' + JSON.stringify(goal));
        let steps = 0;
        for (const [index, node] of path.entries()) {
          const next = path[index + 1];
          const canAdvance = () => gap(arena.position, node) <= .10 || gap(arena.position, node) <= .48
            && !node.doorway && !node.stair && !next?.stair && (!next || arena.botSegment(arena.position, next));
          while (!reached() && !canAdvance() && steps++ < 9500) {
            const scale = Math.min(.11, gap(arena.position, node)) / gap(arena.position, node);
            arena.move((node.x - arena.position.x) * scale, (node.z - arena.position.z) * scale);
            onStep();
          }
          if (reached()) return;
        }
        assert.ok(reached(), seed + ' infantry stopped at ' + JSON.stringify({
          position: arena.position, goal, path: path.map(({x, y, z}) => [x, y, z]), vehicle: { x: escort.vehicle.x, z: escort.vehicle.z }, steps,
        }));
      };
      for (let index = 0; index < entries.length; index++) {
        const { minX, maxX, minZ, maxZ } = pushDistrictBounds(index);
        const inDistrict = p => p.x > minX && p.x < maxX && p.z > minZ && p.z < maxZ;
        assert.ok(inDistrict(round.point) && inDistrict(entries[index]) && enemySpawns[index].every(inDistrict));
        assert.ok(arena.isRoadAt(round.point.x, round.point.z), 'objective sits on the shared road network');
        assert.ok(arena.canOccupy(entries[index].x, entries[index].y + .06, entries[index].z), 'entry volume is clear '
          + JSON.stringify({ seed, index, entry: entries[index], ground: arena.ground(entries[index].x, entries[index].z),
            vehicles: world.fleet.vehicles.map(({ x, z }) => ({ x, z })) }));
        assert.equal(combat.playerRespawn(arena), entries[index]);
        const objective = round.point;
        const infantry = navigation.path(entries[index], objective);
        assert.ok(infantry.length && gap(infantry.at(-1), objective) < pushRules.captureRadius,
          seed + ' infantry could not reach ' + objective.name);
        walk(objective, () => round.playerInside(arena.position, true));
        world.command({ kind: 'tacticalMove', request: index,
          unit: { kind: 'vehicle', id: escort.vehicle.authorityId }, point: objective });
        for (let tick = 0; tick < 12000 && escort.moveOrder?.stationedAt === undefined; tick++) {
          combat.time += 1 / 60;
          escort.stepDriver(combat, 1 / 60);
        }
        assert.ok(replies.get(index), seed + ' HOME did not confirm a route to ' + objective.name);
        assert.ok(escort.moveOrder?.stationedAt !== undefined && gap(escort.vehicle, objective) <= pushRules.defenseRadius,
          seed + ' escort did not park in ' + objective.name + ' defense range; distance ' + gap(escort.vehicle, objective)
          + ' ' + JSON.stringify({ reply: replies.get(index), destination: escort.moveOrder?.destination }));
        assert.ok(gap(replies.get(index), escort.moveOrder.destination ?? objective) <= .8,
          seed + ' HOME is displaying an outdated parking destination for ' + objective.name);
        assert.equal(round.step(pushRules.capture, round.playerInside(arena.position, true), false), 5);
        assert.equal(round.phase, 'defend');
        round.step(pushRules.defend, round.playerInside(arena.position, true), false);
        if (index < entries.length - 1) {
          assert.equal(advancePushDistrict(arena, combat, true), undefined, 'securing an objective keeps the current district');
          const next = entries[index + 1];
          walk(next, () => gap(arena.position, next) <= 1, () => advancePushDistrict(arena, combat, true));
          assert.equal(round.index, index + 1);
          assert.deepEqual(arena.spawn, next);
        }
      }
      navigation.dispose();
      assert.ok(round.won);
      console.log(seed, 'PUSH stages A–F, XM30, respawns, and shared buildings verified', matches);
    } finally { world.dispose(); }
  }
  // Exercise the actual resolver used by the new-game menu.
  const generated = resolveMapSeed('random', '');
  const raw = generated.slice('town:'.length);
  for (const mode of ['random', 'push']) {
    const arena = await createArena(mode, 'plan:' + raw);
    try {
      assert.equal(arena.layout.plannedGround.worldSeed, raw);
      assert.equal(arena.layout.checkpoints.length, mode === 'push' ? 6 : 3);
      assert.ok(arena.canOccupy(arena.spawn.x, arena.spawn.y + .06, arena.spawn.z));
    } finally { arena.dispose(); }
  }
  console.log('The previous planned map format still opens both campaign modes.', generated);
} finally {
  globalThis.fetch = originalFetch;
  await vite.close();
}
