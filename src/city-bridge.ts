import { onRoad, type Road } from './roads';
import type { PlannedBridge, PlannedRoad, WorldPoint } from './city-plan';

export type BridgeSpan = { road: Road; heights: readonly [number, number]; bankRamp?: true };

export function plannedBridgeSpans(bridge: PlannedBridge, road: PlannedRoad, origin: WorldPoint,
  bankHeight: (point: WorldPoint) => number): BridgeSpan[] {
  const { a, b, deckY } = bridge, length = Math.hypot(b.x - a.x, b.z - a.z);
  const ux = (b.x - a.x) / length, uz = (b.z - a.z) / length;
  const ramp = 32;
  const at = (distance: number) => ({ x: a.x + ux * distance - origin.x, z: a.z + uz * distance - origin.z });
  const along = (point: WorldPoint) => (point.x - a.x) * ux + (point.z - a.z) * uz;
  const height = (distance: number) => distance < ramp
    ? bankHeight(a) + (deckY - bankHeight(a)) * Math.max(0, distance / ramp)
    : distance > length - ramp ? bankHeight(b) + (deckY - bankHeight(b)) * Math.max(0, (length - distance) / ramp) : deckY;
  const lo = along(road.a), hi = along(road.b);
  const split = [lo, ...[ramp, length - ramp].filter(value => value > lo && value < hi), hi];
  return split.slice(1).map((end, index) => {
    const start = split[index], p = at(start), q = at(end);
    return {
      road: { x: (p.x + q.x) / 2, z: (p.z + q.z) / 2, w: end - start, d: road.width,
        main: true, angle: Math.atan2(-uz, ux) },
      heights: [height(start), height(end)],
      bankRamp: end <= ramp || start >= length - ramp ? true : undefined,
    };
  });
}

export function bridgeHeight(bridges: readonly BridgeSpan[], x: number, z: number) {
  for (const { road, heights } of bridges) {
    if (!onRoad(road, x, z, -.00001)) continue;
    const angle = road.angle ?? 0;
    const along = (x - road.x) * Math.cos(angle) - (z - road.z) * Math.sin(angle);
    const t = Math.min(1, Math.max(0, .5 + along / road.w));
    return heights[0] + (heights[1] - heights[0]) * t;
  }
}

export function bridgeMesh({ road, heights }: BridgeSpan) {
  const c = Math.cos(road.angle ?? 0), s = Math.sin(road.angle ?? 0);
  const vertices = new Float32Array(12);
  let i = 0;
  for (const [along, y] of [[-road.w / 2, heights[0]], [road.w / 2, heights[1]]]) {
    for (const cross of [-road.d / 2, road.d / 2]) {
      vertices.set([road.x + along * c + cross * s, y, road.z - along * s + cross * c], i);
      i += 3;
    }
  }
  return { vertices, indices: new Uint32Array([0, 1, 2, 1, 3, 2]) };
}
