import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'vite';
import { Vector3 } from 'three';
const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
try {
  const { createPushCity, generatePushChunk } = await vite.ssrLoadModule('/src/push-map.ts');
  const { PushRound, pushRules, pushDistrictBounds, pushMapWindow } = await vite.ssrLoadModule('/src/push.ts');
  const { chooseXm30Driver } = await vite.ssrLoadModule('/src/shared-xm30.ts');
  const { createCqbMap } = await vite.ssrLoadModule('/src/desert-visuals.ts');
  const { pushRoadTriangles } = await vite.ssrLoadModule('/src/push-road-surface.ts');
  const { createArena } = await vite.ssrLoadModule('/src/arena.ts');
  const { RangeCombat, Health } = await vite.ssrLoadModule('/src/combat.ts');
  const { BandageKit } = await vite.ssrLoadModule('/src/bandage-kit.ts');
  const { Grapple } = await vite.ssrLoadModule('/src/grapple.ts');
  const { PushMortar } = await vite.ssrLoadModule('/src/push-mortar.ts');
  const { Fleet, Transport } = await vite.ssrLoadModule('/src/transport.ts');
  const { Xm30Crew } = await vite.ssrLoadModule('/src/xm30.ts');
  function driveAlongRoad(kind, points, wall = -Infinity) {
    const road = {
      layout: {}, position: { x: 1000, z: 1000 }, botGround: () => 0,
      isRoadAt: () => true, canPlaceVehicle: () => true, nearbyCover: () => [],
      addVehicle: () => ({ clear: (_x, z, _yaw, _dx, dz) => z + dz >= wall, place() {} }),
    };
    const vehicle = new Transport(road, 0, 0, 0, kind);
    const crew = new Xm30Crew(vehicle, road);
    const goal = points.at(-1);
    crew.goal = goal;
    crew.path = [...points];
    const combat = { time: 0, health: { hp: 100 }, checkpoint: { points: [goal] },
      evadeGrenadeVehicle: () => false, evadeRocketVehicle: () => false };
    let peak = 0;
    let turnedWhileMoving = false;
    let movedAcrossSharpPivot = false;
    let minimumCruise = Infinity;
    for (let step = 0; step < 1800; step++) {
      combat.time += 1 / 60;
      const previous = { x: vehicle.x, z: vehicle.z, yaw: vehicle.yaw };
      crew.stepDriver(combat, 1 / 60);
      turnedWhileMoving ||= Math.abs(previous.yaw - vehicle.yaw) > 1e-6 && Math.hypot(previous.x - vehicle.x, previous.z - vehicle.z) > 1e-6;
      if (Math.abs(previous.yaw) > .45 && Math.abs(previous.yaw) < 1.1 && Math.abs(previous.x) < 2 && Math.abs(previous.z + 60) < 2)
        movedAcrossSharpPivot ||= Math.hypot(previous.x - vehicle.x, previous.z - vehicle.z) > 1e-6;
      if (vehicle.z < -24 && vehicle.z > -100) minimumCruise = Math.min(minimumCruise, Math.abs(vehicle.speed));
      peak = Math.max(peak, vehicle.speed);
      if (!crew.path.length && Math.abs(vehicle.speed) < .15) break;
    }
    return { peak, vehicle, crew, turnedWhileMoving, movedAcrossSharpPivot, minimumCruise };
  }
  const straight = Array.from({ length: 90 }, (_, i) => ({ x: 0, y: 0, z: -(i + 1) * 3 }));
  const xm30Road = driveAlongRoad('xm30', straight);
  assert.ok(Math.abs(xm30Road.peak * 3.6 - 70) < .01, 'XM30 failed to reach its vehicle-specific top speed on dense straight waypoints');
  assert.ok(Math.abs(xm30Road.vehicle.z + 270) < 1.6 && xm30Road.vehicle.speed < 4, 'XM30 did not brake at its destination');
  const aavRoad = driveAlongRoad('aav7', straight);
  assert.ok(aavRoad.peak > xm30Road.peak + 5 && aavRoad.peak <= aavRoad.vehicle.maxSpeed,
    'Driver did not honor a different vehicle top speed');
  const obstructedRoad = driveAlongRoad('xm30', straight, -105);
  assert.ok(obstructedRoad.vehicle.z > -105 && obstructedRoad.vehicle.z < -90 && obstructedRoad.vehicle.speed < 1,
    'XM30 failed to brake for a new obstacle: ' + obstructedRoad.vehicle.z + ' / ' + obstructedRoad.vehicle.speed);
  const corner = driveAlongRoad('xm30', [{ x: 0, y: 0, z: -60 }, { x: 60, y: 0, z: -60 }]);
  assert.ok(corner.vehicle.x > 58 && Math.abs(corner.vehicle.z + 60) < 2 && corner.vehicle.speed < 4,
    'XM30 failed to turn: ' + corner.vehicle.x + ' / ' + corner.vehicle.z + ' / ' + corner.vehicle.speed);
  assert.equal(corner.movedAcrossSharpPivot, false, 'The hull must stop during a sharp pivot');
  const gentle = driveAlongRoad('xm30', Array.from({ length: 40 }, (_, i) =>
    ({ x: .75 * Math.sin(i / 2), y: 0, z: -3 * (i + 1) })));
  assert.ok(gentle.turnedWhileMoving && gentle.minimumCruise > 2, 'Minor corrections must not trigger braking to a stop');
  const diagonalRoad = {
    layout: {}, botGround: () => 0, isRoadAt: (x, z) => Math.abs(x + z) < 2,
    canPlaceVehicle: () => true, nearbyCover: () => [],
    addVehicle: () => ({ clear: () => true, place() {} }),
  };
  const diagonalVehicle = new Transport(diagonalRoad, 0, 0, -Math.PI / 4, 'xm30');
  const diagonalCrew = new Xm30Crew(diagonalVehicle, diagonalRoad);
  const diagonalSearch = diagonalCrew.route({ time: 0 }, { x: 45, y: 0, z: -45 }, [], [], true);
  let diagonal = diagonalSearch.next();
  while (!diagonal.done) diagonal = diagonalSearch.next();
  assert.ok(diagonal.value.at(-1)?.x >= 24 && diagonal.value.length <= 4
    && diagonal.value.every(point => Math.abs(point.x + point.z) < 2), 'XM30 could not plan a compact route on a diagonal road');
  const { roadPoint, roadDistance, roadOverlapsRect } = await vite.ssrLoadModule('/src/roads.ts');
  const { streetFootprint } = await vite.ssrLoadModule('/src/street-layout.ts');
  const { pushRoadPassage } = await vite.ssrLoadModule('/src/push-streets.ts');
  const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const plan = createPushCity('push-first');
  const { nextPushDistrictToLoad } = await vite.ssrLoadModule('/src/push-district-simulation.ts');
  const loadingArena = { layout: plan, position: { x: -3000, z: -3000 } };
  const loadingCombat = { pushRound: { index: 0, stageSecured: false }, remotePlayers: [], targets: [] };
  assert.equal(nextPushDistrictToLoad(loadingArena, loadingCombat, { vehicles: [] }), undefined);
  for (const index of [2, 3, 4]) {
    assert.equal(nextPushDistrictToLoad(loadingArena, loadingCombat, { vehicles: [] }, plan.checkpoints[index]), index,
      'HOME camera should load an unopened district without moving the player');
  }
  const crossing = pushRoadTriangles({ roads: [
    { x: 0, z: 0, w: 12, d: 4, main: true, angle: 0 },
    { x: 0, z: 0, w: 12, d: 4, angle: Math.PI / 2 },
  ], plazas: [] });
  const area = vertices => {
    let squareMeters = 0;
    for (let i = 0; i < vertices.length; i += 9) {
      const [ax, ay, az, bx, by, bz, cx, cy, cz] = vertices.slice(i, i + 9);
      assert.equal(ay, 0); assert.equal(by, 0); assert.equal(cy, 0);
      const top = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      assert.ok(top > 0, 'Road faces do not point up');
      squareMeters += top / 2;
    }
    return squareMeters;
  };
  assert.ok(Math.abs(area(crossing.asphalt) - 48) < 1e-6);
  assert.ok(Math.abs(area(crossing.dust) - 44.8) < 1e-6, 'Road/shoulder intersection overlaps');
  assert.equal(hash(plan), hash(createPushCity('push-first')));
  assert.equal(plan.checkpoints.length, 6); assert.deepEqual(plan.push.loaded, [0, 1]);
  for (const [i, a] of plan.architecture.entries()) for (const b of plan.architecture.slice(i + 1))
    assert.ok(a.cells.every(cell => b.cells.every(other => Math.abs(cell.x - other.x) >= (cell.w + other.w) / 2 + .65
      || Math.abs(cell.z - other.z) >= (cell.d + other.d) / 2 + .65)), 'Distinct building envelopes touch');
  assert.equal(plan.size.length, 900); assert.equal(plan.size.width, 600);
  for (const [index, point] of plan.checkpoints.entries()) {
    const bounds = pushDistrictBounds(index);
    assert.ok(point.x > bounds.minX && point.x < bounds.maxX && point.z > bounds.minZ && point.z < bounds.maxZ);
    assert.ok(plan.roads.some(road => road.main && roadDistance(road, point.x, point.z) === 0));
    assert.equal(pushMapWindow(point.x, point.z).districts.length, 3);
  }
  const plazaCrossing = pushRoadTriangles({ roads: [{ x: 0, z: 0, w: 30, d: 4, main: true }], plazas: [{ x: 0, z: 0, w: 10, d: 10 }] });
  assert.equal(area(plazaCrossing.asphalt) + area(plazaCrossing.line), 120, 'A plaza overwrote arterial asphalt');
  const health = new Health(300, 300, true);
  health.damage(415, 0); health.step(2, 1); assert.equal(health.shield, 15);
  health.step(30, 25); assert.equal(health.hp, 200, 'Regeneration crossed a lost cell');
  assert.ok(health.applyBandage()); assert.equal(health.hp, 300);
  const botHealth = new Health(100); assert.ok(botHealth.applyBandage()); assert.equal(botHealth.hp, 200);
  const kit = new BandageKit(); let treatments = 0;
  const treat = () => { treatments++; return true; };
  for (const t of [0, 5, 10]) { kit.start(t, 'self'); kit.step(t + 4.9, true, treat); kit.step(t + 5, true, treat); }
  assert.equal(treatments, 3); assert.equal(kit.count, 0);
  kit.step(74.99, true, treat); assert.equal(kit.count, 0);
  kit.step(75, true, treat); assert.equal(kit.count, 1);
  kit.step(135, true, treat); assert.equal(kit.count, 2);
  kit.start(140, 'self'); kit.step(143, false, treat); kit.step(145, true, treat); assert.equal(treatments, 3);
  let labels = [];
  const paint = new Proxy({ fillText: name => labels.push(name) }, {
    get: (target, key) => target[key] ?? (() => {}),
  });
  const map = createCqbMap({ width: 600, height: 600, getContext: () => paint }, plan,
    () => new PushRound(plan.checkpoints, plan.spawn));
  for (const [index, point] of plan.checkpoints.entries()) {
    labels = [];
    map(point.x, point.z, 0);
    const { districts } = pushMapWindow(point.x, point.z);
    assert.deepEqual(labels, plan.checkpoints.filter((_, index) => districts.some(d => d.index === index)).map(point => point.name), `Wrong map labels in district ${index}`);
  }
  const car = { id: 'debug', area: '1:0', motion: { x: 0, z: 0, yaw: 0, speed: 0, gear: 0, hp: 1000, turrets: [0, 0, 0, 0] } };
  const rider = id => ({ id, pose: { x: 4, y: 0, z: 0, area: '1:0', hp: 100, ride: { id: car.id, request: id } } });
  const first = rider('first'), second = rider('second');
  assert.equal(chooseXm30Driver(car, [first, second], 0), first);
  car.seat = { player: 'second', request: 'second' };
  assert.equal(chooseXm30Driver(car, [first, second], 0), second, 'Occupant must retain their seat');
  assert.equal(chooseXm30Driver(car, [first], 0), first, 'Departure must free the seat');
  first.pose.area = '2:0';
  assert.equal(chooseXm30Driver(car, [first], 0), undefined, 'A guest in another chunk must not board');
  assert.ok(plan.architecture.some(building => building.levels >= 4));
  assert.ok(plan.streetProps.some(prop => prop.kind === 'garden-bed'), 'No garden generated');
  assert.ok(plan.roads.some(road => !road.main && road.d < 8));
  assert.ok(plan.roads.some(r => Math.abs(Math.sin(r.angle)) > .12 && Math.abs(Math.cos(r.angle)) > .12));
  for (const b of plan.buildings) assert.ok(plan.roads.every(r => !roadOverlapsRect(r, b)), 'Building intersects oblique road');
  const checkStreetCover = streets => {
    const covers = streets.filter(p => p.roadCover);
    assert.ok(covers.length >= 8, 'Too few road covers in generated district');
    for (const prop of streets.filter(p => p.solid)) {
      const footprint = streetFootprint(prop);
      const hits = plan.roads.filter(r => roadOverlapsRect(r, footprint));
      if (prop.roadCover) {
        assert.equal(hits.length, 1, 'Road cover overlaps two roads or missed its target road');
        assert.ok(!roadOverlapsRect(pushRoadPassage(hits[0]), footprint), 'Road cover interrupts reserved passage');
      } else assert.equal(hits.length, 0, 'Ordinary street prop intersects a road');
    }
  };
  checkStreetCover(plan.streetProps);
  if (!process.argv.includes('--push-only')) {
    const climbArena = await createArena('cqb', '');
    try {
      const grapple = new Grapple();
      const climber = { keys: new Set(['forward']), gait: 0, bodyYaw: 0, standForClimb() {} };
      const wall = climbArena.layout.buildings[0];
      climbArena.place(wall.x - wall.w / 2 - .58, 0, wall.z);
      assert.ok(!grapple.engage(climbArena, climber, new Vector3(1, 0, 0), true));
      assert.ok(grapple.engage(climbArena, climber, new Vector3(.6, .8, 0), true), 'Could not hook a CQB roof from the base');
      assert.equal(grapple.ready, false);
      for (let i = 0; i < 300 && grapple.climbing; i++) grapple.step(climbArena, climber, 1 / 60);
      assert.ok(!grapple.climbing && climbArena.position.y >= 5.8,
        'Could not mantle from the rope onto the roof: ' + JSON.stringify({ position: climbArena.position, anchor: grapple.ropes[0]?.face }));
      assert.ok(grapple.engage(climbArena, climber, new Vector3(), false), 'Could not re-use the roof rope');
      climber.keys = new Set(['back']);
      for (let i = 0; i < 300 && grapple.climbing; i++) grapple.step(climbArena, climber, 1 / 60);
      assert.ok(!grapple.climbing && climbArena.position.y < .1 && !grapple.ready);
      assert.equal(grapple.root.children.length, 1, 'Used rope vanished');
    } finally { climbArena.dispose(); }
  }
  const a = await createArena('push', 'push-first');
  try {
    const entry = a.spawn;
    a.place(entry.x, -.05, entry.z);
    assert.equal(a.position.y, 0, 'PUSH player origin started below the ground');
    assert.ok(Math.abs(a.surfaceHeight(entry.x, entry.z, .4)) < 1e-5, 'Physical ground and road mesh must be level');
    a.reset();
    const c = new RangeCombat(), round = new PushRound(a.layout.checkpoints, a.spawn);
    c.checkpoint = round; c.seedCitySquads(a);
    assert.equal(c.targets.filter(t => t.cqb.team === 'friendly').length, 16);
    assert.equal(c.targets.filter(t => t.cqb.team === 'hostile').length, 24);
    const fleet = new Fleet(a), vehicle = fleet.vehicles[0]; assert.equal(vehicle.kind, 'xm30');
    vehicle.damage(120);
    for (let frame = 0; frame < 60; frame++) vehicle.repair(50 / 60);
    assert.ok(Math.abs(vehicle.hp - 930) < 1e-8, 'Repair rate differs from 50 HP/s');
    vehicle.repair(500);
    assert.equal(vehicle.hp, vehicle.maxHp);
    c.pushEscort = vehicle;
    c.stepBots(a, 1 / 60, 1.12, () => {});
    assert.equal(c.squadFirst.squads.size, 5, 'Starting PUSH should register five shared plans');
    assert.ok(c.targets.every(actor => c.squadFirst.get(actor)?.command), 'PUSH patrol and escort did not receive squad commands');
    const crew = new Xm30Crew(vehicle, a);
    const vehicleStart = { x: vehicle.x, z: vehicle.z, yaw: vehicle.yaw };
    const beforeDrive = Math.hypot(vehicle.x - round.point.x, vehicle.z - round.point.z);
    a.place(a.spawn.x, 0, a.spawn.z + 18);
    for (let frame = 0; frame < 1800; frame++) {
      c.time += 1 / 60;
      crew.stepDriver(c, 1 / 60);
    }
    const remaining = Math.hypot(vehicle.x - round.point.x, vehicle.z - round.point.z);
    assert.deepEqual(crew.goal, round.point);
    assert.ok(remaining < beforeDrive - 15, 'XM30 did not close on the objective: ' + beforeDrive + ' -> ' + remaining);
    Object.assign(vehicle, vehicleStart);
    vehicle.collider.place(vehicle.x, vehicle.z, vehicle.yaw);
    a.place(a.spawn.x, 0, a.spawn.z);
    const living = team => c.targets.filter(t => t.health.hp > 0 && t.cqb.team === team);
    const kill = bots => bots.forEach(bot => c.damageTarget(bot, 500, bot.cqb.team));
    const review = (seconds, dt = 0) => { c.time += seconds; c.stepCheckpoint(a, dt); };
    kill(living('friendly').slice(0, 6));
    kill(living('hostile').slice(0, 6));
    review(9.7);
    assert.equal(living('friendly').length, 10);
    review(.5);
    assert.equal(living('friendly').length, 18, 'Friendly squad did not replenish outside defense');
    assert.equal(living('hostile').length, 18, 'An individual hostile squad drew a faction reserve');
    kill(living('hostile').slice(2));
    review(9.7);
    assert.equal(living('hostile').length, 2);
    review(.5);
    assert.equal(living('hostile').length, 10);
    kill(living('hostile').slice(2));
    review(10.2);
    assert.equal(living('hostile').length, 2, 'Non-defending phase used the enemy reserve twice');

    const mortar = new PushMortar(a);
    const mortarPoint = mortar.mortars[0].position;
    assert.ok(Math.hypot(mortarPoint.x - a.spawn.x, mortarPoint.z - a.spawn.z) < 20);
    assert.ok(a.layout.roads.filter(road => road.main).every(road => roadDistance(road, mortarPoint.x, mortarPoint.z) >= 2));
    const [playerTarget, botTarget] = living('hostile');
    botTarget.z += botTarget.z > 0 ? -45 : 45;
    const pointOf = bot => new Vector3(bot.x, bot.y + .15, bot.z);
    c.reportEnemy('friendly', botTarget, pointOf(botTarget), 40);
    c.playerMark = { target: playerTarget, location: pointOf(playerTarget), until: c.time + 15 };
    const sounds = [];
    const launch = point => sounds.push(point.clone());
    const impact = point => sounds.push(point.clone());
    mortar.step(a, c, launch, impact);
    assert.deepEqual(mortar.shells[0].to, pointOf(playerTarget), 'Player marker must take priority');
    const firstLaunch = c.time;
    const originalHp = c.health.hp;
    c.time = firstLaunch + 14.7;
    mortar.step(a, c, launch, impact);
    assert.equal(sounds.length, 2);
    assert.equal(playerTarget.health.hp, 0);
    assert.equal(c.health.hp, originalHp);
    c.time = firstLaunch + 15;
    mortar.step(a, c, launch, impact);
    assert.deepEqual(mortar.shells[0].to, pointOf(botTarget), 'Friendly BOT report did not request mortar support');
    assert.equal(mortar.mortars[0].ammo, Infinity);
    const replica = new PushMortar(a);
    const frame = mortar.frame(c.time + .1);
    replica.readFrame(frame, 0, launch);
    replica.readFrame(frame, .1, launch);
    assert.equal(replica.shells.length, 1);
    assert.deepEqual(replica.shells[0].to, mortar.shells[0].to);

    c.reset();
    c.seedCitySquads(a);
    for (const prop of plan.streetProps.filter(p => p.roadCover)) {
      const origin = { x: prop.x, y: prop.height + 1, z: prop.z };
      const hit = a.shotDistance(origin, { x: 0, y: -1, z: 0 }, 1.1);
      assert.ok(hit !== null && Math.abs(hit - 1) < .02, 'Cover does not stop a ray');
      assert.ok([...a.nearbyCover(prop.x, prop.z, 2)].some(b => b.x === prop.x && b.z === prop.z),
        'Road cover was not indexed for BOTs');
      const road = plan.roads.find(r => roadOverlapsRect(r, streetFootprint(prop)));
      const turn = road.angle ?? 0;
      const along = (prop.x - road.x) * Math.cos(turn) - (prop.z - road.z) * Math.sin(turn);
      assert.ok(a.botSegment({ ...roadPoint(road, along - 2), y: 0 }, { ...roadPoint(road, along + 2), y: 0 }),
        'Infantry cannot pass the cover on the road centerline');
    }
    for (const road of a.layout.roads.filter(r => r.main && r.x < -600)) {
      for (let offset = -road.w / 2 + 10; offset < road.w / 2 - 10; offset += 9) {
        const p = roadPoint(road, offset);

        assert.ok(a.canPlaceVehicle(p.x, p.z, (road.angle ?? 0) - Math.PI / 2, 'xm30', vehicle.collider.handle, false), 'XM30 road blocked');
      }
    }
    const firstBlock = a.blocks[0]; c.recordCorpse(a.spawn, 0, 'hostile', 'akm'); const corpse = c.corpses[0];
    for (let index = 0; index < 6; index++) {
      assert.equal(round.index, index);
      // A friendly BOT in the objective cannot complete the player's survival task.
      const point = round.point;
      const friendly = c.targets.find(t => t.cqb.team === 'friendly');
      const previous = { x: friendly.x, y: friendly.y, z: friendly.z };
      Object.assign(friendly, { x: point.x, y: point.y, z: point.z });
      c.time += 6; c.stepCheckpoint(a, 6); assert.equal(round.phase, 'capture');
      Object.assign(friendly, previous);
      a.place(point.x, point.y, point.z);
      assert.equal(round.playerInside({ ...point, z: point.z + 24.9 }, true), true);
      assert.equal(round.playerInside({ ...point, z: point.z + 25.1 }, true), false);
      c.time += 19.9; c.stepCheckpoint(a, 19.9); assert.equal(round.phase, 'capture');
      c.time += .1; c.stepCheckpoint(a, .1); assert.equal(round.phase, 'defend');
      assert.equal(round.playerInside({ ...point, z: point.z + 49.9 }, true), true);
      assert.equal(round.playerInside({ ...point, z: point.z + 50.1 }, true), false);
      assert.equal(round.playerInside(point, false), false);
      for (let i = 0; i < 9; i++) { c.time += .7; c.stepCheckpoint(a, .7); }
      assert.equal(c.pushWave, 0, 'Counterattack wave could not spawn');
      let survivingAssault;
      if (index === 0) {
        kill(living('friendly').filter(t => t.cqb.squadId === 1).slice(0, 6));
        const friendlyBefore = living('friendly').length;
        for (let generation = 0; generation < 2; generation++) {
          const lastSquad = living('hostile').at(-1).cqb.squadId;
          kill(living('hostile').filter(t => t.cqb.squadId === lastSquad).slice(0, 6));
          review(10.2);
          survivingAssault = living('hostile').at(-1);
          assert.notEqual(survivingAssault.cqb.squadId, lastSquad, 'Defensive counterattack did not replenish');
          assert.equal(living('friendly').length, friendlyBefore, 'Friendly squad replenished during defense');
        }
      }
      const counts = c.pushSpawnCounts.get(index);
      assert.ok(Math.abs(counts[0] - counts[1]) <= 1, `Enemy spawn imbalance at ${point.name}: ${counts}`);
      c.time += 120; c.stepCheckpoint(a, 120);
      assert.equal(round.stageSecured, true);
      if (index === 0) {
        assert.ok(living('hostile').includes(survivingAssault), 'Defensive reinforcements vanished after defense');
        assert.equal(living('friendly').length, 34, 'Queued friendly squad missed the end of defense');
        kill(living('hostile').slice(2));
        review(10.2);
        assert.equal(living('hostile').length, 10, 'Secured phase did not get a fresh enemy reserve');
      }
      assert.equal(c.pushSecuredEvents.splice(0).length, 1);
      assert.equal([...c.pushDuties.values()].filter(d => d.kind === 'guard' && d.stage === index).length, 2);
      const next = index + 1;
      if (next < 6) {
        if (!a.layout.push.loaded.includes(next)) {
          const patch = generatePushChunk(a.layout, next);
          checkStreetCover(patch.streetProps);
          a.appendScenery(patch); a.layout.push.loaded.push(next);

        }
        const bounds = pushDistrictBounds(next);
        const offRoad = { x: bounds.minX + 3, y: 0, z: bounds.minZ + 4 };
        assert.ok(round.advance(offRoad, a.layout), 'An off-road district entry must advance the objective');
        assert.deepEqual(c.playerRespawn(a), a.layout.push.entries[next]);
        a.setSpawn(a.layout.push.entries[next]); a.place(a.spawn.x, a.spawn.y, a.spawn.z);
        c.supplyPush(a); c.seedPushStage(a);
        assert.equal(a.blocks[0], firstBlock); assert.equal(c.corpses[0], corpse); assert.equal(fleet.vehicles[0], vehicle);
      }
    }
    assert.equal(round.won, true); assert.equal(round.phase, 'clear');
    const reset = new PushRound(plan.checkpoints, plan.spawn); reset.step(pushRules.capture, true, false);
    reset.step(pushRules.leaveGrace, false, false); assert.equal(reset.phase, 'capture'); assert.equal(reset.failed, true);
    console.log(`PUSH passed: grid roads, separated buildings, 6 stages, reserves, mortar, objective-bound XM30, guards and victory. Health and bandages passed; ${a.layout.architecture.length} buildings loaded`);
  } finally { a.dispose(); }
  const regression = await createArena('push', '617d12d196b83dc2');
  try {
    const layout = regression.layout;
    const round = new PushRound(layout.checkpoints, regression.spawn);
    const combat = new RangeCombat();
    combat.checkpoint = round;
    round.step(pushRules.capture, true, false);
    regression.place(round.point.x, round.point.y, round.point.z);
    combat.stepCheckpoint(regression, 120);
    assert.equal(round.nextPoint.name, 'B');
    const entry = layout.push.entries[1];
    assert.ok(round.advance(entry, layout), 'Passing the gate to the road entry failed on the reported seed');
    assert.equal(round.point.name, 'B');
    const b = round.point;
    const commandFleet = new Fleet(regression);
    const lead = commandFleet.add('xm30', b.x, b.z, 0, true);
    const offMain = [7, 9, 12, 15, 18].flatMap(radius => Array.from({ length: 12 }, (_, i) => {
      const angle = i * Math.PI / 6;
      return { x: b.x + Math.cos(angle) * radius, y: 0, z: b.z + Math.sin(angle) * radius };
    })).find(point => !regression.isRoadAt(point.x, point.z, 1.55, true)
      && regression.canPlaceVehicle(point.x, point.z, Math.atan2(b.x - point.x, b.z - point.z), 'xm30', lead.collider.handle, true));
    assert.ok(offMain, 'PUSH B must provide a legal destination outside the main road');
    const commandCrew = new Xm30Crew(lead, regression);
    let resolved;
    assert.ok(commandCrew.orderMove(offMain, (accepted, point) => { if (accepted) resolved = point; }));
    for (let i = 0; i < 1200 && commandCrew.moveOrder?.stationedAt === undefined; i++) {
      combat.time += 1 / 60;
      commandCrew.stepDriver(combat, 1 / 60);
    }
    assert.deepEqual(resolved, offMain);
    assert.ok(Math.hypot(lead.x - offMain.x, lead.z - offMain.z) < 2, 'PUSH B order did not drive beyond the main road');
    for (const vehicle of [...commandFleet.vehicles]) commandFleet.remove(vehicle);
    round.step(pushRules.capture, true, false);
    regression.place(round.point.x, round.point.y, round.point.z);

    combat.stepCheckpoint(regression, 120);
    assert.ok(round.stageSecured);
    assert.equal(round.advance(layout.push.entries[2], layout), false, 'Entered an unloaded district');
    const patch = generatePushChunk(structuredClone({ ...layout, solids: [], blocks: [], buildings: [],
      architecture: [], interiors: [], sites: [], stairs: [], windows: [], streetProps: [] }), 2);
    regression.appendScenery(patch);
    layout.push.loaded.push(2);

    assert.ok(round.advance(layout.push.entries[2], layout));
    assert.equal(round.point.name, 'C');
    const fleet = new Fleet(regression);
    regression.place(layout.push.entries[2].x, 0, layout.push.entries[2].z);
    const testVehicle = fleet.spawnTestVehicle();
    assert.ok(testVehicle?.manualOnly && !testVehicle.gunnerLocked);
    assert.equal(fleet.spawnTestVehicle(), testVehicle, 'Duplicate test vehicle');
    assert.ok(fleet.vehicles.some(v => v !== testVehicle && v.kind === 'xm30' && !v.manuallyDriven && !v.gunnerLocked),
      'Companion XM30 starts autonomous and permits manual takeover');
    const autoVehicle = fleet.vehicles.find(v => v !== testVehicle);
    const guardCombat = new RangeCombat();
    guardCombat.checkpoint = round;
    const testStage = round.index;
    round.index = 0;
    assert.ok(guardCombat.spawnPushSquad(regression, 'friendly', layout.push.entries[0], 'guard', layout.checkpoints[0]));
    round.index = testStage;
    const guard = [...guardCombat.pushDuties.values()][0];
    const visibleArena = { ...regression, shotDistance: () => null };
    guardCombat.time = pushRules.guardIdle - .1;
    guardCombat.reviewPushGuards(visibleArena, testStage);
    assert.equal(guard.withdrawal, undefined);
    guardCombat.time += .1;
    guardCombat.reviewPushGuards(visibleArena, testStage);
    assert.ok(guard.withdrawal);
    guardCombat.time += 4;
    guardCombat.reviewPushGuards(visibleArena, testStage);
    assert.equal(guardCombat.targets.length, 8, 'Visible guards disappeared');
    guardCombat.reviewPushGuards({ ...regression, shotDistance: () => 1 }, testStage);
    assert.equal(guardCombat.targets.length, 0);
    assert.equal(guardCombat.score.friendly.deaths, 0);

    guardCombat.addSquads(regression, 'hostile');
    for (const [i, bot] of guardCombat.targets.entries()) {
      bot.health.hp = i < 2 ? 100 : 0;
      bot.boxes[0].bounds.setFromCenterAndSize(new Vector3(autoVehicle.x + 35 + i * 10, 1, autoVehicle.z), new Vector3(1, 2, 1));
    }
    const auto = new Xm30Crew(autoVehicle, visibleArena);
    auto.stepGuns(guardCombat, 1 / 60, false, () => {});
    const [primary, secondary] = autoVehicle.crew.map(gun => gun.target);
    assert.ok(primary >= 0 && secondary >= 0 && primary !== secondary, 'Auto turrets selected the same target');
    for (const bot of guardCombat.targets.slice(1)) bot.health.hp = 0;
    guardCombat.time += .2;
    auto.stepGuns(guardCombat, 1 / 60, false, () => {});
    assert.equal(autoVehicle.crew.filter(gun => gun.target >= 0).length, 1, 'Only one turret should select the last target');
    autoVehicle.occupied = true;
    autoVehicle.selectedGun = 0;
    guardCombat.time += .2;
    auto.stepGuns(guardCombat, 1 / 60, false, () => {});
    assert.equal(autoVehicle.crew[0].target, -1, 'selected gun is exclusively controlled by the driver');
    assert.ok(autoVehicle.crew[1].target >= 0, 'unoccupied turret remains autonomous');
    autoVehicle.commandControl = true;
    guardCombat.time += .2;
    auto.stepGuns(guardCombat, 1 / 60, false, () => {});
    assert.ok(!autoVehicle.manuallyDriven && autoVehicle.crew.some(gun => gun.target >= 0), 'HOME hands the vehicle back to its crew');
    const crew = new Xm30Crew(testVehicle, regression);
    testVehicle.occupied = true;
    testVehicle.gunnery = false;
    testVehicle.cameraYaw = testVehicle.yaw;
    testVehicle.cameraPitch = 0;
    for (let i = 0; i < 2; i++) {
      let fired = false;
      testVehicle.selectedGun = i;
      crew.stepGuns(combat, 1 / 60, true, (_, id) => { fired = id === ['xm913', 'm2qcb'][i]; });
      assert.ok(fired, 'Player cannot fire the selected test vehicle weapon');
    }
    console.log('Reported seed passed A → B → C with deferred geometry; test XM30 fired both weapons.');
  } finally { regression.dispose(); }
} finally { await vite.close(); }
