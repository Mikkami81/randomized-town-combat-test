import type { Block } from './arena';
import type { Enemy } from './combat';
import type { Team } from './cqb-bot';
import type { NavPoint } from './cqb-navigation';
import type { CitySite } from './cqb';
import { Vector3 } from 'three';
import { passedDoorway } from './building-navigation';
import { insideCheckpoint } from './checkpoint';

export type SquadCommand = {
  kind: 'move' | 'deploy' | 'hold' | 'attack' | 'watch' | 'withdraw' | 'regroup';
  point: NavPoint;
  facing?: NavPoint;
  target?: Enemy;
  contains?: (point: NavPoint) => boolean;
};
export type SquadOrder = Omit<SquadCommand, 'target' | 'contains'> & { targetId?: number };
export type SquadStatus = {
  team: Team; id: number; leader: number; members: number[];
  phase: Phase; revision: number; command?: SquadOrder;
  targetIds: number[]; route: NavPoint[]; deploying?: number;
};
type Contact = { actor: Enemy; seenAt: number; point: Vector3; relayedAt?: number };
type Phase = 'march' | 'clear' | 'deploy' | 'hold';
export type SquadState = {
  readonly id: number;
  readonly team: Team;
  members: Enemy[];
  leader: Enemy;
  command?: SquadCommand;
  override?: SquadCommand;
  playerOrder?: { issuedAt: number; report?: (accepted: boolean, resolved?: NavPoint) => void; memberGoals?: readonly NavPoint[]; failed?: Map<Enemy, number>; resolved?: Map<Enemy, NavPoint> };
  automaticKey?: unknown;
  phase: Phase;
  clearance?: { site: CitySite; zones: NavPoint[]; emptySince?: number; resume?: Phase };
  clearedBuilding?: CitySite;
  nextBuildingCheck?: number;
  anchor?: NavPoint;
  trail: { point: NavPoint; distance: number }[];
  departurePending: boolean;
  nextDeparture: number;
  leaderMovedAt?: number;
  idleShelter?: boolean;
  contactDeployment?: boolean;
  contactSince?: number;
  advanceUnderContact?: boolean;
  checkpointStaging?: { objective: NavPoint; point: NavPoint };
  checkpointMission?: { objective: CitySite; station?: CitySite };
  leaderHoldUntil: number;
  coverCost: Map<string, number>;
  path: readonly NavPoint[];
  cursor: number;
  revision: number;
  changed: boolean;
  contacts: Contact[];
  scanCandidates: readonly Enemy[];
  targets: readonly Enemy[];
  threat?: NavPoint;
  human?: { point: Vector3; at: number; relayedAt?: number };
  patrol?: NavPoint;
  sound?: { point: NavPoint; at: number; gunshot: boolean };
  observer: Enemy;
  nextBrief: number;
  briefIndex: number;
  nextRoute: number;
  routeGoal?: NavPoint;
  alternate: number;
  avoid?: NavPoint;
  cover: readonly Block[];
  deployment?: Enemy;
  deployed: Set<Enemy>;
  orderedById: Map<Enemy, number>;
};

export function memberOrderGoal(squad: SquadState, actor: Enemy) {
  const resolved = squad.playerOrder?.resolved?.get(actor);
  if (resolved) return resolved;
  const destinations = squad.playerOrder?.memberGoals;
  if (!destinations?.length) return;
  const index = squad.orderedById.get(actor) ?? 0;
  return destinations[index % destinations.length];
}

export function memberOrderArrived(squad: SquadState, actor: Enemy) {
  const goal = memberOrderGoal(squad, actor);
  return Boolean(goal && squadDistance(actor, goal) <= 1 && (!squad.command?.contains || squad.command.contains(actor) || squad.playerOrder?.resolved?.has(actor)));
}

export const squadDistance = (a: NavPoint, b: NavPoint) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export const squadDeploymentReach = 46;
const key = (team: Team, id: number) => team + ':' + id;
const cellSize = 20;
const cell = (x: number, z: number) => x + ':' + z;

