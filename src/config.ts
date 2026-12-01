export const room = { length: 4000, width: 4000 } as const;
export const mapNames = { cqb: '沙城CQB', random: '据点攻陷', push: '沿街推进', cityplan: '河畔飞机测试', elimination: '城区清剿', encounter: '遭遇战' } as const;
export const townBattlePrefix = 'town:';
export const townBattleSize = { city: 500, map: 2500 } as const;
export const townApproachSpacing = 108;
export const townApproachLanes = [-2, -1, 0, 1, 2].map(lane => lane * townApproachSpacing);
export type MapId = keyof typeof mapNames;
export const plannedCityPrefix = 'plan:';
export const fixedRegionSeed = 'fixed-region';
export const shadowSizes = { off: 0, low: 1024, high: 2048 } as const;
export const antialiasModes = ['off', 'fxaa', 'msaa2', 'msaa4', 'temporal'] as const;
export const characterLodDistances = [100, 150, 200, 300] as const;

export const controls = {
  walk: 1.31, jog: 2.65, sprint: 6.7, aim: 1.12,
  radius: 0.27, capsuleHalfHeight: 0.58,
  mouseRadians: 0.0022, fixedStep: 1 / 60,
};

export const view = {
  follow: { distance: 4.4, shoulder: 0.67, height: 1.75, fov: 64 },
  aim: { distance: 1.5, shoulder: 0.55, height: 1.62, fov: 48 },
  transition: 0.43, collisionRadius: 0.15, minPitch: -1, firstPersonMinPitch: -1.44, maxPitch: 0.95,
  far: 4400,
};

export const presets = {
  low: { scale: 0.67, lod: [18, 42] },
  medium: { scale: 0.85, lod: [35, 80] },
  high: { scale: 1, lod: [60, 135] },
} as const;

export const renderScales = [0.50, 0.67, 0.75, 0.85, 1] as const;
export const textureFilters = [1, 2, 4, 8, 16] as const;

export const weapon = {
  damage: 20, headMultiplier: 3, rpm: 600, capacity: 30, reloadTime: 2.5,
  recoilPerShot: 0.006, recoilRecovery: 8,
  spreadPerShot: 0.0014, maxSpread: 0.012, spreadRecovery: 7,
  baseSpread: 0.0008, horizontalSpreadRatio: 0.45,
  projectileSpeed: 715,
  range: 600,
  trailLength: 9,
};

