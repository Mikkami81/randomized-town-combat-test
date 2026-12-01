import { Vector3 } from 'three';
import type { Arena } from './arena';
import type { BandageKit } from './bandage-kit';
import type { Enemy, RangeCombat } from './combat';
import { controls, repairTool, stanceMotion, type VehicleWeapon, type WeaponId } from './config';
import type { Grapple } from './grapple';
import { escortVehicle } from './mode-equipment';
import type { Player } from './player';
import { firePlayerShot } from './player-shot';
import type { PushGuardFleet } from './push-guard-fleet';
import type { PushMortar } from './push-mortar';
import type { Fleet, Transport } from './transport';
import { Xm30Crew } from './xm30';

type Shot = { origin: Vector3; direction: Vector3; muzzle: Vector3 };
type AidTarget = string | number;
type World = {
  arena: Arena;
  player: Player;
  combat: RangeCombat;
  fleet: Fleet;
  grapple: Grapple;
  kit: BandageKit;
  guest: boolean;
  skyRate: number;
  pushGuards?: PushGuardFleet;
  pushMortar?: PushMortar;
  pushObserver?: RangeCombat['pushObserver'];
  testCrew?: Xm30Crew;
  externalTestDriver: boolean;
  distantGroundBattle?: boolean;
  cityTacticsHz?: (point: { x: number; z: number }) => number;
};
type Input = { fireHeld: boolean; firePressed: boolean; tossGrenade: boolean };
type Effects = {
  alive(): boolean;
  death(): void;
  bandageReach(target: AidTarget): boolean;
  applyBandage(target: AidTarget): boolean;
  foot(crouched: boolean, sprinting: boolean): void;
  botFoot(actor: Enemy): void;
  botHurt(actor: Enemy): void;
  botShot(point: Vector3, weapon: WeaponId): void;
  vehicleShot(point: Vector3, weapon: VehicleWeapon): void;
  mortarLaunch(point: Vector3): void;
  mortarImpact(point: Vector3): void;
  bullet(cue: 'pass' | 'impact' | 'blast', point: Vector3): void;
  grenade(origin: Vector3, velocity: Vector3, fuse: number): void;
  shotPose(): Shot;
  botAim?(): boolean;
  repairTarget(): Transport | undefined;
  playerShot(weapon: WeaponId, muzzle: Vector3, path: Vector3, lowMagazine: boolean): void;
  reload(finished: boolean): void;
  empty(): void;
  testVehicleDestroyed(): void;
};

export class BattlefieldSimulation {
  escort?: Xm30Crew;
  escortSpawnAt?: number;
  readonly orderedCrews = new Map<Transport, Xm30Crew>();
  private readonly direction = new Vector3();
  private readonly soundPosition = new Vector3();
  private pendingBotTicks = 0;
  botSteps = 0;
  groundBotHz = 60;