// Squad commands and shared routes persist across ticks; individual routes are reserved for local needs.
export class SquadFirst {
  selectedPlayerSquad?: number;
  readonly squads = new Map<string, SquadState>();
  private readonly cells = new Map<string, Enemy[]>();
  private actors: readonly Enemy[] = [];

  clear() { this.squads.clear(); this.cells.clear(); this.actors = []; }

  sync(members: readonly Enemy[], roster = members, onLeaderChange?: (actor: Enemy) => void) {
    const current = new Map<string, Enemy[]>();
    this.cells.clear();
    this.actors = roster;
    for (const actor of roster) {
      if (actor.health.hp <= 0 || actor.cqb.retreatExited) continue;
      const id = cell(Math.floor(actor.x / cellSize), Math.floor(actor.z / cellSize));
      const occupied = this.cells.get(id);
      if (occupied) occupied.push(actor);
      else this.cells.set(id, [actor]);
    }
    for (const actor of members) {
      if (actor.health.hp <= 0 || actor.cqb.retreatExited) continue;
      const id = key(actor.cqb.team, actor.cqb.squadId);
      const group = current.get(id);
      if (group) group.push(actor);
      else current.set(id, [actor]);
    }
    for (const [id, group] of current) {
      const existing = this.squads.get(id);
      const leader = (existing && group.includes(existing.leader) ? existing.leader : undefined)
        ?? group.find(actor => actor.cqb.role === 'rifleman') ?? group[0];
      let squad = existing;
      if (!squad) {
        squad = { id: leader.cqb.squadId, team: leader.cqb.team, members: group, leader,
          phase: 'march', path: [], cursor: 0, revision: 0, changed: false, contacts: [], scanCandidates: [], targets: [],
          observer: leader, nextBrief: 0, briefIndex: 0, nextRoute: 0, alternate: 0,
          cover: [], deployed: new Set(), orderedById: new Map(), trail: [], departurePending: true, nextDeparture: 0,
          leaderHoldUntil: 0, coverCost: new Map() };
        this.squads.set(id, squad);
      }
      if (squad.leader !== leader) {
        onLeaderChange?.(squad.leader);
        squad.leader = leader;
        squad.nextBrief = 0;
        squad.trail = [];
        squad.leaderMovedAt = undefined;
        squad.leaderHoldUntil = leader.cqb.cover ? squad.leaderHoldUntil : 0;
      }
      if (group.length !== squad.orderedById.size || group.some(actor => !squad.orderedById.has(actor))) {
        squad.orderedById = new Map(group.map((actor, index) => [actor, index]));
        for (const actor of squad.deployed) if (!squad.orderedById.has(actor)) squad.deployed.delete(actor);
        squad.nextBrief = 0;
        if (squad.phase === 'hold' && group.some(actor => !squad.deployed.has(actor))) squad.phase = 'deploy';
      }
      squad.members = group;
      for (const actor of group) actor.cqb.isLeader = actor === leader;
    }
    for (const [id, squad] of this.squads) if (!current.has(id)) {
      onLeaderChange?.(squad.leader);
      squad.playerOrder?.report?.(false);
      this.squads.delete(id);
    }
  }

  get(actor: Enemy) { return this.squads.get(key(actor.cqb.team, actor.cqb.squadId)); }

  status(): SquadStatus[] {
    const point = ({ x, y, z }: NavPoint): NavPoint => ({ x, y, z });
    return [...this.squads.values()].map(squad => {
      const command = squad.command;
      return { team: squad.team, id: squad.id, leader: squad.leader.botId, members: squad.members.map(actor => actor.botId),
        phase: squad.phase, revision: squad.revision,
        command: command && { kind: command.kind, point: point(command.point),
          facing: command.facing && point(command.facing), targetId: command.target?.botId },
        targetIds: squad.targets.map(target => target.botId), route: squad.path.slice(squad.cursor).map(point),
        deploying: squad.deployment?.botId };
    });
  }

  order(team: Team, id: number, command?: SquadCommand) {
    const squad = this.squads.get(key(team, id));
    if (!squad) return false;
    squad.playerOrder?.report?.(false);
    squad.override = command;
    squad.playerOrder = undefined;
    squad.automaticKey = undefined;
    this.setCommand(squad, command);
    return true;
  }

