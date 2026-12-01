import { Euler, MathUtils, Quaternion, Vector3 } from 'three';
import { controls } from './config';
import type { Arena } from './arena';
import type { Player } from './player';
import { vehicleSpecs, type VehicleKind } from './vehicle-spec';
import { nearestRoadPoint, roadDistance, roadPoint } from './roads';
import { cityVehicleYaw, startingVehicle } from './mode-equipment';
import type { Xm30Motion } from './shared-xm30';

export function chassisPose(x: number, z: number, yaw: number, ground: (x: number, z: number) => number, kind: VehicleKind = 'aav7') {
  const { track, wheelbase } = vehicleSpecs[kind];
  const sin = Math.sin(yaw), cos = Math.cos(yaw);
  const sample = (right: number, back: number) => ground(x + right * cos + back * sin, z - right * sin + back * cos);
  const fl = sample(-track, -wheelbase), fr = sample(track, -wheelbase);
  const bl = sample(-track, wheelbase), br = sample(track, wheelbase);
  const pitch = Math.atan2(fl + fr - bl - br, 4 * wheelbase);
  const roll = Math.atan2(fr + br - fl - bl, 4 * track);
  const twist = Math.abs(fl + br - fr - bl) / 4;
  return { y: Math.max(ground(x, z), (fl + fr + bl + br) / 4 + twist),
    rotation: new Quaternion().setFromEuler(new Euler(pitch, yaw, roll, 'YXZ')) };
}

const gears = [30, 60, 90, 120].map(kph => kph / 3.6);
const xmGears = [25, 48, 70].map(kph => kph / 3.6);
const brakeDeceleration = 11;
export const vehicleLabels: Record<VehicleKind, string> = { aav7: 'AAV7', humvee: '悍马', truck: '卡车', xm30: 'XM30' };
export class Transport {
  previous: { x: number; z: number; yaw: number };
  cameraYaw = 0;
  cameraPitch = 0.30;
  scopePower = 2;
  selectedGun = 0;
  gunnery = false;
  readonly chaseAim = new Vector3();
  hasChaseAim = false;
  turretMotion = 0;
  readonly crew = [
    { yaw: 0, hullYaw: 0, pitch: 0, readyAt: 0, nextShot: 0, target: -1, remaining: 0, ammo: Infinity, reloadAt: 0,
      recoil: 0, recoilYaw: 0, recoverAt: 0, kickAt: 0 },
    { yaw: 0, hullYaw: 0, pitch: 0, readyAt: 0, nextShot: 0, target: -1, remaining: 0, ammo: 50, reloadAt: 0,
      recoil: 0, recoilYaw: 0, recoverAt: 0, kickAt: 0 },
  ];
  speed = 0;
  gear = 0;
  occupied = false;
  commandControl = false;
  get manuallyDriven() { return this.occupied && !this.commandControl; }
  hp: number;
  readonly maxHp: number;
  get destroyed() { return this.hp <= 0; }
  damage(amount: number) { this.hp = Math.max(0, this.hp - amount); }
  repair(amount: number) { if (!this.destroyed) this.hp = Math.min(this.maxHp, this.hp + amount); }
  get aimHeight() { return vehicleSpecs[this.kind].height * .55; }
  exitBlocked = false;
  readonly collider: ReturnType<Arena['addVehicle']>;

  constructor(private readonly arena: Arena, public x: number, public z: number, public yaw: number,
    readonly kind: VehicleKind = 'aav7', readonly manualOnly = false, readonly authorityId = 0) {
    this.hp = this.maxHp = kind === 'xm30' ? 1000 : kind === 'aav7' ? 3000 : Infinity;
    for (const gun of this.crew) gun.yaw = gun.hullYaw = yaw;
    this.previous = { x, z, yaw };
    this.collider = arena.addVehicle(x, z, yaw, kind);
  }

  ground(x: number, z: number) { return this.arena.botGround(x, z); }
  get reversing() { return this.speed < 0; }
  get gunnerLocked() { return this.kind !== 'xm30'; }
  private get gears() { return this.kind === 'xm30' ? xmGears : gears; }
  get maxSpeed() { return this.gears[this.gears.length - 1]; }
  get brakingRate() { return brakeDeceleration; }

