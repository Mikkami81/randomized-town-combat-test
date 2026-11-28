import type { Arena } from './arena';
import type { RangeCombat } from './combat';
import type { Player } from './player';
import type { Fleet } from './transport';

export function applyPlayerDeath(arena: Arena, player: Player, combat: RangeCombat, fleet: Fleet) {
  const { x, y, z } = arena.position;
  combat.recordCorpse({ x, y: arena.surfaceHeight(x, z, y + .2), z }, player.bodyYaw, 'friendly', combat.rifle.id, true);
  fleet.respawn();
  combat.setPlayerVehicle();
  combat.cancelHeldGrenade();
  player.setAiming(false);
}

export function resetPlayerLife(arena: Arena, player: Player, combat: RangeCombat,
  spawn?: Readonly<Arena['position']>, yaw?: number) {
  player.reset(spawn ?? combat.playerRespawn(arena));
  if (yaw !== undefined) player.bodyYaw = player.yaw = yaw;
  combat.health.reset();
  combat.resetWeapons();
  combat.damageUntil = combat.hitUntil = combat.shotUntil = combat.impactUntil = 0;
  combat.impact = null;
}
