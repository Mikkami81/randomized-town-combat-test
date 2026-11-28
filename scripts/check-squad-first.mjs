import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { Vector3 } from 'three';

const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
try {
  const { createArena } = await vite.ssrLoadModule('/src/arena.ts');
  const { RangeCombat } = await vite.ssrLoadModule('/src/combat.ts');
  const { Transport } = await vite.ssrLoadModule('/src/transport.ts');
  const { Xm30Crew } = await vite.ssrLoadModule('/src/xm30.ts');
  const { CqbBot } = await vite.ssrLoadModule('/src/cqb-bot.ts');
  const { SquadFirst } = await vite.ssrLoadModule('/src/squad-first.ts');
  const { Cover } = await vite.ssrLoadModule('/src/cover.ts');
  const { CqbNavigation } = await vite.ssrLoadModule('/src/cqb-navigation.ts');
  const { BattlefieldAuthority } = await vite.ssrLoadModule('/src/battlefield-authority.ts');
  const { loadSettings } = await vite.ssrLoadModule('/src/settings.ts');
  const actors = Array.from({ length: 4 }, (_, i) => ({
    x: i, y: 0, z: 0, health: { hp: 100 }, cqb: new CqbBot('friendly', 1, 'rifleman'),
  }));
  const test = new SquadFirst();
  test.sync(actors);
  const plan = test.get(actors[0]);
  const goal = { x: 20, y: 0, z: 0 };
  assert.ok(test.order('friendly', 1, { kind: 'deploy', point: goal }));
  let searches = 0, coverQueries = 0;
  const route = () => ++searches === 1 ? undefined : [{ x: 10, y: 0, z: 0 }, goal];
  const covers = () => { coverQueries++; return []; };
  for (const t of [0, .1, .2, .3]) test.advance(plan, t, route, covers);
  assert.equal(searches, 2);
  const completeRoute = plan.path;
  actors[0].health.hp = 0;
  test.sync(actors);
  assert.equal(plan.leader, actors[1]);
  assert.equal(plan.path, completeRoute);
  assert.equal(plan.command.point, goal);
  Object.assign(plan.leader, goal);
  test.advance(plan, 1, route, covers);
  assert.equal(plan.phase, 'deploy');
  for (const actor of plan.members) {
    assert.equal(plan.deployment, actor);
    plan.deployed.add(actor);
    test.advance(plan, 1.1, route, covers);
  }
  assert.equal(plan.phase, 'hold');
  assert.equal(coverQueries, 1);
  const enemy = { ...actors[3], botId: 40, cqb: new CqbBot('hostile', 1, 'rifleman') };
  test.observe(plan, enemy, goal, 2);
  test.brief(plan, 2);
  assert.deepEqual(test.status()[0].targetIds, [40]);
  test.brief(plan, 9.1);
  assert.deepEqual(test.status()[0].targetIds, []);
  test.order('friendly', 1);
  test.automatic(plan, 'first', { kind: 'deploy', point: goal }, 35);
  plan.leaderHoldUntil = 57;
  const nextGoal = { x: 40, y: 0, z: 0 };
  test.automatic(plan, 'second', { kind: 'deploy', point: nextGoal }, 56.9);
  assert.equal(plan.command.point, goal);
  test.automatic(plan, 'second', { kind: 'deploy', point: nextGoal }, 57);
  assert.equal(plan.command.point, nextGoal);
  test.advance(plan, 20, () => undefined, covers);
  test.advance(plan, 29, () => undefined, covers);
  assert.ok(!plan.idleShelter);
  test.advance(plan, 31, () => undefined, covers);
  assert.ok(plan.idleShelter && plan.deployment !== plan.leader);
  const firstShelter = plan.deployment;
  plan.deployed.add(firstShelter);
  test.advance(plan, 32, () => undefined, covers);
  assert.notEqual(plan.deployment, firstShelter);
  plan.leader.x += 1;
  test.advance(plan, 33, () => undefined, covers);
  assert.ok(!plan.idleShelter && !plan.deployment);
  test.order('friendly', 1, { kind: 'attack', point: nextGoal });
  test.observe(plan, enemy, goal, 40);
  test.advance(plan, 40, () => [nextGoal], covers);
  assert.ok(plan.contactDeployment && !plan.advanceUnderContact && plan.path.length, 'The squad must plan during initial contact');
  test.observe(plan, enemy, goal, 44);
  test.advance(plan, 44, () => [nextGoal], covers);
  assert.ok(plan.advanceUnderContact, 'A continually refreshed sighting prevented safe objective movement');
  plan.leader.cqb.suppressedUntil = 46;
  test.advance(plan, 45, () => [nextGoal], covers);
  assert.ok(!plan.advanceUnderContact, 'A leader attempted to advance while suppressed');
  plan.leader.cqb.cover = {};
  plan.leaderHoldUntil = 49;
  test.observe(plan, enemy, goal, 47);
  test.advance(plan, 47, () => [nextGoal], covers);
  assert.ok(!plan.advanceUnderContact, 'A leader left cover before its minimum time elapsed');
  test.advance(plan, 49, () => [nextGoal], covers);
  assert.ok(plan.advanceUnderContact, 'A safe leader failed to resume advancement after its cover hold');

  test.order('friendly', 1, { kind: 'attack', point: nextGoal });
  plan.checkpointMission = { objective: nextGoal };
  plan.leader.cqb.cover = undefined;
  const guide = { x: plan.leader.x + .2, y: 0, z: 0, doorway: true };
  plan.path = [guide, nextGoal];
  test.observe(plan, enemy, { x: plan.leader.x + 101, y: 0, z: 0 }, 65);
  test.advance(plan, 65, () => undefined, covers, undefined, undefined, () => false);
  assert.ok(!plan.contactDeployment, 'A distant sighting interrupted the checkpoint mission');
  assert.equal(plan.cursor, 0, 'The leader skipped alignment without a clear onward segment');
  test.advance(plan, 65.1, () => undefined, covers, undefined, undefined, () => true);
  assert.equal(plan.cursor, 1, 'The leader stopped at a doorway guide despite having a clear onward segment');
  test.observe(plan, enemy, { x: plan.leader.x + 100, y: 0, z: 0 }, 65.2);
  test.advance(plan, 65.2, () => undefined, covers);
  assert.ok(plan.contactDeployment, 'A checkpoint squad ignored a contact within 100 metres');
  assert.equal(plan.command.point, nextGoal, 'A nearby contact replaced the checkpoint mission');

  const wallBlock = { x: 0, y: .5, z: 0, width: 14, height: 1, depth: .4, base: 0 };
  const position = { x: 0, y: 0, z: .65 };
  let blocked = false;
  const cover = new Cover({
    blocks: [wallBlock], position, nearbyCover: () => [wallBlock],
    move(dx, dz) { if (!blocked) position.x += dx; position.z += dz; },
  });
  cover.attachNearby(1);
  for (let i = 0; i < 30; i++) cover.stepApproach(1 / 60);
  assert.ok(cover.attached && cover.level === 'low');
  assert.ok(Math.abs(position.x) < .0001);
  blocked = true;
  for (let i = 0; i < 30; i++) cover.step(1, 0, false, 0, 1 / 60);
  blocked = false;
  for (let i = 0; i < 30; i++) cover.step(0, 0, false, 0, 1 / 60);
  assert.ok(Math.abs(position.x) < .0001, 'Low cover continued moving after A/D was released');
  cover.step(-1, 0, false, 0, 1 / 60);
  assert.ok(position.x < 0, 'Low cover strafe did not respond after release');

  const arena = await createArena('cqb', '');
  const combat = new RangeCombat();
  try {
    const navigation = new CqbNavigation(arena);
    navigation.trackSquadLane('friendly:1', { x: 0, y: 0, z: 0 }, [{ x: 150, y: 0, z: 0 }]);
    const conflicts = (team, z) => navigation.squadLaneConflict(team, { x: 0, y: 0, z },
      [{ x: 150, y: 0, z }], { x: 150, y: 0, z });
    assert.ok(conflicts('friendly:2', 19), 'A parallel route inside 20m did not see the reservation');
    assert.ok(!conflicts('friendly:2', 21) && !conflicts('hostile:2', 0) && !conflicts('friendly:1', 0));
    navigation.pruneSquadLanes(new Map());
    assert.ok(!conflicts('friendly:2', 0), 'A departed squad still reserved the road');
    navigation.dispose();
    combat.addSquads(arena, 'friendly');
    const troops = combat.targets;
    for (const [i, troop] of troops.entries()) combat.placeDefenseActor(troop, {
      x: -65 - Math.floor(i / 2) * 1.3, y: 0, z: (i % 2 ? .7 : -.7),
    }, true);
    function tick() {
      combat.time += 1 / 60;
      combat.beginBotNavigationFrame(false);
      combat.stepBots(arena, 1 / 60, 1.44, () => {});
    }
    tick();
    const first = combat.squadFirst.get(troops[0]);
    const destination = { x: -33, y: 0, z: 0 };
    combat.squadFirst.order('friendly', first.id, { kind: 'deploy', point: destination });
    for (let i = 0; i < 240; i++) tick();
    assert.ok(first.path.length, 'Only squad should have a march route');
    assert.ok(troops.slice(1).every(troop => troop.cqb.path.length === 0), 'Marching members created personal routes in open ground');
    assert.ok(first.trail.length > 3 && first.trail.at(-1).distance >= 5, 'Leader did not record a traversed route');
    const train = troops.filter(actor => actor.x > -64).sort((a, b) => b.x - a.x);
    assert.ok(train.length >= 3, JSON.stringify(troops.map(a => ({id:a.botId,x:a.x,z:a.z,y:a.y,d:a.cqb.squadProgress,to:a.cqb.squadWaypoint, state:a.cqb.state}))));
    assert.ok(train.slice(1).every((actor, index) => {
      const space = Math.hypot(actor.x - train[index].x, actor.z - train[index].z);
      return space >= 1 && space <= 15;
    }), 'Established column spacing was outside 1–15 metres');
    const preserved = first.path;
    first.leader.health.damage(500, combat.time);
    tick();
    assert.notEqual(first.leader, troops[0]);
    assert.equal(first.path, preserved);
    for (let i = 0; i < 2500; i++) tick();
    assert.equal(first.phase, 'hold', 'The squad did not finish deploying');
    for (const actor of first.members) {
      assert.ok(actor.health.hp > 0, 'A follower was removed by stall recovery');
      assert.ok(Math.hypot(actor.x + 65, actor.z) > 5
        && Math.hypot(actor.x - first.anchor.x, actor.z - first.anchor.z) <= 32.5,
        `Follower ${actor.botId} remained at ${actor.x.toFixed(1)}, ${actor.z.toFixed(1)} (${actor.cqb.state}); leader at ${first.leader.x.toFixed(1)}, phase ${first.phase}`);
      assert.ok(!actor.cqb.squadDeployment, 'An individual deployment request remained pending');
    }

    combat.squadFirst.order('friendly', first.id, { kind: 'move', point: { x: -120, y: 0, z: 0 } });
    const obstructed = first.members.find(member => member !== first.leader);
    const segment = arena.botSegment;
    let block = true;
    arena.botSegment = (from, to, ...rest) =>
      !(from === obstructed && block && Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) < .55)
      && segment(from, to, ...rest);
    const start = obstructed.x;
    for (let i = 0; i < 720 && obstructed.cqb.squadObstructionAt === undefined; i++) tick();
    assert.ok(obstructed.cqb.squadObstructionAt !== undefined, 'The follower did not reach the obstruction');
    const recoveries = obstructed.cqb.recoveries;
    for (let i = 0; i < 116; i++) tick();
    assert.equal(obstructed.cqb.recoveries, recoveries, 'The follower replanned before two seconds');
    for (let i = 0; i < 15 && obstructed.cqb.recoveries === recoveries; i++) tick();
    assert.ok(obstructed.cqb.recoveries > recoveries && obstructed.cqb.squadRejoin,
      'The obstructed follower did not queue a personal route after two seconds');
    for (let i = 0; i < 90 && !obstructed.cqb.path.length; i++) tick();
    assert.ok(obstructed.cqb.path.length && !obstructed.cqb.squadRejoin
      && obstructed.cqb.recoveries === recoveries + 1, 'The queued rejoin did not produce one usable route');
    block = false;
    for (let i = 0; i < 1500; i++) tick();
    assert.ok(obstructed.health.hp > 0 && obstructed.x < start - 12,
      `Follower failed to recover when its local obstruction cleared (${start.toFixed(1)} → ${obstructed.x.toFixed(1)}, ${obstructed.z.toFixed(1)}, HP ${obstructed.health.hp}, ${obstructed.cqb.state}, stage ${first.phase}, leader ${first.leader.x.toFixed(1)}, path ${first.cursor}/${first.path.length}) ${JSON.stringify({ waypoint: obstructed.cqb.squadWaypoint?.x, personal: obstructed.cqb.path[0]?.x, cursor: obstructed.cqb.squadCursor, deployed: first.deployed.has(obstructed), cover: Boolean(obstructed.cqb.cover), stuck: obstructed.cqb.blocked, blocked: obstructed.cqb.stall?.phase, pending: Boolean(obstructed.cqb.squadDeployment) })}`);
    combat.placeDefenseActor(obstructed, { x: -127, y: 0, z: 0 }, true);
    obstructed.cqb.cover = undefined;
    obstructed.cqb.state = 'approach';
    obstructed.cqb.squadWaypoint = { x: -120, y: 0, z: 0 };
    const enemySource = combat.createDefenseActor({ x: -132, y: 0, z: 4 }, 'hostile', 93);
    const originalShotDistance = arena.shotDistance;
    const pass = (z, shooter) => {
      combat.projectiles.length = 0;
      combat.launch(new Vector3(-132, 1.1, z), new Vector3(1, 0, 0), 'akm', shooter === enemySource, shooter);
      combat.stepProjectiles(arena, 1 / 60);
    };
    arena.shotDistance = (_from, direction) => Math.abs(direction.z) > .8 ? 1 : null;
    pass(4, enemySource);
    assert.ok(!obstructed.cqb.seekingEmergencyCover, 'A wall-shielded passing bullet triggered evasion');
    arena.shotDistance = () => null;
    pass(4, troops[0]);
    pass(6, enemySource);
    assert.ok(!obstructed.cqb.seekingEmergencyCover, 'A friendly or out-of-range bullet triggered evasion');
    pass(4, enemySource);
    assert.ok(obstructed.cqb.seekingEmergencyCover && !obstructed.cqb.squadWaypoint,
      'The first enemy near miss failed to interrupt formation march');
    assert.ok(obstructed.cqb.suppressedUntil <= combat.time, 'A four-metre pass was incorrectly treated as close suppression');
    arena.shotDistance = originalShotDistance;
    combat.squadFirst.order('friendly', first.id, { kind: 'move', point: { x: -76, y: 0, z: 0 } });
    tick();
    assert.ok(obstructed.cqb.seekingEmergencyCover || obstructed.cqb.cover,
      'Changing the squad order cancelled emergency cover movement');

    combat.reset();
    combat.health.damage(1000, combat.time);
    const launcher = combat.createDefenseActor({ x: -113, y: 0, z: 0 }, 'hostile', 94, undefined, undefined, 'grenadier');
    launcher.walkAt = Infinity;
    launcher.grenadeCount = 0;
    combat.targets.push(launcher);
    const vehicle = new Transport(arena, -108, 0, Math.PI, 'xm30');
    combat.setVehicleRoster([vehicle]);
    const crew = new Xm30Crew(vehicle, arena);
    const originalCover = arena.nearbyCover;
    arena.nearbyCover = () => [];
    let turretObscured = true;
    arena.shotDistance = from => turretObscured && Math.abs(from.x - vehicle.x) < .01 ? 1 : null;
    let aiming = false;
    for (let i = 0; i < 150; i++) {
      tick();
      if (launcher.rifle.id !== 'rpg7' || combat.projectiles.some(projectile => projectile.id === 'rpg7')) continue;
      aiming = true;
      assert.ok(!combat.evadeRocketVehicle(arena, vehicle, 1 / 60), 'A vehicle reacted while its view was obstructed');
      turretObscured = false;
      let relocating = false;
      for (let step = 0; step < 25 && !relocating && !combat.projectiles.some(projectile => projectile.id === 'rpg7'); step++) {
        tick();
        relocating = combat.evadeRocketVehicle(arena, vehicle, 1 / 60);
      }
      assert.ok(relocating && !combat.projectiles.some(projectile => projectile.id === 'rpg7'),
        'Vehicle did not react before the rocket was fired');
      break;
    }
    assert.ok(aiming, JSON.stringify({ x: launcher.x, z: launcher.z, state: launcher.cqb.state, observed: launcher.cqb.observed, sees: launcher.seesPlayer, weapon: launcher.rifle.id, ready: launcher.cqb.readyAt, now: combat.time, hp: launcher.health.hp, sight: launcher.cqb.sighting?.point, launched: combat.projectiles.map(p => p.id) }));
    for (let i = 0; i < 150; i++) {
      combat.time += 1 / 60;
      crew.stepDriver(combat, 1 / 60);
    }
    assert.ok(Math.hypot(vehicle.x + 108, vehicle.z) > 2.5, 'The vehicle failed to relocate on its first evasion');
    combat.setVehicleRoster([]);
    vehicle.collider.remove();
    arena.nearbyCover = originalCover;
    arena.shotDistance = originalShotDistance;

    combat.reset();
    arena.place(-135, 0, 0);
    combat.health.damage(1000, combat.time);
    combat.addSquads(arena, 'friendly');
    combat.addSquads(arena, 'hostile');
    for (const [i, actor] of combat.targets.entries()) {
      combat.placeDefenseActor(actor, { x: i < 8 ? -4 : 4, y: 0, z: (i % 8 - 3.5) * 1.3 }, true);
    }
    const shotDistance = arena.shotDistance;
    let wall = true, shots = 0;
    arena.botSegment = (from, to, ...rest) =>
      !(wall && from.x * to.x <= 0) && segment(from, to, ...rest);
    arena.shotDistance = (from, direction, range, ...rest) => {
      const end = from.x + direction.x * range;
      return wall && from.x * end < 0 ? Math.abs(from.x / direction.x) : shotDistance(from, direction, range, ...rest);
    };
    const fight = () => {
      combat.time += 1 / 60;
      combat.beginBotNavigationFrame(false);
      combat.stepBots(arena, 1 / 60, 1.44, () => { shots++; });
    };
    fight();
    for (const squad of combat.squadFirst.squads.values())
      combat.squadFirst.order(squad.team, squad.id, { kind: 'hold', point: { x: squad.leader.x, y: 0, z: 0 } });
    for (let i = 0; i < 120; i++) fight();
    assert.equal(shots, 0, 'Squad members fired through an opaque barrier');
    wall = false;
    for (let i = 0; i < 360; i++) fight();
    assert.ok(shots > 0, 'Squad members did not resume fire after the barrier was removed');
    assert.ok(combat.squadFirst.status().some(squad => squad.targetIds.length > 0), 'Scout contacts did not reach the shared state');

    combat.reset();
    combat.health.damage(1000, combat.time);
    arena.nearbyCover = () => [];
    arena.botSegment = () => false;
    const make = (x, z, team, squad) => combat.createDefenseActor({ x, y: 0, z }, team, squad);
    const leader = make(-104, -12, 'friendly', 1);
    const scout = make(-102, 0, 'friendly', 1);
    const neighbor = make(-102, 18, 'friendly', 2);
    const distantAlly = make(-102, 80, 'friendly', 3);
    const enemy = make(100, 0, 'hostile', 1);
    combat.targets.push(leader, scout, neighbor, distantAlly, enemy);
    arena.shotDistance = (from, direction, range) =>
      from.x < -50 && Math.abs(from.z) < 2 ? null : Math.min(2, range * .5);
    for (let i = 0; i < 180; i++) tick();
    assert.ok(leader.cqb.isLeader && !scout.cqb.isLeader, 'The clear sightline should belong to a regular member');
    assert.ok(combat.projectiles.some(shot => shot.shooter === scout) && enemy.spottedUntil > combat.time,
      'The member with the clear sightline did not fire and mark the target before reaching the objective');
    assert.ok(combat.squadFirst.get(leader).contacts.some(contact => contact.actor === enemy)
      && combat.squadFirst.get(neighbor).contacts.some(contact => contact.actor === enemy),
    'The sighting failed to reach the squad and its nearby allies');
    assert.ok(combat.squadFirst.get(neighbor).contactDeployment, 'The nearby squad did not start combat deployment');
    assert.ok(!combat.squadFirst.get(distantAlly).contacts.length && !combat.projectiles.some(shot => shot.shooter === leader),
      'Contact propagated too far or allowed firing through cover');
    assert.ok(!leader.seesPlayer && !neighbor.seesPlayer, 'Receiving a contact incorrectly granted direct vision');

    const blindCover = { x: -55, y: .45, z: 0, width: 2, depth: 2, height: .9, base: 0 };
    const firingCover = { ...blindCover, x: -49, z: 4 };
    const threatPoint = new Vector3(20, 1.2, 0);
    let firingCoverAvailable = true;
    arena.nearbyCover = () => firingCoverAvailable ? [blindCover, firingCover] : [blindCover];
    arena.canOccupy = () => true;
    arena.botSegment = () => true;
    arena.surfaceHeight = () => 0;
    arena.shotDistance = (from, direction, range) => direction.x > .7 && from.y >= 1.06 && from.z > 2.5 ? null : range * .5;
    function setupShelterScenario() {
      combat.reset();
      combat.health.damage(1000, combat.time);
      combat.time = 40;
      const member = combat.createDefenseActor({ x: -60, y: 0, z: 0 }, 'friendly', 61);
      const opposite = combat.createDefenseActor({ x: 20, y: 0, z: 0 }, 'hostile', 62);
      combat.targets.push(member);
      tick();
      const squad = combat.squadFirst.get(member);
      combat.squadFirst.order('friendly', 61, { kind: 'attack', point: { x: -10, y: 0, z: 0 } });
      return { member, squad, opposite };
    }
    function waitForShelter(state, desired, seconds) {
      for (let i = 0; i < seconds * 60; i++) {
        if (i % 30 === 0) combat.squadFirst.observe(state.squad, state.opposite, threatPoint, combat.time);
        tick();
        if (state.member.cqb.cover?.block === desired && state.member.cqb.state !== 'cover') return true;
      }
      return false;
    }
    const preferred = setupShelterScenario();
    assert.ok(waitForShelter(preferred, firingCover, 10), 'The squad picked a nearer blind shelter over the firing position');
    assert.ok(preferred.member.cqb.cover.canPeek);
    firingCoverAvailable = false;
    const fallback = setupShelterScenario();
    assert.ok(waitForShelter(fallback, blindCover, 8), 'A member stayed exposed when all cover was blind');
    firingCoverAvailable = true;
    fallback.squad.cover = arena.nearbyCover();
    assert.ok(waitForShelter(fallback, firingCover, 27), 'A member stayed in blind cover once a usable firing position returned');
    arena.nearbyCover = () => [];
    const exposed = setupShelterScenario();
    for (let i = 0; i < 480; i++) {
      if (i % 30 === 0) combat.squadFirst.observe(exposed.squad, exposed.opposite, threatPoint, combat.time);
      tick();
    }
    assert.ok(!exposed.member.cqb.cover && exposed.squad.deployed.has(exposed.member),
      'The empty-cover scenario did not exercise deployment fallback');
    arena.nearbyCover = () => [firingCover];
    exposed.squad.cover = arena.nearbyCover();
    assert.ok(waitForShelter(exposed, firingCover, 30),
      'A member left in the open failed to retry cover deployment');
  } finally {
    combat.disposeNavigation();
    arena.dispose();
  }

  for (const [map, seed, expected] of [['cqb', '', 2], ['random', '679f828c4a739253', 12],
    ['random', 'b4ae81798797a259', 12], ['random', '050d236e3e40fce6', 12], ['push', 'push-first', 5], ['defense', '', 3]]) {
    const authority = await BattlefieldAuthority.create(map, seed, loadSettings(), 120, () => {}, () => {});
    try {
      const before = new Map(authority.combat.targets.map(actor => [actor, { x: actor.x, y: actor.y, z: actor.z }]));
      authority.beginBatch();
      authority.advance();
      const opening = authority.combat.squadFirst.status();
      assert.ok(opening.length >= expected, `${map} did not register its opening infantry squads`);
      if (map === 'push' && authority.simulation.escort) {
        const crew = authority.simulation.escort;
        const node = { x: crew.vehicle.x + 4, y: 0, z: crew.vehicle.z, links: [] };
        node.links.push(node);
        crew.path = [node];
        const sample = authority.vehicleDebugRoutes();
        assert.deepEqual(structuredClone(sample)[0].route, [{ x: node.x, y: node.y, z: node.z }]);
        crew.path = [];
      }
      for (let step = 1; step < 960; step++) {
        authority.beginBatch();
        authority.advance();
      }
      const statuses = authority.combat.squadFirst.status();
      assert.ok(statuses.every(squad => squad.command && squad.members.includes(squad.leader)),
        `${map} did not assign a valid leader and command to every squad`);
      assert.ok(authority.combat.targets.some(actor => {
        const start = before.get(actor);
        return start && actor.health.hp > 0 && Math.hypot(actor.x - start.x, actor.y - start.y, actor.z - start.z) > 3;
      }), `${map} showed no living infantry making meaningful progress`);
      if (map === 'random') {
        const squads = [...authority.combat.squadFirst.squads.values()];
        const waiting = squads.filter(squad => {
          const start = before.get(squad.leader);
          return start && Math.hypot(squad.leader.x - start.x, squad.leader.z - start.z) < 3
            && !squad.trail.some(({ point }) => Math.hypot(point.x - start.x, point.z - start.z) >= 3);
        });
        assert.deepEqual(waiting.map(squad => `${squad.team}:${squad.id}`), [], `Seed ${seed}: checkpoint squads still at spawn after 16 seconds`);
        const origins = new Map(opening.flatMap(squad => {
          const actor = [...before.keys()].find(member => member.botId === squad.leader);
          const origin = actor && before.get(actor);
          const goal = squad.command?.point;
          if (!origin || !goal || Math.hypot(goal.x - origin.x, goal.z - origin.z) < 45) return [];
          return [[`${squad.team}:${squad.id}`, { origin, distance: 0 }]];
        }));
        assert.ok(origins.size >= Math.floor(expected / 2), `Seed ${seed} did not exercise enough distant spawn groups`);
        const record = () => {
          for (const squad of authority.combat.squadFirst.squads.values()) {
            const row = origins.get(`${squad.team}:${squad.id}`);
            if (!row) continue;
            const { origin } = row;
            row.distance = Math.max(row.distance, Math.hypot(squad.leader.x - origin.x, squad.leader.z - origin.z));
          }
        };
        record();
        for (let i = 0; i < 1440; i++) {
          authority.beginBatch();
          authority.advance();
          if (i % 30 === 0) record();
        }
        const lingered = [...origins].filter(([, row]) => row.distance < 12);
        assert.ok(lingered.length <= Math.floor(origins.size / 5),
          `Seed ${seed}: ${lingered.length}/${origins.size} squads stayed near distant spawns: ${JSON.stringify(lingered)}`);
        console.log(`Checkpoint seed ${seed}: ${origins.size - lingered.length}/${origins.size} distant-spawn squads moved at least 12 m within 40 s.`);
      }
      assert.doesNotThrow(() => structuredClone(statuses));
    } finally { authority.dispose(); }
  }
  console.log('Squad-first regressions passed: shared route, column spacing, succession, deployment, leader hold, LOS, obstacle rejoin, and Checkpoint departure.');
} finally {
  await vite.close();
}