  look(dx: number, dy: number, settings: Player['settings']) {
    const scale = this.gunnery ? 1 / Math.sqrt(this.scopePower) : 1;
    this.cameraYaw -= dx * controls.mouseRadians * settings.horizontal * scale;
    this.cameraPitch = MathUtils.clamp(this.cameraPitch + dy * controls.mouseRadians * settings.vertical
      * (settings.invert ? -1 : 1) * (this.gunnery ? -scale : 1), this.gunnery ? -.6 : -.30, this.gunnery ? .8 : 1.25);
  }

  pose(alpha: number) {
    return {
      x: MathUtils.lerp(this.previous.x, this.x, alpha),
      z: MathUtils.lerp(this.previous.z, this.z, alpha),
      yaw: this.previous.yaw + Math.atan2(Math.sin(this.yaw - this.previous.yaw), Math.cos(this.yaw - this.previous.yaw)) * alpha,
    };
  }

  networkMotion(): Xm30Motion {
    const [main, secondary] = this.crew;
    return { x: this.x, z: this.z, yaw: this.yaw, speed: this.speed, gear: this.gear, hp: this.hp,
      turrets: [main.yaw, main.pitch, secondary.yaw, secondary.pitch] };
  }

  syncMotion(motion: Xm30Motion, syncHp: boolean) {
    const { x, z, yaw, speed, gear, turrets } = motion;
    const moved = this.x !== x || this.z !== z || this.yaw !== yaw;
    Object.assign(this, { x, z, yaw, speed, gear });
    Object.assign(this.previous, { x, z, yaw });
    if (moved) this.collider.place(x, z, yaw);
    if (syncHp) this.hp = motion.hp;
    this.crew.forEach((gun, i) => {
      gun.yaw = turrets[i * 2];
      gun.pitch = turrets[i * 2 + 1];
      gun.hullYaw = yaw;
    });
  }

  nearby(player: Player) {
    return Math.hypot(this.x - player.arena.position.x, this.z - player.arena.position.z) < 5.5;
  }

  toggle(player: Player) {
    this.commandControl = false;
    if (!this.occupied) {
      if (!this.nearby(player) || player.vaulting || player.divePose > 0 || player.slidePose > 0) return;
      this.occupied = true;
      this.exitBlocked = false;
      this.hasChaseAim = false;
      this.cameraYaw = this.yaw;
      this.cameraPitch = 0.30;
      player.cover.detach();
      player.clearInput();
      player.yaw = this.yaw;
      player.arena.place(this.x, this.ground(this.x, this.z), this.z);
      return;
    }
    player.clearInput();
    this.gunnery = false;
    const from = { x: this.x, y: this.ground(this.x, this.z) + 1.2, z: this.z };
    const offsets = [Math.PI / 2, -Math.PI / 2, Math.PI, 0, Math.PI / 4, -Math.PI / 4, 3 * Math.PI / 4, -3 * Math.PI / 4];
    for (const distance of [3.4, 5.2, 7.5, 10, 13, 17]) {
      for (const angle of offsets) {
        // Leave the moving vehicle's swept path clear, including when reversing.
        if (Math.abs(this.speed) > .09 && Math.cos(angle) * Math.sign(this.speed) > .35) continue;
        const x = this.x - Math.sin(this.yaw + angle) * distance;
        const z = this.z - Math.cos(this.yaw + angle) * distance;
        if (!this.arena.withinBounds(x, z, .55)) continue;
        const y = this.ground(x, z);
        const grade = Math.hypot(this.ground(x + 2, z) - this.ground(x - 2, z),
          this.ground(x, z + 2) - this.ground(x, z - 2)) / 4;
        const clearance = .10 + grade * .3;
        if (!player.arena.canOccupy(x, y + clearance, z)
          || !this.collider.exitClear(from, { x, y: y + 1.2, z })) continue;
        player.arena.place(x, y + clearance, z);
        this.occupied = false;
        this.exitBlocked = false;
        return;
      }
    }
    this.exitBlocked = true;
  }

  step(player: Player, dt: number) {
    Object.assign(this.previous, { x: this.x, z: this.z, yaw: this.yaw });
    if (!this.occupied) {
      if (this.speed === 0) return;
      const speed = this.speed;
      const brakingTime = Math.min(dt, Math.abs(speed) / brakeDeceleration);
      this.speed -= Math.sign(speed) * brakeDeceleration * brakingTime;
      if (Math.abs(this.speed) < 1e-6) this.speed = 0;
      this.move((speed + this.speed) * .5 * brakingTime, this.yaw);
      this.downshift();
      return;
    }
    const keys = player.keys;
    const steer = Number(keys.has('left')) - Number(keys.has('right'));
    this.drive(keys.has('forward'), keys.has('back'), steer, dt);
    player.arena.place(this.x, this.ground(this.x, this.z), this.z);
  }

