import { Vector3 } from 'three';
import type { Arena } from './arena';
import type { Enemy, RangeCombat } from './combat';

type Point = { x: number; y: number; z: number };
export const defenseMortarRadius = 20;
export type MortarContact = Point & { target?: number };
export type MortarMark = MortarContact & { until: number };
export type MortarShell = { from: Vector3; to: Vector3; launched: number; lands: number; height: number; crew?: Enemy };

// Scaled for the lighthouse map and its 15-minute round.
const capacity = 60;
const range = { min: 80, max: 2200 };

export const mortarFlightTime = (distance: number) => 3.5 + Math.sqrt(distance / 150) * 1.55;

export function mortarShellPosition(shell: MortarShell, time: number, out: Vector3) {
  const t = Math.min(1, Math.max(0, (time - shell.launched) / (shell.lands - shell.launched)));
  out.copy(shell.from).lerp(shell.to, t);
  out.y += shell.height * 4 * t * (1 - t);
  return out;
}

export class DefenseMortar {
  readonly origin: Vector3;
  readonly sight: Vector3;
  ammo: number;
  yaw = -Math.PI / 2;
  pitch = Math.PI / 3;
  firedAt = -Infinity;
  private nextShot: number;

  constructor(readonly position: Point, readonly crew: readonly Enemy[], stagger: number,
    private readonly interval = 4, private readonly minRange = range.min, ammo = capacity) {
    this.origin = new Vector3(position.x, position.y + 1.3, position.z);
    this.sight = new Vector3(position.x, position.y + 1.65, position.z);
    this.nextShot = stagger;
    this.ammo = ammo;
  }

  canReach(point: Pick<Point, 'x' | 'z'>) {
    const distance = Math.hypot(point.x - this.origin.x, point.z - this.origin.z);
    return distance >= this.minRange && distance <= range.max;
  }

  get manned() { return this.ammo > 0 && this.crew.every(actor => actor.health.hp > 0); }

  ready(time: number) { return this.manned && time >= this.nextShot; }

  step(time: number, target: Point | undefined, shells: MortarShell[], onLaunch?: (point: Vector3) => void) {
    if (!this.ready(time) || !target || !this.canReach(target)) return;
    this.ammo--;
    this.nextShot = time + this.interval;
    const shell = this.makeShell(time, target);
    shells.push(shell);
    onLaunch?.(this.origin);
    return shell;
  }

  makeShell(time: number, target: Point): MortarShell {
    const distance = Math.hypot(target.x - this.origin.x, target.z - this.origin.z);
    const flight = mortarFlightTime(distance);
    const height = 38 + distance * .22;
    this.yaw = Math.atan2(target.x - this.origin.x, target.z - this.origin.z);
    this.pitch = Math.atan2(target.y - this.origin.y + 4 * height, distance);
    this.firedAt = time;
    return { from: this.origin.clone(), to: new Vector3(target.x, target.y, target.z),
      launched: time, lands: time + flight, height, crew: this.crew[0] };
  }
}

export function stepMortarShells(shells: MortarShell[], combat: RangeCombat, arena: Arena, onImpact?: (point: Vector3) => void) {
  for (let i = 0; i < shells.length; i++) {
    const shell = shells[i];
    if (combat.time < shell.lands) continue;
    combat.defenseMortarImpact(arena, shell.to, shell.crew);
    onImpact?.(shell.to);
    shells.splice(i--, 1);
  }
}
