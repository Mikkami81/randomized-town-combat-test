import { antialiasModes, canAttachLaser, characterLodDistances, compatibleOptics, defaultLoadout, defaultOptics,
  hasLowerRail, presets, renderScales, slotWeapons, textureFilters, weaponOrder, type Attachments, type Loadout,
  type Optic, type WeaponId } from './config';
import { skins, type SkinId } from './skins';
import { restoreBindings, type Bindings } from './bindings';

export type Preset = keyof typeof presets;
type Scale = (typeof renderScales)[number];
export type TextureFilter = (typeof textureFilters)[number];
export type AntialiasMode = (typeof antialiasModes)[number];
export type ShadowQuality = 'off' | 'low' | 'high';

export interface Settings {
  horizontal: number;
  vertical: number;
  flightSensitivity: number;
  flightInstructor: number;
  aim: number;
  scopeAim: number;
  scopeAim1: number;
  scopeAim2: number;
  scopeAim4: number;
  volume: number;
  showFps: boolean;
  tacticalEdgeScroll?: boolean;
  invert: boolean;
  preset: Preset;
  scale: Scale;
  renderer: 'legacy' | 'modern';
  power: WebGLPowerPreference;
  lod: boolean;
  characterLodDistance: (typeof characterLodDistances)[number];
  lightingDistance: number;
  sharpen: boolean;
  ambientOcclusion: boolean;
  bloom: boolean;
  antialias: AntialiasMode;
  shadows: ShadowQuality;
  anisotropy: TextureFilter;
  skin: SkinId;
  optics: Record<WeaponId, Optic>;
  attachments: Partial<Record<WeaponId, Attachments>>;
  loadout: Loadout;
  bindings: Bindings;
}

const key = 'cover-lab.settings.v1';
const powers = ['default', 'high-performance', 'low-power'] as const;
const defaults: Settings = {
  horizontal: 1, vertical: 1, flightSensitivity: 1, flightInstructor: 1,
  aim: 0.65, scopeAim: 0.30, scopeAim1: .65, scopeAim2: .60, scopeAim4: .42,
  volume: 1, showFps: false, invert: false,
  renderer: 'legacy', preset: 'medium', scale: presets.medium.scale, power: 'high-performance', lod: true,
  characterLodDistance: 100, sharpen: false, ambientOcclusion: false, bloom: false, antialias: 'msaa4', shadows: 'off', anisotropy: 8, skin: 'original',
  lightingDistance: 200,
  bindings: restoreBindings(null),
  optics: defaultOptics,
  attachments: {},
  loadout: defaultLoadout,
};

function range(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}


export function loadSettings(): Settings {
  try {
    const saved: Partial<Settings> & { fxaa?: boolean } = JSON.parse(localStorage.getItem(key) ?? '{}') ?? {};
    const preset = saved.preset === 'low' || saved.preset === 'high' ? saved.preset : 'medium';
    const selectedOptics: Settings['optics'] = { ...defaultOptics };
    const attachments: Settings['attachments'] = {};
    for (const id of weaponOrder) {
      const selection = saved.optics?.[id];
      if (selection && compatibleOptics(id).includes(selection)) selectedOptics[id] = selection;
      const kit = saved.attachments?.[id];
      if (kit) attachments[id] = {
        lower: hasLowerRail(id) && (kit.lower === 'bipod' || kit.lower === 'grip') ? kit.lower : 'none',
        laser: canAttachLaser(id) && kit.laser === true,
        flashlight: canAttachLaser(id) && kit.flashlight === true,
      };
    }
    const scope8 = range(saved.scopeAim, .05, 1.5, defaults.scopeAim);
    const loadout: Loadout = [...defaultLoadout];
    for (const [index, options] of slotWeapons.entries()) {
      const selection = saved.loadout?.[index];
      if (selection === null || selection && options.includes(selection)) loadout[index] = selection;
    }
    return {
      horizontal: range(saved.horizontal, 0.1, 3, defaults.horizontal),
      vertical: range(saved.vertical, 0.1, 3, defaults.vertical),
      flightSensitivity: range(saved.flightSensitivity, .25, 2, defaults.flightSensitivity),
      flightInstructor: range(saved.flightInstructor, .5, 1.5, defaults.flightInstructor),
      aim: range(saved.aim, 0.1, 1.5, defaults.aim),
      scopeAim: scope8,
      scopeAim1: range(saved.scopeAim1, .05, 1.5, range(saved.aim, .1, 1.5, defaults.aim)),
      scopeAim2: range(saved.scopeAim2, .05, 1.5, Math.min(1.5, Math.round(scope8 * 200) / 100)),
      scopeAim4: range(saved.scopeAim4, .05, 1.5, Math.min(1.5, Math.round(scope8 * Math.SQRT2 * 100) / 100)),
      volume: range(saved.volume, 0, 1, defaults.volume),
      showFps: saved.showFps === true,
      tacticalEdgeScroll: saved.tacticalEdgeScroll === true,
      invert: saved.invert === true,
      preset,
      scale: saved.scale !== undefined && renderScales.includes(saved.scale) ? saved.scale : presets[preset].scale,
      renderer: saved.renderer === 'modern' ? 'modern' : 'legacy',
      power: saved.power && powers.includes(saved.power) ? saved.power : defaults.power,
      lod: saved.lod !== false,
      characterLodDistance: characterLodDistances.find(value => value === saved.characterLodDistance)
        ?? defaults.characterLodDistance,
      lightingDistance: range(saved.lightingDistance, 25, 250, defaults.lightingDistance),
      sharpen: saved.sharpen === true,
      ambientOcclusion: saved.ambientOcclusion === true,
      bloom: saved.bloom === true,
      antialias: antialiasModes.find(mode => mode === saved.antialias)
        ?? (saved.fxaa === true ? 'fxaa' : defaults.antialias),
      shadows: saved.shadows === 'low' || saved.shadows === 'high' ? saved.shadows : defaults.shadows,
      anisotropy: textureFilters.find(value => value === saved.anisotropy) ?? defaults.anisotropy,
      skin: skins.find(option => option.id === saved.skin)?.id ?? defaults.skin,
      optics: selectedOptics,
      attachments,
      loadout,
      bindings: restoreBindings(saved.bindings),
    };
  } catch {
    return { ...defaults, optics: { ...defaultOptics }, attachments: {}, loadout: [...defaultLoadout], bindings: restoreBindings(null) };
  }
}

export function saveSettings(settings: Settings): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}
