import type { Arena } from './arena';
import type { CqbBot } from './cqb-bot';
import type { Enemy } from './combat';
import { StreetNavigation } from './street-navigation';
import { insideStreetLimits } from './street-route';
import { shortenRoute } from './route-shortcuts';
import { doorwayEnds, type Doorway, type InteriorWaypoint } from './building-navigation';

export interface NavPoint { x: number; y: number; z: number; doorway?: true; stair?: true }
type Node = NavPoint & { links: Node[]; neighbors?: Node[]; neighborFrontier?: number; ix?: number; iz?: number; floor?: number; interior?: true };
type Candidate = { node: Node; cost: number; estimate: number };
export type RouteSearch = Generator<void, NavPoint[]>;
type RouteJob = { search: RouteSearch; start: NavPoint; goal: NavPoint; fallback: NavPoint; avoid?: NavPoint; group: string;
  reason: RouteReason; cpuMs: number; expires: number; started?: boolean; staleExposure?: boolean; result?: NavPoint[] };
const laneCell = 16;
export const squadLaneClearance = 32;
const offsets = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];
const distance = (a: NavPoint, b: NavPoint) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

class Frontier {
  private readonly entries: Candidate[] = [];

  push(entry: Candidate) {
    const entries = this.entries;
    let index = entries.length;
    entries.push(entry);
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (entries[parent].estimate <= entry.estimate) break;
      entries[index] = entries[parent];
      index = parent;
    }
    entries[index] = entry;
  }

  pop(): Candidate | undefined {
    const entries = this.entries;
    const first = entries[0];
    const tail = entries.pop();
    if (!tail || !entries.length) return first;
    let index = 0;
    for (let child = 1; child < entries.length; child = index * 2 + 1) {
      if (child + 1 < entries.length && entries[child + 1].estimate < entries[child].estimate) child += 1;
      if (tail.estimate <= entries[child].estimate) break;
      entries[index] = entries[child];
      index = child;
    }
    entries[index] = tail;
    return first;
  }
}


type RouteActor = { team: 'friendly' | 'hostile'; squadId: number };
type RouteKind = 'tactical' | 'detour' | 'objective' | 'street';
type RouteReason = 'ordinary' | 'blocked' | 'stalled' | 'grenade' | 'retreat' | 'threat' | 'command';
type Detour = { start: NavPoint; goal: NavPoint; avoid?: NavPoint; reason: RouteReason;
  search: RouteSearch; expires: number; cpuMs: number; result?: NavPoint[] };
type RouteTicket = { first: number; seen: number; reason: RouteReason; started?: boolean };

const routeCounters = () => ({
  requests: 0, ordinary: 0, urgent: 0, merged: 0, cancelled: 0, cacheHits: 0, cacheLookups: 0,
  tacticalPlans: 0, objectivePlans: 0, streetPlans: 0, deadlineStops: 0, overruns: 0,
  reasons: { ordinary: 0, blocked: 0, stalled: 0, grenade: 0, retreat: 0, threat: 0, command: 0 },
});

export class CqbRouteQueue<T extends RouteActor> {
  private readonly tickets = new Map<T, Map<RouteKind, RouteTicket>>();
  private readonly turns = new Map<string, number>();
  private readonly priorityTurns = new WeakMap<T, number>();
  private readonly admitted = new Set<T>();
  private readonly tactical = new Map<T, RouteReason>();
  private squad?: string;
  private priority?: T;
  private firstPlanner?: T;
  private frame = 0;
  private elapsed = 0;
  private urgentMs = 0;
  private counters = routeCounters();
  private waits: { kind: RouteKind; ms: number }[] = [];
  private costs: { kind: RouteKind; ms: number }[] = [];
  private completions: { kind: RouteKind; ms: number; found: boolean }[] = [];
  private streetResults: { cpuMs: number; roundTripMs: number }[] = [];
  recording = false;

  constructor(readonly budgetMs = .8, private readonly clock = () => performance.now()) {}

  private key(actor: T) { return actor.team + ':' + actor.squadId; }
  get cpuMs() { return this.elapsed; }
  get remaining() { return Math.max(0, this.budgetMs - this.elapsed); }

  beginFrame() {
    this.frame++;
    this.elapsed = this.urgentMs = 0;
    this.admitted.clear();
    this.tactical.clear();
    this.squad = undefined;
    this.priority = undefined;
    this.firstPlanner = undefined;
    this.counters = routeCounters();
    this.waits = [];
    this.costs = [];
    this.completions = [];
    let oldestUrgent = Infinity;
    let playerPriority = false;
    let priorityTurn = Infinity;
    let squadTurn = Infinity;
    let oldestNormal = Infinity;
    for (const [actor, channels] of this.tickets) {
      for (const [kind, ticket] of channels) {
        // Objective generators are explicitly cancelled by their owner/map lifecycle.
        if (kind !== 'objective' && kind !== 'detour' && this.frame - ticket.seen > 8) {
          this.cancel(actor, kind);
          continue;
        }
        if (ticket.reason !== 'ordinary') {
          const turn = this.priorityTurns.get(actor) ?? 0;
          const playerCommand = ticket.reason === 'command';
          if (playerCommand && !playerPriority
            || playerCommand === playerPriority && (turn < priorityTurn || turn === priorityTurn && ticket.first < oldestUrgent)) {
            playerPriority = playerCommand;
            priorityTurn = turn;
            oldestUrgent = ticket.first;
            this.priority = actor;
          }
          continue;
        }
        const squad = this.key(actor);
        const turn = this.turns.get(squad) ?? 0;
        if (turn < squadTurn || turn === squadTurn && ticket.first < oldestNormal) {
          this.squad = squad;
          squadTurn = turn;
          oldestNormal = ticket.first;
        }
      }
    }
    if (this.squad) this.turns.set(this.squad, this.frame);
    if (this.priority) this.priorityTurns.set(this.priority, this.frame);
    let first = Infinity;
    for (const [actor, channels] of this.tickets) {
      const ticket = channels.get('tactical');
      if (this.key(actor) === this.squad && ticket?.reason === 'ordinary' && ticket.first < first
        && ticket.seen >= this.frame - 1) {
        this.firstPlanner = actor;
        first = ticket.first;
      }
    }
  }

