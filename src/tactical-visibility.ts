import { Vector3 } from 'three';
import type { Arena } from './arena';
import type { Enemy } from './combat';
import type { Transport } from './transport';

type Point = { x: number; y: number; z: number };
type Observer = { eye: Point; vehicle?: number };
const sightRange = 300;
const memoryMs = 15_000;
const raysPerFrame = 24;
const budgetMs = 1.4;

export class TacticalVisibility {
  readonly visibleSquads = new Set<number>();
  private readonly squadSeenUntil = new Map<number, number>();
  private readonly observers: Observer[] = [];
  private readonly target = new Vector3();
  private readonly direction = new Vector3();
  private nextUpdate = 0;
  private arena?: Arena;
  private scan?: Generator<void>;
  private now = 0;

  reset() {
    this.nextUpdate = 0;
    this.scan = undefined;
    this.visibleSquads.clear();
    this.squadSeenUntil.clear();
  }

  update(arena: Arena, bots: readonly Enemy[], vehicles: readonly Transport[], now: number,
    local?: Point, allies: readonly Point[] = []) {
    if (this.arena !== arena) {
      this.reset();
      this.arena = arena;
    }
    this.now = now;
    for (const [id, until] of this.squadSeenUntil) if (now >= until) {
      this.squadSeenUntil.delete(id);
      this.visibleSquads.delete(id);
    }
    if (!this.scan && now >= this.nextUpdate) this.startScan(arena, bots, vehicles, now, local, allies);
    const deadline = performance.now() + budgetMs;
    for (let rays = 0; this.scan && rays < raysPerFrame; rays++) {
      if (this.scan.next().done) this.scan = undefined;
      if (performance.now() >= deadline) break;
    }
  }

  private startScan(arena: Arena, bots: readonly Enemy[], vehicles: readonly Transport[], now: number,
    local: Point | undefined, allies: readonly Point[]) {
    this.nextUpdate = now + 120;
    this.observers.length = 0;
    if (local) this.observers.push({ eye: local, vehicle: vehicles.find(vehicle => vehicle.occupied)?.collider.handle });
    for (const eye of allies) this.observers.push({ eye });
    for (const bot of bots) if (bot.cqb.team === 'friendly' && bot.health.hp > 0 && !bot.cqb.retreatExited)
      this.observers.push({ eye: bot.boxes[1].bounds.getCenter(new Vector3()) });
    for (const vehicle of vehicles) if (!vehicle.destroyed && (!vehicle.manualOnly || vehicle.occupied))
      this.observers.push({ eye: { x: vehicle.x, y: vehicle.ground(vehicle.x, vehicle.z) + vehicle.aimHeight, z: vehicle.z },
        vehicle: vehicle.collider.handle });
    this.scan = this.scanSquads(arena, [...bots]);
  }

  private *scanSquads(arena: Arena, bots: readonly Enemy[]) {
    const found = new Set<number>();
    for (const bot of bots) {
      if (bot.cqb.team !== 'hostile' || bot.health.hp <= 0 || bot.cqb.retreatExited) continue;
      const squad = bot.cqb.squadId;
      if (found.has(squad)) continue;
      if ((yield* this.sees(arena, bot.boxes[1].bounds.getCenter(this.target)))
        || (yield* this.sees(arena, bot.boxes[0].bounds.getCenter(this.target)))) {
        found.add(squad);
        this.squadSeenUntil.set(squad, this.now + memoryMs);
        this.visibleSquads.add(squad);
      }
    }
  }

  private *sees(arena: Arena, point: Point) {
    for (const { eye, vehicle } of this.observers) {
      this.direction.subVectors(point, eye);
      const squared = this.direction.lengthSq();
      if (squared > sightRange * sightRange) continue;
      const distance = Math.sqrt(squared);
      if (distance <= .05) return true;
      const visible = arena.shotDistance(eye, this.direction.multiplyScalar(1 / distance), distance - .025, vehicle) === null;
      yield;
      if (visible) return true;
    }
    return false;
  }
}