  playerMove(id: number, point: NavPoint, now: number, report: (accepted: boolean) => void) {
    return this.playerCommand(id, { kind: 'move', point }, now, report);
  }

  playerCommand(id: number, command: SquadCommand, now: number, report?: (accepted: boolean, resolved?: NavPoint) => void, memberGoals?: readonly NavPoint[]) {
    if (!this.order('friendly', id, command)) return false;
    this.squads.get(key('friendly', id))!.playerOrder = { issuedAt: now, report, memberGoals, failed: memberGoals ? new Map() : undefined, resolved: memberGoals ? new Map() : undefined };
    return true;
  }

  automatic(squad: SquadState, identity: unknown, command?: SquadCommand, now = 0) {
    if (squad.playerOrder?.memberGoals && squad.phase === 'hold' && this.selectedPlayerSquad !== squad.id) {
      squad.playerOrder.memberGoals = undefined;
    }
    if (squad.playerOrder && squad.phase !== 'march' && squad.override
      && !(squad.playerOrder.memberGoals && (squad.phase !== 'hold' || this.selectedPlayerSquad === squad.id))) {
      const standingOrder = squad.override.kind === 'deploy' || squad.override.kind === 'hold';
      const lostStation = standingOrder && squad.phase === 'hold'
        && !squad.members.some(actor => squad.override!.contains?.(actor) ?? squadDistance(actor, squad.override!.point) <= 6);
      if (lostStation || !standingOrder && now - squad.playerOrder.issuedAt >= 30) {
        this.order(squad.team, squad.id);
        squad.leaderHoldUntil = 0;
      }
    }
    if (squad.override || squad.automaticKey === identity && squad.command?.kind === command?.kind) return;
    if (now >= 30 && now < squad.leaderHoldUntil) return;
    squad.automaticKey = identity;
    this.setCommand(squad, command);
  }

  private setCommand(squad: SquadState, command?: SquadCommand) {
    squad.command = command;
    squad.revision++;
    squad.changed = true;
    squad.phase = 'march';
    squad.clearance = squad.clearedBuilding = undefined;
    squad.nextBuildingCheck = 0;
    squad.path = [];
    squad.anchor = undefined;
    squad.idleShelter = undefined;
    squad.contactDeployment = undefined;
    squad.advanceUnderContact = undefined;
    squad.leaderMovedAt = undefined;
    squad.cursor = 0;
    squad.nextRoute = 0;
    squad.routeGoal = undefined;
    squad.alternate = 0;
    squad.avoid = undefined;
    squad.cover = [];
    squad.coverCost.clear();
    squad.deployment = undefined;
    squad.deployed.clear();
  }

  nearby(actor: NavPoint, radius: number) {
    const result: Enemy[] = [];
    for (let x = Math.floor((actor.x - radius) / cellSize); x <= Math.floor((actor.x + radius) / cellSize); x++)
      for (let z = Math.floor((actor.z - radius) / cellSize); z <= Math.floor((actor.z + radius) / cellSize); z++)
        for (const other of this.cells.get(cell(x, z)) ?? [])
          if (Math.abs(actor.x - other.x) <= radius && Math.abs(actor.z - other.z) <= radius) result.push(other);
    return result;
  }

  observe(squad: SquadState, actor: Enemy, point: NavPoint, now: number) {
    for (const contact of squad.contacts) if (contact.actor === actor) {
      if (now - contact.seenAt > 4) this.alertSquad(squad, now);
      contact.seenAt = now;
      contact.point.copy(point);
      return contact;
    }
    if (squad.contacts.length === 4) {
      const oldest = squad.contacts.reduce((a, b) => a.seenAt <= b.seenAt ? a : b);
      squad.contacts.splice(squad.contacts.indexOf(oldest), 1);
    }
    const contact: Contact = { actor, point: new Vector3(point.x, point.y, point.z), seenAt: now };
    squad.contacts.push(contact);
    if (!squad.targets.includes(actor)) squad.targets = [...squad.targets, actor].slice(-4);
    this.alertSquad(squad, now);
    return contact;
  }