  request(actor: T, kind: RouteKind, reason: RouteReason) {
    let channels = this.tickets.get(actor);
    if (!channels) this.tickets.set(actor, channels = new Map());
    const previous = channels.get(kind);
    if (previous) {
      previous.seen = this.frame;
      previous.reason = reason;
      this.event('merged');
      return;
    }
    channels.set(kind, { first: this.clock(), seen: this.frame, reason });
    if (this.recording) {
      this.counters.requests++;
      this.counters.reasons[reason]++;
      this.counters[reason === 'ordinary' ? 'ordinary' : 'urgent']++;
    }
  }

  allowance(actor: T, reason: RouteReason) {
    if (reason !== 'ordinary') {
      if (this.priority !== actor) return 0;
      return Math.min(this.remaining, Math.max(0, (this.squad ? this.budgetMs * .5 : this.budgetMs) - this.urgentMs));
    }
    if (this.squad !== this.key(actor) || !this.admitted.has(actor) && this.admitted.size >= 8) return 0;
    // Keep the urgent share available even when the ordinary squad is stepped first.
    const reserved = this.priority ? Math.max(0, this.budgetMs * .5 - this.urgentMs) : 0;
    return Math.max(0, this.remaining - reserved);
  }

  admit(actor: T, kind: RouteKind, reason: RouteReason, keepPending = false) {
    if (!this.allowance(actor, reason)) return false;
    if (reason === 'ordinary') this.admitted.add(actor);
    const channels = this.tickets.get(actor);
    const ticket = channels?.get(kind);
    if (!ticket) return true;
    if (this.recording && !ticket.started) this.waits.push({ kind, ms: this.clock() - ticket.first });
    if (keepPending) ticket.started = true;
    else this.remove(actor, kind);
    return true;
  }

  take(actor: T, reason: RouteReason = 'ordinary') {
    if (this.tactical.has(actor)) return false;
    this.request(actor, 'tactical', reason);
    if (reason === 'ordinary' && this.firstPlanner && this.firstPlanner !== actor) return false;
    if (!this.admit(actor, 'tactical', reason)) return false;
    if (actor === this.firstPlanner) this.firstPlanner = undefined;
    this.tactical.set(actor, reason);
    return true;
  }

  tacticalReason(actor: T) { return this.tactical.get(actor) ?? 'ordinary'; }

  tacticalWork<R>(actor: T, work: (deadline: number) => R) {
    const reason = this.tacticalReason(actor);
    const budget = this.allowance(actor, reason);
    if (!budget) return;
    this.event('tacticalPlans');
    return this.run('tactical', reason !== 'ordinary', budget, work);
  }

  run<R>(kind: RouteKind, urgent: boolean, budget: number, work: (deadline: number) => R) {
    const start = this.clock();
    try { return work(start + budget); }
    finally {
      const spent = this.clock() - start;
      this.elapsed += spent;
      if (urgent) this.urgentMs += spent;
      if (this.recording) {
        this.costs.push({ kind, ms: spent });
        // Chromium may quantize performance.now() to roughly 0.1 ms.
        if (spent - budget > .11) this.counters.overruns++;
      }
    }
  }

  event(counter: Exclude<keyof ReturnType<typeof routeCounters>, 'reasons'>) {
    if (this.recording) this.counters[counter]++;
  }

  private remove(actor: T, kind: RouteKind) {
    const channels = this.tickets.get(actor);
    const removed = channels?.delete(kind);
    if (!channels?.size) this.tickets.delete(actor);
    return removed;
  }

  finish(actor: T, kind: RouteKind) { this.remove(actor, kind); }

  cancel(actor: T, kind: RouteKind) {
    if (this.remove(actor, kind)) this.event('cancelled');
  }

  has(actor: T, kind: RouteKind) { return this.tickets.get(actor)?.has(kind) ?? false; }

  isWaiting(actor: T) { return this.tickets.has(actor); }

  streetResult(cpuMs: number, roundTripMs: number) {
    if (this.recording) this.streetResults.push({ cpuMs, roundTripMs });
  }

  complete(kind: RouteKind, ms: number, result: NavPoint[]) {
    if (this.recording) this.completions.push({ kind, ms, found: result.length > 0 });
  }

  snapshot() {
    return { ...this.counters, budgetMs: this.budgetMs, cpuMs: this.elapsed,
      frameOverBudget: this.elapsed - this.budgetMs > .11,
      pending: this.tickets.size, waits: this.waits, slices: this.costs, completions: this.completions,
      streetResults: this.streetResults.splice(0) };
  }

  clear() {
    for (const channels of this.tickets.values()) {
      if (this.recording) this.counters.cancelled += channels.size;
    }
    this.tickets.clear();
    this.turns.clear();
    this.admitted.clear();
    this.tactical.clear();
    this.squad = undefined;
    this.priority = undefined;
    this.firstPlanner = undefined;
  }
}

