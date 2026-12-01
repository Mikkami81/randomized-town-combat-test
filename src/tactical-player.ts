import { Vector3 } from 'three';
import type { Arena } from './arena';
import type { Enemy, RangeCombat } from './combat';
import { grenade, isUtility, rocketBlastRadius, rocketDrop, stanceMotion } from './config';
import type { Player } from './player';
import { buildingDefensePosts, buildingWatchTime, type BuildingPost } from './building-defense';
import { insideCheckpoint } from './checkpoint';
import { passedDoorway } from './building-navigation';
import type { NavPoint, RouteSearch } from './cqb-navigation';
import type { PlayerShotPose } from './player-shot';
import { coverThreats, exposedCoverThreat } from './cover-safety';
import { tacticalCoverHeight } from './cover';

type Point = { x: number; y: number; z: number };
export type TacticalPlayerDebug = { position: Point; route: Point[]; aim?: { origin: Point; target: Point } };
type Fire = { fireHeld: boolean; firePressed: boolean; tossGrenade: boolean };

export class TacticalPlayer {
  active = false;
  private route: NavPoint[] = [];
  private hasAim = false;
  private explosiveCheckAt = 0;
  private ordnance?: { slot: number; target: Enemy; direction: Vector3; selectedAt: number };
  private restoreSlot?: number;
  private target?: Enemy;
  private seekAt = 0;
  private coverAt = 0;
  private safetyAt = 0;
  private threats: Point[] = [];
  private observedThreats: Point[] = [];
  private nextWatch = 0;
  private watchPost?: BuildingPost;
  private watchPlan?: { posts: BuildingPost[]; search?: RouteSearch; building: NonNullable<ReturnType<Arena['buildingAt']>> };
  private manualGoal?: Point;
  private manualRetries = 0;
  private reportBlocked?: () => void;
  private rejectedPost?: { point: Point; until: number };
  private previousPost?: Point;
  private readonly lastKnown = new Vector3();
  private lastSeen = -Infinity;
  private readonly spot = new Vector3();
  private readonly sight = new Vector3();
  private progressAt = 0;
  private bestRemaining = Infinity;
  private readonly head = new Vector3();
  private readonly shot = { anchor: new Vector3(), origin: new Vector3(), muzzle: new Vector3(), direction: new Vector3() };

  clearOrder() {
    this.route = [];
    this.watchPost = this.previousPost = this.watchPlan = undefined;
    this.manualGoal = this.rejectedPost = undefined;
    this.manualRetries = 0;
    this.reportBlocked = undefined;
    this.nextWatch = 0;
    this.hasAim = false;
    this.target = this.ordnance = undefined;
    this.seekAt = this.coverAt = this.explosiveCheckAt = 0;
    this.safetyAt = 0;
    this.threats = this.observedThreats = [];
    this.lastSeen = -Infinity;
  }

  release(combat: RangeCombat) {
    if (this.restoreSlot !== undefined) combat.selectSlot(this.restoreSlot);
    this.restoreSlot = undefined;
    this.clearOrder();
  }

  private equip(combat: RangeCombat, slot: number) {
    if (slot < 0 || slot === combat.activeSlot) return;
    this.restoreSlot ??= combat.activeSlot;
    combat.selectSlot(slot);
  }

  order(player: Player, goal: Point, combat: RangeCombat, reportBlocked?: () => void) {
    const route = combat.tacticalPlayerRoute(player.arena, goal);
    if (!route.length) return false;
    this.route = route;
    this.watchPost = this.previousPost = this.watchPlan = undefined;
    this.manualGoal = { ...goal };
    this.manualRetries = 0;
    this.reportBlocked = reportBlocked;
    this.coverAt = combat.time;
    this.nextWatch = 0;
    this.bestRemaining = Infinity;
    this.progressAt = combat.time;
    player.cover.detach();
    return true;
  }