  drive(forward: boolean, reverse: boolean, steer: number, dt: number, limit = Infinity) {
    Object.assign(this.previous, { x: this.x, z: this.z, yaw: this.yaw });
    const gears = this.gears;
    const before = this.speed;
    if (forward && !reverse) {
      if (this.speed > limit) {
        this.speed = Math.max(limit, this.speed - brakeDeceleration * dt);
        this.downshift();
      } else {
        if (this.gear < gears.length - 1 && this.speed >= gears[this.gear] - 0.15 && limit > this.speed) this.gear += 1;
        this.speed = Math.min(limit, gears[this.gear], this.speed + (7 - this.gear * 1.25) * dt);
      }
    } else {
      const reverseLimit = -Math.min(6, limit);
      this.speed = reverse ? this.speed < reverseLimit
        ? Math.min(reverseLimit, this.speed + brakeDeceleration * dt)
        : Math.max(reverseLimit, this.speed - brakeDeceleration * dt)
        : limit === 0 ? Math.sign(this.speed) * Math.max(0, Math.abs(this.speed) - brakeDeceleration * dt)
          : MathUtils.damp(this.speed, 0, 0.72, dt);
      this.downshift();
    }
    // Integrate forward braking and reverse motion on their respective sides of zero.
    if (reverse && before > 0 && this.reversing) {
      const forwardTime = before / brakeDeceleration;
      const reverseSpeed = this.speed;
      this.move(before * .5 * forwardTime, this.steeredYaw(steer, before * .5, forwardTime));
      const reverseTime = dt - forwardTime;
      this.speed = reverseSpeed;
      this.move(reverseSpeed * .5 * reverseTime, this.steeredYaw(steer, reverseSpeed * .5, reverseTime));
      return;
    }
    this.move(this.speed * dt, this.steeredYaw(steer, this.speed, dt));
  }

  driveAligned(turn: number, reverse: boolean, dt: number, limit: number, rolling = false) {
    const tolerance = .025;
    if ((!rolling && Math.abs(turn) > tolerance) || (reverse ? this.speed > 0 : this.speed < 0)) {
      const steer = this.speed === 0 ? MathUtils.clamp(turn / (.72 * dt), -1, 1) : 0;
      this.drive(false, false, steer, dt, 0);
      return false;
    }
    const rate = Math.abs(this.speed) < .15 ? .72 : 1.06 / (1 + Math.abs(this.speed) * .024);
    const steer = rolling ? MathUtils.clamp(turn / (rate * dt), -1, 1) * (reverse ? -1 : 1) : 0;
    this.drive(limit > .15 && !reverse, limit > .15 && reverse, steer, dt, limit > .15 ? limit : 0);
    return true;
  }

  private steeredYaw(steer: number, speed: number, dt: number) {
    const rate = Math.abs(speed) < .15 ? .72 : 1.06 / (1 + Math.abs(speed) * .024);
    return this.yaw + steer * rate * (speed < 0 ? -1 : 1) * dt;
  }

  private downshift() {
    while (this.gear > 0 && this.speed < this.gears[this.gear - 1] - 1) this.gear -= 1;
  }

  private move(distance: number, yaw: number) {
    if (distance === 0 && yaw === this.yaw) return;
    const dx = -Math.sin(yaw) * distance, dz = -Math.cos(yaw) * distance;
    if (distance !== 0 && !this.collider.clear(this.x, this.z, yaw, dx, dz)) {
      this.speed = 0;
      return;
    }
    this.x += dx; this.z += dz; this.yaw = yaw;
    this.collider.place(this.x, this.z, this.yaw);
  }
}

export class Fleet {
  private nextAuthorityId = 1;
  readonly vehicles: Transport[] = [];

  constructor(private readonly arena: Arena) { this.reset(); }

  get occupied() { return this.vehicles.find(vehicle => vehicle.occupied); }

  remove(vehicle: Transport) {
    const index = this.vehicles.indexOf(vehicle);
    if (index < 0) return;
    vehicle.collider.remove();
    this.vehicles.splice(index, 1);
  }

  nearest(player: Player, manualOnly = false) {
    const { x, z } = player.arena.position;
    let nearest: Transport | undefined;
    let distance = 5.5;
    for (const vehicle of this.vehicles) {
      if (vehicle.destroyed || (manualOnly && !vehicle.manualOnly)) continue;
      const next = Math.hypot(vehicle.x - x, vehicle.z - z);
      if (next < distance) {
        nearest = vehicle;
        distance = next;
      }
    }
    return nearest;
  }

