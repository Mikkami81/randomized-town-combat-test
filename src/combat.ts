import { Box3, Ray, Vector3 } from 'three';
import type { Arena } from './arena';
import { authorityBotStride, type BattlefieldAuthorityFrame } from './battlefield-authority-frame';
import type { Transport } from './transport';
import { vehicleSpecs } from './vehicle-spec';
import { spreadBotShot } from './bot-shot';
import { daylightAt } from './environment';
import { mortarRadius } from './mortar';
import { battleWeapons, bandage, controls, grenade, isUtility, recoilDelay, recoilOnset, rocketBlastRadius, rocketDrop, xm913Drop, vitality, stanceRecoil, type Stance,
  type BattleWeapon, type VehicleWeapon,
  townApproachLanes, townApproachSpacing, townBattleSize, weaponOrder, weapons, type Loadout, type WeaponId } from './config';
import { alertCqbBot, checkCqbBotStall, CqbBot, cqbEngagement, hearCqbSound, stepCqbBot, type BotNavigation, type BotRole, type BotWorld, type Team } from './cqb-bot';
import { rememberCoverContact, type CoverContact } from './cover-safety';
import { SquadFirst, squadDistance, type SquadState } from './squad-first';
import { CqbNavigation, CqbRouteQueue, squadLaneClearance, type NavPoint } from './cqb-navigation';
import { BotPerception } from './bot-perception';
import { cqbSize, type CitySite } from './cqb';
import { EncounterRound, insideCheckpoint, type CheckpointRound } from './checkpoint';
import { CityGarrison } from './city-garrison';
import { eliminationRules } from './elimination';
import { PushRound, pushDistrictDistance, pushRules } from './push';
import type { CityCheckpoint } from './cqb';
import { botRoles, botWeapons, maxSharedBots, type BotFrame, type MatchShot } from './shared-battle';

export class Health {
  hp: number;
  shield: number;
  private recoverAt = 0;
  private hpRecoverAt = 0;

  constructor(readonly baseHp: number, readonly maxShield = 0, private readonly segmented = false) {
    const maxHp = baseHp;
    this.hp = maxHp;
    this.shield = maxShield;
  }

  get maxHp() { return this.segmented ? this.baseHp : Math.max(this.baseHp, Math.ceil(this.hp / bandage.hp) * bandage.hp); }

  applyBandage() {
    if (this.hp <= 0 || this.hp >= Math.max(this.baseHp, vitality.hp)) return false;
    this.hp = Math.min(Math.max(this.baseHp, vitality.hp), this.hp + bandage.hp);
    return true;
  }

  damage(amount: number, now: number) {
    if (amount <= 0 || this.hp === 0) return;
    const absorbed = Math.min(this.shield, amount);
    this.shield -= absorbed;
    this.hp = Math.max(0, this.hp - (amount - absorbed));
    this.recoverAt = now + vitality.shieldDelay;
    this.hpRecoverAt = now + 5;
  }

  step(now: number, dt: number) {
    if (this.hp === 0) return;
    const recoveryTime = Math.max(0, Math.min(dt, now - this.recoverAt));
    this.shield = Math.min(this.maxShield, this.shield + recoveryTime * vitality.shieldRate);
    const ceiling = this.segmented ? Math.ceil(this.hp / bandage.hp) * bandage.hp : this.maxHp;
    this.hp = Math.min(ceiling, this.hp + Math.max(0, Math.min(dt, now - this.hpRecoverAt)) * 5);
  }

  reset() {
    this.hp = this.baseHp;
    this.shield = this.maxShield;
    this.recoverAt = this.hpRecoverAt = 0;
  }
}

export class Rifle {
  ammo: number;
  emptyClick = false;
  automatic: boolean;
  reloadAt: number | null = null;
  private reloadStartedAt = 0;
  spread = 0;
  recoil = 0;
  recoilYaw = 0;
  private fireAt = 0;
  private recoverAt = 0;

  constructor(readonly id: WeaponId) {
    this.ammo = this.spec.capacity;
    this.automatic = this.spec.selectable;
  }

  get spec() { return weapons[this.id]; }

  reload(now: number) {
    if (this.id !== 'm67' && this.reloadAt === null && this.ammo < this.spec.capacity) {
      this.reloadStartedAt = now;
      this.reloadAt = now + this.spec.reloadTime;
    }
  }

  reloadProgress(now: number) {
    if (this.reloadAt === null) return null;
    const duration = this.reloadAt - this.reloadStartedAt;
    return duration <= 0 ? 1 : Math.max(0, Math.min(1, (now - this.reloadStartedAt) / duration));
  }

  reloadAnimation() { return { reloadAt: this.reloadAt, reloadStartedAt: this.reloadStartedAt }; }

  readReloadAnimation({ reloadAt, reloadStartedAt }: ReturnType<Rifle['reloadAnimation']>) {
    this.reloadAt = reloadAt;
    this.reloadStartedAt = reloadStartedAt;
  }

  step(now: number, dt: number, held: boolean, pressed = false): boolean {
    this.emptyClick = false;
    const recovery = Math.exp(-this.spec.recoilRecovery * Math.max(0, Math.min(dt, now - this.recoverAt)));
    this.recoil *= recovery;
    this.recoilYaw *= recovery;
    this.spread *= Math.exp(-this.spec.spreadRecovery * dt);
    if (this.reloadAt !== null) {
      if (now + 1e-8 < this.reloadAt) return false;
      this.ammo = this.spec.capacity;
      this.reloadAt = null;
    }
    if (this.ammo === 0) {
      this.emptyClick = pressed;
      return false;
    }
    if (!(pressed || (held && this.automatic)) || now + 1e-8 < this.fireAt) return false;

    // Preserve the scheduled cadence between adjacent simulation ticks.
    const shotTime = now - this.fireAt > dt * 0.5 ? now : this.fireAt;
    this.fireAt = shotTime + 60 / this.spec.rpm;
    this.ammo -= 1;
    this.emptyClick = this.ammo === 0;
    return true;
  }

  kick(now: number, stance: Stance = 'standing', multiplier = 1, vertical = 1, horizontal = 1) {
    this.recoverAt = now + recoilDelay;
    const kick = this.spec.recoilPerShot * (this.id === 'rpg7' ? 1 : 1.5) * stanceRecoil[stance] * multiplier;
    this.recoil += kick * vertical;
    this.recoilYaw += (Math.random() * 2 - 1) * kick * 0.18 * horizontal;
    this.spread = Math.min(this.spec.maxSpread, this.spread + this.spec.spreadPerShot);
  }

  reset() {
    this.ammo = this.spec.capacity;
    this.automatic = this.spec.selectable;
    this.reloadAt = null;
    this.emptyClick = false;
    this.fireAt = this.spread = this.recoil = this.recoilYaw = this.recoverAt = 0;
  }
}

export const targetParts = [
  { region: 'body', y: 0.94, width: 0.62, height: 0.78, depth: 0.26 },
  { region: 'head', y: 1.59, width: 0.32, height: 0.34, depth: 0.28 },
] as const;

export type Region = (typeof targetParts)[number]['region'];

function makeTarget(botId: number, { x, y, z }: NavPoint, cqb: CqbBot, weapon?: WeaponId) {
  const id = weapon ?? ({ rifleman: 'akm', gunner: 'm250', marksman: 'mk17', grenadier: 'm4a1' } as const)[cqb.role];
  const rifle = new Rifle(id);
  if (cqb?.role === 'marksman') rifle.automatic = false;
  return {
    botId, x, y, z, cqb, rifle, primary: rifle, mortarServing: false,
    replicaShelter: undefined as Pick<NonNullable<CqbBot['cover']>, 'height' | 'backYaw' | 'leanRoom'> | undefined,
    launcher: cqb?.role === 'grenadier' ? new Rifle('rpg7') : undefined,
    yaw: 0, gait: 0, moving: false, walkAt: Math.random() * 0.15,
    recovering: false,
    previous: { x, y, z, yaw: 0, gait: 0, stride: 0 }, next: { x, y, z, yaw: 0, gait: 0, stride: 0 },
    poseAt: 0, poseInterval: 0.15,
    health: new Health(vitality.targetHp), flashUntil: 0,
    hurtSoundAt: 0, grenadeCount: 2, grenadeCheckAt: 0, grenadeContactAt: -Infinity,
    spottedUntil: 0,
    burstLeft: 0, shotUntil: 0, seesPlayer: false,
    boxes: targetParts.map(part => ({
      region: part.region,
      bounds: new Box3().setFromCenterAndSize(
        new Vector3(x, y + part.y, z), new Vector3(part.width, part.height, part.depth),
      ),
    })),
  };
}
export type Enemy = ReturnType<typeof makeTarget>;
const spotDuration = 7;
export type BotReport = { point: Vector3; ground: number; seenAt: number; until: number };
const hostileSpawnClearance = 100;
const outsideHostileSpawnBuffer = (player: NavPoint, x: number, z: number) =>
  (player.x - x) ** 2 + (player.z - z) ** 2 > hostileSpawnClearance ** 2;
export type Corpse = Readonly<NavPoint & { yaw: number; team: Team; weapon: WeaponId; faceUp: boolean; player: boolean }>;
const squadRoles: readonly BotRole[] = ['rifleman', 'rifleman', 'grenadier', 'rifleman', 'rifleman', 'gunner', 'marksman', 'marksman'];

interface Projectile {
  start: Vector3;
  previous: Vector3;
  position: Vector3;
  direction: Vector3;
  remaining: number;
  stoppedAt: number | null;
  enemy: boolean;
  shooter?: Enemy;
  passedPlayer: boolean;
  nearMisses?: Set<number>;
  evasionHits?: Set<number>;
  suppressionHits?: Set<number>;
  id: BattleWeapon;
  firingVehicle?: Transport;
  attackerName?: string;
  traveled: number;
}

type GrenadeFlight = {
  position: Vector3;
  previous: Vector3;
  velocity: Vector3;
  explodeAt: number;
  shooter?: Enemy;
  landing?: NavPoint;
  attackerName?: string;
};
type Kill = { id: number; until: number; killer: string; source: Team; victim: string; team: Team; weapon?: BattleWeapon; weaponLabel?: string };
const airCannonAttacker = 'A10攻击机';
const mortarAttacker = '迫击炮';

export class RangeCombat {
  replica = false;
  remotePlayers: { id: string; x: number; y: number; z: number; pose: number; prone: number; seated: number }[] = [];
  onRemoteDamage?: (id: string, amount: number) => void;
  private readonly remoteBounds = new Box3();
  private readonly remoteRay = new Ray();
  private readonly remoteIntersection = new Vector3();

  sharedBots(): BotFrame[] {
    const cm = (value: number) => Math.round(value * 100);
    return this.targets.filter(bot => bot.health.hp > 0 && !bot.cqb.retreatExited).slice(0, maxSharedBots).map(bot => {
      const cqb = bot.cqb;
      const flags = Number(cqb.team === 'hostile') | (botRoles.indexOf(cqb.role) << 1) | (Number(cqb.isLeader) << 3)
        | (Number(cqb.pushGuard) << 4) | (Math.max(0, botWeapons.indexOf(bot.rifle.id as typeof botWeapons[number])) << 5)
        | (Number(bot.shotUntil > this.time) << 8);
      return [bot.botId, flags, cqb.squadId, cm(bot.x), cm(bot.y), cm(bot.z), cm(bot.yaw), cm(bot.gait % (2 * Math.PI)),
        cm(bot.next.stride), Math.ceil(bot.health.hp), cm(cqb.crouch), cm(cqb.aimPose),
        cm(cqb.divePose) + 128 * cm(cqb.slidePose) + 16384 * cm(cqb.sprint) + 2097152 * cm(cqb.seated)];
    });
  }

  readSharedBots(frames: BotFrame[], interval: number) {
    const previous = new Map(this.targets.map(bot => [bot.botId, bot]));
    const actors: Enemy[] = [];
    for (const frame of frames) {
      const [id, flags, squad, x, y, z, yaw, gait, stride, hp, crouch, aim, move] = frame;
      const position = { x: x / 100, y: y / 100, z: z / 100 };
      const team = flags & 1 ? 'hostile' : 'friendly';
      const role = botRoles[(flags >> 1) & 3];
      const bot = previous.get(id) ?? makeTarget(id, position, new CqbBot(team, squad, role));
      previous.delete(id);
      const nextGait = gait / 100;
      const turn = Math.atan2(Math.sin(yaw / 100 - bot.next.yaw), Math.cos(yaw / 100 - bot.next.yaw));
      const gaitTurn = Math.atan2(Math.sin(nextGait - bot.next.gait), Math.cos(nextGait - bot.next.gait));
      bot.previous = bot.next;
      bot.next = { ...position, yaw: bot.previous.yaw + turn, gait: bot.previous.gait + gaitTurn, stride: stride / 100 };
      Object.assign(bot, position, { yaw: bot.next.yaw, gait: bot.next.gait, poseAt: this.time, poseInterval: interval });
      Object.assign(bot.cqb, { isLeader: Boolean(flags & 8), pushGuard: Boolean(flags & 16), crouch: crouch / 100, aimPose: aim / 100,
        divePose: (move & 127) / 100, slidePose: ((move >> 7) & 127) / 100, sprint: ((move >> 14) & 127) / 100, seated: ((move >> 21) & 127) / 100 });
      const weapon = botWeapons[(flags >> 5) & 7];
      if (weapon && bot.rifle.id !== weapon) bot.rifle = new Rifle(weapon);
      bot.shotUntil = flags & 256 ? this.time + .09 : 0;
      bot.health.hp = hp;
      actors.push(bot);
    }
    this.positionBotBoxes(actors);
    this.targets.splice(0, this.targets.length, ...actors);
  }

  readAuthorityBots({ bots, buffer }: Pick<BattlefieldAuthorityFrame, 'bots' | 'buffer'>) {
    const old = new Map(this.targets.map(bot => [bot.botId, bot]));
    const data = new Float64Array(buffer);
    this.targets.length = 0;
    for (const [index, state] of bots.entries()) {
      const at = index * authorityBotStride;
      const position = { x: data[at], y: data[at + 1], z: data[at + 2] };
      const existing = old.get(state.id);
      const bot = existing && existing.cqb.team === state.team && existing.cqb.role === state.role
        && existing.cqb.squadId === state.squad
        ? existing : makeTarget(state.id, position, new CqbBot(state.team, state.squad, state.role), state.weapon);
      Object.assign(bot, position);
      bot.yaw = data[at + 3]; bot.gait = data[at + 4]; bot.poseAt = data[at + 5]; bot.poseInterval = data[at + 6];
      for (const [pose, offset] of [[bot.previous, at + 7], [bot.next, at + 13]] as const) {
        pose.x = data[offset]; pose.y = data[offset + 1]; pose.z = data[offset + 2];
        pose.yaw = data[offset + 3]; pose.gait = data[offset + 4]; pose.stride = data[offset + 5];
      }
      const { cqb } = bot;
      cqb.aimPose = data[at + 19]; cqb.crouch = data[at + 20]; cqb.sprint = data[at + 21];
      cqb.divePose = data[at + 22]; cqb.slidePose = data[at + 23]; cqb.seated = data[at + 24];
      cqb.backPose = data[at + 31]; cqb.coverRestYaw = data[at + 32]; cqb.coverRestHeight = data[at + 33];
      bot.replicaShelter = state.shelter;
      cqb.isLeader = state.leader; cqb.pushGuard = state.guard;
      bot.health.hp = data[at + 25]; bot.shotUntil = data[at + 26]; bot.flashUntil = data[at + 27]; bot.spottedUntil = data[at + 28];
      bot.moving = state.moving; bot.mortarServing = state.mortar;
      if (bot.rifle.id !== state.weapon) bot.rifle = new Rifle(state.weapon);
      bot.rifle.recoil = data[at + 29]; bot.rifle.recoilYaw = data[at + 30];
      bot.rifle.readReloadAnimation(state.reload);
      this.targets.push(bot);
    }
    this.positionBotBoxes(this.targets);
  }

