import './style.css';
import type { Rendering } from './rendering';
import { actionLabels, bindableKey, bindingLabel, defaultBindings, inputCode, type Action } from './bindings';
import { antialiasModes, characterLodDistances, mapNames, optics, compatibleOptics, canAttachLaser, hasLowerRail, presets,
  renderScales, slotWeapons, textureFilters, weapons, type MapId, type Optic, type WeaponId } from './config';
import { loadSettings, saveSettings, type Preset, type Settings } from './settings';
import { skinAtlas, skins, type SkinId } from './skins';
import { Match, type MatchMode } from './multiplayer';
import { citySeedPlaceholder, resolveMapSeed } from './map-seed';

let canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const status = document.querySelector<HTMLElement>('#status')!;
const enter = document.querySelector<HTMLButtonElement>('#enter')!;
const game = document.querySelector<HTMLElement>('#game')!;
const fullscreen = document.querySelector<HTMLButtonElement>('#fullscreen')!;
const form = document.querySelector<HTMLFormElement>('#settings')!;
const gpu = document.querySelector<HTMLElement>('#gpu')!;

function releasePointer() {
  if (document.pointerLockElement === canvas) document.exitPointerLock();
}

window.addEventListener('pagehide', releasePointer);
import.meta.hot?.on('vite:beforeFullReload', releasePointer);

const mouseSettings = ['horizontal', 'vertical', 'aim', 'scopeAim1', 'scopeAim2', 'scopeAim4', 'scopeAim',
  'flightSensitivity', 'flightInstructor'] as const;

function bindControlMenu(settings: Settings) {
  const menu = document.querySelector<HTMLElement>('#bindings-menu')!;
  const options = document.querySelector<HTMLElement>('#binding-options')!;
  const feedback = document.querySelector<HTMLElement>('#binding-status')!;
  const actions = Object.keys(actionLabels) as Action[];
  const buttons = actions.map(action => {
    const row = document.createElement('label');
    const button = document.createElement('button');
    button.type = 'button';
    button.onclick = () => {
      pending = action;
      feedback.textContent = `为「${actionLabels[action]}」按下新按键，Esc 取消。`;
      refresh();
    };
    row.append(actionLabels[action], button);
    options.append(row);
    return button;
  });
  const fixedBindings = [
    ['瞄准', '鼠标右键'], ['射击', '鼠标左键'], ['切换武器槽位', '1–4 / 鼠标滚轮'],
    ['小地图', 'M'], ['上下车', 'F'], ['对战状态（按住）', 'Tab'], ['暂停', 'Esc'],
    ['BOT 路线与目标', 'F2'], ['打开 / 关闭班组菜单', 'H'],
    ['BOT 绘制对比（性能面板中）', 'F8'], ['录制 / 导出渲染日志（性能面板中）', 'F9'],
    ['标记 / 再次导出日志（性能面板中）', 'F10'],
    ['添加友军班组（班组菜单）', '1'], ['添加敌军班组（班组菜单）', '2'],
    ['双方各加五班（班组菜单）', '3'], ['清除 BOT（班组菜单）', '4'],
    ['重置对局（性能统计打开时）', 'Enter'],
  ];
  const vault = document.createElement('kbd');
  for (const [name, key] of [...fixedBindings, ['翻越 / 翻窗', '']]) {
    const row = document.createElement('label');
    const keyLabel = key ? document.createElement('kbd') : vault;
    keyLabel.textContent = key;
    row.append(name, keyLabel);
    options.append(row);
  }
  let pending: Action | undefined;
  function refresh() {
    for (const [index, action] of actions.entries()) {
      buttons[index].textContent = pending === action ? '等待输入…' : bindingLabel(settings.bindings[action]);
    }
    vault.textContent = `${bindingLabel(settings.bindings.forward)} + ${bindingLabel(settings.bindings.cover)}`;
  }
  function assign(code: string) {
    if (!pending) return;
    const other = actions.find(action => action !== pending && settings.bindings[action] === code);
    if (other) {
      feedback.textContent = `${bindingLabel(code)} 已用于「${actionLabels[other]}」。请换一个键。`;
      return;
    }
    settings.bindings[pending] = code;
    pending = undefined;
    feedback.textContent = saveSettings(settings) ? '键位已保存。' : '键位已应用，本次未能保存。';
    refresh();
  }
  document.querySelector<HTMLButtonElement>('#bindings-reset')!.onclick = () => {
    settings.bindings = { ...defaultBindings };
    pending = undefined;
    feedback.textContent = saveSettings(settings) ? '已恢复默认。' : '已恢复默认，本次未能保存。';
    refresh();
  };
  window.addEventListener('keydown', event => {
    if (menu.hidden || menu.closest('[hidden]') || !pending || event.repeat || event.code === 'Tab') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.code === 'Escape') {
      pending = undefined;
      feedback.textContent = '已取消改键。';
      refresh();
    } else if (!event.altKey && !event.metaKey && bindableKey(inputCode(event.code))) {
      assign(inputCode(event.code));
    }
  }, { capture: true });
  menu.addEventListener('mousedown', event => {
    if (pending !== 'view' || event.button !== 1) return;
    event.preventDefault();
    assign('MouseMiddle');
  });
  menu.addEventListener('auxclick', event => { if (event.button === 1) event.preventDefault(); });
  refresh();
  return () => { pending = undefined; refresh(); };
}