  reportSight(squad: SquadState, observer: Enemy, target: Enemy, point: NavPoint, now: number) {
    const contact = this.observe(squad, target, point, now);
    if (now - (contact.relayedAt ?? -Infinity) < .5) return;
    contact.relayedAt = now;
    this.shareNearby(squad, observer, recipient => this.observe(recipient, target, point, now));
  }

  reportHuman(squad: SquadState, observer: Enemy, point: Vector3, now: number) {
    const previous = squad.human?.relayedAt ?? -Infinity;
    const report = this.receiveHuman(squad, point, now, previous);
    if (now - previous < .5) return;
    report.relayedAt = now;
    this.shareNearby(squad, observer, recipient => this.receiveHuman(recipient, point, now, recipient.human?.relayedAt));
  }

  private receiveHuman(squad: SquadState, point: Vector3, now: number, relayedAt?: number) {
    if (!squad.human || now - squad.human.at > 4) this.alertSquad(squad, now);
    return squad.human = { point, at: now, relayedAt };
  }

  private alertSquad(squad: SquadState, now: number) {
    for (const { cqb } of squad.members) {
      cqb.combatUntil = Math.max(cqb.combatUntil, now + 4);
      cqb.nextTargetSearch = Math.min(cqb.nextTargetSearch, now);
      if (!cqb.cover) cqb.nextPlan = Math.min(cqb.nextPlan, now);
    }
  }

  private shareNearby(squad: SquadState, observer: Enemy, receive: (recipient: SquadState) => void) {
    const informed = new Set([squad]);
    for (const ally of this.nearby(observer, 30)) {
      if (ally.cqb.team !== squad.team || squadDistance(observer, ally) > 30) continue;
      const recipient = this.get(ally);
      if (!recipient || informed.has(recipient)) continue;
      informed.add(recipient);
      receive(recipient);
    }
  }

  hear(origin: NavPoint, ground: number, source: Team | undefined, now: number, gunshot: boolean, range: number) {
    for (const squad of this.squads.values()) {
      if (squad.team === source || squadDistance(squad.leader, origin) > range
        || squad.sound && now - squad.sound.at < .25 && (squad.sound.gunshot || !gunshot)) continue;
      squad.sound = { point: { x: Math.round(origin.x / 6) * 6, y: ground, z: Math.round(origin.z / 6) * 6 }, at: now, gunshot };
    }
  }

  brief(squad: SquadState, now: number, priority?: Enemy) {
    if (now < squad.nextBrief) return;
    squad.nextBrief = now + .48;
    squad.contacts = squad.contacts.filter(contact => contact.actor.health.hp > 0 && !contact.actor.cqb.retreatExited && now - contact.seenAt <= 7);
    const direction = squad.command?.facing;
    squad.contacts.sort((a, b) => squadDistance(squad.leader, a.point) - squadDistance(squad.leader, b.point));
    const assigned = squad.command?.target ?? priority;
    squad.targets = [...new Set([...(assigned && assigned.health.hp > 0 && assigned.cqb.team !== squad.team ? [assigned] : []),
      ...squad.contacts.map(contact => contact.actor)])].slice(0, 4);
    const pressure = squad.members.find(actor => actor.cqb.threat && actor.cqb.threatUntil > now)?.cqb.threat;
    squad.threat = pressure ?? direction ?? squad.contacts[0]?.point ?? (squad.human && now - squad.human.at <= 7 ? squad.human.point : undefined)
      ?? (squad.sound && now - squad.sound.at <= 7 ? squad.sound.point : undefined);
    // Rotate the observation sector even after contact, so a blocked leader does not blind the squad.
    squad.observer = squad.members[squad.briefIndex++ % squad.members.length];
    squad.observer.cqb.nextSense = Math.min(squad.observer.cqb.nextSense, now);
    squad.scanCandidates = this.actors.filter(candidate => candidate.cqb.team !== squad.team
      && candidate.health.hp > 0 && !candidate.cqb.retreatExited && squadDistance(candidate, squad.leader) <= 280);
    const support = squad.members.find(actor => actor.cqb.role === 'gunner' && actor.seesPlayer && actor.cqb.cover
      && actor.rifle.ammo > 4 && actor.rifle.reloadAt === null && actor.cqb.suppressedUntil <= now);
    const flank = support && squad.members.length > 5
      ? squad.members.find(actor => actor !== support && actor.cqb.role === 'rifleman' && actor.cqb.threatUntil <= now) : undefined;
    for (const [index, actor] of squad.members.entries()) {
      actor.cqb.suppress = actor === support;
      actor.cqb.flanking = actor === flank;
      actor.cqb.advancing = actor === squad.leader && Boolean(support && actor !== support);
      actor.cqb.spreadSide = index % 2 ? -1 : 1;
    }
  }

