import type { Vector3 } from 'three';
import type { Arena } from './arena';
import type { RangeCombat } from './combat';
import type { Player } from './player';
import type { Settings } from './settings';
import { repairTool } from './config';
import type { Fleet, Transport } from './transport';

type Point = Pick<Vector3, 'x' | 'y' | 'z'>;
export type PlayerShotPose = { anchor: Point; origin: Point; muzzle: Point; direction: Point };

export function resolveMuzzleClearance(arena: Pick<Arena, 'shotDistance'>, anchor: Vector3, muzzle: Vector3,
  origin: Vector3, direction: Vector3, travel: Vector3) {
  travel.subVectors(muzzle, anchor);
  const distance = travel.length();
  if (distance < 1e-6) return;
  const blocked = arena.shotDistance(anchor, travel.normalize(), distance);
  if (blocked === null) return;
  muzzle.copy(anchor).addScaledVector(travel, Math.max(0, blocked - 0.01));
  origin.copy(muzzle);
  direction.copy(travel);
}

export function firePlayerShot(arena: Arena, combat: RangeCombat, player: Player,
  attachments: Settings['attachments'], origin: Vector3, direction: Vector3, muzzle: Vector3) {
  const lowCoverPeek = player.cover.attached && player.canAim && player.cover.level === 'low';
  const stance = lowCoverPeek ? 'prone' : player.stance;
  const lower = attachments[combat.rifle.id]?.lower;
  const supported = stance === 'prone' && lower === 'bipod';
  const vertical = supported ? .1 : lower === 'grip' ? .5 : 1;
  const horizontal = supported ? 1.25 : lower === 'grip' ? .5 : 1;
  return combat.shoot(arena, origin, direction, muzzle, stance, player.sprintFiring, vertical, horizontal);
}

export function traceRepairTarget(arena: Arena, combat: RangeCombat, eyeView: boolean, fleet: Fleet,
  origin: Vector3, direction: Vector3, muzzle: Vector3, travel: Vector3) {
  if (eyeView && !origin.equals(muzzle)) {
    direction.copy(combat.shotDirection(arena, origin, direction, muzzle, travel, repairTool.range + 2));
  }
  let distance = repairTool.range;
  let target: Transport | undefined;
  for (const vehicle of fleet.vehicles) {
    if (vehicle.destroyed || !Number.isFinite(vehicle.maxHp)) continue;
    const hit = vehicle.collider.hitDistance(muzzle, direction, distance);
    if (hit === null || combat.sightDistance(arena, muzzle, direction, Math.max(0, hit - .01), vehicle.collider.handle) !== null) continue;
    target = vehicle;
    distance = hit;
  }
  return target;
}