  botDebugRoutes() {
    // Pathfinding points can be graph nodes. Only send the coordinates needed to draw lines.
    const coordinates = ({ x, y, z }: NavPoint) => ({ x, y, z });
    return this.targets.flatMap(actor => {
      if (actor.health.hp <= 0 || actor.cqb.retreatExited) return [];
      const bot = actor.cqb;
      const squad = this.squadFirst.get(actor);
      const route = bot.path.length ? bot.path : bot.cover ? [bot.state === 'hide' ? bot.cover.hide : bot.cover.peek]
        : bot.squadWaypoint ? [bot.squadWaypoint] : [];
      const strategic = bot.isLeader && squad ? squad.path.slice(squad.cursor) : [];
      const shared = squad?.contacts.find(entry => this.time - entry.seenAt <= 4 && entry.actor.health.hp > 0);
      const contact = actor.seesPlayer ? bot.sighting?.point
        : shared?.point ?? (bot.contact && bot.combatUntil > this.time ? bot.contact.point : undefined);
      if (!route.length && !strategic.length && !contact) return [];
      return [{ position: coordinates(actor), team: bot.team, squadId: bot.squadId, route: route.map(coordinates), strategic: strategic.map(coordinates),
        contact: contact && coordinates(contact) }];
    });
  }

  tacticalPlayerRoute(arena: Arena, goal: NavPoint, budgetMs?: number) {
    const from = arena.position;
    const nav = this.cqbNavigation;
    if ((!nav || nav.playerHasFloor(from, goal)) && arena.botSegment(from, goal, false, true)) return [goal];
    return nav?.playerPath(from, goal, budgetMs) ?? [];
  }

  *tacticalPlayerSearch(arena: Arena, goal: NavPoint) {
    const from = { ...arena.position };
    const nav = this.cqbNavigation;
    if ((!nav || nav.playerHasFloor(from, goal)) && arena.botSegment(from, goal, false, true)) return [goal];
    return nav ? yield* nav.playerSearch(from, goal) : [];
  }

  authorityWeaponState() {
    return { grenadeDeadline: this.grenadeDeadline, explosiveReadyAt: this.explosiveReadyAt.get(this.rifle) };
  }

  authorityMark() {
    const mark = this.playerMark;
    return mark && { id: mark.target.botId, location: mark.location, until: mark.until };
  }

  readAuthorityMark(mark: ReturnType<RangeCombat['authorityMark']>) {
    const target = mark && this.targets.find(bot => bot.botId === mark.id);
    this.playerMark = mark && target ? { target, location: mark.location, until: mark.until } : undefined;
  }

  readAuthorityWeapon(frame: BattlefieldAuthorityFrame) {
    if (this.loadout && frame.weapon.slot >= 0 && frame.weapon.slot < this.loadout.length) {
      this.slot = frame.weapon.slot;
      this.equipped = weaponOrder.indexOf(this.loadout[this.slot] ?? 'gsh18');
    }
    const rifle = this.rifle;
    if (rifle.id === frame.weapon.id) {
      const { slot: _slot, id: _id, reload, ...state } = frame.weapon;
      Object.assign(rifle, state);
      rifle.readReloadAnimation(reload);
      if (frame.explosiveReadyAt === undefined) this.explosiveReadyAt.delete(rifle);
      else this.explosiveReadyAt.set(rifle, frame.explosiveReadyAt);
    }
    this.grenadeDeadline = frame.grenadeDeadline;
  }
  environmentTime = 0;
  static readonly smokeLifetime = 6.2;
  static readonly smokeLimit = 1536;
  readonly rocketSmoke: { position: Vector3; born: number }[] = [];
  private readonly explosiveReadyAt = new Map<Rifle, number>();
  private static readonly explosiveInterval = 20;
  readonly grenades: GrenadeFlight[] = [];
  playerName = '玩家';
  readonly killFeed: Kill[] = [];
  private nextKillId = 0;
  private grenadeDeadline: number | null = null;
  get grenadeArmed() { return this.grenadeDeadline !== null; }

  private readonly extraGrenade = new Rifle('m67');
  private readonly recoilQueue: { rifle: Rifle; at: number; stance: Stance; intensity: number; vertical: number; horizontal: number }[] = [];
  private readonly arsenal = weaponOrder.map(id => new Rifle(id));
  private readonly grenadeSlots = [this.arsenal[weaponOrder.indexOf('m67')], this.extraGrenade];
  private equipped = 0;
  private loadout?: Loadout;
  private slot = 0;
  get activeSlot() { return this.slot; }
  get rifle() {
    return this.slot === 3 && this.loadout?.[3] === 'm67' ? this.extraGrenade : this.arsenal[this.equipped];
  }
  get armed() { return !this.loadout || this.loadout[this.slot] !== null; }
  get explosiveCooldown() {
    return this.cooldownFor(this.rifle);
  }

  private cooldownFor(rifle: Rifle) {
    return Math.max(0, (this.explosiveReadyAt.get(rifle) ?? 0) - this.time);
  }

  tacticalExplosiveSlot(weapon: 'm67' | 'rpg7') {
    if (!this.loadout || this.grenadeArmed) return -1;
    return this.loadout.findIndex((id, slot) => {
      if (id !== weapon) return false;
      const rifle = id === 'm67' && slot === 3 ? this.extraGrenade : this.arsenal[weaponOrder.indexOf(id)];
      return this.cooldownFor(rifle) === 0;
    });
  }

  tacticalFirearmSlot() {
    return this.loadout?.findIndex(id => id !== null && id !== 'rpg7' && id !== 'm67' && !isUtility(id)) ?? 0;
  }

  stepPlayerWeapon(dt: number, held: boolean, pressed: boolean) {
    if (!this.armed || this.rifle.id === 'm67' || isUtility(this.rifle.id)) return false;
    const ready = this.explosiveCooldown === 0;
    const fired = this.rifle.step(this.time, dt, held && ready, pressed && ready);
    if (fired && this.rifle.id === 'rpg7') {
      this.explosiveReadyAt.set(this.rifle, this.time + RangeCombat.explosiveInterval);
    }
    return fired;
  }

  setLoadout(loadout: Loadout) {
    this.loadout = [...loadout];
    this.selectSlot(0);
  }

  selectSlot(slot: number) {
    if (this.grenadeArmed || !this.loadout || slot < 0 || slot >= this.loadout.length) return;
    this.slot = slot;
    const id = this.loadout[slot];
    this.equipped = weaponOrder.indexOf(id ?? 'gsh18');
    this.rifle.step(this.time, 0, false);
    this.shotUntil = 0;
  }

  cycleWeapon(direction: number) {
    if (this.grenadeArmed) return;
    if (this.loadout) {
      this.selectSlot((this.slot + Math.sign(direction) + this.loadout.length) % this.loadout.length);
      return;
    }
    this.equipped = (this.equipped + Math.sign(direction) + this.arsenal.length) % this.arsenal.length;
    this.rifle.step(this.time, 0, false);
    this.shotUntil = 0;
  }

  resetWeapons() {
    this.explosiveReadyAt.clear();
    this.grenadeDeadline = null;
    this.extraGrenade.reset();
    this.recoilQueue.length = 0;
    for (const rifle of this.arsenal) rifle.reset();
    this.equipped = 0;
    if (this.loadout) this.selectSlot(0);
  }
  readonly health = new Health(vitality.hp, vitality.shield, true);
  readonly targets: Enemy[] = [];
  corpses: Corpse[] = [];
  private nextBotId = 1;
  private readonly nextSquadId = { friendly: 1, hostile: 1 };
  private playerVehicle?: Transport;
  private vehicleRoster: readonly Transport[] = [];
  pushEscort?: Transport;
  private vehicleThreat?: { attacker: Enemy; until: number };
  private vehicleExposure?: {
    vehicle: Transport; anchor: NavPoint; sampledAt: number; origin: Vector3;
    values: Map<string, number>; cost: (point: NavPoint) => number;
  };

  setVehicleRoster(vehicles: readonly Transport[]) { this.vehicleRoster = vehicles; }

  private updateVehicleExposure(arena: Arena) {
    const vehicle = this.vehicleRoster.filter(candidate => candidate.kind === 'xm30' && !candidate.destroyed)
      .sort((a, b) => Math.hypot(a.x - arena.position.x, a.z - arena.position.z) - Math.hypot(b.x - arena.position.x, b.z - arena.position.z))[0];
    const last = this.vehicleExposure;
    if (!vehicle) {
      if (last) this.cqbNavigation?.refreshVehicleExposure('hostile');
      this.vehicleExposure = undefined;
      return;
    }
    const y = vehicle.ground(vehicle.x, vehicle.z);
    if (!last || last.vehicle !== vehicle || Math.hypot(last.anchor.x - vehicle.x, last.anchor.z - vehicle.z) >= 23) {
      this.cqbNavigation?.refreshVehicleExposure('hostile');
      const origin = new Vector3(vehicle.x, y + 3.12, vehicle.z), ray = new Vector3();
      const values = new Map<string, number>();
      const cost = (point: NavPoint) => {
        const dx = point.x - origin.x, dz = point.z - origin.z;
        if (dx * dx + dz * dz > 520 ** 2) return 1;
        const key = `${Math.round(point.x / 2)}:${Math.round(point.y / 1.5)}:${Math.round(point.z / 2)}`;
        const cached = values.get(key);
        if (cached !== undefined) return cached;
        ray.set(dx, point.y + 1.05 - origin.y, dz);
        const distance = ray.length();
        const danger = distance > .01 && arena.shotDistance(origin, ray.divideScalar(distance), distance, vehicle.collider.handle) === null;
        const weight = danger ? 7 : 1;
        values.set(key, weight);
        return weight;
      };
      this.vehicleExposure = { vehicle, anchor: { x: vehicle.x, y, z: vehicle.z }, sampledAt: this.time, origin, values, cost };
    } else if (this.time - last.sampledAt >= .65 && Math.hypot(last.origin.x - vehicle.x, last.origin.z - vehicle.z) > 2) {
      last.sampledAt = this.time;
      last.origin.set(vehicle.x, y + 3.12, vehicle.z);
      last.values.clear();
    }
  }

  setPlayerVehicle(vehicle?: Transport) {
    if (this.playerVehicle === vehicle) return;
    this.playerVehicle = vehicle;
    for (const target of this.targets) {
      target.cqb.nextTargetSearch = target.cqb.nextSense = this.time;
    }
  }
  private cqbNavigation?: CqbNavigation;
  private preparedPushNavigation = false;
  get streetDebugSegments() { return this.cqbNavigation?.streetDebugSegments; }
  prepareStreetDebug(arena: Arena) {
    if (!this.cqbNavigation) this.refreshNavigation(arena);
  }
  private playerMark?: { target: Enemy; location: NavPoint; until: number };
  private readonly reports = { friendly: new Map<Enemy, BotReport>(), hostile: new Map<Enemy, BotReport>() };
  private readonly cqbRoutes = new CqbRouteQueue<CqbBot>();
  private readonly garrison = new CityGarrison();
  checkpoint?: CheckpointRound;
  readonly pushDuties = new Map<number, {
    kind: 'follow' | 'guard' | 'roam' | 'assault'; point?: CitySite; stage: number; replaceAt?: number; replaced?: boolean;
    contactAt?: number; withdrawal?: { goal: NavPoint; at: number };
  }>();
  private readonly pushSpawnCounts = new Map<number, number[]>();
  readonly pushSecuredEvents: CityCheckpoint[] = [];
  pushObserver?: NavPoint;
  private pushWave = 0;
  private pushReviewAt = 0;
  private pushEnemyReserve?: { stage: number; phase: PushRound['phase']; at?: number; used: boolean };
  private readonly followPoint: CitySite = { x: 0, y: 0, z: 0, floors: 1, cells: [] };
  get pushRound() { return this.checkpoint instanceof PushRound ? this.checkpoint : undefined; }
  private reinforcements = 0;
  private reinforcementAt = 0;
  private readonly citySquads = new Map<number, { team: Team; replaceAt?: number; replaced?: boolean }>();
  private readonly eliminationSquads = new Map<number, { team: Team; slot: number; station?: CitySite;
    due?: number; candidate: number; replaced?: boolean }>();
  private eliminationRetryAt = 0;
  readonly score = { friendly: { kills: 0, deaths: 0 }, hostile: { kills: 0, deaths: 0 } };
  get navigationMs() { return this.cqbRoutes.cpuMs; }

  addSquads(arena: Arena, team: Team, count = 1) {
    if (arena.map === 'push') {
      for (let i = 0; i < count; i++) {
        if (team === 'friendly') this.spawnPushSquad(arena, team, arena.spawn, 'follow');
        else this.spawnPushEnemy(arena, 'roam');
      }
      return;
    }
    if (arena.map === 'random' && this.checkpoint?.phase === 'clear') return;
    if (arena.map === 'random' && team === 'hostile') {
      for (let i = 0; i < count; i++) if (!this.sendCitySquad(arena, team)) break;
      return;
    }
    const side = team === 'hostile' ? 1 : -1;
    const columns = [-2.7, -.9, .9, 2.7];
    for (let offset = 4.5; offset <= 26.1; offset += 1.8) columns.push(-offset, offset);
    for (let squad = 0; squad < count; squad += 1) {
      const squadId = this.nextSquadId[team]++;
      for (const role of squadRoles) {
        let available: { x: number; z: number } | undefined;
        let shared: typeof available;
        for (let slot = 0; slot < columns.length * 4; slot += 1) {
          const row = slot < 16 ? Math.floor(slot / 4) : (slot - 16) % 4;
          const col = slot < 16 ? slot % 4 : 4 + Math.floor((slot - 16) / 4);
          const x = side * (cqbSize.length / 2 - 13 + row * 2.75);
          const z = side * 22 + columns[col];
          if (!arena.canOccupy(x, 0, z) || Math.hypot(arena.position.x - x, arena.position.z - z) < 1.15) continue;
          const occupants = this.targets.filter(bot => bot.health.hp > 0 && Math.hypot(bot.x - x, bot.y, bot.z - z) < 1.15);
          if (!occupants.length) { available = { x, z }; break; }
          if (!shared && occupants.every(bot => bot.cqb?.team === team
            && (!bot.cqb.cover || bot.cqb.state === 'cover'))) shared = { x, z };
        }
        const spawn = available ?? shared;
        if (!spawn) return;
        this.spawnMember({ ...spawn, y: 0 }, team, squadId, role, side * Math.PI / 2);
      }
    }
  }

