import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({ optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, watch: null } });
try {
  const { CqbNavigation, CqbRouteQueue } = await vite.ssrLoadModule('/src/cqb-navigation.ts');
  const point = (x, z) => ({ x, y: 0, z });
  const road = ({ x, z }) => Math.abs(z) <= 1.5 || (x < -30 || x > 30) && z >= 0 && z <= 26 || Math.abs(z - 25) <= 1.5;
  const roadArena = {
    map: 'random', layout: { size: { length: 110, width: 70 } },
    botGround: () => 0, canOccupy: (x, _y, z) => road(point(x, z)),
    botSegment: (a, b) => Array.from({ length: 6 }, (_, i) => i / 5)
      .every(t => road(point(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t))),
  };
  const streets = new CqbNavigation(roadArena);
  const drive = iterator => {
    let step = iterator.next();
    while (!step.done) step = iterator.next();
    return step.value;
  };
  const start = point(-42, 0), end = point(42, 0);
  streets.trackSquadLane('friendly:1', start, [end]);
  const parallel = drive(streets.searchObjective(start, end, end, undefined, 'friendly:2'));
  assert.ok(parallel.some(p => Math.abs(p.x) < 10 && p.z >= 20), 'A second squad reused the reserved road despite a parallel option');
  assert.ok(parallel.every((p, i) => roadArena.botSegment(i ? parallel[i - 1] : start, p)),
    'A simplified path cut through the blocked area between roads');
  streets.pruneSquadLanes(new Map());
  const clearRoad = drive(streets.searchObjective(start, end, end, undefined, 'friendly:2'));
  assert.ok(clearRoad.every(p => Math.abs(p.z) <= 1.5), 'Releasing the first squad did not reopen the shorter road');
  assert.ok(clearRoad.length * 4 < (end.x - start.x), 'The open straight route retained its grid-sized steps');
  streets.dispose();
  const actor = (squadId, team = 'friendly') => ({ squadId, team });
  let time = 0;
  const queue = new CqbRouteQueue(.8, () => time);
  queue.recording = true;
  const squad = Array.from({ length: 9 }, () => actor(1));
  const other = actor(2, 'hostile');
  queue.beginFrame();
  for (const bot of [...squad, other]) assert.equal(queue.take(bot), false);
  queue.beginFrame();
  assert.equal(queue.take(other), false);
  for (const bot of squad.slice(0, 8)) assert.ok(queue.take(bot));
  assert.equal(queue.take(squad[8]), false);
  queue.tacticalWork(squad[0], deadline => { time = deadline + .2; });
  assert.equal(queue.tacticalWork(squad[1], () => assert.fail('Budget reused within the display frame')), undefined);
  assert.equal(queue.snapshot().overruns, 1);
  queue.beginFrame();
  assert.ok(queue.take(other), 'The second squad should get its turn');
  assert.equal(queue.take(squad[8]), false);

  const urgent = actor(3);
  const followingUrgent = actor(4);
  queue.take(urgent, 'grenade');
  queue.take(followingUrgent, 'retreat');
  queue.beginFrame();
  assert.ok(queue.take(urgent, 'grenade'));
  assert.equal(queue.take(followingUrgent, 'retreat'), false);
  assert.ok(queue.allowance(urgent, 'grenade') <= .4);
  assert.ok(queue.take(squad[8]), 'Urgent work should leave the other squad eligible');
  queue.tacticalWork(squad[8], deadline => { time = deadline; });
  let urgentRan = false;
  queue.tacticalWork(urgent, () => { urgentRan = true; });
  assert.ok(urgentRan, 'Ordinary work cannot consume the reserved urgent budget');

  const routes = new CqbRouteQueue(.8);
  routes.recording = true;
  let revision = 1;
  const arena = {
    map: 'push', layout: { size: { length: 200, width: 100 } },
    navigationRevision: () => revision, botSegment: () => true,
  };
  const navigation = new CqbNavigation(arena, true, routes);
  const origin = { x: 0, y: 0, z: 0 };
  const goal = { x: 8, y: 0, z: 0 };
  const leader = { ...origin, cqb: actor(1), health: { hp: 100 } };
  const member = { ...origin, cqb: actor(1), health: { hp: 100 } };
  let searches = 0;
  navigation.searchObjective = function* (_start, target) {
    searches++;
    yield;
    return [target];
  };
  navigation.setObjective(goal);
  routes.beginFrame();
  assert.equal(navigation.objectivePath(leader, leader, goal, undefined, 'friendly:1'), undefined);
  assert.equal(navigation.objectivePath(member, member, goal, undefined, 'friendly:1'), undefined);
  assert.equal(routes.snapshot().merged, 1);
  for (let i = 0; i < 10 && routes.isWaiting(leader.cqb); i++) {
    routes.beginFrame();
    navigation.workObjectives();
  }
  assert.deepEqual(navigation.objectivePath(member, member, goal, undefined, 'friendly:1'), [goal]);
  assert.equal(searches, 1);
  assert.equal(routes.snapshot().cacheHits, 1);
  const nextGoal = { ...goal, x: 12 };
  navigation.objectivePath(leader, leader, nextGoal, undefined, 'friendly:2');
  revision++;
  navigation.setObjective(goal);
  assert.ok(!routes.isWaiting(leader.cqb), 'Map revision invalidates in-flight objectives');
  assert.equal(navigation.objectivePath(member, member, goal, undefined, 'friendly:1'), undefined);
  navigation.objectivePath(member, member, nextGoal, undefined, 'friendly:1');
  assert.ok(routes.snapshot().cancelled >= 2, 'A replacement target cancels the older request');

  navigation.setObjective(nextGoal);
  const orderTag = 'rejoin:command-regression';
  assert.equal(navigation.objectivePath(leader, leader, goal, undefined, orderTag, goal, undefined, 'command'), undefined);
  routes.cancel(leader.cqb, 'objective');
  routes.beginFrame();
  navigation.workQueuedRoutes();
  assert.deepEqual(navigation.objectivePath(leader, leader, goal, undefined, orderTag, goal, undefined, 'command'), []);
  assert.equal(navigation.objectivePath(leader, leader, goal, undefined, orderTag, goal, undefined, 'command'), undefined);
  for (let frame = 0; frame < 10 && routes.isWaiting(leader.cqb); frame++) {
    routes.beginFrame();
    navigation.workQueuedRoutes();
  }
  assert.deepEqual(navigation.objectivePath(leader, leader, goal, undefined, orderTag, goal, undefined, 'command'), [goal]);
  assert.ok(!routes.isWaiting(leader.cqb), 'A replacement command must release its route ticket');

  const advance = navigation.advance.bind(navigation);
  let slices = 0;
  navigation.advance = (search, deadline) => {
    if (++slices === 1) {
      assert.equal(search.next().done, false);
      return undefined;
    }
    return advance(search, deadline);
  };
  navigation.tacticalSearch = function* (_start, target) { yield; return [target]; };
  routes.request(member.cqb, 'tactical', 'ordinary');
  routes.beginFrame();
  assert.ok(routes.take(member.cqb));
  assert.deepEqual(navigation.tacticalPath(member, member, goal, undefined, 100), []);
  assert.ok(navigation.detourPending(member));
  routes.beginFrame();
  navigation.workQueuedRoutes();
  assert.ok(!navigation.detourPending(member));
  assert.equal(slices, 2, 'The original search should resume without starting over');
  assert.deepEqual(navigation.tacticalPath(member, member, goal, undefined, 100), [goal]);

  navigation.setObjective(goal);
  const group = 'friendly:1:exposure';
  assert.equal(navigation.objectivePath(leader, leader, goal, undefined, group), undefined);
  navigation.refreshVehicleExposure('friendly');
  assert.ok(routes.isWaiting(leader.cqb), 'Vehicle movement must not cancel the active march request');
  for (let i = 0; i < 10 && routes.isWaiting(leader.cqb); i++) {
    routes.beginFrame();
    navigation.workObjectives();
  }
  assert.deepEqual(navigation.objectivePath(leader, leader, goal, undefined, group), [goal]);
  assert.equal(navigation.objectivePath(member, member, goal, undefined, group), undefined,
    'A route with outdated vehicle exposure must not be reused from the cache');
  console.log('Navigation budget, squad fairness, priority cap, sharing, continuation and route invalidation passed');
} finally {
  await vite.close();
}
