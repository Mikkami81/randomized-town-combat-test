import { MathUtils, Vector3 } from 'three';
import { exposedCoverThreat, coverThreats, rememberCoverContact, type CoverContact } from './cover-safety';
import type { Arena, Block } from './arena';
import type { BotReport, Enemy } from './combat';
import { controls, gaitStep, grenade, movementPace, rocketBlastRadius, rocketDrop } from './config';
import { coverLevel } from './cover';
import { clearsBot, type CqbRouteQueue, type NavPoint } from './cqb-navigation';
import { memberOrderGoal, memberOrderArrived, squadDeploymentReach, squadDistance, type SquadState } from './squad-first';
import { spreadBotShot } from './bot-shot';
import { buildingPostRank, buildingWatchTime } from './building-defense';
import { insideCheckpoint } from './checkpoint';
import { markCoverSlots, passedDoorway } from './building-navigation';

export type BotWorld = Pick<Arena, 'map' | 'position' | 'blocks' | 'nearbyCover' | 'shotDistance' | 'surfaceHeight' | 'canOccupy' | 'botSegment' | 'botGround' | 'isRoad' | 'playerHead'> & Partial<Pick<Arena, 'isIndoor' | 'buildingAt'>>
  & { vehicleTarget?: { height: number; handle: number; position: NavPoint; explosiveOnly: boolean } };
export type BotNavigation = { floors: readonly number[]; path(from: NavPoint, to: NavPoint, avoid?: NavPoint): NavPoint[];
  objective?: NavPoint; atObjective?: (point: NavPoint) => boolean;
  urgentMain?: boolean; night?: boolean;
  senseInterval?: number;
  streetMarch?: (owner: Enemy, goal: NavPoint) => NavPoint[] | null | undefined;
  grenadeDanger?: (point: NavPoint) => NavPoint | undefined;
  beginSense?: () => boolean;
  endSense?: () => void;
  backgroundCandidates?: () => Iterable<Enemy> | undefined;
  patrolCue?: NavPoint;
  escort?: NavPoint;
  defenseThreat?: (team: Team) => NavPoint;
  vehicleRisk?: (point: NavPoint) => number;
  priorityTarget?: Enemy; targetLoad?: (target: Enemy) => number; reports?: Record<Team, readonly BotReport[]>;
  squadOrder?: SquadState;
  nearbyActors?: (point: NavPoint, radius: number) => readonly Enemy[];
  observeSquad?: (target: Enemy, point: NavPoint) => void;
  observeSquadHuman?: (point: Vector3) => void;
  onVehicleRocketAim?: (handle: number, muzzle: Vector3) => void;
  deploymentPath?: (goal: NavPoint, cost?: (point: NavPoint) => number) => NavPoint[] | undefined;
  cancelDeployment?: () => void;
  rejoinPath?: (goal: NavPoint, nearest?: boolean) => NavPoint[] | undefined;
  cancelRejoin?: () => void;
};

export type Team = 'friendly' | 'hostile';
export const roleLabels = { rifleman: '步枪兵', gunner: '机枪手', grenadier: '掷弹兵', marksman: '精准射手' } as const;
export type BotRole = keyof typeof roleLabels;
type State = 'observe' | 'approach' | 'advance' | 'spread' | 'flank' | 'follow' | 'evade' | 'cover' | 'hide' | 'aim' | 'burst' | 'reload';
type Contact = { point: Vector3; ground: number; seenAt: number };
type Shelter = { block: Block; hide: NavPoint; peek: NavPoint; height: number; backYaw: number; leanRoom: number; canPeek: boolean };
const patrolDistance = 28;
const urgentCoverRadius = 24;
const tacticalMovement = new Set<State>(['cover', 'follow', 'evade', 'advance', 'flank', 'spread']);
const stallRecovery = { firstWait: 30, retryWait: 10, progress: .35, intentMemory: 3 };
const loopWatchSeconds = 25;
const sightSearch = { wait: 3.2, memory: 20, progress: 4 };
const cityEngagementRange = 100;
const nearbyThreatRange = 35;
export const cqbEngagement = {
  range: 350, squadSight: 250, hearing: 350, report: 30, nearMiss: 5, suppressionRadius: 1, suppressionHold: 2.2, urgentCover: 10,
  burstSuppressionRadius: 3, burstSuppressionWindow: .7,
  confirm: .32, memory: 7,
};

export class CqbBot {
  pushGuard = false;
  independent = false;
  regroupingEscort = false;
  patrolCue?: NavPoint;
  state: State = 'observe';
  contact?: Contact;
  sighting?: Contact;
  blindSince?: number;
  lastReportAt = -Infinity;
  sound?: Contact;
  threat?: Vector3;
  safeAfter = 0;
  nearMissAt = -Infinity;
  defendedObjective?: NavPoint;
  combatUntil = 0;
  cover?: Shelter;
  threatUntil = 0;
  suppressedUntil = 0;
  rejectedCover?: Shelter;
  rejectedCoverUntil = 0;
  visibleSince = Infinity;
  closeEngagement = false;
  observed?: CqbBot | 'player' | 'vehicle';
  fireContact?: CqbBot | 'player' | 'vehicle' | 'last-known';
  fireContactAt = 0;
  observedActor?: Enemy;
  nextSense = 0;
  scoutOffset = 0;
  backgroundSense = false;
  nextTargetSearch = 0;
  nextPlan = 0;
  nextInvestigation = 0;
  streetSoundAt = -Infinity;
  streetSoundGoal?: NavPoint;
  grenadeEscape?: NavPoint;
  grenadeEscapeAt = 0;
  grenadeRouteGoal?: NavPoint;
  readyAt = 0;
  path: NavPoint[] = [];
  blocked = 0;
  movementProgress?: { goal: NavPoint; best: number; since: number };
  obstructionRecovery?: { goal: NavPoint; avoid?: NavPoint; until: number };
  stall?: { anchor: NavPoint; deadline: number; phase: 'watch' | 'queued' | 'retry' };
  routeSamples: NavPoint[] = [];
  sampleRouteAt = 0;
  loopRecovery?: { recent: NavPoint[]; avoid: NavPoint; until: number; escape: boolean };
  movementIntentUntil = 0;
  stationaryFireUntil = 0;
  escapePoint?: NavPoint;
  recoverRouteAt = 0;
  recoveries = 0;
  retreatAlternate = 0;
  retreatExited = false;
  expandCoverSearch = false;
  detourCursor = 0;
  coverBatch = 0;
  spreadSide = 0;
  nextSpread = 0;
  crouch = 0;
  seated = 0;
  backPose = 0;
  coverRestYaw = 0;
  coverRestHeight = 0;
  aimPose = 0;
  sprint = 0;
  suppress = false;
  advancing = false;
  flanking = false;
  suppressionBurst = false;
  suppressionRetargetUntil = 0;
  peekUntil = 0;
  nextDefensePeek = 0;
  openFireUntil = 0;
  nextOpenFire = 0;
  holdCoverUntil = 0;
  entry?: { kind: 'slide' | 'dive'; started: number };
  entryUsed = false;
  slidePose = 0;
  divePose = 0;
  rocketAt = 0;
  rocketReturnAt = 0;
  rocketAim?: { handle: number; started: number; seen: number };
  laser?: { origin: Vector3; end: Vector3 };
  laserAt = 0;
  isLeader = false;
  squadRevision = -1;
  squadTrail?: SquadState['trail'];
  squadProgress?: number;
  squadObstructionAt?: number;
  squadRejoin?: NavPoint;
  rejectedRejoin?: NavPoint;
  nextSquadRejoin = 0;
  seekingEmergencyCover = false;
  playerRushing = false;
  nextPostReview = 0;
  nextPostProbe = 0;
  squadWaypoint?: NavPoint;
  squadDeployment?: Shelter;
  squadDeploymentStarted = 0;
  nextSquadCoverCheck = 0;
  nextFireLaneCheck = 0;
  nextCoverSafetyCheck = 0;
  readonly coverContacts: CoverContact[] = [];
  searchingBuilding = false;
  privateClearance?: { zone: NavPoint; attempt: number };
  nextCoverUpgrade = 0;
  coverWithoutLane = false;
  deploymentFallback = false;
  readonly failedDeployment: NavPoint[] = [];
  failedSquadLeg?: { point: NavPoint; at: number };
  constructor(readonly team: Team, readonly squadId = 0, readonly role: BotRole = 'rifleman') {}
}

const gap = (a: NavPoint, b: NavPoint) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const sight = (arena: BotWorld, a: Vector3, b: Vector3) => {
  const ray = b.clone().sub(a);
  const length = ray.length();
  return length > .01 && arena.shotDistance(a, ray.multiplyScalar(1 / length), length) === null;
};
const at = (point: NavPoint, height: number) => new Vector3(point.x, point.y + height, point.z);
const routeGround = (arena: BotWorld, x: number, z: number, nearY: number) =>
  arena.map === 'cqb' ? arena.surfaceHeight(x, z, nearY + .3) : arena.botGround(x, z);
const eyeHeight = (bot: CqbBot) => {
  const height = 1.48 - .5 * bot.crouch - .61 * bot.seated - 1.06 * bot.divePose;
  if (bot.cover && coverLevel(bot.cover.height) === 'low' && (bot.state === 'aim' || bot.state === 'burst')) {
    return MathUtils.lerp(height, Math.max(1.25, bot.cover.height + .23), bot.aimPose);
  }
  return height;
};

function visibleHead(arena: BotWorld, eye: Vector3, center: NavPoint, rise: number) {
  const point = new Vector3(center.x, center.y, center.z);
  const visible = () => eye.distanceToSquared(point) <= cqbEngagement.range ** 2 && sight(arena, eye, point);
  if (visible()) return point;
  point.y += rise;
  if (visible()) return point;
  const dx = center.x - eye.x, dz = center.z - eye.z;
  const horizontal = Math.hypot(dx, dz);
  if (horizontal < .01) return;
  for (const side of [-1, 1]) {
    point.set(center.x + side * dz / horizontal * .10, center.y, center.z - side * dx / horizontal * .10);
    if (visible()) return point;
  }
}

function visibleBot(arena: BotWorld, eye: Vector3, actor: Enemy) {
  if (actor.health.hp <= 0 || actor.cqb.retreatExited) return;
  const body = actor.boxes[0].bounds.getCenter(new Vector3());
  if (eye.distanceToSquared(body) <= cqbEngagement.range ** 2 && sight(arena, eye, body)) return body;
  const head = actor.boxes[1].bounds;
  return visibleHead(arena, eye, head.getCenter(new Vector3()), (head.max.y - head.min.y) / 2 - .035);
}

function visiblePlayer(arena: BotWorld, eye: Vector3, aimHeight: number, playerAlive: boolean) {
  if (!playerAlive) return;
  const point = at(arena.position, aimHeight);
  if (eye.distanceToSquared(point) <= cqbEngagement.range ** 2 && sight(arena, eye, point)) return point;
  const head = arena.playerHead?.();
  if (head) return visibleHead(arena, eye, head, .12);
}

function visibleVehicle(arena: BotWorld, eye: Vector3) {
  const target = arena.vehicleTarget;
  if (!target) return;
  const point = at(target.position, target.height);
  const ray = point.clone().sub(eye);
  const distance = ray.length();
  if (distance > .01 && distance <= cqbEngagement.range
    && arena.shotDistance(eye, ray.multiplyScalar(1 / distance), distance, target.handle) === null) return point;
}

const immediateThreatRange = 7;
const squadRejoinDelay = 2;

function nearestVisibleTarget(actor: Enemy, bots: readonly Enemy[], arena: BotWorld, eye: Vector3,
  aimHeight: number, playerAlive: boolean, priority?: Enemy,
  priorityClear?: (point: Vector3) => boolean, range = cqbEngagement.range, targetLoad?: (target: Enemy) => number,
  background?: Iterable<Enemy>, scanWindow?: { offset: number; count: number }) {
  const distanceSquared = (point: NavPoint) => (point.x - actor.x) ** 2 + (point.y - actor.y) ** 2 + (point.z - actor.z) ** 2;
  if (background) {
    let playerDistance = actor.cqb.team === 'hostile' && playerAlive ? distanceSquared(arena.position) : Infinity;
    for (const other of background) {
      const distance = distanceSquared(other);
      if (distance > range ** 2) continue;
      if (playerDistance < distance) {
        const point = visiblePlayer(arena, eye, aimHeight, playerAlive);
        if (point) return { actor: undefined, point };
        playerDistance = Infinity;
      }
      const point = visibleBot(arena, eye, other);
      if (point) return { actor: other, point };
    }
    const point = playerDistance <= range ** 2 ? visiblePlayer(arena, eye, aimHeight, playerAlive) : undefined;
    if (point) return { actor: undefined, point };
    return;
  }
  const candidates: { actor?: Enemy; distance: number; load: number }[] = [];
  for (const other of bots) {
    if (other.health.hp <= 0 || other.cqb.team === actor.cqb.team) continue;
    const distance = distanceSquared(other);
    if (distance <= range ** 2) candidates.push({ actor: other, distance, load: targetLoad?.(other) ?? 0 });
  }
  if (actor.cqb.team === 'hostile' && playerAlive) {
    const distance = distanceSquared(arena.position);
    if (distance <= range ** 2) candidates.push({ distance, load: 0 });
  }
  candidates.sort((a, b) => {
    const weight = (item: typeof a) => item.distance <= nearbyThreatRange ** 2 ? 0 : priority && item.actor === priority ? 1 : 2;
    return weight(a) - weight(b) || a.load - b.load || a.distance - b.distance;
  });
  const sweep = scanWindow && candidates.length > scanWindow.count
    ? Array.from({ length: scanWindow.count }, (_, index) => candidates[(scanWindow.offset + index) % candidates.length])
    : candidates;
  for (const candidate of sweep) {
    const point = candidate.actor ? visibleBot(arena, eye, candidate.actor) : visiblePlayer(arena, eye, aimHeight, playerAlive);
    if (point && priority && candidate.actor === priority && candidate.distance > nearbyThreatRange ** 2
      && !priorityClear?.(point)) continue;
    if (point) return { actor: candidate.actor, point };
  }
}
const hasShelter = (actor: Enemy) => actor.cqb?.cover && actor.cqb.state !== 'cover';

function localBypass(actor: Enemy, blocker: Enemy, nearby: readonly Enemy[], arena: BotWorld,
  stride: number, contains?: (point: NavPoint) => boolean) {
  const dx = blocker.x - actor.x, dz = blocker.z - actor.z;
  const span = Math.hypot(dx, dz);
  const angle = (actor.botId + blocker.botId) * 2.39996 + (actor.botId < blocker.botId ? 0 : Math.PI);
  const x = span > .01 ? dx / span : Math.cos(angle);
  const z = span > .01 ? dz / span : Math.sin(angle);
  const terrain = arena.map !== 'cqb'
    && Math.abs(actor.y - arena.botGround(actor.x, actor.z)) < .18;
  for (const [vx, vz] of [[z - x * .4, -x - z * .4], [-z - x * .4, x - z * .4], [-x, -z]]) {
    const scale = stride / Math.hypot(vx, vz);
    const point = { x: actor.x + vx * scale, y: actor.y, z: actor.z + vz * scale };
    if (terrain) point.y = arena.botGround(point.x, point.z);
    if ((contains && !contains(point)) || !arena.botSegment(actor, point)) continue;
    if (nearby.some(other => !clearsBot(actor, point, other))) continue;
    return point;
  }
}