function bindSettings(settings: Settings, getRendering: () => Rendering | undefined) {
  const field = <T extends HTMLInputElement | HTMLSelectElement>(name: keyof Settings) =>
    form.elements.namedItem(name) as T;

  function persist() {
    if (saveSettings(settings)) return true;
    status.textContent = '浏览器未能保存设置，本次调整仍可使用。';
    return false;
  }

  const volume = field<HTMLInputElement>('volume');
  const volumeValue = document.querySelector<HTMLOutputElement>('#volume-value')!;
  volume.value = String(settings.volume);
  volumeValue.value = `${Math.round(settings.volume * 100)}%`;
  volume.addEventListener('input', () => {
    settings.volume = volume.valueAsNumber;
    volumeValue.value = `${Math.round(settings.volume * 100)}%`;
    persist();
  });

  for (const key of mouseSettings) {
    const input = field<HTMLInputElement>(key);
    const output = document.querySelector<HTMLOutputElement>(`#${key}-value`)!;
    input.value = String(settings[key]);
    output.value = settings[key].toFixed(2);
    input.addEventListener('input', () => {
      settings[key] = input.valueAsNumber;
      output.value = settings[key].toFixed(2);
      persist();
    });
  }

  const invert = field<HTMLInputElement>('invert');
  invert.checked = settings.invert;
  invert.addEventListener('change', () => {
    settings.invert = invert.checked;
    persist();
  });
  const tacticalEdgeScroll = field<HTMLInputElement>('tacticalEdgeScroll');
  tacticalEdgeScroll.checked = Boolean(settings.tacticalEdgeScroll);
  tacticalEdgeScroll.addEventListener('change', () => {
    settings.tacticalEdgeScroll = tacticalEdgeScroll.checked;
    persist();
  });

  const scale = field<HTMLSelectElement>('scale');
  scale.value = settings.scale.toFixed(2);
  scale.addEventListener('change', () => {
    const requested = renderScales.find(value => value === Number(scale.value));
    if (requested === undefined) return;
    settings.scale = requested;
    getRendering()?.resize();
    persist();
  });

  const preset = field<HTMLSelectElement>('preset');
  preset.value = settings.preset;
  preset.addEventListener('change', () => {
    settings.preset = preset.value as Preset;
    settings.scale = presets[settings.preset].scale;
    scale.value = settings.scale.toFixed(2);
    getRendering()?.applyQuality();
    persist();
  });

  const lod = field<HTMLInputElement>('lod');
  const lodDistance = field<HTMLSelectElement>('characterLodDistance');
  lod.checked = settings.lod;
  lodDistance.disabled = !settings.lod;
  lodDistance.value = String(settings.characterLodDistance);
  lod.addEventListener('change', () => {
    settings.lod = lod.checked;
    lodDistance.disabled = !settings.lod;
    persist();
  });
  lodDistance.addEventListener('change', () => {
    const distance = characterLodDistances.find(value => value === Number(lodDistance.value));
    if (distance === undefined) return;
    settings.characterLodDistance = distance;
    persist();
  });
  const sharpen = field<HTMLInputElement>('sharpen');
  const lightingDistance = field<HTMLSelectElement>('lightingDistance');
  lightingDistance.value = String(settings.lightingDistance);
  lightingDistance.addEventListener('change', () => {
    settings.lightingDistance = Math.max(25, Math.min(250, Number(lightingDistance.value)));
    persist();
  });
  sharpen.checked = settings.sharpen;
  sharpen.addEventListener('change', () => {
    settings.sharpen = sharpen.checked;
    getRendering()?.applyAntialiasing();
    persist();
  });

  const backend = field<HTMLSelectElement>('renderer');
  backend.value = settings.renderer;
  backend.addEventListener('change', () => {
    const previous = settings.renderer;
    settings.renderer = backend.value === 'modern' ? 'modern' : 'legacy';
    if (persist()) location.reload();
    else backend.value = settings.renderer = previous;
  });

  const power = field<HTMLSelectElement>('power');
  power.value = settings.power;
  power.addEventListener('change', () => {
    const previous = settings.power;
    settings.power = power.value as WebGLPowerPreference;
    if (persist()) location.reload();
    else {
      settings.power = previous;
      power.value = previous;
    }
  });

  const antialias = field<HTMLSelectElement>('antialias');
  const antialiasStatus = document.querySelector<HTMLElement>('#antialias-status')!;
  antialias.value = settings.antialias;
  antialias.addEventListener('change', () => {
    const mode = antialiasModes.find(value => value === antialias.value);
    if (!mode || getRendering()?.supportsAntialias(mode) === false) return;
    settings.antialias = mode;
    getRendering()?.applyAntialiasing();
    const rendering = getRendering();
    if (rendering) antialiasStatus.textContent = rendering.temporalStatus;
    persist();
  });

  const ambientOcclusion = field<HTMLSelectElement>('ambientOcclusion');
  const bloom = field<HTMLInputElement>('bloom');
  ambientOcclusion.value = settings.ambientOcclusion ? 'low' : 'off';
  bloom.checked = settings.bloom;
  ambientOcclusion.addEventListener('change', () => {
    settings.ambientOcclusion = ambientOcclusion.value === 'low';
    getRendering()?.applyAntialiasing();
    persist();
  });
  bloom.addEventListener('change', () => {
    settings.bloom = bloom.checked;
    getRendering()?.applyAntialiasing();
    persist();
  });

  const shadows = field<HTMLSelectElement>('shadows');
  shadows.value = settings.shadows;
  shadows.addEventListener('change', () => {
    const quality = shadows.value;
    settings.shadows = quality === 'low' || quality === 'high' ? quality : 'off';
    getRendering()?.applyShadows();
    persist();
  });

  const anisotropy = field<HTMLSelectElement>('anisotropy');
  anisotropy.value = String(settings.anisotropy);
  anisotropy.addEventListener('change', () => {
    const requested = textureFilters.find(value => value === Number(anisotropy.value));
    if (requested === undefined) return;
    settings.anisotropy = requested;
    getRendering()?.applyTextureFiltering();
    persist();
  });

  return (rendering: Rendering) => {
    for (const option of Array.from(antialias.options)) {
      const mode = antialiasModes.find(value => value === option.value);
      if (mode) option.disabled = !rendering.supportsAntialias(mode);
    }
    const supportsEffects = rendering.backend === 'webgpu';
    ambientOcclusion.disabled = bloom.disabled = !supportsEffects;
    ambientOcclusion.value = supportsEffects && settings.ambientOcclusion ? 'low' : 'off';
    bloom.checked = supportsEffects && settings.bloom;
    antialias.value = rendering.activeAntialias;
    antialiasStatus.textContent = rendering.temporalStatus;
    for (const option of Array.from(anisotropy.options)) {
      option.disabled = Number(option.value) > rendering.maxAnisotropy;
    }
    anisotropy.value = String(rendering.activeAnisotropy);
    anisotropy.disabled = rendering.maxAnisotropy === 1;
  };
}


