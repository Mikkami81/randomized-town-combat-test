import { Vector3 } from 'three';
import type { BattlefieldAuthority } from './battlefield-authority';
import { bandage, type WeaponId, view } from './config';
import type { PlayerPose, RemotePlayer } from './multiplayer';
import { matchShots, maxSharedBots, validMatchAid, validMatchMark, validMortarFrame, type BattleFrame, type MatchAid,
  type MatchMark, type MatchShot } from './shared-battle';
import { chooseXm30Driver, type SharedXm30, type Xm30Request, type Xm30Seat } from './shared-xm30';
import { Xm30Crew } from './xm30';

export type AuthorityMatchSetup = { id: string; slot: number; host: boolean };
export type AuthorityMatchInput = { players: readonly RemotePlayer[]; xm30?: SharedXm30 };
type Point = { x: number; y: number; z: number };

export class BattlefieldAuthorityMatch {
  readonly spawn: Point;
  private players: readonly RemotePlayer[] = [];
  private xm30?: SharedXm30;
  private vehicleId?: string;
  private seat?: Xm30Seat;
  private ride?: Xm30Request;
  private requestedAt = 0;
  private receivedBattle = 0;
  private receivedDamage = 0;
  private receivedAid = 0;
  private lastSnapshotAt = 0;
  private battleSequence = 0;
  private nextBattleAt = 0;
  private battleFrame?: BattleFrame;
  private shotSequence = 0;
  private readonly shots: MatchShot[] = [];
  private shotExpiresAt = 0;
  private markSequence = 0;
  private mark?: MatchMark;
  private markExpiresAt = 0;
  private aidSequence = 0;
  private aid?: MatchAid;
  private aidExpiresAt = 0;
  private readonly lastShots = new Map<string, number>();
  private readonly lastMarks = new Map<string, number>();
  private readonly lastAid = new Map<string, { seq: number; time: number }>();
  private readonly remoteDamage = new Map<string, number>();
  private readonly remoteAid = new Map<string, number>();

  constructor(readonly setup: AuthorityMatchSetup, private readonly world: BattlefieldAuthority) {
    const { arena, combat } = world;
    this.spawn = { ...arena.spawn, x: arena.spawn.x - (setup.slot % 4) * 1.6, z: arena.spawn.z + Math.floor(setup.slot / 4) * 1.6 };
    arena.setSpawn(this.spawn);
    arena.reset();
    combat.replica = !setup.host;
    if (setup.host) combat.onRemoteDamage = (id, amount) => {
      if (amount > 0) this.remoteDamage.set(id, Math.round(((this.remoteDamage.get(id) ?? 0) + amount) * 10) / 10);
    };
  }

  get guest() { return !this.setup.host; }
  get externalDriver() { return this.guest || Boolean(this.seat && this.seat.player !== this.setup.id); }
  get area() { return this.world.arena.map === 'random' ? `${this.world.chunk.x}:${this.world.chunk.z}` : ''; }

  peerPose(id: string): PlayerPose | undefined {
    const pose = this.players.find(peer => peer.id === id)?.pose;
    if (pose && (this.world.arena.map !== 'random' || pose.chunkX === this.world.chunk.x && pose.chunkZ === this.world.chunk.z)) return pose;
  }

  targets() { return this.players.map(peer => peer.id); }

  update({ players, xm30 }: AuthorityMatchInput) {
    this.players = players;
    this.xm30 = xm30;
    this.syncVehicle();
    if (this.guest) this.syncGuest();
    else this.syncHost();
  }

  private syncHost() {
    const { arena, combat, mortar } = this.world;
    const live = new Set(this.players.map(peer => peer.id));
    for (const entries of [this.lastShots, this.lastMarks, this.lastAid, this.remoteDamage, this.remoteAid]) {
      for (const id of entries.keys()) if (!live.has(id)) entries.delete(id);
    }
    combat.remotePlayers = [];
    for (const { id, pose, name } of this.players) {
      if (!pose || (arena.map === 'random' && (pose.chunkX !== this.world.chunk.x || pose.chunkZ !== this.world.chunk.z))) continue;
      if (pose.hp > 0) combat.remotePlayers.push({ id, ...pose });
      let sequence = this.lastShots.get(id) ?? 0;
      for (const shot of matchShots(pose.shots)) {
        if (shot[0] <= sequence) continue;
        sequence = shot[0];
        if (Math.hypot(shot[2] - pose.x, shot[3] - pose.y, shot[4] - pose.z) <= 9) combat.acceptMatchShot(arena, shot, name);
      }
      this.lastShots.set(id, sequence);
      if (pose.hp > 0 && validMatchAid(pose.aid)) {
        const [seq, target] = pose.aid, previous = this.lastAid.get(id);
        if (seq > (previous?.seq ?? 0)) {
          const allowed = !previous || combat.time - previous.time >= bandage.duration - .35;
          const applied = allowed && target !== id && this.world.bandageReach(target, pose) && this.world.applyBandage(target);
          this.lastAid.set(id, { seq, time: applied ? combat.time : previous?.time ?? -Infinity });
        }
      }
      if (mortar && pose.hp > 0 && validMatchMark(pose.mark) && pose.mark[0] > (this.lastMarks.get(id) ?? 0)) {
        const [mark, x, y, z, dx, dy, dz] = pose.mark;
        this.lastMarks.set(id, mark);
        if (Math.hypot(x - pose.x, y - pose.y, z - pose.z) <= 9 && Math.abs(Math.hypot(dx, dy, dz) - 1) < .01) {
          combat.markEnemy(arena, new Vector3(x, y, z), new Vector3(dx, dy, dz).normalize(), view.far);
        }
      }
    }
  }