  clearBots() {
    this.eliminationSquads.clear();
    this.eliminationRetryAt = 0;
    this.squadFirst.clear();
    this.pushDuties.clear(); this.pushSpawnCounts.clear(); this.pushWave = 0; this.pushSecuredEvents.length = 0;
    if (this.pushRound) this.pushEnemyReserve = { stage: this.pushRound.index, phase: this.pushRound.phase, used: true };
    this.garrison.clear();
    this.playerMark = undefined;
    this.reports.friendly.clear();
    this.reports.hostile.clear();
    this.targets.length = 0;
    this.corpses = this.corpses.filter(corpse => corpse.player);
    this.cqbNavigation?.clearObjectiveJobs();
    this.cqbRoutes.clear();
    this.citySquads.clear();
    this.reinforcements = 0;
    this.cqbNavigation?.setObjective(undefined);
    for (let i = this.grenades.length - 1; i >= 0; i--) {
      if (this.grenades[i].shooter) this.grenades.splice(i, 1);
    }
    for (let i = this.projectiles.length - 1; i >= 0; i -= 1) {
      if (this.projectiles[i].shooter || this.projectiles[i].enemy) this.projectiles.splice(i, 1);
    }
  }

  private backgroundSenseMs = 0;
  private readonly botPerception = new BotPerception();
  private profilePerception = false;
  private senseMs = 0;

  beginCombatProfile(enabled: boolean) {
    this.profilePerception = enabled;
    this.senseMs = 0;
    this.botPerception.setRecording(enabled);
  }

  perceptionSnapshot() {
    return { senseMs: this.senseMs, ...this.botPerception.snapshot(), batchesThisFrame: this.botPerception.takeDiagnostics() };
  }

  disposePerception() {
    this.botPerception.dispose();
  }

  beginBotNavigationFrame(recording: boolean) {
    this.backgroundSenseMs = 0;
    this.cqbRoutes.recording = recording;
    this.cqbRoutes.beginFrame();
    this.cqbNavigation?.setObjective(this.checkpoint?.point);
    this.cqbNavigation?.workQueuedRoutes();
  }

  navigationSnapshot() {
    let waitingMoving = 0, waitingFighting = 0, moving = 0, fighting = 0, stalled = 0;
    const arrived: number[] = [];
    for (const actor of this.targets) {
      if (actor.health.hp <= 0) continue;
      const combat = actor.seesPlayer || actor.shotUntil > this.time;
      const waiting = this.cqbRoutes.isWaiting(actor.cqb);
      if (actor.moving) { moving++; if (waiting) waitingMoving++; }
      if (combat) { fighting++; if (waiting) waitingFighting++; }
      if (actor.cqb.blocked >= .60) stalled++;
      const goal = this.squadFirst.get(actor)?.command?.point;
      const checkpoint = this.checkpoint?.point;
      if (checkpoint && checkpoint === goal && insideCheckpoint(checkpoint, actor)) arrived.push(actor.botId);
    }
    return { ...this.cqbRoutes.snapshot(), waitingMoving, waitingFighting, moving, fighting, stalled, arrived };
  }

  prepareNavigation(arena: Arena, preparedPush = false, deferStreets = false) {
    this.preparedPushNavigation = preparedPush;
    this.cqbNavigation ??= new CqbNavigation(arena, preparedPush, this.cqbRoutes);
    if (deferStreets) this.scheduleStreetPreparation(arena, this.cqbNavigation);
    else for (const _ of this.cqbNavigation.prepareStreets()) { /* Initial load completes the graph. */ }
  }
  disposeNavigation() { this.cqbNavigation?.dispose(); this.cqbNavigation = undefined; }

  refreshNavigation(arena: Arena) {
    if (this.preparedPushNavigation && arena.map === 'push' && this.cqbNavigation) {
      this.cqbNavigation.setObjective(this.checkpoint?.point);
      return;
    }
    this.disposeNavigation();
    const navigation = this.cqbNavigation = new CqbNavigation(arena, false, this.cqbRoutes);
    this.cqbRoutes.clear();
    this.scheduleStreetPreparation(arena, navigation);
  }

