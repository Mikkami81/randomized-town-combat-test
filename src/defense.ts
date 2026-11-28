import { defenseEquipment } from './mode-equipment';
import { Box3, Ray, Vector3 } from 'three';
import { cqbEngagement } from './cqb-bot';
import type { NavPoint } from './cqb-navigation';
import { defenseNavigation, nearestWall, wallStation } from './defense-navigation';
import type { Arena } from './arena';
import type { DefenseCrowdHit, Enemy, RangeCombat } from './combat';
import { rocketBlastRadius, type WeaponId } from './config';
import { DefenseFireControl } from './defense-fire-control';
import { defenseCenter, defenseDuration, defenseGate, defenseLanes, defenseSpeed, defenseHeight, defenseWallHeight, defenseWallCells, defenseRamps, defenseQueueNode } from './defense-map';
import type { Transport } from './transport';
import { DefenseMortar, defenseMortarRadius, mortarFlightTime, stepMortarShells, type MortarContact, type MortarMark, type MortarShell } from './defense-mortar';

const groupSize = 12;
const maxAttackers = 240;
export const defenseDetailedRange = 100;
export const defenseGroupRange = 2000;
const gateApproach = { x: defenseGate.x + 9, z: 0 };
const entrance = { x: defenseGate.x - 5, z: 0 };
const streamInterval = 2.8;
const laneCapacity = 2100;
type Point = { x: number; z: number };
type Group = Point & { id: number; lane: number; node: number; count: number; soldiers: number; damageCarry: number; wounds?: Map<number, number>; slots?: number[]; vx?: number; vz?: number; split: boolean; offset: number; engaged: boolean; pathAt?: number; path?: NavPoint; pursuit?: boolean };
type Attacker = { actor: Enemy; lane: number; node: number; offset: number; entered: boolean; attackAt: number; pathAt: number; path?: NavPoint; detour?: NavPoint[]; detourAt?: number; };
type Defender = { actor: Enemy; home: NavPoint; mortar?: DefenseMortar; respawnAt?: number };
export function crowdMember(group: Pick<Group, 'x' | 'z' | 'lane' | 'split' | 'slots'>, member: number, out: Point) {
  member = group.slots?.[member] ?? member;
  const hash = Math.imul(member + group.lane * 61 + 1, 0x45d9f3b) >>> 0;
  const width = group.split ? 3 : 4;
  const row = Math.floor(member / width);
  const stagger = Math.sin(row * 2.4 + group.lane) * (group.split ? .23 : .57);
  out.x = group.x + row * (group.split ? 1.32 : 2.6) + ((hash >>> 8) % 101 - 28) * (group.split ? .009 : .018);
  out.z = group.z + ((member % width) - (width - 1) / 2) * (group.split ? 1.12 : 1.82)
    + (hash % 101 - 50) * (group.split ? .013 : .022) + stagger;
  return out;
}

const hitRegions = ['head', 'body'] as const;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
function advance(point: Point, to: Point, amount: number) {
  const d = distance(point, to);
  const ratio = d > 0 ? Math.min(1, amount / d) : 0;
  point.x += (to.x - point.x) * ratio;
  point.z += (to.z - point.z) * ratio;
  return d <= amount;
}

export class DefenseRound {
  readonly groups: Group[] = [];
  readonly attackers: Attacker[] = [];
  readonly dead: (Point & { y: number; yaw: number; expires: number })[] = [];
  readonly mortars: DefenseMortar[] = [];
  readonly mortarShells: MortarShell[] = [];
  readonly fireControl = new DefenseFireControl();
  playerMark?: MortarMark;
  allyMark?: MortarMark;
  private readonly defenders: Defender[] = [];
  private readonly soldierPool: Enemy[] = [];
  private mortarScanAt = 0;
  private readonly mortarTargetAt = new Map<DefenseMortar, number>();
  private readonly ray = new Vector3();
  private readonly crowdRay = new Ray();
  private readonly crowdBounds = new Box3();
  private readonly crowdPoint = { x: 0, z: 0 };
  private readonly crowdIntersection = new Vector3();
  private reinforcementAt = 0;
  private reinforcementIndex = 0;
  private readonly pool: Enemy[] = [];
  private readonly origin = new Vector3();
  private readonly aim = new Vector3();
  private readonly queue = [0, 0, 0, 0, 0, 0, 0];
  private readonly station = { x: -609, z: 0 };
  private stationAt = 0;
  private guardScanAt = 0;
  private retreatAt = 0;
  private retreatPoint?: Point;
  guardDriveTarget?: Point;
  private retreating = false;
  private guardThreats: Point[] = [];
  private readonly emitAt = defenseLanes.map((_, i) => 1 + streamInterval * i / defenseLanes.length);
  private readonly navigation: ReturnType<typeof defenseNavigation>;
  private readonly squadContacts: Enemy[] = [];
  private readonly contactTargets = new Map<Enemy, number>();
  private readonly targeting: Enemy[] = [];
  private nextBrief = 0;
  private nextGroupId = 1;
  private readonly pathPoint = { x: 0, z: 0 };
  private nextPromotion = 0;
  startedAt?: number;
  kills = 0;

