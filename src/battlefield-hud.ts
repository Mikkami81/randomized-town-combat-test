import { MathUtils, Vector3 } from 'three';
import type { Arena } from './arena';
import type { BandageKit } from './bandage-kit';
import { bindingLabel } from './bindings';
import type { RangeCombat } from './combat';
import { bandage, battleWeapons, isUtility } from './config';
import { daylightAt } from './environment';
import type { Grapple } from './grapple';
import type { Player } from './player';
import type { Rendering } from './rendering';
import type { Settings } from './settings';
import { vehicleLabels, type Fleet, type Transport } from './transport';

const scopeHud = document.querySelector<HTMLElement>('#scope')!;
const killFeedHud = document.querySelector<HTMLOListElement>('#kill-feed')!;
const scopeRange = document.querySelector<HTMLElement>('#scope-range')!;
const nightVisionHint = document.querySelector<HTMLElement>('#night-vision-hint')!;
const reticle = document.querySelector<HTMLElement>('#reticle')!;
const coverHud = document.querySelector<HTMLElement>('#cover-state')!;
const lifeHud = document.querySelector<HTMLElement>('#life-status')!;
const healthCells = document.querySelectorAll<HTMLProgressElement>('#health progress');
const repairHud = document.querySelector<HTMLElement>('#repair-status')!;
const shieldHud = document.querySelector<HTMLProgressElement>('#shield')!;
const weaponHud = document.querySelector<HTMLElement>('#weapon-name')!;
const modeHud = document.querySelector<HTMLElement>('#fire-mode')!;
const magazineHud = document.querySelector<HTMLElement>('#magazine-check')!;
const reloadHud = document.querySelector<HTMLElement>('#reload')!;
const hitHud = document.querySelector<HTMLElement>('#hit')!;
const damageHud = document.querySelector<HTMLElement>('#damage')!;
const transportHud = document.querySelector<HTMLElement>('#transport')!;

export function magazineDescription(ammo: number, capacity: number) {
  const share = ammo / capacity;
  return ammo <= 0 ? '弹匣空了' : share >= .87 ? '大概是满的' : share >= .62 ? '大概有四分之三'
    : share >= .37 ? '大概有一半' : share >= .16 ? '大概只有四分之一' : '快没有了';
}

export class BattlefieldHud {
  private feedSignature = '';
  private scopeRangeAt = 0;
  private readonly sightOrigin = new Vector3();
  private readonly sightLine = new Vector3();

  hideMagazine() { magazineHud.hidden = true; }
  setMaxShield(value: number) { shieldHud.max = value; }

  hide() {
    for (const panel of [nightVisionHint, scopeHud, magazineHud, reticle, transportHud, repairHud, coverHud,
      lifeHud, hitHud, damageHud, killFeedHud]) panel.hidden = true;
  }

  updateNightVision(visible: boolean, combat: RangeCombat, rendering: Rendering, settings: Settings) {
    nightVisionHint.hidden = !visible || !daylightAt(combat.environmentTime).night || rendering.nightVision;
    nightVisionHint.textContent = `按${bindingLabel(settings.bindings.nightVision)}键可打开夜视仪`;
  }

  updateKillFeed(combat: RangeCombat, visible: boolean) {
    killFeedHud.hidden = !visible || combat.killFeed.length === 0;
    const signature = combat.killFeed.map(entry => entry.id).join(',');
    if (signature === this.feedSignature) return;
    this.feedSignature = signature;
    const rows = combat.killFeed.map(entry => {
      const row = document.createElement('li');
      const killer = document.createElement('span');
      const weapon = document.createElement('span');
      const victim = document.createElement('span');
      killer.className = entry.source;
      killer.textContent = entry.killer;
      weapon.textContent = entry.weaponLabel ?? (entry.weapon ? battleWeapons[entry.weapon].label : '重生');
      victim.className = entry.team;
      victim.textContent = entry.victim;
      row.append(killer, '　', weapon, '　', victim);
      return row;
    });
    killFeedHud.replaceChildren(...rows);
  }

