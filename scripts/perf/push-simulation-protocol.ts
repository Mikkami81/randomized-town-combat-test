import type { RangeCombat } from '../../src/combat';
import type { WeaponId, BattleWeapon, Loadout } from '../../src/config';
import type { MortarFrame } from '../../src/shared-battle';
import type { Settings } from '../../src/settings';
import type { Transport } from '../../src/transport';
import type { SimulationEvent } from '../../src/simulation-event';
import type { PlayerShotPose } from '../../src/player-shot';
export type { SimulationEvent } from '../../src/simulation-event';

export const protocolVersion = 2;
export const rosterSize = 80;
export const poseStride = 26;
export const poseByteLength = rosterSize * poseStride * Float64Array.BYTES_PER_ELEMENT;

export type Point = { x: number; y: number; z: number };
export type SimulationInput = {
  sequence: number; sentAt: number; direction: string; yaw: number; pitch: number; fire: boolean;
  aim: boolean;
  keys?: string[];
  slot?: number;
  shot?: PlayerShotPose;
};
export type WorkerRequest = { version: typeof protocolVersion } & (
  { kind: 'init'; settings: Settings; world: { seed: string; environmentTime: number } }
  | { kind: 'start' } | { kind: 'pause' } | { kind: 'input'; input: SimulationInput }
  | { kind: 'loadout'; loadout: Loadout } | { kind: 'reload' }
  | { kind: 'recycle'; buffer: ArrayBuffer }
);

type Flight = { position: Point; previous: Point };
type ProjectileFrame = Flight & { start: Point; direction: Point; id: BattleWeapon; stoppedAt: number | null };
type VehicleFrame = Pick<Transport, 'kind' | 'x' | 'z' | 'yaw' | 'speed' | 'hp' | 'previous'> &
  { crew: Pick<Transport['crew'][number], 'yaw' | 'pitch' | 'recoil' | 'recoilYaw'>[] };
export type Snapshot = {
  version: typeof protocolVersion; kind: 'snapshot'; buffer: ArrayBuffer; time: number; position: Point;
  steps: number; ticks: number; shots: number; userShots: number; lastInput: number;
  inputMs: number; computeMs: number; packMs: number; skippedSnapshots: number;
  sentAt: number; sampleAt: number; backlog: number; randomState: number;
  fireHeld: boolean; weapon: WeaponId; ammo: number; armed: boolean;
  reloadAt: number | null; shotUntil: number; hp: number; shield: number;
  projectiles: ProjectileFrame[]; grenades: Flight[]; blasts: { position: Point; until: number }[];
  smoke: { position: Point; born: number }[];
  corpses: RangeCombat['corpses'][number][];
  vehicles: VehicleFrame[];
  mortar?: MortarFrame;
};

export type WorkerResponse = Snapshot | ({ version: typeof protocolVersion } & (
  { kind: 'ready' } | { kind: 'error'; error: string } | { kind: 'events'; events: SimulationEvent[] }
));
