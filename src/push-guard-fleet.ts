import type { Arena } from './arena';
import type { CityCheckpoint } from './cqb';
import type { RangeCombat } from './combat';
import { escortVehicle } from './mode-equipment';
import { pushRules } from './push';
import type { Fleet, Transport } from './transport';
import { Xm30Crew } from './xm30';

type Guard = Xm30Crew & { guardStage: number; contactAt: number; guardHp: number; withdrawCheckAt?: number };

export class PushGuardFleet {
  private readonly guards: Guard[] = [];
  private readonly pending: CityCheckpoint[] = [];
  private nextSpawnAt = 0;

  get crews(): readonly Xm30Crew[] { return this.guards; }

  manages(vehicle: Transport) { return this.guards.some(guard => guard.vehicle === vehicle); }

  reset() {
    this.guards.length = this.pending.length = 0;
    this.nextSpawnAt = 0;
  }

  step(arena: Arena, fleet: Fleet, combat: RangeCombat, dt: number, report: Parameters<Xm30Crew['stepGuns']>[3], held = false) {
    const round = combat.pushRound;
    if (!round) return;

    this.pending.push(...combat.pushSecuredEvents.splice(0));
    if (this.pending.length && combat.time >= this.nextSpawnAt) {
      this.nextSpawnAt = combat.time + 1;
      const vehicle = fleet.spawnNearPlayer(escortVehicle);
      if (vehicle) {
        const point = this.pending.shift()!;
        this.guards.push(Object.assign(new Xm30Crew(vehicle, arena), { guardPoint: point,
          guardStage: round.points.indexOf(point), contactAt: combat.time, guardHp: vehicle.hp }));
      }
    }

    for (let i = this.guards.length - 1; i >= 0; i--) {
      const guard = this.guards[i], vehicle = guard.vehicle;
      if (vehicle.destroyed) { this.guards.splice(i, 1); continue; }
      if (vehicle.occupied || guard.moveOrder || vehicle.hp < guard.guardHp) guard.contactAt = combat.time;
      guard.guardHp = vehicle.hp;

      if (!vehicle.occupied && guard.guardStage < round.index
        && combat.time - Math.max(guard.contactAt, guard.lastEngagement) >= pushRules.guardIdle) {
        if (!guard.withdrawTo) {
          guard.withdrawTo = arena.layout.push!.entries[guard.guardStage];
          guard.withdrawCheckAt = combat.time + 3;
        }
        if (combat.time >= (guard.withdrawCheckAt ?? Infinity)) {
          guard.withdrawCheckAt = combat.time + .5;
          if (!combat.pushWithdrawalVisible(arena, { x: vehicle.x, y: vehicle.ground(vehicle.x, vehicle.z), z: vehicle.z },
            3.3, vehicle.collider.handle)) {
            fleet.remove(vehicle);
            this.guards.splice(i, 1);
            continue;
          }
        }
      }

      if (!guard.moveOrder && !guard.withdrawTo && Math.hypot(vehicle.x - arena.position.x, vehicle.z - arena.position.z) > 550
        && !combat.remotePlayers.some(peer => Math.hypot(vehicle.x - peer.x, vehicle.z - peer.z) <= 550)
        && !combat.grenadeDanger({ x: vehicle.x, y: vehicle.ground(vehicle.x, vehicle.z), z: vehicle.z }, 4)) continue;
      guard.stepDriver(combat, dt);
      guard.stepGuns(combat, dt, held, report);
    }
  }
}