  update(options: {
    arena: Arena; player: Player; combat: RangeCombat; fleet: Fleet; rendering: Rendering;
    settings: Settings; kit: BandageKit; grapple: Grapple; now: number; active: boolean; visible: boolean;
    scope: number; magnification: number; viewportHeight: number; respawnAt: number; gunnerWarningUntil: number;
    inMatch: boolean; reservedVehicle?: Transport; rideRequest: boolean; checkingMagazine: boolean;
    repairTarget: () => Transport | undefined; canChangeLoadout: () => boolean;
  }) {
    const { arena, player, combat, fleet, rendering, settings, kit, grapple, now, active, visible, scope, magnification,
      viewportHeight, respawnAt, gunnerWarningUntil, inMatch, reservedVehicle, rideRequest, checkingMagazine,
      repairTarget, canChangeLoadout } = options;
    const vehicle = fleet.occupied;
    const nearbyVehicle = fleet.nearest(player, inMatch);
    transportHud.hidden = !visible || (!vehicle && !nearbyVehicle);
    const vehicleName = vehicleLabels[vehicle?.kind ?? nearbyVehicle?.kind ?? 'aav7'];
    if (!transportHud.hidden) transportHud.textContent = vehicle
      ? `${vehicleName} · ${Number.isFinite(vehicle.hp) ? Math.ceil(vehicle.hp) + ' HP' : '无敌'} · ${Math.round(Math.abs(vehicle.speed) * 3.6)} km/h · ${vehicle.reversing ? 'R' : vehicle.gear + 1} 挡 · ${vehicle.exitBlocked ? '周围无落脚点，移动车辆后再试' : vehicle.kind === 'xm30' && now < gunnerWarningUntil ? '本模式下不允许接管炮手' : 'WASD 驾驶 · F 下车'}`
      : inMatch && reservedVehicle && nearbyVehicle === reservedVehicle ? 'XM30 · 驾驶位已占用'
        : rideRequest ? 'XM30 · 等待上车' : `F 进入 ${vehicleName}`;
    const focalLength = viewportHeight / (2 * Math.tan(MathUtils.degToRad(rendering.camera.fov / 2)));
    reticle.style.setProperty('--gap', `${4 + focalLength * combat.rifle.spread * 0.45}px`);
    const gunSight = vehicle?.gunnery && !vehicle.gunnerLocked;
    const scopeOpacity = gunSight ? 1 : MathUtils.smoothstep(scope, 0.48, 0.92);
    scopeHud.hidden = scopeOpacity <= 0;
    if (!scopeHud.hidden) {
      scopeHud.dataset.power = String(gunSight ? vehicle!.scopePower : magnification);
      scopeHud.classList.toggle('vehicle-scope', Boolean(gunSight));
      scopeHud.style.opacity = String(scopeOpacity);
      if (now >= this.scopeRangeAt) {
        if (gunSight) {
          this.sightOrigin.copy(rendering.camera.position);
          rendering.camera.getWorldDirection(this.sightLine);
        } else rendering.aimRay(player, this.sightOrigin, this.sightLine);
        const distance = combat.sightDistance(arena, this.sightOrigin, this.sightLine, gunSight ? 3000 : 2500, gunSight ? vehicle?.collider.handle : undefined);
        const reading = distance === null ? '— m' : `${Math.round(distance)} m`;
        scopeRange.textContent = gunSight
          ? `${vehicle!.selectedGun ? 'M2-QCB · ' + vehicle!.crew[1].ammo + '/50' : 'XM913'} · ${vehicle!.scopePower}× · ${reading}` : reading;
        this.scopeRangeAt = now + 80;
      }
    }

    const repair = repairTarget();
    repairHud.hidden = !visible || !repair;
    if (repair) repairHud.textContent = `${vehicleLabels[repair.kind]} · ${Math.ceil(repair.hp)} / ${repair.maxHp} HP`;
    lifeHud.hidden = !visible || (!respawnAt && !canChangeLoadout());
    if (!lifeHud.hidden) {
      const key = bindingLabel(settings.bindings.loadout);
      lifeHud.textContent = respawnAt === Infinity ? '阵亡 · 旁观至本局结束' : respawnAt ? `阵亡 · ${now < respawnAt ? `${Math.ceil((respawnAt - now) / 1000)} 秒后重生` : '正在准备重生点'} · ${key} 换装`
        : `${key} 换装`;
    }
    reticle.hidden = !active || Boolean(respawnAt) || Boolean(fleet.occupied) || !combat.armed
      || combat.rifle.id === 'm67' || !player.canFire || (player.atEyeView && player.aiming && combat.rifle.id !== 'repair')
      || scopeOpacity > 0.65;
    coverHud.hidden = !active || Boolean(respawnAt) || (!player.cover.attached && player.stance === 'standing');
    const stance = { standing: '', kneeling: '跪姿', prone: '卧姿', seated: '坐姿' }[player.stance];
    const cover = player.cover.attached && player.canAim ? '掩体内瞄准'
      : player.cover.attached ? '掩体内 · 长按方向键离开 · 空格立即退出' : '';
    coverHud.textContent = [stance, cover].filter(Boolean).join(' · ');
    healthCells.forEach((cell, i) => { cell.value = combat.health.hp - i * bandage.hp; });
    shieldHud.value = combat.health.shield;
    const mode = combat.rifle.automatic ? '全自动' : combat.rifle.id === 'rpg7' ? '单发' : '半自动';
    weaponHud.textContent = combat.armed ? combat.rifle.spec.label : '唢呐';
    modeHud.textContent = !combat.armed ? '' : combat.rifle.id === 'bandage'
      ? kit.use ? `包扎中 · ${Math.ceil(Math.max(0, kit.use.ends - combat.time))} 秒`
        : kit.count ? `${kit.count} / ${bandage.capacity}` : `补充中 · ${Math.ceil(kit.rechargeIn(combat.time))} 秒`
      : combat.rifle.id === 'grapple' ? grapple.climbing ? 'W / S 升降 · A / D 横移' : grapple.ready ? '靠近墙根抬头投掷' : '已使用 · 换装补充'
      : combat.grenadeArmed ? '引信启动'
      : combat.explosiveCooldown > 0 ? `冷却 · ${Math.ceil(combat.explosiveCooldown)} 秒`
        : combat.rifle.id === 'm67' ? '投掷' : combat.rifle.id === 'repair' ? '维修' : mode;
    magazineHud.hidden = !visible || Boolean(vehicle) || isUtility(combat.rifle.id) || !checkingMagazine;
    if (!magazineHud.hidden) magazineHud.textContent = magazineDescription(combat.rifle.ammo, combat.rifle.spec.capacity);
    reloadHud.textContent = !combat.armed || combat.rifle.reloadAt === null ? '' : '换弹中';
    hitHud.hidden = !active || combat.time >= combat.hitUntil;
    hitHud.classList.toggle('headshot', combat.hit === 'head');
    damageHud.hidden = !active || combat.time >= combat.damageUntil;
  }
}
