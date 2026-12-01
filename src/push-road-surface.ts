import type { UrbanLayout } from './cqb';
import { roadDistance, roadPoint, type Road } from './roads';

type Point = { x: number; z: number };
type Paint = 'asphalt' | 'dust' | 'alley' | 'line';
type Polygon = Point[];
type Bounds = { minX: number; maxX: number; minZ: number; maxZ: number };
const bounds = (p: Polygon): Bounds => ({ minX: Math.min(...p.map(v => v.x)), maxX: Math.max(...p.map(v => v.x)),
  minZ: Math.min(...p.map(v => v.z)), maxZ: Math.max(...p.map(v => v.z)) });
const overlaps = (a: Bounds, b: Bounds) => a.minX < b.maxX && a.maxX > b.minX && a.minZ < b.maxZ && a.maxZ > b.minZ;
const side = (a: Point, b: Point, p: Point) => (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x);
const rectangle = (rect: Road) => [
  roadPoint(rect, -rect.w / 2, -rect.d / 2), roadPoint(rect, rect.w / 2, -rect.d / 2),
  roadPoint(rect, rect.w / 2, rect.d / 2), roadPoint(rect, -rect.w / 2, rect.d / 2),
];

// Keep the pieces outside each successive edge of the covering rectangle.
function subtract(polygon: Polygon, cover: Polygon): Polygon[] {
  let remaining = polygon;
  const outside: Polygon[] = [];
  for (let edge = 0; edge < cover.length && remaining.length >= 3; edge++) {
    const a = cover[edge], b = cover[(edge + 1) % cover.length];
    const inside: Polygon = [], clipped: Polygon = [];
    let from = remaining.at(-1)!, distance = side(a, b, from);
    for (const to of remaining) {
      const next = side(a, b, to);
      if ((distance >= 0) !== (next >= 0)) {
        const fraction = distance / (distance - next);
        const cut = { x: from.x + (to.x - from.x) * fraction, z: from.z + (to.z - from.z) * fraction };
        inside.push(cut);
        clipped.push(cut);
      }
      (next >= 0 ? inside : clipped).push(to);
      from = to;
      distance = next;
    }
    if (clipped.length >= 3) outside.push(clipped);
    remaining = inside;
  }
  return outside;
}

export function pushRoadTriangles(layout: Pick<UrbanLayout, 'roads' | 'plazas'>, alleys: readonly Road[] = []) {
  const shapes: { paint: Paint; corners: Polygon; bounds: Bounds }[] = [];
  const add = (paint: Paint, rect: Road) => {
    const corners = rectangle(rect);
    shapes.push({ paint, corners, bounds: bounds(corners) });
  };
  for (const road of layout.roads) {
    if (!road.main) continue;
    for (let offset = -road.w / 2 + 6; offset < road.w / 2 - 4; offset += 12) {
      const p = roadPoint(road, offset);
      if (layout.plazas.some(j => Math.abs(j.x - p.x) < j.w / 2 + 3 && Math.abs(j.z - p.z) < j.d / 2 + 3)
        || layout.roads.some(other => other !== road && roadDistance(other, p.x, p.z) < 3)) continue;
      add('line', { ...road, ...p, w: 4, d: .13 });
    }
  }
  for (const road of layout.roads) if (road.main) add('asphalt', road);
  for (const plaza of layout.plazas) add('dust', plaza);
  for (const road of layout.roads) {
    if (!road.main) add('dust', road);
    else for (const flank of [-1, 1]) {
      add('dust', { ...road, ...roadPoint(road, 0, flank * (road.d / 2 + .4)), d: .8 });
    }
  }
  for (const alley of alleys) add('alley', alley);
  const triangles: Record<Paint, number[]> = { asphalt: [], dust: [], alley: [], line: [] };
  const covers = new Map<string, number[]>();
  const buckets = function* ({ minX, minZ, maxX, maxZ }: Bounds) {
    for (let z = Math.floor(minZ / 32); z <= Math.floor(maxZ / 32); z++)
      for (let x = Math.floor(minX / 32); x <= Math.floor(maxX / 32); x++) yield x + ':' + z;
  };
  for (const [i, shape] of shapes.entries()) {
    let pieces = [shape.corners];
    const nearby = new Set<number>();
    for (const key of buckets(shape.bounds)) {
      const entries = covers.get(key);
      if (entries) {
        for (const index of entries) nearby.add(index);
        entries.push(i);
      } else covers.set(key, [i]);
    }
    for (const j of [...nearby].sort((a, b) => a - b)) {
      if (!pieces.length) break;
      const cover = shapes[j];
      if (!overlaps(shape.bounds, cover.bounds)) continue;
      pieces = pieces.flatMap(p => overlaps(bounds(p), cover.bounds) ? subtract(p, cover.corners) : [p]);
    }
    for (const p of pieces) for (let vertex = 1; vertex + 1 < p.length; vertex++) {
      if (side(p[0], p[vertex], p[vertex + 1]) < 1e-7) continue;
      for (const point of [p[0], p[vertex + 1], p[vertex]]) triangles[shape.paint].push(point.x, 0, point.z);
    }
  }
  return triangles;
}
