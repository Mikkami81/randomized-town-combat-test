import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { Frustum, Matrix4, PerspectiveCamera, Quaternion, Vector3 } from 'three';

const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
try {
  const { AirPatrol, TestFlight, flightAngle, flightObjectiveScreen, flightObserver } = await vite.ssrLoadModule('/src/test-flight.ts');
  assert.deepEqual(flightObjectiveScreen(100, -100, -1000, 2, 2), { x: .2, y: -.2, bearing: '' });
  const rightMarker = flightObjectiveScreen(1000, 0, -100, 2, 2);
  assert.equal(rightMarker.bearing, '→');
  assert.ok(Math.abs(rightMarker.x - .87) < 1e-6);
  const backMarker = flightObjectiveScreen(0, 0, 100, 2, 2);
  assert.equal(backMarker.bearing, '↶');
  assert.ok(Math.abs(backMarker.x + .87) < 1e-6);
  const { TestAircraftVisual } = await vite.ssrLoadModule('/src/test-aircraft-visual.ts');
  const { RegionalScenery } = await vite.ssrLoadModule('/src/regional-scenery.ts');
  const { createCityPlan } = await vite.ssrLoadModule('/src/city-plan.ts');
  const { createRegionalWorld, regionalBuildings, regionalFineSize, regionalHeight, RegionalTileSelection, regionalTileKey } =
    await vite.ssrLoadModule('/src/regional-world.ts');
  const { sampleRegionalTile } = await vite.ssrLoadModule('/src/regional-surface.ts');
  const { BattlefieldAuthority } = await vite.ssrLoadModule('/src/battlefield-authority.ts');
  const { packBattlefieldFrame } = await vite.ssrLoadModule('/src/battlefield-authority-frame.ts');
  const { loadSettings } = await vite.ssrLoadModule('/src/settings.ts');
  const dt = 1 / 60;
  const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  const start = { x: 0, y: 0, z: 0 };
  const controls = new TestFlight(start, 0, () => 0);
  controls.key('KeyW', true);
  controls.key('KeyE', true);
  controls.release('rocket');
  for (let i = 0; i < 8; i++) controls.step(dt);
  assert.equal(controls.snapshot().release.kind, 'rocket');
  for (let i = 0; i < 120; i++) controls.step(dt);
  assert.equal(controls.snapshot().throttle, 1.1);
  assert.ok(controls.snapshot().rudder > .99 && controls.snapshot().pose.yaw < -.1);
  assert.equal(controls.snapshot().release, undefined);

  const idleFrame = controls.snapshot();
  idleFrame.pose = { ...start, y: 2000, yaw: 0, pitch: 0, bank: 0 };
  idleFrame.speed = 195 / 3.6;
  idleFrame.throttle = 0;
  const idle = new TestFlight(start, 0, () => 0, idleFrame);
  const energyHeight = frame => frame.pose.y + frame.speed ** 2 / (2 * 9.81);
  for (let i = 0; i < 15 * 60; i++) {
    const before = idle.snapshot();
    assert.equal(idle.step(dt), undefined);
    assert.ok(energyHeight(idle.snapshot()) <= energyHeight(before) + .002,
      'stall protection does not add energy at idle');
  }
  assert.ok(idle.snapshot().pose.y < idleFrame.pose.y - 40, 'idle aircraft cannot hold altitude near stall speed');
  assert.ok(energyHeight(idle.snapshot()) < energyHeight(idleFrame) - 8, 'power-off glide loses energy to drag');

  const stick = (state, x, y) => ({ dx: x - state.aim.x, dy: state.aim.y - y });
  const steer = (plane, yaw, pitch) => {
    const state = plane.snapshot();
    const clamp = value => Math.max(-.88, Math.min(.88, value));
    const { dx, dy } = stick(state, clamp(-1.7 * flightAngle(yaw - state.pose.yaw)), clamp(2.2 * (pitch - state.pose.pitch)));
    plane.look(dy, dx);
  };
  for (const side of [-1, 1]) {
    const mousePilot = new TestFlight(start, 0, () => 0);
    const offset = side * Math.tan(20 * Math.PI / 180) / (Math.tan(65 * Math.PI / 360) * 16 / 9);
    mousePilot.look(0, offset);
    assert.equal(mousePilot.snapshot().pose.yaw, 0);
    for (let i = 0; i < 60; i++) assert.equal(mousePilot.step(dt), undefined);
    assert.equal(Math.sign(mousePilot.snapshot().pose.bank), side);
    let lastYaw = mousePilot.snapshot().pose.yaw, turned = 0;
    for (let i = 0; i < 2100; i++) {
      assert.equal(mousePilot.step(dt), undefined);
      const frame = mousePilot.snapshot();
      assert.deepEqual(frame.aim, { x: offset, y: 0 });
      if (i % 30 === 0) {
        const travel = new Vector3(frame.pose.x - frame.previous.x, frame.pose.y - frame.previous.y,
          frame.pose.z - frame.previous.z).normalize();
        const q = frame.pose.attitude;
        const right = new Vector3(1, 0, 0).applyQuaternion(new Quaternion(q.x, q.y, q.z, q.w));
        assert.ok(Math.abs(travel.dot(right)) < .12, 'sustained turns keep lateral slip below seven degrees');
      }
      turned += flightAngle(frame.pose.yaw - lastYaw);
      lastYaw = frame.pose.yaw;
    }
    assert.ok(-side * turned > Math.PI * 2, 'held screen aim continues steering after a complete turn');
    mousePilot.look(0, -offset);
    for (let i = 0; i < 180; i++) mousePilot.step(dt);
    const settled = mousePilot.snapshot();
    for (let i = 0; i < 120; i++) mousePilot.step(dt);
    assert.ok(Math.abs(flightAngle(mousePilot.snapshot().pose.yaw - settled.pose.yaw)) < .025,
      'centering the mouse stops steering after the wings settle');
    mousePilot.look(-400, side * 300);
    assert.deepEqual(mousePilot.snapshot().aim, { x: side * .92, y: .90 });
  }

  const aerobatics = new TestFlight(start, 0, () => 0);
  aerobatics.key('KeyW', true);
  for (let i = 0; i < 125; i++) aerobatics.step(dt);
  aerobatics.clearKeys();
  aerobatics.look(-.90);
  let vertical = false;
  for (let i = 0; i < 1100; i++) {
    assert.equal(aerobatics.step(dt), undefined);
    const { pitch, yaw } = aerobatics.snapshot().pose;
    vertical ||= pitch > 1.45;
    if (vertical && Math.abs(yaw) > 2.6 && Math.abs(pitch) < .26) break;
  }
  aerobatics.look(.90);
  const reversed = aerobatics.snapshot();
  assert.ok(vertical && Math.abs(reversed.pose.yaw) > 2.6);
  const sight = new TestAircraftVisual();
  const focus = sight.update(reversed, { x: 0, z: 0 }, 1, dt, true);
  assert.ok(Math.abs(Math.tan(65 * Math.PI / 360) / Math.tan(focus.fov * Math.PI / 360) - 3.5) < 1e-9);
  const forward = view => new Vector3(0, 0, -1).applyQuaternion(view);
  assert.ok(forward(focus.quaternion).angleTo(forward(sight.root.quaternion)) < 1e-6);
  const rollPilot = new TestFlight(start, 0, () => 0);
  rollPilot.key('KeyD', true);
  for (let i = 0; i < 65; i++) rollPilot.step(dt);
  const chase = sight.update(rollPilot.snapshot(), { x: 0, z: 0 }, 1, dt);
  assert.ok(Math.abs(new Vector3(1, 0, 0).applyQuaternion(sight.root.quaternion).y) > .35, 'the aircraft rolls visibly');
  assert.ok(Math.abs(new Vector3(1, 0, 0).applyQuaternion(chase.quaternion).y) < 1e-8, 'the chase camera stays level');
  sight.dispose();
  const patrol = new AirPatrol(start), shots = [];
  const target = { x: 170, y: 0, z: 78 };
  assert.ok(patrol.queue(target, 0, 4, 0));
  assert.equal(patrol.remaining(5), 295);
  assert.equal(patrol.queue(target, 1, 0, 5), false);
  for (let i = 0; i < 3600; i++) patrol.step(dt, i * dt, () => {}, (_from, impact) => shots.push({ ...impact, time: i * dt }));
  assert.ok(shots[0].time > 20, 'support has to reach the area from its current position');
  assert.equal(shots.length, 40);
  assert.ok(shots.every(p => p.x === target.x && Math.abs(p.z - target.z) <= 50));
  assert.ok(shots.at(-1).z - shots[0].z > 95);
  assert.ok(patrol.queue(target, 1, 0, 300));
  const ambience = new AirPatrol(start);
  let ambientReports = 0, ambientShots = 0;
  for (let i = 0; i < 60 * 60; i++) ambience.step(dt, i * dt,
    (_, ambient) => { if (ambient) ambientReports++; }, () => ambientShots++);
  assert.ok(ambientReports > 0 && ambientShots === 0);
  for (const seed of ['riverside-01', '617d12d196b83dc2', 'a36f6946c9a47022']) {
    const world = createRegionalWorld(createCityPlan(seed));
    const plane = new TestFlight(start, -Math.PI / 2, p => regionalHeight(world, p.x, p.z));
    const other = new TestFlight(start, -Math.PI / 2, p => regionalHeight(world, p.x, p.z));
    const key = (code, down) => { plane.key(code, down); other.key(code, down); };
    const selection = new RegionalTileSelection();
    const loaded = new Set(selection.roots.map(regionalTileKey));
    let tick = 0, maxSpeed = 0, highest = 0;
    const run = () => {
      tick++;
      assert.equal(plane.step(dt), undefined, seed + ' unexpected flight exit');
      assert.equal(other.step(dt), undefined);
      const state = plane.snapshot();
      maxSpeed = Math.max(maxSpeed, state.speed);
      highest = Math.max(highest, state.pose.y);
      if (tick % 18 === 0) {
        const { visible, wanted } = selection.select(flightObserver(state, dt), id => loaded.has(id));
        assert.equal(visible.reduce((sum, tile) => sum + tile.size ** 2, 0), 64000 ** 2);
        for (const tile of visible) assert.ok(loaded.has(regionalTileKey(tile)));
        const next = wanted.find(tile => !loaded.has(regionalTileKey(tile)));
        if (next) loaded.add(regionalTileKey(next));
      }
      return state;
    };
    key('KeyW', true);
    for (let i = 0; i < 565; i++) {
      steer(plane, -Math.PI / 2, .24); steer(other, -Math.PI / 2, .24);
      run();
    }
    key('KeyW', false);
    const navigate = (destination, tolerance) => {
      for (let i = 0; i < 16000; i++) {
        const { pose } = plane.snapshot();
        if (distance(pose, destination) < tolerance) return;
        const goal = Math.atan2(pose.x - destination.x, pose.z - destination.z);
        steer(plane, goal, 0); steer(other, goal, 0);
        run();
      }
      throw Error('flight did not reach ' + JSON.stringify(destination));
    };
    const town = world.settlements.find(village => village.x > 10000);
    navigate(town, 600);
    assert.ok(distance(plane.snapshot().pose, start) > 11000);
    navigate(start, 1200);
    assert.ok(maxSpeed > 150 && maxSpeed * 3.6 <= 695.01 && highest > 380);
    const heading = plane.snapshot().pose.yaw;
    let state = run();
    for (let i = 0; i < 1200 && state.clearance > 155; i++) {
      steer(plane, heading, -.43); steer(other, heading, -.43);
      state = run();
    }
    assert.ok(state.clearance <= 155, 'aircraft responds to a sustained descent command');
    for (let i = 0; i < 85; i++) {
      steer(plane, heading, 0); steer(other, heading, 0);
      state = run();
    }
    assert.ok(state.clearance > 10 && state.clearance < 90, 'low altitude approach');
    assert.deepEqual(state, other.snapshot());
    const visual = new TestAircraftVisual();
    assert.ok(visual.update(state, { x: 0, z: 0 }, .5).position.distanceTo(visual.root.position) > 29);
    assert.ok(visual.root.visible);
    visual.update(undefined, { x: 0, z: 0 }, 0);
    assert.equal(visual.root.visible, false);
    visual.dispose();
    console.log(seed, 'fixed-step cross-town flight, return, low approach and terrain streaming passed',
      { simulatedSeconds: Math.round(tick * dt), topSpeedKmh: Math.round(maxSpeed * 3.6), finalClearance: Math.round(state.clearance) });
  }

  const crash = new TestFlight(start, 0, p => p.z < -55 ? 720 : 0);
  let exit;
  for (let i = 0; i < 100 && !exit; i++) exit = crash.step(dt);
  assert.equal(exit, 'collision', 'cannot tunnel through terrain');
  const boundary = new TestFlight({ ...start, x: 31990 }, -Math.PI / 2, () => 0);
  for (let i = 0; i < 100; i++) if ((exit = boundary.step(dt))) break;
  assert.equal(exit, 'boundary');

  const authority = await BattlefieldAuthority.create('random', 'plan:riverside-01', loadSettings(), 0, () => {}, () => {});
  const layout = authority.arena.layout;
  const scenery = new RegionalScenery(layout.plannedGround.worldSeed, layout.worldOrigin, layout.terrain);
  scenery.surface.prepareRoofs();
  const aircraft = new TestAircraftVisual();
  const camera = new PerspectiveCamera(65, 16 / 9, .09, 96000);
  const frustum = new Frustum(), viewProjection = new Matrix4();
  const timings = new Map();
  const terrainSamples = new Map();
  let sampledFlightPoints = 0;
  let renderTime = 0;
  const view = (phase, velocity) => {
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const before = scenery.diagnostics.builds;
    const allowed = (renderTime / 16) % 6 !== 0;
    const start = performance.now();
    scenery.update(camera.position, frustum, renderTime += 16, allowed, velocity);
    const elapsed = performance.now() - start;
    const samples = timings.get(phase) ?? [];
    samples.push(elapsed);
    timings.set(phase, samples);
    const { coarse, intermediate, fine, cached, builds } = scenery.diagnostics;
    assert.equal(coarse * 4000 ** 2 + intermediate * 1000 ** 2 + fine * 250 ** 2, 64000 ** 2);
    assert.ok(builds - before <= Number(allowed), 'regional building respects budget on each frame');
    assert.ok(cached <= 640, 'regional cache stays bounded');
  };
  const groundView = phase => {
    camera.position.set(authority.arena.position.x, authority.arena.position.y + 6, authority.arena.position.z + 12);
    camera.lookAt(authority.arena.position.x + 18, authority.arena.position.y + 4, authority.arena.position.z - 80);
    view(phase);
  };
  try {
    const remote = [...regionalBuildings(scenery.surface.world)].find(house => house.x > 10000);
    assert.ok(remote);
    const roof = scenery.surface.impactHeight(remote.x, remote.z);
    assert.ok(roof > scenery.surface.flightHeight(remote.x, remote.z) + 3);
    const distant = new Vector3(remote.x - layout.worldOrigin.x, roof + 75, remote.z - layout.worldOrigin.z);
    authority.combat.fireAirCannon(distant, new Vector3(0, -1, 0));
    for (let i = 0; i < 8; i++) authority.combat.stepProjectiles(authority.arena, dt);
    assert.ok(authority.combat.blasts.some(blast => Math.abs(blast.position.y - roof) < .06), 'cannon explodes on a remote roof');
    {
      const { arena, combat } = authority;
      const edge = layout.size.length / 2;
      const outside = new Vector3(edge + 35, arena.ground(edge - 35, 0) + 22, 0);
      const inside = new Vector3(edge - 35, arena.ground(edge - 35, 0) - 2, 0);
      const incoming = inside.clone().sub(outside).normalize();
      const boundary = arena.shotDistance(outside, incoming, 90);
      const solid = arena.shotDistance(outside, incoming, 90, undefined, true);
      assert.ok(boundary !== null && Math.abs(outside.x + incoming.x * boundary - edge - 1) < .04);
      assert.ok(solid !== null && outside.x + incoming.x * solid < edge - 5, 'real geometry still blocks incoming shells');
      combat.blasts.length = 0;
      combat.fireAirCannon(outside, incoming);
      for (let i = 0; i < 7; i++) combat.stepProjectiles(arena, dt);
      assert.ok(combat.blasts.some(blast => blast.position.x < edge - 5), 'air cannon crosses the air wall and detonates inside');
      combat.blasts.length = 0;
      combat.fireAirCannon(new Vector3(edge + 600, 1000, 0), new Vector3(1, 0, 0));
      for (let i = 0; i < 190; i++) combat.stepProjectiles(arena, dt);
      assert.ok(combat.projectiles.some(shot => shot.position.y > 950 && shot.stoppedAt !== null), 'unobstructed shot runs out of range');
      assert.equal(combat.blasts.length, 0, 'unobstructed range expiry does not look like an air-wall hit');
    }
    const enemies = authority.combat.targets.filter(bot => bot.cqb.team === 'hostile');
    assert.ok(enemies.length > 1);
    const victim = enemies[0];
    authority.combat.mortarImpact(authority.arena, new Vector3(victim.x, victim.y, victim.z));
    assert.ok(authority.combat.killFeed.some(entry => entry.killer === '迫击炮' && entry.weaponLabel === '高爆迫击炮弹'));
    const survivor = enemies.find(bot => bot.health.hp > 0) ?? enemies.at(-1);
    authority.combat.logKill(survivor, 'friendly', undefined, 'xm913', 'A10攻击机');
    assert.equal(authority.combat.killFeed[0].weaponLabel, '30MM CANON');
    authority.command({ kind: 'clearBots' });
    authority.command({ kind: 'squads', team: 'friendly', count: 1 });
    authority.command({ kind: 'squads', team: 'hostile', count: 1 });
    const before = authority.combat.targets.map(bot => [bot.botId, bot.x, bot.z]);
    const position = { ...authority.arena.position };
    for (let i = 0; i < 120; i++) groundView('ground');
    const groundFine = scenery.diagnostics.fine;
    assert.ok(groundFine > 0, 'ground view restores detailed terrain around the battlefield');
    scenery.resetObserver();
    camera.position.set(position.x, 6500, position.z);
    camera.lookAt(position.x, 0, position.z - 1);
    for (let i = 0; i < 32; i++) view('high');
    assert.ok(scenery.diagnostics.fine < groundFine, 'high observation uses a coarser level');
    scenery.resetObserver();
    authority.command({ kind: 'flightToggle' });
    assert.ok(authority.flight);
    authority.command({ kind: 'flightFire', down: true });
    for (let i = 0; i < 12; i++) authority.advance();
    authority.command({ kind: 'flightFire', down: false });
    assert.equal(authority.flightAmmo, 1160);
    authority.command({ kind: 'flightKey', code: 'KeyW', down: true });
    for (let i = 0; i < 150; i++) {
      if (i % 5 === 0) authority.combat.beginBotNavigationFrame();
      authority.advance();
    }
    const snapshot = packBattlefieldFrame(authority, new ArrayBuffer(0), 0, 0, 0);
    assert.ok(snapshot.flight && snapshot.flight.speed > 130);
    assert.equal(snapshot.groundBotHz, 60);
    assert.ok(snapshot.time > 2 && snapshot.bots.length > 10);
    assert.notDeepEqual(before, authority.combat.targets.map(bot => [bot.botId, bot.x, bot.z]), 'ground units continue to simulate');
    assert.ok(distance(snapshot.position, position) < 1, 'air operation leaves the ground avatar in the current battle');
    const sameArena = authority.arena;
    const base = { x: position.x + sameArena.layout.worldOrigin.x, z: position.z + sameArena.layout.worldOrigin.z };
    const held = new Map();
    const order = (code, down) => {
      if (held.get(code) === down) return;
      authority.command({ kind: 'flightKey', code, down });
      held.set(code, down);
    };
    const tick = (phase = 'flight') => {
      if (authority.tick % 5 === 0) authority.combat.beginBotNavigationFrame();
      authority.advance();
      assert.ok(authority.flight, 'the authority remains in flight during the route');
      if (authority.tick % 2 === 0) {
        const flight = authority.flight.snapshot();
        const { x, y, z } = flight.pose;
        if (authority.tick % 30 === 0 && !scenery.surface.covers(x, z)) {
          const size = regionalFineSize;
          const tile = { size, x: Math.floor(x / size) * size, z: Math.floor(z / size) * size };
          const key = regionalTileKey(tile);
          if (!terrainSamples.has(key)) terrainSamples.set(key, scenery.surface.build(tile).heights);
          const ground = Math.max(sampleRegionalTile(tile, terrainSamples.get(key), x, z), scenery.surface.impactHeight(x, z));
          assert.ok(Math.abs(y - flight.clearance - ground) < .0001,
            'authoritative flight clearance must match the fine terrain triangles');
          sampledFlightPoints++;
        }
        const pose = aircraft.update(flight, layout.worldOrigin, 1);
        camera.position.copy(pose.position);
        camera.quaternion.copy(pose.quaternion);
        view(phase, flightObserver(flight, dt));
      }
    };
    order('KeyW', false);
    const pointAircraft = (yaw, pitch) => {
      const state = authority.flight.snapshot();
      const clamp = value => Math.max(-.88, Math.min(.88, value));
      const cursor = stick(state, clamp(-1.7 * flightAngle(yaw - state.pose.yaw)), clamp(2.2 * (pitch - state.pose.pitch)));
      authority.command({ kind: 'flightLook', ...cursor });
    };
    const currentHeading = authority.flight.snapshot().pose.yaw;
    for (let i = 0; i < 470; i++) { pointAircraft(currentHeading, .24); tick(); }
    const flyTo = (goal, tolerance) => {
      for (let i = 0; i < 4000; i++) {
        const { pose } = authority.flight.snapshot();
        if (distance(pose, goal) < tolerance) return;
        pointAircraft(Math.atan2(pose.x - goal.x, pose.z - goal.z), 0);
        tick();
      }
      throw Error('authoritative flight missed ' + JSON.stringify(goal));
    };
    flyTo({ x: base.x + 3200, z: base.z + 120 }, 450);
    assert.ok(distance(authority.flight.snapshot().pose, base) > 2700);
    assert.equal(authority.arena, sameArena);
    assert.equal(authority.simulation.groundBotHz, 20);
    const distantSteps = authority.simulation.botSteps, distantTime = authority.combat.time;
    for (let i = 0; i < 60; i++) tick();
    assert.equal(authority.simulation.botSteps - distantSteps, 20);
    assert.ok(Math.abs(authority.combat.time - distantTime - 1) < 1e-6);
    flyTo(base, 650);
    assert.equal(authority.simulation.groundBotHz, 60);
    assert.ok(sampledFlightPoints > 20);
    assert.ok(authority.combat.time > 28, 'ground simulation has advanced during the complete loop');
    assert.ok(authority.combat.targets.some(bot => before.some(([id, x, z]) => bot.botId === id
      && Math.hypot(bot.x - x, bot.z - z) > 8)), 'ground squads remain active during the loop');
    const heading = authority.flight.snapshot().pose.yaw;
    for (let i = 0; i < 1000 && authority.flight.snapshot().clearance > 150; i++) { pointAircraft(heading, -.43); tick('approach'); }
    for (let i = 0; i < 84; i++) { pointAircraft(heading, 0); tick('approach'); }
    assert.ok(authority.flight.snapshot().clearance > 25 && authority.flight.snapshot().clearance < 100,
      'low-altitude flight uses streamed geometry while the ground simulation continues');
    authority.command({ kind: 'flightToggle' });
    assert.equal(authority.flight, undefined);
    assert.equal(authority.flightExit, 'return');
    assert.equal(authority.arena, sameArena);
    assert.ok(authority.combat.time > 2);
    scenery.resetObserver();
    const returnedAt = authority.combat.time;
    for (let i = 0; i < 120; i++) {
      if (i % 5 === 0) authority.beginBatch();
      authority.advance();
      groundView('return');
    }
    assert.ok(authority.combat.time - returnedAt >= 1.99, 'the returned ground battle keeps running');
    assert.ok(scenery.diagnostics.fine > 0, 'return restores ground detail after the camera cut');
    authority.command({ kind: 'flightToggle' });
    assert.ok(authority.flight, 'an aircraft can be relaunched after returning');
    authority.command({ kind: 'flightLook', dy: .9 });
    for (let i = 0; i < 800 && authority.flight; i++) {
      if (authority.tick % 5 === 0) authority.combat.beginBotNavigationFrame();
      authority.advance();
    }
    assert.equal(authority.flight, undefined);
    assert.equal(packBattlefieldFrame(authority, new ArrayBuffer(0), 0, 0, 0).flightExit, 'collision');
    assert.equal(authority.arena, sameArena, 'an aircraft collision keeps the ground battle');
    authority.advance();
    authority.setLoadout(['akm', 'gsh18', 'rpg7', null, 'designator']);
    authority.command({ kind: 'slot', slot: 4 });
    const origin = { ...authority.arena.position, y: authority.arena.position.y + 1.6 };
    authority.command({ kind: 'airDesignate', ray: { origin, direction: { x: 1, y: -1, z: 0 } } });
    assert.equal(authority.airPatrol.remaining(authority.combat.time), 300, 'designator starts cooldown on a valid targeting ray');
    const patrolBefore = authority.airPatrol.snapshot().pose;
    authority.command({ kind: 'flightToggle' });
    assert.deepEqual(authority.flight.snapshot().pose, patrolBefore, 'pilot takes over the existing aircraft');
    authority.command({ kind: 'flightToggle' });
    console.log('Flight snapshots, live ground simulation and return to same local battle passed.',
      { battleSeconds: Math.round(authority.combat.time) });
    console.log('Regional geometry update CPU only', JSON.stringify(Object.fromEntries([...timings].map(([phase, samples]) => {
      samples.sort((a, b) => a - b);
      return [phase, { frames: samples.length, p95ms: Number(samples[Math.floor(samples.length * .95)].toFixed(2)) }];
    }))), scenery.diagnostics);
  } finally { aircraft.dispose(); scenery.dispose(); authority.dispose(); }
} finally {
  await vite.close();
}