const overlay = document.querySelector<HTMLElement>('#overlay')!;
const pages = Array.from(overlay.querySelectorAll<HTMLElement>(':scope > .panel'));
const mapOptions = document.querySelector<HTMLElement>('#map-options')!;
const mapStatus = document.querySelector<HTMLElement>('#map-status')!;
const seedRow = document.querySelector<HTMLElement>('#map-seed-row')!;
const seedInput = document.querySelector<HTMLInputElement>('#map-seed')!;
const loadingProgress = document.querySelector<HTMLProgressElement>('#loading-progress')!;
const loadingStage = document.querySelector<HTMLElement>('#loading-stage')!;
const preview = document.querySelector<HTMLElement>('#loadout-preview')!;
const loadoutSlots = document.querySelector<HTMLElement>('#weapon-slots')!;
const loadoutSkin = document.querySelector<HTMLSelectElement>('#loadout-skin')!;
function previewCallout(name: string) {
  const label = document.querySelector<HTMLLabelElement>('#' + name + '-callout')!;
  const line = document.querySelector<SVGGElement>('#' + name + '-line')!;
  return { label, select: label.querySelector('select')!, line, path: line.querySelector('polyline')!,
    origin: line.querySelector('circle')! };
}
const optic = previewCallout('optic');
const opticControl = optic.select;
const upperRail = previewCallout('upper-rail');
const lowerRail = previewCallout('lower-rail');
const join = document.querySelector<HTMLButtonElement>('#join-game')!;
const loadoutStatus = document.querySelector<HTMLElement>('#loadout-status')!;
const loadMap = document.querySelector<HTMLButtonElement>('#load-map')!;
const settings = loadSettings();
let battlefield: Awaited<ReturnType<typeof import('./battlefield').prepareBattlefield>> | undefined;
let windowDpi: number | undefined;
let selectedMap: MapId | undefined;
let activeMap: MapId | undefined;
let previewSlot = 0;
let previewFrame = 0;
let skinRequest = 0;
let joined = false;
let changingLoadout = false;
const gaze = { yaw: 0, pitch: 0 };
const updateGraphicsOptions = bindSettings(settings, () => battlefield?.rendering);
const cancelRebind = bindControlMenu(settings);