  constructor(private readonly arena: Arena, private readonly combat: RangeCombat) {
    this.navigation = defenseNavigation(arena);
    defenseLanes.forEach((lane, index) => {
      for (let x = lane[0].x - index * 1.3; x > 356 + index * 2.4; x -= 9.4) {
        let node = 1;
        while (lane[node].x >= x) node++;
        const from = lane[node - 1], to = lane[node];
        const z = from.z + (to.z - from.z) * (from.x - x) / (from.x - to.x);
        this.emit(index, x, z, node);
      }
      this.squadContacts.push(combat.createDefenseActor(arena.spawn, 'hostile', index + 1, undefined, 'normal'));
    });
    for (let squad = 0; squad < 3; squad++) for (let member = 0; member < 4; member++) {
      const x = defenseRamps[squad].x;
      const actor = combat.createDefenseActor({ x: x + (member - 1.5) * 1.8, y: defenseHeight, z: 8 }, 'friendly', squad + 1,
        undefined, undefined, (['rifleman', 'gunner', 'marksman', 'grenadier'] as const)[member]);
      combat.targets.push(actor);
      this.defenders.push({ actor, home: { x: actor.x, y: actor.y, z: actor.z } });
    }
    defenseEquipment.mortars.forEach((position, index) => {
      const home = { ...position, y: arena.ground(position.x, position.z) };
      const crew = [-1, 1].map(side => combat.createDefenseActor({ x: home.x - 1.1, y: home.y,
        z: home.z + side * .9 }, 'friendly', index + 4, 'm4a1')) as [Enemy, Enemy];
      const mortar = new DefenseMortar(home, crew, index * 2);
      this.mortars.push(mortar);
      for (const actor of crew) {
        combat.targets.push(actor);
        this.defenders.push({ actor, home: { x: actor.x, y: actor.y, z: actor.z }, mortar });
      }
    });
    for (let i = 0; i < maxAttackers; i++) {
      this.pool.push(combat.createDefenseActor(arena.spawn, 'hostile', 1, undefined, 'normal'));
      this.soldierPool.push(combat.createDefenseActor(arena.spawn, 'hostile', 1, undefined, 'soldier'));
    }
  }

  simulationDistance(point: Point, player: Point = this.arena.position) {
    return Math.min(distance(point, player), distance(point, defenseCenter));
  }

  authorityVisuals(time: number) {
    return { kills: this.kills, startedAt: this.startedAt, playerMark: this.playerMark,
      remaining: this.remaining(time), reserves: this.reserves, nearby: this.nearby,
      groups: this.groups.map(({ id, x, z, lane, node, count, soldiers, split, offset, engaged, slots, vx, vz }) =>
        ({ id, x, z, lane, node, count, soldiers, split, offset, engaged, slots, vx, vz, damageCarry: 0 })),
      dead: this.dead,
      attackers: this.attackers.map(({ actor, lane, node, offset, entered }) => ({ id: actor.botId, lane, node, offset, entered })),
      mortars: this.mortars.map(({ ammo, yaw, pitch, firedAt }) => ({ ammo, yaw, pitch, firedAt })),
      shells: this.mortarShells.map(({ from, to, launched, lands, height }) =>
        ({ from: from.toArray(), to: to.toArray(), launched, lands, height })),
    };
  }

  readAuthorityVisuals(frame: ReturnType<DefenseRound['authorityVisuals']>) {
    this.startedAt = frame.startedAt;
    this.kills = frame.kills;
    this.playerMark = frame.playerMark;
    this.groups.splice(0, this.groups.length, ...frame.groups);
    this.dead.splice(0, this.dead.length, ...frame.dead);
    const bots = new Map(this.combat.targets.map(bot => [bot.botId, bot]));
    this.attackers.length = 0;
    for (const { id, ...state } of frame.attackers) {
      const actor = bots.get(id);
      if (actor) this.attackers.push({ ...state, actor, attackAt: 0, pathAt: 0 });
    }
    for (const [index, state] of frame.mortars.entries()) Object.assign(this.mortars[index], state);
    this.mortarShells.splice(0, this.mortarShells.length, ...frame.shells.map(({ from, to, ...shell }) => ({
      ...shell, from: new Vector3().fromArray(from), to: new Vector3().fromArray(to),
    })));
  }

  private emit(lane: number, x: number, z: number, node: number) {
    const offset = Math.sin(this.nextGroupId * 2.399) * 1.7;
    const group = { id: this.nextGroupId++, x, z: z + offset, lane, node, count: groupSize, soldiers: this.rollSoldiers(),
      damageCarry: 0, split: false, offset, engaged: true };
    this.groups.push(group);
    return group;
  }

  private rollSoldiers() {
    let soldiers = 0;
    for (let i = 0; i < groupSize; i++) if (Math.random() < .01) soldiers++;
    return soldiers;
  }

  private removeMember(group: Group, member: number) {
    const soldier = member < group.soldiers, hp = group.wounds?.get(member);
    if (member !== group.count - 1) group.slots ??= Array.from({ length: group.count }, (_, index) => index);
    group.slots?.splice(member, 1);
    const wounds = group.wounds;
    if (wounds) {
      for (let index = member; index < group.count - 1; index++) {
        const next = wounds.get(index + 1);
        if (next === undefined) wounds.delete(index);
        else wounds.set(index, next);
      }
      wounds.delete(group.count - 1);
    }
    group.count--;
    if (soldier) group.soldiers--;
    return { soldier, hp };
  }