export function clearsBot(from: NavPoint, to: NavPoint, bot: NavPoint) {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  const projection = (bot.x - from.x) * dx + (bot.y - from.y) * dy + (bot.z - from.z) * dz;
  // A bot already inside the clearance radius can step out of it.
  if (projection <= 0) return true;
  const t = Math.min(1, projection / (dx * dx + dy * dy + dz * dz));
  return Math.hypot(from.x + dx * t - bot.x, from.y + dy * t - bot.y, from.z + dz * t - bot.z) >= .78;
}

export class CqbNavigation {
  private streets?: StreetNavigation;
  *prepareStreets() {
    const streets = new StreetNavigation(this.arena, this.preparedPush);
    yield* streets.build();
    this.streets?.dispose();
    this.streets = streets;
  }
  dispose() {
    this.streets?.dispose();
    for (const owner of this.detours.keys()) this.queue?.cancel(owner.cqb, 'detour');
    this.detours.clear();
    for (const owner of this.objectiveJobs.keys()) this.cancelObjective(owner);
  }
  streetPath(from: Enemy, to: NavPoint, squad: string) {
    const queue = this.queue!;
    return this.streets?.path(from, to, squad, {
      event: event => queue.event(event),
      cancel: count => { for (let i = 0; i < count; i++) queue.event('cancelled'); },
      work: plan => {
        queue.request(from.cqb, 'street', 'ordinary');
        if (!queue.admit(from.cqb, 'street', 'ordinary')) return null;
        return queue.run('street', false, queue.allowance(from.cqb, 'ordinary'), plan);
      },
      finish: () => queue.finish(from.cqb, 'street'),
      result: (cpuMs, roundTripMs) => queue.streetResult(cpuMs, roundTripMs),
    });
  }
  get streetDebugSegments() { return this.streets?.debugSegments; }
  private readonly grid = new Map<number, Node | null>();
  private readonly stairCells = new Map<string, Node[]>();
  private readonly interiorCells = new Map<string, Node[]>();
  private readonly buildingCells = new Map<string, NonNullable<Arena['layout']>['buildings'][number][]>();
  private indexedBuildings = 0;
  private indexedAssets = 0;
  private indexedStairs = 0;
  private sceneryRevision = -1;
  private readonly spacing: number;
  private readonly columns: number;
  private readonly layer: number;
  private readonly size: { length: number; width: number };
  readonly floors: number[];
  private readonly floorIndices = new Map<number, number>();
  private readonly detours = new Map<Enemy, Detour[]>();
  private preferDetour = false;
  private readonly objectiveJobs = new Map<Enemy, RouteJob>();
  private readonly objectiveRoutes = new Map<string, NavPoint[]>();
  private readonly lanes = new Map<string, { squad: string; point: NavPoint }[]>();
  private readonly squadLanes = new Map<string, { path: readonly NavPoint[]; keys: Set<string> }>();
  private objective?: NavPoint;
  private scope = -1;

  constructor(private readonly arena: Arena, private readonly preparedPush = false,
    private readonly queue?: CqbRouteQueue<CqbBot>) {
    this.spacing = arena.map !== 'cqb' ? 1.25 : .75;
    this.size = arena.layout.size;
    this.columns = 2 * Math.ceil(this.size.length / this.spacing) + 1;
    this.layer = this.columns * (2 * Math.ceil(this.size.width / this.spacing) + 1);
    this.floors = [...new Set([0, ...(arena.layout.stairs ?? []).map(stair => (stair.base ?? 0) + stair.height)])]
      .sort((a, b) => a - b);
    this.floors.forEach((height, index) => this.floorIndices.set(height, index));
    this.indexInterior(arena.layout.doorways ?? [], arena.layout.interiorWaypoints ?? []);
    this.syncScenery();
  }

  private syncScenery() {
    const { arena } = this;
    const revision = arena.navigationRevision?.() ?? 0;
    if (this.sceneryRevision === revision) return;
    if (this.sceneryRevision !== -1) {
      this.grid.clear();
      for (const entries of this.interiorCells.values()) for (const node of entries) node.neighbors = undefined;
    }
    this.sceneryRevision = revision;
    const buildings = arena.layout.buildings ?? [];
    for (const building of buildings.slice(this.indexedBuildings)) {
      for (let x = Math.floor((building.x - building.w / 2 - .3) / 12); x <= Math.floor((building.x + building.w / 2 + .3) / 12); x++) {
        for (let z = Math.floor((building.z - building.d / 2 - .3) / 12); z <= Math.floor((building.z + building.d / 2 + .3) / 12); z++) {
          const key = `${x}:${z}`;
          const entries = this.buildingCells.get(key) ?? [];
          if (!entries.length) this.buildingCells.set(key, entries);
          entries.push(building);
        }
      }
    }
    this.indexedBuildings = buildings.length;
    const assets = arena.layout.architecture ?? [];
    for (const asset of assets.slice(this.indexedAssets)) this.indexInterior(asset.doorways, asset.interiorWaypoints);
    this.indexedAssets = assets.length;
    const stairs = arena.layout.stairs ?? [];
    for (const stair of stairs.slice(this.indexedStairs)) {
      const direction = Math.sign(stair.to - stair.from);
      const base = stair.base ?? 0;
      const height = base + stair.height;
      if (!this.floorIndices.has(height)) {
        this.floorIndices.set(height, this.floors.length);
        this.floors.push(height);
      }
      const ramp = Array.from({ length: 13 }, (_, i): Node => ({
        x: stair.x, y: base + stair.height * i / 12, z: stair.from + (stair.to - stair.from) * i / 12, links: [], stair: true,
      }));
      const before: Node = { x: stair.x, y: base, z: stair.from - direction * .7, links: [], interior: true, stair: true };
      const after: Node = { x: stair.x, y: base + stair.height, z: stair.to + direction * .65, links: [], interior: true, stair: true };
      const route = [before, ...ramp, after];
      for (let i = 1; i < route.length; i += 1) {
        if (arena.botSegment(route[i - 1], route[i])) this.link(route[i - 1], route[i]);
      }
      for (const end of [before, after]) this.indexInteriorNode(end);
      for (const node of route) {
        for (let x = Math.floor((node.x - 1.25) / 12); x <= Math.floor((node.x + 1.25) / 12); x++) {
          for (let z = Math.floor((node.z - 1.25) / 12); z <= Math.floor((node.z + 1.25) / 12); z++) {
            const key = `${x}:${z}`;
            const entries = this.stairCells.get(key) ?? [];
            if (!entries.length) this.stairCells.set(key, entries);
            entries.push(node);
          }
        }
      }
    }
    this.indexedStairs = stairs.length;
  }