function showPage(page: string) {
  if (page !== 'settings-menu') cancelRebind();
  overlay.dataset.page = page;
  for (const panel of pages) panel.hidden = panel.id !== page;
}

function button(id: string) { return document.querySelector<HTMLButtonElement>(`#${id}`)!; }

const playerName = document.querySelector<HTMLInputElement>('#player-name')!;
const matchCode = document.querySelector<HTMLInputElement>('#match-code')!;
const matchStatus = document.querySelector<HTMLElement>('#match-status')!;
const pauseMatch = document.querySelector<HTMLElement>('#pause-match')!;
const matchPlay = button('match-play');
const matchMap = document.querySelector<HTMLSelectElement>('#match-map')!;
const matchSeed = document.querySelector<HTMLInputElement>('#match-seed')!;
const matchPassword = document.querySelector<HTMLInputElement>('#match-password')!;
const matchTurn = document.querySelector<HTMLInputElement>('#match-turn')!;
const matchLogs = ['#match-log', '#pause-match-log', '#loading-match-log'].map(id => document.querySelector<HTMLElement>(id)!);
const matchLines: string[] = [];
let matchMode: MatchMode = 'p2p';
let match: Match | undefined;
let startingMatch = false;

playerName.value = localStorage.getItem('cover-lab-player-name') ?? '';
function updateName() {
  const name = playerName.value.trim();
  localStorage.setItem('cover-lab-player-name', name);
  button('single-game').disabled = button('multiplayer').disabled = !name;
}
playerName.oninput = updateName;
updateName();

function updateMatchMenu() {
  button('match-host').disabled = button('match-join').disabled = Boolean(match);
  button('match-p2p').disabled = button('match-relay').disabled = Boolean(match);
  button('match-p2p').setAttribute('aria-pressed', String(matchMode === 'p2p'));
  button('match-relay').setAttribute('aria-pressed', String(matchMode === 'relay'));
  document.querySelector<HTMLElement>('#match-password-row')!.hidden = matchMode !== 'relay';
  document.querySelector<HTMLElement>('#match-turn-row')!.hidden = matchMode !== 'p2p';
  document.querySelector<HTMLElement>('#match-seed-row')!.hidden = matchMap.value === 'cqb';
  matchSeed.placeholder = matchMap.value === 'push' ? '留空加载固定 64 × 64 公里区域' : '留空生成河畔城区 · plan:种子 复现河畔布局';
  matchMap.disabled = matchSeed.disabled = matchPassword.disabled = matchTurn.disabled = Boolean(match);
  matchCode.readOnly = Boolean(match);
  matchPlay.hidden = !match?.self;
  for (const log of matchLogs.slice(1)) log.hidden = !match;
}

function reportMatch(message: string) {
  matchLines.push(`[${new Date().toLocaleTimeString('ja-JP')}] ${message}`);
  if (matchLines.length > 60) matchLines.shift();
  for (const log of matchLogs) {
    log.textContent = matchLines.join('\n');
    log.scrollTop = log.scrollHeight;
  }
}

for (const [id, name] of Object.entries(mapNames)) if (id === 'cqb' || id === 'random' || id === 'push')
  matchMap.add(new Option(name, id));
matchMap.onchange = updateMatchMenu;
button('match-p2p').onclick = () => { matchMode = 'p2p'; matchPassword.value = ''; updateMatchMenu(); };
button('match-relay').onclick = () => { matchMode = 'relay'; updateMatchMenu(); matchPassword.focus(); };
updateMatchMenu();

function leaveMatch() {
  match?.close();
  match = undefined;
  pauseMatch.hidden = true;
  updateMatchMenu();
}