  private hostBattle() { return this.players.find(peer => peer.id === 'host')?.pose?.battle; }

  nextCity() {
    const state = this.hostBattle();
    if (!this.guest || !state || this.world.arena.map !== 'random' || state.seq <= this.receivedBattle) return;
    if ((state.x !== this.world.chunk.x || state.z !== this.world.chunk.z) && Number.isSafeInteger(state.x) && Number.isSafeInteger(state.z)) {
      return { x: state.x, z: state.z };
    }
  }

  private syncGuest() {
    const { arena, combat, mortar } = this.world;
    const state = this.hostBattle();
    if (!state || state.seq <= this.receivedBattle || !Array.isArray(state.bots)
      || (arena.map === 'random' && (state.x !== this.world.chunk.x || state.z !== this.world.chunk.z))) return;
    this.receivedBattle = state.seq;
    const now = performance.now();
    const interval = Math.max(.07, Math.min(.24, (now - this.lastSnapshotAt) / 1000));
    this.lastSnapshotAt = now;
    combat.readSharedBots(state.bots.slice(0, maxSharedBots), interval);
    if (mortar && validMortarFrame(state.mortar)) mortar.readFrame(state.mortar, combat.time, point => this.world.playMortarLaunch(point));
    const round = combat.checkpoint;
    if (state.round && round && state.round[0] >= 0 && state.round[0] <= round.points.length) {
      const [index, phase, progress, timeLeft, flags, absent] = state.round;
      Object.assign(round, { index, phase, progress, timeLeft, failed: Boolean(flags & 1) });
      const push = combat.pushRound;
      if (push) {
        push.stageSecured = Boolean(flags & 2);
        push.won = Boolean(flags & 4);
        push.absent = absent;
        const entry = arena.layout.push!.entries[index];
        if (entry && index !== this.world.chunk.x) {
          this.world.chunk = { x: index, z: 0 };
          arena.setSpawn(entry);
          if (push.point) push.supply = { ...entry, name: push.point.name, floors: 1, cells: [{ ...entry, w: 14, d: 14 }] };
        }
      }
    }
    const [fk, fd, hk, hd] = state.score;
    Object.assign(combat.score.friendly, { kills: fk, deaths: fd });
    Object.assign(combat.score.hostile, { kills: hk, deaths: hd });
    const total = state.damage?.[this.setup.id] ?? this.receivedDamage;
    if (total > this.receivedDamage) combat.applyMatchDamage(total - this.receivedDamage);
    this.receivedDamage = total;
    const healed = state.aid?.[this.setup.id] ?? this.receivedAid;
    if (Number.isSafeInteger(healed) && healed > this.receivedAid) {
      for (let i = 0; i < Math.min(3, healed - this.receivedAid); i++) combat.health.applyBandage();
      this.receivedAid = healed;
    }
  }

  vehicleSpawned() { this.vehicleId = crypto.randomUUID(); }

  private testVehicleState(): SharedXm30 | undefined {
    const vehicle = this.world.testCrew?.vehicle;
    if (this.vehicleId && vehicle && !vehicle.destroyed) {
      return { id: this.vehicleId, area: this.area, motion: vehicle.networkMotion(), seat: this.seat };
    }
  }

  rideVehicle() {
    const { player, combat, fleet, testCrew } = this.world;
    const ride = fleet.occupied ?? fleet.nearest(player, this.guest);
    if (ride && ride === testCrew?.vehicle) {
      if (ride.occupied) {
        ride.toggle(player);
        if (!ride.occupied) this.seat = this.ride = undefined;
      } else if (!this.seat && this.vehicleId) {
        if (!this.guest) {
          ride.toggle(player);
          if (ride.occupied) this.seat = { player: this.setup.id, request: 'local' };
        } else if (!this.ride) {
          this.ride = { id: this.vehicleId, request: crypto.randomUUID() };
          this.requestedAt = performance.now();
        }
      }
    } else ride?.toggle(player);
    combat.setPlayerVehicle(fleet.occupied);
  }

