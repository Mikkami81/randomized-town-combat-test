import type { Arena } from './arena';
import type { NavPoint } from './cqb-navigation';
import { roadPoint } from './roads';
import { shortenRoute } from './route-shortcuts';

import { findStreetPath, indexStreetGraph, insideStreetLimits, streetDistance as distance, type RouteRequest, type RouteResult, type StreetNode as Node } from './street-route';
export type StreetSegment = { from: NavPoint; to: NavPoint; kind: 'main' | 'secondary' };
const spacing = 9;

/** Shared street corridors. Individual movement and combat still use the arena queries. */
export class StreetNavigation {
  private readonly tiles = new Map<string, Node[]>();
  private readonly routes = new Map<string, NavPoint[]>();
  private worker?: Worker;
  private readonly nodeIndices = new Map<Node, number>();
  private readonly pending = new Map<number, {
    key: string; requestKey: string; at: number; scope: number;
    result: (cpuMs: number, roundTripMs: number) => void;
  }>();
  private readonly missed = new Map<string, number>();
  private nextRequest = 0;
  private scope = -1;
  private readonly segments: StreetSegment[] = [];
  get debugSegments(): readonly StreetSegment[] { return this.segments; }

  constructor(private readonly arena: Arena, private readonly preparedPush = false) {}

  *build() {
    const { arena } = this;
    const nodes: Node[] = [];
    let id = 0;
    const add = (start: { x: number; z: number }, end: { x: number; z: number }, exposed = false,
      outward?: { x: number; z: number }) => {
      const line = id++;
      const count = Math.max(1, Math.ceil(Math.hypot(end.x - start.x, end.z - start.z) / spacing));
      let previous: Node | undefined;
      for (let i = 0; i <= count; i++) {
        const x = start.x + (end.x - start.x) * i / count, z = start.z + (end.z - start.z) * i / count;
        const base = { x, y: arena.botGround(x, z), z };
        let point = base;
        if (outward) {
          let nearest = 3.5;
          for (const wall of arena.nearbyCover(x, z, 4)) {
            if (wall.height < 1.25 || !['house', 'fence'].includes(wall.kind)) continue;
            const dx = wall.x - x, dz = wall.z - z, { x: nx, z: nz } = outward;
            const parallel = Math.abs(dx * nz - dz * nx);
            if (parallel > (Math.abs(nz) * wall.width + Math.abs(nx) * wall.depth) / 2) continue;
            const span = dx * nx + dz * nz - (Math.abs(nx) * wall.width + Math.abs(nz) * wall.depth) / 2 - .65;
            if (span < .25 || span >= nearest) continue;
            const next = { x: x + nx * span, y: 0, z: z + nz * span };
            next.y = arena.botGround(next.x, next.z);
            if (!arena.canOccupy(next.x, next.y + .06, next.z) || !arena.botSegment(base, next)
              || previous && !arena.botSegment(previous, next)) continue;
            point = next; nearest = span;
          }
        }
        if (!arena.canOccupy(point.x, point.y + .06, point.z)) { previous = undefined; continue; }
        const node: Node = { ...point, line, links: [] };
        const key = this.key(point.x, point.z);
        const tile = this.tiles.get(key);
        if (tile) tile.push(node); else this.tiles.set(key, [node]);
        nodes.push(node);
        if (previous && arena.botSegment(previous, node))
          this.link(previous, node, exposed ? 1.7 : 1, exposed ? 'secondary' : 'main');
        previous = node;
      }
    };
    for (const road of arena.layout.roads) {
      const edge = Math.max(0, road.d / 2 - .55);
      for (const across of edge < .9 ? [0] : [-edge, edge]) {
        const angle = road.angle ?? 0;
        const side = Math.sign(across);
        add(roadPoint(road, -road.w / 2 + .4, across), roadPoint(road, road.w / 2 - .4, across),
          false, side ? { x: Math.sin(angle) * side, z: Math.cos(angle) * side } : undefined);
      }
      yield;
    }
    for (const plaza of arena.layout.plazas) {
      const x = Math.max(0, plaza.w / 2 - .75), z = Math.max(0, plaza.d / 2 - .75);
      const corners = [[-x, -z], [x, -z], [x, z], [-x, z]].map(([dx, dz]) => ({ x: plaza.x + dx, z: plaza.z + dz }));
      corners.forEach((corner, i) => add(corner, corners[(i + 1) % corners.length]));
      add({ x: plaza.x - x, z: plaza.z }, { x: plaza.x + x, z: plaza.z }, true);
      yield;
    }
    for (const [index, node] of nodes.entries()) {
      if (index % 24 === 0) yield;
      if (node.links.length >= 4) continue;
      const candidates = this.near(node, 13).filter(other => other.line !== node.line && other.links.length < 4
        && !node.links.some(link => link.node === other));
      const next = candidates.find(other => arena.botSegment(node, other));
      if (next) this.link(node, next, 1.45, 'secondary');
    }
    for (const [index, building] of (arena.layout.architecture ?? []).entries()) {
      if (index % 24 === 0) yield;
      const entry = building.entrance;
      if (building.access === 'closed') continue;
      const gate: Node = { x: entry.x + entry.dx * 1.1, y: building.y, z: entry.z + entry.dz * 1.1, line: id++, links: [] };
      if (!arena.canOccupy(gate.x, gate.y + .06, gate.z)) continue;
      const street = this.near(gate, 12).find(node => arena.botSegment(gate, node));
      if (!street) continue;
      this.link(street, gate, 1.2, 'secondary');
      const key = this.key(gate.x, gate.z);
      const existing = this.tiles.get(key);
      if (existing) existing.push(gate); else this.tiles.set(key, [gate]);
      nodes.push(gate);
    }
    if (typeof Worker === 'undefined') return;
    yield;
    try {
      const worker = new Worker(new URL('./street-route-worker.ts', import.meta.url), { type: 'module' });
      this.worker = worker;
      nodes.forEach((node, index) => this.nodeIndices.set(node, index));
      worker.onmessage = ({ data }: MessageEvent<RouteResult>) => {
        const request = this.pending.get(data.id);
        if (!request) return;
        this.pending.delete(data.id);
        if (this.preparedPush && request.scope !== this.arena.navigationRevision()) return;
        request.result(data.cpuMs, performance.now() - request.at);
        if (data.path) this.remember(request.key, data.path);
        else {
          if (this.missed.size >= 128) this.missed.delete(this.missed.keys().next().value!);
          this.missed.set(request.requestKey, performance.now() + 2000);
        }
      };
      worker.onerror = worker.onmessageerror = () => this.dispose();
      worker.postMessage({ graph: indexStreetGraph(nodes, this.nodeIndices) });
    } catch {
      this.dispose();
    }
  }