async function openMatch(host: boolean) {
  const name = playerName.value.trim();
  if (!name || match) return;
  const code = matchCode.value.trim().toUpperCase();
  if (!host && !/^[A-HJ-NP-Z2-9]{8}$/.test(code)) {
    matchStatus.textContent = '请输入有效的 8 位匹配码。';
    matchCode.focus();
    return;
  }
  if (!window.isSecureContext || (matchMode === 'p2p' && !window.RTCPeerConnection)) {
    matchStatus.textContent = '多人游戏需要支持 WebRTC 的浏览器和 HTTPS。';
    return;
  }
  const password = matchMode === 'relay' ? matchPassword.value.trim() : '';
  if (matchMode === 'relay' && !password) {
    matchStatus.textContent = '请输入站点中转密码。';
    matchPassword.focus();
    return;
  }
  const map = matchMap.value as MapId;
  const world = { map, seed: host ? resolveMapSeed(map, matchSeed.value, true) : '' };
  matchLines.length = 0;
  let ready = false;
  const session = new Match(host, matchMode, matchTurn.checked, (message, ended) => {
    if (session !== match) return;
    reportMatch(message);
    if (ended && ready) {
      if (startingMatch) return;
      returnToMain();
      showPage('multiplayer-menu');
    }
    matchStatus.textContent = message;
    if (!ended) pauseMatch.textContent = `${session.code} · ${message}`;
  }, message => { if (session === match) reportMatch(message); });
  match = session;
  updateMatchMenu();
  matchStatus.textContent = host ? '正在创建房间…' : '正在连接主机…';
  try {
    await session.open(name, code, world, password);
    if (match !== session) return;
    ready = true;
    matchPassword.value = '';
    matchCode.value = session.code;
    matchMap.value = session.world.map;
    matchSeed.value = session.world.seed;
    if (host) { matchCode.focus(); matchCode.select(); }
    const worldLabel = `${mapNames[session.world.map]}${session.world.seed ? ` · 种子 ${session.world.seed}` : ''}`;
    matchStatus.textContent = `${host ? '房间已创建，复制匹配码邀请朋友。' : '已加入房间。'} ${worldLabel}`;
    pauseMatch.textContent = `匹配码 ${session.code} · ${host ? '主机' : '访客'} · ${session.mode === 'relay' ? '站点中转' : 'P2P'}`;
    reportMatch(`房间地图已确认 · ${worldLabel}`);
    pauseMatch.hidden = false;
  } catch (error) {
    if (match !== session) return;
    leaveMatch();
    matchStatus.textContent = (error as Error).message;
    reportMatch(`连接失败 · ${(error as Error).message}`);
  }
  updateMatchMenu();
}

button('match-host').onclick = () => void openMatch(true);
document.querySelector<HTMLFormElement>('#match-form')!.onsubmit = event => {
  event.preventDefault();
  void openMatch(false);
};
button('multiplayer').onclick = () => {
  matchStatus.textContent = '';
  showPage('multiplayer-menu');
};
button('multiplayer-back').onclick = () => {
  leaveMatch();
  showPage('start-menu');
};
window.addEventListener('pagehide', leaveMatch);

for (const [control, page] of [
  ['single-game', 'map-menu'], ['open-settings', 'settings-menu'], ['open-credits', 'credits-menu'],
  ['map-back', 'start-menu'], ['test-maps', 'test-map-menu'], ['test-map-back', 'map-menu'], ['credits-back', 'start-menu'], ['pause-settings', 'settings-menu'],
]) {
  button(control).onclick = () => showPage(page);
}
button('settings-back').onclick = () => showPage(joined ? 'pause-menu' : 'start-menu');
document.querySelectorAll<HTMLButtonElement>('[data-settings-tab]').forEach(tab => {
  tab.onclick = () => {
    cancelRebind();
    document.querySelectorAll<HTMLButtonElement>('[data-settings-tab]').forEach(sibling => {
      sibling.setAttribute('aria-pressed', String(sibling === tab));
    });
    form.querySelectorAll<HTMLElement>('[data-settings-section]').forEach(section => {
      section.hidden = section.dataset.settingsSection !== tab.dataset.settingsTab;
    });
  };
});

const singlePlayerDescriptions = {
  random: '随机城镇，双方从城镇两侧出发。依次占领、固守 A、B、C 三个据点。',
  push: '沿街逐区推进，占领并固守六个据点。友军接防后继续下一街区。',
  elimination: '16 班组对 16 班组，友军有 XM30 支援。从城外多路攻入，夺取中央据点。',
  encounter: '随机地图，5 班组对 5 班组，不可复活。全歼对手获胜，10 分钟到时比存活人数。',
} as const;