  private indexInterior(doors: readonly Doorway[], points: readonly InteriorWaypoint[]) {
    for (const door of doors) {
      const [a, b] = doorwayEnds(door).map((point): Node => ({ ...point, links: [], interior: true }));
      this.link(a, b);
      this.indexInteriorNode(a);
      this.indexInteriorNode(b);
    }
    for (const point of points) this.indexInteriorNode({ ...point, links: [], interior: true });
  }

  private indexInteriorNode(node: Node) {
    for (let x = Math.floor((node.x - 7) / 12); x <= Math.floor((node.x + 7) / 12); x++) {
      for (let z = Math.floor((node.z - 7) / 12); z <= Math.floor((node.z + 7) / 12); z++) {
        const key = x + ':' + z;
        const entries = this.interiorCells.get(key);
        if (entries) entries.push(node);
        else this.interiorCells.set(key, [node]);
      }
    }
  }

  private link(a: Node, b: Node) {
    a.links.push(b);
    b.links.push(a);
  }

  private cellKey(x: number, z: number) { return `${Math.floor(x / 12)}:${Math.floor(z / 12)}`; }

  private buildingsAt(x: number, z: number) { return this.buildingCells.get(this.cellKey(x, z)) ?? []; }

  private get(ix: number, iz: number, floor: number) {
    const x = ix * this.spacing, z = iz * this.spacing;
    if (this.preparedPush && x >= this.arena.navigationFrontier()) return undefined;
    const key = ix + iz * this.columns + floor * this.layer;
    const cached = this.grid.get(key);
    if (cached !== undefined) return cached ?? undefined;
    if (Math.abs(x) >= this.size.length / 2 - .35 || Math.abs(z) >= this.size.width / 2 - .35) return undefined;
    const y = floor === 0 ? this.arena.botGround(x, z) : this.floors[floor];
    const node: Node = { x, y, z, ix, iz, floor, links: [] };
    if ((floor > 0 && !this.buildingsAt(x, z).some(b =>
      Math.abs(b.x - x) <= b.w / 2 && Math.abs(b.z - z) <= b.d / 2 && (!b.floors || b.floors.includes(y))))
      || (floor > 0 && Math.abs(this.arena.surfaceHeight(x, z, y + .10) - y) > .03)
      || !this.arena.canOccupy(x, y + .06, z, false, this.preparedPush)) {
      this.grid.set(key, null);
      return undefined;
    }
    this.grid.set(key, node);
    return node;
  }

  private local(point: NavPoint, radius: number) {
    const ix = Math.round(point.x / this.spacing), iz = Math.round(point.z / this.spacing);
    const ground = this.arena.botGround(point.x, point.z);
    let floor = 0, vertical = Math.abs(ground - point.y);
    if (vertical > .08) for (const building of this.buildingsAt(point.x, point.z)) {
      if (Math.abs(point.x - building.x) > building.w / 2 + .3 || Math.abs(point.z - building.z) > building.d / 2 + .3) continue;
      for (const y of building.floors ?? this.floors.slice(1)) {
        const candidate = Math.abs(y - point.y);
        if (candidate >= vertical) continue;
        floor = this.floorIndices.get(y) ?? 0;
        vertical = candidate;
      }
    }
    const nodes: Node[] = [];
    for (let x = ix - radius; x <= ix + radius; x += 1) {
      for (let z = iz - radius; z <= iz + radius; z += 1) {
        const node = this.get(x, z, floor);
        if (node) nodes.push(node);
      }
    }
    return nodes;
  }

  private *connections(point: NavPoint, canConnect: (node: Node) => boolean, playerDeparture = false) {
    const key = this.cellKey(point.x, point.z);
    const authored = new Set([...(this.stairCells.get(key) ?? []), ...(this.interiorCells.get(key) ?? [])]);
    const matches: Node[] = [];
    const candidates = [...this.local(point, playerDeparture ? 4 : 2), ...[...authored].filter(node => distance(point, node) < 1.8)]
      .sort((a, b) => distance(a, point) - distance(b, point));
    for (const node of candidates) {
      if (canConnect(node) && (!playerDeparture || this.playerHasFloor(point, node)) && this.arena.botSegment(point, node, false, playerDeparture)) {
        matches.push(node);
        if (matches.length >= 5) break;
      }
      yield;
    }
    return matches;
  }