  private localDeployment(squad: SquadState, now: number, cover: (point: NavPoint) => readonly Block[], contact = false) {
    if (!squad.idleShelter && !squad.contactDeployment) {
      const { x, y, z } = squad.leader;
      squad.anchor = { x, y, z };
      squad.cover = cover(squad.anchor);
      squad.coverCost.clear();
      squad.deployed.clear();
    }
    if (contact) squad.contactDeployment = true;
    else squad.idleShelter = true;
    const leaderBrain = squad.leader.cqb;
    const forwardCover = squad.advanceUnderContact
      && (!leaderBrain.cover || leaderBrain.coverWithoutLane)
      && now >= Math.max(leaderBrain.holdCoverUntil, leaderBrain.nextCoverUpgrade)
      && !leaderBrain.seekingEmergencyCover && leaderBrain.state !== 'cover';
    if (forwardCover) squad.deployed.delete(squad.leader);
    if (squad.deployment && (squad.deployed.has(squad.deployment) || squad.deployment.cqb.seekingEmergencyCover
      || !squad.members.includes(squad.deployment))) squad.deployment = undefined;
    const staysWithDeployment = (actor: Enemy) => squad.phase !== 'march' || (squad.advanceUnderContact
      ? actor === squad.leader ? forwardCover : squadDistance(actor, squad.leader) <= squadDeploymentReach
      : contact || actor !== squad.leader);
    if (squad.deployment && !staysWithDeployment(squad.deployment)) squad.deployment = undefined;
    squad.deployment ??= squad.members.find(actor => staysWithDeployment(actor)
      && (!actor.cqb.cover || contact && actor.cqb.coverWithoutLane && now >= actor.cqb.nextCoverUpgrade)
      && !squad.deployed.has(actor)
      && !actor.cqb.seekingEmergencyCover && !actor.recovering && actor.cqb.threatUntil <= now);
  }

  private buildingSearchZones(squad: SquadState, site: CitySite, opponents: readonly NavPoint[]) {
    const radius = Math.max(...site.cells.map(cell => Math.max(
      Math.abs(cell.x - site.x) + cell.w / 2, Math.abs(cell.z - site.z) + cell.d / 2)));
    const occupants = [...this.nearby(site, radius).filter(actor => actor.health.hp > 0
      && actor.cqb.team !== squad.team && !actor.cqb.retreatExited), ...opponents];
    const zones = new Map<string, NavPoint>();
    for (const actor of occupants) {
      if (!insideCheckpoint(site, actor) || actor.y >= site.y + site.floors * 3 - .2) continue;
      const room = site.cells.find(cell => Math.abs(actor.x - cell.x) <= cell.w / 2 && Math.abs(actor.z - cell.z) <= cell.d / 2)!;
      const floor = Math.max(0, Math.min(site.floors - 1, Math.round((actor.y - site.y) / 3)));
      const x = room.x + Math.sign(actor.x - room.x) * Math.min(1.4, room.w / 4);
      const z = room.z + Math.sign(actor.z - room.z) * Math.min(1.4, room.d / 4);
      zones.set(`${x}:${floor}:${z}`, { x, y: site.y + floor * 3, z });
    }
    return [...zones.values()];
  }

