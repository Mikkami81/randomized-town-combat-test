import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
try {
  const { BattlefieldAuthority } = await vite.ssrLoadModule('/src/battlefield-authority.ts');
  const { resolveMapSeed } = await vite.ssrLoadModule('/src/map-seed.ts');
  const { loadSettings } = await vite.ssrLoadModule('/src/settings.ts');
  const { cityTerrainMesh } = await vite.ssrLoadModule('/src/city-terrain.ts');
  const { EncounterRound } = await vite.ssrLoadModule('/src/checkpoint.ts');
  const seed = resolveMapSeed('encounter', '16387845ec3d6a7c');
  function checkTerrain(arena) {
    const { size, terrain } = arena.layout;
    assert.equal(size.length, 2500);
    assert.equal(size.width, 2500);
    assert.equal((terrain.columns - 1) * terrain.step, size.length);
    assert.equal((terrain.rows - 1) * terrain.step, size.width);
    const { vertices } = cityTerrainMesh(terrain);
    assert.equal(vertices[0], -size.length / 2);
    assert.equal(vertices[2], -size.width / 2);
    assert.equal(vertices.at(-3), size.length / 2);
    assert.equal(vertices.at(-1), size.width / 2);
    for (const x of [-size.length / 2 + 10, size.length / 2 - 10]) {
      for (const z of [-size.width / 2 + 10, size.width / 2 - 10]) {
        const ground = arena.ground(x, z);
        const drop = arena.shotDistance({ x, y: ground + 3, z }, { x: 0, y: -1, z: 0 }, 5);
        assert.ok(drop !== null && Math.abs(drop - 3) < .02, 'collision reaches all four corners');
      }
    }
  }
  const settings = loadSettings();
  settings.loadout[4] = 'designator';
  const events = [];
  const world = await BattlefieldAuthority.create('encounter', seed, settings, 0, event => events.push(event), () => {});
  const { arena, combat, fleet } = world;
  try {
    checkTerrain(arena);
    assert.ok(arena.layout.buildings.length > 100);
    for (const building of arena.layout.buildings) {
      assert.ok(Math.abs(building.x) + building.w / 2 <= 250 && Math.abs(building.z) + building.d / 2 <= 250);
    }
    const round = combat.checkpoint;
    assert.ok(round instanceof EncounterRound);
    assert.deepEqual(round.point.cells, []);
    assert.equal(round.point.x, 0);
    assert.equal(round.point.z, 0);
    combat.selectSlot(4);
    assert.equal(combat.armed, false);
    combat.selectSlot(0);
    const starting = combat.targets.map(bot => ({ bot, x: bot.x }));
    for (const side of ['friendly', 'hostile']) {
      const units = combat.targets.filter(bot => bot.cqb.team === side);
      assert.equal(units.length, 40);
      assert.equal(new Set(units.map(bot => bot.cqb.squadId)).size, 5);
      assert.ok(units.every(bot => Math.sign(bot.x) === (side === 'friendly' ? -1 : 1)
        && Math.abs(bot.x) > 270 && Math.abs(bot.x) < 310 && Math.abs(bot.z) < 250));
      assert.equal(new Set(arena.layout.squads.filter(spawn => spawn.team === side).map(spawn => spawn.z)).size, 5);
    }
    world.command({ kind: 'spawnVehicle' });
    world.command({ kind: 'flightToggle' });
    world.command({ kind: 'airDesignate', ray: { origin: arena.position, direction: { x: 1, y: 0, z: 0 } } });
    assert.equal(fleet.vehicles.length, 0);
    assert.equal(world.flight, undefined);
    assert.equal(world.airPatrol, undefined);
    for (let tick = 0; tick < 720; tick++) world.advance();
    const moved = new Set(starting.filter(({ bot, x }) => Math.abs(x) - Math.abs(bot.x) > 6)
      .map(({ bot }) => bot.cqb.team + ':' + bot.cqb.squadId));
    assert.equal(moved.size, 10, 'all ten squads depart toward the town');
    const fullApproach = process.argv.includes('--contact');
    if (fullApproach || process.argv.includes('--march')) {
      for (let tick = 720; tick < 1440; tick++) world.advance();
      for (const side of ['friendly', 'hostile']) assert.ok(combat.targets.some(bot => bot.cqb.team === side
        && bot.health.hp > 0 && Math.abs(bot.x) < 220), side + ' has reached town in 24 seconds');
      if (fullApproach) {
        const firedInTown = new Set();
        for (let tick = 1440; tick < 9000; tick++) {
          world.advance();
          if (tick % 6 !== 0) continue;
          for (const bot of combat.targets) if (Math.abs(bot.x) < 250 && Math.abs(bot.z) < 250 && bot.shotUntil > combat.time)
            firedInTown.add(bot.cqb.team);
        }
        const leaders = [...combat.squadFirst.squads.values()].map(({ team, leader }) => [team, Math.round(leader.x), Math.round(leader.z)]);
        assert.equal(firedInTown.size, 2, 'both teams fire in town, current squad leaders: ' + JSON.stringify(leaders));
        console.log('Both teams reached the town and opened fire within 150 simulated seconds.');
      }
    }
    world.command({ kind: 'restartLife' });
    assert.equal(world.respawnTick, Infinity);
    const count = combat.targets.length;
    for (const bot of combat.targets) if (bot.cqb.team === 'hostile') bot.health.hp = 0;
    world.advance();
    assert.equal(round.outcome, 'friendly');
    assert.equal(combat.targets.length, count);
    assert.ok(!events.some(event => event.kind === 'respawn'));
    const timed = new EncounterRound(round.points);
    timed.stepSurvivors(599, 39, 40);
    assert.equal(timed.outcome, undefined);
    timed.stepSurvivors(1, 39, 40);
    assert.equal(timed.outcome, 'hostile');
    const draw = new EncounterRound(round.points);
    draw.stepSurvivors(600, 30, 30);
    assert.equal(draw.outcome, 'draw');
    console.log('Encounter: map, rosters, departure, disabled support, no respawn, elimination, timer and draw passed.');
  } finally { world.dispose(); }

  const checkpoint = await BattlefieldAuthority.create('random', resolveMapSeed('random', seed), loadSettings(), 0, () => {}, () => {});
  try {
    const { layout } = checkpoint.arena;
    assert.equal(layout.townBattle, 'checkpoint');
    assert.deepEqual(layout.size, arena.layout.size);
    checkTerrain(checkpoint.arena);
    assert.deepEqual(layout.buildings, arena.layout.buildings);
    assert.equal(layout.checkpoints.length, 3);
    assert.notEqual(layout.squads[0].x, layout.squads[1].x);
    assert.equal(checkpoint.campaign, undefined);
    const round = checkpoint.combat.checkpoint;
    assert.equal(round.step(30, true, false), 2);
    assert.equal(round.phase, 'defend');
    round.step(120, true, false);
    assert.equal(round.point.name, 'B');
    console.log('Checkpoint: shared deterministic city, fixed opposing spawns and original capture/defend rules passed.');
  } finally { checkpoint.dispose(); }
} finally { await vite.close(); }