for (const id of ['random', 'push', 'elimination', 'encounter'] as const) {
  const name = mapNames[id];
  const card = document.createElement('button');
  card.className = 'map-card';
  card.type = 'button';
  card.dataset.map = id;
  card.setAttribute('aria-pressed', 'false');
  const title = document.createElement('strong');
  title.textContent = name;
  const description = document.createElement('span');
  description.className = 'map-description';
  description.textContent = singlePlayerDescriptions[id];
  card.append(title, description);
  card.onclick = () => {
    selectedMap = id;
    loadMap.disabled = false;
    seedRow.hidden = false;
    seedInput.placeholder = id === 'random' ? citySeedPlaceholder
      : id === 'push' || id === 'elimination' ? '留空加载固定 64 × 64 公里区域' : '留空随机生成';
    mapStatus.hidden = true;
    mapOptions.querySelectorAll('button').forEach(choice => choice.setAttribute('aria-pressed', String(choice === card)));
  };
  mapOptions.append(card);
}

button('test-map-cqb').onclick = () => void loadBattlefield('cqb');
button('test-map-cityplan').onclick = () => void loadBattlefield('cityplan');

for (const skin of skins) loadoutSkin.add(new Option(skin.label, skin.id));
loadoutSkin.value = settings.skin;
loadoutSkin.onchange = async () => {
  const next = loadoutSkin.value as SkinId;
  const request = ++skinRequest;
  join.disabled = true;
  loadoutStatus.hidden = true;
  try {
    await skinAtlas(next);
    if (request !== skinRequest) return;
    await battlefield?.rendering.setSkin(next);
    if (request !== skinRequest) return;
    settings.skin = next;
    saveSettings(settings);
  } catch {
    if (request !== skinRequest) return;
    loadoutSkin.value = settings.skin;
    loadoutStatus.textContent = '皮肤加载失败，请重试。';
    loadoutStatus.hidden = false;
  } finally {
    if (request === skinRequest) join.disabled = false;
  }
};

const slotLabels = ['主武器', '副武器', '爆炸物', '爆炸物', '支援装备'];
const slotRows: HTMLElement[] = [];
const displayedWeapon = (index: number) => {
  const id = settings.loadout[index];
  return activeMap === 'encounter' && id === 'designator' ? null : id;
};
function updateRails() {
  const id = displayedWeapon(previewSlot);
  if (!id) return;
  settings.attachments[id] = {
    lower: hasLowerRail(id) ? lowerRail.select.value as 'none' | 'bipod' | 'grip' : 'none',
    laser: canAttachLaser(id) && ['laser', 'combo'].includes(upperRail.select.value),
    flashlight: canAttachLaser(id) && ['flashlight', 'combo'].includes(upperRail.select.value),
  };
  saveSettings(settings);
}
lowerRail.select.onchange = upperRail.select.onchange = updateRails;
function showSlot(index: number) {
  previewSlot = index;
  slotRows.forEach((row, slot) => row.classList.toggle('selected', slot === index));
  const id = displayedWeapon(index);
  const choices = id ? compatibleOptics(id) : [];
  optic.label.hidden = choices.length <= 1;
  if (id && !optic.label.hidden) {
    opticControl.replaceChildren(...choices.map(optic => new Option(optics[optic].label, optic)));
    opticControl.value = settings.optics[id];
  }
  lowerRail.label.hidden = !id || !hasLowerRail(id);
  upperRail.label.hidden = !id || !canAttachLaser(id);
  lowerRail.select.value = id ? settings.attachments[id]?.lower ?? 'none' : 'none';
  const kit = id && settings.attachments[id];
  upperRail.select.value = kit?.flashlight ? kit.laser ? 'combo' : 'flashlight' : kit?.laser ? 'laser' : 'none';
}
for (const [index, options] of slotWeapons.entries()) {
  const row = document.createElement('label');
  const title = document.createElement('span');
  const shortcut = document.createElement('kbd');
  shortcut.textContent = String(index + 1);
  title.append(shortcut, slotLabels[index]);
  const select = document.createElement('select');
  select.setAttribute('aria-label', `${slotLabels[index]} ${index + 1}`);
  select.add(new Option('空槽 · 唢呐', ''));
  for (const id of options) select.add(new Option(weapons[id].label, id));
  select.value = settings.loadout[index] ?? '';
  select.onfocus = () => showSlot(index);
  select.onchange = () => {
    settings.loadout[index] = select.value ? select.value as WeaponId : null;
    saveSettings(settings);
    showSlot(index);
  };
  row.append(title, select);
  slotRows.push(row);
  loadoutSlots.append(row);
}
opticControl.onchange = () => {
  const id = displayedWeapon(previewSlot);
  if (!id || !compatibleOptics(id).includes(opticControl.value as Optic)) return;
  settings.optics[id] = opticControl.value as Optic;
  saveSettings(settings);
};