function escapeWaypoint(actor: Enemy, goal: NavPoint, arena: BotWorld, contains?: (point: NavPoint) => boolean,
  recent: readonly NavPoint[] = [], vehicleRisk?: (point: NavPoint) => number) {
  const facing = Math.atan2(goal.z - actor.z, goal.x - actor.x);
  const side = (actor.botId + actor.cqb.recoveries) % 2 === 0 ? 1 : -1;
  let fallback: NavPoint | undefined;
  for (const radius of recent.length ? [3.4, 1.65] : [1.65]) for (const turn of [1, -1, 2, -2, 3, -3, 4]) {
    const angle = facing + side * turn * Math.PI / 4;
    const x = actor.x + Math.cos(angle) * radius;
    const z = actor.z + Math.sin(angle) * radius;
    const y = arena.surfaceHeight(x, z, actor.y + .25);
    const point = { x, y, z };
    if (Math.abs(y - actor.y) > .65 || (contains && !contains(point)) || recent.some(previous => gap(point, previous) < 1.1)
      || !arena.canOccupy(x, y + .06, z) || !arena.botSegment(actor, point)) continue;
    if ((vehicleRisk?.(point) ?? 1) <= 1) return point;
    fallback ??= point;
  }
  return fallback;
}

export function hearCqbSound(actor: Enemy, origin: NavPoint, ground: number, now: number, gunshot: boolean) {
  const bot = actor.cqb;
  if (!bot || gap(actor, origin) > cqbEngagement.hearing) return;
  const point = new Vector3(Math.round(origin.x / 6) * 6, origin.y, Math.round(origin.z / 6) * 6);
  const sound = { point, ground, seenAt: now };
  if (gunshot) {
    if (bot.combatUntil <= now) {
      if (!tacticalMovement.has(bot.state)) bot.path = [];
      bot.nextInvestigation = now;
    }
    bot.combatUntil = now + cqbEngagement.memory;
    if (!bot.contact || now - bot.contact.seenAt > 1.5) bot.contact = sound;
  }
  bot.sound = sound;
}

export function alertCqbBot(actor: Enemy, origin: Vector3, now: number, suppress = false, damaged = false, shooter?: Vector3,
  evade = false) {
  const bot = actor.cqb;
  if (!bot) return;
  const threat = shooter ?? origin;
  if (shooter && (suppress || damaged || evade)) rememberCoverContact(bot.coverContacts, shooter, now);
  if (!bot.playerRushing && (suppress || damaged || evade)) {
    bot.safeAfter = now + cqbEngagement.suppressionHold;
    if (!bot.seekingEmergencyCover && (!bot.cover || bot.state === 'cover')) {
      bot.seekingEmergencyCover = true;
      (bot.threat ??= new Vector3()).copy(threat);
      bot.squadWaypoint = undefined;
      if (bot.state !== 'cover') {
        bot.path = [];
        bot.escapePoint = undefined;
        bot.nextPlan = now;
      }
      bot.nextSense = Math.min(bot.nextSense, now);
    }
  }
  if (bot.suppressionBurst && bot.state === 'burst' && actor.burstLeft > 0 && !suppress && !damaged) return;
  if (suppress || damaged) bot.suppressionBurst = false;
  if (suppress) {
    bot.suppressedUntil = now + cqbEngagement.suppressionHold;
    actor.burstLeft = 0;
    if (bot.cover && bot.state !== 'cover') bot.state = 'hide';
    (bot.threat ??= new Vector3()).copy(threat);
    bot.combatUntil = now + cqbEngagement.memory;
  }
  if (bot.threatUntil > now && !damaged) return;
  bot.threatUntil = now + 1.1;
  (bot.threat ??= new Vector3()).copy(threat);
  bot.combatUntil = now + cqbEngagement.memory;
  if (!bot.contact || now - bot.contact.seenAt > 2) {
    bot.contact = { point: origin.clone(), ground: actor.y, seenAt: now };
  }
  bot.readyAt = now;
  actor.burstLeft = 0;
}

function staysInside(from: NavPoint, path: readonly NavPoint[], contains: (point: NavPoint) => boolean) {
  let start = from;
  for (const end of path) {
    const count = Math.max(1, Math.ceil(gap(start, end) / .4));
    for (let i = 1; i <= count; i++) {
      const t = i / count;
      if (!contains({ x: MathUtils.lerp(start.x, end.x, t), y: MathUtils.lerp(start.y, end.y, t),
        z: MathUtils.lerp(start.z, end.z, t) })) return false;
    }
    start = end;
  }
  return true;
}

function within(a: NavPoint, b: NavPoint, radius: number) {
  const x = a.x - b.x, z = a.z - b.z, y = a.y - b.y;
  return Math.abs(x) < radius && Math.abs(z) < radius && x * x + y * y + z * z < radius * radius;
}

function occupiedShelter(actor: Enemy, shelter: Shelter, bots: readonly Enemy[]) {
  const actorAtCover = actor.cqb.state !== 'cover';
  return bots.some(other => {
    if (other === actor || other.health.hp <= 0) return false;
    if (other.cqb.team !== actor.cqb.team) {
      return Math.abs(other.y - shelter.hide.y) < .85 && within(other, shelter.hide, 1.18)
        || Math.abs(other.y - shelter.peek.y) < .85 && within(other, shelter.peek, .78);
    }
    const reservation = other.cqb?.cover;
    if (!reservation) return false;
    const sameSlots = reservation.block === shelter.block && !!shelter.block.coverSlots;
    const hideRadius = sameSlots ? .72 : 1.6, peekRadius = sameSlots ? .72 : 1.15;
    const conflict = within(reservation.hide, shelter.hide, hideRadius) || within(reservation.peek, shelter.peek, peekRadius)
      || within(reservation.hide, shelter.peek, peekRadius) || within(reservation.peek, shelter.hide, peekRadius);
    if (!conflict) return false;
    const otherAtCover = other.cqb!.state !== 'cover';
    return otherAtCover !== actorAtCover ? otherAtCover : bots.indexOf(other) < bots.indexOf(actor);
  });
}

function shelterReservations(actor: Enemy, bots: readonly Enemy[]) {
  type Entry = { position: NavPoint; kind: 'hide' | 'peek' | 'enemy'; block?: Block };
  const size = 4;
  const grid = new Map<string, Entry[]>();
  const add = (position: NavPoint, kind: Entry['kind'], block?: Block) => {
    const key = `${Math.floor(position.x / size)}:${Math.floor(position.z / size)}`;
    const bucket = grid.get(key);
    if (bucket) bucket.push({ position, kind, block });
    else grid.set(key, [{ position, kind, block }]);
  };
  for (const other of bots) {
    if (other === actor) continue;
    const cover = other.cqb.cover ?? other.cqb.squadDeployment;
    if (other.cqb.team !== actor.cqb.team) add(other, 'enemy');
    else if (cover) {
      add(cover.hide, 'hide', cover.block);
      add(cover.peek, 'peek', cover.block);
    }
  }
  return (point: NavPoint, hiding: boolean, candidate: Block) => {
    const range = hiding ? 1.6 : 1.15;
    for (let x = Math.floor((point.x - range) / size); x <= Math.floor((point.x + range) / size); x++) {
      for (let z = Math.floor((point.z - range) / size); z <= Math.floor((point.z + range) / size); z++) {
        const bucket = grid.get(`${x}:${z}`);
        if (!bucket) continue;
        for (const { position, kind, block } of bucket) {
          if (kind === 'enemy' && Math.abs(position.y - point.y) >= .85) continue;
          const radius = kind === 'enemy' ? (hiding ? 1.18 : .78)
            : block === candidate && candidate.coverSlots ? .72 : hiding && kind === 'hide' ? 1.6 : 1.15;
          if (within(position, point, radius)) return true;
        }
      }
    }
    return false;
  };
}

function releaseShelter(bot: CqbBot, now: number) {
  bot.rejectedCover = bot.cover;
  bot.rejectedCoverUntil = now + 3;
  bot.cover = undefined;
  bot.entry = undefined;
  bot.path = [];
  bot.nextPlan = now;
  bot.state = 'aim';
}

export function checkCqbBotStall(actor: Enemy, now: number) {
  const bot = actor.cqb;
  // A reservation by itself does not mean the actor has reached shelter.
  const inCover = hasShelter(actor) && bot.cover
    && Math.min(gap(actor, bot.cover.hide), gap(actor, bot.cover.peek)) <= .6;
  if (inCover || now < Math.max(bot.suppressedUntil, bot.safeAfter, bot.stationaryFireUntil)
    || now >= bot.movementIntentUntil) {
    bot.stall = undefined;
    bot.routeSamples.length = 0;
    return;
  }
  if (watchRouteLoop(actor, now)) return 'retry';
  const watch = bot.stall;
  if (!watch || gap(actor, watch.anchor) >= stallRecovery.progress) {
    bot.stall = { anchor: { x: actor.x, y: actor.y, z: actor.z }, deadline: now + stallRecovery.firstWait, phase: 'watch' };
    return;
  }
  if (watch.phase === 'queued' || now + 1e-8 < watch.deadline) return;
  if (watch.phase === 'retry') return 'expired';

  const failed = bot.path[0] ?? bot.squadWaypoint;
  watch.phase = 'queued';
  resetStalledRoute(bot, now, failed);
  return 'retry';
}

function watchRouteLoop(actor: Enemy, now: number) {
  const bot = actor.cqb;
  const samples = bot.routeSamples;
  if (actor.recovering || actor.seesPlayer || now < bot.threatUntil || bot.stall?.phase === 'retry' || bot.retreatExited) {
    samples.length = 0;
    return false;
  }
  if (now < bot.sampleRouteAt || now < (bot.loopRecovery?.until ?? 0)) return false;
  bot.sampleRouteAt = now + 1;
  const position = { x: actor.x, y: actor.y, z: actor.z };
  samples.push(position);
  if (samples.length <= loopWatchSeconds) return false;
  const traveled = samples.slice(1).reduce((sum, sample, i) => sum + gap(sample, samples[i]), 0);
  const recent = samples.slice(-10);
  const old = samples.slice(0, -10);
  const revisits = recent.filter(sample => old.some(previous => gap(sample, previous) <= 1.6));
  if (traveled >= 9 && revisits.length >= 8 && gap(actor, samples[0]) < traveled * .35) {
    const next = bot.path[0] ?? bot.squadWaypoint;
    const avoid = next && gap(actor, next) > 1.5 && gap(actor, next) < 12 ? next
      : old.reduce((best, sample) => Math.abs(gap(actor, sample) - 4) < Math.abs(gap(actor, best) - 4) ? sample : best);
    bot.loopRecovery = { recent, avoid, until: now + 25, escape: true };
    bot.stall = undefined;
    resetStalledRoute(bot, now, avoid);
    return true;
  }
  samples.shift();
  return false;
}

function resetStalledRoute(bot: CqbBot, now: number, failed?: NavPoint) {
  if (bot.cover) releaseShelter(bot, now);
  bot.state = 'observe';
  bot.path = [];
  bot.routeSamples.length = 0;
  bot.escapePoint = undefined;
  bot.movementProgress = undefined;
  bot.obstructionRecovery = undefined;
  bot.blocked = 0;
  bot.entry = undefined;
  bot.entryUsed = false;
  bot.detourCursor = 0;
  bot.coverBatch = 0;
  bot.retreatAlternate++;
  bot.nextPlan = bot.nextInvestigation = bot.recoverRouteAt = now;
}

function confirmStallRetry(bot: CqbBot, now: number) {
  const watch = bot.stall;
  if (watch?.phase !== 'queued') return;
  watch.phase = 'retry';
  watch.deadline = now + stallRecovery.retryWait;
}

function followShelter(bot: CqbBot, choice: { shelter: Shelter; path: NavPoint[] }) {
  bot.cover = choice.shelter;
  bot.path = choice.path;
  bot.blocked = 0;
  bot.entry = undefined;
  bot.entryUsed = false;
  bot.state = 'cover';
  bot.coverWithoutLane = false;
}

function coverHasView(arena: BotWorld, cover: Shelter, threat: Vector3) {
  const height = coverLevel(cover.height) === 'low' ? Math.max(1.12, cover.height + .10) : 1.35;
  return cover.canPeek && sight(arena, at(cover.peek, height), threat);
}

function deploymentFireLanes(actor: Enemy, squad: SquadState, now: number) {
  const current = actor.seesPlayer ? actor.cqb.sighting?.point : undefined;
  const lanes = current ? [current] : [];
  for (const contact of squad.contacts) {
    if (now - contact.seenAt > 4 || contact.actor.health.hp <= 0 || contact.actor.cqb.retreatExited
      || lanes.some(point => gap(point, contact.point) < 2)) continue;
    lanes.push(contact.point);
    if (lanes.length === 3) return lanes;
  }
  if (squad.human && now - squad.human.at <= 4 && !lanes.some(point => gap(point, squad.human!.point) < 2)) {
    lanes.push(squad.human.point);
  }
  return lanes;
}

function shelterThreats(bot: CqbBot, primary: NavPoint | undefined, now: number, squad?: SquadState) {
  return coverThreats([
    primary, ...bot.coverContacts.filter(contact => now - contact.at <= 5).map(contact => contact.point),
    ...squad?.contacts.filter(contact => now - contact.seenAt <= 4 && contact.actor.health.hp > 0
      && !contact.actor.cqb.retreatExited).map(contact => contact.point) ?? [],
    squad?.human && now - squad.human.at <= 4 ? squad.human.point : undefined,
  ]);
}

function leaveRoad(actor: Enemy, threat: Vector3, arena: BotWorld, vehicleRisk?: (point: NavPoint) => number) {
  const away = Math.atan2(actor.z - threat.z, actor.x - threat.x);
  let fallback: NavPoint | undefined;
  for (const radius of [2.5, 5, 9, 13]) {
    for (const turn of [0, .8, -.8, Math.PI / 2, -Math.PI / 2, 2.3, -2.3]) {
      const x = actor.x + Math.cos(away + turn) * radius, z = actor.z + Math.sin(away + turn) * radius;
      const point = { x, y: arena.botGround(x, z), z };
      if (arena.isRoad(point) || !arena.canOccupy(x, point.y + .06, z) || !arena.botSegment(actor, point)) continue;
      if ((vehicleRisk?.(point) ?? 1) <= 1) return point;
      fallback ??= point;
    }
  }
  return fallback;
}

