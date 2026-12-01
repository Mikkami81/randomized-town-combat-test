import assert from 'node:assert/strict';
import { Box3, PerspectiveCamera, Ray, Vector3 } from 'three';
import { createServer } from 'vite';

const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
try {
  const { BattlefieldAuthority } = await vite.ssrLoadModule('/src/battlefield-authority.ts');
  const { TacticalVisibility } = await vite.ssrLoadModule('/src/tactical-visibility.ts');
  const { RangeSound } = await vite.ssrLoadModule('/src/sound.ts');
  const { TacticalView } = await vite.ssrLoadModule('/src/tactical-view.ts');
  const { TacticalPlayer } = await vite.ssrLoadModule('/src/tactical-player.ts');
  const { Rendering } = await vite.ssrLoadModule('/src/rendering.ts');
  const { createArena } = await vite.ssrLoadModule('/src/arena.ts');
  const { Player } = await vite.ssrLoadModule('/src/player.ts');
  const { RangeCombat } = await vite.ssrLoadModule('/src/combat.ts');
  const { loadSettings } = await vite.ssrLoadModule('/src/settings.ts');
  const { Cover } = await vite.ssrLoadModule('/src/cover.ts');
  const { exposedCoverThreat } = await vite.ssrLoadModule('/src/cover-safety.ts');
  const wall = { x: 0, y: .625, z: 0, width: .28, height: 1.25, depth: 4, base: 0, kind: 'fence' };
  const bounds = new Box3(new Vector3(-.14, 0, -2), new Vector3(.14, 1.25, 2));
  const coverWorld = {
    position: new Vector3(-.8, 0, 0), nearbyCover: () => [wall], botSegment: () => true,
    shotDistance(origin, direction, range) {
      const hit = new Ray(new Vector3().copy(origin), direction).intersectBox(bounds, new Vector3());
      return hit && hit.distanceTo(origin) < range ? hit.distanceTo(origin) : null;
    },
  };
  const front = new Vector3(5, 1.2, 0);
  const flank = new Vector3(-.8, 1.3, 5);
  const rooftop = new Vector3(2, 8, 0);
  assert.equal(exposedCoverThreat(coverWorld, coverWorld.position, .94, [front]), undefined);
  assert.equal(exposedCoverThreat(coverWorld, coverWorld.position, .94, [front, flank]), flank);
  assert.equal(exposedCoverThreat(coverWorld, coverWorld.position, .94, [front, rooftop]), rooftop);
  const shelter = new Cover(coverWorld);
  shelter.attachTactical(1.5, wall, [front, rooftop]);
  assert.equal(shelter.attaching, false);
  shelter.attachTactical(1.5, wall, [front]);
  assert.equal(shelter.attaching, true);
  assert.ok(shelter.exposedTo([front, flank]), 'A new flank should invalidate the current attachment');

  const hostile = (id, x, leader) => ({
    botId: id, x, y: 0, z: -20, health: { hp: 100 }, cqb: { team: 'hostile', squadId: 7, isLeader: leader },
    boxes: [1, 1.6].map(y => ({ bounds: new Box3().setFromCenterAndSize(new Vector3(x, y, -20), new Vector3(.3, .4, .3)) })),
    poseAt: 0, poseInterval: 1, previous: { x, y: 0, z: -20 }, next: { x, y: 0, z: -20 },
  });
  const enemyLeader = hostile(11, -2, true);
  const enemyMember = hostile(12, 2, false);
  const contact = new TacticalVisibility();
  const origin = new Vector3();
  let spotted = true;
  const los = { shotDistance: (_point, direction) => spotted && direction.x > 0 ? null : 5 };
  const acquire = now => contact.update(los, [enemyLeader, enemyMember], [], now, origin);
  acquire(100);
  assert.ok(contact.visibleSquads.has(7));
  spotted = false;
  acquire(14_900);
  assert.ok(contact.visibleSquads.has(7));
  spotted = true;
  acquire(15_030);
  spotted = false;
  acquire(15_200);
  assert.ok(contact.visibleSquads.has(7), 'Seeing a member again renews the squad timer');

  const budgeted = new TacticalVisibility();
  let rays = 0;
  const lateContact = { shotDistance: () => ++rays >= 30 ? null : 5 };
  const nearbyAllies = Array.from({ length: 40 }, () => origin);
  budgeted.update(lateContact, [enemyMember], [], 100, undefined, nearbyAllies);
  assert.ok(rays <= 24 && !budgeted.visibleSquads.has(7), 'A scan respects the hard ray budget');
  for (let frame = 1; frame <= 40 && !budgeted.visibleSquads.has(7); frame++)
    budgeted.update(lateContact, [enemyMember], [], 100 + frame, undefined, nearbyAllies);
  assert.ok(budgeted.visibleSquads.has(7), 'An unfinished visibility scan resumes on later frames');

  const sound = new RangeSound(() => 1);
  const gains = new Map();
  sound.play = (cue, gain) => gains.set(cue, gain);
  const listener = new PerspectiveCamera();
  listener.position.set(500, 10, 0);
  sound.listen(listener);
  sound.botFoot(origin, false, false);
  sound.shot('akm', origin);
  assert.equal(gains.get('foot'), 0);
  assert.equal(gains.get('rifle'), 0);
  assert.ok(gains.get('report') > 0 && gains.get('report') < .4);

  const classes = () => ({ add() {}, remove() {}, toggle() {} });
  const element = () => ({
    classList: classes(), children: [], style: {}, addEventListener() {}, setAttribute() {}, after() {}, remove() {},
    append(...children) { this.children.push(...children); },
    appendChild(child) { this.append(child); return child; },
    getBoundingClientRect: () => ({ left: 0, right: 800, top: 0, bottom: 600, width: 800, height: 600 }),
  });
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  globalThis.document = { createElement: element, createElementNS: element, pointerLockElement: null,
    exitPointerLock() { this.pointerLockElement = null; } };
  globalThis.window = { devicePixelRatio: 1 };
  try {
    const canvas = element();
    canvas.requestPointerLock = () => { document.pointerLockElement = canvas; };
    const home = new TacticalView(canvas, {}, () => {});
    const arena = { layout: { size: { length: 300, width: 300 } },
      playBounds: { minX: -150, maxX: 150, minZ: -150, maxZ: 150 }, ground: () => 0, roamingCameraFraction: () => 1 };
    home.enter(new Vector3(), 0);
    home.down({ target: canvas, button: 1, preventDefault() {} }, undefined, arena, []);
    home.pointerLockChanged();
    assert.equal(document.pointerLockElement, canvas);
    home.motion({ target: canvas, clientX: 799, clientY: 0, movementX: 800, movementY: -150 });
    const pose = { ...home.pose, position: home.pose.position.clone() };
    assert.notEqual(pose.yaw, 0);
    home.endDrag();
    home.pointerLockChanged();
    home.updateCamera(arena, .1);
    assert.equal(document.pointerLockElement, null);
    assert.equal(home.pose.pitch, pose.pitch);
    assert.equal(home.pose.yaw, pose.yaw);
    assert.deepEqual(home.pose.position.toArray(), pose.position.toArray());

    home.select('squad:1');
    home.select('vehicle:5');
    const expiry = home.recentSelections.get('squad:1');
    assert.deepEqual([...home.debugSelection(expiry - 1)].sort(), ['squad:1', 'vehicle:5']);
    assert.deepEqual([...home.debugSelection(expiry)], ['vehicle:5']);

    const camera = new PerspectiveCamera();
    const loc = { x: 0, y: 0, z: -20 };
    home.updateBadges(camera, [], [], 0, 0, true, true,
      { position: loc, name: 'CLRIX', hp: 100, maxHp: 300, shield: 150, maxShield: 300 });
    const badge = home.badges.get('player:0');
    assert.equal(badge.health.value, 100);
    assert.equal(badge.shield.value, 150);
    assert.equal(badge.button.children.at(-1).children.at(-1), 'CLRIX');
    const local = { position: loc, name: 'CLRIX', hp: 100, maxHp: 300 };
    const xm30 = { kind: 'xm30', authorityId: 5, hp: 950, maxHp: 1000, x: 4, z: -25,
      previous: { x: 4, z: -25 }, ground: () => 0 };
    const enemies = [enemyMember, enemyLeader];
    home.updateBadges(camera, enemies, [xm30], 0, 0, true, true, local, contact.visibleSquads);
    const red = home.badges.get('enemy:squad:7');
    assert.ok(red && !red.health && red.members.length === 8);
    const leaderX = (new Vector3(enemyLeader.x, 2, enemyLeader.z).project(camera).x + 1) * 400;
    const badgeX = Number(red.button.style.transform.match(/^translate\(([\d.]+)px/)[1]);
    assert.ok(Math.abs(badgeX - leaderX) < .01, 'The hidden leader must anchor the plaque');
    assert.equal(home.badges.get('vehicle:5').button.children.at(-1).children.at(-1), 'XM30');
    enemyLeader.health.hp = enemyMember.health.hp = 0;
    home.updateBadges(camera, enemies, [xm30], 0, 0, true, true, local, contact.visibleSquads);
    assert.ok(!home.badges.has('enemy:squad:7'));
    enemyMember.health.hp = 100;
    acquire(30_200);
    assert.ok(!contact.visibleSquads.has(7));
    enemyLeader.health.hp = 100;

    const model = { root: { position: new Vector3() }, update(player) { this.root.position.copy(player.arena.position); } };
    const renderer = { displayRatio: 1, settings: { optics: { akm: 'iron' }, attachments: {} },
      fleet: {}, model, camera, resetTemporalHistory() {} };
    const player = { arena: { position: new Vector3(1, 2, 3), ground: () => 0 } };
    const combat = { armed: true, rifle: { id: 'akm' } };
    Rendering.prototype.updateCamera.call(renderer, player, combat, 1 / 60, 0, 0, home.pose);
    player.arena.position.set(8, 2, -9);
    Rendering.prototype.updateCamera.call(renderer, player, combat, 1 / 60, 0, 0, home.pose);
    assert.deepEqual(model.root.position.toArray(), [8, 2, -9]);
    assert.deepEqual(camera.position.toArray(), home.pose.position.toArray());
    home.pose.position.y = 190;
    Rendering.prototype.updateCamera.call(renderer, player, combat, 1 / 60, 0, 0, home.pose);
    assert.ok(camera.near >= .7, 'An elevated command camera needs road depth precision');
    home.pose.position.y = 1;
    Rendering.prototype.updateCamera.call(renderer, player, combat, 1 / 60, 0, 0, home.pose);
    assert.equal(camera.near, .055, 'Street-level roaming must preserve near geometry');
  } finally { globalThis.document = originalDocument; globalThis.window = originalWindow; }

  const effects = [];
  const world = await BattlefieldAuthority.create('cqb', 'home-regression', loadSettings(), 120, event => effects.push(event), () => {});
  try {
    world.command({ kind: 'clearBots' });
    world.command({ kind: 'tacticalPlayer', active: true });
    const arena = world.arena;
    const obstacle = arena.blocks.find(block => block.height > 1.5 && block.height < 4
      && block.width > 2 && block.width < 8 && block.depth > 2 && block.depth < 8 && block.y < 3);
    assert.ok(obstacle, 'A CQB obstacle should be available');
    const cameraStart = { x: obstacle.x - obstacle.width / 2 - .139, y: obstacle.y, z: obstacle.z };
    assert.equal(arena.roamingCameraFraction(cameraStart, { x: .25, y: 0, z: 0 }), 0);
    assert.ok(arena.roamingCameraFraction(cameraStart, { x: -.25, y: 0, z: 0 }) > .99);

    const candidates = arena.blocks.filter(block => block.height > 1.5 && block.height < 4 && block.y < 3
      && block.width > 2 && block.width < 8 && block.depth > 2 && block.depth < 8);
    const routes = candidates.map(block => ({
      from: { x: block.x - block.width / 2 - .281, y: 0, z: block.z },
      goal: { x: block.x + block.width / 2 + 2, y: 0, z: block.z },
    }));
    const route = routes.find(({ from, goal }) =>
      arena.canOccupy(from.x, .06, from.z) && arena.canOccupy(goal.x, .06, goal.z) && !arena.botSegment(from, goal));
    assert.ok(route);
    arena.place(route.from.x, route.from.y, route.from.z);
    world.command({ kind: 'tacticalMove', unit: { kind: 'player', id: 0 }, point: route.goal, request: 1 });
    assert.deepEqual(effects.at(-1)?.point, route.goal, 'The player order should route around the obstacle');
    assert.ok(structuredClone(world.playerDebugRoute()).route.length > 1);
    for (let i = 0; i < 420; i++) { world.beginBatch(); world.advance(); }
    assert.ok(Math.hypot(arena.position.x - route.goal.x, arena.position.z - route.goal.z) < 1);
  } finally { world.dispose(); }

  const enemy = (x, z) => ({ x, y: 0, z, cqb: { team: 'hostile' }, health: { hp: 100 },
    boxes: [1, 1.6].map(y => ({ bounds: new Box3().setFromCenterAndSize(new Vector3(x, y, z), new Vector3(.3, .4, .3)) })) });
  for (const id of ['m67', 'rpg7']) {
    const controller = new TacticalPlayer();
    const combat = new RangeCombat();
    combat.setLoadout(['akm', null, id, null, null]);
    const target = enemy(id === 'm67' ? 20 : 70, 0);
    combat.targets = [target, enemy(target.x + 2, 1)];
    const player = { arena: { position: new Vector3(), shotDistance(origin, direction, range) {
      if (direction.y >= 0) return null;
      const hit = -origin.y / direction.y;
      return hit >= 0 && hit <= range ? hit : null;
    } }, keys: new Set(), stance: 'standing',
      canFire: true, cover: { attaching: true, attachTactical() {}, exposedTo: () => false }, setAiming() {} };
    const fire = {};
    controller.step(player, combat, fire);
    combat.time = .5;
    controller.step(player, combat, fire);
    assert.equal(combat.rifle.id, id);
    assert.equal(id === 'm67' ? fire.tossGrenade : fire.firePressed, true);
    if (id === 'm67') combat.throwGrenade(player.arena, controller.shotPose().direction);
    else assert.equal(combat.stepPlayerWeapon(1 / 60, true, true), true);
    controller.release(combat);
    assert.equal(combat.rifle.id, 'akm');
  }
  const seededArena = await createArena('random', '5d78fdd8dd11dd5e');
  const stairCombat = new RangeCombat();
  try {
    stairCombat.prepareNavigation(seededArena);
    const actor = new Player(seededArena, loadSettings());
    const controller = new TacticalPlayer();
    const door = building => {
      const e = building.entrance;
      return { x: e.x - e.dx * .95, y: building.y, z: e.z - e.dz * .95 };
    };
    const building = seededArena.layout.architecture.find(entry => entry.access === 'open' && entry.levels === 3);
    const start = door(building);
    const primary = building.cells.find(cell => Math.abs(cell.x - building.entrance.x) <= 5.01
      && Math.abs(cell.z - building.entrance.z) <= 5.01);
    const lower = seededArena.layout.stairs.find(stair => Math.abs(stair.x - primary.x - 2.55) < .01
      && Math.abs(stair.from - primary.z + 3.15) < .01 && Math.abs(stair.base - building.y) < .01);
    assert.ok(lower, 'The chosen building should have an authored stair');
    const roof = { x: lower.x, y: building.y + 9, z: lower.to + .85 };
    seededArena.reset(start);
    assert.ok(controller.order(actor, roof, stairCombat), 'The reported seed must have a roof route');
    const dt = 1 / 60;
    const tick = () => {
      controller.step(actor, stairCombat, {});
      actor.step(dt);
      stairCombat.time += dt;
    };
    const march = (goal, seconds) => {
      let ran = false;
      for (let i = 0; i < seconds / dt; i++) {
        tick();
        ran ||= actor.sprintBlend > .8;
        const { x, y, z } = seededArena.position;
        if (Math.hypot(x - goal.x, y - goal.y, z - goal.z) < .5) return ran;
      }
      assert.fail('Seeded player could not reach ' + JSON.stringify(goal) + ', stopped at ' + JSON.stringify(seededArena.position));
    };
    assert.ok(march(roof, 20), 'Open sections of the route should use a sprint');
    const upperRamp = { x: lower.x, y: lower.base + 2.55, z: lower.from + (lower.to - lower.from) * .85 };
    seededArena.reset(upperRamp);
    assert.ok(controller.order(actor, roof, stairCombat));
    const other = seededArena.layout.architecture.filter(entry => entry.access === 'open' && entry !== building)
      .sort((a, b) => Math.hypot(a.entrance.x - start.x, a.entrance.z - start.z)
        - Math.hypot(b.entrance.x - start.x, b.entrance.z - start.z))[0];
    const replacement = door(other);
    assert.ok(controller.order(actor, replacement, stairCombat), 'A new order should route back down toward a different building');
    march(replacement, 22);
    seededArena.reset(start);
    controller.clearOrder();
    actor.clearInput();
    for (let i = 0; i < 35 / dt && !actor.cover.attached; i++) tick();
    assert.ok(actor.cover.attached, 'The idle HOME player should walk to and physically enter cover');
    assert.ok(Math.hypot(seededArena.position.x - start.x, seededArena.position.y - start.y, seededArena.position.z - start.z) > 1);
  } finally { stairCombat.disposeNavigation(); seededArena.dispose(); }

  const watcher = new TacticalPlayer();
  const watchCombat = new RangeCombat();
  const watchPosition = new Vector3(0, 0, 0);
  const site = { x: 0, y: 0, z: 0, floors: 2, cells: [{ x: 0, z: 0, w: 20, d: 20 }] };
  const fixture = (x, y, holdCover) => ({ x, y: y + .5, z: -4, height: 1, width: 2, depth: .3,
    walkLevel: y, holdCover, coverSlots: [{ nx: 0, nz: 1, offset: 0 }] });
  const watchArena = { position: watchPosition, buildingAt: () => site, canOccupy: () => true,
    botSegment: () => true, surfaceHeight: (_x, _z, top) => top - .4,
    nearbyCover: () => [fixture(-2, 3, 'roof'), fixture(2, 0, 'window')] };
  const watchPlayer = { arena: watchArena, keys: new Set(), stance: 'standing', setAiming() {},
    cover: { detach() {}, attachTactical() {}, exposedTo: () => false } };
  watcher.step(watchPlayer, watchCombat, {});
  const firstPost = watcher.debug(watchPosition).route[0];
  assert.equal(firstPost.y, 3);
  watchPosition.copy(firstPost);
  watchCombat.time = 1;
  watcher.step(watchPlayer, watchCombat, {});
  watchCombat.time = 30;
  watcher.step(watchPlayer, watchCombat, {});
  assert.equal(watcher.debug(watchPosition).route.length, 0, 'The watch timer starts on arrival');
  watchCombat.time = 31;
  watcher.step(watchPlayer, watchCombat, {});
  assert.equal(watcher.debug(watchPosition).route[0]?.y, 0, 'A silent rooftop post rotates to another viable opening');

  const manual = new TacticalPlayer();
  const manualCombat = new RangeCombat();
  const manualGoal = { x: 50, y: 3, z: 25 };
  let blocked = false;
  assert.ok(manual.order(watchPlayer, manualGoal, manualCombat, () => { blocked = true; }));
  for (let second = 0; second < 20; second++) {
    manualCombat.time = second;
    manual.step(watchPlayer, manualCombat, {});
    const route = manual.debug(watchPosition).route;
    assert.ok(!route.length || route.at(-1).x === manualGoal.x, 'An explicit order must never resume the previous autonomous route');
  }
  assert.ok(blocked, 'Persistent physical blockage should report failure');
  assert.ok(manual.order(watchPlayer, { x: 40, y: 0, z: 20 }, manualCombat), 'New orders must replace a blocked command');

  const namedCombat = new RangeCombat();
  namedCombat.playerName = 'CLRIX';
  namedCombat.logKill(hostile(99, 0, true), 'friendly', undefined, 'akm');
  namedCombat.logKill(hostile(100, 0, true), 'friendly', undefined, 'm67', 'Guest');
  assert.deepEqual(namedCombat.killFeed.map(entry => entry.killer), ['Guest', 'CLRIX']);
  const { spreadBotShot } = await vite.ssrLoadModule('/src/bot-shot.ts');
  const random = Math.random;
  Math.random = () => .25;
  try {
    const origin = new Vector3();
    const forward = new Vector3(0, 0, -1);
    namedCombat.shotDirection = (_arena, _origin, direction) => direction.clone();
    namedCombat.notifyBotSound = () => {};
    const expected = spreadBotShot(forward.clone(), namedCombat.rifle.spread, false, false, false);
    namedCombat.environmentTime = 150;
    assert.deepEqual(namedCombat.shootAsBot({ shotDistance: () => null }, origin, forward, origin, false).toArray(), expected.toArray());
    assert.ok(namedCombat.rifle.recoil > 0, 'The shared BOT kick must apply immediately');
  } finally { Math.random = random; }
  console.log('HOME regressions passed: local model, obstacle routing and serializable route, camera lock and collision recovery, selection, badges, and explosive orders.');
} finally { await vite.close(); }

