import { CheckpointRound } from './checkpoint';
import type { CityCheckpoint, UrbanLayout } from './cqb';
import type { NavPoint } from './cqb-navigation';

export const pushRules = { stages: 6, chunk: 300, columns: 3, rows: 2, capture: 20, captureRadius: 25, defend: 120, defenseRadius: 50, leaveGrace: 10, preload: 100, guardIdle: 180 };
export function pushDistrictBounds(index: number) {
  const row = Math.floor(index / pushRules.columns);
  const lane = index % pushRules.columns;
  const col = row === 0 ? lane : pushRules.columns - 1 - lane;
  const minX = (col - pushRules.columns / 2) * pushRules.chunk;
  const minZ = (row - pushRules.rows / 2) * pushRules.chunk;
  return { minX, maxX: minX + pushRules.chunk, minZ, maxZ: minZ + pushRules.chunk };
}
export function pushDistrictDistance(index: number, { x, z }: { x: number; z: number }) {
  const { minX, maxX, minZ, maxZ } = pushDistrictBounds(index);
  return Math.hypot(Math.max(minX - x, 0, x - maxX), Math.max(minZ - z, 0, z - maxZ));
}
export function pushMapWindow(x: number, z: number) {
  const districts = Array.from({ length: pushRules.stages }, (_, index) => ({ index, ...pushDistrictBounds(index) }))
    .sort((a, b) => Math.hypot(x - (a.minX + a.maxX) / 2, z - (a.minZ + a.maxZ) / 2)
      - Math.hypot(x - (b.minX + b.maxX) / 2, z - (b.minZ + b.maxZ) / 2)).slice(0, 3);
  return { districts, min: Math.min(...districts.map(d => d.minX)), max: Math.max(...districts.map(d => d.maxX)),
    minZ: Math.min(...districts.map(d => d.minZ)), maxZ: Math.max(...districts.map(d => d.maxZ)) };
}
export class PushRound extends CheckpointRound {
  stageSecured = false;
  won = false;
  absent = 0;
  supply: CityCheckpoint;
  readonly secured: CityCheckpoint[] = [];
  constructor(points: readonly CityCheckpoint[], spawn: NavPoint) {
    super(points);
    this.supply = { ...spawn, name: 'A', floors: 1, cells: [{ ...spawn, w: 12, d: 12 }] };
  }
  override get respawnPoint() { return this.supply; }
  get nextPoint() { return this.points[this.index + 1]; }
  override step(dt: number, playerInside: boolean, _hostile: boolean) {
    if (this.won || this.stageSecured) return 0;
    if (this.phase === 'capture') {
      this.progress = playerInside ? this.progress + dt : Math.max(0, this.progress - dt);
      if (this.progress < pushRules.capture - 1e-6) return 0;
      this.phase = 'defend'; this.timeLeft = pushRules.defend; this.progress = 0; this.absent = 0;
      return 5;
    }
    if (!playerInside) {
      this.absent += dt;
      if (this.absent >= pushRules.leaveGrace) { this.phase = 'capture'; this.failed = true; this.progress = 0; this.timeLeft = 0; }
      return 0;
    }
    this.absent = 0; this.timeLeft = Math.max(0, this.timeLeft - dt);
    if (this.timeLeft <= 1e-6) {
      this.secured.push(this.point!); this.stageSecured = true; this.failed = false;
      if (this.index === this.points.length - 1) { this.won = true; this.phase = 'clear'; }
    }
    return 0;
  }
  advance(position: NavPoint, layout: UrbanLayout) {
    const next = this.index + 1;
    const data = layout.push;
    if (!this.stageSecured || this.won || !this.nextPoint || !data?.loaded.includes(next)) return false;
    const entry = data.entries[next];
    const bounds = pushDistrictBounds(next);
    if (position.x < bounds.minX || position.x >= bounds.maxX || position.z < bounds.minZ || position.z >= bounds.maxZ) return false;
    this.index = next; this.stageSecured = false; this.phase = 'capture'; this.progress = 0; this.timeLeft = 0;
    this.supply = { ...entry, name: this.point!.name, floors: 1, cells: [{ ...entry, w: 14, d: 14 }] };
    return true;
  }
  playerInside(position: NavPoint, alive: boolean) {
    const point = this.point;
    if (!alive || !point) return false;
    return Math.hypot(position.x - point.x, position.z - point.z) <= (this.phase === 'defend' ? pushRules.defenseRadius : pushRules.captureRadius);
  }
}