function findShelter(actor: Enemy, bots: readonly Enemy[], arena: BotWorld, nav: BotNavigation, threat: Vector3,
  advance: boolean, urgent: boolean, now: number, needsPeek = false, seekView = false, deployment = false,
  fireLanes?: readonly Vector3[], reviewBuilding?: NonNullable<ReturnType<Arena['buildingAt']>>): { shelter: Shelter; path: NavPoint[]; deferred?: boolean } | undefined {
  const bot = actor.cqb!;
  const city = arena.map !== 'cqb';
  const indoorOrder = nav.squadOrder?.playerOrder && nav.squadOrder.command?.kind === 'deploy';
  const building = reviewBuilding ?? nav.squadOrder?.clearedBuilding ?? (!urgent ? arena.buildingAt?.(actor) : undefined);
  const quietBuilding = Boolean(building && deployment && !seekView && !fireLanes);
  const hazards = shelterThreats(bot, quietBuilding ? undefined : threat, now, nav.squadOrder);
  const inside = building ? (point: NavPoint) => insideCheckpoint(building, point)
    : indoorOrder || bot.defendedObjective && (!deployment || bot.isLeader) ? nav.atObjective : undefined;
  const buildingDefense = Boolean(building || deployment && nav.objective && arena.buildingAt?.(nav.objective));
  const deploymentAnchor = deployment && nav.squadOrder
    ? (nav.squadOrder.idleShelter || nav.squadOrder.contactDeployment) && gap(actor, nav.squadOrder.anchor ?? actor) > 25
      ? actor : nav.squadOrder.anchor
    : undefined;
  const forwardGoal = deployment && bot.isLeader && bot.cover && nav.squadOrder?.advanceUnderContact
    ? nav.squadOrder.command?.point : undefined;
  const options: { shelter: Shelter; rank: number; tier: number }[] = [];
  const advanceDistance = gap(actor, threat);
  const reach = deployment ? 38 : inside ? 22 : nav.objective && urgent ? urgentCoverRadius
    : bot.expandCoverSearch ? 100 : urgent || advance || needsPeek ? 72 : 55;
  const reserved = (deployment ? nav.nearbyActors?.(actor, reach + 4) ?? bots : bots).filter(other => other.health.hp > 0
    && (other.cqb.team === bot.team ? other.cqb.cover || other.cqb.squadDeployment
    : gap(actor, other) <= reach + 3));
  const reservedAt = shelterReservations(actor, reserved);
  const alliedShelters = deployment ? reserved.filter(other => other !== actor && other.cqb.team === bot.team)
    .flatMap(other => {
      const shelter = other.cqb.cover ?? other.cqb.squadDeployment;
      return shelter ? [shelter.hide] : [];
    }) : [];
  const canClimb = !urgent && !actor.recovering && (buildingDefense || bot.independent || !reserved.some(other => other !== actor
    && other.cqb.team === bot.team && other.cqb.squadId === bot.squadId
    && other.cqb.state === 'cover' && (other.cqb.cover?.hide.y ?? other.y) > other.y + .4));
  const prefersClimb = canClimb && (bot.independent || bot.flanking || bot.advancing || threat.y > actor.y + 2);
  const recentlyMoved = Boolean(bot.rejectedCover && now < bot.rejectedCoverUntil);
  const nearby = deployment && nav.squadOrder && deploymentAnchor !== actor
    ? nav.squadOrder.cover.filter(block => Math.hypot(block.x - actor.x, block.z - actor.z) <= reach + Math.max(block.width, block.depth) / 2)
    : arena.nearbyCover(actor.x, actor.z, reach);
  const candidates = city ? nearby.filter(block => !building || insideCheckpoint(building, {
    x: block.x, y: block.walkLevel ?? block.base ?? building.y, z: block.z,
  })).map(block => {
    const travel = Math.hypot(block.x - actor.x, block.z - actor.z);
    const floor = block.walkLevel ?? actor.y;
    const progress = advanceDistance - Math.hypot(block.x - threat.x, floor - threat.y, block.z - threat.z);
    // Give reachable windows and doorways a search slot even when a building has many roof edges.
    const priority = buildingDefense ? 5 * buildingPostRank(block.holdCover) + 3 * Math.abs(floor - actor.y) : 0;
    return { block, score: travel + priority - (advance ? progress * .75 : Math.max(0, progress) * .22) };
  }).sort((a, b) => a.score - b.score) : undefined;
  const batchSize = 24;
  const batch = candidates ? bot.coverBatch % Math.max(1, Math.ceil(candidates.length / batchSize)) : 0;
  const blocks = candidates ? candidates.slice(batch * batchSize, (batch + 1) * batchSize).map(({ block }) => block) : nearby;
  for (const block of blocks) {
    if (block.kind === 'boundary' || block.kind === 'structure' && !block.furnitureCover
      || Math.hypot(block.x - actor.x, block.z - actor.z) > reach + Math.hypot(block.width, block.depth) / 2) continue;
    const top = block.y + block.height / 2;
    const ground = city ? arena.botGround(block.x, block.z) : 0;
    const floor = city ? block.walkLevel ?? ground
      : nav.floors.reduce((level, y) => y <= (block.base ?? 0) + .4 ? y : level, 0);
    const roof = city && floor > ground + .4;
    const elevated = (!city || roof) && floor > actor.y + .4;
    if (top - floor < .65 || (block.base ?? 0) - floor > 1.2 || (elevated && !canClimb)) continue;
    for (const { nx, nz, offset } of block.coverSlots ?? markCoverSlots(block)) {
      if (!(quietBuilding && block.holdCover) && (threat.x - block.x) * nx + (threat.z - block.z) * nz >= 0) continue;
      const normal = (nx ? block.width : block.depth) / 2 + .43;
      const width = (nx ? block.depth : block.width) / 2;
      const hide = { x: block.x + nx * normal - nz * offset, y: floor, z: block.z + nz * normal + nx * offset };
      if (city && !roof) hide.y = block.holdCover || block.furnitureCover
        ? arena.surfaceHeight(hide.x, hide.z, floor + .24) : arena.botGround(hide.x, hide.z);
      const height = top - hide.y;
      if (height < .65) continue;
      const low = coverLevel(height) === 'low';
      const travel = gap(actor, hide);
      const targetDistance = gap(hide, threat);
      const progress = advanceDistance - targetDistance;
      const current = bot.cover;
      const rejected = bot.rejectedCover;
      if (travel > reach || (inside && !inside(hide))
        || (forwardGoal && gap(hide, forwardGoal) > gap(actor, forwardGoal) - 1.5)
        || (advance && !elevated && progress < 3)
        || (current && gap(current.hide, hide) < .55 && (Boolean(reviewBuilding) || !(inside && seekView)))
        || (rejected && bot.rejectedCoverUntil > now && gap(rejected.hide, hide) < .55)
        || (deployment && bot.failedDeployment.some(point => gap(point, hide) < .55))) continue;
      const hideEye = at(hide, coverLevel(height) === 'high' ? 1.43 : .85);
      if (reservedAt(hide, true, block)
        || Math.abs(arena.surfaceHeight(hide.x, hide.z, hide.y + .25) - hide.y) > .12
        || !arena.canOccupy(hide.x, hide.y + .06, hide.z)
        || exposedCoverThreat(arena, hide, hideEye.y - hide.y, hazards)) continue;
      const exposedToVehicle = (nav.vehicleRisk?.(hide) ?? 1) > 1;
      const escortDistance = nav.escort ? gap(hide, nav.escort) : 0;
      if (!urgent && escortDistance > 84 && nav.escort && escortDistance > gap(actor, nav.escort)) continue;
      const indoors = travel <= 32 && (arena.isIndoor?.(hide) ?? false);
      const outdoorTier = buildingDefense ? buildingPostRank(block.holdCover) : Number(!indoors);
      const crowding = alliedShelters.reduce((cost, point) => Math.max(cost, Math.max(0, 7.5 - gap(hide, point)) * 2.6), 0);
      const rank = travel + Math.max(0, escortDistance - 42) * .65 + Math.max(0, -progress) * (elevated && prefersClimb ? .8 : 2.6)
        - Math.max(0, progress) * .52 + (elevated ? 6 : 0)
        + (city && !actor.recovering ? Math.max(0, targetDistance - cityEngagementRange) * 1.6 : 0)
        + (exposedToVehicle ? 38 : 0) - (block.coverSlots ? 3 : 0) + crowding;
      const hiding = { block, hide, peek: hide, height, backYaw: Math.atan2(-nx, -nz),
        leanRoom: MathUtils.clamp((width - Math.abs(offset) - .45) / .75, 0, 1), canPeek: false };
      const fallback = !seekView || (!bot.cover && !recentlyMoved) || progress >= sightSearch.progress;
      if (!fireLanes && (!needsPeek || seekView) && !elevated && fallback) {
        options.push({ shelter: hiding, rank: rank + 22, tier: 4 * (Number(seekView) + (exposedToVehicle ? 2 : 0)) + outdoorTier });
      }
      for (const side of low ? [0] : [-1, 1]) {
        const along = side * (width + .58);
        if (!low && Math.abs(along - offset) > 2) continue;
        const peek = low ? hide : {
          x: block.x + nx * normal - nz * along, y: hide.y, z: block.z + nz * normal + nx * along,
        };
        if (city && !roof && !low) peek.y = block.holdCover || block.furnitureCover
          ? arena.surfaceHeight(peek.x, peek.z, floor + .24) : arena.botGround(peek.x, peek.z);
        if (!low && reservedAt(peek, false, block)) continue;
        if (inside && !staysInside(hide, [peek], inside)) continue;
        if (!low && !arena.botSegment(hide, peek)) continue;
        const muzzle = at(peek, low ? Math.max(1.12, height + .10) : 1.35);
        const hasTargetView = fireLanes
          ? fireLanes.some(target => gap(muzzle, target) <= cqbEngagement.squadSight && sight(arena, muzzle, target)
            && (gap(target, threat) < .12 || !sight(arena, hideEye, target)))
          : sight(arena, muzzle, threat);
        // A nearby upper window can be an observation point while the tracked target is out of sight.
        const canObserve = !fireLanes && !hasTargetView && fallback
          && (buildingDefense && Boolean(block.holdCover) || elevated && prefersClimb && low && travel < 24)
          && sight(arena, muzzle, muzzle.clone().add(new Vector3(-nx * 8, 0, -nz * 8)));
        if (!hasTargetView && !canObserve) continue;
        const shelter = { ...hiding, peek, canPeek: true };
        options.push({
          shelter, rank: rank + gap(hide, peek) * .25 - (elevated && prefersClimb ? 30 : 0)
            + (canObserve ? 5 : 0), tier: 4 * (Number(seekView && !hasTargetView) + (exposedToVehicle ? 2 : 0)) + outdoorTier,
        });
      }
    }
  }
  const enemyViews = [threat];
  if (!deployment && !actor.seesPlayer && bot.sighting) {
    const span = Math.max(.1, gap(actor, threat));
    const ground = { x: threat.x, y: bot.sighting.ground, z: threat.z };
    for (const side of [-1, 1]) {
      const offset = { x: ground.x + side * (actor.z - threat.z) / span * 1.1,
        y: ground.y, z: ground.z - side * (actor.x - threat.x) / span * 1.1 };
      if (arena.botSegment(ground, offset)) enemyViews.push(at(offset, 1.3));
    }
  }
  options.sort((a, b) => a.tier - b.tier || a.rank - b.rank);
  if (deployment) {
    const squad = nav.squadOrder!;
    const ranked = options.filter(({ shelter }) => (!inside || inside(shelter.hide))
      && (!deploymentAnchor || gap(shelter.hide, deploymentAnchor) <= 32)).slice(0, 18);
    const scores = ranked.map(option => ({ ...option, score: option.rank + gap(actor, option.shelter.hide)
      * ([.25, .55, .85].reduce((sum, alpha) => sum
        + deploymentCost(arena, squad, at(actor, 0).lerp(option.shelter.hide, alpha)) - 1, 0) / 3) }));
    scores.sort((a, b) => a.tier - b.tier || a.score - b.score);
    for (const { shelter } of scores) {
      const straight = arena.botSegment(actor, shelter.hide) && (!inside || staysInside(actor, [shelter.hide], inside));
      return { shelter, path: straight ? [shelter.hide] : [], deferred: !straight };
    }
    if (candidates && batch < 2 && (batch + 1) * batchSize < candidates.length) bot.coverBatch = batch + 1;
    return;
  }
  let best: { shelter: Shelter; path: NavPoint[]; cost: number; tier: number } | undefined;
  const detours = new Map<NavPoint, NavPoint[]>();
  const direct = new Map<NavPoint, boolean>();
  const detourLimit = city ? 3 : bots.length >= 160 ? 2 : bots.length >= 64 ? 4 : 8;
  const skipDetours = Math.min(bot.detourCursor, Math.max(0, options.length - detourLimit));
  let skipped = 0;
  for (const { shelter, rank, tier } of options) {
    if (best && (tier > best.tier || tier === best.tier && rank >= best.cost)) break;
    const hide = shelter.hide;
    let straight = direct.get(hide);
    if (straight === undefined) {
      const terrainPath = city && Math.abs(hide.y - arena.botGround(hide.x, hide.z)) < .12
        && Math.abs(actor.y - arena.botGround(actor.x, actor.z)) < .12;
      straight = (terrainPath || Math.abs(hide.y - actor.y) < .12) && arena.botSegment(actor, hide);
      direct.set(hide, straight);
      const watched = nav.vehicleRisk && [at(actor, 0).lerp(hide, .35), at(actor, 0).lerp(hide, .7)]
        .some(point => nav.vehicleRisk!(point) > 1);
      if ((!straight || watched) && detours.size < detourLimit && skipped++ >= skipDetours) {
        detours.set(hide, nav.path(actor, hide));
      }
    }
    const detour = detours.get(shelter.hide);
    const path = detour?.length ? detour : straight ? [shelter.hide] : undefined;
    if (!path?.length) continue;
    if (inside && !staysInside(actor, path, inside)) continue;
    let length = 0;
    for (let i = 0; i < path.length; i += 1) length += gap(i ? path[i - 1] : actor, path[i]);
    if (length > reach) continue;
    let exposureCost = 0;
    if ((urgent || bot.sighting) && length >= 2) {
      for (const [index, point] of path.entries()) {
        const from = index ? path[index - 1] : actor;
        const span = gap(from, point);
        const samples = Math.max(1, Math.ceil(span / 4));
        for (let sample = 0; sample < samples; sample++) {
          const position = at(from, 1.02).lerp(at(point, 1.02), (sample + .5) / samples);
          if (enemyViews.some(view => sight(arena, position, view)))
            exposureCost += 1.8 * span / samples;
        }
      }
    }
    const cost = rank + Math.max(0, length - gap(actor, shelter.hide)) * 1.5 + (straight ? 0 : 5) + exposureCost
      + (urgent && length > cqbEngagement.urgentCover ? 8 : 0);
    if (!best || cost < best.cost) best = { shelter, path, cost, tier };
  }
  bot.detourCursor = !best && detours.size === detourLimit ? skipDetours + detourLimit : 0;
  bot.coverBatch = best || !candidates ? 0 : batch + 1;
  return best;
}