  step(player: Player, combat: RangeCombat, fire: Fire) {
    const { arena, keys } = player;
    const { position } = arena;
    keys.clear();
    player.tacticalMoveYaw = player.tacticalMoveDistance = undefined;
    player.tacticalRun = false;
    fire.fireHeld = fire.firePressed = fire.tossGrenade = false;
    this.hasAim = false;
    const now = combat.time;
    const eye = this.shot.anchor.copy(position);
    eye.add(this.headOffset(player));
    if (now >= this.seekAt || this.target && this.target.health.hp <= 0) {
      this.seekAt = now + .18;
      this.target = this.chooseTarget(arena, combat, eye);
    }
    const target = this.target;
    const visible = !!target && target.health.hp > 0 && this.visible(arena, eye, target);
    if (visible) {
      this.lastKnown.copy(this.spot);
      this.lastSeen = now;
      if (this.watchPost) this.nextWatch = now + buildingWatchTime;
    }
    if (!this.manualGoal && now >= this.safetyAt) {
      this.safetyAt = now + .55;
      this.threats = coverThreats([
        visible ? this.lastKnown.clone() : undefined,
        ...combat.playerCoverContacts.filter(contact => now - contact.at <= 5).map(contact => contact.point),
        ...this.observedThreats,
        ...combat.teamReports('friendly').filter(report => now - report.seenAt < 4 && eye.distanceTo(report.point) < 100)
          .map(report => report.point),
      ]);
      const post = this.watchPost;
      const exposedPost = post && exposedCoverThreat(arena, post.point,
        tacticalCoverHeight(post.block.y + post.block.height / 2 - post.point.y), this.threats);
      if (exposedPost || player.cover.exposedTo(this.threats)) {
        if (post) this.rejectedPost = { point: post.point, until: now + 5 };
        this.watchPost = this.watchPlan = undefined;
        this.route = [];
        this.coverAt = now;
        player.cover.detach();
      }
    }

    const reached = (next: NavPoint) => next.doorway
      ? passedDoorway(position, next, this.route[1], arena.botSegment)
      : next.stair || this.route[1]?.stair
        ? Math.hypot(position.x - next.x, position.z - next.z) < .10 && Math.abs(position.y - next.y) < .28
        : Math.hypot(position.x - next.x, position.y - next.y, position.z - next.z) < .48
          && (!arena.layout?.plannedGround || !this.route[1]
            || Math.hypot(position.x - next.x, position.z - next.z) < .10 || arena.botSegment(position, this.route[1]));
    const navigating = this.route.length > 0;
    while (this.route[0] && reached(this.route[0])) {
      this.route.shift();
      this.bestRemaining = Infinity;
      this.progressAt = now;
    }
    if (navigating && !this.route.length) {
      this.manualGoal = this.reportBlocked = undefined;
      if (this.watchPost) {
        this.nextWatch = now + buildingWatchTime;
        player.cover.attachTactical(1.25, this.watchPost.block, this.threats);
      }
    }
    if (!this.route.length && !this.manualGoal) this.stepWatch(player, combat, visible);
    const next = this.route[0];
    if (next) {
      const horizontal = Math.hypot(next.x - position.x, next.z - position.z);
      const remaining = Math.hypot(horizontal, next.y - position.y);
      if (remaining + .075 < this.bestRemaining) {
        this.bestRemaining = remaining;
        this.progressAt = now;
      }
      if (now - this.progressAt > 2.5) this.recoverRoute(player, combat);
      else {
        player.tacticalMoveYaw = Math.atan2(position.x - next.x, position.z - next.z);
        player.tacticalMoveDistance = horizontal;
        const end = this.route.at(-1)!;
        player.tacticalRun = !next.stair && !next.doorway && (horizontal > 2.5
          || !this.route[1]?.stair && Math.hypot(end.x - position.x, end.z - position.z) > 3);
        keys.add('forward');
        if (!visible) player.yaw = player.tacticalMoveYaw;
      }
    }

    const firearm = combat.tacticalFirearmSlot();
    if (!visible || this.ordnance && (this.ordnance.target !== target || !this.blastSafe(combat, eye, target))) {
      this.ordnance = undefined;
    }
    if (visible && !this.ordnance && now >= this.explosiveCheckAt && !player.vaulting && !next?.stair) {
      this.explosiveCheckAt = now + 1;
      this.ordnance = this.chooseOrdnance(arena, combat, target, eye, firearm < 0);
    }
    if (next?.stair) this.ordnance = undefined;
    const ordnance = this.ordnance;
    if (visible && ordnance) {
      this.equip(combat, ordnance.slot);
      keys.delete('forward');
      player.tacticalRun = false;
      this.progressAt = now;
    }
    else if (visible && (!combat.armed || combat.rifle.id === 'rpg7' || combat.rifle.id === 'm67' || isUtility(combat.rifle.id))) {
      this.equip(combat, firearm);
    }
    const rifle = combat.rifle;
    const armed = combat.armed && !isUtility(rifle.id) && (ordnance || rifle.id !== 'm67' && rifle.id !== 'rpg7');
    player.setAiming(Boolean(armed && visible));
    if (!visible || !armed) return;
    if (rifle.id !== 'm67' && rifle.ammo === 0) rifle.reload(now);
    if (ordnance && rifle.id === 'm67') this.shot.direction.copy(ordnance.direction);
    else {
      this.shot.direction.copy(this.spot);
      if (ordnance && rifle.id === 'rpg7') this.shot.direction.y += rocketDrop(this.spot.distanceTo(eye));
      this.shot.direction.sub(eye).normalize();
    }
    player.yaw = Math.atan2(-this.shot.direction.x, -this.shot.direction.z);
    player.pitch = Math.asin(this.shot.direction.y);
    this.hasAim = true;
    this.shot.origin.copy(eye);
    this.shot.muzzle.copy(eye).addScaledVector(this.shot.direction, .32);
    if (ordnance && now - ordnance.selectedAt < .4) return;
    if (ordnance && rifle.id === 'm67') {
      const landing = combat.grenadePreview(arena, ordnance.direction).at(-1);
      if (!landing || Math.hypot(landing.x - target.x, landing.y - target.y, landing.z - target.z) >= 3) {
        this.ordnance = undefined;
        return;
      }
      combat.primeGrenade();
      fire.tossGrenade = combat.grenadeArmed;
      this.ordnance = undefined;
      return;
    }
    if (ordnance && rifle.id === 'rpg7' && (!player.canFire || rifle.reloadAt !== null || combat.explosiveCooldown > 0)) return;
    fire.fireHeld = rifle.ammo > 0;
    fire.firePressed = fire.fireHeld;
    if (ordnance && fire.fireHeld) this.ordnance = undefined;
  }