  traceCrowd(origin: Vector3, direction: Vector3, range: number, assist = 0): DefenseCrowdHit | undefined {
    this.crowdRay.set(origin, direction);
    const endX = origin.x + direction.x * range, endZ = origin.z + direction.z * range;
    const left = Math.min(origin.x, endX) - 14, right = Math.max(origin.x, endX) + 3;
    const front = Math.min(origin.z, endZ) - 9, back = Math.max(origin.z, endZ) + 9;
    const horizontal = direction.x * direction.x + direction.z * direction.z || 1;
    let depth = range, best: Group | undefined, member = 0, region: 'body' | 'head' = 'body';
    let x = 0, y = 0, z = 0;
    for (const group of this.groups) {
      if (!group.engaged || !group.count || group.x < left || group.x > right || group.z < front || group.z > back) continue;
      for (let i = 0; i < group.count; i++) {
        const point = crowdMember(group, i, this.crowdPoint);
        const lateral = point.x - origin.x, forward = point.z - origin.z;
        const along = lateral * direction.x + forward * direction.z;
        if (lateral * lateral + forward * forward - along * along / horizontal > 4 + assist * assist) continue;
        const ground = this.arena.ground(point.x, point.z);
        for (const part of hitRegions) {
          const half = (part === 'head' ? .19 : .30) + assist;
          this.crowdBounds.min.set(point.x - half, ground + (part === 'head' ? 1.38 : .25), point.z - half);
          this.crowdBounds.max.set(point.x + half, ground + (part === 'head' ? 1.78 : 1.38), point.z + half);
          if (!this.crowdRay.intersectBox(this.crowdBounds, this.crowdIntersection)) continue;
          const span = origin.distanceTo(this.crowdIntersection);
          if (span >= depth) continue;
          best = group; member = i; region = part; depth = span;
          x = point.x; y = ground; z = point.z;
        }
      }
    }
    if (!best) return undefined;
    const group = best;
    if (assist > 0) {
      const ray = this.crowdIntersection.set(x - origin.x, y + 1 - origin.y, z - origin.z);
      const span = ray.length();
      if (this.arena.shotDistance(origin, ray.multiplyScalar(1 / span), span - .2) !== null) return undefined;
    }
    return { distance: depth, region, x, y, z, damage: amount => {
      const soldier = member < group.soldiers;
      const hp = (group.wounds?.get(member) ?? (soldier ? 250 : 50)) - (region === 'head' ? 250 : amount);
      if (hp > 0) { (group.wounds ??= new Map()).set(member, hp); return; }
      this.removeMember(group, member);
      this.kills++;
      const yaw = Math.atan2(group.vx ?? 1, group.vz ?? 0) + Math.PI;
      if (this.dead.length === 32) this.dead.shift();
      this.dead.push({ x, y, z, yaw, expires: this.combat.time + 8 });
    } };
  }

  mark(origin: Vector3, direction: Vector3, range: number) {
    const enemy = this.combat.markEnemy(this.arena, origin, direction, range) ? this.combat.focusedEnemy : undefined;
    const span = this.arena.shotDistance(origin, direction, range);
    const crowd = this.traceCrowd(origin, direction, span ?? range, .45);
    const point = enemy ? this.ray.set(enemy.x, enemy.y, enemy.z) : crowd;
    if (point) this.playerMark = { x: point.x, y: this.arena.ground(point.x, point.z) + .18, z: point.z,
      target: enemy?.botId, until: this.combat.time + 15 };
  }

  private observedGroup(from: Vector3, mortar?: DefenseMortar) {
    let best = Infinity;
    let contact: MortarContact | undefined;
    for (const group of this.groups) {
      if (group.count <= group.soldiers || distance(from, group) > 680 || (mortar && !mortar.canReach(group))) continue;
      const y = this.arena.ground(group.x, group.z);
      const offset = this.aim.set(group.x, y + .9, group.z).sub(from);
      const span = offset.length();
      const flight = mortarFlightTime(span);
      const x = group.x + (group.vx ?? 0) * flight, z = group.z + (group.vz ?? 0) * flight;
      const point = { x, z };
      if (mortar && this.fireControl.incoming(point, defenseMortarRadius)) continue;
      const load = mortar ? this.fireControl.load(mortar, -group.id, point, defenseMortarRadius) : 0;
      const rank = span - Math.min(80, group.count * 3) + load * 750;
      if (rank >= best || span <= .01
        || this.arena.shotDistance(from, offset.multiplyScalar(1 / span), Math.max(0, span - .3)) !== null) continue;
      best = rank;
      contact = { x, y: this.arena.ground(x, z) + .18, z, target: -group.id };
    }
    for (const { actor } of this.attackers) {
      if (actor.health.hp <= 0 || actor.zombie === 'soldier' || !mortar?.canReach(actor)) continue;
      const offset = this.aim.set(actor.x, actor.y + .9, actor.z).sub(from);
      const span = offset.length();
      if (this.fireControl.incoming(actor, defenseMortarRadius)) continue;
      const rank = span + this.fireControl.load(mortar, actor.botId, actor, defenseMortarRadius) * 750;
      if (rank >= best || span <= .3 || this.arena.shotDistance(from, offset.multiplyScalar(1 / span), span - .3) !== null) continue;
      best = rank;
      contact = { x: actor.x, y: actor.y + .18, z: actor.z, target: actor.botId };
    }
    return contact;
  }

