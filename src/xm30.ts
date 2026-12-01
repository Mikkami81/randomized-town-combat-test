import { MathUtils, Vector3 } from 'three';
import type { Arena } from './arena';
import type { RangeCombat } from './combat';
import type { CityCheckpoint, CitySite } from './cqb';
import type { NavPoint } from './cqb-navigation';
import { recoilDelay, recoilOnset, vehicleWeapons, weapons, xm913Drop, type VehicleWeapon } from './config';
import type { Transport } from './transport';
import { shortenRoute } from './route-shortcuts';
import { roadPoint, cityRoadWidths } from './roads';
import { roadLookupFor } from './road-index';

const stepSize = 3;
const buffer = 100;
const rotationRate = Math.PI / 3;
const gunIds = ['xm913', 'm2qcb'] as const;
const angle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const distance = (a: Pick<NavPoint, 'x' | 'z'>, b: Pick<NavPoint, 'x' | 'z'>) => Math.hypot(a.x - b.x, a.z - b.z);
const heading = (from: Pick<NavPoint, 'x' | 'z'>, to: Pick<NavPoint, 'x' | 'z'>) => Math.atan2(from.x - to.x, from.z - to.z);
const driveOffsets = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

export function vehicleGunOrigin(vehicle: Transport, index: number, out: Vector3) {
  return out.set(vehicle.x, vehicle.ground(vehicle.x, vehicle.z) + (index ? 3.12 : 2.6), vehicle.z);
}

export type VehicleDebugRoute = { id: number; position: NavPoint; route: NavPoint[]; targets: { from: NavPoint; to: NavPoint }[] };

export class Xm30Crew {
  private patrolPoint?: NavPoint;
  guardPoint?: CityCheckpoint;
  moveOrder?: { point: NavPoint; report?: (accepted: boolean, point?: NavPoint) => void;
    updateDestination?: (point: NavPoint) => void; reportedDestination?: NavPoint; stationedAt?: number; destination?: NavPoint };

  orderMove(point: NavPoint, report: (accepted: boolean, point?: NavPoint) => void, updateDestination?: (point: NavPoint) => void) {
    if (this.vehicle.destroyed) return false;
    this.moveOrder?.report?.(false);
    this.routeJob = undefined;
    this.moveOrder = { point, report: this.vehicle.occupied ? undefined : report, updateDestination,
      reportedDestination: this.vehicle.occupied ? point : undefined };
    if (this.vehicle.occupied) report(true, point);
    this.withdrawTo = undefined;
    this.goal = undefined;
    return true;
  }

  private reportDestination(destination?: NavPoint) {
    const order = this.moveOrder;
    if (!order) return;
    if (order.report) {
      order.report(Boolean(destination), destination);
      order.report = undefined;
    } else if (destination && (!order.reportedDestination || distance(destination, order.reportedDestination) > .8)) {
      order.updateDestination?.(destination);
    } else return;
    order.reportedDestination = destination;
  }
  withdrawTo?: NavPoint;
  get lastEngagement() { return Math.max(...this.lastContact); }
  path: NavPoint[] = [];
  readonly targets: (Vector3 | undefined)[] = [undefined, undefined];
  private planAt = 0;
  private observeAt = 0;
  private goal?: NavPoint;
  private handoff = false;
  private readonly previousStations: NavPoint[] = [];
  private drivingProgress?: NavPoint & { since: number };
  private previewObstacleAt = 0;
  private obstacleSpeed = Infinity;
  private routeJob?: Generator<void, NavPoint[]>;
  private readonly blockedNodes = new Map<string, number>();
  private readonly muzzle = new Vector3();
  private readonly aim = new Vector3();
  private readonly look = new Vector3();
  private readonly lastContact = [-Infinity, -Infinity];
  private readonly supportOrigin = new Vector3();
  private readonly supportRay = new Vector3();

  constructor(readonly vehicle: Transport, private readonly arena: Arena) {}

  debugRoute(combat: RangeCombat): VehicleDebugRoute {
    const clean = ({ x, y, z }: NavPoint): NavPoint => ({ x, y, z });
    const { x, z } = this.vehicle;
    const escape = combat.rocketVehicleDestination(this.vehicle);
    return { id: this.vehicle.authorityId, position: { x, y: this.vehicle.ground(x, z), z }, route: (escape ? [escape] : this.path).map(clean),
      targets: this.targets.flatMap((target, index) => target ? [
        { from: clean(vehicleGunOrigin(this.vehicle, index, new Vector3())), to: clean(target) },
      ] : []) };
  }

  private escortUpdateAt = 0;
  private escortGoal?: NavPoint;
  infantryEscort = false;

