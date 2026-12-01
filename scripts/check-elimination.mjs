import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
try {
  const { BattlefieldAuthority } = await vite.ssrLoadModule('/src/battlefield-authority.ts');
  const { loadSettings } = await vite.ssrLoadModule('/src/settings.ts');
  const { roadPoint, onRoad, cityRoadWidths } = await vite.ssrLoadModule('/src/roads.ts');
  const seeds = process.argv.slice(2);
  for (const seed of seeds.length ? seeds : ['riverside-01', '617d12d196b83dc2', 'a36f6946c9a47022']) {
    const world = await BattlefieldAuthority.create('elimination', seed, loadSettings(), 0, () => {}, () => {});
    try {
      const { arena, combat, fleet } = world;
      const team = side => combat.targets.filter(bot => bot.cqb.team === side);
      const initialDeployment = () => {
        assert.equal(team('friendly').length, 128);
        assert.equal(team('hostile').length, 128);
        assert.equal(fleet.vehicles.filter(vehicle => vehicle.kind === 'xm30').length, 4);
        assert.equal(world.simulation.orderedCrews.size, 4);
      };
      initialDeployment();
      assert.ok([...world.simulation.orderedCrews.values()].every(crew => crew.infantryEscort));
      assert.equal(arena.layout.elimination.friendly.length, 16);
      assert.ok(arena.canOccupy(arena.spawn.x, arena.spawn.y, arena.spawn.z));
      for (const spawn of arena.layout.elimination.friendly) {
        const approach = arena.layout.roads.find(road => {
          const start = roadPoint(road, -road.w / 2);
          return Math.hypot(start.x - spawn.x, start.z - spawn.z) < .01 && road.main;
        });
        assert.ok(approach, 'every perimeter camp has a generated road into the city');
        const end = roadPoint(approach, -approach.w / 2 + 10);
        assert.ok(arena.botSegment(spawn, { ...end, y: arena.botGround(end.x, end.z) }),
          'the first section of each access road is walkable');
      }
      world.advance();
      for (const crew of world.simulation.orderedCrews.values()) crew.escortUpdateAt = 0;
      const goals = [...world.simulation.orderedCrews.values()].flatMap(crew => crew.escortInfantry(combat) ?? []);
      assert.equal(goals.length, 4, 'all XM30s have a roadside infantry escort station');
      for (const goal of goals) assert.ok(arena.layout.roads.some(road =>
        Math.min(road.w, road.d) >= cityRoadWidths.side - .1 && onRoad(road, goal.x, goal.z)));
      for (const side of ['friendly', 'hostile']) {
        const id = team(side)[0].cqb.squadId;
        const squad = team(side).filter(bot => bot.cqb.squadId === id);
        for (const bot of squad.slice(1)) bot.health.hp = 0;
      }
      combat.stepCheckpoint(arena, 0);
      const openGround = { ...arena, shotDistance: () => null };
      combat.time = 10;
      combat.stepCheckpoint(openGround, 0);
      assert.equal(combat.targets.length, 256);
      combat.time = 10.05;
      combat.stepCheckpoint(openGround, 0);
      assert.equal(team('friendly').length, 136);
      combat.time = 10.13;
      combat.stepCheckpoint(openGround, 0);
      assert.equal(team('hostile').length, 128);
      combat.time = 10.67;
      combat.stepCheckpoint({ ...arena, shotDistance: () => .1 }, 0);
      assert.equal(team('hostile').length, 136);
      combat.time = 22;
      combat.stepCheckpoint(arena, 0);
      assert.equal(combat.targets.length, 272, 'each depleted squad receives one replacement');

      const round = combat.checkpoint;
      round.step(20, true, false);
      round.step(20, true, true);
      assert.equal(round.phase, 'capture');
      round.step(10, true, false);
      assert.equal(round.phase, 'clear');
      world.command({ kind: 'reset' });
      initialDeployment();
      assert.equal(combat.checkpoint.phase, 'capture');
      console.log(seed, 'elimination deployment, reinforcement visibility, victory and reset passed');
    } finally {
      world.dispose();
    }
  }
} finally {
  await vite.close();
}