  step(world: World, input: Input, effects: Effects, profile?: { bots: number; projectiles: number }) {
    const { arena, player, combat, fleet, grapple, kit, pushGuards, pushMortar, testCrew } = world;
    const { fixedStep: dt } = controls;
    const vehicle = fleet.occupied;
    if (vehicle?.manuallyDriven) vehicle.step(player, dt);
    else if (!vehicle && effects.alive()) {
      const previousGait = player.gait;
      const climbing = grapple.step(arena, player, dt);
      if (!climbing) player.step(dt);
      if (!climbing && player.stance !== 'prone' && Math.floor(previousGait / Math.PI) !== Math.floor(player.gait / Math.PI)) {
        effects.foot(player.stance !== 'standing', player.sprintBlend > .5);
      }
    }
    for (const other of fleet.vehicles) {
      if (other === vehicle || other === this.escort?.vehicle
        || pushGuards?.manages(other) || this.orderedCrews.has(other)) continue;
      if (other === testCrew?.vehicle) continue;
      other.step(player, dt);
    }

    combat.time += dt;
    for (const [transport, crew] of this.orderedCrews) {
      if (transport.destroyed || !fleet.vehicles.includes(transport) || !crew.moveOrder && !crew.guardPoint && !crew.infantryEscort) {
        this.orderedCrews.delete(transport);
        continue;
      }
      crew.stepDriver(combat, dt);
      if (transport !== testCrew?.vehicle) crew.stepGuns(combat, dt, input.fireHeld, effects.vehicleShot);
    }
    kit.step(combat.time, effects.alive() && !vehicle && !grapple.climbing && combat.armed && combat.rifle.id === 'bandage'
      && (!kit.use || effects.bandageReach(kit.use.target)), effects.applyBandage);
    combat.environmentTime += dt * world.skyRate;
    if (this.escortSpawnAt !== undefined && combat.time >= this.escortSpawnAt) {
      const replacement = fleet.spawnNearPlayer(escortVehicle);
      this.escortSpawnAt = replacement ? undefined : combat.time + 1;
      if (replacement) this.escort = new Xm30Crew(replacement, arena);
    }
    if (this.escort && !this.escort.vehicle.destroyed) {
      if (arena.map === 'random' || arena.map === 'push') this.escort.stepDriver(combat, dt);
      this.escort.stepGuns(combat, dt, input.fireHeld, effects.vehicleShot);
    }
    if (testCrew && !testCrew.vehicle.destroyed && !world.guest && !world.externalTestDriver) {
      if (!this.orderedCrews.has(testCrew.vehicle)) testCrew.stepDriver(combat, dt);
      testCrew.stepGuns(combat, dt, input.fireHeld, effects.vehicleShot);
    } else if (testCrew?.vehicle.manuallyDriven) testCrew.stepGuns(combat, dt, input.fireHeld, effects.vehicleShot);
    if (vehicle?.commandControl) arena.place(vehicle.x, vehicle.ground(vehicle.x, vehicle.z), vehicle.z);
    combat.health.step(combat.time, dt);
    if (arena.map === 'push') combat.pushObserver = world.pushObserver;
    combat.pushEscort = arena.map === 'push' && !this.escort?.vehicle.destroyed ? this.escort?.vehicle : undefined;
    if (!world.guest) {
      const start = profile ? performance.now() : 0;
      // BOT locomotion already advances in 50 ms steps. Keep physics/projectiles on the fixed clock.
      this.groundBotHz = world.distantGroundBattle ? 20 : 60;
      this.pendingBotTicks++;
      if (this.pendingBotTicks >= (world.distantGroundBattle ? 3 : 1)) {
        const botDt = this.pendingBotTicks * dt;
        this.pendingBotTicks = 0;
        this.botSteps++;
        combat.stepBots(arena, botDt, stanceMotion[player.stance].aimHeight, effects.botShot, effects.botFoot,
          world.cityTacticsHz);
      }
      pushMortar?.step(arena, combat, effects.mortarLaunch, effects.mortarImpact);
      if (profile) profile.bots += performance.now() - start;
    } else pushMortar?.stepReplica(combat, effects.mortarImpact);
    pushGuards?.step(arena, fleet, combat, dt, effects.vehicleShot, input.fireHeld);

    const projectileStart = profile ? performance.now() : 0;
    combat.stepProjectiles(arena, dt, effects.bullet, effects.botHurt);
    if (profile) profile.projectiles += performance.now() - projectileStart;
    fleet.ejectDestroyed(player);
    if (this.escort?.vehicle.destroyed) {
      this.escort = undefined;
      this.escortSpawnAt = combat.time + 60;
    }
    if (testCrew?.vehicle.destroyed) effects.testVehicleDestroyed();
    combat.setPlayerVehicle(fleet.occupied);
    if (combat.health.hp === 0) effects.death();
    if (effects.alive() && input.tossGrenade) {
      this.direction.set(-Math.sin(player.yaw) * Math.cos(player.pitch), Math.sin(player.pitch),
        -Math.cos(player.yaw) * Math.cos(player.pitch));
      const shot = combat.throwGrenade(arena, this.direction);
      if (shot) effects.grenade(shot.origin, shot.velocity, shot.fuse);
      input.tossGrenade = false;
    }
    const previousReload = combat.rifle.reloadAt;
    const canFire = !vehicle && !grapple.climbing && player.canFire;
    const fired = effects.alive() && combat.stepPlayerWeapon(dt, canFire && input.fireHeld, canFire && input.firePressed);
    if (effects.alive() && input.fireHeld && combat.rifle.id === 'repair') {
      effects.repairTarget()?.repair(repairTool.hpPerSecond * dt);
    }
    if (previousReload !== combat.rifle.reloadAt) {
      effects.reload(combat.rifle.reloadAt === null);
      combat.notifyBotSound(arena, this.soundPosition.set(arena.position.x, arena.position.y + 1, arena.position.z), 'friendly');
    }
    if (combat.armed && combat.rifle.emptyClick) {
      effects.empty();
      combat.notifyBotSound(arena, this.soundPosition.set(arena.position.x, arena.position.y + 1, arena.position.z), 'friendly');
    }
    input.firePressed = false;
    if (fired) {
      const shot = effects.shotPose();
      const path = effects.botAim?.()
        ? combat.shootAsBot(arena, shot.origin, shot.direction, shot.muzzle, player.isMoving)
        : firePlayerShot(arena, combat, player, player.settings.attachments, shot.origin, shot.direction, shot.muzzle);
      effects.playerShot(combat.rifle.id, shot.muzzle, path, combat.rifle.spec.capacity > 5 && combat.rifle.ammo < 5);
    }
  }
}