  private checkBuilding(squad: SquadState, command: SquadCommand, now: number,
    cover: (point: NavPoint) => readonly Block[], buildingAt: (point: NavPoint) => CitySite | undefined,
    opponents: readonly NavPoint[]) {
    if (now < (squad.nextBuildingCheck ?? 0)) return squad.phase === 'clear';
    if (command.kind === 'withdraw') return false;
    squad.nextBuildingCheck = now + .45;
    let search = squad.clearance;
    if (!search) {
      const assigned = squad.clearedBuilding ?? (['deploy', 'attack', 'hold'].includes(command.kind)
        ? buildingAt(command.point) ?? (command.contains?.(squad.leader) ? buildingAt(squad.leader) : undefined)
        : undefined);
      const checked = new Set<string>();
      const inspect = (site: CitySite | undefined, resume?: Phase) => {
        if (!site || !squad.members.some(member => insideCheckpoint(site, member))) return;
        const id = `${site.x}:${site.y}:${site.z}`;
        if (checked.has(id)) return;
        checked.add(id);
        const zones = this.buildingSearchZones(squad, site, opponents);
        if (zones.length) return { site, zones, resume };
      };
      search = inspect(assigned);
      if (!search && !squad.playerOrder) for (const member of squad.members) {
        search = inspect(buildingAt(member), squad.phase);
        if (search) break;
      }
      if (!search) return false;
      squad.clearance = search;
    } else {
      search.zones = this.buildingSearchZones(squad, search.site, opponents);
    }
    if (search.zones.length) {
      search.emptySince = undefined;
      if (squad.phase !== 'clear') {
        squad.phase = 'clear';
        squad.deployment = undefined;
        squad.deployed.clear();
        squad.contactDeployment = squad.idleShelter = undefined;
        squad.playerOrder?.report?.(true);
        if (squad.playerOrder) squad.playerOrder.report = undefined;
      }
      return true;
    }
    if (squad.phase !== 'clear') return false;
    search.emptySince ??= now;
    if (now - search.emptySince < 1.25) return true;
    squad.clearance = undefined;
    if (search.resume) {
      squad.phase = search.resume === 'hold' ? 'deploy' : search.resume;
      if (squad.phase === 'march') {
        squad.path = squad.trail = [];
        squad.cursor = 0;
        squad.routeGoal = undefined;
        squad.nextRoute = now;
      }
      return false;
    }
    squad.phase = 'deploy';
    squad.clearedBuilding = search.site;
    squad.anchor = search.site;
    squad.cover = cover(search.site);
    squad.coverCost.clear();
    return false;
  }