function flankPath(actor: Enemy, arena: BotWorld, nav: BotNavigation, target: Vector3) {
  const dx = target.x - actor.x, dz = target.z - actor.z;
  const distance = Math.hypot(dx, dz);
  if (distance < 8) return [];
  const lateral = Math.min(23, distance * .4);
  const forward = Math.min(15, distance * .23);
  for (const side of [1, -1]) {
    const x = actor.x + (dx * forward - dz * lateral * side) / distance;
    const z = actor.z + (dz * forward + dx * lateral * side) / distance;
    const y = routeGround(arena, x, z, actor.y);
    if (!arena.canOccupy(x, y + .06, z)) continue;
    const path = nav.path(actor, { x, y, z });
    if (path.length) return path;
  }
  return [];
}

function spreadPath(actor: Enemy, bots: readonly Enemy[], arena: BotWorld, nav: BotNavigation,
  target: Vector3, side: number) {
  const dx = target.x - actor.x, dz = target.z - actor.z;
  const distance = Math.hypot(dx, dz);
  if (distance < 3) return [];
  const lateralX = -dz / distance, lateralZ = dx / distance;
  const allies = bots.filter(other => other !== actor && other.cqb?.team === actor.cqb?.team
    && other.health.hp > 0 && gap(actor, other) < 12);
  if (!allies.some(other => Math.abs((other.x - actor.x) * lateralX + (other.z - actor.z) * lateralZ) < 2.4)) return [];
  for (const offset of [side * 5, side * 3.5, -side * 5]) {
    const x = actor.x + lateralX * offset, z = actor.z + lateralZ * offset;
    const y = routeGround(arena, x, z, actor.y);
    const spot = { x, y, z };
    if (!arena.canOccupy(x, y + .06, z) || allies.some(other => hasShelter(other) && gap(other, spot) < 2.2)) continue;
    const path = nav.path(actor, spot);
    if (path.length) return path;
  }
  return [];
}

function approachLastSighting(actor: Enemy, arena: BotWorld, nav: BotNavigation, target: Vector3) {
  const distance = Math.hypot(target.x - actor.x, target.z - actor.z);
  if (distance < sightSearch.progress + 2) return [];
  const direction = Math.atan2(target.z - actor.z, target.x - actor.x);
  for (const turn of [0, .5, -.5]) {
    const step = Math.min(12, distance - 2);
    const x = actor.x + Math.cos(direction + turn) * step;
    const z = actor.z + Math.sin(direction + turn) * step;
    const point = { x, y: routeGround(arena, x, z, actor.y), z };
    if (!arena.canOccupy(x, point.y + .06, z)) continue;
    if (distance - Math.hypot(target.x - x, target.z - z) < sightSearch.progress) continue;
    const path = nav.path(actor, point);
    if (path.length) return path;
  }
  return [];
}

function columnPredecessor(actor: Enemy, squad: SquadState) {
  const slot = squad.orderedById.get(actor) ?? 0;
  const leaderSlot = squad.orderedById.get(squad.leader) ?? 0;
  const previous = slot - 1 - Number(slot - 1 === leaderSlot);
  return slot === 0 || previous < 0 ? squad.leader : squad.members[previous] ?? squad.leader;
}

function columnGap(actor: Enemy) {
  return 4.4 + (actor.botId % 5) * .35;
}

function trailLimit(actor: Enemy, squad: SquadState) {
  const predecessor = columnPredecessor(actor, squad);
  const head = squad.trail.at(-1)?.distance ?? 0;
  const progress = predecessor === squad.leader ? head
    : predecessor.cqb.squadTrail === squad.trail ? predecessor.cqb.squadProgress : undefined;
  const spacing = columnGap(actor);
  return Math.min(head - spacing, (progress ?? head - spacing) - spacing);
}

function trailRejoin(actor: Enemy, squad: SquadState, bypassQueue = false) {
  const limit = bypassQueue ? (squad.trail.at(-1)?.distance ?? 0) - columnGap(actor) : trailLimit(actor, squad);
  for (let index = squad.trail.length - 1; index >= 0; index--) {
    const entry = squad.trail[index];
    if (entry.distance <= limit && (!actor.cqb.rejectedRejoin || gap(entry.point, actor.cqb.rejectedRejoin) >= 1)) return entry.point;
  }
}

function formationPoint(actor: Enemy, squad: SquadState, arena: BotWorld) {
  if (actor === squad.leader) return squad.path[squad.cursor];
  if (squad.phase !== 'march') {
    const anchor = squad.anchor;
    if (anchor && gap(actor, anchor) < 32 && arena.botSegment(actor, anchor)) return anchor;
  }
  const trail = squad.trail;
  if (!trail.length) return;
  const bot = actor.cqb;
  const limit = trailLimit(actor, squad);
  if (limit < trail[0].distance && gap(actor, trail[0].point) < 1.25) return;
  const furthest = Math.max(trail[0].distance, limit);
  if (bot.squadTrail !== trail) bot.squadProgress = undefined;
  if (bot.squadTrail !== trail || bot.squadProgress === undefined || bot.squadProgress < trail[0].distance) {
    bot.squadTrail = trail;
    let best = Infinity;
    for (const entry of trail) {
      if (entry.distance > furthest) break;
      const distance = gap(actor, entry.point);
      if (distance >= best || !arena.botSegment(actor, entry.point)) continue;
      best = distance;
      bot.squadProgress = entry.distance;
    }
    bot.squadProgress ??= trail[0].distance;
  }
  for (let index = 0; index < trail.length; index++) {
    const entry = trail[index];
    if (entry.distance + .01 < bot.squadProgress) continue;
    if (entry.distance > furthest) {
      const previous = trail[index - 1];
      if (previous && !previous.point.doorway && !entry.point.doorway && !previous.point.stair && !entry.point.stair) {
        const fraction = (furthest - previous.distance) / (entry.distance - previous.distance);
        const point = at(previous.point, 0).lerp(entry.point, fraction);
        if (gap(actor, point) > .13 && arena.botSegment(actor, point)) return point;
      }
      break;
    }
    bot.squadProgress = entry.distance;
    const next = trail[index + 1];
    const onward = next && next.distance <= furthest ? next.point : undefined;
    const passed = entry.point.doorway ? passedDoorway(actor, entry.point, onward, arena.botSegment)
      : gap(actor, entry.point) <= .42;
    if (!passed) {
      let aim = entry.point;
      const horizon = Math.min(furthest, entry.distance + 2.4);
      for (let ahead = index + 1; !aim.doorway && !aim.stair && ahead < trail.length; ahead++) {
        const next = trail[ahead];
        const prior = trail[ahead - 1];
        if (prior.distance >= horizon || next.point.doorway || next.point.stair) break;
        const point = next.distance <= horizon ? next.point
          : at(prior.point, 0).lerp(next.point, (horizon - prior.distance) / (next.distance - prior.distance));
        const bx = point.x - actor.x, bz = point.z - actor.z;
        const offset = Math.abs((entry.point.x - actor.x) * bz - (entry.point.z - actor.z) * bx);
        if (offset > .27 * Math.hypot(bx, bz)) break;
        aim = point;
      }
      return aim !== entry.point && arena.botSegment(actor, aim) ? aim : entry.point;
    }
    bot.squadProgress = entry.distance + .011;
  }
  if (squad.phase !== 'march' && squad.anchor) return squad.anchor;
}

function deploymentCost(arena: BotWorld, squad: SquadState, point: NavPoint) {
  const x = Math.floor(point.x / 4), z = Math.floor(point.z / 4);
  const key = x + ':' + z + ':' + Math.floor(point.y / 3);
  const cached = squad.coverCost.get(key);
  if (cached !== undefined) return cached;
  const center = { x: x * 4 + 2, y: point.y, z: z * 4 + 2 };
  const protectedSpace = squad.cover.some(block => block.height >= .7
    && Math.abs(block.x - center.x) < block.width / 2 + 3 && Math.abs(block.z - center.z) < block.depth / 2 + 3
    && Math.abs((block.base ?? block.y) - center.y) < 2.4);
  const exposed = squad.threat && sight(arena, at(center, .9), at(squad.threat, .4));
  const cost = 1 + Number(!protectedSpace) * 1.6 + Number(Boolean(exposed)) * .9;
  squad.coverCost.set(key, cost);
  return cost;
}

function buildingSearchStep(actor: Enemy, squad: SquadState, arena: BotWorld, nav: BotNavigation, now: number) {
  const bot = actor.cqb;
  const { site, zones } = squad.clearance!;
  if (!zones.length) {
    bot.path = [];
    return;
  }
  let search = bot.privateClearance;
  if (!search || !zones.some(zone => gap(zone, search!.zone) < .2)) {
    const closest = zones.reduce((a, b) => gap(actor, a) <= gap(actor, b) ? a : b);
    bot.path = [];
    if (search) nav.cancelRejoin?.();
    search = bot.privateClearance = { zone: closest, attempt: 0 };
  }
  if (!bot.path.length && now >= actor.walkAt && now >= bot.nextPlan) {
    if (zones.length > 1 && search.attempt >= 9) {
      const index = zones.findIndex(zone => gap(zone, search!.zone) < .2);
      search.zone = zones[(index + 1) % zones.length];
      search.attempt = 0;
    }
    const offset = (search.attempt + actor.botId) * 2.399963;
    const radius = search.attempt % 3 === 2 ? 0 : search.attempt % 2 === 0 ? 1.1 : 2.1;
    const goal = { ...search.zone, x: search.zone.x + Math.cos(offset) * radius, z: search.zone.z + Math.sin(offset) * radius };
    if (!insideCheckpoint(site, goal) || !arena.canOccupy(goal.x, goal.y + .06, goal.z) || gap(actor, goal) < .55) {
      search.attempt++;
      bot.nextPlan = now + .15;
    } else {
      const route = gap(actor, goal) < 18 && arena.botSegment(actor, goal, false, true) ? [goal] : nav.rejoinPath
        ? nav.rejoinPath(goal) : nav.path(actor, goal);
      if (route?.length) bot.path = route;
      else if (route) { search.attempt++; bot.nextPlan = now + .38; }
    }
  }
  if (bot.path.length) bot.state = 'follow';
  return bot.path[0];
}

