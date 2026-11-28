import type { Enemy } from './combat';
import type { Team } from './cqb-bot';
import type { CityCheckpoint, CitySite } from './cqb';
import { insideCheckpoint } from './checkpoint';

const capacity = 8;
const supportRadius = 75;
const distance = (a: CitySite | Enemy, b: CitySite | Enemy) => Math.hypot(a.x - b.x, a.z - b.z);
type Arrival = { x: number; y: number; z: number; lastMove: number };

export class CityGarrison {
  private point?: CityCheckpoint;
  private nextReview = 0;
  private readonly assignments = new Map<string, CitySite>();
  private readonly rejected = new Map<string, { site: CitySite; until: number }>();
  private readonly mainDuty = new Map<Enemy, Arrival>();
  private mainRetry = new WeakMap<Enemy, number>();

  clear() {
    this.point = undefined;
    this.nextReview = 0;
    this.assignments.clear();
    this.rejected.clear();
    this.mainDuty.clear();
    this.mainRetry = new WeakMap();
  }

  private key(team: Team, squad: number) { return `${team}:${squad}`; }

  destination(actor: Enemy) {
    if (this.mainDuty.has(actor)) return this.point;
    return this.assignments.get(this.key(actor.cqb.team, actor.cqb.squadId));
  }

  reject(actor: Enemy, site: CitySite, now: number) {
    if (site === this.point && this.mainDuty.delete(actor)) {
      this.mainRetry.set(actor, now + 10);
      this.nextReview = now;
      return;
    }
    if (!actor.cqb.isLeader) return;
    const key = this.key(actor.cqb.team, actor.cqb.squadId);
    if (this.assignments.get(key) !== site) return;
    this.assignments.delete(key);
    this.rejected.set(key, { site, until: now + 7 });
    this.nextReview = now;
  }

  update(point: CityCheckpoint, sites: readonly CitySite[], living: readonly Enemy[], now: number) {
    if (this.point !== point) {
      this.clear();
      this.point = point;
    }
    if (now < this.nextReview) return;
    this.nextReview = now + .65;
    const support = sites.filter(site => site.cells !== point.cells && distance(point, site) <= supportRadius)
      .sort((a, b) => distance(point, a) - distance(point, b));
    const live = new Set(living.filter(actor => actor.health.hp > 0));
    for (const [actor, entry] of this.mainDuty) {
      if (!live.has(actor)) {
        this.mainDuty.delete(actor);
      } else if (insideCheckpoint(point, actor) || Math.hypot(actor.x - entry.x, actor.y - entry.y, actor.z - entry.z) > 1.1) {
        this.mainDuty.set(actor, { x: actor.x, y: actor.y, z: actor.z, lastMove: now });
      } else if (now - entry.lastMove >= 9) {
        this.mainDuty.delete(actor);
        this.mainRetry.set(actor, now + 10);
      }
    }
    for (const team of ['friendly', 'hostile'] as const) {
      const squads = new Map<string, Enemy[]>();
      for (const member of living) {
        if (member.cqb.team !== team || member.health.hp <= 0) continue;
        const key = this.key(team, member.cqb.squadId);
        const units = squads.get(key) ?? [];
        units.push(member);
        squads.set(key, units);
      }
      const members = [...squads.values()].flat();
      let open = capacity;
      const send = (actor: Enemy) => this.mainDuty.set(actor, { x: actor.x, y: actor.y, z: actor.z, lastMove: now });
      const mainBySquad = new Map<number, number>();
      for (const actor of members) {
        if (insideCheckpoint(point, actor) && !this.mainDuty.has(actor)) send(actor);
        if (!this.mainDuty.has(actor)) continue;
        open--;
        const squadId = actor.cqb.squadId;
        mainBySquad.set(squadId, (mainBySquad.get(squadId) ?? 0) + 1);
      }
      const candidates = members.filter(actor => !this.mainDuty.has(actor) && !actor.recovering
        && (this.mainRetry.get(actor) ?? 0) <= now)
        .sort((a, b) => distance(a, point) - distance(b, point));
      // One squad can provide the garrison on its own. When others are nearby,
      // spread incoming slots so an obstructed squad does not hold all eight.
      const intakeCap = squads.size > 1 ? 4 : capacity;
      const overflow: Enemy[] = [];
      for (const actor of candidates) {
        if (open <= 0) break;
        const squadId = actor.cqb.squadId;
        const count = mainBySquad.get(squadId) ?? 0;
        if (count >= intakeCap) overflow.push(actor);
        else {
          send(actor);
          mainBySquad.set(squadId, count + 1);
          open--;
        }
      }
      for (const actor of overflow.slice(0, Math.max(0, open))) send(actor);
      const present = new Map<CitySite, Map<string, number>>();
      for (const site of support) {
        const occupants = new Map<string, number>();
        for (const [key, members] of squads) {
          const count = members.filter(member => insideCheckpoint(site, member)).length;
          if (count) occupants.set(key, count);
        }
        present.set(site, occupants);
      }
      for (const key of this.assignments.keys()) {
        if (key.startsWith(`${team}:`) && !squads.has(key)) this.assignments.delete(key);
      }
      const fits = (site: CitySite, key: string, members: Enemy[]) => {
        const rejection = this.rejected.get(key);
        if (rejection?.site === site && now < rejection.until) return false;
        let committed = members.length;
        const occupants = present.get(site)!;
        for (const [otherKey, others] of squads) {
          if (key === otherKey) continue;
          const onSite = occupants.get(otherKey) ?? 0;
          committed += this.assignments.get(otherKey) === site
            ? Math.max(onSite, others.length) : onSite;
        }
        return committed <= capacity;
      };
      const lead = (members: Enemy[]) => members.find(member => member.cqb.isLeader) ?? members[0];
      const ordered = [...squads].sort((a, b) => distance(lead(a[1]), point) - distance(lead(b[1]), point));
      for (const [key, members] of ordered) {
        const current = this.assignments.get(key);
        if (current) continue;
        const leader = lead(members);
        const sorted = [...support].sort((a, b) =>
          distance(point, a) + distance(leader, a) * .3 - distance(point, b) - distance(leader, b) * .3);
        const site = sorted.find(candidate => fits(candidate, key, members));
        if (site) this.assignments.set(key, site);
      }
    }
  }
}