  private stepMortars(launch?: (point: Vector3) => void, impact?: (point: Vector3) => void) {
    const now = this.combat.time;
    stepMortarShells(this.mortarShells, this.combat, this.arena, impact);
    if (now >= this.mortarScanAt) {
      this.mortarScanAt = now + .7;
      const observer = this.defenders.find(defender => !defender.mortar && defender.actor.y >= defenseWallHeight - .15 && defender.actor.health.hp > 0);
      if (observer) {
        const { x, y, z } = observer.actor;
        const report = this.observedGroup(this.origin.set(x, y + 1.5, z));
        if (report) this.allyMark = { ...report, until: now + 4 };
      }
    }
    for (const mortar of this.mortars) {
      if (!mortar.ready(now) || now < (this.mortarTargetAt.get(mortar) ?? 0)) continue;
      this.mortarTargetAt.set(mortar, now + .5);
      const valid = (mark: MortarMark | undefined): mark is MortarMark => Boolean(mark && mark.until > now
        && mortar.canReach(mark) && !this.fireControl.incoming(mark, defenseMortarRadius));
      const player = valid(this.playerMark) ? this.playerMark : undefined;
      const ally = valid(this.allyMark) ? this.allyMark : undefined;
      const direct = player ? undefined : this.observedGroup(mortar.sight, mortar);
      const target = player ?? (ally && (!direct
        || this.fireControl.load(mortar, ally.target, ally, defenseMortarRadius)
        <= this.fireControl.load(mortar, direct.target, direct, defenseMortarRadius)) ? ally : direct);
      const shell = mortar.step(now, target, this.mortarShells, launch);
      if (shell && target) this.fireControl.reserve(shell, target.target, shell.to, shell.lands, defenseMortarRadius, true);
    }
  }

  remaining(time: number) { return this.startedAt === undefined ? defenseDuration : Math.max(0, defenseDuration - (time - this.startedAt)); }
  get reserves() { return this.groups.reduce((sum, group) => sum + group.count, 0); }
  get nearby() { return this.attackers.length; }
  private get won() { return this.remaining(this.combat.time) <= 0; }

  *cannonContacts(origin: Point, range: number) {
    if (this.won) return;
    for (const group of this.groups) {
      if (!group.count || !group.engaged || distance(group, origin) > range + 12) continue;
      for (let index = 0; index < Math.min(3, group.count); index++) {
        const { x, z } = crowdMember(group, index, this.crowdPoint);
        yield { id: -(group.id * 4 + index), x, y: this.arena.ground(x, z) + .95, z };
      }
    }
  }

  blast(damage: (x: number, y: number, z: number) => number, origin: Point, radius: number) {
    for (const group of this.groups) {
      if (group.count <= 0 || Math.abs(group.x - origin.x) > radius + 4 || Math.abs(group.z - origin.z) > radius + 4) continue;
      const amount = damage(group.x, this.arena.ground(group.x, group.z) + .94, group.z);
      if (amount <= 0) continue;
      const normal = group.count - group.soldiers;
      const exact = group.damageCarry + amount * Math.min(normal, 8) / 50;
      const deaths = Math.min(normal, Math.floor(exact));
      group.damageCarry = normal > deaths ? exact % 1 : 0;
      group.count -= deaths;
      if (deaths && group.slots) group.slots.length = group.count;
      if (deaths && group.wounds) for (const member of group.wounds.keys()) {
        if (member >= group.count) group.wounds.delete(member);
      }
      this.kills += deaths;
    }
  }

  private nextStep(from: Point, goal: Point): NavPoint | undefined {
    const angle = Math.atan2(goal.z - from.z, goal.x - from.x);
    const length = Math.min(5.8, distance(from, goal));
    if (length < .03) return undefined;
    const here = { ...from, y: this.arena.ground(from.x, from.z) };
    for (const turn of [0, .60, -.60, 1.2, -1.2, 1.7, -1.7]) {
      const x = from.x + Math.cos(angle + turn) * length, z = from.z + Math.sin(angle + turn) * length;
      const step = { x, y: this.arena.ground(x, z), z };
      if (this.arena.botSegment(here, step)) return step;
    }
  }

  private recycle(index: number) {
    const actor = this.attackers[index].actor;
    this.fireControl.releaseTarget(actor.botId);
    const target = this.combat.targets.indexOf(actor);
    if (target >= 0) this.combat.targets.splice(target, 1);
    (actor.zombie === 'soldier' ? this.soldierPool : this.pool).push(actor);
    this.attackers.splice(index, 1);
  }