  advance(squad: SquadState, now: number, route: (leader: Enemy, point: NavPoint, avoid?: NavPoint) => NavPoint[] | undefined,
    cover: (point: NavPoint) => readonly Block[], accessible?: (point: NavPoint) => NavPoint | undefined,
    departure?: (leader: Enemy, point: NavPoint) => NavPoint | undefined,
    clearDoorway?: (from: NavPoint, to: NavPoint) => boolean,
    buildingAt?: (point: NavPoint) => CitySite | undefined, opponents: readonly NavPoint[] = []) {
    const command = squad.command;
    if (!command) return;
    if (buildingAt && this.checkBuilding(squad, command, now, cover, buildingAt, opponents)) return;
    if (squad.playerOrder?.memberGoals && squad.phase === 'march') {
      const order = squad.playerOrder;
      if (!squad.members.every(actor => memberOrderArrived(squad, actor))) {
        const elapsed = now - order.issuedAt;
        if (order.report && (elapsed >= 18 || squad.members.every(actor => (order.failed?.get(actor) ?? 0) >= 2))
          || elapsed >= 90 && squad.members.every(actor => !actor.moving && !actor.cqb.path.length)) this.order(squad.team, squad.id);
        return;
      }
      const fallback = squad.members.filter(actor => command.contains && !command.contains(actor))
        .map(actor => order.resolved?.get(actor)).find(point => point !== undefined);
      if (fallback) squad.command = squad.override = { kind: 'move', point: fallback };
      order.report?.(true, fallback ?? command.point);
      order.report = undefined;
      squad.phase = 'deploy';
      squad.anchor = squad.command!.point;
      squad.cover = cover(squad.anchor);
      squad.deployment = undefined;
      return;
    }
    const contactInRange = (point: NavPoint) => !squad.checkpointMission || squad.phase !== 'march'
      || squad.members.some(member => squadDistance(member, point) <= 100);
    const orderedRush = Boolean(squad.playerOrder && squad.phase === 'march');
    const indoor = squad.clearedBuilding ? (actor: NavPoint) => insideCheckpoint(squad.clearedBuilding!, actor)
      : squad.playerOrder && command.kind === 'deploy' ? command.contains : undefined;
    const contact = !orderedRush && command.kind !== 'withdraw' && Boolean(squad.human && now - squad.human.at <= 4
      && contactInRange(squad.human.point) || squad.contacts.some(entry => now - entry.seenAt <= 4
      && entry.actor.health.hp > 0 && !entry.actor.cqb.retreatExited && contactInRange(entry.point)));
    if (contact) squad.contactSince ??= now;
    else squad.contactSince = undefined;
    squad.advanceUnderContact = undefined;
    if (squad.phase === 'hold') {
      if (indoor && squad.members.some(actor => !indoor(actor))) {
        for (const actor of squad.members) if (!indoor(actor)) squad.deployed.delete(actor);
        squad.phase = 'deploy';
      }
      if (contact) this.localDeployment(squad, now, cover, true);
      else if (squad.contactDeployment) {
        squad.contactDeployment = undefined;
        if (!squad.idleShelter) squad.deployment = undefined;
      } else if (now >= 30 && (!squad.leader.cqb.cover && !squad.leader.cqb.seekingEmergencyCover || squad.idleShelter)) {
        this.localDeployment(squad, now, cover);
      }
      return;
    }
    if (squad.phase === 'deploy') {
      if (squad.deployment === squad.leader && squad.deployed.has(squad.leader)
        && squad.leader.cqb.cover && squad.leader.cqb.state === 'cover') return;
      const leaderCover = squad.leader.cqb.cover;
      if (leaderCover && squad.leader.cqb.state !== 'cover' && squad.anchor !== leaderCover.hide) {
        squad.anchor = leaderCover.hide;
        squad.cover = cover(squad.anchor);
        squad.coverCost.clear();
      }
      if (squad.deployment && (squad.deployed.has(squad.deployment) || !squad.members.includes(squad.deployment)
        || squad.deployment.cqb.seekingEmergencyCover)) squad.deployment = undefined;
      squad.deployment ??= squad.members.find(actor => !squad.deployed.has(actor)
        && (!indoor || indoor(actor))
        && !actor.cqb.seekingEmergencyCover && !actor.recovering && actor.cqb.threatUntil <= now
        && squadDistance(actor, squad.anchor ?? squad.leader) <= squadDeploymentReach);
      if (squad.members.every(actor => (!indoor || indoor(actor)) && squad.deployed.has(actor)
        && !(actor.cqb.state === 'cover' && actor.cqb.path.length))) squad.phase = 'hold';
      return;
    }
    const { leader, path } = squad;
    const last = squad.trail.at(-1);
    const traveled = last ? squadDistance(last.point, leader) : 0;
    squad.leaderMovedAt ??= now;
    const passed = (index: number) => path[index].doorway && clearDoorway
      ? passedDoorway(leader, path[index], path[index + 1], clearDoorway)
      : squadDistance(leader, path[index]) < .8;
    const doorway = path[squad.cursor]?.doorway && passed(squad.cursor);
    const stair = path[squad.cursor]?.stair || path[squad.cursor - 1]?.stair;
    if (!last || traveled >= .55 || doorway && traveled > .02) {
      squad.leaderMovedAt = now;
      squad.trail.push({ point: { x: leader.x, y: leader.y, z: leader.z, doorway: doorway || undefined, stair: stair || undefined },
        distance: (last?.distance ?? 0) + traveled });
      if (squad.trail.length > Math.max(100, squad.members.length * 28)) squad.trail.shift();
    }
    const point = squad.routeGoal ?? command.point;
    const currentGuide = path[squad.cursor];
    const crossingDoorway = currentGuide?.doorway && squadDistance(leader, currentGuide) <= 1.7;
    const arrived = !crossingDoorway && (command.contains ? command.contains(leader) : squadDistance(leader, point) <= 3);
    if (arrived) {
      squad.playerOrder?.report?.(true);
      if (squad.playerOrder) squad.playerOrder.report = undefined;
      squad.idleShelter = squad.contactDeployment = undefined;
      squad.deployed.clear();
      squad.phase = 'deploy';
      squad.anchor = { x: leader.x, y: leader.y, z: leader.z };
      squad.cover = cover(squad.anchor);
      squad.deployment = leader;
      return;
    }
    if (contact) {
      const brain = leader.cqb;
      const coveredUntil = brain.cover && now >= 30 ? squad.leaderHoldUntil : 0;
      const immediateContact = leader.seesPlayer && brain.sighting && squadDistance(leader, brain.sighting.point) <= 14;
      squad.advanceUnderContact = now - squad.contactSince! >= 4 && !immediateContact
        && !leader.recovering && !brain.seekingEmergencyCover && brain.state !== 'cover'
        && now >= Math.max(coveredUntil, brain.threatUntil, brain.safeAfter, brain.suppressedUntil);
      this.localDeployment(squad, now, cover, true);
    } else {
      const idle = !orderedRush && !squad.checkpointMission && now >= 30 && now - squad.leaderMovedAt >= 3 && command.kind !== 'withdraw'
        && !leader.cqb.cover && !leader.cqb.seekingEmergencyCover;
      if (idle && !squad.contactDeployment) this.localDeployment(squad, now, cover);
      else if (squad.idleShelter || squad.contactDeployment) {
        squad.idleShelter = squad.contactDeployment = undefined;
        squad.anchor = undefined;
        squad.cover = [];
        squad.coverCost.clear();
        squad.deployed.clear();
        squad.deployment = undefined;
      }
    }
    while (path[squad.cursor] && passed(squad.cursor)) squad.cursor++;
    if (squad.cursor < path.length || now < squad.nextRoute || leader.cqb.squadDeployment) return;
    if (!orderedRush && squad.departurePending && departure) {
      squad.departurePending = false;
      squad.nextDeparture = now + 6;
      const first = departure(leader, point);
      if (first) { squad.path = [first]; squad.cursor = 0; return; }
    }
    const next = route(leader, point, squad.avoid);
    if (!next?.length && departure && now >= squad.nextDeparture && now - squad.leaderMovedAt >= 3
      && (!contact || squad.advanceUnderContact) && !leader.cqb.seekingEmergencyCover && !leader.recovering
      && now >= Math.max(leader.cqb.safeAfter, leader.cqb.threatUntil)
      && squadDistance(leader, point) > 12 && command.kind !== 'withdraw') {
      squad.nextDeparture = now + 6;
      const step = departure(leader, point);
      if (step) { squad.path = [step]; squad.cursor = 0; return; }
    }
    if (next === undefined) return;
    if (squad.playerOrder?.report && (!next.length || squadDistance(next.at(-1)!, command.point) <= 3)) {
      squad.playerOrder.report(Boolean(next.length));
      squad.playerOrder.report = undefined;
      if (!next.length) { this.order(squad.team, squad.id); return; }
    }
    squad.path = next;
    squad.cursor = 0;
    squad.avoid = undefined;
    squad.nextRoute = now + (next.length ? .3 : 1.5);
    if (!next.length && accessible && command.kind !== 'withdraw') {
      for (let count = 0; count < 8; count++) {
        const sample = squad.alternate++ % 16;
        const angle = (sample % 8) * Math.PI / 4;
        const radius = sample < 8 ? 4 : 9;
        const alternate = accessible({ x: command.point.x + Math.cos(angle) * radius,
          y: command.point.y, z: command.point.z + Math.sin(angle) * radius });
        if (!alternate || command.contains && !command.contains(alternate)) continue;
        squad.routeGoal = alternate;
        break;
      }
    }
  }
}