document.addEventListener('pointermove', event => {
  if (overlay.dataset.page !== 'loadout-menu' || overlay.hidden) return;
  const area = preview.getBoundingClientRect();
  gaze.yaw = Math.max(-.62, Math.min(.62, (event.clientX - area.left - area.width / 2) / (area.width * .55)));
  gaze.pitch = Math.max(-.32, Math.min(.32, -(event.clientY - area.top - area.height * .23) / (area.height * .9)));
});

async function startPreview() {
  if (!battlefield) return;
  const { Rifle } = await import('./combat');
  const rifles = new Map<WeaponId, InstanceType<typeof Rifle>>();
  showPage('loadout-menu');
  slotRows.forEach((row, index) => {
    const select = row.querySelector('select')!;
    const option = select.querySelector<HTMLOptionElement>('option[value="designator"]');
    if (option) option.hidden = option.disabled = activeMap === 'encounter';
    select.value = displayedWeapon(index) ?? '';
  });
  preview.prepend(canvas);
  canvas.hidden = false;
  battlefield.rendering.startLoadoutPreview();
  showSlot(0);
  let previous = performance.now();
  const render = (now: number) => {
    if (!battlefield || overlay.dataset.page !== 'loadout-menu') return;
    const id = displayedWeapon(previewSlot);
    const weapon = id ?? 'gsh18';
    let rifle = rifles.get(weapon);
    if (!rifle) { rifle = new Rifle(weapon); rifles.set(weapon, rifle); }
    const points = battlefield.rendering.drawLoadoutPreview(rifle, Boolean(id), now / 1000, Math.min(.1, (now - previous) / 1000), gaze);
    previous = now;
    const area = preview.getBoundingClientRect();
    for (const [control, point] of [[optic, points?.optic], [upperRail, points?.upper], [lowerRail, points?.lower]] as const) {
      control.line.toggleAttribute('hidden', !point || control.label.hidden);
      if (!point || control.label.hidden) continue;
      const callout = control.label.getBoundingClientRect();
      const x = (point.x + 1) * area.width / 2, y = (1 - point.y) * area.height / 2;
      const left = callout.left - area.left, top = callout.top - area.top + callout.height / 2;
      const bend = x + (left - x) * .34;
      control.path.setAttribute('points', `${x},${y} ${bend},${y} ${left - 19},${top} ${left},${top}`);
      control.origin.setAttribute('cx', String(x));
      control.origin.setAttribute('cy', String(y));
    }
    previewFrame = requestAnimationFrame(render);
  };
  previewFrame = requestAnimationFrame(render);
}

loadMap.onclick = () => { if (selectedMap && !loadMap.disabled) void loadBattlefield(selectedMap); };
matchPlay.onclick = () => { if (match?.self) void loadBattlefield(match.world.map, match); };

async function loadBattlefield(map: MapId, session?: Match) {
  if (battlefield || startingMatch) return;
  startingMatch = true;
  activeMap = map;
  button('pause-respawn').hidden = map === 'encounter';
  document.getElementById('xm30-test-option')!.hidden = map === 'encounter';
  loadMap.disabled = true;
  const fromTestMenu = !session && (map === 'cqb' || map === 'cityplan');
  const loadError = fromTestMenu ? document.querySelector<HTMLElement>('#test-map-status')! : mapStatus;
  loadError.hidden = true;
  const seed = session?.world.seed ?? resolveMapSeed(map, map === 'cityplan' ? '' : seedInput.value);
  session?.report(`开始加载地图 · ${mapNames[map]}`);
  document.querySelector<HTMLElement>('#loading-map')!.textContent = mapNames[map];
  document.querySelector<HTMLElement>('#loadout-map')!.textContent = mapNames[map];
  showPage('loading-menu');
  const report = async (step: number, stage: string) => {
    loadingProgress.value = step;
    loadingStage.textContent = stage;
    session?.report(`地图加载 ${step}/5 · ${stage}`);
    await new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
  };
  try {
    await report(0, '准备加载');
    const { prepareBattlefield } = await import('./battlefield');
    battlefield = await prepareBattlefield(canvas, settings, map, seed, report, playerName.value.trim(), session, () => {
      changingLoadout = true;
      join.textContent = '应用装备并返回';
      void startPreview();
    });
    if (session && !session.running) throw new Error('与主机的连接已断开。');
    const { rendering } = battlefield;
    rendering.windowDpi = windowDpi;
    rendering.onGraphicsChange = () => updateGraphicsOptions(rendering);
    updateGraphicsOptions(rendering);
    gpu.textContent = `${rendering.backendLabel} · ${rendering.vendor} · ${rendering.gpu}`;
    await startPreview();
    session?.report('地图加载成功，等待玩家在配装界面加入游戏。');
  } catch (error) {
    console.error(error);
    session?.report(`连接已建立，进场失败 · ${(error as Error).message}`);
    const failedCanvas = canvas;
    if (battlefield || session) returnToMain();
    if (canvas === failedCanvas) replaceGameCanvas();
    const message = session && !session.running && (error as Error).message === '与主机的连接已断开。'
      ? (error as Error).message : `地图载入失败 · ${error instanceof Error ? error.message : String(error)}`;
    showPage(session ? 'multiplayer-menu' : fromTestMenu ? 'test-map-menu' : 'map-menu');
    if (session) matchStatus.textContent = message;
    else {
      loadError.textContent = message;
      loadError.hidden = false;
    }
  } finally {
    startingMatch = false;
    loadMap.disabled = false;
  }
}