  private syncVehicle() {
    const { arena, combat, fleet, player } = this.world;
    if (!this.guest) {
      const car = this.testVehicleState(), vehicle = this.world.testCrew?.vehicle;
      if (!car || !vehicle) { this.seat = undefined; return; }
      if (vehicle.occupied) { this.seat = { player: this.setup.id, request: 'local' }; return; }
      const rider = chooseXm30Driver(car, this.players, vehicle.ground(vehicle.x, vehicle.z));
      const request = rider?.pose?.ride;
      this.seat = rider && request ? { player: rider.id, request: request.request } : undefined;
      const motion = request?.motion;
      if (motion && Math.abs(motion.x) < arena.layout.size.length / 2 && Math.abs(motion.z) < arena.layout.size.width / 2) {
        vehicle.syncMotion(motion, false);
      }
      return;
    }

    const shared = this.xm30;
    const visible = shared && shared.area === this.area && shared.motion.hp > 0;
    if (!visible || shared.id !== this.vehicleId) {
      const previous = this.world.testCrew?.vehicle;
      if (previous?.occupied) this.leaveVehicle(previous);
      if (previous) fleet.remove(previous);
      this.world.testCrew = this.vehicleId = this.seat = this.ride = undefined;
      if (!visible) return;
      const { x, z, yaw } = shared.motion;
      this.world.testCrew = new Xm30Crew(fleet.add('xm30', x, z, yaw, true), arena);
      this.vehicleId = shared.id;
    }
    const vehicle = this.world.testCrew!.vehicle;
    this.seat = shared.seat;
    const granted = this.ride && this.seat?.player === this.setup.id && this.seat.request === this.ride.request;
    if (vehicle.occupied && !granted) this.leaveVehicle(vehicle);
    if (!vehicle.occupied) {
      vehicle.syncMotion(shared.motion, true);
      if (granted && this.world.respawnTick === undefined) {
        vehicle.toggle(player);
        combat.setPlayerVehicle(fleet.occupied);
        if (!vehicle.occupied) this.ride = undefined;
      } else if (this.ride && (this.seat || performance.now() - this.requestedAt > 2500)) this.ride = undefined;
    } else vehicle.hp = shared.motion.hp;
  }

  private leaveVehicle(vehicle: NonNullable<BattlefieldAuthority['testCrew']>['vehicle']) {
    const { arena, player, combat } = this.world;
    vehicle.toggle(player);
    if (vehicle.occupied) {
      vehicle.occupied = false;
      const { x, y, z } = arena.spawn;
      arena.place(x, y, z);
    }
    combat.setPlayerVehicle();
    this.world.clearFire();
  }

  clearVehicle() { this.vehicleId = this.seat = this.ride = undefined; }
  leaveLife() { this.ride = undefined; }
  clearShots() { this.shots.length = 0; }

  recordShot(weapon: WeaponId, origin: Point, direction: Point, fuse?: number) {
    if (!this.guest) return;
    const round = (value: number) => Math.round(value * 1000) / 1000;
    const shot: MatchShot = [++this.shotSequence, weapon, round(origin.x), round(origin.y), round(origin.z),
      round(direction.x), round(direction.y), round(direction.z)];
    if (fuse !== undefined) shot.push(fuse);
    this.shots.push(shot);
    this.shotExpiresAt = performance.now() + 2100;
    if (this.shots.length > 16) this.shots.shift();
  }

  recordMark(origin: Point, direction: Point) {
    if (!this.guest || !this.world.mortar) return;
    this.mark = [++this.markSequence, origin.x, origin.y, origin.z, direction.x, direction.y, direction.z];
    this.markExpiresAt = performance.now() + 1000;
  }

  sendAid(target: string | number) {
    if (this.guest) {
      this.aid = [++this.aidSequence, target];
      this.aidExpiresAt = performance.now() + 2500;
    } else if (typeof target === 'string') this.remoteAid.set(target, (this.remoteAid.get(target) ?? 0) + 1);
    else return false;
    return true;
  }

  private sharedBattle(now: number) {
    if (now < this.nextBattleAt) return this.battleFrame;
    this.nextBattleAt = now + 125;
    const { combat, chunk, mortar } = this.world;
    const round = combat.checkpoint, push = combat.pushRound;
    const flags = Number(round?.failed ?? false) | (Number(push?.stageSecured ?? false) << 1) | (Number(push?.won ?? false) << 2);
    const clock = (seconds: number) => Math.round(seconds * 10) / 10;
    const { friendly, hostile } = combat.score;
    return this.battleFrame = { seq: ++this.battleSequence, x: chunk.x, z: chunk.z, bots: combat.sharedBots(),
      score: [friendly.kills, friendly.deaths, hostile.kills, hostile.deaths], damage: Object.fromEntries(this.remoteDamage),
      mortar: mortar?.frame(combat.time), aid: Object.fromEntries(this.remoteAid),
      round: round && [round.index, round.phase, clock(round.progress), clock(round.timeLeft), flags, clock(push?.absent ?? 0)] };
  }

  outgoing() {
    const now = performance.now();
    if (now >= this.shotExpiresAt) this.clearShots();
    return { area: this.area, xm30: this.guest ? undefined : this.testVehicleState(),
      battle: this.guest ? undefined : this.sharedBattle(now), shots: this.guest && this.shots.length ? this.shots : undefined,
      mark: this.guest && now < this.markExpiresAt ? this.mark : undefined,
      aid: this.guest && now < this.aidExpiresAt ? this.aid : undefined,
      ride: this.ride && { ...this.ride, motion: this.world.testCrew?.vehicle.occupied ? this.world.testCrew.vehicle.networkMotion() : undefined },
      seat: this.seat };
  }
}
