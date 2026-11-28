import type { Vector3 } from 'three';

export function spreadBotShot(shot: Vector3, weaponSpread: number, longBurst: boolean, marksman: boolean,
  night: boolean, movingDistance?: number) {
  const angle = Math.random() * Math.PI * 2;
  const spread = ((longBurst ? .023 : .012) + weaponSpread * .65) * (marksman ? .48 : 1) / Math.sqrt(night ? .5 : 1);
  const radius = Math.sqrt(Math.random()) * spread;
  const horizontal = Math.hypot(shot.x, shot.z) || 1;
  const rightX = -shot.z / horizontal, rightZ = shot.x / horizontal;
  let lateral = Math.cos(angle) * radius;
  if (movingDistance !== undefined && Math.random() < .5) {
    lateral += (radius + 1.4 / Math.max(1, movingDistance)) * (Math.random() < .5 ? -1 : 1);
  }
  shot.x += rightX * lateral;
  shot.y += Math.sin(angle) * radius;
  shot.z += rightZ * lateral;
  return shot.normalize();
}