export const weaponOrder = ['gsh18', 'akm', 'm4a1', 'rpg7', 'mk17', 'm250', 'm67', 'repair', 'bandage', 'grapple', 'designator'] as const;
export type WeaponId = (typeof weaponOrder)[number];
export const opticWeapons = ['akm', 'm4a1', 'mk17', 'm250'] as const;
export const slotWeapons: readonly (readonly WeaponId[])[] = [opticWeapons, ['gsh18'], ['rpg7', 'm67', 'bandage'], ['m67', 'bandage'], ['repair', 'grapple', 'designator']];
export type Loadout = [WeaponId | null, WeaponId | null, WeaponId | null, WeaponId | null, WeaponId | null];
export function battlefieldLoadout(map: MapId, loadout: Loadout): Loadout {
  if (map !== 'encounter') return loadout;
  return loadout.map(id => id === 'designator' ? null : id) as Loadout;
}
export const defaultLoadout: Loadout = ['akm', 'gsh18', 'rpg7', null, 'repair'];
export const repairTool = { range: 4, hpPerSecond: 50 };
export const bandage = { capacity: 3, duration: 5, interval: 60, range: 3, hp: 100 } as const;
export const isUtility = (id: WeaponId) => id === 'repair' || id === 'bandage' || id === 'grapple' || id === 'designator';
export const optics = {
  iron: { label: '机械瞄具', magnification: 1 },
  dot: { label: '1× 红点', magnification: 1 },
  holo: { label: '1× 全息镜', magnification: 1 },
  scope2: { label: '2× 瞄准镜', magnification: 2 },
  scope4: { label: '4× 瞄准镜', magnification: 4 },
  scope8: { label: '8× 瞄准镜', magnification: 8 },
} as const;
export type Optic = keyof typeof optics;
export const defaultOptics = {
  gsh18: 'iron', akm: 'iron', m4a1: 'iron', rpg7: 'iron', mk17: 'scope8', m250: 'iron', m67: 'iron', repair: 'iron', bandage: 'iron', grapple: 'iron', designator: 'iron',
} satisfies Record<WeaponId, Optic>;
export function compatibleOptics(id: WeaponId): readonly Optic[] {
  if ((opticWeapons as readonly WeaponId[]).includes(id)) return ['iron', 'dot', 'holo', 'scope2', 'scope4', 'scope8'];
  if (id === 'gsh18' || id === 'rpg7') return ['iron', 'dot', 'holo', 'scope2'];
  return ['iron'];
}
export const lowerRail = { none: '无', bipod: '两脚架', grip: '垂直握把' } as const;
export type LowerRail = keyof typeof lowerRail;
export type Attachments = { lower: LowerRail; laser: boolean; flashlight?: boolean };
export const canAttachLaser = (id: WeaponId) => id === 'gsh18' || (opticWeapons as readonly WeaponId[]).includes(id);
export const hasLowerRail = (id: WeaponId) => (opticWeapons as readonly WeaponId[]).includes(id);
export const weapons = {
  gsh18: { ...weapon, label: 'GSh-18', capacity: 18, rpm: 400, reloadTime: 1.65, selectable: false },
  akm: { ...weapon, label: 'AKM', damage: 30, selectable: true },
  m4a1: { ...weapon, label: 'M4A1', rpm: 800, recoilPerShot: weapon.recoilPerShot / 2, selectable: true },
  rpg7: { ...weapon, label: 'RPG-7', damage: 200, capacity: 1, rpm: 60, reloadTime: 3.2,
    projectileSpeed: 90, trailLength: 4, selectable: false },
  mk17: { ...weapon, label: 'MK17', damage: 50, capacity: 20, rpm: 600,
    recoilPerShot: weapon.recoilPerShot * 2, selectable: true },
  m250: { ...weapon, label: 'M250', damage: 30, capacity: 200, rpm: 750, reloadTime: 5, selectable: true },
  m67: { ...weapon, label: 'M67', damage: 120, capacity: 1, selectable: false },
  repair: { ...weapon, label: '维修喷枪', damage: 0, capacity: 1, range: repairTool.range, selectable: false },
  bandage: { ...weapon, label: '绷带', damage: 0, capacity: bandage.capacity, range: bandage.range, selectable: false },
  grapple: { ...weapon, label: '攀爬钩爪', damage: 0, capacity: 1, selectable: false },
  designator: { ...weapon, label: '激光指示器', damage: 0, capacity: 1, range: 1200, selectable: false },
};
export const recoilDelay = 0.16;
export const recoilOnset = 0.028;
// Arena tuning for the virtual throwable.
export const grenade = { fuse: 5, radius: 10, damage: 120, gravity: 14, throwSpeed: 22, botReach: 30 };
export const vehicleWeapons = {
  xm913: { ...weapon, label: 'XM913', range: 3000, damage: 200, rpm: 200, projectileSpeed: 1020, trailLength: 10 },
  m2qcb: { ...weapon, label: 'M2-QCB', range: 1800, damage: 100, rpm: 450, projectileSpeed: 902, trailLength: 7, capacity: 50, headMultiplier: 1 },
} as const;
export type VehicleWeapon = keyof typeof vehicleWeapons;
export type BattleWeapon = WeaponId | VehicleWeapon;
export const battleWeapons = { ...weapons, ...vehicleWeapons };
export const xm913Drop = (distance: number) => 5 * (distance / 1020) ** 2;
export const rocketBlastRadius = 10;
export const rocketDrop = (distance: number) => .5 * distance ** 2 / 2500;

export const coverMotion = {
  reach: 0.95, gap: 0.07, speed: 2.25, edgeReach: 0.48,
  cameraHeightDrop: 0.36, vaultTime: 0.78, exitHold: 0.24, peekSpeed: 2.1, attachSpeed: 3.2, landingReach: 1.25,
};

export type Stance = 'standing' | 'kneeling' | 'prone' | 'seated';
export const stanceRecoil = { standing: 1, kneeling: .75, prone: .3, seated: .75 } satisfies Record<Stance, number>;
export const standingShoulderHeight = 1.39;
export const sprintActions = { distance: 4, slideTime: 0.56, diveTime: 0.48, diveHeight: 0.28 };
export const gaitStep = { walk: 0.70, jog: 0.98, kneel: 0.48, prone: 0.40, sprint: 1.72 };
export const movementPace = { standing: 1.5, kneeling: 2.5, prone: 2.5, seated: 2.5 } as const;
export const stanceMotion = {
  standing: { speed: 1, aimHeight: 1.12 },
  kneeling: { speed: 0.53, aimHeight: 0.88 },
  prone: { speed: 0.30, aimHeight: 0.29 },
  seated: { speed: 0.53, aimHeight: 0.57 },
} as const;


export const vitality = { hp: 300, shield: 300, shieldDelay: 1, shieldRate: 15, targetHp: 100 };