  private neighbors(node: Node) {
    if (node.ix === undefined || node.iz === undefined) {
      if (!node.interior) return node.links;
      if (node.neighbors) return node.neighbors;
      const authored = this.interiorCells.get(this.cellKey(node.x, node.z)) ?? [];
      const nearby = [...this.local(node, 2).filter(point => distance(point, node) <= 1.8),
        ...authored.filter(point => point !== node && Math.abs(point.y - node.y) < .2 && distance(point, node) <= 7)];
      return node.neighbors = [...new Set([...node.links, ...nearby])]
        .filter(point => this.arena.botSegment(node, point, this.preparedPush));
    }
    const frontier = this.preparedPush ? this.arena.navigationFrontier() : Infinity;
    if (node.neighbors && (node.neighborFrontier === frontier
      || node.x + this.spacing < Math.min(frontier, node.neighborFrontier ?? Infinity))) return node.neighbors;
    const neighbors = [...node.links];
    for (const point of this.interiorCells.get(this.cellKey(node.x, node.z)) ?? []) {
      if (distance(node, point) <= 1.8 && this.arena.botSegment(node, point, this.preparedPush)) neighbors.push(point);
    }
    const floor = node.floor ?? 0;
    for (const [dx, dz] of offsets) {
      const next = this.get(node.ix + dx, node.iz + dz, floor);
      if (next && this.arena.botSegment(node, next, this.preparedPush)) neighbors.push(next);
    }
    node.neighbors = neighbors;
    node.neighborFrontier = frontier;
    return neighbors;
  }

  playerHasFloor(from: NavPoint, to: NavPoint) {
    if (Math.abs(from.y - this.arena.botGround(from.x, from.z)) < .2
      && Math.abs(to.y - this.arena.botGround(to.x, to.z)) < .2) return true;
    const count = Math.ceil(Math.hypot(to.x - from.x, to.z - from.z) / .35);
    for (let i = 1; i < count; i++) {
      const t = i / count;
      const y = from.y + (to.y - from.y) * t;
      const height = this.arena.surfaceHeight(from.x + (to.x - from.x) * t, from.z + (to.z - from.z) * t, y + .24);
      if (y - height > .29) return false;
    }
    return true;
  }

  playerSearch(from: NavPoint, to: NavPoint) {
    return this.search(from, to, undefined, 20000, undefined, false, true);
  }

  playerPath(from: NavPoint, to: NavPoint, budgetMs = Infinity) {
    return this.advance(this.playerSearch(from, to), performance.now() + budgetMs) ?? [];
  }

  path(from: NavPoint, to: NavPoint, avoid?: NavPoint, maxExpanded = 12500, deadline = Infinity,
    exposure?: (point: NavPoint) => number, onTimeout?: () => void): NavPoint[] {
    const search = this.tacticalSearch(from, to, avoid, maxExpanded, exposure);
    const result = this.advance(search, deadline);
    if (result !== undefined) return result;
    onTimeout?.();
    return [];
  }

  private *tacticalSearch(from: NavPoint, to: NavPoint, avoid: NavPoint | undefined, maxExpanded: number,
    exposure?: (point: NavPoint) => number): RouteSearch {
    const safeDirect = exposure && [0, .25, .5, .75, 1].every(t => exposure({
      x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, z: from.z + (to.z - from.z) * t,
    }) <= 1);
    if (safeDirect && distance(from, to) <= 55 && (!avoid || clearsBot(from, to, avoid))
      && this.arena.botSegment(from, to)) return [to];
    return yield* this.search(from, to, avoid, maxExpanded, exposure);
  }

  private advance(search: RouteSearch, deadline: number) {
    do {
      const result = search.next();
      if (result.done) return result.value;
    } while (performance.now() < deadline);
  }

  detourPending(owner: Enemy) { return this.detours.get(owner)?.some(job => !job.result) ?? false; }

  tacticalPath(owner: Enemy, from: NavPoint, goal: NavPoint, avoid: NavPoint | undefined, searchLimit: number,
    exposure?: (point: NavPoint) => number): NavPoint[] {
    const queue = this.queue!;
    const entries = this.detours.get(owner);
    queue.event('cacheLookups');
    const prior = entries?.find(entry => distance(entry.goal, goal) < .25 && distance(entry.start, from) < 1
      && (entry.avoid && avoid ? distance(entry.avoid, avoid) < .35 : entry.avoid === avoid));
    if (prior) {
      if (!prior.result) {
        queue.event('merged');
        return [];
      }
      if (!prior.result.length || this.arena.botSegment(from, prior.result[0])
        && this.arena.botSegment(prior.result.at(-1)!, goal)) {
        queue.event('cacheHits');
        return prior.result.length ? [...prior.result.slice(0, -1), goal] : [];
      }
    }
    const reason = queue.tacticalReason(owner.cqb);
    const pending = entries?.find(job => !job.result);
    if (pending && (reason === 'ordinary' || pending.reason !== 'ordinary')) return [];
    if (pending) {
      entries!.splice(entries!.indexOf(pending), 1);
      queue.cancel(owner.cqb, 'detour');
    }
    let deferred: Detour | undefined;
    const before = queue.cpuMs;
    const path = queue.tacticalWork(owner.cqb, deadline => {
      const start = { x: from.x, y: from.y, z: from.z };
      const target = { ...goal };
      const obstacle = avoid && { x: avoid.x, y: avoid.y, z: avoid.z };
      const search = this.tacticalSearch(start, target, obstacle, searchLimit, exposure);
      const result = this.advance(search, deadline);
      if (result !== undefined) return result;
      queue.event('deadlineStops');
      const jobs = entries ?? [];
      const stale = jobs.findIndex(job => job === prior || job.result);
      if (stale >= 0) jobs.splice(stale, 1);
      deferred = { start, goal: target, avoid: obstacle, reason, search, expires: performance.now() + 2200, cpuMs: 0 };
      jobs.push(deferred);
      this.detours.set(owner, jobs);
      queue.request(owner.cqb, 'detour', reason);
      return [];
    });
    const spent = queue.cpuMs - before;
    if (deferred) deferred.cpuMs = spent;
    else if (path) queue.complete('tactical', spent, path);
    return path ?? [];
  }

