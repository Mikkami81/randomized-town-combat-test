import { Vector3 } from 'three';
import type { RangeCombat } from './combat';
import type { Loadout } from './config';
import type { Grapple } from './grapple';
import type { Player } from './player';

export type MoveAction = 'forward' | 'back' | 'left' | 'right';
const magazineHoldMs = 450;

export class ReloadInput {
  private pressedAt?: number;

  press(now: number) { this.pressedAt = now; }
  clear() { this.pressedAt = undefined; }
  checkingMagazine(now: number) { return this.pressedAt !== undefined && now - this.pressedAt >= magazineHoldMs; }

  release(now: number) {
    if (this.pressedAt === undefined) return;
    const gesture = this.checkingMagazine(now) ? 'hold' : 'tap';
    this.clear();
    return gesture;
  }
}
type Point = { x: number; y: number; z: number };

export type BattlefieldCommand =
  | { kind: 'move'; action: MoveAction; down: boolean }
  | { kind: 'aim'; down: boolean }
  | { kind: 'look'; dx: number; dy: number; zoom: number }
  | { kind: 'stance'; stance: 'kneeling' | 'prone' }
  | { kind: 'sprint' | 'view' | 'reload' | 'fireMode' | 'primeGrenade' | 'clearInput' }
  | { kind: 'cover'; ray: Point; deploy: boolean }
  | { kind: 'slot'; slot: number }
  | { kind: 'cycleWeapon'; direction: number }
  | { kind: 'loadout'; loadout: Loadout };

export class BattlefieldInput {
  private readonly look = new Vector3();

  apply(player: Player, combat: RangeCombat, grapple: Grapple, command: BattlefieldCommand) {
    switch (command.kind) {
      case 'move':
        if (command.down) player.keys.add(command.action);
        else player.keys.delete(command.action);
        return;
      case 'aim': player.setAiming(command.down); return;
      case 'look': player.mouse(command.dx, command.dy, command.zoom); return;
      case 'stance': player.toggleStance(command.stance); return;
      case 'sprint': player.toggleSprint(); return;
      case 'view': player.toggleView(); return;
      case 'reload': combat.rifle.reload(combat.time); return;
      case 'fireMode': combat.rifle.automatic = !combat.rifle.automatic; return;
      case 'primeGrenade': combat.primeGrenade(); return;
      case 'clearInput': player.clearInput(); return;
      case 'cover': {
        const engaged = grapple.engage(player.arena, player, this.look.copy(command.ray), command.deploy);
        if (!command.deploy && !engaged) player.toggleCover();
        return;
      }
      case 'slot': combat.selectSlot(command.slot); return;
      case 'cycleWeapon': combat.cycleWeapon(command.direction); return;
      case 'loadout': combat.setLoadout(command.loadout); return;
    }
  }
}
