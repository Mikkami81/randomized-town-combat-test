import { Vector3 } from 'three';
import type { Arena } from './arena';
import type { Enemy } from './combat';
import type { Transport } from './transport';

type Point = { x: number; y: number; z: number };
type Observer = { eye: Point; vehicle?: number };
const sightRange = 300;
const memoryMs = 15_000;

export class TacticalVisibility {
  readonly visible = new Set<number>();
  readonly visibleSquads = new Set<number>();
  private readonly botSeenUntil = new Map<number, number>();
  private readonly squadSeenUntil = new Map<number, number>();
  private readonly observers: Observer[] = [];
  private readonly target = new Vector3();
  private readonly direction = new Vector3();
  private nextUpdate = 0;
  private arena?: Arena;

  reset() {
    this.nextUpdate = 0;
    this.visible.clear();
    this.visibleSquads.clear();
    this.botSeenUntil.clear();
    this.squadSeenUntil.clear();
  }

  update(arena: Arena, bots: readonly Enemy[], vehicles: readonly Transport[], now: number,
    local?: Point, allies: readonly Point[] = []) {
    if (now < this.nextUpdate) return;
    this.nextUpdate = now + 120;
    this.arena = arena;
    this.observers.length = 0;
    if (local) this.observers.push({ eye: local, vehicle: vehicles.find(vehicle => vehicle.occupied)?.collider.handle });
    for (const eye of allies) this.observers.push({ eye });
    for (const bot of bots) if (bot.cqb.team === 'friendly' && bot.health.hp > 0 && !bot.cqb.retreatExited)
      this.observers.push({ eye: bot.boxes[1].bounds.getCenter(new Vector3()) });
    for (const vehicle of vehicles) if (!vehicle.destroyed && (!vehicle.manualOnly || vehicle.occupied))
      this.observers.push({ eye: { x: vehicle.x, y: vehicle.ground(vehicle.x, vehicle.z) + vehicle.aimHeight, z: vehicle.z },
        vehicle: vehicle.collider.handle });
    this.visible.clear();
    this.visibleSquads.clear();
    for (const [id, until] of this.botSeenUntil) if (now >= until) this.botSeenUntil.delete(id);
    for (const [id, until] of this.squadSeenUntil) if (now >= until) this.squadSeenUntil.delete(id);
    for (const bot of bots) {
      if (bot.cqb.team !== 'hostile' || bot.health.hp <= 0 || bot.cqb.retreatExited) continue;
      if (this.sees(bot.boxes[1].bounds.getCenter(this.target)) || this.sees(bot.boxes[0].bounds.getCenter(this.target))) {
        this.botSeenUntil.set(bot.botId, now + memoryMs);
        this.squadSeenUntil.set(bot.cqb.squadId, now + memoryMs);
      }
      if (this.botSeenUntil.has(bot.botId)) this.visible.add(bot.botId);
      if (this.squadSeenUntil.has(bot.cqb.squadId)) this.visibleSquads.add(bot.cqb.squadId);
    }
  }

  sees(point: Point) {
    const arena = this.arena;
    if (!arena) return false;
    for (const { eye, vehicle } of this.observers) {
      this.direction.subVectors(point, eye);
      const squared = this.direction.lengthSq();
      if (squared > sightRange * sightRange) continue;
      const distance = Math.sqrt(squared);
      if (distance <= .05 || arena.shotDistance(eye, this.direction.multiplyScalar(1 / distance), distance - .025, vehicle) === null)
        return true;
    }
    return false;
  }
}