  private workDetours() {
    const queue = this.queue!;
    const now = performance.now();
    let selected: [Enemy, Detour] | undefined;
    for (const [owner, jobs] of this.detours) {
      for (let i = jobs.length - 1; i >= 0; i--) {
        const job = jobs[i];
        if (owner.health.hp <= 0 || owner.cqb.retreatExited || job.expires <= now || distance(owner, job.start) >= 1) {
          jobs.splice(i, 1);
        }
      }
      if (!jobs.length) this.detours.delete(owner);
      const job = jobs.find(job => !job.result);
      if (!job) queue.cancel(owner.cqb, 'detour');
      else if (!selected && queue.admit(owner.cqb, 'detour', job.reason, true)) selected = [owner, job];
    }
    if (!selected) return false;
    const [owner, job] = selected;
    const jobs = this.detours.get(owner)!;
    const budget = Math.min(queue.allowance(owner.cqb, job.reason), queue.budgetMs * .65);
    const before = queue.cpuMs;
    const result = queue.run('detour', job.reason !== 'ordinary', budget, deadline => this.advance(job.search, deadline));
    job.cpuMs += queue.cpuMs - before;
    if (result) {
      job.result = result;
      queue.complete('detour', job.cpuMs, result);
    }
    if (jobs.every(entry => entry.result)) queue.finish(owner.cqb, 'detour');
    this.detours.delete(owner);
    this.detours.set(owner, jobs);
    return true;
  }

  workQueuedRoutes() {
    this.expireObjectives();
    if (this.workObjectives(true)) return;
    this.preferDetour = !this.preferDetour;
    if (this.preferDetour) {
      if (!this.workDetours()) this.workObjectives();
    } else if (!this.workObjectives()) this.workDetours();
  }

  setObjective(goal?: NavPoint) {
    this.syncScenery();
    const scope = this.preparedPush ? this.arena.navigationRevision() : -1;
    if (this.objective === goal && scope === this.scope) return;
    this.scope = scope;
    this.objective = goal;
    for (const owner of this.detours.keys()) this.queue?.cancel(owner.cqb, 'detour');
    this.detours.clear();
    for (const owner of this.objectiveJobs.keys()) this.cancelObjective(owner);
    this.objectiveRoutes.clear();
    this.lanes.clear();
    this.squadLanes.clear();
  }

  clearObjectiveJobs() {
    for (const owner of this.objectiveJobs.keys()) this.cancelObjective(owner);
    for (const owner of this.detours.keys()) this.queue?.cancel(owner.cqb, 'detour');
    this.detours.clear();
    this.objectiveRoutes.clear();
  }

  cancelActorRoutes(owner: Enemy) {
    this.cancelObjective(owner);
    this.detours.delete(owner);
    for (const kind of ['tactical', 'detour', 'street'] as const) this.queue?.cancel(owner.cqb, kind);
  }

  private expireObjectives() {
    const now = performance.now();
    for (const [owner, job] of this.objectiveJobs) {
      if (owner.health.hp <= 0 || owner.cqb.retreatExited) this.cancelActorRoutes(owner);
      else if (!job.result && (now >= job.expires || !this.queue?.has(owner.cqb, 'objective'))) {
        // Preserve a terminal failure for the caller to consume even if its ticket vanished.
        job.result = [];
        this.queue?.cancel(owner.cqb, 'objective');
      }
    }
  }

  cancelObjective(owner: Enemy) {
    this.objectiveJobs.delete(owner);
    this.queue?.cancel(owner.cqb, 'objective');
  }

  refreshVehicleExposure(team: 'friendly' | 'hostile') {
    const prefix = team + ':';
    for (const job of this.objectiveJobs.values()) if (job.group.startsWith(prefix)) job.staleExposure = true;
    for (const group of this.objectiveRoutes.keys()) if (group.startsWith(prefix)) this.objectiveRoutes.delete(group);
  }

  workObjectives(commandOnly = false) {
    const queue = this.queue!;
    // A slice advances one search. Reinsert incomplete work so another member can go next.
    for (const [owner, job] of this.objectiveJobs) {
      if (owner.health.hp <= 0 || owner.cqb.retreatExited) {
        this.cancelObjective(owner);
        continue;
      }
      if (job.result || commandOnly && job.reason !== 'command' || !queue.admit(owner.cqb, 'objective', job.reason, true)) continue;
      if (!job.started) {
        queue.event('objectivePlans');
        job.started = true;
      }
      const budget = Math.min(queue.allowance(owner.cqb, job.reason), queue.budgetMs * .6);
      const before = queue.cpuMs;
      queue.run('objective', job.reason !== 'ordinary', budget, deadline => {
        do {
          const result = job.search.next();
          if (!result.done) continue;
          job.result = result.value;
          queue.finish(owner.cqb, 'objective');
          const end = result.value.at(-1);
          if (!job.staleExposure && !job.avoid && end && (end === job.goal || end === job.fallback)
            && !job.group.startsWith('rejoin:') && !this.objectiveRoutes.has(job.group))
            this.objectiveRoutes.set(job.group, result.value);
          break;
        } while (performance.now() < deadline);
      });
      job.cpuMs += queue.cpuMs - before;
      if (job.result) queue.complete('objective', job.cpuMs, job.result);
      if (!job.result) {
        this.objectiveJobs.delete(owner);
        this.objectiveJobs.set(owner, job);
      }
      return true;
    }
    return false;
  }