  private recoverRoute(player: Player, combat: RangeCombat) {
    this.route = [];
    if (this.manualGoal) {
      if (this.manualRetries++ < 2) {
        this.route = combat.tacticalPlayerRoute(player.arena, this.manualGoal);
        this.bestRemaining = Infinity;
        this.progressAt = combat.time;
      }
      if (!this.route.length) {
        this.reportBlocked?.();
        this.reportBlocked = undefined;
      }
    } else if (this.watchPost) {
      this.rejectedPost = { point: this.watchPost.point, until: combat.time + buildingWatchTime };
      this.watchPost = undefined;
      this.coverAt = combat.time;
    }
  }

  private stepWatch(player: Player, combat: RangeCombat, visible: boolean) {
    const { arena } = player;
    const now = combat.time;
    if (!this.watchPlan) {
      if (now < this.coverAt) return;
      this.coverAt = now + 4;
      const building = arena.buildingAt?.(arena.position);
      const threat = this.threats[0] ?? (now - this.lastSeen < 8 ? this.lastKnown : undefined);
      if (!building) {
        if (this.threats.length) this.seekNearbyShelter(player, now, 5);
        return;
      }
      if (this.watchPost && now < this.nextWatch && (visible || !threat)) {
        this.coverAt = Math.min(this.coverAt, this.nextWatch);
        return;
      }
      const posts = buildingDefensePosts(arena, arena.position, building, threat, this.watchPost?.point, candidate =>
        Boolean(this.rejectedPost && now < this.rejectedPost.until && this.near(candidate, this.rejectedPost.point)
          || this.previousPost && now < this.nextWatch && this.near(candidate, this.previousPost))
        || combat.targets.some(actor => actor.cqb.team === 'friendly' && actor.health.hp > 0
          && [actor, actor.cqb.cover?.hide, actor.cqb.squadDeployment?.hide].some(point => point && this.near(candidate, point))), this.threats)
        .filter(post => !this.watchPost || !threat || post.seesEnemy || now >= this.nextWatch);
      const countByRank = new Map<number, number>();
      this.watchPlan = {
        posts: posts.filter(post => {
          const bucket = post.rank * 2 + Number(post.seesEnemy);
          const count = countByRank.get(bucket) ?? 0;
          countByRank.set(bucket, count + 1);
          return count < 3;
        }),
        building,
      };
    }
    const plan = this.watchPlan;
    const post = plan.posts[0];
    if (!post) {
      this.watchPlan = undefined;
      if (!this.watchPost) this.seekNearbyShelter(player, now, 2.5);
      return;
    }
    plan.search ??= combat.tacticalPlayerSearch(arena, post.point);
    const deadline = performance.now() + .8;
    do {
      const result = plan.search.next();
      if (!result.done) continue;
      if (result.value.length && result.value.every(point => insideCheckpoint(plan.building, point))) {
        this.previousPost = this.watchPost?.point;
        this.watchPost = post;
        this.watchPlan = undefined;
        this.route = result.value;
        this.bestRemaining = Infinity;
        this.progressAt = now;
        player.cover.detach();
      } else {
        plan.posts.shift();
        plan.search = undefined;
      }
      return;
    } while (performance.now() < deadline);
  }