  private promote(now: number, player: Point) {
    if (now < this.nextPromotion || this.attackers.length >= maxAttackers) return;
    this.nextPromotion = now + .065;
    const separate = distance(player, defenseCenter) > defenseDetailedRange * 1.4;
    let away = separate ? this.attackers.filter(unit => distance(unit.actor, defenseCenter) > defenseDetailedRange).length : 0;
    const candidates = this.groups.filter(group => group.count && this.simulationDistance(group, player) <= defenseDetailedRange + 4)
      .map(group => ({ group, d: this.simulationDistance(group, player), base: distance(group, defenseCenter) <= defenseDetailedRange + 4 }))
      .sort((a, b) => a.d - b.d);
    let budget = 16;
    for (const { group, base } of candidates) {
      if (!budget || this.attackers.length >= maxAttackers) break;
      if (separate && !base && away >= 160) continue;
      for (let i = 0; group.count && i < 6 && budget && this.attackers.length < maxAttackers; i++) {
        if (separate && !base && away >= 160) break;
        let member = group.count - 1;
        while (member >= 0 && this.simulationDistance(crowdMember(group, member, this.crowdPoint), player) > defenseDetailedRange) member--;
        if (member < 0) break;
        const { x, z } = this.crowdPoint;
        const { soldier, hp } = this.removeMember(group, member);
        const actor = (soldier ? this.soldierPool : this.pool).pop()!;
        this.combat.placeDefenseActor(actor, { x, y: this.arena.ground(x, z), z }, true);
        if (hp !== undefined) actor.health.hp = hp;
        actor.yaw = Math.atan2(-(group.vx ?? -1), -(group.vz ?? 0));
        actor.previous.yaw = actor.next.yaw = actor.yaw;
        this.attackers.push({ actor, lane: group.lane, node: group.node, offset: group.offset,
          entered: false, attackAt: 0, pathAt: now + i * .021 });
        this.combat.targets.push(actor);
        budget--;
        if (separate && !base) away++;
      }
    }
  }

  private coalesce(unit: Attacker) {
    const { actor } = unit, soldier = actor.zombie === 'soldier';
    let group = this.groups.find(group => group.node === unit.node && group.lane === unit.lane
      && group.count < groupSize && distance(group, actor) < 6);
    if (!group) {
      group = { id: this.nextGroupId++, x: actor.x, z: actor.z, lane: unit.lane, node: unit.node, count: 0, soldiers: 0,
        damageCarry: 0, split: false, offset: unit.offset, engaged: true };
      this.groups.push(group);
    }
    const slot = group.slots ? Array.from({ length: groupSize }, (_, i) => i).find(i => !group!.slots!.includes(i)) : undefined;
    if (soldier) {
      if (group.wounds) group.wounds = new Map([...group.wounds].map(([member, hp]) => [member + 1, hp]));
      if (slot !== undefined) group.slots!.unshift(slot);
      group.soldiers++;
    } else if (slot !== undefined) group.slots!.push(slot);
    if (actor.health.hp < actor.health.maxHp) (group.wounds ??= new Map()).set(soldier ? 0 : group.count, actor.health.hp);
    group.count++;
  }

  step(dt: number, occupied: Transport | undefined, onShot: (point: Vector3, weapon: WeaponId) => void, playerAlive: boolean,
    onMortarLaunch?: (point: Vector3) => void, onMortarImpact?: (point: Vector3) => void) {
    const now = this.combat.time;
    if (this.won) return;
    this.fireControl.expire(now);
    const player = this.arena.position;
    const playerOutside = distance(player, defenseCenter) > 26;
    while (this.dead[0] && this.dead[0].expires <= now) this.dead.shift();
    const laneCounts = this.queue;
    laneCounts.fill(0);
    for (const group of this.groups) laneCounts[group.lane] += group.count;
    defenseLanes.forEach((lane, index) => {
      if (now < this.emitAt[index]) return;
      this.emitAt[index] = now + streamInterval + Math.sin(now + index) * .25;
      if (laneCounts[index] < laneCapacity) this.emit(index, lane[0].x, lane[0].z, 1);
    });
    laneCounts.fill(0);
    for (let i = 0; i < this.groups.length; i++) {
      const group = this.groups[i];
      if (group.count <= 0) { this.groups.splice(i--, 1); continue; }
      const roundDistance = distance(group, defenseCenter);
      if (this.startedAt === undefined && roundDistance <= 1000) this.startedAt = now;
      const playerDistance = distance(group, player);
      group.engaged = Math.min(playerDistance, roundDistance) <= defenseGroupRange;
      const waypoint = defenseLanes[group.lane][Math.min(group.node, defenseQueueNode)];
      const laneOffset = group.lane - 3;
      const route = group.node < defenseQueueNode ? { x: waypoint.x, z: waypoint.z + group.offset }
        : { x: gateApproach.x + laneCounts[group.lane]++ * 2.9, z: laneOffset * 1.35 + group.offset * .4 };
      const pursue = group.engaged && playerAlive && playerOutside && playerDistance < 145
        && (roundDistance > 32 || playerDistance < roundDistance);
      if (pursue && (!group.pursuit || now >= (group.pathAt ?? 0))) {
        group.pathAt = now + .75 + (group.id % 5) * .07;
        group.path = this.nextStep(group, player);
      }
      group.pursuit = pursue;
      const previousX = group.x, previousZ = group.z;
      const goal = pursue && group.path ? group.path : route;
      if (advance(group, goal, defenseSpeed * dt) && goal === route && group.node < defenseQueueNode) group.node++;
      group.vx = (group.x - previousX) / dt;
      group.vz = (group.z - previousZ) / dt;
    }
    for (let i = this.attackers.length - 1; i >= 0; i--) {
      const unit = this.attackers[i];
      const { actor } = unit;
      if (actor.health.hp <= 0) {
        this.kills++;
        if (this.dead.length === 32) this.dead.shift();
        this.dead.push({ x: actor.x, y: actor.y, z: actor.z, yaw: actor.yaw, expires: now + 8 });
      } else if (this.simulationDistance(actor, player) > 110) this.coalesce(unit);
      else continue;
      this.recycle(i);
    }
    this.promote(now, player);
    for (const unit of this.attackers) this.moveAttacker(unit, player, playerAlive, occupied, dt);
    this.stepDefenders(dt, onShot);
    this.stepMortars(onMortarLaunch, onMortarImpact);
  }

