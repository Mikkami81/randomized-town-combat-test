import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
try {
  const { SquadFirst } = await vite.ssrLoadModule('/src/squad-first.ts');
  const { CqbBot } = await vite.ssrLoadModule('/src/cqb-bot.ts');
  const units = [1, 1, 2].map((id, i) => ({ botId: i, x: i, y: 0, z: 0, health: { hp: 100 },
    cqb: new CqbBot('friendly', id, 'rifleman') }));
  const squads = new SquadFirst();
  squads.sync(units);
  const first = squads.get(units[0]), second = squads.get(units[2]);
  const point = { x: 20, y: 0, z: 0 }, autonomous = { kind: 'move', point: { ...point, x: 50 } };
  let accepted;
  assert.ok(squads.playerMove(1, point, 1, value => { accepted = value; }));
  assert.ok(squads.playerMove(2, point, 12, () => {}));
  squads.automatic(first, 'auto', autonomous, 32);
  assert.equal(first.command.point, point, 'An unfinished route must survive the 30-second timer');
  squads.advance(first, 32, () => [point], () => []);
  assert.equal(accepted, true);
  const leader = first.leader;
  leader.health.hp = 0;
  squads.sync(units);
  assert.notEqual(first.leader, leader);
  assert.equal(first.playerOrder.issuedAt, 1);
  Object.assign(first.leader, point);
  squads.advance(first, 33, () => [], () => []);
  squads.automatic(first, 'auto', autonomous, 33);
  assert.equal(first.command, autonomous);
  assert.equal(second.playerOrder.issuedAt, 12, 'Commands must have independent timers');
  assert.ok(squads.playerCommand(1, { kind: 'hold', point }, 34));
  squads.advance(first, 35, () => [], () => []);
  squads.automatic(first, 'auto', autonomous, 90);
  assert.equal(first.command.kind, 'hold');

  const { createArena } = await vite.ssrLoadModule('/src/arena.ts');
  const { RangeCombat } = await vite.ssrLoadModule('/src/combat.ts');
  const { insideCheckpoint } = await vite.ssrLoadModule('/src/checkpoint.ts');
  const clearanceArena = await createArena('cqb');
  const clearanceCombat = new RangeCombat();
  try {
    const building = clearanceArena.buildingAt({ x: -112, y: 0, z: -23 });
    const start = { x: building.x, y: 0, z: building.z + 3 };
    const upstairs = { x: building.x + 2.5, y: 3, z: building.z + 3.2 };
    clearanceCombat.addSquads(clearanceArena, 'friendly');
    const friendly = clearanceCombat.targets.slice(0, 2);
    clearanceCombat.addSquads(clearanceArena, 'hostile');
    const [defender, outside] = clearanceCombat.targets.filter(actor => actor.cqb.team === 'hostile');
    clearanceCombat.targets = [...friendly, defender, outside];
    friendly.forEach((actor, i) => clearanceCombat.placeDefenseActor(actor, { ...start, x: start.x + i * 2 }, true));
    clearanceCombat.placeDefenseActor(defender, upstairs, true);
    clearanceCombat.placeDefenseActor(outside, { ...upstairs, x: upstairs.x + 17 }, true);
    const tick = () => {
      clearanceCombat.time += 1 / 60;
      clearanceCombat.beginBotNavigationFrame(false);
      clearanceCombat.stepBots(clearanceArena, 1 / 60, 1.44, () => {});
    };
    tick();
    const clearingSquad = clearanceCombat.squadFirst.get(friendly[0]);
    const defense = clearanceCombat.squadFirst.get(defender);
    clearanceCombat.squadFirst.order('hostile', defense.id, { kind: 'withdraw', point: upstairs });
    clearanceCombat.squadFirst.playerCommand(clearingSquad.id, { kind: 'deploy', point: start,
      contains: actor => insideCheckpoint(building, actor) }, clearanceCombat.time);
    tick();
    assert.equal(clearingSquad.phase, 'clear');
    assert.equal(clearingSquad.clearance.zones.length, 1);
    assert.equal(clearingSquad.clearance.zones[0].y, 3);
    assert.notEqual(clearingSquad.clearance.zones[0].x, upstairs.x, 'A search cue must be approximate');
    let climbed = false;
    for (let i = 0; i < 980 && !climbed; i++) {
      clearanceCombat.placeDefenseActor(defender, upstairs, false);
      tick();
      climbed = friendly.some(actor => actor.y >= 2.75);
    }
    assert.ok(climbed, 'A garrison squad must search the occupied upper floor independently');
    assert.ok(friendly.every(actor => !actor.cqb.cover), 'Clearance should not reserve cover first');
    defender.health.damage(1000, clearanceCombat.time);
    for (let i = 0; i < 180; i++) tick();
    assert.ok(['deploy', 'hold'].includes(clearingSquad.phase), 'An outside enemy should not delay garrison after clearing');
    assert.ok(clearingSquad.clearedBuilding);
    assert.equal(outside.health.hp > 0, true);
    clearanceCombat.placeDefenseActor(outside, upstairs, false);
    for (let i = 0; i < 50; i++) tick();
    assert.equal(clearingSquad.phase, 'clear', 'A later intruder must reopen building clearance');

    const onward = { x: -88, y: 0, z: 2 };
    clearanceCombat.squadFirst.order('friendly', clearingSquad.id, { kind: 'move', point: onward });
    friendly.forEach((actor, i) => clearanceCombat.placeDefenseActor(actor, { x: -97, y: 0, z: -6 + i }, false));
    clearanceCombat.placeDefenseActor(outside, upstairs, false);
    tick();
    assert.equal(clearingSquad.phase, 'march', 'An occupied building must not trigger at a distance');
    clearanceCombat.placeDefenseActor(friendly[0], start, false);
    for (let i = 0; i < 40 && clearingSquad.phase !== 'clear'; i++) {
      clearanceCombat.placeDefenseActor(outside, upstairs, false);
      tick();
    }
    assert.equal(clearingSquad.playerOrder, undefined);
    assert.equal(clearingSquad.phase, 'clear', 'Entering an occupied building must trigger without a HOME order');
    outside.health.damage(1000, clearanceCombat.time);
    for (let i = 0; i < 180; i++) tick();
    assert.equal(clearingSquad.phase, 'march');
    assert.deepEqual(clearingSquad.command.point, onward, 'The squad must continue its original mission afterwards');
  } finally { clearanceCombat.disposeNavigation(); clearanceArena.dispose(); }

  const { BattlefieldAuthority } = await vite.ssrLoadModule('/src/battlefield-authority.ts');
  const { loadSettings } = await vite.ssrLoadModule('/src/settings.ts');
  const effects = [];
  const world = await BattlefieldAuthority.create('cqb', 'tactical-orders', loadSettings(), 120, event => effects.push(event), () => {});
  try {
    const advance = ticks => {
      for (let i = 0; i < ticks; i++) { world.beginBatch(); world.advance(); }
    };
    advance(1);
    const squad = [...world.combat.squadFirst.squads.values()].find(entry => entry.team === 'friendly');
    assert.ok(squad);
    const start = { x: squad.leader.x, y: squad.leader.y, z: squad.leader.z };
    const destination = [-1, 1].flatMap(dx => [-1, 0, 1].map(dz => ({
      x: start.x + dx * 8, z: start.z + dz * 5, y: start.y,
    }))).find(end => world.arena.botSegment(start, end) && world.arena.canOccupy(end.x, end.y + .06, end.z));
    assert.ok(destination);
    const unit = { kind: 'squad', id: squad.id };
    world.command({ kind: 'tacticalMove', request: 0, unit, point: destination });
    world.command({ kind: 'tacticalMove', request: 1, unit: { kind: 'squad', id: squad.id }, point: destination });
    assert.deepEqual(effects.find(event => event.kind === 'tacticalMove' && event.request === 0),
      { kind: 'tacticalMove', request: 0, point: undefined }, 'The superseded command must receive a terminal response');
    advance(300);
    assert.deepEqual(effects.find(event => event.kind === 'tacticalMove' && event.request === 1)?.point, destination);
    assert.ok(Math.hypot(squad.leader.x - start.x, squad.leader.z - start.z) > 3);
    const building = world.arena.layout.buildings.find(entry => entry.x === -112 && entry.z === -23);
    world.command({ kind: 'tacticalSelection', squad: squad.id });
    world.command({ kind: 'tacticalMove', request: 4, unit: { kind: 'squad', id: squad.id },
      point: { x: building.x, y: 6, z: building.z }, building: true });
    assert.equal(squad.command.kind, 'deploy');
    assert.ok(squad.command.contains(squad.command.point), 'Building order needs an interior destination');
    assert.ok(world.arena.canOccupy(squad.command.point.x, squad.command.point.y + .06, squad.command.point.z));
    assert.ok(new Set(squad.playerOrder.memberGoals.map(point => point.x + ':' + point.z)).size >= squad.members.length);
    advance(12);
    world.command({ kind: 'tacticalSelection' });
    assert.equal(squad.phase, 'march', 'Deselecting before arrival leaves the individual order active');
    assert.equal(squad.path.length, 0, 'The manual order must not rely on a shared squad path');
    advance(3600);
    assert.ok(effects.find(event => event.kind === 'tacticalMove' && event.request === 4)?.point,
      'The garrison route must reach a valid building');
    assert.equal(squad.command.kind, 'deploy', 'The garrison order must survive the 30 second timeout');
    assert.ok(squad.members.every(actor => squad.command.contains(actor)), 'The entire squad must enter the garrison building');
    assert.equal(squad.playerOrder.memberGoals, undefined, 'Independent routing ends after a deselected squad finishes deploying');
    const vehicle = world.fleet.add('xm30', -137, 0, -Math.PI / 2, true);
    const parking = { x: -112, y: 0, z: 0 };
    world.command({ kind: 'tacticalMove', request: 2, unit: { kind: 'vehicle', id: vehicle.authorityId }, point: parking });
    assert.equal(vehicle.x, -137, 'Issuing the order must not move the hull instantly');
    advance(900);
    assert.deepEqual(effects.find(event => event.kind === 'tacticalMove' && event.request === 2)?.point, parking);
    assert.ok(Math.hypot(vehicle.x - parking.x, vehicle.z - parking.z) < 3, 'The crew must drive to the commanded area');
    const crew = world.simulation.orderedCrews.get(vehicle);
    assert.ok(crew.moveOrder?.stationedAt !== undefined, 'The crew must retain its station after arrival');
    assert.ok(world.vehicleDebugRoutes().some(route => Math.abs(route.position.x - vehicle.x) < .1));
    world.command({ kind: 'tacticalMove', request: 3, unit: { kind: 'vehicle', id: vehicle.authorityId },
      point: { ...parking, z: 40 } });
    advance(2700);
    const alternative = effects.find(event => event.kind === 'tacticalMove' && event.request === 3)?.point;
    assert.ok(alternative, 'An inaccessible vehicle order needs a fallback destination');
    assert.ok(Math.hypot(vehicle.x - alternative.x, vehicle.z - alternative.z) < 3,
      `The crew must reach the fallback at (${alternative.x}, ${alternative.z}); stopped at (${vehicle.x}, ${vehicle.z})`);
    const obstacle = world.arena.blocks.find(block => block.kind === 'rock' && block.height > 1.5);
    assert.ok(obstacle);
    const click = { x: obstacle.x, y: obstacle.y, z: obstacle.z };
    world.command({ kind: 'tacticalMove', request: 5, unit, point: click });
    advance(1100);
    const infantryFallback = effects.find(event => event.kind === 'tacticalMove' && event.request === 5)?.point;
    assert.ok(infantryFallback && world.arena.canOccupy(infantryFallback.x, infantryFallback.y + .06, infantryFallback.z));
    assert.ok(Math.hypot(infantryFallback.x - click.x, infantryFallback.z - click.z) > .8);
  } finally { world.dispose(); }
  console.log('Tactical orders passed: building clearance, autonomous entry, mission resumption, squad movement, hold, and vehicle orders.');
} finally { await vite.close(); }