  private scheduleStreetPreparation(arena: Arena, navigation: CqbNavigation) {
    const jobs = navigation.prepareStreets();
    const prepare = () => {
      if (this.cqbNavigation !== navigation || arena.isDisposed()) return;
      const until = performance.now() + 1.5;
      do { if (jobs.next().done) return; } while (performance.now() < until);
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(prepare, 0));
      else setTimeout(prepare, 0);
    };
    setTimeout(prepare, 0);
  }

  private pushSlots(arena: Arena, center: NavPoint, count: number, safe?: (point: NavPoint) => boolean) {
    const slots: NavPoint[] = [];
    for (let ring = 0; ring <= 8; ring++) for (let col = -4; col <= 4; col++) {
      const x = center.x + (ring - 3) * 2.1, z = center.z + col * 2.1, y = arena.botGround(x, z);
      if (!arena.canOccupy(x, y + .06, z) || Math.hypot(x - arena.position.x, z - arena.position.z) < 3
        || this.targets.some(t => t.health.hp > 0 && Math.hypot(t.x - x, t.z - z) < 1.1)) continue;
      const point = { x, y, z };
      if (safe && !safe(point)) continue;
      slots.push(point); if (slots.length >= count) return slots;
    }
    return slots;
  }
  spawnPushSquad(arena: Arena, team: Team, center: NavPoint, kind: 'follow' | 'guard' | 'roam' | 'assault', point?: CitySite) {
    const slots = this.pushSlots(arena, center, 8); if (slots.length < 8) return false;
    const id = this.registerSquad(arena, team, slots, team === 'friendly' ? -Math.PI / 2 : Math.PI / 2);
    this.pushDuties.set(this.citySquadKey(team, id), { kind, point, stage: this.pushRound!.index,
      contactAt: kind === 'guard' ? this.time : undefined });
    for (const actor of this.targets) if (actor.cqb.team === team && actor.cqb.squadId === id) actor.cqb.pushGuard = kind === 'guard';
    return true;
  }
  seedPushStage(arena: Arena) {
    for (let n = 0; n < 3; n++) this.spawnPushEnemy(arena, 'roam');
  }

  private spawnPushEnemy(arena: Arena, kind: 'roam' | 'assault', point?: CitySite, requireCover = false) {
    const stage = this.pushRound!.index;
    const spawns = arena.layout.push!.enemySpawns[stage];
    const counts = this.pushSpawnCounts.get(stage) ?? spawns.map(() => 0);
    const sides = spawns.map((_, side) => side).sort((a, b) => counts[a] - counts[b] || (stage % 2 ? b - a : a - b));
    const players = this.health.hp > 0 ? [arena.position, ...this.remotePlayers] : this.remotePlayers;
    for (const side of sides) {
      const spawn = spawns[side];
      if (requireCover && players.some(player => {
        const eye = new Vector3(player.x, player.y + 1.6, player.z);
        const ray = new Vector3(spawn.x, spawn.y + 1.2, spawn.z).sub(eye);
        const span = ray.length();
        return span < 45 || (span < 180 && arena.shotDistance(eye, ray.multiplyScalar(1 / span), span) === null);
      })) continue;
      if (!this.spawnPushSquad(arena, 'hostile', spawn, kind, point)) continue;
      counts[side]++;
      this.pushSpawnCounts.set(stage, counts);
      return true;
    }
    return false;
  }
  supplyPush(arena: Arena, refillPlayer = true) {
    const squads = [...this.pushDuties.values()].filter(duty => duty.kind === 'follow' && !duty.replaced).length;
    for (let i = squads; i < 2; i++) this.spawnPushSquad(arena, 'friendly', arena.spawn, 'follow');
    if (refillPlayer) { this.health.reset(); this.resetWeapons(); }
  }

  switchArena(arena: Arena, prepareNavigation = true) {
    this.clearBots();
    this.vehicleThreat = undefined;
    this.vehicleExposure = undefined;
    this.corpses = [];
    this.rocketSmoke.length = 0;
    this.projectiles.length = this.blasts.length = this.grenades.length = 0;
    if (this.grenadeArmed) this.finishGrenade();
    this.recoilQueue.length = 0;
    this.impact = null;
    this.reinforcements = this.reinforcementAt = 0;
    if (prepareNavigation) this.refreshNavigation(arena);
  }

  seedCitySquads(arena: Arena) {
    if (arena.map === 'encounter') {
      for (const spawn of arena.layout.squads) {
        const point = { ...spawn, y: arena.botGround(spawn.x, spawn.z) };
        const slots = this.pushSlots(arena, point, squadRoles.length);
        if (slots.length === squadRoles.length) this.registerSquad(arena, spawn.team, slots, Math.sign(spawn.x) * Math.PI / 2);
      }
      return;
    }
    if (arena.layout.elimination) {
      for (const team of ['friendly', 'hostile'] as const) {
        for (let slot = 0; slot < eliminationRules.squads; slot++) this.spawnEliminationSquad(arena, team, slot, slot);
      }
      return;
    }
    if (arena.map === 'push') { this.supplyPush(arena); this.seedPushStage(arena); return; }
    if (this.checkpoint?.phase === 'clear') return;
    if (arena.map === 'random') {
      for (let wave = 0; wave < 5; wave++) this.sendCitySquad(arena, 'friendly');
      for (let wave = 0; wave < 7; wave++) this.sendCitySquad(arena, 'hostile');
    } else {
      this.addSquads(arena, 'friendly');
      this.addSquads(arena, 'hostile');
    }
  }

  private citySquadKey(team: Team, id: number) { return team === 'friendly' ? id : -id; }

  private spawnEliminationSquad(arena: Arena, team: Team, slot: number, candidate: number, covered = false) {
    const field = arena.layout.elimination!;
    const enemy = field.hostile[candidate];
    const center = team === 'friendly' ? field.friendly[slot] : enemy.spawn;
    const eyes: (NavPoint & { ignore?: number })[] = covered ? [
      ...[
        ...(this.health.hp > 0 ? [arena.position] : []), ...this.remotePlayers,
        ...this.targets.filter(bot => bot.cqb.team === 'friendly' && bot.health.hp > 0 && !bot.cqb.retreatExited),
      ].map(({ x, y, z }) => ({ x, y: y + 1.6, z })),
      ...this.vehicleRoster.filter(vehicle => !vehicle.destroyed && (!vehicle.manualOnly || vehicle.occupied)).map(vehicle => ({
        x: vehicle.x, y: vehicle.ground(vehicle.x, vehicle.z) + vehicle.aimHeight, z: vehicle.z, ignore: vehicle.collider.handle,
      })),
    ] : [];
    const visible = (point: NavPoint) => eyes.some(eye => {
      const ray = new Vector3(point.x - eye.x, point.y + 1.15 - eye.y, point.z - eye.z);
      const range = ray.length();
      return range < 12 || arena.shotDistance(eye, ray.divideScalar(range), range - .05, eye.ignore) === null;
    });
    if (covered && visible(center)) return false;
    const slots = this.pushSlots(arena, center, squadRoles.length,
      point => arena.botGround(point.x, point.z) > arena.layout.plannedGround!.waterY + .1 && !visible(point));
    if (slots.length < squadRoles.length) return false;
    const point = this.checkpoint?.point;
    const yaw = point ? Math.atan2(center.x - point.x, center.z - point.z) : 0;
    const id = this.registerSquad(arena, team, slots, yaw);
    this.eliminationSquads.set(this.citySquadKey(team, id),
      { team, slot, candidate, station: team === 'hostile' ? enemy.station : undefined });
    return true;
  }

  private stepEliminationReinforcements(arena: Arena, remaining: ReadonlyMap<number, number>) {
    for (const [id, squad] of this.eliminationSquads) {
      const alive = remaining.get(id) ?? 0;
      if (squad.replaced && alive === 0) this.eliminationSquads.delete(id);
      else if (!squad.replaced && alive < 2) squad.due ??= this.time + eliminationRules.reinforcementDelay;
    }
    if (this.time < this.eliminationRetryAt) return;
    for (const [id, squad] of this.eliminationSquads) {
      if (squad.replaced || squad.due === undefined || squad.due > this.time) continue;
      this.eliminationRetryAt = this.time + .1;
      if (this.spawnEliminationSquad(arena, squad.team, squad.slot, squad.candidate, squad.team === 'hostile')) {
        squad.replaced = true;
      } else {
        squad.candidate = (squad.candidate + 1) % eliminationRules.squads;
        squad.due = this.time + .5;
      }
      break;
    }
  }

  playerRespawn(arena: Arena) {
    const round = this.pushRound;
    return (round && arena.layout.push?.entries[round.index]) ?? arena.spawn;
  }

  private sendCitySquad(arena: Arena, team: Team) {
    if (this.checkpoint?.phase === 'clear') return false;
    const spawn = arena.layout.squads.find(site => site.team === team);
    if (!spawn || (team === 'hostile' && !outsideHostileSpawnBuffer(arena.position, spawn.x, spawn.z))) return false;
    const direction = team === 'friendly' ? 1 : -1;
    const slots: NavPoint[] = [];
    for (const row of [2, -.5, 4.5, -3, -5.5, -8, -10.5]) {
      for (const lane of [-14, 14, -12, 12, -10, 10, -8, 8, -6, 6, -4, 4, -2, 2, 0]) {
        const x = spawn.x + direction * row, z = spawn.z + lane;
        if (team === 'hostile' && !outsideHostileSpawnBuffer(arena.position, x, z)) continue;
        const y = arena.botGround(x, z);
        if (!arena.canOccupy(x, y + .06, z)
          || Math.hypot(x - arena.position.x, z - arena.position.z) < 3
          || this.targets.some(bot => bot.health.hp > 0 && Math.hypot(bot.x - x, bot.z - z) < 1.25)) continue;
        slots.push({ x, y, z });
        if (slots.length === squadRoles.length) {
          this.registerSquad(arena, team, slots, -direction * Math.PI / 2);
          return true;
        }
      }
    }
    return false;
  }

  private stepCheckpoint(arena: Arena, dt: number) {
    if (arena.map === 'push') { this.stepPush(arena, dt); return; }
    const round = this.checkpoint;
    const point = round?.point;
    if (!round || round.phase === 'clear') return;
    if (round instanceof EncounterRound) {
      let friendly = Number(this.health.hp > 0), hostile = 0;
      for (const bot of this.targets) {
        if (bot.health.hp <= 0 || bot.cqb.retreatExited) continue;
        if (bot.cqb.team === 'friendly') friendly++;
        else hostile++;
      }
      round.stepSurvivors(dt, friendly, hostile);
      return;
    }
    const remaining = new Map<number, number>();
    let friendlyInside = Boolean(point && (this.health.hp > 0 && insideCheckpoint(point, arena.position)
      || this.remotePlayers.some(player => insideCheckpoint(point, player))));
    let hostileInside = false;
    for (const bot of this.targets) {
      if (bot.health.hp <= 0) continue;
      const key = this.citySquadKey(bot.cqb.team, bot.cqb.squadId);
      remaining.set(key, (remaining.get(key) ?? 0) + 1);
      if (bot.cqb.team === 'friendly') {
        friendlyInside ||= Boolean(point && insideCheckpoint(point, bot));
      } else {
        hostileInside ||= Boolean(point && insideCheckpoint(point, bot));
      }
    }
    const reinforcements = round.step(dt, friendlyInside, hostileInside);
    if (arena.layout.elimination) {
      if (round.point) this.stepEliminationReinforcements(arena, remaining);
      return;
    }
    if (arena.map === 'cqb') return;
    this.reinforcements += reinforcements;
    if (!round.point) {
      this.reinforcements = 0;
      this.citySquads.clear();
      return;
    }
    if (this.time < this.reinforcementAt) return;
    this.reinforcementAt = this.time + .35;
    for (const [id, squad] of this.citySquads) {
      const alive = remaining.get(id) ?? 0;
      if (alive >= 2) continue;
      if (squad.replaced) {
        if (!alive) this.citySquads.delete(id);
        continue;
      }
      squad.replaceAt ??= this.time + 120;
      if (this.time >= squad.replaceAt && this.sendCitySquad(arena, squad.team)) {
        squad.replaced = true;
        break;
      }
    }
    if (round.phase === 'defend' || round.phase === 'retake') {
      if (this.reinforcements && this.sendCitySquad(arena, 'hostile')) this.reinforcements--;
    } else {
      this.reinforcements = 0;
    }
  }

  private stepPush(arena: Arena, dt: number) {
    const round = this.pushRound!;
    const vehicle = this.pushEscort;
    const anchor = vehicle ? { x: vehicle.x, y: vehicle.ground(vehicle.x, vehicle.z), z: vehicle.z } : arena.spawn;
    if (Math.hypot(this.followPoint.x - anchor.x, this.followPoint.z - anchor.z) > 12 || !this.followPoint.cells.length) {
      Object.assign(this.followPoint, anchor, { cells: [{ x: anchor.x, z: anchor.z, w: 76, d: 76 }] });
    }
    const secured = round.stageSecured;
    const wasDefending = round.phase === 'defend' && !secured;
    const wave = round.step(dt, round.playerInside(arena.position, this.health.hp > 0)
      || this.remotePlayers.some(player => round.playerInside(player, true)), false);
    if (wave) {
      const previousAssault = new Set(this.targets.filter(t => t.health.hp > 0 && t.cqb.team === 'hostile'
        && pushDistrictDistance(round.index, t) === 0 && this.pushDuties.get(-t.cqb.squadId)?.kind === 'assault').map(t => t.cqb.squadId));
      this.pushWave = Math.max(0, wave - previousAssault.size);
      for (const [id, duty] of this.pushDuties) if (id < 0 && duty.stage === round.index) {
        duty.kind = 'assault';
        duty.point = round.point;
      }
    }
    if (!secured && round.stageSecured) {
      this.pushWave = 0; this.pushSecuredEvents.push(round.point!);

      for (let i = 0; i < 2; i++) this.spawnPushSquad(arena, 'friendly', arena.spawn, 'guard', round.point);
    }
    const defending = round.phase === 'defend' && !round.stageSecured;
    if (defending) this.pushEnemyReserve = undefined;
    else if (wasDefending) {
      this.pushWave = 0;
      for (const [id, duty] of this.pushDuties) if (id < 0) duty.replaceAt = undefined;
    }
    if (this.time < this.pushReviewAt || round.won) return;
    this.pushReviewAt = this.time + .2;
    this.reviewPushGuards(arena, round.index);
    if (this.pushWave && round.phase === 'defend' && !round.stageSecured) {
      if (this.spawnPushEnemy(arena, 'assault', round.point, true)) this.pushWave--;
    }
    if (!defending) {
      const reserve = this.pushReserve();
      if (!reserve.used && reserve.at !== undefined && this.time >= reserve.at
        && this.spawnPushEnemy(arena, 'roam')) reserve.used = true;
    }
    for (const [id, duty] of this.pushDuties) {
      if (duty.withdrawal || duty.replaced || (duty.kind !== 'follow' && duty.stage !== round.index)
        || (id > 0 ? defending : !defending) || duty.replaceAt === undefined || this.time < duty.replaceAt) continue;
      const spawned = id > 0
        ? this.spawnPushSquad(arena, 'friendly', arena.spawn, duty.kind, duty.point)
        : this.spawnPushEnemy(arena, 'assault', round.point, true);
      if (spawned) duty.replaced = true;
    }
  }

  private pushReserve() {
    const { index, phase } = this.pushRound!;
    if (this.pushEnemyReserve?.stage !== index || this.pushEnemyReserve.phase !== phase) {
      this.pushEnemyReserve = { stage: index, phase, used: false };
    }
    const reserve = this.pushEnemyReserve;
    if (reserve.used) return reserve;
    let surviving = 0;
    for (const bot of this.targets) {
      if (bot.cqb.team !== 'hostile' || bot.health.hp <= 0 || bot.cqb.retreatExited) continue;
      if (++surviving <= 2) continue;
      reserve.at = undefined;
      return reserve;
    }
    reserve.at ??= this.time + 10;
    return reserve;
  }

  pushWithdrawalVisible(arena: Arena, target: NavPoint, height: number, ignore?: number) {
    const local = this.pushObserver ?? { ...arena.position, y: arena.position.y + 1.6 };
    const eyes = [local, ...this.remotePlayers.map(player => ({ ...player, y: player.y + 1.6 }))];
    return eyes.some(eye => {
      if (Math.hypot(eye.x - target.x, eye.z - target.z) < 12) return true;
      for (const level of [height * .55, height]) {
        const ray = new Vector3(target.x - eye.x, target.y + level - eye.y, target.z - eye.z);
        const span = ray.length();
        if (span <= .03 || arena.shotDistance(eye, ray.divideScalar(span), span - .03, ignore) === null) return true;
      }
      return false;
    });
  }

  private reviewPushGuards(arena: Arena, stage: number) {
    const bySquad = new Map<number, Enemy[]>();
    for (const bot of this.targets) {
      if (!bot.cqb.pushGuard || bot.health.hp <= 0) continue;
      const squad = bot.cqb.squadId;
      const members = bySquad.get(squad) ?? [];
      members.push(bot);
      bySquad.set(squad, members);
    }
    const removed = new Set<number>();
    for (const [id, duty] of this.pushDuties) {
      if (duty.kind !== 'guard') continue;
      const members = bySquad.get(id) ?? [];
      if (!members.length && (duty.stage < stage || duty.withdrawal)) { removed.add(id); continue; }
      if (members.some(bot => bot.seesPlayer || bot.shotUntil > this.time || bot.cqb.threatUntil > this.time)) duty.contactAt = this.time;
      if (duty.stage >= stage || this.time - (duty.contactAt ?? this.time) < pushRules.guardIdle) continue;
      if (!duty.withdrawal) {
        const entry = arena.layout.push!.entries[duty.stage];
        const side = id % 2 ? 1 : -1;
        const goal = [side * 24, -side * 24, side * 14, -side * 14].map(offset => ({
          x: entry.x, z: entry.z + offset, y: arena.botGround(entry.x, entry.z + offset),
        })).find(p => arena.canOccupy(p.x, p.y + .06, p.z)) ?? entry;
        duty.withdrawal = { goal, at: this.time };
      }
      if (this.time - duty.withdrawal.at >= 3 && members.every(bot => !this.pushWithdrawalVisible(arena, bot, 1.7))) removed.add(id);
    }
    if (!removed.size) return;
    for (const id of removed) this.pushDuties.delete(id);
    for (let i = this.targets.length - 1; i >= 0; i--) {
      const bot = this.targets[i];
      if (!bot.cqb.pushGuard || !removed.has(bot.cqb.squadId)) continue;
      this.cqbNavigation?.cancelObjective(bot);
      this.targets.splice(i, 1);
    }
  }

  readonly squadFirst = new SquadFirst();

  private checkpointStaging(arena: Arena, squad: SquadState, objective: CitySite) {
    if (squad.checkpointStaging?.objective === objective) return squad.checkpointStaging.point;
    const bearing = Math.atan2(squad.leader.z - objective.z, squad.leader.x - objective.x);
    const side = squad.id % 2 ? 1 : -1;
    const angularOffset = (squad.id % 5 + 1) * .23 * side;
    const nearbyAssignments = [...this.squadFirst.squads.values()].filter(other =>
      other !== squad && other.team === squad.team && other.checkpointStaging?.objective === objective);
    let best: { point: NavPoint; score: number } | undefined;
    for (const radius of [30, 43, 54]) for (const offset of [0, .45 * side, -.45 * side, .9 * side, -.9 * side]) {
      const angle = bearing + angularOffset + offset;
      const x = objective.x + Math.cos(angle) * radius, z = objective.z + Math.sin(angle) * radius;
      if (Math.abs(x) >= arena.layout.size.length / 2 - 2 || Math.abs(z) >= arena.layout.size.width / 2 - 2) continue;
      const y = arena.botGround(x, z);
      const point = { x, y, z };
      if (insideCheckpoint(objective, point) || !arena.canOccupy(x, y + .06, z)) continue;
      const surrounding = nearbyAssignments.reduce((cost, other) =>
        cost + Math.max(0, squadLaneClearance - squadDistance(other.checkpointStaging!.point, point)) * 2, 0);
      const score = surrounding + Math.abs(offset) * 10 + (radius - 30) * .35
        + (arena.nearbyCover(x, z, 7).length ? 0 : 8);
      if (!best || best.score > score) best = { point, score };
    }
    if (!best) return;
    squad.checkpointStaging = { objective, point: best.point };
    return best.point;
  }

  stepBots(arena: Arena, dt: number, aimHeight: number, onShot: (origin: Vector3, weapon: WeaponId) => void,
    onFoot?: (actor: Enemy) => void, cityTacticsHz?: (point: NavPoint) => number) {
    this.updateVehicleExposure(arena);
    const exposure = this.vehicleExposure?.cost;
    for (const bot of this.targets) {
      if (bot.health.hp <= 0 || bot.cqb.retreatExited) continue;
      if (bot.cqb.pushGuard && this.pushDuties.get(bot.cqb.squadId)?.withdrawal) continue;
      const recovery = checkCqbBotStall(bot, this.time);
      if (!recovery) continue;
      this.cqbNavigation?.cancelObjective(bot);
      if (recovery === 'expired') {
        bot.health.damage(bot.health.hp + bot.health.shield, this.time);
        this.recordBotDeath(bot);
      }
    }
    this.stepCheckpoint(arena, dt);
    const living = this.targets.filter(bot => bot.health.hp > 0 && !bot.cqb.retreatExited);
    const threat = this.vehicleThreat;
    const priorityTarget = threat && threat.until > this.time && threat.attacker.health.hp > 0 ? threat.attacker : this.focusedEnemy;
    if (!living.length) { this.squadFirst.clear(); return; }
    const vehicle = this.playerVehicle;
    const priorityVehicle = this.vehicleRoster.find(candidate => !candidate.destroyed && candidate.kind === 'xm30')
      ?? (vehicle && Number.isFinite(vehicle.hp) ? vehicle : undefined);
    const vehicleTarget = priorityVehicle ? {
      height: priorityVehicle.aimHeight, handle: priorityVehicle.collider.handle,
      position: { x: priorityVehicle.x, y: priorityVehicle.ground(priorityVehicle.x, priorityVehicle.z), z: priorityVehicle.z },
      explosiveOnly: priorityVehicle.kind === 'xm30',
    } : undefined;
    const perception = vehicleTarget ? { ...arena, vehicleTarget } : arena;
    const navigation = this.cqbNavigation ??= new CqbNavigation(arena, false, this.cqbRoutes);
    const searchLimit = living.length >= 160 ? 1000 : living.length >= 64 ? 1900 : 4800;
    const objective = this.checkpoint?.point;
    const push = this.pushRound;
    const measureSense = Boolean(push && this.profilePerception);
    const pushDefending = push?.phase === 'defend' && !push.stageSecured;
    const roughArea = (point: NavPoint) => ({ x: Math.round(point.x / 18) * 18, y: 0, z: Math.round(point.z / 18) * 18 });
    const roughPlayer = roughArea(arena.position);
    const citySites = arena.map === 'random' ? arena.layout?.sites : undefined;
    const retreatBounds = arena.map === 'random' && this.checkpoint?.phase === 'clear' ? arena.layout?.townBattle ? { length: townBattleSize.city + 50, width: townBattleSize.city + 50 } : arena.layout?.size : undefined;
    const hostileApproach = objective ? this.defenseApproach(arena, objective) : arena.spawn;
    navigation.setObjective(objective);
    const occupied = new Set(living.filter(bot => objective && insideCheckpoint(objective, bot)).map(bot => bot.cqb.team));
    let routeActor = living[0];
    const streetMarch = (owner: Enemy, goal: NavPoint) =>
      navigation.streetPath(owner, goal, String(this.citySquadKey(owner.cqb.team, owner.cqb.squadId)));
    const routes = {
      floors: navigation.floors,
      path: (from: NavPoint, to: NavPoint, avoid?: NavPoint) =>
        navigation.tacticalPath(routeActor, from, to, avoid, searchLimit, routeActor.cqb.team === 'hostile' ? exposure : undefined),
      streetMarch,
      grenadeDanger: (point: NavPoint) => this.grenadeDanger(point),
      priorityTarget,
      night: daylightAt(this.environmentTime).night,
      retreatRoute: (owner: Enemy, goal: NavPoint, alternate: number) => {
        if (Math.hypot(owner.x - goal.x, owner.z - goal.z) < 30 && arena.botSegment(owner, goal)) return [goal];
        const group = `${owner.cqb.team}:retreat:${goal.x}:${goal.z}:${alternate}`;
        return navigation.objectivePath(owner, owner, goal, undefined, group, goal, owner.cqb.team === 'hostile' ? exposure : undefined, 'retreat');
      },
      defenseThreat: (team: Team) => arena.map === 'push'
        ? team === 'hostile' ? roughPlayer : { x: (objective?.x ?? arena.position.x) + 80, y: 0, z: objective?.z ?? arena.position.z }
        : team === 'hostile' ? arena.spawn : hostileApproach,
      march: (owner: Enemy, from: NavPoint, to: NavPoint, avoid?: NavPoint) => {
        const { team, squadId } = owner.cqb;
        const site = to as CitySite;
        let goal = to;
        if (site.cells) {
          const angle = squadId * 2.39996 + (team === 'hostile' ? Math.PI : 0);
          const east = Math.cos(angle), south = Math.sin(angle);
          const cells = [...site.cells].sort((a, b) =>
            (b.x - a.x) * east + (b.z - a.z) * south);
          for (const cell of cells) {
            const x = cell.x + 2.9 * east, z = cell.z + 2.9 * south;
            if (!arena.canOccupy(x, site.y + .06, z)) continue;
            goal = { x, y: site.y, z };
            break;
          }
        }
        const threat = team === 'hostile' ? exposure : undefined;
        if (!threat && citySites && site === objective && !occupied.has(team) && !avoid
          && Math.hypot(from.x - to.x, from.z - to.z) < 18 && arena.botSegment(from, to)) return [to];
        const lane = `${team}:${squadId}`;
        const group = `${lane}:${to.x}:${to.z}`;
        const ordered = Boolean(this.squadFirst.get(owner)?.playerOrder);
        // The generated roads lead from each spawn lane to the central north–south street.
        if (!ordered && arena.map === 'encounter' && !avoid && Math.abs(from.x) > 65) {
          const side = Math.sign(from.x);
          const z = Math.max(townApproachLanes[0], Math.min(townApproachLanes.at(-1)!,
            Math.round(from.z / townApproachSpacing) * townApproachSpacing));
          const x = side * Math.max(54, Math.abs(from.x) - 24);
          const approach = { x, y: arena.botGround(x, z), z };
          if (arena.botSegment(from, approach)) return [approach];
        }
        if (!avoid && (this.time >= 30 || arena.layout.elimination || arena.layout.townBattle) && !owner.seesPlayer && owner.cqb.combatUntil <= this.time) {
          const street = streetMarch(owner, goal);
          if (street?.length && !navigation.squadLaneConflict(lane, from, street, goal)) {
            navigation.cancelObjective(owner);
            return street;
          }
        }
        const route = navigation.objectivePath(owner, from, goal, avoid, group, to, ordered ? undefined : threat,
          ordered ? 'command' : avoid ? 'blocked' : 'ordinary');
        if (route && !route.length && !avoid && citySites) this.garrison.reject(owner, site, this.time);
        return route;
      },
    };
    this.squadFirst.sync(living, living, actor => navigation.cancelObjective(actor));
    navigation.pruneSquadLanes(this.squadFirst.squads);
    if (citySites && objective) this.garrison.update(objective, citySites, living, this.time);
    for (const squad of this.squadFirst.squads.values()) {
      const { leader, team } = squad;
      if (cityTacticsHz) {
        const interval = 1 / cityTacticsHz(leader);
        const phase = (squad.id % 6) / 60;
        const tick = Math.floor((this.time + phase + 1e-6) / interval);
        const previousTick = Math.floor((this.time - dt + phase + 1e-6) / interval);
        if (tick === previousTick && !squad.changed
          && !squad.members.some(bot => bot.cqb.threatUntil > this.time || bot.cqb.suppressedUntil > this.time)) continue;
      }
      const lane = `${team}:${squad.id}`;
      const duty = this.pushDuties.get(this.citySquadKey(team, squad.id));
      const previousBrief = squad.nextBrief;
      this.squadFirst.brief(squad, this.time, team === 'friendly' ? priorityTarget : undefined);
      let station = push ? duty?.kind === 'guard' ? duty.point
        : pushDefending && (team === 'friendly' || duty?.stage === push.index) ? objective
        : team === 'friendly' ? this.followPoint : objective
        : citySites && objective ? squad.members.some(actor => this.garrison.destination(actor) === objective)
          ? objective : this.garrison.destination(leader) : objective;
      if (arena.layout.elimination && team === 'hostile')
        station = this.eliminationSquads.get(this.citySquadKey(team, squad.id))?.station ?? objective;
      if (arena.layout.elimination && team === 'hostile' && !squad.threat) {
        let nearest: Enemy | undefined;
        for (const other of this.squadFirst.squads.values()) {
          if (other.team !== 'friendly') continue;
          if (!nearest || squadDistance(leader, other.leader) < squadDistance(leader, nearest)) nearest = other.leader;
        }
        if (nearest) {
          const estimate = roughArea(nearest);
          squad.threat = { ...estimate, y: arena.botGround(estimate.x, estimate.z) + 1 };
        }
      }
      if (citySites && objective) {
        if (squad.checkpointMission?.objective !== objective) squad.checkpointMission = { objective, station };
        station = squad.checkpointMission.station;
      } else squad.checkpointMission = undefined;
      if (station === this.followPoint && squad.command?.point && squadDistance(station, squad.command.point) < 17)
        station = squad.command.point as CitySite;
      const staging = !station && citySites && objective ? this.checkpointStaging(arena, squad, objective) : undefined;
      if (!station && !staging && (!squad.patrol || previousBrief !== squad.nextBrief)) {
        let cue = squad.threat ?? (team === 'hostile' && this.health.hp > 0 ? roughPlayer : undefined);
        let best = cue ? squadDistance(leader, cue) : Infinity;
        if (!squad.threat) for (const other of this.squadFirst.squads.values()) {
          if (other.team === team) continue;
          const range = squadDistance(leader, other.leader);
          if (range < best) { best = range; cue = roughArea(other.leader); }
        }
        if (cue && (!squad.patrol || squadDistance(squad.patrol, cue) > 18))
          squad.patrol = { x: cue.x, y: arena.botGround(cue.x, cue.z), z: cue.z };
      }
      const withdrawing = duty?.withdrawal?.goal;
      let retreat = withdrawing;
      if (retreatBounds && team === 'hostile' && !retreat) {
        if (squad.command?.kind === 'withdraw') retreat = squad.command.point;
        else {
          const x = retreatBounds.length / 2 - .36, z = retreatBounds.width / 2 - .36;
          const edges = [{ x, z: leader.z }, { x: -x, z: leader.z }, { x: leader.x, z }, { x: leader.x, z: -z }];
          const edge = edges.sort((a, b) => Math.hypot(leader.x - a.x, leader.z - a.z) - Math.hypot(leader.x - b.x, leader.z - b.z))[0];
          retreat = { ...edge, y: arena.botGround(edge.x, edge.z) };
        }
      }
      const goal = retreat ?? station ?? staging ?? squad.patrol;
      const kind = retreat ? 'withdraw' : station === this.followPoint ? 'regroup'
        : station || staging ? (duty?.kind === 'guard' ? 'deploy' : 'attack') : 'move';
      const movingEscort = push && team === 'friendly' && duty?.kind !== 'guard' && !pushDefending;
      const point = goal && (movingEscort ? { ...goal } : goal);
      this.squadFirst.automatic(squad, point && (point.x + ':' + point.y + ':' + point.z + ':' + kind), point ? {
        kind: movingEscort ? 'regroup' : arena.layout.elimination && team === 'hostile' ? 'deploy' : kind,
        point, contains: station && !movingEscort && arena.map !== 'encounter' ? p => insideCheckpoint(station, p) : undefined,
      } : undefined, this.time);
      if (squad.changed) {
        for (const member of squad.members) navigation.cancelActorRoutes(member);
        squad.changed = false;
      }
      if (retreatBounds && team === 'hostile' && retreat) for (const member of squad.members) {
        if (squadDistance(member, retreat) <= 3) member.cqb.retreatExited = true;
      }
      this.squadFirst.advance(squad, this.time, (owner, to, avoid) => {
        if (!avoid && squadDistance(owner, to) < 27 && arena.botSegment(owner, to)
          && !navigation.squadLaneConflict(lane, owner, [to], to)) return [to];
        if (squad.command?.kind === 'withdraw') return routes.retreatRoute(owner, to, owner.cqb.retreatAlternate);
        return routes.march(owner, owner, to, avoid);
      }, p => arena.nearbyCover(p.x, p.z, 48), p => {
        const y = arena.surfaceHeight(p.x, p.z, p.y + .35);
        return arena.canOccupy(p.x, y + .06, p.z) ? { ...p, y } : undefined;
      }, (from, to) => {
        const heading = Math.atan2(to.z - from.z, to.x - from.x);
        const before = squadDistance(from, to);
        for (const length of [9, 5, 2.5]) for (const angle of [0, .55, -.55, 1.15, -1.15, 1.65, -1.65]) {
          const x = from.x + Math.cos(heading + angle) * length, z = from.z + Math.sin(heading + angle) * length;
          const y = arena.surfaceHeight(x, z, from.y + .32);
          const step = { x, y, z };
          if (squadDistance(step, to) < before - .8
            && arena.canOccupy(x, y + .06, z) && arena.botSegment(from, step)) return step;
        }
      }, arena.botSegment, arena.buildingAt, team === 'hostile'
        ? (this.health.hp > 0 ? [arena.position, ...this.remotePlayers] : this.remotePlayers) : []);
      navigation.trackSquadLane(lane, leader, squad.phase === 'march' ? squad.path : []);
    }
    const armoredVehicles = arena.map === 'push' ? this.vehicleRoster.filter(v => !v.destroyed && v.kind === 'xm30') : [];
    const squadArmor = new Map<number, { vehicle: Transport; target: NonNullable<BotWorld['vehicleTarget']> }>();
    if (armoredVehicles.length > 1) for (const squad of this.squadFirst.squads.values()) {
      if (squad.team !== 'hostile') continue;
      const span = (v: Transport) => (v.x - squad.leader.x) ** 2 + (v.z - squad.leader.z) ** 2;
      const vehicle = armoredVehicles.reduce((closest, candidate) => span(candidate) < span(closest) ? candidate : closest);
      squadArmor.set(squad.id, { vehicle, target: { height: vehicle.aimHeight, handle: vehicle.collider.handle,
        position: { x: vehicle.x, y: vehicle.ground(vehicle.x, vehicle.z), z: vehicle.z }, explosiveOnly: true } });
    }
    for (const bot of living) {
      this.stepRecovery(bot, dt);
      const team = bot.cqb.team;
      const squadVehicle = team === 'hostile' ? squadArmor.get(bot.cqb.squadId) : undefined;
      const actorVehicle = squadVehicle?.vehicle ?? priorityVehicle;
      const actorVehicleTarget = squadVehicle?.target ?? vehicleTarget;
      let actorPerception = squadVehicle ? { ...arena, vehicleTarget: squadVehicle.target } : perception;
      let humanDistance = this.health.hp > 0 ? (bot.x - arena.position.x) ** 2 + (bot.z - arena.position.z) ** 2 : Infinity;
      let remote: (typeof this.remotePlayers)[number] | undefined;
      for (const candidate of this.remotePlayers) {
        const distance = (bot.x - candidate.x) ** 2 + (bot.z - candidate.z) ** 2;
        if (distance < humanDistance) {
          humanDistance = distance;
          if (team === 'hostile') remote = candidate;
        }
      }
      if (remote) actorPerception = { ...actorPerception, position: remote };
      routeActor = bot;
      const reload = bot.rifle.reloadAt;
      const gait = bot.gait;
      const duty = this.pushDuties.get(this.citySquadKey(team, bot.cqb.squadId));
      const squad = this.squadFirst.get(bot);
      if (!squad || bot.cqb.retreatExited) continue;
      const command = squad.command;
      const station = command?.point;
      if (bot.cqb.pushGuard && !duty?.withdrawal && Math.hypot(bot.x - arena.position.x, bot.z - arena.position.z) > 450
        && !this.remotePlayers.some(player => Math.hypot(bot.x - player.x, bot.z - player.z) <= 450) && !this.grenadeDanger(bot)) {
        bot.moving = false;
        bot.seesPlayer = false;
        continue;
      }
      const distance = Math.sqrt(humanDistance);
      const combatPriority = squad.phase === 'clear' || bot.seesPlayer || bot.shotUntil > this.time || bot.flashUntil > this.time
        || bot.cqb.threatUntil > this.time || bot.cqb.suppressedUntil > this.time || bot === priorityTarget
        || Boolean(station && station === objective && Math.hypot(bot.x - station.x, bot.z - station.z) < 45);
      const background = Boolean(push && distance > 85 && !combatPriority);
      if (!background && bot.cqb.backgroundSense) bot.cqb.nextSense = this.time;
      bot.cqb.backgroundSense = background;
      let senseStarted = 0;
      stepCqbBot(bot, living, actorPerception, { ...routes, objective: station, atObjective: command?.contains,
          squadOrder: squad, vehicleRisk: team === 'hostile' ? exposure : undefined,
          nearbyActors: (point, radius) => this.squadFirst.nearby(point, radius),
          observeSquad: (target, point) => this.squadFirst.reportSight(squad, bot, target, point, this.time),
          observeSquadHuman: point => this.squadFirst.reportHuman(squad, bot, point, this.time),
          onVehicleRocketAim: (handle, muzzle) => {
            if (actorVehicle?.collider.handle === handle) this.noticeRocketAim(arena, actorVehicle, bot, muzzle);
          },
          deploymentPath: (goal, cost) => navigation.objectivePath(bot, bot, goal, undefined,
            'deployment:' + bot.botId + ':' + squad.revision + ':' + goal.x + ':' + goal.z, goal, cost),
          cancelDeployment: () => navigation.cancelObjective(bot),
          rejoinPath: (goal, nearest) => navigation.objectivePath(bot, bot, goal, undefined,
            `rejoin:${nearest ? 'nearest:' : ''}${bot.botId}:${squad.revision}:${goal.x}:${goal.y}:${goal.z}`, goal,
            team === 'hostile' ? exposure : undefined, squad.playerOrder ? 'command' : 'blocked'),
          cancelRejoin: () => navigation.cancelObjective(bot),
          senseInterval: background ? distance > 220 ? .65 : .32 : 0,
          beginSense: background || measureSense ? () => {
            if (background && squad.observer !== bot && this.backgroundSenseMs >= 1.2 && this.time - bot.cqb.nextSense < .35) return false;
            senseStarted = performance.now();
            return true;
          } : undefined,
          endSense: background || measureSense ? () => {
            const spent = performance.now() - senseStarted;
            if (background) this.backgroundSenseMs += spent;
            if (measureSense) this.senseMs += spent;
          } : undefined,
        },
        this.cqbRoutes, this.time, dt, remote ? 1.45 - .65 * remote.pose - .9 * remote.prone : aimHeight,
        Boolean(remote) || this.health.hp > 0 && (!vehicle || Boolean(vehicleTarget)),
        (origin, direction, distance) => {
          const sight = this.trace(arena, origin, direction, distance, bot);
          if (team === 'hostile' && actorVehicleTarget
            && actorVehicle!.collider.hitDistance(origin, direction, sight.distance + .015) !== null) return true;
          return (sight.hit ? sight.hit.target.cqb?.team !== team : !sight.blocked)
            && (team === 'hostile' || this.health.hp <= 0 || arena.playerHitDistance(origin, direction, sight.distance) === null);
        },
        (origin, direction, target) => {
          if (target && target.health.hp > 0 && target.cqb.team !== team
            && (this.reports[team].get(target)?.until ?? 0) <= this.time && bot.cqb.sighting) {
            const ray = this.spotDirection.copy(bot.cqb.sighting.point).sub(origin);
            const distance = ray.length();
            if (distance > .01 && arena.shotDistance(origin, ray.multiplyScalar(1 / distance), distance) === null) {
              this.reportEnemy(team, target, bot.cqb.sighting.point, spotDuration);
              if (team === 'friendly') target.spottedUntil = this.time + spotDuration;
            }
          }
          this.launch(origin, direction, bot.rifle.id, team === 'hostile', bot);
          if (team === 'hostile' && bot.cqb.observed === 'vehicle') this.vehicleThreat = { attacker: bot, until: this.time + 7 };
          this.notifyBotSound(arena, origin, team, true);
          onShot(origin, bot.rifle.id);
        });
      if (!retreatBounds) this.tryBotGrenade(arena, bot, bot.cqb.observed === 'vehicle' ? actorVehicle : undefined);
      if (bot.moving && bot.cqb.divePose < .08 && bot.cqb.slidePose < .08
        && Math.floor(gait / Math.PI) !== Math.floor(bot.gait / Math.PI)) onFoot?.(bot);
      if (bot.rifle.reloadAt !== reload) {
        this.notifyBotSound(arena, { x: bot.x, y: bot.y + 1, z: bot.z }, team);
      }
    }
    if (retreatBounds) {
      for (let index = this.targets.length - 1; index >= 0; index--) {
        if (this.targets[index].cqb.retreatExited) this.targets.splice(index, 1);
      }
    }
    this.positionBotBoxes(living);
  }

  private readonly mortarImpactVector = new Vector3();

  private positionBotBoxes(actors: readonly Enemy[]) {
    for (const actor of actors) {
      if (actor.cqb.retreatExited) continue;
      const crouch = Math.max(actor.cqb.crouch, actor.cqb.slidePose * .8);
      const prone = actor.cqb.divePose * .85;
      const sin = Math.sin(actor.yaw), cos = Math.cos(actor.yaw);
      for (const [index, part] of targetParts.entries()) {
        const forward = prone * (part.region === 'head' ? .57 : .24);
        const kneelDrop = part.region === 'head' ? .365 : .48;
        const height = Math.max(part.height / 2, part.y - crouch * kneelDrop - actor.cqb.seated * .64) * (1 - prone)
          + (part.region === 'head' ? .43 : .27) * prone;
        const halfX = part.width / 2 + Math.abs(sin) * prone * .27;
        const halfZ = part.depth / 2 + Math.abs(cos) * prone * .27;
        const halfY = part.height / 2 * (1 - prone * .65);
        const x = actor.x - sin * forward, z = actor.z - cos * forward, y = actor.y + height;
        const { bounds } = actor.boxes[index];
        bounds.min.set(x - halfX, y - halfY, z - halfZ);
        bounds.max.set(x + halfX, y + halfY, z + halfZ);
      }
    }
  }

  get focusedEnemy() {
    const mark = this.playerMark;
    return mark && mark.until > this.time && mark.target.health.hp > 0 && !mark.target.cqb.retreatExited
      ? mark.target : undefined;
  }

  get focusedEnemyLocation() {
    return this.focusedEnemy ? this.playerMark?.location : undefined;
  }

  markEnemy(arena: Arena, origin: Vector3, direction: Vector3, range: number) {
    let hit = this.trace(arena, origin, direction, range).hit?.target;
    if (hit?.cqb.team !== 'hostile') {
      let best = Infinity;
      hit = undefined;
      for (const target of this.targets) {
        if (target.health.hp <= 0 || target.cqb.team !== 'hostile' || target.cqb.retreatExited) continue;
        for (const part of target.boxes) {
          const offset = part.bounds.getCenter(this.spotDirection).sub(origin);
          const span = offset.length();
          if (span <= .01 || span > range) continue;
          const along = offset.dot(direction);
          const lateral = Math.sqrt(Math.max(0, span * span - along * along));
          if (along <= 0 || lateral > Math.min(5, .8 + along * .0437)) continue;
          const merit = lateral / (.8 + along) + span * .00004;
          if (merit >= best || this.trace(arena, origin, offset.divideScalar(span), span + .04).hit?.target !== target) continue;
          hit = target;
          best = merit;
        }
      }
    }
    if (!hit) return false;
    this.playerMark = { target: hit, location: { x: hit.x, y: hit.y + .15, z: hit.z }, until: this.time + 15 };
    this.reportEnemy('friendly', hit, hit.boxes[0].bounds.getCenter(this.spotDirection), 15);
    for (const actor of this.targets) {
      if (actor.cqb.team !== 'friendly') continue;
      actor.cqb.nextSense = actor.cqb.nextTargetSearch = this.time;
    }
    return true;
  }

  private reportEnemy(team: Team, target: Enemy, point: Vector3, duration: number) {
    this.reports[team].set(target, { point: point.clone(), ground: target.y, seenAt: this.time, until: this.time + duration });
  }

  teamReports(team: Team) {
    const reports = this.reports[team];
    for (const [target, report] of reports) {
      if (target.health.hp <= 0 || target.cqb.retreatExited || report.until <= this.time) reports.delete(target);
    }
    return [...reports.values()];
  }

  private defenseApproach(arena: Arena, objective: NavPoint) {
    let closest = arena.spawn;
    let distance = Infinity;
    for (const entry of arena.layout?.squads ?? []) {
      if (entry.team !== 'hostile') continue;
      const gap = Math.hypot(entry.x - objective.x, entry.z - objective.z);
      if (gap >= distance) continue;
      distance = gap;
      closest = { x: entry.x, y: arena.botGround(entry.x, entry.z), z: entry.z };
    }
    return closest;
  }

  notifyBotSound(arena: Arena, origin: NavPoint, team?: Team, gunshot = false) {
    if (!this.targets.length) return;
    const ground = arena.surfaceHeight(origin.x, origin.z, origin.y + .05);
    this.squadFirst.hear(origin, ground, team, this.time, gunshot, cqbEngagement.hearing);
    if (this.squadFirst.squads.size) return;
    for (const actor of this.targets) {
      if (actor.health.hp > 0 && actor.cqb.team !== team && !this.squadFirst.get(actor)) {
        hearCqbSound(actor, origin, ground, this.time, gunshot);
      }
    }
  }

  private registerSquad(arena: Arena, team: Team, candidates: NavPoint[], yaw: number) {
    const squadId = this.nextSquadId[team]++;
    if (arena.map === 'random') this.citySquads.set(this.citySquadKey(team, squadId), { team });
    squadRoles.forEach((role, index) => this.spawnMember(candidates[index], team, squadId, role, yaw));
    return squadId;
  }

  private spawnMember(point: NavPoint, team: Team, squadId: number, role: BotRole, yaw: number) {
    const brain = new CqbBot(team, squadId, role);
    brain.nextSense = this.time + this.targets.length % 12 * .01;
    const actor = makeTarget(this.nextBotId++, point, brain);
    actor.yaw = actor.previous.yaw = actor.next.yaw = yaw;
    this.targets.push(actor);
  }
  time = 0;
  readonly playerCoverContacts: CoverContact[] = [];
  hitUntil = 0;
  shotUntil = 0;
  damageUntil = 0;
  hit: Region = 'body';
  impact: Vector3 | null = null;
  impactUntil = 0;

  private stepRecovery(target: Enemy, dt: number) {
    target.health.step(this.time, dt);
    if (target.health.hp < 30) target.recovering = true;
    else if (target.health.hp >= 50) {
      target.recovering = false;
    }
  }

  recordCorpse(position: NavPoint, yaw: number, team: Team, weapon: WeaponId, player = false) {
    this.corpses.push({ x: position.x, y: position.y, z: position.z, yaw, team, weapon, player, faceUp: Math.random() < .5 });
  }

  private logKill(victim: Enemy | undefined, source: Team, shooter?: Enemy, weapon?: BattleWeapon, attackerName?: string) {
    const supportWeapon = attackerName === airCannonAttacker ? '30MM CANON'
      : attackerName === mortarAttacker ? '高爆迫击炮弹' : undefined;
    this.killFeed.unshift({
      id: ++this.nextKillId, until: this.time + 7,
      killer: supportWeapon ? attackerName! : shooter ? `BOT-${shooter.botId}`
        : weapon === 'xm913' || weapon === 'm2qcb' ? 'XM30' : attackerName ?? this.playerName, source,
      victim: victim ? `BOT-${victim.botId}` : this.playerName, team: victim?.cqb.team ?? 'friendly', weapon,
      weaponLabel: supportWeapon,
    });
    if (this.killFeed.length > 8) this.killFeed.pop();
  }

  private recordBotDeath(target: Enemy) {
    const team = target.cqb.team;
    this.recordCorpse(target, target.yaw, team, target.rifle.id);
    this.score[team].deaths++;
    const squad = target.cqb.squadId;
    const duty = this.pushDuties.get(this.citySquadKey(team, squad));
    const push = this.pushRound;
    const defending = push?.phase === 'defend' && !push.stageSecured;
    if (duty && (team === 'friendly' || defending) && duty.replaceAt === undefined && this.targets.filter(actor =>
      actor.health.hp > 0 && actor.cqb.team === team && actor.cqb.squadId === squad).length <= 2) duty.replaceAt = this.time + 10;
    if (team === 'hostile' && push && !push.won && !defending) this.pushReserve();
  }

  private damageTarget(target: Enemy, amount: number, source: Team, onHurt?: (target: Enemy) => void,
    shooter?: Enemy, weapon?: BattleWeapon, attackerName?: string) {
    if (this.replica || target.health.hp === 0) return;
    const before = target.health.hp;
    target.health.damage(amount, this.time);
    if (onHurt && target.health.hp < before && this.time >= target.hurtSoundAt) {
      target.hurtSoundAt = this.time + .28;
      onHurt(target);
    }
    if (target.health.hp === 0) {
      const team = target.cqb.team;
      this.recordBotDeath(target);
      this.logKill(target, source, shooter, weapon, attackerName);
      if (source !== team) this.score[source].kills++;
    }
  }

  private damagePlayer(amount: number, source: Team, shooter?: Enemy, weapon?: BattleWeapon) {
    if (this.health.hp === 0) return;
    this.health.damage(amount, this.time);
    if (this.health.hp === 0) {
      this.score.friendly.deaths++;
      this.logKill(undefined, source, shooter, weapon);
      if (source === 'hostile') this.score.hostile.kills++;
    }
  }
  abandonLife() {
    this.damagePlayer(this.health.hp + this.health.shield, 'friendly');
  }
  cancelHeldGrenade() {
    if (this.grenadeArmed) this.finishGrenade();
  }
  readonly blasts: { position: Vector3; until: number }[] = [];
  readonly projectiles: Projectile[] = [];
  private readonly ray = new Ray();
  private readonly point = new Vector3();
  private readonly targetOrigin = new Vector3();
  private readonly spotDirection = new Vector3();
  private readonly segment = new Vector3();
  private readonly blastRay = new Vector3();
  private readonly bounceNormal = new Vector3();

  private trace(arena: Arena, origin: Vector3, direction: Vector3, range: number, shooter?: Enemy, ignore?: number,
    regionalImpact: number | null = null, ignoreBoundary = false) {
    const obstacle = arena.shotDistance(origin, direction, range, ignore, ignoreBoundary);
    const obstruction = regionalImpact === null ? obstacle : Math.min(regionalImpact, obstacle ?? Infinity);
    let distance = obstruction ?? range;
    let hit: { target: ReturnType<typeof makeTarget>; region: Region } | undefined;
    this.ray.set(origin, direction);
    const endX = origin.x + direction.x * distance, endZ = origin.z + direction.z * distance;
    const left = Math.min(origin.x, endX) - 1.3, right = Math.max(origin.x, endX) + 1.3;
    const front = Math.min(origin.z, endZ) - 1.3, back = Math.max(origin.z, endZ) + 1.3;
    for (const target of this.targets) {
      if (target === shooter || target.health.hp === 0) continue;
      if (target.x < left || target.x > right || target.z < front || target.z > back) continue;
      for (const part of target.boxes) {
        if (part.bounds.containsPoint(origin)) this.point.copy(origin);
        else if (!this.ray.intersectBox(part.bounds, this.point)) continue;
        const depth = this.point.distanceTo(origin);
        if (depth > distance || (depth === distance && (hit || obstruction !== null))) continue;
        distance = depth;
        hit = { target, region: part.region };
      }
    }
    return { distance, hit, blocked: obstruction !== null };
  }

  sightDistance(arena: Arena, origin: Vector3, direction: Vector3, range = 2500, ignore?: number) {
    const result = this.trace(arena, origin, direction, range, undefined, ignore);
    return result.hit || result.blocked ? result.distance : null;
  }

  reticlePoint(arena: Arena, origin: Vector3, direction: Vector3, out: Vector3) {
    const aim = this.trace(arena, origin, direction, this.rifle.id === 'repair' ? this.rifle.spec.range + 5 : this.rifle.spec.range);
    out.copy(origin).addScaledVector(direction, aim.distance);
    if (aim.hit && this.rifle.id === 'rpg7') out.y += rocketDrop(aim.distance);
  }

  shotDirection(arena: Arena, origin: Vector3, direction: Vector3, muzzle: Vector3, out: Vector3, range = this.rifle.spec.range) {
    const aim = this.trace(arena, origin, direction, range);
    out.copy(origin).addScaledVector(direction, aim.distance).sub(muzzle);
    if (out.dot(direction) <= 0.05) out.copy(direction);
    return out.normalize();
  }

  shoot(arena: Arena, origin: Vector3, direction: Vector3, muzzle: Vector3,
    stance: Stance = 'standing', sprint = false, vertical = 1, horizontal = 1) {
    const path = this.shotDirection(arena, origin, direction, muzzle, new Vector3());
    this.launch(muzzle, path, this.rifle.id, false);
    this.notifyBotSound(arena, muzzle, 'friendly', true);
    this.shotUntil = this.time + 0.065;
    this.recoilQueue.push({ rifle: this.rifle, at: this.time + recoilOnset, stance,
      intensity: sprint ? 2 : 1, vertical, horizontal });
    return path;
  }

  shootAsBot(arena: Arena, origin: Vector3, direction: Vector3, muzzle: Vector3, moving: boolean) {
    const path = this.shotDirection(arena, origin, direction, muzzle, new Vector3());
    if (this.rifle.id !== 'rpg7') {
      const distance = this.trace(arena, muzzle, path, 250).distance;
      spreadBotShot(path, this.rifle.spread, false, false, daylightAt(this.environmentTime).night, moving ? distance : undefined);
    }
    this.launch(muzzle, path, this.rifle.id, false);
    this.notifyBotSound(arena, muzzle, 'friendly', true);
    this.shotUntil = this.time + .08;
    this.rifle.kick(this.time, 'standing', this.rifle.id !== 'rpg7' && moving ? 2 : 1);
    return path;
  }

  acceptMatchShot(arena: Arena, shot: MatchShot, attackerName = '玩家') {
    const [, weapon, x, y, z, dx, dy, dz, fuse] = shot;
    const origin = new Vector3(x, y, z), direction = new Vector3(dx, dy, dz);
    if (weapon === 'm67') {
      if (fuse !== undefined && direction.lengthSq() < 1000) this.addGrenade(origin, direction, this.time + Math.min(grenade.fuse, Math.max(0, fuse)), undefined, undefined, attackerName);
    } else if (direction.lengthSq() > .1) {
      this.launch(origin, direction.normalize(), weapon, false, undefined, undefined, attackerName);
      this.notifyBotSound(arena, origin, 'friendly', true);
    }
  }

  applyMatchDamage(amount: number) {
    this.damagePlayer(amount, 'hostile');
    this.damageUntil = this.time + .25;
  }

  primeGrenade() {
    if (!this.armed || this.rifle.id !== 'm67' || this.grenadeArmed || this.explosiveCooldown > 0) return;
    this.rifle.ammo--;
    this.grenadeDeadline = this.time + grenade.fuse;
  }

  private finishGrenade() {
    this.grenadeDeadline = null;
    this.explosiveReadyAt.set(this.rifle, this.time + RangeCombat.explosiveInterval);
  }

  throwGrenade(arena: Arena, direction: Vector3) {
    const explodeAt = this.grenadeDeadline;
    if (explodeAt === null || this.time >= explodeAt) return;
    this.finishGrenade();
    const { origin, velocity } = this.playerGrenadeLaunch(arena, direction);
    this.addGrenade(origin, velocity, explodeAt);
    return { origin, velocity, fuse: explodeAt - this.time };
  }

  private playerGrenadeLaunch(arena: Arena, direction: Vector3) {
    const { x, y, z } = arena.position;
    const origin = new Vector3(x, y + 1.05, z);
    const angle = Math.max(-.6, Math.min(Math.PI / 4, Math.asin(direction.y) + .24));
    const speed = grenade.throwSpeed * Math.SQRT2;
    const velocity = direction.clone().setY(0).normalize()
      .multiplyScalar(Math.cos(angle) * speed).setY(Math.sin(angle) * speed);
    return { origin, velocity };
  }

  grenadePreview(arena: Arena, direction: Vector3) {
    const { origin, velocity } = this.playerGrenadeLaunch(arena, direction);
    const points = [origin.clone()];
    const step = controls.fixedStep;
    const end = Math.min(grenade.fuse, (this.grenadeDeadline ?? this.time + grenade.fuse) - this.time);
    const segment = new Vector3();
    for (let t = 0, index = 1; t < end; t += step, index++) {
      const dt = Math.min(step, end - t);
      segment.copy(velocity).multiplyScalar(dt);
      segment.y -= .5 * grenade.gravity * dt * dt;
      const span = segment.length();
      if (span <= 1e-5) break;
      segment.divideScalar(span);
      const hit = arena.shotDistance(origin, segment, span);
      origin.addScaledVector(segment, hit ?? span);
      velocity.y -= grenade.gravity * dt;
      if (index % 3 === 0 || hit !== null || t + step >= end) points.push(origin.clone());
      if (hit !== null) break;
    }
    return points;
  }

  private addGrenade(origin: Vector3, velocity: Vector3, explodeAt: number, shooter?: Enemy, landing?: NavPoint, attackerName?: string) {
    this.grenades.push({ position: origin.clone(), previous: origin.clone(), velocity, explodeAt, shooter, landing, attackerName });
  }

  grenadeDanger(point: NavPoint, padding = 0) {
    let closest: NavPoint | undefined, distance = grenade.radius + padding;
    for (const frag of this.grenades) {
      const impact = frag.landing ?? frag.position;
      const gap = Math.hypot(impact.x - point.x, impact.y - point.y, impact.z - point.z);
      if (gap < distance) { distance = gap; closest = impact; }
    }
    return closest;
  }

  private readonly grenadeVehiclePlans = new WeakMap<Transport, { danger: NavPoint; yaw?: number; until: number }>();
  private rocketVehicleThreats = new WeakMap<Transport, { actor: Enemy; origin: Vector3; until: number }>();
  private rocketVehiclePlans = new WeakMap<Transport, { target?: NavPoint; until: number }>();

  rocketVehicleDestination(vehicle: Transport) {
    const plan = this.rocketVehiclePlans.get(vehicle);
    return plan && plan.until > this.time ? plan.target : undefined;
  }

  noticeRocketAim(arena: Arena, vehicle: Transport, actor: Enemy, muzzle: Vector3) {
    if (actor.cqb.team !== 'hostile' || vehicle.occupied || vehicle.destroyed) return;
    const previous = this.rocketVehicleThreats.get(vehicle);
    if (previous && previous.until - this.time > .20) return;
    const turret = new Vector3(vehicle.x, vehicle.ground(vehicle.x, vehicle.z) + vehicle.aimHeight, vehicle.z);
    const ray = muzzle.clone().sub(turret);
    const range = ray.length();
    if (range < .01 || arena.shotDistance(turret, ray.divideScalar(range), range, vehicle.collider.handle) !== null) return;
    this.rocketVehicleThreats.set(vehicle, { actor, origin: muzzle.clone(), until: this.time + .35 });
  }

  evadeRocketVehicle(arena: Arena, vehicle: Transport, dt: number) {
    if (vehicle.occupied || vehicle.destroyed) {
      this.rocketVehiclePlans.delete(vehicle);
      this.rocketVehicleThreats.delete(vehicle);
      return false;
    }
    const threat = this.rocketVehicleThreats.get(vehicle);
    const aiming = threat && threat.until > this.time && threat.actor.health.hp > 0;
    let plan = this.rocketVehiclePlans.get(vehicle);
    const arrived = plan?.target && Math.hypot(plan.target.x - vehicle.x, plan.target.z - vehicle.z) < .75;
    if (arrived || plan && this.time >= plan.until) plan = undefined;
    if (!plan && aiming) {
      const origin = threat.origin;
      const away = Math.atan2(origin.x - vehicle.x, origin.z - vehicle.z);
      const road = arena.isRoadAt(vehicle.x, vehicle.z, 0, arena.map === 'push');
      let best = -Infinity;
      let target: NavPoint | undefined;
      const headings = [away + 1.55, away - 1.55, away + .85, away - .85, away, vehicle.yaw, vehicle.yaw + Math.PI];
      for (const length of [12, 7, 3.5]) for (const yaw of headings) {
        const turn = Math.atan2(Math.sin(yaw - vehicle.yaw), Math.cos(yaw - vehicle.yaw));
        const hullYaw = Math.abs(turn) > Math.PI / 2 ? yaw + Math.PI : yaw;
        const dx = -Math.sin(yaw) * length, dz = -Math.cos(yaw) * length;
        const x = vehicle.x + dx, z = vehicle.z + dz;
        if (road && !arena.isRoadAt(x, z, .7, arena.map === 'push')) continue;
        if (!arena.canPlaceVehicle(x, z, hullYaw, vehicle.kind, vehicle.collider.handle, true)
          || !vehicle.collider.clear(vehicle.x, vehicle.z, hullYaw, dx, dz)) continue;
        const y = vehicle.ground(x, z);
        const sight = new Vector3(x, y + vehicle.aimHeight, z).sub(origin);
        const span = sight.length();
        const breaksSight = span > .01 && arena.shotDistance(origin, sight.divideScalar(span), span, vehicle.collider.handle) !== null;
        const score = Number(breaksSight) * 15 + Math.abs(Math.sin(yaw - away)) * length + length * .25
          - Math.min(Math.abs(turn), Math.PI - Math.abs(turn)) * 8;
        if (score > best) { best = score; target = { x, y, z }; }
      }
      plan = { target, until: this.time + (target ? 2.8 : .25) };
      this.rocketVehiclePlans.set(vehicle, plan);
    }
    if (!plan?.target) {
      if (!aiming) this.rocketVehiclePlans.delete(vehicle);
      return false;
    }
    const dx = plan.target.x - vehicle.x, dz = plan.target.z - vehicle.z;
    const yaw = Math.atan2(-dx, -dz);
    let turn = Math.atan2(Math.sin(yaw - vehicle.yaw), Math.cos(yaw - vehicle.yaw));
    const reverse = Math.abs(turn) > Math.PI / 2;
    if (reverse) turn -= Math.sign(turn) * Math.PI;
    const cap = Math.min(vehicle.maxSpeed, Math.sqrt(vehicle.brakingRate * Math.max(0, Math.hypot(dx, dz) - .4)));
    vehicle.driveAligned(turn, reverse, dt, cap);
    return true;
  }

  evadeGrenadeVehicle(vehicle: Transport, dt: number) {
    const danger = this.grenadeDanger({ x: vehicle.x, y: vehicle.ground(vehicle.x, vehicle.z), z: vehicle.z }, 4);
    if (!danger || vehicle.occupied || vehicle.destroyed) {
      this.grenadeVehiclePlans.delete(vehicle);
      return false;
    }
    let plan = this.grenadeVehiclePlans.get(vehicle);
    if (plan?.danger !== danger || this.time >= plan.until) {
      plan = { danger, until: this.time + .2 };
      const angle = Math.atan2(danger.x - vehicle.x, danger.z - vehicle.z);
      let best = -Infinity;
      for (const offset of [0, .65, -.65, 1.25, -1.25, 1.7, -1.7]) {
        const yaw = angle + offset;
        const dx = -Math.sin(yaw) * 7, dz = -Math.cos(yaw) * 7;
        const turn = Math.atan2(Math.sin(yaw - vehicle.yaw), Math.cos(yaw - vehicle.yaw));
        const heading = Math.abs(turn) > Math.PI / 2 ? yaw + Math.PI : yaw;
        if (!vehicle.collider.clear(vehicle.x, vehicle.z, heading, dx, dz)) continue;
        const score = Math.hypot(vehicle.x + dx - danger.x, vehicle.z + dz - danger.z)
          - Math.min(Math.abs(turn), Math.PI - Math.abs(turn)) * 2;
        if (score > best) { best = score; plan.yaw = yaw; }
      }
      this.grenadeVehiclePlans.set(vehicle, plan);
    }
    if (plan.yaw === undefined) { vehicle.drive(false, false, 0, dt, 0); return true; }
    let turn = Math.atan2(Math.sin(plan.yaw - vehicle.yaw), Math.cos(plan.yaw - vehicle.yaw));
    const reverse = Math.abs(turn) > Math.PI / 2;
    if (reverse) turn -= Math.sign(turn) * Math.PI;
    vehicle.driveAligned(turn, reverse, dt, 8);
    return true;
  }

  private grenadeImpact(arena: Arena, frag: GrenadeFlight) {
    const point = frag.position.clone(), velocity = frag.velocity.clone(), segment = new Vector3();
    for (let elapsed = 0; elapsed < frag.explodeAt - this.time; elapsed += .1) {
      const step = Math.min(.1, frag.explodeAt - this.time - elapsed);
      segment.copy(velocity).multiplyScalar(step);
      segment.y -= .5 * grenade.gravity * step * step;
      const span = segment.length();
      if (span < 1e-5) return point;
      segment.divideScalar(span);
      const hit = arena.shotDistance(point, segment, span);
      point.addScaledVector(segment, hit ?? span);
      if (hit !== null) return point;
      velocity.y -= grenade.gravity * step;
    }
    return point;
  }

  private tryBotGrenade(arena: Arena, bot: Enemy, vehicle?: Transport) {
    if (!bot.grenadeCount || bot.recovering || this.time < bot.grenadeCheckAt || this.grenadeDanger(bot)) return;
    const contact = bot.cqb.sighting;
    if (!contact || contact.seenAt <= bot.grenadeContactAt || this.time - contact.seenAt > 12
      || Math.hypot(contact.point.x - bot.x, contact.point.z - bot.z) > grenade.botReach
      || this.grenades.some(({ shooter }) => shooter?.cqb.team === bot.cqb.team && shooter.cqb.squadId === bot.cqb.squadId)) return;
    const origin = new Vector3(bot.x, bot.y + 1.35 - .35 * bot.cqb.crouch, bot.z);
    if (bot.seesPlayer && bot.cqb.observed !== 'vehicle') {
      const ray = contact.point.clone().sub(origin);
      const span = ray.length();
      if (span < .01 || arena.shotDistance(origin, ray.divideScalar(span), span) === null) return;
    }
    bot.grenadeContactAt = contact.seenAt;
    bot.grenadeCheckAt = this.time + 3;
    if (Math.random() >= .5) return;
    const destination = new Vector3(contact.point.x, contact.ground + .22, contact.point.z);
    // Sample the arc against the same arena collision used by the live throwable.
    for (const duration of [.6, .85, 1.1, 1.35, 1.6, 1.9]) {
      const velocity = destination.clone().sub(origin).multiplyScalar(1 / duration);
      velocity.y += .5 * grenade.gravity * duration;
      if (velocity.lengthSq() > grenade.throwSpeed ** 2) continue;
      const previous = origin.clone(), point = new Vector3(), segment = new Vector3();
      const steps = Math.ceil(duration / .08);
      let clear = true;
      for (let index = 1; index <= steps; index++) {
        const t = duration * index / steps;
        point.copy(origin).addScaledVector(velocity, t);
        point.y -= .5 * grenade.gravity * t * t;
        segment.subVectors(point, previous);
        const distance = segment.length();
        if (distance > .001 && arena.shotDistance(previous, segment.multiplyScalar(1 / distance), distance, vehicle?.collider.handle) !== null) {
          clear = false;
          break;
        }
        previous.copy(point);
      }
      if (!clear) continue;
      bot.grenadeCount--;
      bot.grenadeCheckAt = this.time + 60;
      if (vehicle) this.vehicleThreat = { attacker: bot, until: this.time + 7 };
      this.addGrenade(origin, velocity, this.time + grenade.fuse, bot, destination);
      break;
    }
  }


  fireVehicle(arena: Arena, vehicle: Transport, origin: Vector3, direction: Vector3, id: VehicleWeapon) {
    this.launch(origin, direction, id, false, undefined, vehicle);
    this.notifyBotSound(arena, origin, 'friendly', true);
  }

  fireAirCannon(origin: Vector3, direction: Vector3) {
    this.launch(origin, direction, 'xm913', false, undefined, undefined, airCannonAttacker);
  }

  airTerrainImpact?: (origin: Vector3, direction: Vector3, range: number) => number | null;

  private readonly proximityPoint = new Vector3();
  private proximityHit(arena: Arena, position: Vector3, direction: Vector3, range: number, firingVehicle?: Transport) {
    let hit = Infinity;
    const sample = (center: Vector3, ignore?: number) => {
      const along = Math.max(0, Math.min(range, this.proximityPoint.copy(center).sub(position).dot(direction)));
      if (along >= hit) return;
      this.proximityPoint.copy(position).addScaledVector(direction, along);
      this.blastRay.subVectors(center, this.proximityPoint);
      const distance = this.blastRay.length();
      if (distance <= 1 && (distance < .001 || arena.shotDistance(this.proximityPoint,
        this.blastRay.divideScalar(distance), distance, ignore) === null)) hit = along;
    };
    for (const target of this.targets) {
      if (target.cqb.team === 'hostile' && target.health.hp > 0) sample(target.boxes[0].bounds.getCenter(this.targetOrigin));
    }
    for (const vehicle of this.vehicleRoster) {
      if (vehicle === firingVehicle || vehicle.destroyed) continue;
      const { width, length, height } = vehicleSpecs[vehicle.kind];
      const base = vehicle.ground(vehicle.x, vehicle.z);
      const center = this.targetOrigin.set(vehicle.x, base + height * .5, vehicle.z);
      const along = Math.max(0, Math.min(range, this.proximityPoint.copy(center).sub(position).dot(direction)));
      this.proximityPoint.copy(position).addScaledVector(direction, along);
      const cos = Math.cos(vehicle.yaw), sin = Math.sin(vehicle.yaw);
      const dx = this.proximityPoint.x - vehicle.x, dz = this.proximityPoint.z - vehicle.z;
      const x = Math.max(-width / 2, Math.min(width / 2, dx * cos - dz * sin));
      const z = Math.max(-length / 2, Math.min(length / 2, dx * sin + dz * cos));
      center.set(vehicle.x + x * cos + z * sin, Math.max(base, Math.min(base + height, this.proximityPoint.y)),
        vehicle.z - x * sin + z * cos);
      sample(center, vehicle.collider.handle);
    }
    return Number.isFinite(hit) ? hit : null;
  }

  private launch(origin: Vector3, direction: Vector3, id: BattleWeapon, enemy: boolean, shooter?: Enemy, firingVehicle?: Transport, attackerName?: string) {
    this.projectiles.push({
      start: origin.clone(), previous: origin.clone(), position: origin.clone(),
      direction: direction.clone(), remaining: battleWeapons[id].range, stoppedAt: null,
      enemy, shooter, firingVehicle, attackerName, passedPlayer: false, id, traveled: 0,
    });
  }

  stepProjectiles(arena: Arena, dt: number, onSound?: (cue: 'pass' | 'impact' | 'blast', point: Vector3) => void,
    onHurt?: (target: Enemy) => void) {
    const firstLiveSmoke = this.rocketSmoke.findIndex(puff => this.time - puff.born < RangeCombat.smokeLifetime);
    if (firstLiveSmoke < 0) this.rocketSmoke.length = 0;
    else if (firstLiveSmoke > 0) this.rocketSmoke.splice(0, firstLiveSmoke);
    for (const slot of this.grenadeSlots) {
      if (!this.grenadeArmed || slot !== this.rifle) {
        slot.ammo = this.cooldownFor(slot) > 0 ? 0 : slot.spec.capacity;
      }
    }
    while (this.recoilQueue[0]?.at <= this.time) {
      const kick = this.recoilQueue.shift()!;
      kick.rifle.kick(this.time, kick.stance, kick.intensity, kick.vertical, kick.horizontal);
    }
    while ((this.killFeed.at(-1)?.until ?? Infinity) <= this.time) this.killFeed.pop();
    if (this.grenadeDeadline !== null && this.time >= this.grenadeDeadline) {
      this.finishGrenade();
      const { x, y, z } = arena.position;
      const origin = new Vector3(x, y + .8, z);
      this.explode(arena, origin, this.segment.set(0, 0, 0), grenade.damage, undefined, onHurt, 'm67');
      this.notifyBotSound(arena, origin);
      onSound?.('blast', origin);
    }
    for (let index = this.grenades.length - 1; index >= 0; index--) {
      const frag = this.grenades[index];
      frag.landing ??= this.grenadeImpact(arena, frag);
      frag.previous.copy(frag.position);
      if (frag.velocity.lengthSq() > 0) {
        this.segment.copy(frag.velocity).multiplyScalar(dt);
        this.segment.y -= .5 * grenade.gravity * dt ** 2;
        const distance = this.segment.length();
        if (distance > .0001) {
          const ray = this.segment.multiplyScalar(1 / distance);
          const hit = arena.throwableImpact(frag.position, ray, distance);
          frag.velocity.y -= grenade.gravity * dt;
          if (!hit) frag.position.addScaledVector(ray, distance);
          else {
            const normal = this.bounceNormal.copy(hit.normal);
            const normalSpeed = frag.velocity.dot(normal);
            frag.position.addScaledVector(ray, hit.timeOfImpact).addScaledVector(normal, .045);
            frag.velocity.addScaledVector(normal, -1.38 * Math.min(0, normalSpeed)).multiplyScalar(.64);
            if (normal.y > .55 && frag.velocity.lengthSq() < 2.5) frag.velocity.set(0, 0, 0);
            frag.landing = this.grenadeImpact(arena, frag);
          }
        }
      }
      if (this.time < frag.explodeAt) continue;
      this.explode(arena, frag.position, this.segment.set(0, 0, 0), grenade.damage, frag.shooter, onHurt, 'm67', undefined, undefined, frag.attackerName);
      this.notifyBotSound(arena, frag.position);
      onSound?.('blast', frag.position);
      this.grenades.splice(index, 1);
    }
    while (this.blasts.length && this.blasts[0].until <= this.time) this.blasts.shift();
    for (const rifle of this.arsenal) if (!this.armed || rifle !== this.rifle) rifle.step(this.time, dt, false);
    for (let index = 0; index < this.projectiles.length;) {
      const projectile = this.projectiles[index];
      if (projectile.stoppedAt !== null) {
        if (this.time - projectile.stoppedAt >= 0.065) {
          this.projectiles.splice(index, 1);
          continue;
        }
      } else {
        const { position, enemy, id } = projectile;
        const spec = battleWeapons[id];
        const span = Math.min(projectile.remaining, spec.projectileSpeed * dt);
        const rocket = id === 'rpg7';
        const cannon = id === 'xm913';
        const explosive = rocket || cannon;
        this.segment.copy(projectile.direction).multiplyScalar(span);
        if (explosive) {
          const next = projectile.traveled + span;
          const drop = cannon ? xm913Drop : rocketDrop;
          this.segment.y -= drop(next) - drop(projectile.traveled);
        }
        const travel = this.segment.length();
        if (travel <= 0) { this.projectiles.splice(index, 1); continue; }
        const direction = this.segment.multiplyScalar(1 / travel);
        const { shooter } = projectile;
        const airCannon = projectile.attackerName === airCannonAttacker;
        const regionalImpact = airCannon ? this.airTerrainImpact?.(position, direction, travel) : null;
        const trace = this.trace(arena, position, direction, travel, shooter, projectile.firingVehicle?.collider.handle, regionalImpact, airCannon);
        const vehicle = this.playerVehicle;
        const playerHit = this.health.hp > 0 && !vehicle && (enemy || shooter)
          ? arena.playerHitDistance(position, direction, trace.distance) : null;
        let remoteHit = playerHit ?? trace.distance;
        let remoteId: string | undefined;
        if (enemy) {
          this.remoteRay.set(position, direction);
          for (const player of this.remotePlayers) {
            const height = Math.max(.38, 1.76 - .60 * player.pose - 1.32 * player.prone - .75 * player.seated);
            this.remoteBounds.min.set(player.x - .29, player.y + .04, player.z - .29);
            this.remoteBounds.max.set(player.x + .29, player.y + height, player.z + .29);
            const hit = this.remoteRay.intersectBox(this.remoteBounds, this.remoteIntersection);
            if (!hit) continue;
            const distance = hit.distanceTo(position);
            if (distance < remoteHit) { remoteHit = distance; remoteId = player.id; }
          }
        }
        const vehicleHit = enemy && vehicle && !explosive && vehicle.kind !== 'xm30'
          ? vehicle.collider.hitDistance(position, direction, trace.distance + .015) : null;
        const { blocked } = trace;
        const proximity = cannon ? this.proximityHit(arena, position, direction, trace.distance, projectile.firingVehicle) : null;
        const distance = remoteId ? Math.min(proximity ?? Infinity, remoteHit) : proximity ?? playerHit ?? trace.distance;
        const hit = playerHit === null && !remoteId ? trace.hit : undefined;
        if (!explosive) {
          const team = shooter?.cqb?.team ?? 'friendly';
          const endX = position.x + direction.x * distance, endZ = position.z + direction.z * distance;
          const margin = cqbEngagement.nearMiss;
          const left = Math.min(position.x, endX) - margin, right = Math.max(position.x, endX) + margin;
          const front = Math.min(position.z, endZ) - margin, back = Math.max(position.z, endZ) + margin;
          for (const target of this.targets) {
            if (!target.cqb || target.cqb.team === team || target === shooter
              || target.health.hp <= 0 || target === hit?.target) continue;
            if (target.x < left || target.x > right || target.z < front || target.z > back) continue;
            if (projectile.suppressionHits?.has(target.botId)) continue;
            let separation = Infinity, along = 0;
            for (const { bounds } of target.boxes) {
              bounds.getCenter(this.point).sub(position);
              const t = Math.max(0, Math.min(distance, this.point.dot(direction)));
              this.point.addScaledVector(direction, -t);
              const d = this.point.lengthSq();
              if (d >= separation) continue;
              separation = d;
              along = t;
              this.targetOrigin.copy(this.point);
            }
            if (separation > cqbEngagement.nearMiss ** 2) continue;
            const close = separation <= cqbEngagement.suppressionRadius ** 2;
            const near = this.point.copy(position).addScaledVector(direction, along);
            const impact = blocked && playerHit === null && !hit && distance - along < .08
              && separation <= 1.25 ** 2;
            const width = Math.sqrt(separation);
            const burstRange = separation <= cqbEngagement.burstSuppressionRadius ** 2;
            const canEvade = !projectile.evasionHits?.has(target.botId);
            if (!canEvade && !burstRange && !impact) continue;
            const exposed = width < .06 || arena.shotDistance(near, this.targetOrigin.divideScalar(width), width) === null;
            const counted = !projectile.nearMisses?.has(target.botId) && (impact || burstRange && exposed);
            const sustained = counted && this.time - target.cqb.nearMissAt <= cqbEngagement.burstSuppressionWindow;
            const suppress = impact || close && exposed || sustained;
            if (suppress) (projectile.suppressionHits ??= new Set()).add(target.botId);
            if (counted) {
              (projectile.nearMisses ??= new Set()).add(target.botId);
              target.cqb.nearMissAt = this.time;
            }
            const evade = canEvade && (exposed || impact);
            if (evade) (projectile.evasionHits ??= new Set()).add(target.botId);
            if (suppress || evade) {
              const estimate = near.clone().addScaledVector(direction, -Math.min(12, projectile.traveled + along));
              alertCqbBot(target, estimate, this.time, suppress, false, projectile.start, evade);
            }
          }
        }
        if (onSound && enemy && !projectile.passedPlayer && playerHit === null) {
          this.point.set(arena.position.x, arena.position.y + 1.15, arena.position.z).sub(position);
          const along = this.point.dot(direction);
          if (along >= 0 && along <= distance && this.point.lengthSq() - along ** 2 <= 16) {
            projectile.passedPlayer = true;
            onSound('pass', this.point.copy(position).addScaledVector(direction, along));
          }
        }
        projectile.previous.copy(projectile.position);
        projectile.position.addScaledVector(direction, distance);
        const nextTravel = projectile.traveled + span * distance / travel;
        if (rocket) {
          const spacing = 1.75;
          for (let offset = (Math.floor(projectile.traveled / spacing) + 1) * spacing; offset <= nextTravel; offset += spacing) {
            const fraction = (offset - projectile.traveled) / (nextTravel - projectile.traveled);
            this.rocketSmoke.push({ position: projectile.previous.clone().lerp(projectile.position, fraction), born: this.time });
          }
          if (this.rocketSmoke.length > RangeCombat.smokeLimit) {
            this.rocketSmoke.splice(0, this.rocketSmoke.length - RangeCombat.smokeLimit);
          }
        }
        projectile.traveled = nextTravel;
        projectile.remaining = Math.max(0, projectile.remaining - span * distance / travel);
        const impacted = hit || blocked || proximity !== null || playerHit !== null || remoteId;
        if (impacted || projectile.remaining <= 0) projectile.stoppedAt = this.time;
        if (explosive && projectile.stoppedAt !== null && (!airCannon || impacted)) {
          this.explode(arena, position, direction, spec.damage, shooter, onHurt, id, projectile.firingVehicle, undefined, projectile.attackerName);
          this.notifyBotSound(arena, position);
          onSound?.('blast', position);
        } else if (hit || blocked || playerHit !== null || remoteId) {
          this.notifyBotSound(arena, position);
          this.impact = projectile.position.clone();
          this.impactUntil = this.time + 0.07;
          if (Math.hypot(position.x - arena.position.x, position.y - arena.position.y - 1, position.z - arena.position.z) < 26) {
            onSound?.('impact', position);
          }
        }
        if (vehicleHit !== null && vehicle) vehicle.damage(spec.damage);
        if (remoteId && !explosive) this.onRemoteDamage?.(remoteId, spec.damage);
        if (!remoteId && playerHit !== null && enemy && !explosive) {
          rememberCoverContact(this.playerCoverContacts, projectile.start, this.time);
          this.damagePlayer(spec.damage, 'hostile', shooter, id);
          this.damageUntil = this.time + 0.25;
        }
        if (hit && !explosive && hit.target.cqb.team !== (shooter?.cqb.team ?? 'friendly')) {
          if (!shooter && hit.target.cqb.team === 'hostile') {
            this.hit = hit.region;
            this.hitUntil = this.time + 0.19;
          }
          hit.target.flashUntil = this.time + 0.13;
          alertCqbBot(hit.target, projectile.previous.clone().addScaledVector(direction, -8), this.time, true, true, projectile.start);
          this.damageTarget(hit.target, spec.damage * (hit.region === 'head' ? spec.headMultiplier : 1),
            shooter?.cqb.team ?? 'friendly', onHurt, shooter, id, projectile.attackerName);
        }
      }
      index += 1;
    }
  }

  mortarImpact(arena: Arena, point: Vector3, crew?: Enemy) {
    this.explode(arena, point, this.mortarImpactVector.set(0, 0, 0), 180, crew, undefined, undefined, undefined, mortarRadius, mortarAttacker);
  }

  private explode(arena: Arena, position: Vector3, direction: Vector3, damage: number, shooter?: Enemy,
    onHurt?: (target: Enemy) => void, weapon: BattleWeapon = 'rpg7', firingVehicle?: Transport, blastRadius?: number, attackerName?: string) {
    const radius = blastRadius ?? (weapon === 'm67' ? grenade.radius : rocketBlastRadius);
    const origin = position.clone().addScaledVector(direction, -0.04);
    this.blasts.push({ position: position.clone(), until: this.time + 0.38 });
    const blastDamage = (x: number, y: number, z: number, ignore?: number) => {
      this.blastRay.set(x, y, z).sub(origin);
      const distance = blastRadius === undefined ? this.blastRay.length() : Math.hypot(this.blastRay.x, this.blastRay.z);
      if (distance >= radius) return 0;
      const obstructed = blastRadius === undefined && distance > .01
        && arena.shotDistance(origin, this.blastRay.multiplyScalar(1 / distance), distance, ignore, attackerName === airCannonAttacker) !== null;
      return damage * (1 - distance / radius) * (obstructed ? .5 : 1);
    };
    for (const target of this.targets) {
      if (target.health.hp === 0 || target.cqb?.team === (shooter?.cqb?.team ?? 'friendly')) continue;
      const amount = blastDamage(target.x, target.y + 0.94, target.z);
      if (amount <= 0) continue;
      this.damageTarget(target, amount, shooter?.cqb.team ?? 'friendly', onHurt, shooter, blastRadius === undefined ? weapon : undefined, attackerName);
      alertCqbBot(target, origin, this.time, true, true);
      target.flashUntil = this.time + 0.13;
      this.hit = 'body';
      this.hitUntil = this.time + 0.19;
    }
    if (shooter?.cqb.team === 'friendly' || blastRadius !== undefined && !shooter) return;
    if (shooter?.cqb.team === 'hostile') for (const player of this.remotePlayers) {
      const amount = blastDamage(player.x, player.y + Math.max(.32, .85 - .4 * player.prone), player.z);
      if (amount > 0) this.onRemoteDamage?.(player.id, amount);
    }
    const vehicle = this.playerVehicle;
    for (const target of this.vehicleRoster) {
      if (target === firingVehicle || target === vehicle || target.destroyed) continue;
      const amount = blastDamage(target.x, target.ground(target.x, target.z) + target.aimHeight, target.z, target.collider.handle);
      if (amount > 0) target.damage(amount);
    }
    if (firingVehicle && vehicle === firingVehicle) return;
    const amount = blastDamage(arena.position.x, arena.position.y + (vehicle?.aimHeight ?? .8), arena.position.z, vehicle?.collider.handle);
    if (vehicle) vehicle.damage(amount);
    else if (amount > 0) {
      this.damagePlayer(amount, shooter?.cqb.team ?? 'friendly', shooter, weapon);
      this.damageUntil = this.time + 0.25;
    }
  }

  reset() {
    this.disposePerception();
    this.eliminationSquads.clear();
    this.eliminationRetryAt = 0;
    this.squadFirst.clear();
    this.garrison.clear();
    this.pushDuties.clear(); this.pushSpawnCounts.clear(); this.pushSecuredEvents.length = 0; this.pushWave = this.pushReviewAt = 0;
    this.pushEnemyReserve = undefined;
    this.environmentTime = 0;
    this.playerMark = undefined;
    this.reports.friendly.clear();
    this.reports.hostile.clear();
    this.grenades.length = this.killFeed.length = this.rocketSmoke.length = 0;
    this.time = this.hitUntil = this.shotUntil = this.damageUntil = this.impactUntil = 0;
    this.playerCoverContacts.length = 0;
    this.projectiles.length = 0;
    this.blasts.length = 0;
    this.impact = null;
    this.resetWeapons();
    this.health.reset();
    this.playerVehicle = undefined;
    this.rocketVehicleThreats = new WeakMap();
    this.rocketVehiclePlans = new WeakMap();
    this.vehicleThreat = undefined;
    this.vehicleExposure = undefined;
    this.targets.length = 0;
    this.corpses = [];
    this.citySquads.clear();
    this.score.friendly.kills = this.score.friendly.deaths = this.score.hostile.kills = this.score.hostile.deaths = 0;
    this.nextBotId = 1;
    this.nextSquadId.friendly = this.nextSquadId.hostile = 1;
    this.cqbRoutes.clear();
    this.reinforcements = this.reinforcementAt = 0;
    this.cqbNavigation?.setObjective(undefined);
  }
}