  private moveAttacker(unit: Attacker, player: NavPoint, playerAlive: boolean, occupied: Transport | undefined, dt: number) {
    const now = this.combat.time, { actor } = unit;
    const playerOutside = distance(player, defenseCenter) > 26;
    let target: Point | NavPoint;
    let victim: Enemy | undefined, playerTarget = false;
    const nearBase = distance(actor, defenseCenter) < 105;
    const hullReach = occupied ? 3.8 : 1;
    if (playerAlive && distance(actor, player) <= 100 && (unit.entered || playerOutside)
      && (Math.abs(actor.y - player.y) < 3 || distance(actor, player) > 6)) playerTarget = true;
    if (unit.entered) {
      let closest = playerTarget ? distance(actor, player) : Infinity;
      for (const defender of this.defenders) {
        const d = distance(actor, defender.actor);
        if (defender.actor.health.hp <= 0 || d >= closest || Math.abs(actor.y - defender.actor.y) > 1.15) continue;
        closest = d; victim = defender.actor; playerTarget = false;
      }
      const slot = actor.botId % 96;
      target = victim ?? (playerTarget ? player : { x: -632 - (slot % 10) * 2.2, z: (Math.floor(slot / 10) - 4.5) * 2.8 });
    } else if (playerTarget) target = player;
    else if (unit.node < defenseQueueNode) {
      const node = defenseLanes[unit.lane][unit.node];
      target = { x: node.x, z: node.z + unit.offset };
      if (distance(actor, target) < .8) unit.node++;
    } else target = actor.x > defenseGate.x + 1.5
      ? { x: defenseGate.x + 1.5, z: Math.sin(actor.botId) * 3.1 }
      : { x: entrance.x, z: Math.sin(actor.botId) * 3.1 };

    const d = distance(actor, target);
    const y = victim?.y ?? player.y;
    if ((victim || playerTarget) && d <= (playerTarget ? hullReach : 1) && Math.abs(actor.y - y) <= 1.15
      && (d < .03 || (playerTarget && occupied)
        || this.arena.botSegment(actor, { x: target.x, y: this.arena.ground(target.x, target.z), z: target.z }))) {
      if (now >= unit.attackAt) {
        unit.attackAt = now + .95;
        if (playerTarget && occupied) occupied.damage(25);
        else this.combat.defenseMelee(actor, victim);
      }
      this.combat.moveDefenseActor(actor, actor.x, actor.y, actor.z, 0, actor.yaw, dt);
      return;
    }
    if (now >= unit.pathAt) {
      unit.pathAt = now + .45 + (actor.botId % 5) * .05;
      if (unit.detour?.length && distance(actor, unit.detour[0]) < .15) unit.detour.shift();
      const bypass = unit.detour?.[0];
      unit.path = this.nextStep(actor, bypass ?? target);
    }
    if (!unit.path && d > 3 && now >= (unit.detourAt ?? 0) && (!nearBase || playerOutside)) {
      const aim = { x: target.x, y: this.arena.ground(target.x, target.z), z: target.z };
      const detour = this.combat.planDefenseDetour(this.arena, actor, aim);
      if (detour) {
        unit.detourAt = now + 2.5;
        unit.detour = detour;
        unit.path = unit.detour[0];
      }
    }
    const waypoint = unit.path;
    if (!waypoint) return;
    const span = distance(actor, waypoint);
    const step = Math.min(defenseSpeed * dt, span);
    const next = this.pathPoint;
    next.x = actor.x; next.z = actor.z;
    advance(next, waypoint, step);
    this.combat.moveDefenseActor(actor, next.x, this.arena.ground(next.x, next.z), next.z, step,
      span > .005 ? Math.atan2(actor.x - waypoint.x, actor.z - waypoint.z) : actor.yaw, dt);
    if (nearBase && !unit.entered && next.x < defenseGate.x - 1 && distance(next, defenseCenter) < 24.8 && Math.abs(next.z) < 5) unit.entered = true;
  }

