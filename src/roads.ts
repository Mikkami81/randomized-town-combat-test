import type { UrbanLayout } from './cqb';
export type Road = UrbanLayout['roads'][number];
export const cityRoadWidths = { main: 7.8, side: 4.5, alley: 2.8 };
export function roadOverlapsRect(road: Road, rect: { x: number; z: number; w: number; d: number }, margin = 0) {
  const c = Math.cos(road.angle ?? 0), s = Math.sin(road.angle ?? 0);
  const ac = Math.abs(c), as = Math.abs(s), dx = rect.x - road.x, dz = rect.z - road.z;
  const w = rect.w / 2, d = rect.d / 2, a = road.w / 2 + margin, b = road.d / 2 + margin;
  return Math.abs(dx) < w + a * ac + b * as && Math.abs(dz) < d + a * as + b * ac
    && Math.abs(dx * c - dz * s) < a + w * ac + d * as
    && Math.abs(dx * s + dz * c) < b + w * as + d * ac;
}
export function roadPoint(road: Road, along: number, across = 0) {
  const c = Math.cos(road.angle ?? 0), s = Math.sin(road.angle ?? 0);
  return { x: road.x + along * c + across * s, z: road.z - along * s + across * c };
}
export function onRoad(road: Road, x: number, z: number, inset = 0) {
  const c = Math.cos(road.angle ?? 0), s = Math.sin(road.angle ?? 0), dx = x - road.x, dz = z - road.z;
  return Math.abs(dx * c - dz * s) <= road.w / 2 - inset && Math.abs(dx * s + dz * c) <= road.d / 2 - inset;
}
export function roadDistance(road: Road, x: number, z: number) {
  const c = Math.cos(road.angle ?? 0), s = Math.sin(road.angle ?? 0), dx = x - road.x, dz = z - road.z;
  return Math.hypot(Math.max(0, Math.abs(dx * c - dz * s) - road.w / 2), Math.max(0, Math.abs(dx * s + dz * c) - road.d / 2));
}
export function nearestRoadPoint(roads: readonly Road[], x: number, z: number) {
  let best = { x, z }, distance = Infinity;
  for (const road of roads) {
    const c = Math.cos(road.angle ?? 0), s = Math.sin(road.angle ?? 0);
    const t = Math.max(-road.w / 2 + 5, Math.min(road.w / 2 - 5, (x - road.x) * c - (z - road.z) * s));
    const p = roadPoint(road, t), d = Math.hypot(x - p.x, z - p.z);
    if (d < distance) { best = p; distance = d; }
  }
  return best;
}
