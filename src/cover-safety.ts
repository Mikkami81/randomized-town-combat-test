import { Vector3 } from 'three';
import type { Arena } from './arena';
import type { NavPoint } from './cqb-navigation';

type CoverWorld = Pick<Arena, 'shotDistance'>;
export type CoverContact = { point: NavPoint; at: number };

export function rememberCoverContact(contacts: CoverContact[], point: NavPoint, now: number) {
  const nearby = contacts.findIndex(entry => Math.hypot(
    point.x - entry.point.x, point.y - entry.point.y, point.z - entry.point.z) < 2.8);
  if (nearby >= 0) contacts.splice(nearby, 1);
  contacts.unshift({ point: { x: point.x, y: point.y, z: point.z }, at: now });
  if (contacts.length > 4) contacts.pop();
}

export function coverThreats(points: readonly (NavPoint | undefined)[]) {
  const distinct: NavPoint[] = [];
  for (const point of points) {
    if (!point || distinct.some(other => Math.hypot(point.x - other.x, point.y - other.y, point.z - other.z) < 2.8)) continue;
    distinct.push(point);
    if (distinct.length === 4) break;
  }
  return distinct;
}

export function exposedCoverThreat(arena: CoverWorld, position: NavPoint, height: number, threats: readonly NavPoint[]) {
  const origin = new Vector3();
  const ray = new Vector3();
  for (const threat of threats) for (const sample of [height, .56 * height]) {
    origin.set(position.x, position.y + sample, position.z);
    const range = ray.subVectors(threat, origin).length();
    if (range < .1 || arena.shotDistance(origin, ray.multiplyScalar(1 / range), range - .045) === null) return threat;
  }
}