  dispose() {
    this.worker?.terminate();
    this.worker = undefined;
    this.pending.clear();
    this.nodeIndices.clear();
    this.missed.clear();
  }

  private remember(key: string, path: NavPoint[]) {
    if (this.routes.size >= 128) this.routes.delete(this.routes.keys().next().value!);
    if (path.length < 3) { this.routes.set(key, path); return path; }
    const limits = this.preparedPush
      ? { frontier: this.arena.navigationFrontier(), gates: this.arena.navigationBarriers() } : undefined;
    const shortcut = shortenRoute(path[0], path.slice(1), (from, to, replaced) => {
      const span = distance(from, to);
      if (span > 21 || limits && !insideStreetLimits(from, to, limits)) return false;
      if ([from, ...replaced].some(p => Math.abs(this.arena.botGround(p.x, p.z) - p.y) > .18)) return false;
      const samples = Math.ceil(span / 2);
      for (let step = 0; step <= samples; step++) {
        const t = step / Math.max(1, samples);
        if (!this.arena.isRoadAt(from.x + (to.x - from.x) * t, from.z + (to.z - from.z) * t)) return false;
      }
      return this.arena.botSegment(from, to, this.preparedPush);
    }, 3);
    let result = shortcut.next();
    while (!result.done) result = shortcut.next();
    const compact = [path[0], ...result.value];
    this.routes.set(key, compact);
    return compact;
  }