  ejectDestroyed(player: Player) {
    for (let i = this.vehicles.length - 1; i >= 0; i--) {
      const vehicle = this.vehicles[i];
      if (!vehicle.destroyed) continue;
      vehicle.speed = 0;
      if (vehicle.occupied) vehicle.toggle(player);
      this.remove(vehicle);
      if (vehicle.occupied) {
        const { x, y, z } = this.arena.spawn;
        this.arena.place(x, y, z);
      }
      vehicle.occupied = false;
    }
  }

  respawn() {
    for (const vehicle of this.vehicles) {
      vehicle.occupied = false;
      vehicle.gunnery = false;
    }
  }

  reset() {
    for (const vehicle of this.vehicles) vehicle.collider.remove();
    this.vehicles.length = 0;
    const kind = startingVehicle(this.arena.map, this.arena.layout.seed, this.arena.cityChunk);
    if (kind) this.spawnNearPlayer(kind);
  }

  add(kind: VehicleKind, x: number, z: number, yaw: number, manualOnly = false, authorityId = this.nextAuthorityId) {
    this.nextAuthorityId = Math.max(this.nextAuthorityId, authorityId + 1);
    const vehicle = new Transport(this.arena, x, z, yaw, kind, manualOnly, authorityId);
    this.vehicles.push(vehicle);
    return vehicle;
  }

  spawnNearPlayer(kind: VehicleKind) {
    const { x, z } = this.arena.spawn;
    if (this.arena.layout.plannedGround && kind === 'xm30') {
      const roads = this.arena.layout.roads.filter(road => road.main && roadDistance(road, x, z) < 40)
        .sort((a, b) => roadDistance(a, x, z) - roadDistance(b, x, z));
      for (const road of roads) {
        const yaw = (road.angle ?? 0) + cityVehicleYaw;
        for (const offset of [0, 9, -9, 18, -18]) {
          if (Math.abs(offset) > road.w / 2 - 4) continue;
          const point = roadPoint(road, offset);
          if (Math.hypot(point.x - x, point.z - z) < 7 || !this.arena.canPlaceVehicle(point.x, point.z, yaw, kind)) continue;
          return this.add(kind, point.x, point.z, yaw);
        }
      }
      return this.spawnAround(kind, x, z);
    }
    if (this.arena.layout.push && kind === 'xm30') {
      const point = nearestRoadPoint(this.arena.layout.roads.filter(r => r.main), x + 8, z);
      for (const offset of [0, -8, 8, -16, 16]) {
        if (!this.arena.canPlaceVehicle(point.x + offset, point.z, cityVehicleYaw, kind)) continue;
        return this.add(kind, point.x + offset, point.z, cityVehicleYaw);
      }
      return;
    }
    const mainRoad = this.arena.layout.roads.find(road => road.main);
    if (kind === 'xm30' && mainRoad) {
      const yaw = cityVehicleYaw;
      for (const offset of [7, -6, 12, -11, 17]) {
        for (const lane of [-2.8, 0, 2.8]) {
          const px = x + offset, pz = mainRoad.z + lane;
          if (!this.arena.canPlaceVehicle(px, pz, yaw, kind)
            || !this.arena.canPlaceVehicle(px + 4, pz, yaw, kind)) continue;
          return this.add(kind, px, pz, yaw);
        }
      }
    }
    return this.spawnAround(kind, x, z);
  }

  spawnTestVehicle() {
    const existing = this.vehicles.find(vehicle => vehicle.manualOnly && !vehicle.destroyed);
    if (existing) return existing;
    const { x, z } = this.arena.position;
    return this.spawnAround('xm30', x, z, true);
  }

  private spawnAround(kind: VehicleKind, x: number, z: number, manualOnly = false) {
    for (const distance of [4.6, 6.5, 9, 12, 16]) {
      for (let i = 0; i < 16; i++) {
        const angle = i * Math.PI / 8;
        const px = x + Math.cos(angle) * distance, pz = z + Math.sin(angle) * distance;
        for (const yaw of [Math.PI / 2, 0]) {
          if (!this.arena.canPlaceVehicle(px, pz, yaw, kind)) continue;
          return this.add(kind, px, pz, yaw, manualOnly);
        }
      }
    }
  }
}