join.onclick = async () => {
  if (!battlefield || (joined && !changingLoadout)) return;
  joined = true;
  changingLoadout = false;
  join.textContent = '加入游戏';
  cancelAnimationFrame(previewFrame);
  battlefield.rendering.stopLoadoutPreview();
  game.prepend(canvas);
  canvas.hidden = false;
  showPage('pause-menu');
  await battlefield.play(settings.loadout);
  match?.report(document.pointerLockElement === canvas ? '已进入游戏。' : '已加载战局，等待浏览器捕获鼠标后继续。');
};
enter.onclick = () => { void battlefield?.play(); };
document.addEventListener('pointerlockchange', () => {
  if (joined && !changingLoadout && document.pointerLockElement !== canvas
    && !document.documentElement.classList.contains('battlefield-tactical')) showPage('pause-menu');
});

function replaceGameCanvas() {
  const next = document.createElement('canvas');
  next.id = 'view';
  next.hidden = true;
  canvas.remove();
  game.prepend(next);
  canvas = next;
}

function returnToMain() {
  joined = false;
  changingLoadout = false;
  join.textContent = '加入游戏';
  leaveMatch();
  cancelAnimationFrame(previewFrame);
  if (battlefield) {
    battlefield.dispose();
    battlefield = undefined;
    replaceGameCanvas();
  }
  enter.disabled = false;
  gpu.textContent = status.textContent = '';
  showPage('start-menu');
  button('single-game').focus();
}

button('pause-main').onclick = returnToMain;
button('pause-respawn').onclick = () => {
  if (!battlefield) return;
  battlefield.restartLife();
  void battlefield.play();
};
const fpsButton = button('pause-fps');
const fpsSetting = document.querySelector<HTMLInputElement>('input[name="showFps"]')!;
function updateFpsButton() {
  fpsButton.setAttribute('aria-pressed', String(settings.showFps));
  fpsButton.querySelector('span')!.textContent = settings.showFps ? '开' : '关';
  fpsSetting.checked = settings.showFps;
}
function setFpsMonitor(visible: boolean) {
  settings.showFps = visible;
  saveSettings(settings);
  updateFpsButton();
  battlefield?.setFpsVisible();
}
fpsButton.onclick = () => setFpsMonitor(!settings.showFps);
fpsSetting.onchange = () => setFpsMonitor(fpsSetting.checked);
updateFpsButton();

type DesktopHost = EventTarget & { postMessage(value: string): void };
const desktopHost = (window as Window & { chrome?: { webview?: DesktopHost } }).chrome?.webview;
desktopHost?.addEventListener('message', (event: Event) => {
  const dpi = (event as MessageEvent<{ windowDpi?: number }>).data?.windowDpi;
  if (!dpi || !Number.isFinite(dpi)) return;
  windowDpi = dpi;
  if (battlefield) battlefield.rendering.windowDpi = dpi;
});
function exitGame() {
  releasePointer();
  if (desktopHost) desktopHost.postMessage('exit-game');
  else {
    window.close();
    if (!window.closed) returnToMain();
  }
}
button('exit-game').onclick = button('pause-exit').onclick = exitGame;
fullscreen.disabled = !desktopHost && !document.fullscreenEnabled;
if (desktopHost) fullscreen.textContent = '切换全屏';
fullscreen.addEventListener('click', async () => {
  if (desktopHost) {
    desktopHost.postMessage('toggle-fullscreen');
    return;
  }
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await game.requestFullscreen({ navigationUI: 'hide' });
  } catch {
    status.textContent = '此窗口无法切换全屏模式。';
  }
});
document.addEventListener('fullscreenchange', () => {
  fullscreen.textContent = document.fullscreenElement === game ? '退出全屏' : '全屏';
  if (!canvas.hidden) battlefield?.rendering.resize();
});