export function stepCqbBot(actor: Enemy, bots: readonly Enemy[], arena: BotWorld, nav: BotNavigation,
  routes: CqbRouteQueue<CqbBot>, now: number, dt: number, aimHeight: number, playerAlive: boolean,
  canFire: (origin: Vector3, direction: Vector3, distance: number) => boolean,
  fire: (origin: Vector3, direction: Vector3, target?: Enemy) => void) {
  const bot = actor.cqb!;
  const squad = nav.squadOrder;
  const clearing = squad?.phase === 'clear' && Boolean(squad.clearance);
  const memberGoal = squad && memberOrderGoal(squad, actor);
  const memberMarch = Boolean(memberGoal && squad!.phase === 'march');
  const assignedBuilding = squad?.clearedBuilding;
  const orderedEntry = !clearing && (assignedBuilding ? !insideCheckpoint(assignedBuilding, actor)
    : Boolean(squad?.playerOrder && squad.command?.kind === 'deploy' && squad.command.contains && !squad.command.contains(actor)));
  const orderedRush = Boolean(orderedEntry || squad?.playerOrder && squad.phase === 'march');
  bot.playerRushing = orderedRush || clearing;
  if (bot.searchingBuilding !== clearing) {
    bot.searchingBuilding = clearing;
    nav.cancelRejoin?.();
    if (bot.cover) releaseShelter(bot, now);
    bot.path = [];
    bot.squadDeployment = bot.squadRejoin = bot.squadWaypoint = undefined;
    bot.privateClearance = undefined;
    bot.escapePoint = undefined;
    bot.seekingEmergencyCover = false;
    bot.nextPlan = bot.nextSense = now;
  }
  if (squad && bot.squadRevision !== squad.revision) {
    bot.squadRevision = squad.revision;
    if (bot.squadRejoin) nav.cancelRejoin?.();
    bot.squadRejoin = undefined;
    bot.rejectedRejoin = undefined;
    bot.squadObstructionAt = undefined;
    bot.nextSquadRejoin = 0;
    if (!bot.seekingEmergencyCover) {
      if (bot.cover) releaseShelter(bot, now);
      bot.path = [];
      bot.state = 'observe';
      bot.coverBatch = 0;
      bot.detourCursor = 0;
      bot.failedDeployment.length = 0;
      bot.deploymentFallback = false;
    }
    bot.squadWaypoint = bot.squadDeployment = undefined;
    bot.squadTrail = undefined;
    bot.squadProgress = undefined;
    bot.nextPlan = now;
  }
  const blast = !orderedRush && nav.grenadeDanger?.(actor);
  if (blast) {
    if (bot.squadDeployment) { nav.cancelDeployment?.(); bot.squadDeployment = undefined; }
    if (bot.squadRejoin) {
      nav.cancelRejoin?.();
      bot.squadRejoin = bot.squadObstructionAt = undefined;
    }
    if (now >= bot.grenadeEscapeAt) {
      bot.grenadeEscapeAt = now + .25;
      const away = Math.atan2(actor.z - blast.z, actor.x - blast.x);
      let best = -Infinity;
      bot.grenadeEscape = undefined;
      for (const offset of [0, .55, -.55, 1.1, -1.1, 1.65, -1.65, 2.2, -2.2]) {
        for (const length of [5, 2]) {
          const x = actor.x + Math.cos(away + offset) * length, z = actor.z + Math.sin(away + offset) * length;
          const ground = arena.botGround(x, z);
          const y = Math.abs(ground - actor.y) < .6 ? ground : actor.y;
          const point = { x, y, z };
          if (!arena.botSegment(actor, point)) continue;
          const score = gap(blast, point) - Math.abs(offset) * .15;
          if (score > best) { best = score; bot.grenadeEscape = point; }
        }
      }
      bot.grenadeRouteGoal = undefined;
      if (!bot.grenadeEscape) {
        const x = blast.x + Math.cos(away) * (grenade.radius + 2), z = blast.z + Math.sin(away) * (grenade.radius + 2);
        bot.grenadeRouteGoal = { x, y: arena.botGround(x, z), z };
      }
    }
    if (bot.grenadeRouteGoal && routes.take(bot, 'grenade')) {
      bot.grenadeEscape = nav.path(actor, bot.grenadeRouteGoal)[0];
      bot.grenadeRouteGoal = undefined;
    }
    if (bot.cover) releaseShelter(bot, now);
    bot.path = []; bot.state = 'evade';
    bot.sprint = 1; bot.crouch = 0; bot.seated = 0; bot.backPose = 0;
    bot.aimPose = 0; actor.burstLeft = 0;
    actor.rifle.step(now, dt, false);
    if (now + 1e-8 >= actor.walkAt) {
      actor.walkAt = now + .05; actor.poseAt = now; actor.poseInterval = .05;
      Object.assign(actor.previous, actor.next);
      actor.moving = false;
      const point = bot.grenadeEscape;
      if (point) {
        const step = at(actor, 0).lerp(point, Math.min(1, controls.sprint * .05 / Math.max(.001, gap(actor, point))));
        if (arena.botSegment(actor, step)) {
          const length = gap(actor, step);
          actor.yaw = Math.atan2(actor.x - step.x, actor.z - step.z);
          Object.assign(actor, { x: step.x, y: step.y, z: step.z, moving: length > .001 });
          actor.gait += length * Math.PI / gaitStep.sprint;
        } else bot.grenadeEscapeAt = now;
      }
      Object.assign(actor.next, { x: actor.x, y: actor.y, z: actor.z, yaw: actor.yaw, gait: actor.gait, stride: Number(actor.moving) });
    }
    return;
  }
  bot.grenadeRouteGoal = undefined;
  if (bot.grenadeEscape) {
    bot.grenadeEscape = undefined;
    bot.nextPlan = bot.nextInvestigation = now;
    bot.state = 'observe';
  }
  function signalMovement() {
    bot.movementIntentUntil = now + stallRecovery.intentMemory;
  }
  function requestMovementPlan() {
    signalMovement();
    return routes.take(bot, bot.seekingEmergencyCover ? 'threat' : 'ordinary');
  }
  const priority = bot.team === 'friendly' ? nav.priorityTarget : undefined;
  if (bot.rocketReturnAt) {
    if (now < bot.rocketReturnAt && !bot.seekingEmergencyCover) return;
    actor.rifle = actor.primary;
    bot.rocketReturnAt = 0;
  }
  if (bot.rocketAim && actor.rifle === actor.launcher) actor.rifle = actor.primary;
  if (bot.rocketAim && now - bot.rocketAim.seen > .15) bot.rocketAim = undefined;
  const eye = at(actor, eyeHeight(bot));
  if (now >= bot.nextSense && (nav.beginSense?.() ?? true)) {
    const previous = bot.observed;
    let observed: Vector3 | undefined;
    const armor = arena.vehicleTarget;
    const vehicle = !clearing && bot.team === 'hostile' && armor && (!armor.explosiveOnly
      || actor.launcher && now >= bot.rocketAt || actor.grenadeCount && gap(actor, armor.position) <= grenade.botReach)
      ? visibleVehicle(arena, eye) : undefined;
    if (!actor.seesPlayer && bot.sighting && now - bot.sighting.seenAt <= 8 && bot.observed !== 'vehicle')
      bot.nextTargetSearch = now;
    const site = clearing ? squad!.clearance!.site : undefined;
    const inside = site ? (point: NavPoint) => insideCheckpoint(site, point) && point.y < site.y + site.floors * 3 - .2 : undefined;
    const localEnemy = inside && nearestVisibleTarget(actor,
      (nav.nearbyActors?.(actor, 40) ?? bots).filter(inside), arena, eye, aimHeight, playerAlive && inside(arena.position),
      undefined, undefined, 40, nav.targetLoad);
    const close = localEnemy ?? (!vehicle && (squad || now < bot.nextTargetSearch)
      ? nearestVisibleTarget(actor, nav.nearbyActors?.(actor, immediateThreatRange) ?? bots,
        arena, eye, aimHeight, playerAlive, undefined, undefined, immediateThreatRange, nav.targetLoad)
      : undefined);
    if (vehicle) {
      bot.observedActor = undefined;
      bot.observed = 'vehicle';
      observed = vehicle;
      bot.nextTargetSearch = now + 1;
    } else if (close) {
      bot.observedActor = close.actor;
      bot.observed = close.actor?.cqb ?? 'player';
      observed = close.point;
    } else if (squad) {
      const previousActor = bot.observedActor;
      const pinned = squad.command?.target ?? priority;
      const assigned = squad.targets;
      const spread = squad.orderedById.get(actor) ?? 0;
      let target: { actor?: Enemy; point: Vector3 } | undefined;
      const prefer = previousActor;
      for (let index = -2; index < assigned.length; index++) {
        const candidate = index === -2 ? pinned : index === -1 ? prefer : assigned[(index + spread) % assigned.length];
        if (!candidate || gap(actor, candidate) > cqbEngagement.squadSight
          || index >= 0 && (candidate === pinned || candidate === prefer)) continue;
        const point = visibleBot(arena, eye, candidate);
        if (point) { target = { actor: candidate, point }; break; }
      }
      if (!target && (bot.observed === 'player' || squad.human && now - squad.human.at < 5
        && gap(arena.position, squad.human.point) < 12)) {
        const point = visiblePlayer(arena, eye, aimHeight, playerAlive);
        if (point && gap(actor, point) <= cqbEngagement.squadSight) target = { point };
      }
      if (now >= bot.nextTargetSearch && (actor === squad.observer || !target)) {
        const scout = actor === squad.observer;
        bot.nextTargetSearch = now + (scout ? .65 : 1.05 + actor.botId % 5 * .05);
        const candidates = squadDistance(actor, squad.leader) <= 30 ? squad.scanCandidates : bots;
        target = nearestVisibleTarget(actor, candidates, arena, eye, aimHeight, playerAlive,
          undefined, undefined, cqbEngagement.squadSight, nav.targetLoad, undefined,
          scout ? undefined : { offset: bot.scoutOffset, count: 5 }) ?? target;
        if (!scout) bot.scoutOffset += 5;
      }
      bot.observedActor = target?.actor;
      bot.observed = target ? target.actor?.cqb ?? 'player' : undefined;
      observed = target?.point;
    } else if (now >= bot.nextTargetSearch) {
      bot.nextTargetSearch = now + Math.max(1, (nav.senseInterval ?? 0) * 3);
      const target = nearestVisibleTarget(actor, bots, arena, eye, aimHeight, playerAlive, priority, point => {
        const muzzle = at(actor, eyeHeight(bot) - .13);
        const direction = point.clone().sub(muzzle);
        return canFire(muzzle, direction.clone().normalize(), direction.length() + .03);
      }, cqbEngagement.range, nav.targetLoad, !priority && !nav.targetLoad ? nav.backgroundCandidates?.() : undefined);
      bot.observedActor = target?.actor;
      bot.observed = target ? target.actor?.cqb ?? 'player' : undefined;
      observed = target?.point;
    } else if (bot.observed === 'vehicle') {
      observed = undefined;
      bot.nextTargetSearch = now;
    } else if (bot.observed === 'player') {
      observed = visiblePlayer(arena, eye, aimHeight, playerAlive);
    } else if (bot.observedActor) {
      observed = visibleBot(arena, eye, bot.observedActor);
    }
    const nextSense = now + Math.max(nav.senseInterval ?? 0, bots.length >= 160 ? .32 : bots.length >= 64 ? .22 : .12);
    bot.nextSense = squad ? nextSense : Math.min(bot.nextTargetSearch, nextSense);
    nav.endSense?.();
    if (!observed) bot.visibleSince = Infinity;
    else if (previous !== bot.observed || !Number.isFinite(bot.visibleSince)) {
      bot.visibleSince = actor.seesPlayer ? now - cqbEngagement.confirm : now;
    }
    actor.seesPlayer = Boolean(observed && (gap(actor, observed) <= immediateThreatRange
      || actor.seesPlayer || now - bot.visibleSince >= cqbEngagement.confirm));
    if (observed && actor.seesPlayer) {
      bot.contact = { point: observed, ground: bot.observed === 'vehicle' ? arena.vehicleTarget?.position.y ?? 0
        : bot.observedActor?.y ?? arena.position.y, seenAt: now };
      bot.sighting = bot.contact;
      if (bot.observedActor) nav.observeSquad?.(bot.observedActor, observed);
      else if (bot.observed === 'player') nav.observeSquadHuman?.(observed);
      bot.combatUntil = now + cqbEngagement.memory;
    }
  }
  if (!squad && !actor.seesPlayer) for (const other of bots) {
    const report = other.cqb?.sighting;
    if (other === actor || other.health.hp <= 0 || other.cqb?.team !== bot.team
      || gap(actor, other) > cqbEngagement.report || !report || now - report.seenAt > 1
      || report.seenAt <= Math.max(bot.lastReportAt, bot.sighting?.seenAt ?? -Infinity)) continue;
    bot.contact = report;
    bot.lastReportAt = report.seenAt;
    bot.combatUntil = Math.max(bot.combatUntil, report.seenAt + cqbEngagement.memory);
  }
  const sighting = bot.sighting;
  const lastSeen = sighting && now - sighting.seenAt <= sightSearch.memory ? sighting : undefined;
  let teamReport: BotReport | undefined;
  if (!squad && !actor.seesPlayer) for (const report of nav.reports?.[bot.team] ?? []) {
    if (!teamReport || gap(actor, report.point) < gap(actor, teamReport.point)) teamReport = report;
  }
  const ownContact = lastSeen ?? bot.contact;
  const contact = actor.seesPlayer ? bot.sighting ?? bot.contact
    : teamReport && (!ownContact || teamReport.seenAt >= ownContact.seenAt || now - ownContact.seenAt > 3) ? teamReport : ownContact;
  const underFire = now < bot.suppressedUntil || Boolean(nav.objective && now < bot.safeAfter);
  const defending = Boolean(!clearing && !memberMarch && nav.objective && (assignedBuilding
    ? insideCheckpoint(assignedBuilding, actor) : nav.atObjective?.(actor)));
  if (defending && bot.defendedObjective !== nav.objective && nav.atObjective) {
    bot.defendedObjective = nav.objective;
    bot.nextPlan = now;
    const shelter = bot.cover;
    if (!bot.seekingEmergencyCover && !(squad && !bot.isLeader && squad.deployed.has(actor))
      && (!shelter || !staysInside(actor, [...bot.path, shelter.hide, shelter.peek], nav.atObjective))) {
      releaseShelter(bot, now);
      bot.state = 'hide';
    }
  } else if (!defending) {
    bot.defendedObjective = undefined;
  }
  const tracked = contact && (contact === teamReport || now - contact.seenAt <= (contact === lastSeen ? sightSearch.memory : cqbEngagement.memory))
    ? contact.point : undefined;
  const sharedSight = squad?.contacts.find(entry => now - entry.seenAt <= 4 && entry.actor.health.hp > 0)?.point
    ?? (squad?.human && now - squad.human.at <= 4 ? squad.human.point : undefined);
  const known = underFire || bot.seekingEmergencyCover ? bot.threat ?? tracked ?? sharedSight
    : actor.seesPlayer ? tracked ?? sharedSight : sharedSight ?? tracked;
  if (!orderedRush && bot.cover && now >= bot.nextCoverSafetyCheck) {
    bot.nextCoverSafetyCheck = now + .65 + actor.botId % 5 * .07;
    const immediate = actor.seesPlayer || underFire || now < bot.threatUntil ? known
      : sharedSight ?? (contact && now - contact.seenAt < 4 ? tracked : undefined);
    const hazards = shelterThreats(bot, immediate, now, squad);
    const { hide, height } = bot.cover;
    const exposure = exposedCoverThreat(arena, hide, coverLevel(height) === 'high' ? 1.43 : .85, hazards);
    if (exposure) {
      if (bot.squadDeployment) nav.cancelDeployment?.();
      bot.squadDeployment = undefined;
      releaseShelter(bot, now);
      bot.seekingEmergencyCover = true;
      bot.threat = at(exposure, 0);
      if (squad) { squad.deployed.delete(actor); if (squad.phase === 'hold') squad.phase = 'deploy'; }
    }
  }
  const onRoad = arena.map !== 'cqb' && Boolean(arena.isRoad?.(actor));
  const recentSight = bot.sighting && now - bot.sighting.seenAt <= sightSearch.wait
    && gap(actor, bot.sighting.point) <= cityEngagementRange;
  const nearbyReport = tracked && contact && now - contact.seenAt <= 2 && gap(actor, tracked) <= 40;
  const nearbyEnemy = actor.seesPlayer && bot.sighting
    && (bot.observed === 'vehicle' || gap(actor, bot.sighting.point) <= cityEngagementRange);
  const inCombat = Boolean(sharedSight || known && (bot.seekingEmergencyCover || underFire || bot.combatUntil > now || lastSeen || teamReport)
    && (!nav.objective || defending || bot.seekingEmergencyCover || underFire || nearbyEnemy || bot.threatUntil > now
      || !nav.urgentMain && (recentSight || nearbyReport)));
  const committedTactical = bot.path.length > 0 && tacticalMovement.has(bot.state);
  const canLeaveCover = Boolean(nav.objective && !defending && bot.cover && !committedTactical
    && !inCombat && !underFire && !actor.recovering && now >= bot.holdCoverUntil
    && bot.threatUntil <= now && bot.suppressedUntil <= now);
  if (!clearing && !orderedRush && underFire && !bot.cover && (bot.state === 'follow' || bot.state === 'advance'
    || bot.state === 'spread' || bot.state === 'flank')) {
    bot.path = [];
    bot.state = 'aim';
    bot.nextPlan = now;
  }
  if (actor.seesPlayer || actor.recovering || !bot.cover || bot.state === 'cover') bot.blindSince = undefined;
  else bot.blindSince ??= now;
  const closeRange = Boolean(known && arena.map !== 'cqb' && !actor.recovering && gap(actor, known) > cityEngagementRange
    && now >= bot.holdCoverUntil);
  const restingToHeal = actor.recovering && Boolean(bot.cover);
  const emergency = Boolean(!orderedRush && squad && (bot.seekingEmergencyCover || underFire || bot.threatUntil > now || actor.recovering
    || actor.seesPlayer && bot.sighting && gap(actor, bot.sighting.point) <= 14));
  const squadControlled = Boolean(squad?.command && (!emergency || clearing));
  const protectedView = Boolean(!squadControlled && known && bot.cover && coverHasView(arena, bot.cover, known)
    && !sight(arena, at(bot.cover.hide, .85), known));
  const seekView = !squadControlled && !underFire && !protectedView
    && (closeRange || Boolean(known && bot.blindSince !== undefined && now - bot.blindSince >= sightSearch.wait));
  if (emergency && bot.squadDeployment) {
    nav.cancelDeployment?.();
    bot.squadDeployment = undefined;
  }
  const holdingAfterArrival = bot.state === 'hide' && Boolean(bot.cover) && now < bot.holdCoverUntil;
  const ambush = bot.independent && Boolean(nav.patrolCue) && !nav.objective;
  if (ambush && !inCombat && bot.cover && nav.patrolCue && gap(bot.cover.hide, nav.patrolCue) > 55
    && (!nav.escort || gap(bot.cover.hide, nav.escort) > 64) && now >= bot.holdCoverUntil) {
    releaseShelter(bot, now);
  }
  const sheltered = bot.cover && (squadControlled || restingToHeal || holdingAfterArrival || canLeaveCover || ambush);
  if (!defending && !committedTactical && bot.state !== 'cover' && bot.state !== 'follow' && !sheltered && !inCombat) {
    if (bot.state !== 'observe' && bot.state !== 'approach') bot.path = [];
    bot.cover = undefined;
    bot.state = 'observe';
  } else if (!orderedRush && inCombat && !committedTactical && (bot.state === 'observe' || bot.state === 'approach')) {
    bot.path = [];
    bot.state = 'aim';
    bot.readyAt = now + .22;
    bot.nextPlan = now;
  }
  if (actor.seesPlayer && bot.state === 'advance' && !committedTactical) {
    bot.path = [];
    bot.state = 'aim';
    bot.nextPlan = now;
  }
  if (bot.cover && (!squadControlled || now >= bot.nextSquadCoverCheck)) {
    if (squadControlled) bot.nextSquadCoverCheck = now + .65 + actor.botId % 5 * .06;
    if (occupiedShelter(actor, bot.cover, nav.nearbyActors?.(bot.cover.hide, 5) ?? bots)
      || squadControlled && !arena.canOccupy(bot.cover.hide.x, bot.cover.hide.y + .06, bot.cover.hide.z)) {
      releaseShelter(bot, now);
      if (squad) { squad.deployed.delete(actor); if (squad.phase === 'hold') squad.phase = 'deploy'; }
    }
  }

  const individualDeployment = Boolean(squad?.playerOrder?.memberGoals || assignedBuilding);
  const deploymentTurn = squad && (squad.phase === 'deploy' || squad.idleShelter || squad.contactDeployment)
    && (individualDeployment ? !squad.deployed.has(actor) : squad.deployment === actor);
  if (squadControlled && bot.cover && bot.state !== 'cover' && sharedSight && now >= bot.nextFireLaneCheck) {
    bot.nextFireLaneCheck = now + 1.4 + actor.botId % 5 * .13;
    bot.coverWithoutLane = !deploymentFireLanes(actor, squad!, now).some(target =>
      gap(bot.cover!.peek, target) <= cqbEngagement.squadSight && coverHasView(arena, bot.cover!, target));
    if (bot.coverWithoutLane && now >= Math.max(bot.holdCoverUntil, bot.nextCoverUpgrade,
      bot.isLeader && now >= 30 ? squad!.leaderHoldUntil : 0)) squad!.deployed.delete(actor);
  }
  if (squadControlled && squad && sharedSight && !bot.cover && !bot.squadDeployment
    && !bot.seekingEmergencyCover && !actor.recovering && now >= bot.nextCoverUpgrade
    && squad.deployed.has(actor)) {
    squad.deployed.delete(actor);
    if (squad.phase === 'hold') squad.phase = 'deploy';
  }
  if (bot.squadDeployment && !deploymentTurn) {
    nav.cancelDeployment?.();
    bot.squadDeployment = undefined;
  }
  if (!clearing && !orderedEntry && squadControlled && deploymentTurn) {
    const finishDeployment = () => {
      squad!.deployed.add(actor);
      bot.coverBatch = 0;
      bot.detourCursor = 0;
      bot.failedDeployment.length = 0;
      bot.deploymentFallback = false;
      bot.nextCoverUpgrade = now + 10 + actor.botId % 4 * .5;
    };
    const finishWithoutCover = () => {
      finishDeployment();
      if (!known || !onRoad || bot.cover || bot.path.length || assignedBuilding || bot.defendedObjective) return;
      const exit = leaveRoad(actor, known, arena, nav.vehicleRisk);
      if (exit) { bot.path = [exit]; bot.state = 'evade'; }
    };
    const retryWithShelterOnly = () => {
      if (bot.cover || bot.deploymentFallback) { finishWithoutCover(); return; }
      bot.deploymentFallback = true;
      bot.coverBatch = 0;
      bot.detourCursor = 0;
    };
    if (bot.squadDeployment && squad!.advanceUnderContact && bot.isLeader && now - bot.squadDeploymentStarted >= 4) {
      nav.cancelDeployment?.();
      bot.squadDeployment = undefined;
      finishDeployment();
    } else if (bot.squadDeployment) {
      const shelter = bot.squadDeployment;
      const route = nav.deploymentPath?.(shelter.hide, p => deploymentCost(arena, squad!, p));
      if (route !== undefined) {
        bot.squadDeployment = undefined;
        if (route.length && gap(route.at(-1)!, shelter.hide) < .45
          && (!defending || !bot.isLeader || !nav.atObjective || staysInside(actor, route, nav.atObjective))) {
          followShelter(bot, { shelter, path: route });
          finishDeployment();
        } else {
          bot.failedDeployment.push(shelter.hide);
          bot.nextPlan = now + .25;
          if (++bot.detourCursor >= 3) {
            if (sharedSight) retryWithShelterOnly();
            else finishWithoutCover();
          }
        }
      }
    } else if (bot.cover && (!bot.coverWithoutLane || !sharedSight
      || now < Math.max(bot.holdCoverUntil, bot.nextCoverUpgrade, bot.isLeader && now >= 30 ? squad!.leaderHoldUntil : 0))) {
      finishDeployment();
    } else if ((squad!.idleShelter || squad!.contactDeployment || gap(actor, squad!.anchor ?? squad!.leader) <= squadDeploymentReach)
      && now >= bot.nextPlan && routes.take(bot)) {
      const direction = known ?? (squad!.threat ? at(squad!.threat, .4) : at(nav.defenseThreat?.(bot.team) ?? squad!.command!.point, 1.3));
      const previousBatch = bot.coverBatch;
      const lanes = !bot.deploymentFallback ? deploymentFireLanes(actor, squad!, now) : [];
      const choice = findShelter(actor, bots, arena, nav, direction, false, false, now,
        false, Boolean(known), true, lanes.length ? lanes : undefined);
      if (choice?.deferred && nav.deploymentPath) {
        bot.squadDeployment = choice.shelter;
        bot.squadDeploymentStarted = now;
      }
      else if (choice?.path.length) {
        followShelter(bot, choice);
        finishDeployment();
      } else if (bot.coverBatch === previousBatch) {
        if (lanes.length) retryWithShelterOnly();
        else finishWithoutCover();
      }
      bot.nextPlan = now + .65;
    }
  } else if (!squadControlled && !(bot.cover && bot.isLeader && squad && now >= 30 && now < squad.leaderHoldUntil) && defending && nav.objective && bot.state !== 'cover' && now >= bot.nextPlan) {
    const reference = nav.defenseThreat?.(bot.team) ?? nav.objective;
    const threat = known ?? at(reference, 1.3);
    const exposed = bot.cover && known && (underFire || actor.seesPlayer) && now >= bot.holdCoverUntil
      && sight(arena, at(bot.cover.hide, coverLevel(bot.cover.height) === 'high' ? 1.43 : .85), threat);
    const needsView = Boolean(known && !underFire && !actor.recovering && (!bot.cover
      || (bot.state === 'hide' && now >= bot.holdCoverUntil && !coverHasView(arena, bot.cover, known))));
    if (bot.cover && !exposed && !needsView) {
      bot.nextPlan = now + .35;
    } else if (requestMovementPlan()) {
      bot.nextPlan = now + 1.5;
      const choice = findShelter(actor, bots, arena, nav, threat, false, underFire || actor.recovering,
        now, false, needsView);
      if (choice && (!bot.cover || exposed || coverHasView(arena, choice.shelter, threat))) followShelter(bot, choice);
    }
  } else if (!squadControlled && !(bot.cover && bot.isLeader && squad && now >= 30 && now < squad.leaderHoldUntil) && !defending
    && known && inCombat && bot.state !== 'cover' && !bot.path.length && now >= bot.nextPlan) {
    const threatened = bot.seekingEmergencyCover || underFire || bot.threatUntil > now || bot.suppressedUntil > now;
    const threat = threatened ? bot.threat ?? known : known;
    const exposed = bot.cover && (actor.seesPlayer || underFire) && now >= bot.holdCoverUntil
      && sight(arena, at(bot.cover.hide, coverLevel(bot.cover.height) === 'high' ? 1.43 : .85), threat);
    const canTransfer = bot.state === 'hide' && !threatened && !actor.recovering && now >= bot.holdCoverUntil;
    const needsPeek = !threatened && Boolean(bot.cover && !bot.cover.canPeek);
    const wantsShelter = !bot.cover || exposed || seekView
      || (!protectedView && canTransfer && (bot.advancing || bot.flanking || needsPeek));
    if (!wantsShelter) bot.nextPlan = now + .8;
    else if (requestMovementPlan()) {
      bot.nextPlan = now + 1.8;
      const choice = findShelter(actor, bots, arena, nav, threat,
        !threatened && !actor.recovering && (closeRange || Boolean(bot.cover && !seekView && (bot.advancing || bot.flanking))),
        threatened || actor.recovering, now, needsPeek, !actor.recovering);
      confirmStallRetry(bot, now);
      bot.expandCoverSearch = !choice;
      if (choice) {
        if (seekView && bot.cover) {
          bot.rejectedCover = bot.cover;
          bot.rejectedCoverUntil = now + 12;
        }
        followShelter(bot, choice);
      } else if (!bot.cover && onRoad) {
        const exit = leaveRoad(actor, threat, arena, nav.vehicleRisk);
        if (exit) {
          bot.path = [exit];
          bot.state = 'evade';
        }
      } else if (seekView && !underFire && !bot.cover) {
        const path = approachLastSighting(actor, arena, nav, known);
        if (path.length) {
          releaseShelter(bot, now);
          bot.rejectedCoverUntil = now + 12;
          bot.path = path;
          bot.state = 'follow';
        }
      } else if (!bot.cover && !threatened && !bot.path.length) {
        const flank = bot.flanking ? flankPath(actor, arena, nav, known) : [];
        const spread = !flank.length && bot.spreadSide && now >= bot.nextSpread
          ? spreadPath(actor, bots, arena, nav, known, bot.spreadSide) : [];
        if (flank.length || spread.length) {
          bot.path = flank.length ? flank : spread;
          bot.state = flank.length ? 'flank' : 'spread';
          bot.nextSpread = now + 7;
        }
      }
    }
  }

  if (bot.cover && bot.state !== 'cover' && actor.seesPlayer) bot.nextPostReview = now + buildingWatchTime;
  if (!orderedRush && !underFire && !actor.recovering && !bot.seekingEmergencyCover && !bot.path.length
    && (!squad || squad.phase !== 'march') && bot.cover && bot.state !== 'cover' && now >= bot.nextPostProbe) {
    bot.nextPostReview ||= now + buildingWatchTime;
    bot.nextPostProbe = now + 3 + actor.botId % 7 * .25;
    const blind = known && !coverHasView(arena, bot.cover, known);
    if (now >= bot.nextPostReview || blind && now >= bot.holdCoverUntil) {
      const building = arena.buildingAt?.(actor);
      if (building && routes.take(bot)) {
        const reference = known ?? at(nav.defenseThreat?.(bot.team) ?? building, 1.3);
        const choice = findShelter(actor, bots, arena, nav, reference, false, false, now, Boolean(blind), Boolean(blind),
          false, blind ? [known] : undefined, building);
        if (choice) {
          bot.rejectedCover = bot.cover;
          bot.rejectedCoverUntil = now + buildingWatchTime;
          followShelter(bot, choice);
        }
      }
    }
  }

  if (bot.state === 'cover' && bot.cover && gap(actor, bot.cover.hide) < .20) {
    bot.nextPostReview = now + buildingWatchTime;
    bot.nextPostProbe = now + 3;
    bot.state = 'hide';
    bot.seekingEmergencyCover = false;
    if (squad && bot.isLeader) squad.leaderHoldUntil = now + 20;
    bot.readyAt = now + .65;
    bot.holdCoverUntil = now + 2.8;
    bot.path = [];
  }
  if (bot.state === 'cover' && !bot.path.length) releaseShelter(bot, now);
  if (bot.cover && bot.state !== 'cover'
    && (actor.recovering || underFire || bot.threatUntil > now || actor.rifle.ammo === 0)) {
    bot.state = 'hide';
    bot.readyAt = Math.max(bot.readyAt, bot.threatUntil + .15, bot.suppressedUntil);
  }
  if (actor.rifle.ammo === 0 && (!bot.cover || gap(actor, bot.cover.hide) < .22)) actor.rifle.reload(now);

  let destination: NavPoint | undefined;
  if (bot.state === 'follow' && !bot.path.length) bot.state = 'observe';
  if (bot.state === 'evade' && !bot.path.length) bot.state = 'aim';
  if (defending) {
    if (bot.state === 'cover') destination = bot.path[0];
    else if (bot.cover) {
      if (bot.state === 'hide' && bot.cover.canPeek && !underFire && !actor.recovering
        && now >= bot.readyAt && now >= bot.nextDefensePeek && actor.rifle.reloadAt === null) {
        bot.nextDefensePeek = now + 2.5 + actor.botId % 5 * .4;
        if (actor.seesPlayer || !known || coverHasView(arena, bot.cover, known)
          || squad && deploymentFireLanes(actor, squad, now).some(point => coverHasView(arena, bot.cover!, point))) {
          bot.state = 'aim';
          bot.peekUntil = 0;
        }
      }
      destination = bot.state === 'hide' ? bot.cover.hide : bot.cover.peek;
    }
  } else if (bot.state === 'cover' || bot.state === 'follow' || bot.state === 'evade' || committedTactical) {
    destination = bot.path[0];
  } else if ((restingToHeal || !inCombat && (holdingAfterArrival || ambush)) && bot.cover) {
    destination = bot.cover.hide;
  } else if (!squadControlled && !inCombat) {
    if (bot.sound && now - bot.sound.seenAt <= 4 && bot.sound.seenAt > bot.streetSoundAt && now >= bot.nextInvestigation) {
      const goal = { ...bot.sound.point, y: bot.sound.ground };
      if (!bot.path.length || !bot.streetSoundGoal || gap(goal, bot.streetSoundGoal) > 12) {
        const route = nav.streetMarch?.(actor, goal);
        if (route !== null) bot.streetSoundAt = bot.sound.seenAt;
        if (route?.length) { bot.path = route; bot.streetSoundGoal = goal; bot.nextInvestigation = now + 2; }
      } else bot.streetSoundAt = bot.sound.seenAt;
    }
    if (!bot.path.length && now >= bot.nextInvestigation && routes.take(bot)) {
      const recentSound = bot.sound && now - bot.sound.seenAt <= 4 ? bot.sound.point : undefined;
      let cue: NavPoint | undefined = recentSound ?? nav.patrolCue ?? (bot.team === 'hostile' && playerAlive ? arena.position : undefined);
      let nearest = cue ? gap(actor, cue) : Infinity;
      if (!recentSound && !nav.patrolCue) for (const other of bots) {
        if (other.health.hp <= 0 || !other.cqb || other.cqb.team === bot.team) continue;
        const distance = gap(actor, other);
        if (distance < nearest) {
          nearest = distance;
          cue = other;
        }
      }
      const dx = cue ? cue.x - actor.x : 0, dz = cue ? cue.z - actor.z : 0;
      const distance = Math.hypot(dx, dz);
      if (ambush && cue) {
        const choice = findShelter(actor, bots, arena, nav, at(cue, 1.4), false, false, now, true, true);
        if (choice) {
          followShelter(bot, choice);
          destination = bot.path[0];
        }
      }
      let waitingForStreet = false;
      if (!bot.path.length && distance > 4 && distance <= cqbEngagement.range) {
        signalMovement();
        confirmStallRetry(bot, now);
        const direction = Math.round(Math.atan2(dz, dx) / (Math.PI / 8)) * Math.PI / 8;
        const step = Math.min(patrolDistance, distance - 2);
        const options = [0, Math.PI / 8, -Math.PI / 8, Math.PI / 4, -Math.PI / 4].map(offset => ({
          x: actor.x + Math.cos(direction + offset) * step, y: actor.y,
          z: actor.z + Math.sin(direction + offset) * step,
        }));
        const route = cue ? nav.streetMarch?.(actor, cue) : undefined;
        waitingForStreet = route === null;
        bot.path = route ?? [];
        for (const option of waitingForStreet || bot.path.length ? [] : options) {
          if (nav.escort && gap(option, nav.escort) > Math.max(64, gap(actor, nav.escort))) continue;
          option.y = arena.map !== 'cqb' ? arena.botGround(option.x, option.z) : routeGround(arena, option.x, option.z, actor.y);
          bot.path = nav.path(actor, option);
          if (bot.path.length) break;
        }
      }
      bot.nextInvestigation = now + (waitingForStreet ? .15 : 2 + actor.walkAt % .5);
    }
    if (!destination) {
      destination = bot.path[0];
      if (destination) bot.state = 'approach';
    }
  } else if ((bot.state === 'flank' || bot.state === 'spread') && bot.path.length) {
    destination = bot.path[0];
  }
  else if (bot.cover) {
    if (bot.state === 'hide' && bot.cover.canPeek && !actor.recovering && now >= bot.readyAt && actor.rifle.reloadAt === null) {
      bot.state = 'aim';
      bot.peekUntil = 0;
    }
    destination = bot.state === 'hide' ? bot.cover.hide : bot.cover.peek;
  } else if (!squadControlled && known && !actor.seesPlayer && bot.threatUntil <= now && !underFire) {
    bot.state = 'advance';
    if (gap(actor, known) > .5) signalMovement();
    if (now >= bot.nextInvestigation && !bot.path.length && routes.take(bot)) {
      const dx = known.x - actor.x, dz = known.z - actor.z;
      const distance = Math.hypot(dx, dz);
      if (distance > .5) {
        confirmStallRetry(bot, now);
        const offset = Math.min(12, distance * .35);
        const options = [0, offset, -offset].map(side => ({
          x: known.x - dz / distance * side, y: contact?.ground ?? routeGround(arena, known.x, known.z, actor.y),
          z: known.z + dx / distance * side,
        }));
        for (const option of options) {
          bot.path = nav.path(actor, option);
          if (bot.path.length) break;
        }
      }
      bot.nextInvestigation = now + 1.3;
    }
    destination = bot.path[0];
  }
  if (bot.squadRejoin) {
    if (!squadControlled || bot.isLeader || bot.cover || deploymentTurn || gap(actor, bot.squadRejoin) < .65) {
      nav.cancelRejoin?.();
      bot.squadRejoin = undefined;
      bot.squadObstructionAt = undefined;
    } else if (now + 1e-8 >= actor.walkAt) {
      const goal = bot.squadRejoin;
      const route = nav.rejoinPath?.(goal);
      if (route !== undefined) {
        bot.squadRejoin = undefined;
        bot.nextSquadRejoin = now + 1;
        if (route.length && gap(route.at(-1)!, goal) < .45
          && (!defending || !nav.atObjective || squad!.deployed.has(actor) || staysInside(actor, route, nav.atObjective))) {
          bot.path = route;
          bot.rejectedRejoin = undefined;
          bot.squadProgress = undefined;
          bot.squadObstructionAt = undefined;
          bot.escapePoint = undefined;
          bot.blocked = 0;
        } else bot.rejectedRejoin = goal;
      }
    }
  }
  if (squadControlled && !bot.cover && bot.path.length) {
    destination = bot.path[0];
    bot.state = 'follow';
  }
  const followAdvance = squad?.advanceUnderContact && (bot.isLeader ? !deploymentTurn : gap(actor, squad.leader) > 24);
  if (!clearing && squadControlled && !individualDeployment && (!squad!.contactDeployment || followAdvance) && !bot.squadDeployment && !bot.path.length
    && (squad!.phase === 'march' && (!squad!.idleShelter || bot.isLeader)
      || !squad!.idleShelter && !squad!.deployed.has(actor) && gap(actor, squad!.anchor ?? squad!.leader) > 30)) {
    if (bot.cover && now >= Math.max(bot.holdCoverUntil, bot.isLeader && now >= 30 ? squad!.leaderHoldUntil : 0)) releaseShelter(bot, now);
    if (!bot.cover) {
      if (now + 1e-8 >= actor.walkAt) bot.squadWaypoint = formationPoint(actor, squad!, arena);
      destination = bot.squadWaypoint;
      if (destination) bot.state = 'approach';
    }
  } else bot.squadWaypoint = undefined;

  if (clearing) {
    destination = buildingSearchStep(actor, squad!, arena, nav, now);
  } else if (orderedRush) {
    if (bot.cover) releaseShelter(bot, now);
    bot.seekingEmergencyCover = false;
    bot.entry = undefined;
    if (memberMarch) {
      if (memberOrderArrived(squad!, actor)) {
        bot.path = [];
        destination = undefined;
      } else {
        if (!bot.path.length && now >= actor.walkAt && now >= bot.nextPlan) {
          const order = squad!.playerOrder!;
          const failures = order.failed?.get(actor) ?? 0;
          const goal = failures % 2 && squad!.command!.contains ? squad!.command!.point : memberGoal!;
          const direct = gap(actor, goal) <= 28 && arena.botSegment(actor, goal, false, true);
          const route = direct ? [goal] : nav.rejoinPath?.(goal, true);
          if (route?.length) {
            bot.path = route;
            if (goal !== memberGoal && gap(route.at(-1)!, memberGoal!) <= 8 && arena.botSegment(route.at(-1)!, memberGoal!)) bot.path.push(memberGoal!);
            const end = bot.path.at(-1)!;
            const snapped = gap(end, memberGoal!) > 1 || squad!.command!.contains?.(end) === false;
            if (snapped) order.resolved?.set(actor, end);
            if (!snapped || actor === squad!.leader) order.report?.(true, snapped ? end : undefined);
            if (!snapped || actor === squad!.leader) order.report = undefined;
          } else if (route) {
            order.failed?.set(actor, failures + 1);
            bot.nextPlan = now + .6;
          }
        }
        destination = bot.path[0];
        if (destination) bot.state = 'follow';
      }
    } else if (orderedEntry && squad!.phase !== 'march') {
      if (!bot.path.length && now >= actor.walkAt && now >= bot.nextPlan) {
        const goal = assignedBuilding ?? squad!.command!.point;
        const route = arena.botSegment(actor, goal, false, true) ? [goal] : nav.rejoinPath?.(goal);
        if (route?.length) bot.path = route;
        else if (route) bot.nextPlan = now + .5;
      }
      destination = bot.path[0];
    } else if (!bot.path.length && now >= actor.walkAt) {
      destination = bot.squadWaypoint = formationPoint(actor, squad!, arena);
    }
  }
  if (destination?.doorway && destination === bot.path[0] && bot.path[1]
    && passedDoorway(actor, destination, bot.path[1], arena.botSegment)) {
    bot.path.shift();
    destination = bot.path[0];
  }
  const roadExposed = onRoad && (!bot.cover || bot.state === 'cover');
  const visibleTarget = actor.seesPlayer ? bot.sighting?.point : undefined;
  const seesSquadTarget = squad && visibleTarget && bot.observed !== 'vehicle'
    && gap(actor, visibleTarget) <= cqbEngagement.squadSight;
  let closeAim: Vector3 | undefined;
  if (visibleTarget && gap(actor, visibleTarget) <= immediateThreatRange
    && Math.abs(visibleTarget.y - actor.y) < 2.4) {
    const from = at(actor, eyeHeight(bot) - .13);
    const ray = visibleTarget.clone().sub(from);
    const distance = ray.length();
    if (distance > .01 && canFire(from, ray.multiplyScalar(1 / distance), distance + .03)) {
      closeAim = visibleTarget;
      bot.entry = undefined;
      if (!bot.closeEngagement) bot.readyAt = Math.min(now, bot.readyAt);
    }
  }
  bot.closeEngagement = Boolean(closeAim);
  const movingTarget = destination && visibleTarget && (seesSquadTarget || gap(actor, visibleTarget) <= cityEngagementRange)
    && !bot.entry && (orderedRush || clearing || !actor.recovering && (bot.seekingEmergencyCover || bot.suppressedUntil <= now && (!underFire || bot.state === 'cover')))
    ? visibleTarget : undefined;
  const exposedContact = nav.objective && !defending && !roadExposed && !movingTarget && visibleTarget && nearbyEnemy && !underFire
    && !actor.recovering && !bot.entry && (!bot.cover || bot.state === 'cover') ? visibleTarget : undefined;
  if (exposedContact && now >= bot.nextOpenFire) {
    const muzzle = at(actor, eyeHeight(bot) - .13);
    const ray = exposedContact.clone().sub(muzzle);
    const range = ray.length();
    const clear = range > .01 && canFire(muzzle, ray.multiplyScalar(1 / range), range + .03);
    bot.nextOpenFire = now + (clear ? 3.2 : .35);
    if (clear) bot.openFireUntil = now + .75;
  }
  const openFire = Boolean(!clearing && !orderedRush && !bot.seekingEmergencyCover && exposedContact && now < bot.openFireUntil);
  if (openFire) destination = undefined;
  if (bot.escapePoint && gap(actor, bot.escapePoint) < .12) {
    bot.escapePoint = undefined;
    bot.movementProgress = undefined;
  }
  const loop = bot.loopRecovery;
  if (loop?.escape && now < loop.until && !defending && !underFire && !actor.seesPlayer && !actor.recovering) {
    const forward = nav.objective ?? destination ?? known ?? loop.avoid;
    bot.escapePoint = escapeWaypoint(actor, forward, arena, undefined, loop.recent, nav.vehicleRisk);
    loop.escape = false;
  }
  if (bot.escapePoint && !openFire && !actor.recovering && (!underFire || destination)) destination = bot.escapePoint;
  if (!orderedRush && closeAim && !bot.seekingEmergencyCover) destination = undefined;
  if (!orderedRush && bot.rocketAim && now - bot.rocketAim.seen < .05 && visibleTarget && bot.observed === 'vehicle'
    && !bot.seekingEmergencyCover && !underFire) destination = undefined;
  if (destination && gap(actor, destination) > .15) {
    signalMovement();
    confirmStallRetry(bot, now);
  } else if (defending || squadControlled && squad!.phase !== 'march') {
    bot.movementIntentUntil = 0;
    if (squadControlled && !bot.path.length) bot.stall = undefined;
  }
  if (closeAim) bot.stationaryFireUntil = now + 1.45;

  const freeToFire = !underFire && bot.threatUntil <= now;
  const coverRun = bot.state === 'cover';
  const marchGoal = bot.path.at(-1) ?? (squad?.phase === 'march' ? squad.command?.point : bot.squadWaypoint);
  const longMarch = Boolean(marchGoal && gap(actor, marchGoal) > 18)
    || Boolean(arena.map === 'encounter' && squad?.phase === 'march' && squad.command && gap(actor, squad.command.point) > 18)
    || Boolean(destination && gap(actor, destination) > 18);
  const running = Boolean(destination && (longMarch || orderedRush || clearing || coverRun || bot.state === 'flank' || bot.state === 'advance' || bot.state === 'evade'));
  if (destination && coverRun && bot.cover && !bot.entryUsed && bot.path.length === 1 && gap(actor, bot.cover.hide) < 3.05
    && gap(actor, bot.cover.hide) > .65 && Math.abs(actor.y - bot.cover.hide.y) < .18
    && arena.botSegment(actor, bot.cover.hide)) {
    bot.entry = { kind: coverLevel(bot.cover.height) === 'low' ? 'dive' : 'slide', started: now };
    bot.entryUsed = true;
    actor.burstLeft = 0;
  }
  if (bot.entry && now - bot.entry.started >= .58) bot.entry = undefined;
  const entryPose = bot.entry ? Math.sin(Math.PI * Math.min(1, (now - bot.entry.started) / .58)) : 0;
  bot.divePose = bot.entry?.kind === 'dive' ? entryPose : 0;
  bot.slidePose = bot.entry?.kind === 'slide' ? entryPose : 0;
  const poseRate = Math.min(1, dt * 7);
  const shelter = !coverRun ? bot.cover : undefined;
  const level = shelter && coverLevel(shelter.height);
  const resting = Boolean(shelter && bot.state === 'hide' && !closeAim);
  const movingFire = movingTarget && !bot.entry;
  const holdingShot = defending && bot.cover && bot.state !== 'cover' && gap(actor, bot.cover.hide) <= .2;
  const returnFire = nav.objective && actor.seesPlayer && (holdingShot || !roadExposed && (!bot.cover || openFire) && !destination)
    && !underFire && !actor.recovering;
  const openingShot = seesSquadTarget && !destination && !bot.cover && !bot.entry && (!underFire || bot.seekingEmergencyCover);
  const aiming = Boolean(closeAim || returnFire || openingShot || movingFire || shelter?.canPeek && (bot.state === 'aim' || bot.state === 'burst'));
  if (shelter) {
    bot.coverRestYaw = shelter.backYaw;
    bot.coverRestHeight = shelter.height;
  }
  bot.aimPose = MathUtils.damp(bot.aimPose, Number(aiming), 9, dt);
  bot.backPose = MathUtils.damp(bot.backPose, Number(resting), 7, dt);
  bot.seated = MathUtils.damp(bot.seated, Number(resting && level === 'low'), 8, dt);
  bot.crouch = MathUtils.damp(bot.crouch, Number(resting && level === 'medium' || aiming && level === 'low'
    || !bot.cover && (defending || underFire || bot.seekingEmergencyCover && !destination
      || onRoad && inCombat && !destination)), 8, dt);
  bot.sprint += (Number(running) - bot.sprint) * poseRate;
  if (now + 1e-8 >= actor.walkAt) {
    actor.walkAt = now + .05;
    actor.poseInterval = .05;
    actor.poseAt = now;
    Object.assign(actor.previous, actor.next);
    actor.moving = false;
    const formationMove = destination && destination === bot.squadWaypoint ? destination : undefined;
    const nearby = (nav.nearbyActors?.(actor, 1.4) ?? bots).filter(other => other !== actor && other.health.hp > 0
      && (other.cqb.team !== bot.team || formationMove && !bot.isLeader && other.cqb.squadId === bot.squadId
        && (other.cqb.isLeader || gap(other, formationMove) + .14 < gap(actor, formationMove)))
      && Math.abs(actor.x - other.x) < 1.4 && Math.abs(actor.z - other.z) < 1.4
      && Math.abs(actor.y - other.y) < .8);
    const overlap = nearby.find(other => Math.hypot(actor.x - other.x, actor.z - other.z) < .48);
    const crossingDoorway = destination?.doorway && squad?.phase === 'march';
    const orderedIndoor = !memberMarch && squad?.playerOrder && squad.command?.kind === 'deploy' && squad.phase !== 'march';
    const contains = defending && (orderedIndoor || !crossingDoorway && !bot.seekingEmergencyCover && !(squad && !bot.isLeader && squad.deployed.has(actor)))
      ? nav.atObjective : undefined;
    if (destination) {
      const span = gap(actor, destination);
      const progress = bot.movementProgress;
      if (!progress || gap(progress.goal, destination) > 1 || span + .18 < progress.best) {
        bot.movementProgress = { goal: destination, best: span, since: now };
      }
      const stalled = span > .23 && now - bot.movementProgress!.since >= 1.05;
      const basePace = bot.state === 'hide' ? 2.1
        : bot.state === 'approach' ? controls.walk : controls.jog;
      const crouched = bot.crouch > .5 || bot.seated > .5;
      const wantedPace = running ? controls.sprint : basePace * (crouched ? movementPace.kneeling : movementPace.standing);
      const pace = formationMove && !bot.isLeader && squad && squad.phase === 'march'
        ? Math.min(wantedPace, Math.max(.65, span * 3.2)) : wantedPace;
      const fraction = Math.min(1, pace * .05 / Math.max(.001, span));
      const next = at(actor, 0).lerp(destination, fraction);
      const terrainStep = arena.map !== 'cqb' && Math.abs(actor.y - arena.botGround(actor.x, actor.z)) < .18
        && Math.abs(destination.y - arena.botGround(destination.x, destination.z)) < .18;
      if (terrainStep) next.y = arena.botGround(next.x, next.z);
      const slot = squad?.orderedById.get(actor);
      const predecessor = formationMove && !bot.isLeader && squad ? columnPredecessor(actor, squad) : undefined;
      const predecessorBlocked = predecessor?.cqb.squadObstructionAt !== undefined
        && now - predecessor.cqb.squadObstructionAt >= squadRejoinDelay;
      const spacing = formationMove && !bot.isLeader && squad?.phase === 'march' && slot !== undefined
        && squad.members.some(other => other !== actor
          && (other === squad.leader || (squad.orderedById.get(other) ?? Infinity) < slot)
          && Math.abs(actor.y - other.y) < .8 && gap(next, other) < 1.05 && gap(next, other) < gap(actor, other));
      const blocking = nearby.find(other => !clearsBot(actor, next, other));
      const obstacle = blocking ?? (span < .05 ? overlap : undefined);
      const clear = (!contains || contains(next)) && arena.botSegment(actor, next);
      const direct = !spacing && !obstacle && clear ? next : undefined;
      const step = direct ?? (!spacing && obstacle && bot.blocked < .4
        ? localBypass(actor, obstacle, nearby, arena, Math.min(.14, pace * .05), contains) : undefined);
      const canStep = step && (!stalled || direct && gap(step, destination) < span - .01);
      const following = formationMove && !bot.isLeader && squad;
      const advancing = canStep && gap(step, destination) < span - .015;
      if (following && !advancing && (!clear || !spacing || predecessorBlocked)) {
        bot.squadObstructionAt ??= now;
        if (!bot.squadRejoin && nav.rejoinPath && now >= bot.nextSquadRejoin
          && now - bot.squadObstructionAt + 1e-8 >= squadRejoinDelay) {
          bot.squadRejoin = trailRejoin(actor, squad, predecessorBlocked) ?? destination;
          bot.recoveries++;
        }
      } else if (!bot.squadRejoin) bot.squadObstructionAt = undefined;
      if (canStep) {
        const dx = step.x - actor.x, dz = step.z - actor.z;
        const traveled = Math.hypot(dx, dz);
        actor.x = step.x; actor.y = step.y; actor.z = step.z;
        actor.moving = traveled > .01;
        const stepLength = running ? gaitStep.sprint : crouched ? gaitStep.kneel
          : basePace <= controls.walk ? gaitStep.walk : gaitStep.jog;
        actor.gait += traveled * Math.PI / stepLength;
        if (actor.moving) actor.yaw = Math.atan2(-dx, -dz);
        if (direct && bot.path[0] === destination && fraction === 1) bot.path.shift();
        bot.blocked = direct ? 0 : bot.blocked + .05;
        if (advancing) bot.obstructionRecovery = undefined;
      } else if (!spacing && !following
        && ((bot.blocked += .05) >= .60 || stalled) && now >= bot.recoverRouteAt
        && routes.take(bot, stalled ? 'stalled' : 'blocked')) {
        bot.recoveries++;
        bot.recoverRouteAt = now + .45;
        bot.movementProgress = undefined;
        const goal = bot.path.at(-1) ?? destination;
        const blockedLeg = !clear && !destination.doorway && !destination.stair && gap(actor, destination) > .9
          ? at(actor, 0).lerp(destination, .8 / gap(actor, destination)) : undefined;
        const previousRecovery = bot.obstructionRecovery;
        const recovery = previousRecovery && gap(goal, previousRecovery.goal) < .5 ? previousRecovery
          : { goal, avoid: blocking ?? blockedLeg, until: now + 2.4 };
        bot.obstructionRecovery = recovery;
        const reroute = nav.path(actor, recovery.goal, recovery.avoid);
        if (reroute.length && (!defending || nav.atObjective && staysInside(actor, reroute, nav.atObjective))) {
          bot.path = reroute;
          bot.obstructionRecovery = undefined;
        } else if (now >= recovery.until) {
          bot.obstructionRecovery = undefined;
          bot.escapePoint = escapeWaypoint(actor, destination, arena, contains, [], nav.vehicleRisk);
          if (formationMove && bot.isLeader && squad) {
            const previous = bot.failedSquadLeg;
            if (!bot.escapePoint || previous && now - previous.at < 5 && gap(previous.point, destination) < 2) {
              squad.path = [];
              squad.cursor = 0;
              squad.avoid = destination;
              squad.nextRoute = now + .35;
            }
            bot.failedSquadLeg = { point: destination, at: now };
          }
          bot.nextInvestigation = now;
          if (coverRun) {
            releaseShelter(bot, now);
            if (squad) { squad.deployed.delete(actor); if (squad.phase === 'hold') squad.phase = 'deploy'; }
          }
          else if (!bot.cover) bot.path = [];
          else if (bot.state !== 'hide') {
            bot.state = 'hide';
            bot.readyAt = now + .6;
          }
        }
        bot.blocked = 0;
      }
    } else if (overlap) {
      const step = localBypass(actor, overlap, nearby, arena, .1, contains);
      if (step) {
        const traveled = Math.hypot(step.x - actor.x, step.z - actor.z);
        actor.x = step.x; actor.y = step.y; actor.z = step.z;
        actor.moving = true;
        actor.gait += traveled * Math.PI / gaitStep.walk;
      }
    }
    if (!destination) { bot.movementProgress = undefined; bot.squadObstructionAt = undefined; bot.obstructionRecovery = undefined; }
    Object.assign(actor.next, { x: actor.x, y: actor.y, z: actor.z, yaw: actor.yaw,
      gait: actor.gait, stride: Number(actor.moving) });
  }

  let shot: Vector3 | undefined;
  if (actor.rifle.reloadAt !== null && !bot.cover && !destination) bot.state = 'reload';
  const muzzle = at(actor, eyeHeight(bot) - .13);
  const atPeek = bot.cover?.canPeek && bot.state !== 'hide' && !coverRun && gap(actor, bot.cover.peek) < .14;
  if (atPeek && !bot.peekUntil) {
    bot.peekUntil = now + 1.5;
    bot.readyAt = Math.max(bot.readyAt, now + .18);
  }
  const runningAim = movingFire && (!roadExposed || actor.moving) ? movingTarget : undefined;
  const emergencyFire = bot.seekingEmergencyCover && !destination && visibleTarget
    && gap(actor, visibleTarget) <= cityEngagementRange;
  const stationaryAim = !actor.recovering
    && (returnFire || openingShot || emergencyFire || (atPeek && !bot.entry && freeToFire && bot.aimPose >= .76)) ? visibleTarget : undefined;
  const switchFromSuppression = now < bot.suppressionRetargetUntil && freeToFire && !actor.recovering
    && (atPeek || !bot.cover && !destination) ? visibleTarget : undefined;
  const directFireAt = closeAim || runningAim || stationaryAim || switchFromSuppression;
  const lastKnown = bot.sighting && now - bot.sighting.seenAt <= 8 ? bot.sighting.point : undefined;
  const marchingFire = squad?.checkpointMission && squad.phase === 'march' && destination && actor.moving;
  const suppressAt = !clearing && !directFireAt && !actor.seesPlayer && lastKnown && bot.observed !== 'vehicle'
    && freeToFire && !actor.recovering && !running && !bot.entry
    && (atPeek || !bot.cover && (!destination || marchingFire)) && gap(actor, lastKnown) <= cqbEngagement.range ? lastKnown : undefined;
  const fireAt = directFireAt || suppressAt;
  const selection = suppressAt ? 'last-known' : directFireAt ? bot.observed : undefined;
  if (bot.fireContact !== selection) {
    const previous = bot.fireContact;
    bot.fireContact = selection;
    bot.fireContactAt = now;
    actor.burstLeft = 0;
    if (directFireAt && (previous !== undefined || switchFromSuppression)) bot.fireContactAt = now - .375;
    if (switchFromSuppression) bot.readyAt = Math.min(now, bot.readyAt);
  }
  if (bot.role === 'marksman' && fireAt) {
    if (now >= bot.laserAt) {
      bot.laserAt = now + .12;
      const direction = fireAt.clone().sub(muzzle).normalize();
      const distance = arena.shotDistance(muzzle, direction, 500) ?? 500;
      bot.laser = { origin: muzzle.clone(), end: muzzle.clone().addScaledVector(direction, distance) };
    }
  } else {
    bot.laser = undefined;
    bot.laserAt = 0;
  }
  if (fireAt) {
    const direction = fireAt.clone().sub(muzzle).normalize();
    actor.yaw = Math.atan2(-direction.x, -direction.z);
    actor.next.yaw = actor.yaw;
    const launcher = suppressAt || closeAim && bot.observed !== 'vehicle' ? undefined : actor.launcher;
    if (!running && launcher && now >= bot.rocketAt && now >= bot.readyAt && actor.rifle.reloadAt === null) {
      const center = fireAt.clone();
      const dx = center.x - muzzle.x, dz = center.z - muzzle.z;
      const span = Math.hypot(dx, dz);
      let count = Number(bot.team === 'hostile' && playerAlive && gap(arena.position, center) < rocketBlastRadius);
      for (const other of bots) {
        if (count >= 2) break;
        if (other.health.hp > 0 && other.cqb?.team !== bot.team && gap(other, center) < rocketBlastRadius
          && sight(arena, center, at(other, .9))) count++;
      }
      const vehicle = bot.observed === 'vehicle' ? arena.vehicleTarget : undefined;
      if ((vehicle || count >= 2) && span > .1 && span <= cqbEngagement.range) {
        const lift = rocketDrop(span);
        const midpoint = muzzle.clone().lerp(center, .5);
        midpoint.y += lift * .25;
        const terminal = center.clone().sub(midpoint);
        const terminalLength = terminal.length();
        if (sight(arena, muzzle, midpoint) && terminalLength > .01 && arena.shotDistance(midpoint,
          terminal.divideScalar(terminalLength), terminalLength, vehicle?.handle) === null) {
          if (vehicle) {
            if (bot.rocketAim?.handle !== vehicle.handle) bot.rocketAim = { handle: vehicle.handle, started: now, seen: now };
            bot.rocketAim.seen = now;
            actor.rifle = launcher;
            actor.burstLeft = 0;
            nav.onVehicleRocketAim?.(vehicle.handle, muzzle);
            if (now < bot.rocketAim.started + .75) return;
          } else if (now < bot.fireContactAt + .75) return;
          launcher.reset();
          if (launcher.step(now, dt, false, true)) {
            actor.rifle = launcher;
            actor.burstLeft = 0;
            bot.suppressionBurst = false;
            bot.rocketAt = now + 60;
            bot.rocketReturnAt = now + .4;
            bot.rocketAim = undefined;
            actor.shotUntil = now + .12;
            if (!destination) bot.stationaryFireUntil = now + 1.45;
            launcher.kick(now);
            fire(muzzle, center.add(new Vector3(0, lift, 0)).sub(muzzle).normalize(), bot.observedActor);
            return;
          }
        }
      }
    }
    const span = muzzle.distanceTo(fireAt);
    const wall = suppressAt ? arena.shotDistance(muzzle, direction, span) ?? span : span;
    const safeDistance = suppressAt ? wall - .07 : span + .03;
    if (now >= bot.fireContactAt + .375 && (bot.observed !== 'vehicle' || !arena.vehicleTarget?.explosiveOnly)
      && safeDistance > (suppressAt ? 2 : 0) && canFire(muzzle, direction, safeDistance)) {
      if (!actor.burstLeft && now >= bot.readyAt) {
        const gunner = actor.rifle.id === 'm250';
        bot.suppressionBurst = orderedRush || Boolean(suppressAt) || gunner || Boolean(priority && bot.observedActor === priority) || Math.random() < .30;
        actor.burstLeft = suppressAt ? gunner ? 14 : 3 : bot.suppressionBurst ? gunner ? 30 + Math.floor(Math.random() * 171) : 100 : 3;
      }
      if (actor.burstLeft) shot = direction;
    }
  }
  const continuingAfterReload = !actor.recovering && bot.suppressionBurst && bot.cover
    && freeToFire && (actor.rifle.ammo === 0 || actor.rifle.reloadAt !== null
      || bot.aimPose < .76 || (bot.state === 'aim' && !atPeek) || (atPeek && now < bot.peekUntil));
  if (!shot && !continuingAfterReload) { actor.burstLeft = 0; bot.suppressionBurst = false; }
  if (actor.rifle.step(now, dt, Boolean(shot), Boolean(shot && !actor.rifle.automatic)) && shot) {
    spreadBotShot(shot, actor.rifle.spread, actor.burstLeft > 3, bot.role === 'marksman', Boolean(nav.night),
      running && actor.moving && fireAt ? muzzle.distanceTo(fireAt) : undefined);
    actor.rifle.kick(now, 'standing', running && actor.moving ? 2 : 1);
    actor.shotUntil = now + .08;
    if (suppressAt || switchFromSuppression) bot.suppressionRetargetUntil = now + 1.5;
    if (!destination) bot.stationaryFireUntil = now + 1.45;
    fire(muzzle, shot.normalize(), suppressAt ? undefined : bot.observedActor);
    if (--actor.burstLeft === 0) {
      bot.readyAt = now + (bot.suppressionBurst ? .7 : 1.3);
      bot.suppressionBurst = false;
      if (!closeAim && !running && !(openFire && coverRun)) bot.state = 'hide';
    } else if (!closeAim && !running && !(openFire && coverRun)) bot.state = 'burst';
  } else if (atPeek && !shot && now >= bot.peekUntil) {
    bot.state = 'hide';
    bot.readyAt = now + .6;
  }
}
