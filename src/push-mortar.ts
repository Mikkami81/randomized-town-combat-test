import type { Vector3 } from 'three';
import type { Arena } from './arena';
import type { RangeCombat } from './combat';
import { DefenseMortar, stepMortarShells, type MortarShell } from './defense-mortar';
import { roadDistance } from './roads';
import type { MortarFrame } from './shared-battle';

export class PushMortar {
  readonly mortars: [DefenseMortar];
  readonly shells: MortarShell[] = [];
  private nextSearch = 0;
  private sequence = 0;
  private lastReceived = 0;

  constructor(arena: Arena) {
    const entry = arena.layout.push!.entries[0];
    const roads = arena.layout.roads.filter(road => road.main);
    let position = { ...entry, x: entry.x - 16 };
    // Use the roadside near the original entry, leaving the driving lane clear.
    for (const [back, offset] of [[8, 7], [8, -7], [8, 10], [8, -10], [16, 9], [16, -9]]) {
      const x = entry.x - back, z = entry.z + offset, y = arena.ground(x, z);
      if (roads.some(road => roadDistance(road, x, z) < 2) || !arena.canOccupy(x, y + .06, z)) continue;
      position = { x, y, z };
      break;
    }
    this.mortars = [new DefenseMortar(position, [], 0, 15, 0, Infinity)];
  }

  reset() {
    const { position } = this.mortars[0];
    this.mortars[0] = new DefenseMortar(position, [], 0, 15, 0, Infinity);
    this.shells.length = 0;
    this.nextSearch = 0;
  }

  step(arena: Arena, combat: RangeCombat, launch: (point: Vector3) => void, impact: (point: Vector3) => void) {
    const now = combat.time, mortar = this.mortars[0];
    stepMortarShells(this.shells, combat, arena, impact);
    if (combat.pushRound?.won || !mortar.ready(now) || now < this.nextSearch) return;
    this.nextSearch = now + .2;
    let target = combat.focusedEnemyLocation;
    if (!target || !mortar.canReach(target)) {
      target = undefined;
      let latest = -Infinity;
      for (const report of combat.teamReports('friendly')) {
        if (report.seenAt <= latest || !mortar.canReach(report.point)) continue;
        target = { x: report.point.x, y: report.ground + .15, z: report.point.z };
        latest = report.seenAt;
      }
    }
    if (mortar.step(now, target, this.shells, launch)) this.sequence++;
  }

  frame(now: number): MortarFrame | undefined {
    const shell = this.shells[0];
    return shell && [this.sequence, shell.to.x, shell.to.y, shell.to.z, Math.max(0, now - shell.launched)];
  }

  readFrame(frame: MortarFrame, now: number, launch: (point: Vector3) => void) {
    const [sequence, x, y, z, age] = frame;
    if (sequence <= this.lastReceived) return;
    this.lastReceived = sequence;
    const mortar = this.mortars[0];
    const shell = mortar.makeShell(now - age, { x, y, z });
    if (shell.lands <= now) return;
    this.shells.push(shell);
    if (age < .5) launch(mortar.origin);
  }

  stepReplica(combat: RangeCombat, impact: (point: Vector3) => void) {
    while (this.shells.length && this.shells[0].lands <= combat.time) {
      const { to } = this.shells.shift()!;
      combat.blasts.push({ position: to, until: combat.time + .38 });
      impact(to);
    }
  }
}
