import { citySeed } from './city-terrain';
import type { CityCheckpoint, CityChunk, CitySite } from './cqb';
import type { NavPoint } from './cqb-navigation';
import type { PlannedCampaign } from './planned-checkpoint';

export const checkpointTimes = { capture: 30, defend: 120, retake: 180 };
export type CheckpointPhase = 'capture' | 'defend' | 'retake' | 'clear';
export const insideCheckpoint = (point: CitySite, actor: NavPoint) =>
  actor.y >= point.y - .2 && actor.y <= point.y + 3 * point.floors + .25
  && point.cells.some(({ x, z, w, d }) => Math.abs(actor.x - x) <= w / 2 && Math.abs(actor.z - z) <= d / 2);

export class CheckpointRound {
  index = 0;
  phase: CheckpointPhase = 'capture';
  progress = 0;
  timeLeft = 0;
  failed = false;

  constructor(readonly points: readonly CityCheckpoint[], completed = false) {
    if (completed) {
      this.index = points.length;
      this.phase = 'clear';
    }
  }

  get point() { return this.points[this.index]; }
  get securedPoint() { return this.points[this.index - 1]; }
  get respawnPoint() { return this.phase === 'defend' ? this.point : this.securedPoint; }

  step(dt: number, friendly: boolean, hostile: boolean): number {
    if (this.phase === 'clear') return 0;
    const holding = friendly && !hostile;
    if (this.phase === 'defend') {
      if (!friendly && hostile) {
        this.phase = 'retake';
        this.timeLeft = checkpointTimes.retake;
        this.progress = 0;
      } else if (holding) {
        this.timeLeft = Math.max(0, this.timeLeft - dt);
        if (this.timeLeft <= 1e-6) {
          this.index += 1;
          this.phase = this.point ? 'capture' : 'clear';
          this.progress = 0;
        }
      }
      return 0;
    }
    if (this.phase === 'retake') this.timeLeft -= dt;
    this.progress = friendly ? this.progress + (holding ? dt : 0) : 0;
    if (this.progress >= checkpointTimes.capture - 1e-6) {
      const firstCapture = this.phase === 'capture';
      this.phase = 'defend';
      this.timeLeft = checkpointTimes.defend;
      this.progress = 0;
      this.failed = false;
      return firstCapture ? 2 : 0;
    }
    if (this.phase === 'retake' && this.timeLeft <= 1e-6) {
      this.phase = 'capture';
      this.progress = 0;
      this.failed = true;
    }
    return 0;
  }
}

export class EncounterRound extends CheckpointRound {
  override timeLeft = 600;
  friendly = 0;
  hostile = 0;
  outcome?: 'friendly' | 'hostile' | 'draw';

  stepSurvivors(dt: number, friendly: number, hostile: number) {
    if (this.outcome) return;
    this.friendly = friendly;
    this.hostile = hostile;
    this.timeLeft = Math.max(0, this.timeLeft - dt);
    if (friendly && hostile && this.timeLeft > 1e-6) return;
    this.outcome = friendly === hostile ? 'draw' : friendly > hostile ? 'friendly' : 'hostile';
    this.phase = 'clear';
  }
}

export class CityCampaign {
  private readonly conquered = new Set<string>();
  private readonly locations = new Map<string, readonly CityCheckpoint[]>();
  readonly goal: NavPoint;
  won = false;

  constructor(seed: string, private readonly planned?: PlannedCampaign) {
    if (planned) {
      this.goal = { x: planned.goal.x * 500, y: 0, z: planned.goal.z * 500 };
      return;
    }
    const hash = citySeed(`goal|${seed}`) >>> 0;
    const angle = hash / 0x100000000 * Math.PI * 2;
    const distance = 3000 + (hash % 1001);
    this.goal = {
      x: Math.round(Math.cos(angle) * distance / 500) * 500,
      y: 0,
      z: Math.round(Math.sin(angle) * distance / 500) * 500,
    };
  }

  round(chunk: CityChunk, points: readonly CityCheckpoint[]) {
    const key = `${chunk.x}:${chunk.z}`;
    const locations = this.locations.get(key) ?? points;
    this.locations.set(key, locations);
    return new CheckpointRound(locations, this.conquered.has(key));
  }

  clear(chunk: CityChunk) { this.conquered.add(`${chunk.x}:${chunk.z}`); }

  nextChunk(chunk: CityChunk, position: NavPoint): CityChunk | undefined {
    if (this.won) return;
    const candidate: CityChunk | undefined = position.x > 249.55 ? { x: chunk.x + 1, z: chunk.z, entry: 'west' }
      : position.x < -249.55 ? { x: chunk.x - 1, z: chunk.z, entry: 'east' }
      : position.z > 249.55 ? { x: chunk.x, z: chunk.z + 1, entry: 'north' }
      : position.z < -249.55 ? { x: chunk.x, z: chunk.z - 1, entry: 'south' } : undefined;
    if (!candidate || this.planned && !this.planned.districts.some(tile => tile.x === candidate.x && tile.z === candidate.z)) return;
    if (this.planned) candidate.entryAlong = candidate.x === chunk.x ? position.x : position.z;
    return candidate;
  }
}
