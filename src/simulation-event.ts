import type { WeaponId } from './config';

export type SimulationEvent = {
  sequence: number;
  tick: number;
  point: { x: number; y: number; z: number };
} & (
  { kind: 'shot'; weapon: WeaponId } |
  { kind: 'launch' } |
  { kind: 'bullet'; cue: 'pass' | 'impact' | 'blast' }
);
