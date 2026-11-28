import { isUtility, weapons, type WeaponId } from './config';
import type { CheckpointPhase } from './checkpoint';

export const botRoles = ['rifleman', 'gunner', 'marksman', 'grenadier'] as const;
export const botWeapons = ['akm', 'm250', 'mk17', 'm4a1', 'rpg7'] as const;
export const maxSharedBots = 256;
export type BotFrame = [id: number, flags: number, squad: number, x: number, y: number, z: number,
  yaw: number, gait: number, stride: number, hp: number, crouch: number, aim: number, move: number];
export type RoundFrame = [index: number, phase: CheckpointPhase, progress: number, time: number, flags: number, absent: number];
export type MortarFrame = [seq: number, x: number, y: number, z: number, age: number];
export type MatchMark = [seq: number, x: number, y: number, z: number, dx: number, dy: number, dz: number];
export type MatchAid = [seq: number, target: string | number];
export type BattleFrame = { seq: number; x: number; z: number; round?: RoundFrame; bots: BotFrame[];
  score: [number, number, number, number]; damage?: Record<string, number>; aid?: Record<string, number>; mortar?: MortarFrame };
export type MatchShot = [seq: number, weapon: WeaponId, x: number, y: number, z: number, dx: number, dy: number, dz: number, fuse?: number];

export function matchShots(value: unknown): MatchShot[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-16).filter((shot): shot is MatchShot => Array.isArray(shot) && (shot.length === 8 || shot.length === 9)
    && Number.isSafeInteger(shot[0]) && typeof shot[1] === 'string' && Object.hasOwn(weapons, shot[1])
    && !isUtility(shot[1] as WeaponId) && shot.slice(2).every(Number.isFinite));
}

export function validMatchAid(value: unknown): value is MatchAid {
  return Array.isArray(value) && value.length === 2 && Number.isSafeInteger(value[0])
    && (Number.isSafeInteger(value[1]) || typeof value[1] === 'string' && value[1].length > 0 && value[1].length <= 64);
}

export function validMatchMark(value: unknown): value is MatchMark {
  return Array.isArray(value) && value.length === 7 && Number.isSafeInteger(value[0]) && value.every(Number.isFinite);
}

export function validMortarFrame(value: unknown): value is MortarFrame {
  return Array.isArray(value) && value.length === 5 && Number.isSafeInteger(value[0]) && value.every(Number.isFinite)
    && value[4] >= 0;
}