  objectivePath(owner: Enemy, from: NavPoint, goal: NavPoint, avoid?: NavPoint, group = '', fallback = goal,
    exposure?: (point: NavPoint) => number, reason: RouteReason = 'ordinary') {
    const queue = this.queue!;
    const previous = this.objectiveJobs.get(owner);
    if (previous) {
      const sameTarget = previous.group === group && distance(previous.goal, goal) < .01
        && (previous.avoid && avoid ? distance(previous.avoid, avoid) < .75 : previous.avoid === avoid);
      if (!sameTarget) this.cancelObjective(owner);
      else {
        if (!previous.result) {
          queue.event('merged');
          return undefined;
        }
        this.objectiveJobs.delete(owner);
        if (distance(from, previous.start) < 1
          && (!previous.result.length || this.arena.botSegment(from, previous.result[0]))) return previous.result.slice();
        const joined = !avoid && this.joinRoute(from, previous.result);
        if (joined) return joined;
      }
    }
    if (!avoid && !group.startsWith('rejoin:')) {
      queue.event('cacheLookups');
      const cached = this.joinObjective(from, group);
      const lane = this.squadLaneId(group);
      if (cached && (!lane || !this.squadLaneConflict(lane, from, cached, goal))) {
        queue.event('cacheHits');
        return cached;
      }
      for (const job of this.objectiveJobs.values()) {
        if (!job.avoid && job.group === group && !job.result) {
          queue.event('merged');
          return undefined;
        }
      }
    }
    const start = { x: from.x, y: from.y, z: from.z };
    const target = { ...goal };
    const obstacle = avoid && { ...avoid };
    const alternate = goal === fallback ? target : { ...fallback };
    const search = this.searchObjective(start, target, alternate, obstacle, group, exposure);
    this.objectiveJobs.set(owner, { search, start, goal: target, fallback: alternate, avoid: obstacle, group, reason, cpuMs: 0, expires: reason === 'command' ? performance.now() + 12_000 : Infinity });
    queue.request(owner.cqb, 'objective', reason);
    return undefined;
  }

  private joinObjective(from: NavPoint, group: string) {
    const path = this.objectiveRoutes.get(group);
    if (path) return this.joinRoute(from, path);
  }

  private joinRoute(from: NavPoint, path: NavPoint[]) {
    const candidates = path.flatMap((point, index) => {
      const span = distance(point, from);
      return span < 14 ? [{ point, index, span }] : [];
    }).sort((a, b) => a.span - b.span);
    const entry = candidates.slice(0, 5).find(({ point }) => this.arena.botSegment(from, point));
    if (entry) return path.slice(entry.index);
  }

  private laneKey(x: number, z: number) { return `${x}:${z}`; }

  private removeSquadLane(squad: string) {
    const lane = this.squadLanes.get(squad);
    if (!lane) return;
    for (const key of lane.keys) {
      const samples = this.lanes.get(key)?.filter(sample => sample.squad !== squad);
      if (samples?.length) this.lanes.set(key, samples);
      else this.lanes.delete(key);
    }
    this.squadLanes.delete(squad);
  }

  pruneSquadLanes(live: ReadonlyMap<string, unknown>) {
    for (const squad of this.squadLanes.keys()) if (!live.has(squad)) this.removeSquadLane(squad);
  }

  trackSquadLane(squad: string, from: NavPoint, path: readonly NavPoint[]) {
    if (this.squadLanes.get(squad)?.path === path) return;
    this.removeSquadLane(squad);
    if (!path.length) return;
    const keys = new Set<string>();
    this.forRouteSamples(from, path, point => {
      const key = this.laneKey(Math.floor(point.x / laneCell), Math.floor(point.z / laneCell));
      const samples = this.lanes.get(key);
      if (samples) samples.push({ squad, point });
      else this.lanes.set(key, [{ squad, point }]);
      keys.add(key);
      return false;
    });
    this.squadLanes.set(squad, { path, keys });
  }