  private seekNearbyShelter(player: Player, now: number, reach: number) {
    const { arena } = player;
    const { position } = arena;
    player.cover.attachTactical(reach, undefined, this.threats);
    if (player.cover.attaching || player.cover.attached
      || !exposedCoverThreat(arena, position, 1.36, this.threats)) return;
    const threat = this.threats[0];
    const away = Math.atan2(position.z - threat.z, position.x - threat.x);
    for (const radius of [2.4, 4.8, 7]) for (const offset of [0, 1, -1, 1.8, -1.8]) {
      const x = position.x + Math.cos(away + offset) * radius, z = position.z + Math.sin(away + offset) * radius;
      const y = arena.surfaceHeight(x, z, position.y + .28);
      const point = { x, y, z };
      if (Math.abs(y - position.y) > .28 || !arena.canOccupy(x, y + .06, z)
        || exposedCoverThreat(arena, point, 1.36, this.threats) || !arena.botSegment(position, point)) continue;
      this.route = [point];
      this.bestRemaining = Infinity;
      this.progressAt = now;
      return;
    }
  }

  private near(a: Point, b: Point) {
    return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 1.5;
  }

  headOffset(player: Player) {
    return this.head.set(0, stanceMotion[player.stance].aimHeight + .24, 0);
  }

  debug(position: Point): TacticalPlayerDebug {
    const point = ({ x, y, z }: Point) => ({ x, y, z });
    return { position: point(position), route: this.route.map(point),
      aim: this.hasAim ? { origin: point(this.shot.muzzle), target: point(this.lastKnown) } : undefined };
  }

  shotPose(): PlayerShotPose { return this.shot; }

  private chooseTarget(arena: Arena, combat: RangeCombat, eye: Vector3) {
    const nearby: { distance: number; actor: Enemy; point: Point }[] = [];
    for (const actor of combat.targets) {
      if (actor.cqb.team === 'friendly' || actor.health.hp <= 0 || actor.cqb.retreatExited) continue;
      const distance = Math.hypot(actor.x - eye.x, actor.z - eye.z);
      if (distance >= (nearby.length === 3 ? nearby[2].distance : 250) || !this.visible(arena, eye, actor)) continue;
      nearby.push({ distance, actor, point: this.spot.clone() });
      nearby.sort((a, b) => a.distance - b.distance);
      if (nearby.length > 3) nearby.pop();
    }
    this.observedThreats = nearby.map(contact => contact.point);
    return nearby[0]?.actor;
  }

  private chooseOrdnance(arena: Arena, combat: RangeCombat, target: Enemy, eye: Vector3, noFirearm: boolean) {
    const distance = Math.hypot(target.x - eye.x, target.z - eye.z);
    const safe = this.blastSafe(combat, eye, target);
    const frag = distance < 34 && safe ? combat.tacticalExplosiveSlot('m67') : -1;
    if (frag >= 0) {
      const direction = new Vector3(target.x - eye.x, 0, target.z - eye.z).normalize();
      const rise = target.y + .12 - (arena.position.y + 1.05);
      const speed2 = 2 * grenade.throwSpeed ** 2;
      const discriminant = speed2 ** 2 - grenade.gravity * (grenade.gravity * distance ** 2 + 2 * rise * speed2);
      if (discriminant >= 0) {
        const angle = Math.atan((speed2 - Math.sqrt(discriminant)) / (grenade.gravity * distance)) - .24;
        direction.multiplyScalar(Math.cos(angle)).setY(Math.sin(angle));
        const landing = combat.grenadePreview(arena, direction).at(-1);
        if (landing && Math.hypot(landing.x - target.x, landing.y - target.y, landing.z - target.z) < 3) {
          return { slot: frag, target, direction, selectedAt: combat.time };
        }
      }
    }
    const cluster = combat.targets.some(actor => actor !== target && actor.cqb.team === 'hostile' && actor.health.hp > 0
      && Math.hypot(actor.x - target.x, actor.y - target.y, actor.z - target.z) < rocketBlastRadius);
    if (distance < 180 && safe && (noFirearm || cluster)) {
      const slot = combat.tacticalExplosiveSlot('rpg7');
      if (slot >= 0) return { slot, target, direction: this.sight.clone(), selectedAt: combat.time };
    }
  }

  private blastSafe(combat: RangeCombat, eye: Vector3, target: Enemy) {
    const radius = Math.max(grenade.radius, rocketBlastRadius);
    return Math.hypot(target.x - eye.x, target.y - eye.y, target.z - eye.z) > radius + 4
      && !combat.targets.some(actor => actor.cqb.team === 'friendly' && actor.health.hp > 0
        && Math.hypot(actor.x - target.x, actor.y - target.y, actor.z - target.z) < radius + 3);
  }

  private visible(arena: Arena, eye: Vector3, actor: Enemy) {
    for (const index of [0, 1]) {
      actor.boxes[index].bounds.getCenter(this.spot);
      this.sight.subVectors(this.spot, eye);
      const distance = this.sight.length();
      if (distance > .05 && arena.shotDistance(eye, this.sight.multiplyScalar(1 / distance), distance - .02) === null)
        return true;
    }
    return false;
  }
}