  private stepDefenders(dt: number, onShot: (point: Vector3, weapon: WeaponId) => void) {
    const now = this.combat.time;
    if (now >= this.reinforcementAt) {
      this.reinforcementAt = now + 2.4;
      const sectors = new Float32Array(16);
      const sector = (x: number, z: number) =>
        (Math.round(Math.atan2(z, x - defenseCenter.x) * (8 / Math.PI)) + 16) % 16;
      for (const group of this.groups) {
        const d = distance(group, defenseCenter);
        if (d < 450) sectors[sector(group.x, group.z)] += group.count / (1 + d / 50);
      }
      for (const { actor } of this.attackers) if (actor.x > defenseGate.x) sectors[sector(actor.x, actor.z)]++;
      let strongest = 0;
      for (let i = 1; i < sectors.length; i++) if (sectors[i] > sectors[strongest]) strongest = i;
      const angle = strongest * Math.PI / 8;
      this.reinforcementIndex = nearestWall({ x: defenseCenter.x + Math.cos(angle) * 25, z: Math.sin(angle) * 25 });
      if (strongest === 0 && this.reinforcementIndex > defenseWallCells.length / 2) this.reinforcementIndex = 0;
    }
    if (now >= this.nextBrief) {
      this.nextBrief = now + .28;
      for (const [lane, actor] of this.squadContacts.entries()) {
        let nearest: Group | undefined, range = cqbEngagement.range + 26;
        for (const group of this.groups) {
          if (!group.count || !group.engaged || group.lane !== lane) continue;
          const d = distance(group, defenseCenter);
          if (d >= range) continue;
          nearest = group; range = d;
        }
        if (!nearest) { actor.health.hp = 0; this.contactTargets.delete(actor); continue; }
        this.contactTargets.set(actor, -nearest.id);
        const { x, z } = crowdMember(nearest, 0, this.crowdPoint);
        this.combat.placeDefenseActor(actor, { x, z, y: this.arena.ground(x, z) }, true);
      }
    }
    const roster = this.targeting;
    roster.length = 0;
    roster.push(...this.combat.targets, ...this.squadContacts);
    const stations = new Map<Enemy, NavPoint>();
    const watch = wallStation(this.reinforcementIndex);
    const end = defenseWallCells.length - 1;
    for (const [slot, { actor, mortar }] of this.defenders.entries()) if (!mortar || mortar.ammo <= 0) {
      const offset = 3 + slot % 8 * 3;
      const index = this.reinforcementIndex === 0 ? (slot < 8 ? offset : end - offset)
        : Math.max(0, Math.min(end, this.reinforcementIndex + (slot < 8 ? offset : -offset)));
      stations.set(actor, wallStation(index));
    }
    this.combat.prepareDefenseSquads([...stations.keys()], roster, this.navigation.world, this.navigation.path,
      actor => stations.get(actor)!, watch);
    for (const [slot, entry] of this.defenders.entries()) {
      const { actor, mortar } = entry;
      if (actor.health.hp <= 0) {
        this.fireControl.release(actor);
        entry.respawnAt ??= now + 12;
        if (now < entry.respawnAt) continue;
        entry.respawnAt = undefined;
        this.combat.resetDefenseGuard(actor);
        this.combat.placeDefenseActor(actor, entry.home, true);
      }
      const serving = Boolean(mortar && mortar.ammo > 0);
      if (mortar && serving) {
        actor.mortarServing = true;
        const loading = Math.max(0, 1 - (now - mortar.firedAt) * 2);
        actor.cqb.crouch = .55 + loading * .24;
        this.combat.moveDefenseActor(actor, actor.x, actor.y, actor.z, 0,
          Math.atan2(actor.x - mortar.origin.x, actor.z - mortar.origin.z), dt);
        continue;
      }
      if (actor.mortarServing) this.combat.resetDefenseGuard(actor);
      actor.mortarServing = false;
      const station = stations.get(actor)!;
      this.combat.stepDefenseGuard(actor, roster, this.arena, this.navigation.world, {
        floors: [defenseHeight, defenseWallHeight], path: this.navigation.path, objective: station,
        atObjective: point => point.y >= defenseWallHeight - .22 && distance(point, station) < 3,
        defenseThreat: () => watch,
        targetLoad: target => this.fireControl.load(actor, this.contactTargets.get(target) ?? target.botId, target),
      }, dt, onShot);
      const aimed = actor.cqb.observedActor;
      if (aimed && aimed.health.hp > 0 && actor.seesPlayer && actor.rifle.reloadAt === null) {
        this.fireControl.reserve(actor, this.contactTargets.get(aimed) ?? aimed.botId, aimed, now + .65,
          actor.rifle.id === 'rpg7' ? rocketBlastRadius : 0);
      } else this.fireControl.release(actor);
    }
  }

  private scanGuardThreats(vehicle: Transport) {
    const threats: Point[] = [];
    for (const { actor } of this.attackers) {
      if (actor.health.hp > 0 && distance(vehicle, actor) < 64) threats.push(actor);
    }
    for (const group of this.groups) {
      if (!group.engaged || !group.count || distance(vehicle, group) > 72) continue;
      for (let i = 0; i < group.count; i++) {
        const point = crowdMember(group, i, this.crowdPoint);
        if (distance(vehicle, point) < 64) threats.push({ ...point });
      }
    }
    threats.sort((a, b) => distance(vehicle, a) - distance(vehicle, b));
    this.guardThreats = threats.slice(0, 32);
  }

  private guardClearance(point: Point) {
    let clearance = Infinity;
    for (const threat of this.guardThreats) clearance = Math.min(clearance, distance(point, threat));
    return clearance;
  }

