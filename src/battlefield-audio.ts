import { Vector3 } from 'three';
import type { Arena } from './arena';
import type { Enemy } from './combat';
import { RangeSound } from './sound';
import type { Fleet, Transport } from './transport';

export class BattlefieldAudio extends RangeSound {
  private readonly position = new Vector3();

  botFootstep(actor: Enemy) {
    this.botFoot(this.position.set(actor.x, actor.y, actor.z), actor.cqb.crouch > .5, actor.cqb.sprint > .5);
  }

  botInjury(actor: Enemy) {
    this.botHurt(this.position.set(actor.x, actor.y + 1.25, actor.z));
  }

  updateVehicles(arena: Arena, fleet: Fleet, occupied: Transport | undefined, escort: Transport | undefined, tactical: boolean) {
    const audible = occupied ?? fleet.vehicles.find(entry => Math.abs(entry.speed) > .1
      && Math.hypot(entry.x - arena.position.x, entry.z - arena.position.z) < 115);
    this.vehicle(audible && this.position.set(audible.x, arena.botGround(audible.x, audible.z) + 1, audible.z),
      audible?.speed ?? 0, audible?.gear ?? 0, Boolean(occupied) && !tactical);
    const turret = occupied?.kind === 'xm30' ? occupied : escort;
    this.turret(turret && this.position.set(turret.x, turret.ground(turret.x, turret.z) + 2.6, turret.z),
      turret?.turretMotion ?? 0, Boolean(turret?.occupied) && !tactical);
  }
}