  private key(x: number, z: number) { return `${Math.floor(x / 16)}:${Math.floor(z / 16)}`; }
  private link(a: Node, b: Node, weight: number, kind: StreetSegment['kind']) {
    const cost = Math.max(.05, distance(a, b)) * weight;
    a.links.push({ node: b, cost }); b.links.push({ node: a, cost });
    this.segments.push({ from: a, to: b, kind });
  }
  private near(point: NavPoint, radius: number) {
    const found: Node[] = [];
    for (let x = Math.floor((point.x - radius) / 16); x <= Math.floor((point.x + radius) / 16); x++)
      for (let z = Math.floor((point.z - radius) / 16); z <= Math.floor((point.z + radius) / 16); z++)
        for (const node of this.tiles.get(`${x}:${z}`) ?? []) if (node.links.length && distance(node, point) <= radius) found.push(node);
    return found.sort((a, b) => distance(a, point) - distance(b, point));
  }

  path(from: NavPoint, to: NavPoint, squad: string, scheduler: {
    event: (event: 'cacheLookups' | 'cacheHits' | 'merged' | 'streetPlans') => void;
    cancel: (count: number) => void;
    work: (plan: () => NavPoint[] | null | undefined) => NavPoint[] | null | undefined;
    finish: () => void;
    result: (cpuMs: number, roundTripMs: number) => void;
  }): NavPoint[] | null | undefined {
    if (distance(from, to) < 24) return;
    const limits = this.preparedPush
      ? { frontier: this.arena.navigationFrontier(), gates: this.arena.navigationBarriers() } : undefined;
    if (limits) {
      const scope = this.arena.navigationRevision();
      if (scope !== this.scope) {
        this.scope = scope;
        this.routes.clear();
        scheduler.cancel(this.pending.size);
        this.pending.clear();
        this.missed.clear();
      }
      if (Math.max(from.x, to.x) >= limits.frontier) return;
    }
    const key = `${squad}:${Math.round(to.x / 8)}:${Math.round(to.z / 8)}:${Math.round(to.y)}`;
    scheduler.event('cacheLookups');
    const cached = this.routes.get(key);
    if (cached) {
      const index = cached.findIndex(point => distance(from, point) <= 12 && this.arena.botSegment(from, point));
      if (index >= 0 && this.arena.botSegment(cached.at(-1)!, to)) {
        scheduler.finish();
        scheduler.event('cacheHits');
        return [...cached.slice(index), to];
      }
    }
    const requestKey = key + ':' + this.key(from.x, from.z);
    const now = performance.now();
    if ((this.missed.get(requestKey) ?? 0) > now) return;
    if (this.worker) {
      for (const [id, request] of this.pending) {
        if (now - request.at > 1500) {
          this.pending.delete(id);
          scheduler.cancel(1);
        } else if (request.requestKey === requestKey) {
          scheduler.finish();
          scheduler.event('merged');
          return null;
        }
      }
      if (this.pending.size >= 8) return;
    }
    return scheduler.work(() => {
      const clear = (a: NavPoint, b: NavPoint) => (!limits || insideStreetLimits(a, b, limits)) && this.arena.botSegment(a, b);
      const starts = this.near(from, 18).slice(0, 6).filter(node => clear(from, node));
      const ends = new Set(this.near(to, 18).slice(0, 6).filter(node => clear(node, to)));
      if (!starts.length || !ends.size) return;
      scheduler.event('streetPlans');
      if (this.worker) {
        const id = this.nextRequest++;
        const point = ({ x, y, z }: NavPoint) => ({ x, y, z });
        const request: RouteRequest = { id, from: point(from), to: point(to), limits,
          starts: starts.map(node => this.nodeIndices.get(node)!),
          ends: [...ends].map(node => this.nodeIndices.get(node)!) };
        this.pending.set(id, { key, requestKey, at: performance.now(), scope: this.scope, result: scheduler.result });
        this.worker.postMessage(request);
        return null;
      }
      const path = findStreetPath(starts, ends, from, to, limits);
      if (path) {
        return [...this.remember(key, path), to];
      }
    });
  }
}
