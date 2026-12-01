import { cityTileSize, samplePlannedHeight, worldTile, type CityPlan, type WorldPoint } from './city-plan';
import { findStreetPath, streetDistance, type StreetNode } from './street-route';

const tileKey = ({ x, z }: WorldPoint) => x + ':' + z;

export function cityBattlefieldRoutes(plan: CityPlan) {
  const nodes = new Map<string, StreetNode>();
  const get = (point: WorldPoint) => {
    const key = tileKey(point);
    let node = nodes.get(key);
    if (!node) {
      node = { ...point, y: samplePlannedHeight(plan, point), line: -1, links: [] };
      nodes.set(key, node);
    }
    return node;
  };
  for (const road of plan.roads) {
    const from = get(road.a), to = get(road.b);
    const cost = streetDistance(from, to);
    if (from === to) continue;
    from.links.push({ node: to, cost });
    to.links.push({ node: from, cost });
  }

  const urban = new Set<string>();
  for (const block of plan.blocks) for (const lot of block.lots) urban.add(tileKey(worldTile(lot.site)));
  const approaches = [...nodes.values()].filter(node =>
    !urban.has(tileKey(worldTile(node))) && node.y > plan.river.waterY + .1)
    .map(({ x, y, z }) => ({ x, y, z }));
  return {
    approaches,
    route(from: WorldPoint, to: WorldPoint) {
      const a = nodes.get(tileKey(from)), b = nodes.get(tileKey(to));
      return a && b ? findStreetPath([a], new Set([b]), a, b) : undefined;
    },
  };
}

type Corridor = { from: WorldPoint; to: WorldPoint };
type Attention = { ground?: WorldPoint; remoteGround?: readonly WorldPoint[]; view?: Corridor; air?: Corridor; reserve?: WorldPoint };

export function cityBattleAttention(origin: WorldPoint, attention: Attention) {
  const tileCenter = (point: WorldPoint) => {
    const { x, z } = worldTile({ x: origin.x + point.x, z: origin.z + point.z });
    return { x: (x + .5) * cityTileSize - origin.x, z: (z + .5) * cityTileSize - origin.z };
  };
  const cached = new Map<string, number>();
  const near = (a: WorldPoint, b: WorldPoint | undefined, radius: number) =>
    b !== undefined && Math.hypot(a.x - b.x, a.z - b.z) <= radius;
  const inCorridor = (point: WorldPoint, path: Corridor | undefined) => {
    if (!path) return false;
    const { from, to } = path;
    const x = to.x - from.x, z = to.z - from.z;
    const length = x * x + z * z;
    const fraction = length === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - from.x) * x + (point.z - from.z) * z) / length));
    return near(point, { x: from.x + fraction * x, z: from.z + fraction * z }, cityTileSize * .8);
  };
  return (point: WorldPoint) => {
    // Preserve immediate interaction at the player's body, including across tile seams.
    if (near(point, attention.ground, 450) || near(point, attention.reserve, 100)
      || attention.remoteGround?.some(player => near(point, player, 450))) return 60;
    const center = tileCenter(point), key = tileKey(center);
    const saved = cached.get(key);
    if (saved !== undefined) return saved;
    const hz = near(center, attention.ground, 800) || inCorridor(center, attention.view) || inCorridor(center, attention.air) ? 20 : 10;
    cached.set(key, hz);
    return hz;
  };
}