  private planGuardRetreat(vehicle: Transport) {
    const threat = this.guardThreats[0];
    if (!threat) return undefined;
    const away = Math.atan2(vehicle.z - threat.z, vehicle.x - threat.x);
    const center = Math.atan2(-Math.cos(vehicle.yaw), -Math.sin(vehicle.yaw));
    const candidates: Point[] = [{ x: defenseGate.x - 12, z: 0 }, { x: defenseGate.x + 3, z: 0 }];
    for (const heading of [away, away - .55, away + .55, away - 1.1, away + 1.1,
      away - 1.65, away + 1.65, center, center + Math.PI]) {
      for (const span of [14, 7]) candidates.push({
        x: vehicle.x + Math.cos(heading) * span, z: vehicle.z + Math.sin(heading) * span,
      });
    }
    const clearance = this.guardClearance(vehicle);
    let best: Point | undefined, bestScore = -Infinity;
    for (const goal of candidates) {
      const dx = goal.x - vehicle.x, dz = goal.z - vehicle.z, span = Math.hypot(dx, dz);
      if (span < 1 || distance(goal, defenseCenter) > 47) continue;
      const yaw = Math.atan2(-dx, -dz);
      const turn = Math.abs(Math.atan2(Math.sin(yaw - vehicle.yaw), Math.cos(yaw - vehicle.yaw)));
      const reverse = turn > Math.PI / 2;
      const orientation = reverse ? yaw + Math.PI : yaw;
      const mid = { x: vehicle.x + dx * .45, z: vehicle.z + dz * .45 };
      const ending = this.guardClearance(goal), passing = this.guardClearance(mid);
      if (ending < clearance + .75 || passing < clearance - .65
        || !vehicle.collider.clear(vehicle.x, vehicle.z, orientation, dx, dz)) continue;
      const score = Math.min(ending, 34) + .35 * Math.min(passing, 28)
        - (reverse ? Math.PI - turn : turn) * 6 - span * .075;
      if (score > bestScore) { bestScore = score; best = goal; }
    }
    return best;
  }

  driveGuard(vehicle: Transport, dt: number) {
    this.guardDriveTarget = undefined;
    if (vehicle.destroyed) return;
    if (vehicle.occupied) {
      this.combat.evadeRocketVehicle(this.arena, vehicle, dt);
      return;
    }
    if (this.combat.evadeGrenadeVehicle(vehicle, dt)) return;
    if (this.combat.evadeRocketVehicle(this.arena, vehicle, dt)) return;
    const now = this.combat.time;
    if (now >= this.guardScanAt) {
      this.guardScanAt = now + .13;
      this.scanGuardThreats(vehicle);
    }
    const clearance = this.guardClearance(vehicle);
    const wasRetreating = this.retreating;
    this.retreating = clearance < (wasRetreating ? 29 : 26);
    if (this.retreating) {
      if (!wasRetreating || now >= this.retreatAt || (this.retreatPoint && distance(vehicle, this.retreatPoint) < .8)) {
        this.retreatAt = now + .24;
        this.retreatPoint = this.planGuardRetreat(vehicle);
      }
      const goal = this.retreatPoint;
      if (!goal) { vehicle.drive(false, false, 0, dt, 0); return; }
      this.guardDriveTarget = goal;
      const yaw = Math.atan2(vehicle.x - goal.x, vehicle.z - goal.z);
      const angle = (radians: number) => Math.atan2(Math.sin(radians), Math.cos(radians));
      const reverse = Math.abs(angle(yaw - vehicle.yaw)) > (vehicle.reversing ? 1.38 : 1.75);
      const error = angle(yaw + (reverse ? Math.PI : 0) - vehicle.yaw);
      const canDrive = Math.abs(error) < .52 && distance(vehicle, defenseCenter) < 48;
      const steer = Math.max(-1, Math.min(1, error * 2.4 * (vehicle.reversing ? -1 : 1)));
      vehicle.drive(canDrive && !reverse, canDrive && reverse, steer, dt, canDrive ? 8 : 0);
      return;
    }
    this.retreatPoint = undefined;
    const outside = vehicle.x > defenseGate.x + 5.5;
    if (outside && now >= this.stationAt) {
      this.stationAt = now + 1.25;
      let contact: Point | undefined, best = Infinity;
      for (const group of this.groups) {
        const d = distance(group, defenseCenter);
        if (group.count > 0 && d < best) { best = d; contact = group; }
      }
      for (const { actor } of this.attackers) {
        const d = distance(actor, defenseCenter);
        if (actor.health.hp > 0 && actor.x > defenseGate.x && d < best) { best = d; contact = actor; }
      }
      this.station.z = Math.max(-12, Math.min(12, (contact?.z ?? 0) * .25));
    }
    const goal = outside ? this.station : { x: -609, z: 0 };
    const span = distance(vehicle, goal);
    const turn = Math.atan2(vehicle.x - goal.x, vehicle.z - goal.z) - vehicle.yaw;
    const error = Math.atan2(Math.sin(turn), Math.cos(turn));
    const range = distance(vehicle, defenseCenter);
    const speed = range < 45 && span > 1.5 && Math.abs(error) < 1.3 ? Math.min(5, span * .8) : 0;
    const projected = { x: vehicle.x - Math.sin(vehicle.yaw) * 5, z: vehicle.z - Math.cos(vehicle.yaw) * 5 };
    const advance = speed > 0 && this.guardClearance(projected) >= 24;
    if (advance) this.guardDriveTarget = goal;
    vehicle.drive(advance, false, Math.max(-1, Math.min(1, error * 2)), dt, advance ? speed : 0);
  }
}
