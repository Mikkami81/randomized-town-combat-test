import type { Arena } from './arena';
import type { NavPoint } from './cqb-navigation';
import { defenseCenter, defenseHeight, defenseRamps, defenseWallCells, defenseWallHeight } from './defense-map';

const wall = defenseWallCells.map(point => ({ ...point, y: defenseWallHeight }));
const supports = new Set(wall.map(({ x, z }) => x + ':' + z));

export function nearestWall(point: Pick<NavPoint, 'x' | 'z'>) {
  let closest = Infinity, index = 0;
  for (let i = 0; i < wall.length; i++) {
    const d = Math.hypot(wall[i].x - point.x, wall[i].z - point.z);
    if (d < closest) { closest = d; index = i; }
  }
  return index;
}

const ramps = defenseRamps.map(ramp => ({
  foot: { x: ramp.x, y: defenseHeight, z: ramp.from },
  top: { x: ramp.x, y: defenseWallHeight, z: ramp.to },
  wallIndex: nearestWall({ x: ramp.x, z: ramp.to }),
}));

const wallAt = (x: number, z: number) => supports.has(Math.round(x) + ':' + Math.round(z));
const radius = (point: Pick<NavPoint, 'x' | 'z'>) => Math.hypot(point.x - defenseCenter.x, point.z);
export const wallStation = (index: number) => wall[index];
export function insideFort(point: NavPoint) {
  return radius(point) <= 24.1 || (point.y >= defenseWallHeight - .25 && wallAt(point.x, point.z));
}

export function defenseNavigation(arena: Arena) {
  function height(x: number, z: number) {
    for (const { foot, top } of ramps) {
      if (Math.abs(x - foot.x) <= .78 && z >= foot.z && z <= top.z) {
        return defenseHeight + (z - foot.z) / (top.z - foot.z);
      }
    }
    return wallAt(x, z) ? defenseWallHeight : arena.ground(x, z);
  }

  function segment(from: NavPoint, to: NavPoint) {
    if (!insideFort(to)) return false;
    const span = Math.hypot(to.x - from.x, to.z - from.z);
    const steps = Math.max(1, Math.ceil(span / .28));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const x = from.x + (to.x - from.x) * t, z = from.z + (to.z - from.z) * t;
      const y = from.y + (to.y - from.y) * t;
      if (!insideFort({ x, y, z }) || Math.abs(height(x, z) - y) > .22) return false;
    }
    return (from.y >= defenseWallHeight - .25 && to.y >= defenseWallHeight - .25) ||
      ramps.some(({ foot, top }) => Math.abs(from.x - foot.x) < .75 && Math.abs(to.x - foot.x) < .75
        && Math.min(from.z, to.z) >= foot.z - .08 && Math.max(from.z, to.z) <= top.z + .1)
      || arena.botSegment(from, to);
  }

  const world = { ...arena, botGround: height, surfaceHeight: (x: number, z: number) => height(x, z),
    canOccupy: (x: number, y: number, z: number, tucked?: boolean) => insideFort({ x, y, z })
      && (y >= defenseWallHeight - .05 && wallAt(x, z) || arena.canOccupy(x, y, z, tucked)),
    botSegment: segment };

  function floorPath(from: NavPoint, to: NavPoint) {
    if (segment(from, to)) return [to];
    const detours = [{ x: -657, z: 3 }, { x: -650, z: 13 }, { x: -640, z: 13 },
      { x: -658, z: -1 }, { x: -647, z: -8 }].map(p => ({ ...p, y: height(p.x, p.z) }));
    for (const point of detours) if (segment(from, point) && segment(point, to)) return [point, to];
    for (const a of detours) for (const b of detours) {
      if (a !== b && segment(from, a) && segment(a, b) && segment(b, to)) return [a, b, to];
    }
    return [];
  }

  function path(from: NavPoint, to: NavPoint) {
    if (!insideFort(to)) return [];
    if (segment(from, to)) return [to];
    const startingOnWall = from.y >= defenseWallHeight - .25 && wallAt(from.x, from.z);
    const goalOnWall = to.y >= defenseWallHeight - .25 && wallAt(to.x, to.z);
    if (!startingOnWall && !goalOnWall) return floorPath(from, to);
    const start = nearestWall(from), goal = nearestWall(to);
    const ramp = ramps.reduce((best, next) => (startingOnWall ? Math.abs(next.wallIndex - start)
      : Math.hypot(next.foot.x - from.x, next.foot.z - from.z)) <
      (startingOnWall ? Math.abs(best.wallIndex - start) : Math.hypot(best.foot.x - from.x, best.foot.z - from.z)) ? next : best);
    const first = startingOnWall ? start : ramp.wallIndex, last = goalOnWall ? goal : ramp.wallIndex;
    const route = startingOnWall ? [] : floorPath(from, ramp.foot);
    if (!startingOnWall) {
      if (!route.length) return [];
      route.push(ramp.top);
    }
    for (let i = first; i !== last; i += Math.sign(last - first)) route.push(wall[i]);
    route.push(wall[last]);
    if (!goalOnWall) route.push(ramp.top, ramp.foot, ...floorPath(ramp.foot, to));
    else if (Math.hypot(to.x - wall[last].x, to.z - wall[last].z) > .02) route.push(to);
    return route;
  }
  return { world, path };
}