  private infantryRoads() {
    this.escortRoads ??= this.arena.layout.roads.filter(road => Math.min(road.w, road.d) >= cityRoadWidths.side - .1);
    return roadLookupFor(this.escortRoads);
  }
  private escortRoads?: Arena['layout']['roads'];

  private escortInfantry(combat: RangeCombat) {
    if (combat.time < this.escortUpdateAt) return this.escortGoal;
    this.escortUpdateAt = combat.time + 1.25;
    this.infantryRoads();
    const squads = [...combat.squadFirst.squads.values()].filter(squad => squad.team === 'friendly' && squad.leader.health.hp > 0);
    squads.sort((a, b) => distance(this.vehicle, a.leader) - distance(this.vehicle, b.leader));
    for (const { leader, command } of squads) {
      const objective = command?.point ?? combat.checkpoint?.point;
      const yaw = objective && distance(leader, objective) > 4 ? heading(leader, objective) : leader.yaw;
      const forwardX = -Math.sin(yaw), forwardZ = -Math.cos(yaw);
      let best: NavPoint | undefined;
      let rank = Infinity;
      for (const road of this.escortRoads!) {
        if (distance(road, leader) > road.w / 2 + 53) continue;
        const c = Math.cos(road.angle ?? 0), s = Math.sin(road.angle ?? 0);
        const center = (leader.x - 14 * forwardX - road.x) * c - (leader.z - 14 * forwardZ - road.z) * s;
        for (const delta of [0, -10, 10, -22, 22]) {
          const p = roadPoint(road, MathUtils.clamp(center + delta, -road.w / 2 + 1, road.w / 2 - 1));
          const gap = distance(p, leader);
          const along = (p.x - leader.x) * forwardX + (p.z - leader.z) * forwardZ;
          if (gap > (along < 0 ? 30 : 50) || gap < 8) continue;
          const score = Math.abs(along + 14) + gap * .4 + distance(p, this.vehicle) * .15;
          if (score >= rank || !this.hullFits(p.x, p.z, (road.angle ?? 0) - Math.PI / 2)) continue;
          best = { ...p, y: this.vehicle.ground(p.x, p.z) };
          rank = score;
        }
      }
      if (best) {
        const previous = this.escortGoal;
        const previousAlong = previous && (previous.x - leader.x) * forwardX + (previous.z - leader.z) * forwardZ;
        if (!previous || distance(previous, best) > 7
          || distance(previous, leader) > ((previousAlong ?? 0) < 0 ? 30 : 50)) this.escortGoal = best;
        return this.escortGoal;
      }
    }
    this.escortGoal = undefined;
    return undefined;
  }

  private offRoadCost(x: number, z: number) {
    if (this.arena.layout.roads?.length === 0 || this.arena.isRoadAt(x, z, .45, true)) return 0;
    return this.arena.isRoadAt(x, z, .45) ? .3 : .7;
  }

  private hullFits(x: number, z: number, yaw: number) {
    const vehicle = this.vehicle;
    return this.arena.canPlaceVehicle(x, z, yaw, vehicle.kind, vehicle.collider.handle, true);
  }

  private driveSegment(from: NavPoint, to: NavPoint) {
    const yaw = heading(from, to);
    const samples = Math.max(1, Math.ceil(distance(from, to) / 2));
    let { x, z } = from;
    for (let step = 1; step <= samples; step++) {
      const nextX = MathUtils.lerp(from.x, to.x, step / samples);
      const nextZ = MathUtils.lerp(from.z, to.z, step / samples);
      if (!this.vehicle.collider.clear(x, z, yaw, nextX - x, nextZ - z)) return false;
      x = nextX; z = nextZ;
    }
    return true;
  }

  private separation(x: number, z: number, contacts: readonly NavPoint[]) {
    let nearest = Infinity;
    for (const contact of contacts) {
      nearest = Math.min(nearest, (contact.x - x) ** 2 + (contact.z - z) ** 2);
    }
    return Math.sqrt(nearest);
  }