  private forRouteSamples(from: NavPoint, path: readonly NavPoint[], visit: (point: NavPoint) => boolean) {
    let start = from;
    for (const end of path) {
      const steps = Math.max(1, Math.ceil(distance(start, end) / 3));
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        if (visit({ x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t,
          z: start.z + (end.z - start.z) * t })) return true;
      }
      start = end;
    }
    return false;
  }

  private squadLaneDistance(squad: string, point: NavPoint) {
    if (!this.lanes.size) return squadLaneClearance;
    const team = squad.split(':')[0] + ':';
    const x = Math.floor(point.x / laneCell), z = Math.floor(point.z / laneCell);
    let gap = squadLaneClearance;
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
      const samples = this.lanes.get(this.laneKey(x + dx, z + dz));
      if (!samples) continue;
      for (const other of samples) {
        if (other.squad === squad || !other.squad.startsWith(team)) continue;
        gap = Math.min(gap, Math.hypot(point.x - other.point.x, point.z - other.point.z));
        if (gap < 1) return gap;
      }
    }
    return gap;
  }

  squadLaneConflict(squad: string, from: NavPoint, path: readonly NavPoint[], goal: NavPoint) {
    return this.forRouteSamples(from, path, point => distance(point, from) >= 10 && distance(point, goal) >= 10
      && this.squadLaneDistance(squad, point) < squadLaneClearance);
  }

  private squadLaneId(group: string) {
    const [team, id] = group.split(':');
    return (team === 'friendly' || team === 'hostile') && /^\d+$/.test(id ?? '') ? team + ':' + id : undefined;
  }

  private *searchObjective(from: NavPoint, goal: NavPoint, fallback: NavPoint, avoid: NavPoint | undefined, group: string,
    exposure?: (point: NavPoint) => number): RouteSearch {
    if (group.startsWith('rejoin:nearest:'))
      return yield* this.search(from, goal, avoid, 12000, exposure, false, true, true);
    const squad = this.squadLaneId(group);
    const costs = new Map<string, number>();
    const laneCost = (point: NavPoint) => {
      const threat = exposure?.(point) ?? 1;
      if (!squad || distance(point, goal) < 10 || distance(point, from) < 10) return threat;
      const key = this.laneKey(Math.floor(point.x / 4), Math.floor(point.z / 4));
      const previous = costs.get(key);
      if (previous !== undefined) return previous * threat;
      const separation = this.squadLaneDistance(squad, point);
      const cost = 1 + (1 - separation / squadLaneClearance) * 6;
      costs.set(key, cost);
      return cost * threat;
    };
    const separatesAllies = squad && [...this.squadLanes.keys()].some(other => other !== squad
      && other.split(':')[0] === squad.split(':')[0]);
    if (squad && this.arena.map === 'random' && distance(from, goal) > 60) {
      const progress = yield* this.search(from, goal, avoid, 1200, separatesAllies ? laneCost : exposure, true);
      if (progress.length) return progress;
    }
    const laneRoute = yield* this.search(from, goal, avoid, separatesAllies ? 14000 : 4800, separatesAllies ? laneCost : exposure);
    if (laneRoute.length) return laneRoute;
    const route = yield* this.search(from, goal, avoid, 14000, exposure);
    return route.length || goal === fallback ? route : yield* this.search(from, fallback, avoid, 14000, exposure);
  }

  private *search(from: NavPoint, to: NavPoint, avoid: NavPoint | undefined, maxExpanded: number,
    laneCost?: (point: NavPoint) => number, allowProgress = false, playerDeparture = false, nearest = false): RouteSearch {
    this.syncScenery();
    const limits = this.preparedPush
      ? { frontier: this.arena.navigationFrontier(), gates: this.arena.navigationBarriers() } : undefined;
    const clear = (start: NavPoint, end: NavPoint) =>
      (!limits || insideStreetLimits(start, end, limits)) && (!avoid || clearsBot(start, end, avoid));
    const groundPath = Math.abs(from.y - this.arena.botGround(from.x, from.z)) < .12
      && Math.abs(to.y - this.arena.botGround(to.x, to.z)) < .12;
    const span = distance(from, to);
    if (!laneCost && (groundPath && (this.arena.map === 'cqb' || span < 55) || Math.abs(from.y - to.y) < .04 && span < 1)
      && clear(from, to) && (!playerDeparture || this.playerHasFloor(from, to)) && this.arena.botSegment(from, to, false, playerDeparture)) return [to];
    const starts = yield* this.connections(from, node => clear(from, node), playerDeparture);
    const goals = new Set(yield* this.connections(to, node => clear(node, to) && (!playerDeparture || this.playerHasFloor(node, to))));
    if (!starts.length) return nearest ? [{ ...from }] : [];
    if (!goals.size && !allowProgress && !nearest) return [];
    const pending = new Frontier();
    const costs = new Map<Node, number>();
    for (const start of starts) {
      const cost = distance(from, start);
      costs.set(start, cost);
      pending.push({ node: start, cost, estimate: cost + distance(start, to) });
    }
    const previous = new Map<Node, Node>();
    const closed = new Set<Node>();
    let end: Node | undefined;
    let reachedGoal = false;
    let remaining = nearest ? span : span - 6;
    for (let expanded = 0; expanded < maxExpanded;) {
      const candidate = pending.pop();
      if (!candidate) break;
      const { node, cost } = candidate;
      if (closed.has(node) || cost !== costs.get(node)) continue;
      closed.add(node);
      expanded += 1;
      if (goals.has(node)) {
        end = node;
        reachedGoal = true;
        break;
      }
      if ((allowProgress || nearest) && distance(node, to) < remaining) {
        remaining = distance(node, to);
        end = node;
        if (allowProgress && span - remaining >= 45) break;
      }
      for (const next of this.neighbors(node)) {
        if (closed.has(next) || !clear(node, next) || playerDeparture && !this.playerHasFloor(node, next)) continue;
        const nextCost = cost + distance(node, next) * (laneCost?.(next) ?? 1);
        if (nextCost >= (costs.get(next) ?? Infinity)) continue;
        previous.set(next, node);
        costs.set(next, nextCost);
        pending.push({ node: next, cost: nextCost, estimate: nextCost + 1.15 * distance(next, to) });
      }
      yield;
    }
    if (!end) return nearest ? [{ ...from }] : [];
    const path: NavPoint[] = reachedGoal ? [to] : [];
    for (let point: Node | undefined = end; point; point = previous.get(point)) path.push(point);
    const costOfLeg = (a: NavPoint, b: NavPoint) => {
      const span = distance(a, b);
      if (!laneCost) return span;
      const samples = Math.max(1, Math.ceil(span / 2));
      let cost = 0;
      for (let step = 0; step < samples; step++) {
        const t = (step + .5) / samples;
        cost += laneCost({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });
      }
      return cost * span / samples;
    };
    return yield* shortenRoute(from, path.reverse(), (start, end, replaced) => {
      if (playerDeparture && !this.playerHasFloor(start, end)) return false;
      if (replaced.slice(0, -1).some(point => point.stair && playerDeparture || 'links' in point && !('ix' in point))) return false;
      const ground = [start, ...replaced].every(point => Math.abs(point.y - this.arena.botGround(point.x, point.z)) < .18);
      if (!ground && replaced.some(point => Math.abs(point.y - start.y) > .12)) return false;
      if (!clear(start, end) || !this.arena.botSegment(start, end, this.preparedPush, playerDeparture && start === from)) return false;
      if (!laneCost) return true;
      const original = replaced.reduce((sum, point, index) => sum + costOfLeg(index ? replaced[index - 1] : start, point), 0);
      return costOfLeg(start, end) <= original + .05;
    });
  }
}
