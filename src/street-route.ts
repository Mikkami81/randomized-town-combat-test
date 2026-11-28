import type { NavPoint } from './cqb-navigation';

export type StreetNode = NavPoint & { line: number; links: { node: StreetNode; cost: number }[] };
export const streetDistance = (a: NavPoint, b: NavPoint) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

export type StreetLimits = { frontier: number; gates: readonly number[] };
export function insideStreetLimits(from: NavPoint, to: NavPoint, { frontier, gates }: StreetLimits) {
  const low = Math.min(from.x, to.x), high = Math.max(from.x, to.x);
  return high < frontier && !gates.some(x => low <= x + .68 && high >= x - .68);
}

export function findStreetPath(starts: StreetNode[], ends: Set<StreetNode>, from: NavPoint, to: NavPoint, limits?: StreetLimits) {
  const open = new Set(starts), cost = new Map(starts.map(node => [node, streetDistance(from, node)])), back = new Map<StreetNode, StreetNode>();
  while (open.size) {
    let next: StreetNode | undefined, score = Infinity;
    for (const node of open) {
      const estimated = cost.get(node)! + streetDistance(node, to);
      if (estimated < score) { next = node; score = estimated; }
    }
    const current = next!;
    if (ends.has(current)) {
      const path: NavPoint[] = [];
      for (let node: StreetNode | undefined = current; node; node = back.get(node)) path.push({ x: node.x, y: node.y, z: node.z });
      path.reverse();
      return path;
    }
    open.delete(current);
    for (const link of current.links) {
      if (limits && !insideStreetLimits(current, link.node, limits)) continue;
      const sum = cost.get(current)! + link.cost;
      if (sum >= (cost.get(link.node) ?? Infinity)) continue;
      cost.set(link.node, sum); back.set(link.node, current); open.add(link.node);
    }
  }
}

type IndexedNode = NavPoint & { line: number; links: { index: number; cost: number }[] };
export type RouteRequest = { id: number; starts: number[]; ends: number[]; from: NavPoint; to: NavPoint; limits?: StreetLimits };
export type RouteMessage = { graph: IndexedNode[] } | RouteRequest;
export type RouteResult = { id: number; path?: NavPoint[]; cpuMs: number };

export function indexStreetGraph(nodes: StreetNode[], indices: Map<StreetNode, number>): IndexedNode[] {
  return nodes.map(({ x, y, z, line, links }) =>
    ({ x, y, z, line, links: links.map(({ node, cost }) => ({ index: indices.get(node)!, cost })) }));
}

export function restoreStreetGraph(graph: IndexedNode[]) {
  const nodes = graph.map(({ x, y, z, line }): StreetNode => ({ x, y, z, line, links: [] }));
  graph.forEach(({ links }, i) => { nodes[i].links = links.map(({ index, cost }) => ({ node: nodes[index], cost })); });
  return nodes;
}