  private supportTargets(reports: readonly Vector3[], point: CitySite) {
    const targets: (NavPoint & { weight: number })[] = [];
    for (const report of [...reports].sort((a, b) => distance(a, point) - distance(b, point))) {
      if (distance(report, point) > 100 || targets.some(target => distance(target, report) < 5)) continue;
      targets.push({ x: report.x, y: report.y, z: report.z, weight: 3 });
      if (targets.length >= 3) break;
    }
    const cell = point.cells[0];
    if (cell) {
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const x = cell.x + dx * (cell.w / 2 + 4), z = cell.z + dz * (cell.d / 2 + 4);
        targets.push({ x, y: this.vehicle.ground(x, z) + 1.25, z, weight: 1 });
      }
    }
    return targets;
  }

  private supportScore(station: NavPoint, targets: ReturnType<Xm30Crew['supportTargets']>) {
    let score = 0;
    for (const target of targets) {
      for (const height of [2.6, 3.12]) {
        const origin = this.supportOrigin.set(station.x, station.y + height, station.z);
        const ray = this.supportRay.set(target.x - origin.x, target.y - origin.y, target.z - origin.z);
        const span = ray.length();
        if (span <= .1 || span > 520 || Math.abs(ray.y / span) > Math.sin(.6)) continue;
        if (this.arena.shotDistance(origin, ray.divideScalar(span), span, this.vehicle.collider.handle) !== null) continue;
        score += target.weight;
        break;
      }
    }
    return score;
  }

  private knownContacts(combat: RangeCombat) {
    const contacts = combat.teamReports('friendly').map(report => report.point);
    for (const target of this.targets) if (target) contacts.push(target);
    const origin = vehicleGunOrigin(this.vehicle, 1, this.supportOrigin);
    for (const bot of combat.targets) {
      if (bot.health.hp <= 0 || bot.cqb.team !== 'hostile' || distance(bot, origin) > 145) continue;
      const center = bot.boxes[0].bounds.getCenter(this.aim);
      if (contacts.some(contact => distance(contact, center) < 4)) continue;
      const ray = this.supportRay.subVectors(center, origin);
      const span = ray.length();
      if (span > .1 && this.arena.shotDistance(origin, ray.divideScalar(span), span, this.vehicle.collider.handle) === null) {
        contacts.push(center.clone());
      }
    }
    return contacts;
  }

  private *route(combat: RangeCombat, goal: NavPoint, targets: ReturnType<Xm30Crew['supportTargets']>,
    contacts: readonly NavPoint[], withdrawing: boolean, ordered = false): Generator<void, NavPoint[]> {
    const vehicle = this.vehicle;
    const infantryRoad = this.infantryEscort && !ordered && !withdrawing ? this.infantryRoads() : undefined;
    const exact = ordered || Boolean(infantryRoad);
    const onRouteRoad = (from: NavPoint, to: NavPoint) => {
      if (!infantryRoad) return true;
      const samples = Math.max(1, Math.ceil(distance(from, to) / 1.5));
      for (let i = 1; i <= samples; i++) {
        if (!infantryRoad(MathUtils.lerp(from.x, to.x, i / samples), MathUtils.lerp(from.z, to.z, i / samples))) return false;
      }
      return true;
    };
    const gridKey = (x: number, z: number) => `${x}:${z}`;
    const lowCoverCost = (from: NavPoint, x: number, z: number) => {
      const mx = (from.x + x) * .5, mz = (from.z + z) * .5;
      for (const block of this.arena.nearbyCover(mx, mz, 4)) {
        if (block.height >= 1.25 || Math.abs(block.y - vehicle.ground(mx, mz)) > 1.6) continue;
        if (Math.abs(block.x - mx) < block.width * .5 + 2.25
          && Math.abs(block.z - mz) < block.depth * .5 + 2.25) return 9;
      }
      return 0;
    };
    const admissible = (x: number, z: number) => (this.blockedNodes.get(gridKey(x, z)) ?? 0) <= combat.time;
    type Node = NavPoint & { parent?: Node; cost: number; priority: number; safe: number };
    const start: Node = { x: vehicle.x, z: vehicle.z, y: vehicle.ground(vehicle.x, vehicle.z),
      cost: 0, priority: distance(vehicle, goal), safe: this.separation(vehicle.x, vehicle.z, contacts) };
    const open = new Map<string, Node>();
    const visited = new Set<string>();
    const parking = new Map<string, Node>();
    let nearest = start;
    const danger = (safe: number) => Math.max(0, buffer - safe);
    const escort = Boolean(combat.pushRound && !this.guardPoint && !withdrawing);
    const ringCost = (n: NavPoint) => Math.abs(distance(n, goal) - (exact ? 0 : withdrawing ? 25 : escort ? 18 : 55));
    const recentCost = (n: NavPoint) => this.previousStations.some(previous => distance(n, previous) < 22) ? 70 : 0;
    const rank = (n: Node) => withdrawing ? ringCost(n) * 3
      : ringCost(n) * (escort ? 3 : 1) + danger(n.safe) * (escort ? .65 : 2.25) + recentCost(n);
    const offer = (from: Node, x: number, z: number) => {
      const key = gridKey(x, z);
      if (visited.has(key) || !admissible(x, z)) return;
      if (withdrawing && distance({ x, z }, goal) < 22 && distance({ x, z }, goal) <= distance(from, goal)) return;
      const safe = this.separation(x, z, contacts);
      const yaw = heading(from, { x, z });
      const previousYaw = from.parent ? heading(from.parent, from) : vehicle.yaw;
      const turn = Math.abs(angle(yaw - previousYaw));
      const cost = from.cost + Math.hypot(x - from.x, z - from.z) * (1 + danger(safe) / buffer + this.offRoadCost(x, z))
        + lowCoverCost(from, x, z) + turn * 2;
      if ((open.get(key)?.cost ?? Infinity) <= cost) return;
      const to = { x, z, y: vehicle.ground(x, z) };
      if (infantryRoad && (!infantryRoad(x, z) || from !== start && !onRouteRoad(from, to))) return;
      if (!this.hullFits(x, z, yaw) || !this.driveSegment(from, to)) return;
      open.set(key, { ...to, parent: from, cost,
        priority: cost + ringCost({ x, z, y: 0 }) * (ordered ? 1.6 : .8) + danger(safe) * .5, safe });
    };
    const finish = function* (crew: Xm30Crew, node: Node) {
      const path: Node[] = [];
      for (let step = node; step.parent; step = step.parent) path.push(step);
      path.reverse();
      const costOfLeg = (a: NavPoint, b: NavPoint) => {
        const span = distance(a, b);
        const samples = Math.max(1, Math.ceil(span / stepSize));
        let result = 0;
        for (let i = 1; i <= samples; i++) {
          const start = { x: MathUtils.lerp(a.x, b.x, (i - 1) / samples), z: MathUtils.lerp(a.z, b.z, (i - 1) / samples), y: a.y };
          const x = MathUtils.lerp(a.x, b.x, i / samples), z = MathUtils.lerp(a.z, b.z, i / samples);
          result += span / samples * (1 + danger(crew.separation(x, z, contacts)) / buffer + crew.offRoadCost(x, z)) + lowCoverCost(start, x, z);
        }
        return result;
      };
      // The first leg may enter the roadway from a spawn or a player handoff.
      if (path.length < 3) return path;
      const compact = yield* shortenRoute(path[0], path.slice(1), (from, to, replaced) => {
        if (!onRouteRoad(from, to) || !crew.driveSegment(from, to)) return false;
        const original = replaced.reduce((sum, point, i) => sum + costOfLeg(i ? replaced[i - 1] : from, point), 0);
        if (costOfLeg(from, to) > original + .1) return false;
        return true;
      }, 6);
      return [path[0], ...compact];
    };
    if (infantryRoad && onRouteRoad(start, goal) && this.hullFits(goal.x, goal.z, heading(start, goal)) && this.driveSegment(start, goal)) return [goal];
    const startX = Math.round(vehicle.x / stepSize) * stepSize, startZ = Math.round(vehicle.z / stepSize) * stepSize;
    for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) {
      if (z === -2) yield;
      const px = startX + x * stepSize, pz = startZ + z * stepSize;
      offer(start, px, pz);
    }
    for (let count = 0; open.size && count < (exact ? 2600 : 1200); count++) {
      yield;
      let node: Node | undefined;
      for (const candidate of open.values()) if (!node || candidate.priority < node.priority) node = candidate;
      if (!node) break;
      const key = gridKey(node.x, node.z);
      visited.add(key);
      open.delete(key);
      if (exact) {
        if (distance(node, goal) < distance(nearest, goal)) nearest = node;
        if (distance(node, goal) <= 8) {
          const yaw = heading(node, goal);
          if (onRouteRoad(node, goal) && this.hullFits(goal.x, goal.z, yaw) && this.driveSegment(node, goal)) {
            const path = yield* finish(this, node);
            return [...path, goal];
          }
        }
      }
      if (distance(node, start) >= 9) {
        if (withdrawing && ringCost(node) <= 1.5) {
          return yield* finish(this, node);
        }
        const sector = gridKey(Math.floor(node.x / 12), Math.floor(node.z / 12));
        if (!parking.has(sector) || rank(node) < rank(parking.get(sector)!)) parking.set(sector, node);
      }
      for (const [x, z] of driveOffsets) offer(node, node.x + x * stepSize, node.z + z * stepSize);
    }
    if (infantryRoad) return yield* finish(this, nearest);
    if (ordered) {
      const path = yield* finish(this, nearest);
      const span = distance(nearest, goal);
      const yaw = heading(nearest, goal);
      // Refine the last reachable grid point toward the click with the full hull.
      for (let reach = Math.min(span, stepSize * 1.5); reach > .4; reach -= .45) {
        yield;
        const x = MathUtils.lerp(nearest.x, goal.x, reach / span);
        const z = MathUtils.lerp(nearest.z, goal.z, reach / span);
        const candidate = { x, y: vehicle.ground(x, z), z };
        if (this.hullFits(x, z, yaw) && this.driveSegment(nearest, candidate)) return [...path, candidate];
      }
      return path.length ? path : [start];
    }
    let supportRank = -Infinity;
    let station: Node | undefined;
    const candidates = [...parking.values()].sort((a, b) => rank(a) - rank(b)).slice(0, 24);
    for (const node of candidates) {
      yield;
      const score = withdrawing ? 0 : this.supportScore(node, targets);
      const merit = score * 8 - rank(node) - node.cost * .08;
      if (merit > supportRank) {
        station = node;
        supportRank = merit;
      }
    }
    if (!station) return [];
    return yield* finish(this, station);
  }

  private workRoute(now: number) {
    const job = this.routeJob;
    if (!job) return;
    const deadline = performance.now() + 1.8;
    do {
      const result = job.next();
      if (!result.done) continue;
      this.path = result.value;
      if (this.moveOrder) {
        this.moveOrder.destination = result.value.at(-1);
        this.reportDestination(this.moveOrder.destination);
        if (!result.value.length) this.moveOrder = undefined;
      }
      this.previewObstacleAt = 0;
      this.routeJob = undefined;
      this.planAt = now + 2;
      return;
    } while (performance.now() < deadline);
  }

  private previewDrive() {
    const vehicle = this.vehicle;
    const brake = vehicle.brakingRate * .6;
    const lookAhead = 5 + Math.abs(vehicle.speed) * .8;
    const obstacleHorizon = Math.max(lookAhead, vehicle.speed ** 2 / (2 * brake) + Math.abs(vehicle.speed) * .12 + 4);
    const brakingHorizon = lookAhead + vehicle.maxSpeed ** 2 / (2 * brake);
    let speed = vehicle.maxSpeed;
    let span = 0;
    let previous: Pick<NavPoint, 'x' | 'z'> = vehicle;
    const firstYaw = heading(vehicle, this.path[0]);
    let aim = this.path[0];
    let obstacleAim = aim;
    let onStraight = true;
    for (const [index, point] of this.path.entries()) {
      const length = distance(previous, point);
      const next = this.path[index + 1];
      const legYaw = heading(previous, point);
      onStraight &&= Math.abs(angle(legYaw - firstYaw)) < .11;
      if (onStraight && span < obstacleHorizon) {
        const sample = (horizon: number) => {
          const t = Math.min(1, (horizon - span) / Math.max(.01, length));
          return { x: MathUtils.lerp(previous.x, point.x, t), y: point.y, z: MathUtils.lerp(previous.z, point.z, t) };
        };
        obstacleAim = sample(obstacleHorizon);
        if (span < lookAhead) aim = sample(lookAhead);
      }
      span += length;
      if (!next) {
        speed = Math.min(speed, Math.sqrt(2 * brake * Math.max(0, span - .75)));
        break;
      }
      const bend = Math.abs(angle(heading(point, next) - legYaw));
      const cornerSpeed = bend > .55 ? 0 : vehicle.maxSpeed * (1 - bend * 1.15);
      if (bend > .11) speed = Math.min(speed, Math.sqrt(cornerSpeed ** 2 + 2 * brake * Math.max(0, span - .3)));
      if (span >= brakingHorizon) break;
      previous = point;
    }
    return { aim, obstacleAim, speed };
  }

  private previewObstacles(aim: NavPoint, now: number) {
    if (now < this.previewObstacleAt) return this.obstacleSpeed;
    const vehicle = this.vehicle;
    this.previewObstacleAt = now + .12;
    const span = distance(vehicle, aim);
    const yaw = heading(vehicle, aim);
    this.obstacleSpeed = Infinity;
    let checked = Math.min(span, 2);
    for (; checked <= span + .01; checked = Math.min(span, checked + 4)) {
      if (!vehicle.collider.clear(vehicle.x, vehicle.z, yaw,
        (aim.x - vehicle.x) * checked / Math.max(.01, span), (aim.z - vehicle.z) * checked / Math.max(.01, span))) {
        this.obstacleSpeed = Math.sqrt(2 * vehicle.brakingRate * .6 * Math.max(0, checked - 5));
        break;
      }
      if (checked >= span) break;
    }
    return this.obstacleSpeed;
  }

  stepDriver(combat: RangeCombat, dt: number) {
    const vehicle = this.vehicle;
    if (vehicle.manuallyDriven) {
      this.handoff = true;
      this.path = [];
      this.routeJob = undefined;
      this.drivingProgress = undefined;
      return;
    }
    const round = combat.checkpoint;
    const rushing = this.moveOrder && this.moveOrder.stationedAt === undefined;
    if (!rushing && combat.evadeGrenadeVehicle(vehicle, dt)) {
      if (this.moveOrder) this.moveOrder = undefined;
      this.drivingProgress = undefined;
      return;
    }
    if (!rushing && combat.evadeRocketVehicle(this.arena, vehicle, dt)) {
      if (this.moveOrder) this.moveOrder = undefined;
      this.path = [];
      this.routeJob = undefined;
      this.drivingProgress = undefined;
      this.previewObstacleAt = 0;
      this.planAt = combat.time;
      return;
    }
    const position = this.arena.position;
    if (this.moveOrder?.stationedAt !== undefined) {
      if (combat.time - Math.max(this.moveOrder.stationedAt, this.lastEngagement) < 60) {
        vehicle.drive(false, false, 0, dt, 0);
        return;
      }
      this.moveOrder = undefined;
    }
    const push = combat.pushRound;
    let point = this.moveOrder?.point ?? this.withdrawTo ?? this.guardPoint
      ?? (this.infantryEscort ? this.escortInfantry(combat) : push ? (push.stageSecured ? push.nextPoint ?? push.point : push.point) : round?.securedPoint ?? round?.points[0]);
    if (!point && this.infantryEscort) {
      this.path = [];
      this.routeJob = undefined;
      vehicle.drive(false, false, 0, dt, 0);
      return;
    }
    if (!point) {
      if (!this.patrolPoint || distance(vehicle, this.patrolPoint) < 9) {
        let rank = Infinity;
        for (const road of this.arena.layout.roads) {
          if (!road.main) continue;
          for (const t of [-.36, -.2, 0, .2, .36]) {
            const target = roadPoint(road, road.w * t);
            const span = distance(vehicle, target);
            const score = Math.abs(span - 65);
            if (span < 22 || score >= rank
              || !this.arena.canPlaceVehicle(target.x, target.z, heading(vehicle, target), vehicle.kind, vehicle.collider.handle)) continue;
            rank = score;
            this.patrolPoint = { ...target, y: vehicle.ground(target.x, target.z) };
          }
        }
      }
      point = this.patrolPoint;
    }
    if (!point) return;
    const goal = point;
    if (this.infantryEscort && !this.moveOrder && !this.withdrawTo && distance(vehicle, goal) < 4) {
      this.path = [];
      this.routeJob = undefined;
      vehicle.drive(false, false, 0, dt, 0);
      return;
    }
    if (this.moveOrder && distance(vehicle, this.moveOrder.destination ?? goal) < 1.45) {
      this.reportDestination(this.moveOrder.destination ?? goal);
      this.moveOrder.stationedAt = combat.time;
      this.path = [];
      this.routeJob = undefined;
      vehicle.drive(false, false, 0, dt, 0);
      return;
    }
    if (this.handoff || !this.goal || distance(this.goal, goal) > 1) {
      this.goal = goal;
      this.handoff = false;
      this.path = [];
      this.routeJob = undefined;
      this.planAt = 0;
      this.previousStations.length = 0;
      this.drivingProgress = undefined;
    }
    const front = this.guardPoint ?? (push?.stageSecured ? push.nextPoint ?? push.point : round?.point) ?? round?.points[0];
    const gapToPlayer = distance(vehicle, position);
    if (this.withdrawTo && distance(vehicle, goal) <= 24) {
      this.path = [];
      this.routeJob = undefined;
      this.drivingProgress = undefined;
      vehicle.drive(false, false, 0, dt, 0);
      return;
    }
    if (!this.path.length && !this.routeJob && combat.time >= this.planAt) {
      const approach = Boolean(this.withdrawTo);
      const contacts = approach || this.moveOrder ? [] : this.knownContacts(combat);
      this.routeJob = this.route(combat, goal, approach || !front || this.moveOrder ? [] : this.supportTargets(contacts, front),
        contacts, approach && !this.moveOrder, Boolean(this.moveOrder));
    }
    this.workRoute(combat.time);
    const hadRoute = this.path.length > 0;
    while (this.path[0]) {
      const [waypoint, following] = this.path;
      const corner = following && Math.abs(angle(heading(waypoint, following) - heading(vehicle, waypoint))) > .55;
      if (distance(vehicle, waypoint) >= (corner ? .42 : 1.45)) break;
      this.path.shift();
    }
    const next = this.path[0];
    if (!next) {
      this.drivingProgress = undefined;
      if (hadRoute) {
        this.previousStations.push({ x: vehicle.x, y: vehicle.ground(vehicle.x, vehicle.z), z: vehicle.z });
        if (this.previousStations.length > 4) this.previousStations.shift();
        this.planAt = combat.time + (this.targets.some(Boolean) ? 7 : 2.5);
      }
      vehicle.drive(false, false, 0, dt, 0);
      return;
    }
    const preview = this.previewDrive();
    const yaw = heading(vehicle, preview.aim);
    const yawError = angle(yaw - vehicle.yaw);
    const rearward = Math.abs(yawError) > (vehicle.reversing ? 1.85 : 2.25);
    const engaged = combat.time - this.lastEngagement < 5;
    const reverse = rearward && engaged;
    const turn = angle(yaw + (reverse ? Math.PI : 0) - vehicle.yaw);
    this.pivoting = Math.abs(turn) > (this.pivoting ? .025 : .55) || (reverse ? vehicle.speed > 0 : vehicle.speed < 0);
    if (this.pivoting) {
      this.drivingProgress = undefined;
      vehicle.driveAligned(turn, reverse, dt, 0);
      return;
    }
    if (!this.drivingProgress || distance(vehicle, this.drivingProgress) > .8) {
      this.drivingProgress = { x: vehicle.x, y: next.y, z: vehicle.z, since: combat.time };
    }
    if (combat.time - this.drivingProgress.since > 5 || Math.abs(turn) < .30
      && !vehicle.collider.clear(vehicle.x, vehicle.z, vehicle.yaw, (next.x - vehicle.x) * .5, (next.z - vehicle.z) * .5)) {
      this.blockedNodes.set(`${next.x}:${next.z}`, combat.time + 18);
      this.path = [];
      if (this.moveOrder) this.moveOrder.destination = undefined;
      this.planAt = combat.time + .45;
      this.drivingProgress = undefined;
      vehicle.drive(false, false, 0, dt, 0);
      return;
    }
    const speed = Math.min(preview.speed, this.previewObstacles(preview.obstacleAim, combat.time));
    const cap = !rushing && combat.health.hp > 0 && (distance(next, position) < gapToPlayer || distance(preview.aim, position) < gapToPlayer)
      ? Math.min(speed, Math.max(0, (gapToPlayer - 4) * .85)) : speed;
    vehicle.driveAligned(turn, reverse, dt, cap, true);
  }

  private pivoting = false;

  private chooseTarget(combat: RangeCombat, index: number, excluded?: number) {
    const origin = vehicleGunOrigin(this.vehicle, index, this.muzzle);
    let best = Infinity;
    let selected: { id: number; point: Vector3; span: number } | undefined;
    for (const bot of combat.targets) {
      if (bot.botId === excluded || bot.cqb.team !== 'hostile' || bot.health.hp <= 0) continue;
      const point = bot.boxes[0].bounds.getCenter(this.aim);
      this.look.subVectors(point, origin);
      const span = this.look.length();
      if (span < .1 || span > 520) continue;
      const rank = span + ((span >= buffer) === (index === 0) ? 0 : 550);
      if (rank >= best || this.arena.shotDistance(origin, this.look.divideScalar(span), span, this.vehicle.collider.handle) !== null) continue;
      best = rank;
      selected = { id: bot.botId, point: point.clone(), span };
    }
    return selected;
  }

  stepGuns(combat: RangeCombat, dt: number, held: boolean, report: (point: Vector3, id: VehicleWeapon) => void) {
    const manualSeat = this.vehicle.manuallyDriven && !this.vehicle.gunnerLocked;
    const scoped = manualSeat && this.vehicle.gunnery;
    const automatic = this.vehicle.kind === 'xm30';
    const now = combat.time;
    const scan = now >= this.observeAt;
    if (scan) this.observeAt = now + .16;
    let assigned: ReturnType<Xm30Crew['chooseTarget']>[] | undefined;
    if (scan && automatic && manualSeat) {
      assigned = [0, 1].map(index => index === this.vehicle.selectedGun ? undefined : this.chooseTarget(combat, index));
    } else if (scan && automatic) {
      const primary = this.chooseTarget(combat, 0), secondary = this.chooseTarget(combat, 1);
      if (primary && primary.id === secondary?.id) {
        assigned = primary.span < buffer ? [this.chooseTarget(combat, 0, secondary.id), secondary]
          : [primary, this.chooseTarget(combat, 1, primary.id)];
      } else assigned = [primary, secondary];
    }
    this.vehicle.turretMotion = 0;
    this.vehicle.crew.forEach((gun, index) => {
      const manual = manualSeat && index === this.vehicle.selectedGun;
      const id = gunIds[index], spec = vehicleWeapons[id];
      gun.yaw += angle(this.vehicle.yaw - gun.hullYaw);
      gun.hullYaw = this.vehicle.yaw;
      const recoilFalloff = Math.exp(-weapons.m250.recoilRecovery * Math.max(0, Math.min(dt, now - gun.recoverAt)));
      gun.recoil *= recoilFalloff;
      gun.recoilYaw *= recoilFalloff;
      if (gun.kickAt && now >= gun.kickAt) {
        gun.kickAt = 0;
        const kick = weapons.m250.recoilPerShot * 1.5;
        gun.recoil += kick;
        gun.recoilYaw += (Math.random() * 2 - 1) * kick * .18;
        gun.recoverAt = now + recoilDelay;
      }
      if (gun.reloadAt && now >= gun.reloadAt) {
        gun.ammo = spec.capacity;
        gun.reloadAt = 0;
      }
      if (manual || !automatic) {
        this.targets[index] = undefined;
        gun.target = -1;
        gun.remaining = 0;
      } else if (assigned) {
        const target = assigned[index];
        this.targets[index] = target?.point;
        if (target) this.lastContact[index] = now;
        if ((target?.id ?? -1) !== gun.target) {
          gun.target = target?.id ?? -1;
          gun.readyAt = now + .75;
          gun.remaining = 0;
        }
      }
      const target = !manual ? this.targets[index] : undefined;
      if (!manual && (!automatic || !target && now - this.lastContact[index] < 5)) return;
      const origin = vehicleGunOrigin(this.vehicle, index, this.muzzle);
      const tracking = target ?? (manual && !scoped && this.vehicle.hasChaseAim ? this.vehicle.chaseAim : undefined);
      const span = tracking ? distance(origin, tracking) : 1;
      const drop = target && index === 0 ? xm913Drop(span) : 0;
      const yaw = tracking && span > 3 ? Math.atan2(origin.x - tracking.x, origin.z - tracking.z)
        : manual ? this.vehicle.cameraYaw : this.vehicle.yaw;
      const pitch = tracking && span > 3 ? Math.atan2(tracking.y + drop - origin.y, span)
        : manual ? this.vehicle.cameraPitch * (scoped ? 1 : -1) : 0;
      const yawStep = MathUtils.clamp(angle(yaw - gun.yaw), -dt * rotationRate, dt * rotationRate);
      const wantedPitch = MathUtils.clamp(pitch, -.6, .8);
      const dampedPitch = MathUtils.damp(gun.pitch, wantedPitch, 9, dt);
      const pitchStep = MathUtils.clamp(dampedPitch - gun.pitch, -dt * rotationRate, dt * rotationRate);
      gun.yaw += yawStep;
      gun.pitch += pitchStep;
      this.vehicle.turretMotion = Math.max(this.vehicle.turretMotion, Math.max(Math.abs(yawStep), Math.abs(pitchStep) * .5) / (dt * rotationRate));
      if (!(target || manual && held)
        || (!manual && now < gun.readyAt) || now < gun.nextShot || gun.reloadAt
        || (!manual || scoped) && (Math.abs(angle(yaw - gun.yaw)) > .025 || Math.abs(wantedPitch - gun.pitch) > .035)) return;
      const shotYaw = gun.yaw + gun.recoilYaw, shotPitch = gun.pitch + gun.recoil;
      this.look.set(-Math.sin(shotYaw) * Math.cos(shotPitch), Math.sin(shotPitch), -Math.cos(shotYaw) * Math.cos(shotPitch));
      if (!manual && target) {
        this.aim.copy(target).sub(origin);
        const clear = this.aim.length();
        if (this.arena.shotDistance(origin, this.aim.divideScalar(clear), clear, this.vehicle.collider.handle) !== null) return;
        if (!gun.remaining) gun.remaining = 2 + Math.floor(Math.random() * 4);
      }
      const muzzle = origin.clone().addScaledVector(this.look, index ? 1.2 : 2.7);
      combat.fireVehicle(this.arena, this.vehicle, muzzle, this.look, id);
      if (index === 1) gun.kickAt = now + recoilOnset;
      report(muzzle, id);
      gun.nextShot = now + 60 / spec.rpm;
      if (!manual && --gun.remaining === 0) gun.readyAt = gun.nextShot + 1.15;
      if (--gun.ammo === 0) gun.reloadAt = now + 4;
    });
  }
}
