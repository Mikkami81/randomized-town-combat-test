import { BattlefieldHud } from './battlefield-hud';
import { Fleet, type Transport } from './transport';
import { vehicleGunOrigin, Xm30Crew } from './xm30';
import { PushMortar } from './push-mortar';
import { PushGuardFleet } from './push-guard-fleet';
import { BandageKit } from './bandage-kit';
import { Grapple } from './grapple';
import { MortarVisuals } from './mortar-visuals';
import { checkpointEscortDelay, escortVehicle } from './mode-equipment';
import { createCqbMap } from './desert-visuals';
import { MathUtils, Vector3, WebGPUCoordinateSystem } from 'three';
import { createArena, type Arena } from './arena';
import { RangeCombat } from './combat';
import { roleLabels } from './cqb-bot';
import { Player } from './player';
import { applyPlayerDeath, resetPlayerLife } from './player-life';
import { traceRepairTarget, type PlayerShotPose } from './player-shot';
import { Rendering } from './rendering';
import { RenderLog } from './render-log';
import { RenderDiagnosticsControls } from './render-diagnostics-controls';
import { BattlefieldFrame, sampleDisplayInterval } from './battlefield-frame';
import { BattlefieldSimulation } from './battlefield-simulation';
import { BattlefieldInput, ReloadInput, type BattlefieldCommand, type MoveAction } from './battlefield-input';
import { startBattlefieldAuthority } from './battlefield-authority-client';
import { applyBattlefieldAuthority } from './battlefield-authority-replica';
import type { BattlefieldAuthorityFrame } from './battlefield-authority-frame';
import type { AuthorityEvent } from './battlefield-authority-protocol';
import { pushTileKey, type PackedStreet } from './street-geometry';
import { PerformanceHud } from './performance-hud';
import { BattlefieldAudio } from './battlefield-audio';
import { bindingLabel, inputCode, type Action } from './bindings';
import { initialEnvironmentTime } from './environment';
import { bandage, battlefieldLoadout, controls, isUtility, mapNames, optics, stanceMotion, vitality, type Loadout, type MapId, type WeaponId } from './config';
import type { Settings } from './settings';
import { skinAtlas } from './skins';
import { EncounterRound, CityCampaign, CheckpointRound, checkpointTimes } from './checkpoint';
import { PushRound, pushRules } from './push';
import { advancePushDistrict, nextPushDistrictToLoad, preparePushDistrictNavigation } from './push-district-simulation';
import type { UrbanLayout } from './cqb';
import type { CityChunk } from './cqb';
import type { Match } from './multiplayer';
import type { Xm30Request, Xm30Seat } from './shared-xm30';
import type { SimulationEvent } from './simulation-event';
import { TacticalVisibility } from './tactical-visibility';
import { TacticalView } from './tactical-view';
import { flightObjectiveScreen, flightObserver, isFlightKey, type FlightFrame } from './test-flight';
import { EliminationRound } from './elimination';
import { TestAircraftVisual } from './test-aircraft-visual';

const movementActions: readonly MoveAction[] = ['forward', 'left', 'back', 'right'];
const isMovementAction = (action: Action): action is MoveAction => movementActions.some(move => move === action);
const cityEntryYaw = -Math.PI / 2;
const regionNames = new Intl.DisplayNames('zh', { type: 'region' });

function locationLabel(location: string) {
  const [country, region] = location.split(' · ');
  const label = /^[A-Z]{2}$/.test(country) ? regionNames.of(country) : country;
  return [label, region].filter(Boolean).join(' · ') || '—';
}

const overlay = document.querySelector<HTMLElement>('#overlay')!;
const status = document.querySelector<HTMLElement>('#pause-status')!;
const fpsHud = document.querySelector<HTMLElement>('#fps-indicator')!;
const enter = document.querySelector<HTMLButtonElement>('#enter')!;
const stats = document.querySelector<HTMLElement>('#stats')!;
const checkpointHud = document.querySelector<HTMLElement>('#checkpoint')!;
const checkpointMarker = document.querySelector<HTMLElement>('#checkpoint-marker')!;
export { magazineDescription } from './battlefield-hud';

type SimulationProbe = {
  start(): void;
  pause(): void;
  stop(): void;
  setLoadout(loadout: Loadout): void;
  reload(): void;
  input(direction: string, yaw: number, pitch: number, fire: boolean, aim: boolean, keys?: string[],
    shot?: PlayerShotPose, slot?: number): void;
  apply(arena: Arena, combat: RangeCombat, fleet: Fleet, mortar: PushMortar | undefined, onEvent: (event: SimulationEvent) => void): void;
  readonly alpha: number;
  snapshot(): ({ userShots: number } & Record<string, unknown>) | undefined;
};
type BattlefieldBenchmark = {
  environmentTime?: number;
  displayIntervalMs?: number;
  viewport?: [number, number];
  replayBots?: boolean;
  manualInput?: boolean;
  createSimulationProbe?: (settings: Settings, cleanup: (() => void)[],
    world?: { seed: string; environmentTime: number }) => Promise<SimulationProbe>;
};

export async function prepareBattlefield(canvas: HTMLCanvasElement, settings: Settings, map: MapId = 'cqb', seed = '',
  progress?: (step: number, message: string) => void | Promise<void>, username = '玩家', match?: Match,
  openLoadout?: () => void, benchmark?: BattlefieldBenchmark) {
  const cleanup: (() => void)[] = [];
  const releaseResources = () => {
    for (const release of cleanup.splice(0).reverse()) {
      try { release(); }
      catch (error) { console.error('Battlefield cleanup failed', error); }
    }
  };
  try {
    return await initializeBattlefield(cleanup, releaseResources, canvas, settings, map, seed, progress, username, match, openLoadout, benchmark);
  } catch (error) {
    releaseResources();
    throw error;
  }
}

async function initializeBattlefield(cleanup: (() => void)[], releaseResources: () => void,
  canvas: HTMLCanvasElement, settings: Settings, map: MapId, seed: string,
  progress: ((step: number, message: string) => void | Promise<void>) | undefined,
  username: string, match?: Match, openLoadout?: () => void, benchmark?: BattlefieldBenchmark) {
  const listeners = new AbortController();
  cleanup.push(() => listeners.abort());
  const { signal } = listeners;
  const performanceHud = new PerformanceHud(signal);
  function releasePointer() {
    if (document.pointerLockElement === canvas) document.exitPointerLock();
  }
  await progress?.(1, '加载角色资源');
  await skinAtlas(settings.skin);
  await progress?.(2, '生成地图和碰撞');
  let chunk: CityChunk = { x: 0, z: 0 };
  let arena = await createArena(map, seed, chunk, stage => { void progress?.(2, stage); });
  cleanup.push(() => arena.dispose());
  const matchSpawn = match && { ...arena.spawn, x: arena.spawn.x - (match.self.slot % 4) * 1.6,
    z: arena.spawn.z + Math.floor(match.self.slot / 4) * 1.6 };
  if (matchSpawn) { arena.setSpawn(matchSpawn); arena.reset(); }
  const combat = new RangeCombat();
  combat.playerName = username.trim().slice(0, 48) || '玩家';
  const workerAuthority = !benchmark;
  let authority: Awaited<ReturnType<typeof startBattlefieldAuthority>> | undefined;
  let latestLook = 0;
  let workerDistricts: readonly number[] = [];
  let workerCrews: Xm30Crew[] = [];
  let workerNetwork: BattlefieldAuthorityFrame['network'];
  const environmentStart = benchmark?.environmentTime ?? initialEnvironmentTime(match ? `${match.code}:${seed}` : undefined);
  let waitingForAuthority = false;
  let authorityStage = '启动正式战场模拟线程';
  let reportAuthorityFailure: ((error: Error) => void) | undefined;
  const authorityStartup = workerAuthority ? startBattlefieldAuthority(map, seed, settings, environmentStart, cleanup,
    stage => {
      authorityStage = stage;
      if (waitingForAuthority) void progress?.(4, stage);
    }, error => reportAuthorityFailure?.(error), match && { id: match.self.id, host: match.isHost, slot: match.self.slot }) : undefined;
  // Rendering and simulation initialize independently. The error is handled when we join below.
  void authorityStartup?.catch(() => {});
  combat.environmentTime = environmentStart;
  const kit = new BandageKit();
  const grapple = new Grapple();
  cleanup.push(() => combat.disposeNavigation(), () => combat.disposePerception());
  const guest = Boolean(match && !match.isHost);
  combat.replica = guest;
  combat.setLoadout(battlefieldLoadout(map, settings.loadout));
  const campaign = map === 'random' && !arena.layout.townBattle ? new CityCampaign(seed, arena.layout.plannedCampaign) : undefined;
  if (arena.layout.checkpoints) combat.checkpoint = map === 'push' ? new PushRound(arena.layout.checkpoints, arena.spawn)
    : arena.map === 'encounter' ? new EncounterRound(arena.layout.checkpoints)
        : arena.layout.elimination ? new EliminationRound(arena.layout.checkpoints)
      : campaign?.round(chunk, arena.layout.checkpoints) ?? new CheckpointRound(arena.layout.checkpoints);
  const frame = new BattlefieldFrame(benchmark?.displayIntervalMs ?? await sampleDisplayInterval());
  const sound = new BattlefieldAudio(() => settings.volume);
  const hud = new BattlefieldHud();
  const flightHud = document.querySelector<HTMLOutputElement>('#flight-status')!;
  const flightAim = document.querySelector<HTMLElement>('#flight-aim')!;
  const flightNose = document.querySelector<HTMLElement>('#flight-nose')!;
  const flightMarker = new Vector3();
  const boreHud = document.querySelector<HTMLElement>('#vehicle-bore')!;
  const boreOrigin = new Vector3(), boreDirection = new Vector3(), borePoint = new Vector3();
  let flight: FlightFrame | undefined;
  let flightFocused = false, flightFiring = false;
  let flightAspect = 0, flightViewFocused = false;
  let patrol: FlightFrame | undefined;
  let flightAmmo = 0, airCooldown = 0;
  let flightPending: number | undefined;
  let flightMessage = '', flightMessageUntil = 0;
  const flightInputActive = () => flight !== undefined || flightPending !== undefined;
  cleanup.push(() => {
    flightHud.hidden = true;
    flightAim.hidden = flightNose.hidden = true;
    boreHud.hidden = true;
    document.documentElement.classList.remove('battlefield-flight');
  });
  cleanup.push(() => sound.dispose());
  let fleet = new Fleet(arena);
  combat.setVehicleRoster(fleet.vehicles);
  const simulation = new BattlefieldSimulation();
  let testCrew: Xm30Crew | undefined;
  let testSeat: Xm30Seat | undefined;
  let rideRequest: Xm30Request | undefined;
  const pushGuards = map === 'push' ? new PushGuardFleet() : undefined;
  const pushCache = new Map<number, { patch: UrbanLayout; sections: ReturnType<Rendering['preparePushChunk']>[];
    collision: ReturnType<Arena['prepareScenery']> }>();
  let pushLoading: number | undefined;
  let pushLoadError: number | undefined;
  let pushRetryAt = 0;
  if (map === 'push') {
    const vehicle = fleet.vehicles.find(v => v.kind === escortVehicle);
    if (vehicle) simulation.escort = new Xm30Crew(vehicle, arena);
  }
  simulation.escortSpawnAt = map === 'random' ? checkpointEscortDelay : map === 'push' && !simulation.escort ? 0 : undefined;
  let storedXm30: { chunk: string; x: number; z: number; yaw: number; hp: number } | undefined;
  let gunnerWarningUntil = 0;
  let skyRate = 1;
  const grenadeDirection = new Vector3();
  let grenadePreviewAt = 0;
  await progress?.(3, '初始化画面');
  const rendering = await Rendering.create(canvas, settings, fleet, arena.layout);
  if (benchmark?.viewport && benchmark.createSimulationProbe) {
    rendering.benchmarkViewport = benchmark.viewport;
    rendering.resize();
  }
  rendering.scene.add(grapple.root);
  cleanup.push(() => { grapple.reset(); grapple.root.removeFromParent(); });
  cleanup.push(() => rendering.dispose(), () => {
    for (const { sections } of pushCache.values()) for (const section of sections) section.dispose();
    pushCache.clear();
  });
  const aircraft = (arena.layout.plannedGround || arena.layout.townBattle === 'checkpoint') && !match && workerAuthority ? new TestAircraftVisual() : undefined;
  if (aircraft) {
    rendering.scene.add(aircraft.root);
    cleanup.push(() => aircraft.dispose());
  }
  if (map === 'push') await preparePushCache();
  const pushMortar = map === 'push' ? new PushMortar(arena) : undefined;
  const pushMortarVisuals = pushMortar ? new MortarVisuals(pushMortar.mortars.map(mortar => mortar.position)) : undefined;
  if (pushMortarVisuals) {
    cleanup.push(() => pushMortarVisuals.dispose());
    rendering.scene.add(pushMortarVisuals.root);
  }
  const renderLog = new RenderLog();
  const captureMetadata = () => ({ map, seed, chunk: { ...chunk }, ...rendering.diagnosticMetadata(),
    simulationAuthority: authority || benchmark?.createSimulationProbe ? 'worker' : 'main' });
  function startRenderCapture() {
    combat.beginCombatProfile(false);
    renderLog.start(captureMetadata());
  }
  const diagnostics = new RenderDiagnosticsControls(renderLog, rendering, startRenderCapture, signal);
  cleanup.push(() => diagnostics.dispose());
  const mapPanel = document.querySelector<HTMLElement>('#desert-map')!;
  const mapCanvas = document.querySelector<HTMLCanvasElement>('#map-view')!;
  const cityMap = (layout: NonNullable<typeof arena.layout>) => createCqbMap(mapCanvas, layout,
    () => combat.checkpoint, Boolean(arena.layout.plannedGround?.fixedRegion) || map === 'cityplan');
  let drawMap = cityMap(arena.layout);
  await rendering.setSkin(settings.skin);
  let player = new Player(arena, settings);
  const battlefieldInput = new BattlefieldInput();
  function applyInput(command: BattlefieldCommand) {
    if (command.kind === 'loadout') command = { ...command, loadout: battlefieldLoadout(map, command.loadout) };
    if (authority) {
      const sequence = authority.command(command);
      if (command.kind === 'look') latestLook = sequence;
      if (command.kind !== 'look' && command.kind !== 'view' && command.kind !== 'aim' && command.kind !== 'loadout') return;
    }
    battlefieldInput.apply(player, combat, grapple, command);
  }
  if (campaign || map === 'push' || arena.layout.townBattle) player.bodyYaw = player.yaw = cityEntryYaw;
  await progress?.(4, '准备班组和导航');
  if (!guest && !workerAuthority) {
    combat.seedCitySquads(arena);
    if (arena.layout && map !== 'push') combat.prepareNavigation(arena);
  }
  if (benchmark) {
    if (map === 'push') {
      combat.addSquads(arena, 'friendly', 2);
      combat.addSquads(arena, 'hostile', 3);
      if (combat.targets.length !== 80) throw new Error(`Expected 80 benchmark bots, got ${combat.targets.length}`);
    }
    combat.health.damage = () => {};
    // City benchmarks have a fixed roster.
    for (const bot of combat.targets) bot.health.damage = () => {};
  }
  await rendering.prepareCharacters(guest || workerAuthority ? map === 'cqb' ? 16 : map === 'push' ? 40 : 96 : combat.targets.length);
  await progress?.(4, '预热远景角色、灯光和战斗特效');
  await rendering.prepareEffects();
  const squadMenu = document.querySelector<HTMLElement>('#squad-menu')!;
  const testVehicleStatus = squadMenu.querySelector<HTMLElement>('#xm30-test-status')!;
  squadMenu.querySelectorAll<HTMLElement>('[data-bot-debug]').forEach(item => { item.hidden = Boolean(match || map === 'encounter'); });
  squadMenu.querySelector<HTMLElement>('#xm30-test-option')!.hidden = Boolean(match && !match.isHost);
  testVehicleStatus.hidden = true;
  const scoreboard = document.querySelector<HTMLElement>('#scoreboard')!;
  const teamRows = {
    friendly: document.querySelector<HTMLTableSectionElement>('#score-friendly')!,
    hostile: document.querySelector<HTMLTableSectionElement>('#score-hostile')!,
  };
  let scoreboardAt = 0;

  hud.setMaxShield(combat.health.maxShield);
  const scoreLabels = {
    friendly: document.querySelector<HTMLElement>('#friendly-score')!,
    hostile: document.querySelector<HTMLElement>('#hostile-score')!,
  };
  function updateScoreboard() {
    for (const team of ['friendly', 'hostile'] as const) {
      const { kills, deaths } = combat.score[team];
      scoreLabels[team].textContent = `${team === 'friendly' ? '友方' : '敌方'} · 击杀 ${kills} · 阵亡 ${deaths}`;
    }
    const writeRow = (team: keyof typeof teamRows, index: number, name: string, hp: number,
      latency: number | 'BOT' | null | undefined, squad = '', location = '—', first = Boolean(squad)) => {
      const rows = teamRows[team];
      const row = rows.rows[index] ?? rows.insertRow();
      if (!row.cells.length) for (let i = 0; i < 5; i += 1) row.insertCell();
      const values = [name, squad, hp > 0 ? String(Math.ceil(hp)) : '已阵亡',
        typeof latency === 'number' ? `${latency} ms` : latency ?? '—', location];
      row.cells[3].title = match && latency !== 'BOT' ? match.mode === 'relay' ? '到 Sites 中转的 HTTPS 请求往返时间' : '到房主的往返延迟' : '';
      for (const [i, value] of values.entries()) if (row.cells[i].textContent !== value) row.cells[i].textContent = value;
      row.classList.toggle('fallen', hp === 0);
      row.classList.toggle('squad-start', first);
    };
    const count = { friendly: 1, hostile: 0 };
    writeRow('friendly', 0, `${username}（本机）`, combat.health.hp, match?.isHost && match.mode === 'p2p' ? 0 : match?.latency,
      '玩家班组', locationLabel(match?.self.location ?? ''));
    for (const peer of match?.players ?? []) {
      const latency = peer.slot === 0 && match?.mode === 'p2p' ? 0 : peer.latency;
      writeRow('friendly', count.friendly++, peer.name, peer.pose?.hp ?? combat.health.maxHp,
        latency, '玩家班组', locationLabel(peer.location), false);
    }
    const lastSquad = { friendly: 0, hostile: 0 };
    const squadsAlive = { friendly: new Set<number>(), hostile: new Set<number>() };
    for (const actor of combat.targets) {
      if (actor.health.hp > 0) squadsAlive[actor.cqb.team].add(actor.cqb.squadId);
    }
    for (const actor of combat.targets) {
      const { team, squadId, role, isLeader } = actor.cqb;
      if (!squadsAlive[team].has(squadId)) continue;
      const heading = squadId && lastSquad[team] !== squadId ? `${squadId} 班` : '';
      if (squadId) lastSquad[team] = squadId;
      const leader = isLeader && actor.health.hp > 0 ? '（班长）' : '';
      writeRow(team, count[team]++, `BOT-${actor.botId}${leader} · ${roleLabels[role]}`, actor.health.hp, 'BOT', heading);
    }
    for (const team of ['friendly', 'hostile'] as const) {
      const rows = teamRows[team];
      while (rows.rows.length > count[team]) rows.deleteRow(-1);
    }
  }
  const mapLabel = document.querySelector<HTMLElement>('#map-label')!;
  const { minX, maxX, minZ, maxZ } = arena.playBounds;
  const mapTitle = `${mapNames[map]} · ${Math.round(maxX - minX)} × ${Math.round(maxZ - minZ)} m`;
  mapLabel.textContent = mapTitle;
  const seedLabel = document.querySelector<HTMLElement>('#seed-label')!;
  seedLabel.hidden = map === 'cqb';
  if (map !== 'cqb') seedLabel.textContent = `种子 ${seed}`;
  let active = false;
  const tactical = new TacticalView(canvas, settings, (unit, point, request, building) => {
    if (authority) authority.command({ kind: 'tacticalMove', unit, point, request, building });
    else tactical.result(request);
  }, squad => authority?.command({ kind: 'tacticalSelection', squad }));
  cleanup.push(() => tactical.dispose());
  let restoringTacticalPointer = false;
  let tacticalObserverAt = 0;
  let homeHold: ReturnType<typeof setTimeout> | undefined;
  let homeLong = false;
  let homePressed = false;
  const tacticalVisibility = new TacticalVisibility();
  cleanup.push(() => clearTimeout(homeHold));

  function leaveTactical(resume: boolean) {
    tactical.leave();
    if (fleet.occupied) fleet.occupied.commandControl = false;
    rendering.setTacticalPaths(false);
    authority?.setBotDebug(rendering.botDebugEnabled);
    authority?.command({ kind: 'tacticalObserver' });
    authority?.command({ kind: 'tacticalPlayer', active: false });
    document.documentElement.classList.remove('battlefield-tactical');
    clearInput();
    if (!resume) {
      releasePointer();
      document.dispatchEvent(new Event('pointerlockchange'));
      return;
    }
    if (document.pointerLockElement === canvas) return;
    restoringTacticalPointer = true;
    void requestTacticalPointer();
  }

  async function requestTacticalPointer() {
    try {
      await canvas.requestPointerLock();
    } catch {
      restoringTacticalPointer = false;
      document.dispatchEvent(new Event('pointerlockchange'));
    }
  }
  let disposed = false;
  let respawnPending = false;
  let respawnAt = 0;
  let editingLoadout = false;
  const spectator = { position: new Vector3(), yaw: 0, pitch: 0 };
  const spectatorKeys = new Set<string>();
  const fly = new Vector3(), flyForward = new Vector3(), flyRight = new Vector3();
  const simulationInput = { fireHeld: false, firePressed: false, tossGrenade: false };
  let suonaAt = -Infinity;
  const reloadInput = new ReloadInput();
  let scope = 0;
  let predictedShot: { start: number; recoil: number } | undefined;
  let loading = false;
  let transitionRetryAt = 0;
  let transitionFailed = false;
  const sightLine = new Vector3();
  const sightOrigin = new Vector3();
  const direction = new Vector3();
  const muzzle = new Vector3();
  const shotAnchor = new Vector3();
  const laserEnd = new Vector3();
  const laserDirection = new Vector3();
  const spreadSample = { angle: Math.random() * Math.PI * 2, radius: Math.sqrt(Math.random()) };
  function shotPose(anchor?: Vector3) {
    const spec = combat.rifle.spec;
    const spread = spreadSample.radius * (spec.baseSpread + combat.rifle.spread) * (player.aiming ? 1 : 2);
    const spreadX = Math.cos(spreadSample.angle) * spread * spec.horizontalSpreadRatio;
    const spreadY = Math.sin(spreadSample.angle) * spread;
    if (anchor) rendering.unobstructedShotPose(player, anchor, muzzle, sightOrigin, direction, spreadX, spreadY);
    else rendering.shotPose(player, muzzle, sightOrigin, direction, spreadX, spreadY);
  }
  function publishWorkerAim() {
    if (!authority) return;
    const point = ({ x, y, z }: Pick<Vector3, 'x' | 'y' | 'z'>) => ({ x, y, z });
    const currentShot = () => ({ anchor: point(shotAnchor), origin: point(sightOrigin), muzzle: point(muzzle), direction: point(direction) });
    shotPose(shotAnchor);
    const shot = currentShot();
    const repairing = combat.rifle.id === 'repair';
    if (repairing) rendering.unobstructedShotPose(player, shotAnchor, muzzle, sightOrigin, direction, 0, 0);
    const repair = repairing ? currentShot() : shot;
    const vehicle = fleet.occupied;
    const headOffset = vehicle ? undefined : point(rendering.playerHead(shotAnchor).sub(arena.position));
    const chase = vehicle && !vehicle.gunnery ? point(rendering.camera.getWorldDirection(shotAnchor)) : undefined;
    authority.command({ kind: 'camera', aim: { position: point(arena.position), camera: point(rendering.camera.position),
      shot, repair, headOffset, chase, eyeView: player.atEyeView } });
  }
  const audioPosition = new Vector3();
  const marker = new Vector3();
  const enemyShot = (origin: Vector3, id: WeaponId) => sound.shot(id, origin);
  const bulletSound = (cue: 'pass' | 'impact' | 'blast', origin: Vector3) => sound.bullet(cue, origin);
  const mortarLaunch = (point: Vector3) => sound.cannonShot(point);
  const mortarImpact = (point: Vector3) => bulletSound('blast', point);
  const botFootSound = sound.botFootstep.bind(sound);
  const botHurtSound = sound.botInjury.bind(sound);

  function clearInput() {
    flightFiring = false;
    applyInput({ kind: 'clearInput' });
    predictedShot = undefined;
    spectatorKeys.clear();
    if (fleet.occupied) fleet.occupied.gunnery = false;
    scoreboard.hidden = true;
    squadMenu.hidden = true;
    simulationInput.fireHeld = simulationInput.firePressed = false;
    reloadInput.clear();
    hud.hideMagazine();
  }

  function showMenu() {
    status.textContent = '';
    enter.focus();
  }

  function resetRange() {
    if (authority) {
      authority.command({ kind: 'reset' });
      rendering.resetTemporalHistory();
      return;
    }
    kit.reset();
    grapple.reset();
    rendering.resetTemporalHistory();
    respawnAt = 0;
    spectatorKeys.clear();
    if (map === 'push') {
      arena.setSpawn(arena.layout.push!.entries[0]);
      pushGuards?.reset();
      pushRetryAt = 0; pushLoadError = undefined;
    }
    combat.reset();
    combat.environmentTime = environmentStart;
    pushMortar?.reset();
    simulation.escort = undefined;
    testCrew = undefined;
    testSeat = rideRequest = undefined;
    storedXm30 = undefined;
    simulation.escortSpawnAt = map === 'random' ? checkpointEscortDelay : undefined;
    if (!match) arena.randomizeSpawn();
    fleet.reset();
    player.reset();
    if (arena.layout.checkpoints) {
      combat.checkpoint = map === 'push' ? new PushRound(arena.layout.checkpoints, arena.layout.push!.entries[0])
        : arena.map === 'encounter' ? new EncounterRound(arena.layout.checkpoints)
        : arena.layout.elimination ? new EliminationRound(arena.layout.checkpoints)
          : campaign?.round(chunk, arena.layout.checkpoints) ?? new CheckpointRound(arena.layout.checkpoints);
      if (campaign) player.bodyYaw = player.yaw = cityEntryYaw;
    }
    if (!guest) combat.seedCitySquads(arena);
    if (map === 'push') {
      arena.setSpawn(arena.layout.push!.entries[0]);
      const vehicle = fleet.vehicles.find(v => v.kind === escortVehicle); if (vehicle) simulation.escort = new Xm30Crew(vehicle, arena);
      else simulation.escortSpawnAt = 0;
      combat.refreshNavigation(arena);
    }
    simulationInput.fireHeld = simulationInput.firePressed = false;
    frame.resetSimulation();
  }

  async function travel(next: CityChunk) {
    if (!campaign || loading) return;
    loading = true;
    transitionFailed = false;
    clearInput();
    checkpointHud.textContent = '正在载入相邻区块…';
    checkpointMarker.hidden = true;
    let nextArena: typeof arena | undefined;
    try {
      nextArena = await createArena(map, seed, next);
      if (disposed) {
        nextArena.dispose();
        return;
      }
      const layout = nextArena.layout!;
      const nextFleet = new Fleet(nextArena);
      if (simulation.escort && !simulation.escort.vehicle.destroyed) {
        const { x, z, yaw, hp } = simulation.escort.vehicle;
        storedXm30 = { chunk: `${chunk.x}:${chunk.z}`, x, z, yaw, hp };
      }
      rendering.switchCity(nextFleet, layout);
      combat.switchArena(nextArena, !authority);
      arena.dispose();
      arena = nextArena;
      grapple.setArea(next.x, next.z);
      nextArena = undefined;
      fleet = nextFleet;
      testCrew = undefined;
      testSeat = rideRequest = undefined;
      combat.setPlayerVehicle();
      combat.setVehicleRoster(fleet.vehicles);
      chunk = next;
      rendering.resetTemporalHistory();
      simulation.escort = undefined;
      if (storedXm30?.chunk === `${next.x}:${next.z}`) {
        const vehicle = fleet.add(escortVehicle, storedXm30.x, storedXm30.z, storedXm30.yaw);
        vehicle.hp = storedXm30.hp;
        simulation.escort = new Xm30Crew(vehicle, arena);
        simulation.escortSpawnAt = undefined;
        storedXm30 = undefined;
      }
      combat.checkpoint = campaign.round(next, layout.checkpoints!);
      if (!guest && !authority) combat.seedCitySquads(arena);
      drawMap = cityMap(layout);
      player = new Player(arena, settings);
      player.bodyYaw = player.yaw = cityEntryYaw;
      mapLabel.textContent = `${mapTitle} · 区块 ${chunk.x}, ${chunk.z}`;
      scope = 0;
      frame.resetSimulation();
      authority?.cityReady(next.x, next.z);
    } catch (error) {
      console.error('Cannot load the neighboring city chunk', error);
      nextArena?.dispose();
      transitionFailed = true;
      transitionRetryAt = combat.time + 3;
    } finally {
      frame.resetClock();
      loading = false;
      if (respawnPending && !disposed) restartLife();
    }
  }

  async function buildPushPatch(layout: UrbanLayout, index: number) {
    let worker: Worker | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const operation = new AbortController();
    try {
      worker = new Worker(new URL('./push-worker.ts', import.meta.url), { type: 'module' });
      const current = worker;
      return await new Promise<{ patch: UrbanLayout; geometry?: Map<string, PackedStreet> }>((resolve, reject) => {
        const { signal: workerSignal } = operation;
        signal.addEventListener('abort', () => reject(signal.reason), { once: true, signal: workerSignal });
        timeout = setTimeout(() => reject(new Error('PUSH chunk worker timed out')), 45000);
        current.onmessage = ({ data }) => data.patch ? resolve(data) : reject(new Error(data.error ?? 'Missing PUSH chunk'));
        current.onerror = event => { event.preventDefault(); reject(new Error(event.message || 'Cannot start PUSH chunk worker')); };
        current.onmessageerror = () => reject(new Error('Cannot read PUSH chunk worker response'));
        current.postMessage({ index, layout });
      });
    } finally {
      operation.abort();
      clearTimeout(timeout);
      worker?.terminate();
    }
  }

  async function preparePushCache() {
    const layout = arena.layout, data = layout.push!;
    const plan = { ...layout, push: { ...data, previews: [] }, solids: [], blocks: [], buildings: [],
      architecture: [], interiors: [], sites: [], stairs: [], windows: [], streetProps: [] };
    const indices = data.entries.map((_, index) => index).filter(index => !data.loaded.includes(index));
    if (!indices.length && layout.plannedGround?.fixedRegion) {
      rendering.preparePushOcclusion(-1, layout.solids);
      if (!workerAuthority) preparePushDistrictNavigation(arena, combat, []);
      return;
    }
    const concurrency = Math.min(indices.length, Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1)));
    let next = 0, completed = 0;
    const prepare = async () => {
      while (next < indices.length) {
        const index = indices[next++];
        let patch: UrbanLayout;
        let geometry: Map<string, PackedStreet> | undefined;
        try {
          ({ patch, geometry } = await buildPushPatch(plan, index));
        } catch (error) {
          console.warn('PUSH worker failed; preparing during map loading', error);
          const { generatePushChunk } = await import('./push-map');
          patch = generatePushChunk(plan, index);
        }
        const tiles = partitionPushPatch(patch);
        const sections: ReturnType<Rendering['preparePushChunk']>[] = [];
        const collision = arena.prepareScenery(patch);
        pushCache.set(index, { patch, sections, collision });
        for (const [key, tile] of tiles) {
          sections.push(rendering.preparePushChunk(tile, tile.proxyBuildings, geometry?.get(key)));
          geometry?.delete(key);
        }
        for (const _ of collision.prepare()) { /* Construct Rapier shapes before playing. */ }
        rendering.preparePushOcclusion(index, patch.solids);
        await progress?.(3, '已预制街区 ' + ++completed + '/' + indices.length);
      }
    };
    await progress?.(3, '并行预制后续 PUSH 街区');
    const tasks = await Promise.allSettled(Array.from({ length: concurrency }, prepare));
    for (const task of tasks) if (task.status === 'rejected') throw task.reason;
    rendering.preparePushOcclusion(-1, layout.solids);
    await progress?.(4, '建立全图楼梯和街道路网');
    const districts = [...pushCache.entries()].sort(([a], [b]) => a - b).map(([, value]) => value);
    if (!workerAuthority) preparePushDistrictNavigation(arena, combat, districts);
  }

  function partitionPushPatch(patch: UrbanLayout) {
    type Tile = UrbanLayout & { solids: UrbanLayout['solids'][number][]; buildings: UrbanLayout['buildings'][number][];
      interiors: NonNullable<UrbanLayout['interiors']>[number][];
      architecture: NonNullable<UrbanLayout['architecture']>[number][];
      proxyBuildings: NonNullable<UrbanLayout['architecture']>[number][];
      streetProps: NonNullable<UrbanLayout['streetProps']>[number][] };
    const tiles = new Map<string, Tile>();
    const tileFor = ({ x, z }: { x: number; z: number }) => {
      const key = pushTileKey({ x, z });
      let tile = tiles.get(key);
      if (!tile) {
        tile = { ...patch, solids: [], buildings: [], interiors: [], architecture: [], proxyBuildings: [], streetProps: [] };
        tiles.set(key, tile);
      }
      return tile;
    };
    for (const solid of patch.solids) tileFor(solid).solids.push(solid);
    for (const building of patch.buildings) tileFor(building).buildings.push(building);
    for (const prop of patch.streetProps ?? []) tileFor(prop).streetProps.push(prop);
    for (const item of patch.interiors ?? []) tileFor(item).interiors.push(item);
    for (const building of patch.architecture ?? []) {
      tileFor(building.entrance).architecture.push(building);
      for (const tile of new Set(building.cells.map(tileFor))) tile.proxyBuildings.push(building);
    }
    return tiles;
  }

  async function preloadPush(index: number) {
    const owner = arena, data = owner.layout.push;
    const cached = pushCache.get(index);
    if (pushLoading !== undefined || disposed || !data || !cached || data.loaded.includes(index)) return;
    pushLoading = index;
    const { patch, sections, collision } = cached;
    let committed = false;
    try {
      const jobs = collision.activateBatches();
      let maxSliceMs = 0;
      let lastSlice = performance.now();
      while (true) {
        await new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
        if (disposed || owner !== arena) return;
        const start = performance.now();
        const round = combat.pushRound;
        const needed = round && (round.index === index || round.stageSecured && round.index + 1 === index);
        if (active && !frame.budget.hasTime(.5) && start - lastSlice < (needed ? 35 : 100)) continue;
        lastSlice = start;
        const done = Boolean(jobs.next().done);
        maxSliceMs = Math.max(maxSliceMs, performance.now() - start);
        if (done) break;
      }
      const commitAt = performance.now();
      arena.appendScenery(patch, collision);
      const physicsAt = performance.now();
      rendering.commitPushChunk(index, patch, sections);
      rendering.resetTemporalHistory();
      const visualsAt = performance.now();
      committed = true;
      data.loaded.push(index);
      pushCache.delete(index);
      if (!authority) combat.refreshNavigation(arena);
      const round = combat.pushRound;
      renderLog.mark(`街区 ${index + 1} 内存缓存接入 · 激活分批最大 ${maxSliceMs.toFixed(1)} ms · 碰撞 ${(physicsAt - commitAt).toFixed(1)} ms · 场景 ${(visualsAt - physicsAt).toFixed(1)} ms · 路由与闸门 ${(performance.now() - visualsAt).toFixed(1)} ms`);
      if (pushLoadError === index) pushLoadError = undefined;
    } catch (error) {
      console.error(`Cannot load PUSH district ${index + 1}`, error);
      pushLoadError = index;
      pushRetryAt = combat.time + 3;
    } finally {
      if (!committed) {
        if (!disposed && owner === arena) { collision.deactivate(); owner.syncPreparedScenery(); }
      }
      pushLoading = undefined;
    }
  }

  function updateCheckpoint() {
    const round = combat.checkpoint;
    checkpointHud.hidden = !round;
    checkpointMarker.hidden = true;
    if (round instanceof EncounterRound) {
      const seconds = Math.ceil(round.timeLeft);
      const result = round.outcome === 'friendly' ? '胜利' : round.outcome === 'hostile' ? '失败' : '平局';
      checkpointHud.textContent = '遭遇战 · ' + (round.outcome ? result : Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0'))
        + ' · 友军 ' + round.friendly + ' / 敌军 ' + round.hostile;
      return;
    }
    if (!round) return;
    const point = round.point;
    const position = arena.position;
    let label: string;
    let markerLabel: string = point?.name ?? '目标';
    let destination = point ? { x: point.x, y: point.y + point.floors * 3 + 2, z: point.z } : undefined;
    if (round instanceof PushRound) {
      const data = arena.layout.push!;
      if (combat.time >= pushRetryAt && pushLoading === undefined) {
        const candidate = authority ? workerDistricts.find(index => !data.loaded.includes(index))
          : nextPushDistrictToLoad(arena, combat, fleet, tactical.active ? tactical.observationPoint : undefined);
        if (candidate !== undefined) void preloadPush(candidate);
      }
      const advanced = !guest && !authority ? advancePushDistrict(arena, combat, !respawnAt) : undefined;
      if (advanced !== undefined) chunk = { x: advanced, z: 0 };
      const current = round.point!;
      const waitingForExit = round.stageSecured && !data.loaded.includes(round.index + 1);
      label = round.won ? '沿街推进 · 六个街区已完成 · 任务胜利'
        : round.stageSecured ? `${current.name} 点已固守 · 友军接防 · ${waitingForExit
          ? pushLoadError === round.index + 1 ? '下一街区载入失败，正在重试' : '下一街区准备中'
          : `前往 ${round.nextPoint?.name} 点`}`
        : round.phase === 'defend' ? `${current.name} 点 · 50 米内存活 ${Math.ceil(round.timeLeft)} 秒${round.absent ? ` · 离点限时 ${Math.ceil(pushRules.leaveGrace - round.absent)} 秒` : ''}`
        : `${current.name} 点 · 推进 ${round.index + 1}/${pushRules.stages} · 占领 ${Math.floor(round.progress)}/${pushRules.capture} 秒 · 距中心 ${Math.round(Math.hypot(position.x - current.x, position.z - current.z))} / ${pushRules.captureRadius} 米`;
      markerLabel = round.stageSecured ? `前往 ${round.nextPoint?.name}` : current.name;
      destination = round.won || waitingForExit ? undefined
        : round.stageSecured ? { ...round.nextPoint!, y: round.nextPoint!.y + 3 } : { x: current.x, y: current.y + 3, z: current.z };
      if (flight && active && !round.won && waitingForExit && round.nextPoint)
        destination = { ...round.nextPoint, y: round.nextPoint.y + 3 };
    } else if (point) {
      const meters = Math.round(Math.hypot(position.x - point.x, position.z - point.z));
      label = round.phase === 'defend' ? `防守 ${Math.ceil(round.timeLeft)} 秒`
        : `${round.phase === 'retake' ? `夺回 · 剩余 ${Math.ceil(round.timeLeft)} 秒 · ` : round.failed ? '防守失败 · 重新争夺 · ' : '占领 · '}${Math.floor(round.progress)}/${checkpointTimes.capture} 秒`;
      label = `${point.name} 点 · ${label} · ${meters} 米`;
    } else if (campaign) {
      campaign.clear(chunk);
      const dx = campaign.goal.x - chunk.x * 500, dz = campaign.goal.z - chunk.z * 500;
      const inGoalChunk = dx === 0 && dz === 0;
      const arrival = arena.layout.plannedCampaign?.arrival ?? { x: dx, z: dz, y: arena.botGround(dx, dz) };
      const distance = Math.hypot(arrival.x - position.x, arrival.z - position.z);
      if (!authority && !respawnAt && inGoalChunk && distance < 10) campaign.won = true;
      if (inGoalChunk && !campaign.won) destination = { ...arrival, y: arrival.y + 2 };
      const compass = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
      const heading = compass[(Math.round(Math.atan2(dx - position.x, position.z - dz) / (Math.PI / 4)) + 8) % 8];
      label = campaign.won ? '任务完成 · 已抵达最终目标'
        : transitionFailed ? '相邻区块载入失败，离开边界后可重试'
        : `A、B、C 已固守 · ${inGoalChunk ? '前往' : '任一边界可换区 · '}最终目标 ${heading} ${Math.round(distance)} 米`;
      const next = active && !respawnAt && mapPanel.hidden && combat.time >= transitionRetryAt ? campaign.nextChunk(chunk, position) : undefined;
      if (next && !guest && !authority) {
        void travel(next);
        return;
      }
    }
    else label = round instanceof EliminationRound ? '歼灭 · A 点已占领 · 任务胜利' : 'A 点 · 已固守';
    if (checkpointHud.textContent !== label) checkpointHud.textContent = label;
    if (!destination || !mapPanel.hidden) return;
    const camera = rendering.camera;
    marker.set(destination.x, destination.y, destination.z);
    let bearing = '';
    if (flight && active) {
      const meters = marker.distanceTo(camera.position);
      const distance = meters >= 1000 ? (meters / 1000).toFixed(1) + ' km' : Math.round(meters) + ' m';
      markerLabel += ' · ' + distance;
      marker.applyMatrix4(camera.matrixWorldInverse);
      const screen = flightObjectiveScreen(marker.x, marker.y, marker.z,
        camera.projectionMatrix.elements[0], camera.projectionMatrix.elements[5]);
      bearing = screen.bearing ? screen.bearing + ' ' : '';
      marker.set(screen.x, screen.y, 0);
    } else {
      marker.project(camera);
      const nearClip = camera.coordinateSystem === WebGPUCoordinateSystem ? 0 : -1;
      if (Math.abs(marker.x) > .94 || Math.abs(marker.y) > .87 || marker.z < nearClip || marker.z > 1) return;
    }
    checkpointMarker.hidden = false;
    if (checkpointMarker.textContent !== bearing + markerLabel) checkpointMarker.textContent = bearing + markerLabel;
    checkpointMarker.style.left = `${50 + marker.x * 50}%`;
    checkpointMarker.style.top = `${50 - marker.y * 50}%`;
  }

  function death() {
    kit.use = undefined;
    grapple.detach();
    if (respawnAt) return;
    respawnAt = map === 'encounter' ? Infinity : performance.now() + 15_000;
    spectator.position.copy(rendering.camera.position);
    spectator.yaw = player.yaw;
    spectator.pitch = player.pitch;
    applyPlayerDeath(arena, player, combat, fleet);
    rideRequest = undefined;
    clearInput();
    simulationInput.tossGrenade = false;
  }

  function respawn() {
    rendering.resetTemporalHistory();
    respawnAt = 0;
    spectatorKeys.clear();
    resetPlayerLife(arena, player, combat, map === 'cqb' ? matchSpawn : undefined,
      campaign || map === 'push' || arena.layout.townBattle ? cityEntryYaw : undefined);
    simulationInput.tossGrenade = false;
    simulationInput.fireHeld = simulationInput.firePressed = false;
  }

  function restartLife() {
    if (disposed) return;
    if (authority) { authority.command({ kind: 'restartLife' }); return; }
    respawnPending = loading;
    if (respawnPending) return;
    combat.abandonLife();
    death();
  }

  function canChangeLoadout() {
    if (respawnAt) return map !== 'encounter';
    if (fleet.occupied || combat.grenadeArmed) return false;
    const spawn = (map === 'cqb' ? matchSpawn : undefined) ?? combat.playerRespawn(arena);
    return Math.hypot(arena.position.x - spawn.x, arena.position.y - spawn.y, arena.position.z - spawn.z) <= 10;
  }

  function vehicleArea() { return map === 'random' ? `${chunk.x}:${chunk.z}` : ''; }

  function repairTarget() {
    if (respawnAt || !combat.armed || combat.rifle.id !== 'repair' || fleet.occupied || !player.canAim) return;
    rendering.shotPose(player, muzzle, sightOrigin, direction, 0, 0);
    return traceRepairTarget(arena, combat, player.atEyeView, fleet, sightOrigin, direction, muzzle, laserDirection);
  }

  function aidSubject(target: string | number) {
    if (target === (match?.self.id ?? 'self')) return { ...arena.position, hp: combat.health.hp, height: 1.05 };
    if (typeof target === 'number') {
      const bot = combat.targets.find(actor => actor.botId === target && !actor.cqb.retreatExited);
      return bot && { x: bot.x, y: bot.y, z: bot.z, hp: bot.health.hp, height: 1.05 - bot.cqb.divePose * .6 };
    }
    const pose = match?.players.find(peer => peer.id === target)?.pose;
    return pose && (map !== 'random' || pose.chunkX === chunk.x && pose.chunkZ === chunk.z)
      ? { ...pose, height: 1.05 - pose.prone * .6 } : undefined;
  }

  function bandageReach(source: { x: number; y: number; z: number }, target: string | number) {
    const subject = aidSubject(target);
    if (!subject || subject.hp <= 0 || subject.hp >= vitality.hp
      || Math.hypot(source.x - subject.x, source.y - subject.y, source.z - subject.z) > bandage.range) return false;
    const origin = new Vector3(source.x, source.y + 1.05, source.z);
    const ray = new Vector3(subject.x, subject.y + subject.height, subject.z).sub(origin);
    const span = ray.length();
    return span < .01 || arena.shotDistance(origin, ray.multiplyScalar(1 / span), span) === null;
  }

  function applyBandage(target: string | number) {
    if (target === (match?.self.id ?? 'self')) return combat.health.applyBandage();
    return typeof target === 'number' && (combat.targets.find(actor => actor.botId === target)?.health.applyBandage() ?? false);
  }

  function startBandage() {
    if (kit.use || !kit.count) return;
    rendering.aimRay(player, sightOrigin, sightLine);
    let target: string | number = match?.self.id ?? 'self', nearest = Infinity;
    const ids = [...combat.targets.map(bot => bot.botId), ...(match?.players.map(p => p.id) ?? [])];
    for (const id of ids) {
      const candidate = aidSubject(id);
      if (!candidate || candidate.hp <= 0 || !bandageReach(arena.position, id)) continue;
      direction.set(candidate.x, candidate.y + candidate.height, candidate.z).sub(sightOrigin);
      const along = direction.dot(sightLine);
      if (along <= 0 || along >= nearest || direction.lengthSq() - along * along > .45 ** 2) continue;
      if (arena.shotDistance(sightOrigin, sightLine, Math.max(0, along - .25)) !== null) continue;
      target = id;
      nearest = along;
    }
    if (bandageReach(arena.position, target)) kit.start(combat.time, target);
  }

  function setFpsVisible() {
    fpsHud.hidden = !settings.showFps;
    fpsHud.textContent = settings.showFps ? `— FPS · ${rendering.backendLabel}` : '';
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    hud.hide();
    active = false;
    listeners.abort();
    releasePointer();
    releaseResources();
    document.documentElement.classList.remove('battlefield-active', 'battlefield-tactical');
    overlay.hidden = false;
    canvas.hidden = true;
    for (const panel of [checkpointHud, checkpointMarker, mapPanel, scoreboard, squadMenu, stats, fpsHud]) panel.hidden = true;
  }

  async function play(loadout?: Loadout) {
    if (disposed) return;
    editingLoadout = false;
    authority?.command({ kind: 'settings', settings });
    if (loadout) {
      applyInput({ kind: 'loadout', loadout });
      if (benchmark?.manualInput) simulationProbe?.setLoadout(loadout);
      grapple.ready = true;
      kit.use = undefined;
    }
    sound.unlock();
    try {
      await canvas.requestPointerLock({ unadjustedMovement: true });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotSupportedError') {
        try {
          await canvas.requestPointerLock();
          return;
        } catch {
          // The document also receives pointerlockerror on a rejected request.
        }
      }
      status.textContent = '鼠标锁定失败，请再次点击进入。';
    }
  }

  function updatePointerState() {
    if (disposed) return;
    if (tactical.active) { tactical.pointerLockChanged(); return; }
    if (document.pointerLockElement === canvas) restoringTacticalPointer = false;
    active = document.pointerLockElement === canvas;
    if (!active && benchmark?.manualInput) pauseManualProbe?.();
    sound.active(active);
    clearInput();
    authority?.run(active);
    frame.resetSimulation();
    overlay.hidden = active;
    canvas.hidden = !active && !editingLoadout;
    document.documentElement.classList.toggle('battlefield-active', active);
    rendering.setFrameLoop(active ? tick : null);
    frame.resetClock();
    if (active) rendering.resize();
    if (!active) mapPanel.hidden = true;
    if (!active && !editingLoadout && !enter.disabled) showMenu();
  }
  document.addEventListener('pointerlockchange', updatePointerState, { signal });
  document.addEventListener('pointerlockerror', () => {
    if (tactical.active) { tactical.pointerLockFailed(); return; }
    if (restoringTacticalPointer) { restoringTacticalPointer = false; updatePointerState(); }
    status.textContent = '鼠标锁定失败，请再次点击进入。';
  }, { signal });
  window.addEventListener('blur', () => {
    tactical.resetInput();
    clearTimeout(homeHold);
    homePressed = false;
    clearInput();
    releasePointer();
  }, { signal });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      tactical.resetInput();
      clearTimeout(homeHold);
      homePressed = false;
      releasePointer();
    }
  }, { signal });
  function toggleNightVision() {
    rendering.nightVision = !rendering.nightVision;
    renderLog.mark(rendering.nightVision ? '开启夜视' : '关闭夜视');
  }

  function enterTactical(keepPointer = false) {
    clearInput();
    if (fleet.occupied) fleet.occupied.commandControl = true;
    mapPanel.hidden = true;
    tactical.enter(arena.position, player.yaw);
    tacticalObserverAt = 0;
    tacticalVisibility.reset();
    rendering.setTacticalPaths(true);
    authority?.setBotDebug(true);
    authority?.command({ kind: 'tacticalPlayer', active: true });
    document.documentElement.classList.add('battlefield-tactical');
    if (!keepPointer) releasePointer();
  }

  window.addEventListener('keydown', event => {
    if (active && aircraft && authority && event.code === 'F6' && !tactical.active && mapPanel.hidden) {
      event.preventDefault();
      if (!event.repeat && flightPending === undefined && (flight || !respawnAt && !fleet.occupied && !grapple.climbing)) {
        clearInput();
        flightPending = authority.command({ kind: 'flightToggle' });
      }
      return;
    }
    if (flightInputActive() && event.code !== 'F3') {
      if (active && event.code === 'Escape') { releasePointer(); return; }
      if (active) event.preventDefault();
      if (active && !event.repeat && isFlightKey(event.code)) authority?.command({ kind: 'flightKey', code: event.code, down: true });
      if (active && !event.repeat && (event.code === 'Space' || event.code === 'ControlLeft' || event.code === 'ControlRight'))
        authority?.command({ kind: 'flightRelease', release: event.code === 'Space' ? 'bomb' : 'rocket' });
      return;
    }
    if (active && event.code === 'Home' && !event.altKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      if (event.repeat || restoringTacticalPointer) return;
      homePressed = true;
      homeLong = false;
      homeHold = setTimeout(() => {
        if (!active || !homePressed) return;
        homeLong = true;
        if (!tactical.active) enterTactical(true);
        tactical.toggleFree();
      }, 450);
      return;
    }
    if (tactical.active && inputCode(event.code) === settings.bindings.nightVision) {
      event.preventDefault();
      if (!event.repeat) toggleNightVision();
      return;
    }
    const tacticalDebug = tactical.active && (event.code === 'F2' || event.code === 'F3' || event.code === settings.bindings.stats);
    if ((tactical.active || restoringTacticalPointer) && !tacticalDebug) {
      if (event.code === 'Escape' && tactical.active) {
        event.preventDefault();
        if (tactical.free) tactical.stopFree();
        else leaveTactical(false);
      } else if (tactical.key(event.code, true)) event.preventDefault();
      return;
    }
    if (active && event.code === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      if (!event.repeat) {
        updateScoreboard();
        scoreboardAt = performance.now() + 250;
        scoreboard.hidden = false;
      }
      return;
    }
    if (active && event.code === 'F2' && !event.altKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      if (!event.repeat) {
        const enabled = rendering.toggleBotDebug();
        authority?.setBotDebug(enabled || tactical.active);
        if (enabled) combat.prepareStreetDebug(arena);
      }
      return;
    }
    if (active && (!match || match.isHost) && !event.ctrlKey && !event.altKey && !event.metaKey && event.code === 'KeyH') {
      event.preventDefault();
      if (!event.repeat) {
        squadMenu.hidden = !squadMenu.hidden;
        testVehicleStatus.hidden = true;
      }
      return;
    }
    if (active && !squadMenu.hidden && !event.ctrlKey && !event.altKey && !event.metaKey && /^Digit[1-5]$/.test(event.code)) {
      event.preventDefault();
      if (event.repeat) return;
      if (!match && map !== 'encounter') {
        const count = event.code === 'Digit3' ? 5 : 1;
        if (authority) {
          if (event.code === 'Digit1' || event.code === 'Digit3') authority.command({ kind: 'squads', team: 'friendly', count });
          if (event.code === 'Digit2' || event.code === 'Digit3') authority.command({ kind: 'squads', team: 'hostile', count });
          if (event.code === 'Digit4') authority.command({ kind: 'clearBots' });
        } else {
          if (event.code === 'Digit1' || event.code === 'Digit3') combat.addSquads(arena, 'friendly', count);
          if (event.code === 'Digit2' || event.code === 'Digit3') combat.addSquads(arena, 'hostile', count);
          if (event.code === 'Digit4') combat.clearBots();
        }
      }
      if (map !== 'encounter' && event.code === 'Digit5' && (!match || match.isHost) && !respawnAt && !loading && !fleet.occupied) {
        if (authority) {
          authority.command({ kind: 'spawnVehicle' });
          testVehicleStatus.hidden = false;
          testVehicleStatus.textContent = '请求调试车 · 靠近后按 F 上车';
          return;
        }
        const existing = testCrew?.vehicle;
        const vehicle = fleet.spawnTestVehicle();
        if (vehicle && vehicle !== existing) {
          testCrew = new Xm30Crew(vehicle, arena);
        }
        testVehicleStatus.hidden = false;
        testVehicleStatus.textContent = !vehicle ? '附近没有可停放 XM30 的空间'
          : vehicle === existing ? '已有一辆调试车在地图上' : '调试车已到位 · 靠近后按 F 上车';
      }
      return;
    }
    const code = inputCode(event.code);
    const action = (Object.keys(settings.bindings) as Action[]).find(key => settings.bindings[key] === code);
    if (active) event.preventDefault();
    if (active && event.code !== 'Escape') {
      if (event.altKey || event.metaKey) return;
      if (event.ctrlKey && code !== 'Control' && !(action && isMovementAction(action))) return;
    }
    if (action === 'stats' && (active || code === 'F3') || tactical.active && code === 'F3') {
      event.preventDefault();
      if (!event.repeat) stats.hidden = !stats.hidden;
      if (tactical.active) return;
    }
    if (active && !stats.hidden && !event.repeat) {
      if (event.code === 'F8') { diagnostics.cycleMode(); return; }
      if (event.code === 'F9') { diagnostics.toggleCapture(); return; }
      if (event.code === 'F10') { diagnostics.markOrExport(); return; }
      if (event.code === 'BracketRight' || event.code === 'BracketLeft') {
        const seconds = event.code === 'BracketRight' ? 60 : -60;
        if (authority) authority.command({ kind: 'skyOffset', seconds });
        else combat.environmentTime += seconds;
        renderLog.mark(event.code === 'BracketRight' ? '昼夜时间前进 60 秒' : '昼夜时间后退 60 秒');
        return;
      }
      if (event.code === 'F7') {
        skyRate = skyRate === 1 ? 10 : skyRate === 10 ? 60 : 1;
        authority?.command({ kind: 'skyRate', multiplier: skyRate });
        renderLog.mark(`昼夜速度 ${skyRate}×`);
        return;
      }
    }
    if (active && action === 'nightVision' && !event.repeat) toggleNightVision();
    if (active && action === 'upperAccessory' && !event.repeat && combat.armed) rendering.toggleUpperAccessory(combat.rifle.id);
    if (active && event.code === 'Escape') releasePointer();
    if (active && (code === 'KeyM' || code === 'KeyF')) {
      event.preventDefault();
      if (event.repeat) return;
      if (code === 'KeyM') {
        mapPanel.hidden = !mapPanel.hidden;
        clearInput();
        authority?.run(mapPanel.hidden);
      } else if (mapPanel.hidden && !respawnAt) {
        if (authority) { authority.command({ kind: 'ride' }); return; }
        const ride = fleet.occupied ?? fleet.nearest(player, Boolean(match && !match.isHost));
        ride?.toggle(player);
        combat.setPlayerVehicle(fleet.occupied);
        simulationInput.fireHeld = simulationInput.firePressed = false;
      }
      return;
    }
    if (!mapPanel.hidden) return;
    if (active && action === 'loadout') {
      event.preventDefault();
      if (!event.repeat && canChangeLoadout() && openLoadout) {
        editingLoadout = true;
        releasePointer();
        openLoadout();
      }
      return;
    }
    if (active && respawnAt) {
      if (action && (isMovementAction(action) || action === 'sprint' || action === 'kneel') || code === 'Space') {
        event.preventDefault();
        spectatorKeys.add(code === 'Space' ? 'up' : action!);
      }
      return;
    }
    const ride = fleet.occupied;
    if (active && ride && !ride.gunnerLocked) {
      if (event.code === 'Digit1' || event.code === 'Digit2') {
        const slot = event.code === 'Digit1' ? 0 : 1;
        if (authority) authority.command({ kind: 'gun', slot });
        else ride.selectedGun = slot;
        return;
      }
      if (event.code === 'PageUp' || event.code === 'PageDown') {
        if (!event.repeat && ride.gunnery) {
          const factor = event.code === 'PageUp' ? 2 : .5;
          if (authority) authority.command({ kind: 'gunZoom', factor });
          else ride.scopePower = MathUtils.clamp(ride.scopePower * factor, 2, 32);
        }
        return;
      }
    }
    if (active && !fleet.occupied && /^Digit[1-5]$/.test(event.code)) {
      if (!event.repeat) {
        applyInput({ kind: 'slot', slot: Number(event.code.at(-1)) - 1 });
        scope = 0;
        simulationInput.fireHeld = simulationInput.firePressed = false;
        reloadInput.clear();
      }
      return;
    }
    if (fleet.occupied && active && action && !isMovementAction(action)) return;
    if (active && !event.repeat && action === 'sprint') applyInput({ kind: 'sprint' });
    if (active && action === 'view' && !event.repeat) applyInput({ kind: 'view' });
    if (active && action === 'mark' && !event.repeat) {
      if (player.canAim) rendering.aimRay(player, sightOrigin, sightLine);
      else {
        sightOrigin.copy(rendering.camera.position);
        rendering.camera.getWorldDirection(sightLine);
      }
      if (authority) authority.command({ kind: 'mark', ray: { origin: sightOrigin, direction: sightLine } });
      else combat.markEnemy(arena, sightOrigin, sightLine, rendering.camera.far);
    }
    if (active && combat.armed && action === 'fireMode' && !event.repeat && combat.rifle.spec.selectable) {
      applyInput({ kind: 'fireMode' });
      simulationInput.fireHeld = simulationInput.firePressed = false;
    }
    if (active && (action === 'kneel' || action === 'prone')) {
      if (!event.repeat) applyInput({ kind: 'stance', stance: action === 'prone' ? 'prone' : 'kneeling' });
    }
    if (active && combat.armed && !isUtility(combat.rifle.id) && action === 'reload' && !event.repeat) reloadInput.press(performance.now());
    if (active && action === 'cover') {
      event.preventDefault();
      if (!event.repeat && !grapple.climbing) applyInput({ kind: 'cover', ray: sightLine, deploy: false });
    }
    if (active && !stats.hidden && !event.repeat) {
      if (event.code === 'Enter') resetRange();
    }
    if (active && action && isMovementAction(action)) {
      applyInput({ kind: 'move', action, down: true });
    }
  }, { capture: true, signal });
  window.addEventListener('keyup', event => {
    if (flightInputActive()) {
      if (isFlightKey(event.code)) authority?.command({ kind: 'flightKey', code: event.code, down: false });
      return;
    }
    if (event.code === 'Home' && homePressed) {
      event.preventDefault();
      homePressed = false;
      clearTimeout(homeHold);
      if (active && !homeLong) {
        if (tactical.active) leaveTactical(true);
        else enterTactical();
      }
      return;
    }
    if (tactical.active || restoringTacticalPointer) {
      if (tactical.key(event.code, false)) event.preventDefault();
      return;
    }
    if (event.code === 'Tab') scoreboard.hidden = true;
    if (active) event.preventDefault();
    const code = inputCode(event.code);
    if (code === 'Space') spectatorKeys.delete('up');
    for (const action of ['forward', 'back', 'left', 'right', 'sprint', 'kneel'] as const) {
      if (settings.bindings[action] === code) spectatorKeys.delete(action);
    }
    const reloadGesture = code === settings.bindings.reload ? reloadInput.release(performance.now()) : undefined;
    if (reloadGesture) {
      if (active && mapPanel.hidden && !fleet.occupied && reloadGesture === 'tap') {
        const previous = combat.rifle.reloadAt;
        if (benchmark?.manualInput && simulationProbe) simulationProbe.reload();
        else applyInput({ kind: 'reload' });
        if (previous === null && combat.rifle.reloadAt !== null) {
          sound.reload('start');
          combat.notifyBotSound(arena, audioPosition.set(arena.position.x, arena.position.y + 1, arena.position.z), 'friendly');
        }
      }
      hud.hideMagazine();
    }
    for (const action of movementActions) if (settings.bindings[action] === code) applyInput({ kind: 'move', action, down: false });
  }, { capture: true, signal });
  document.addEventListener('mousemove', event => {
    if (flightInputActive()) {
      if (active && mapPanel.hidden && (event.movementX || event.movementY))
        authority?.command({ kind: 'flightLook',
          dx: event.movementX * 2 / Math.max(1, canvas.clientWidth),
          dy: event.movementY * 2 / Math.max(1, canvas.clientHeight) });
      return;
    }
    if (tactical.active) { tactical.motion(event); return; }
    if (restoringTacticalPointer) return;
    if (!active || !mapPanel.hidden) return;
    if (respawnAt) {
      spectator.yaw -= event.movementX * controls.mouseRadians;
      spectator.pitch = MathUtils.clamp(spectator.pitch - event.movementY * controls.mouseRadians, -1.55, 1.55);
      return;
    }
    const vehicle = fleet.occupied;
    if (vehicle) {
      if (authority) latestLook = authority.command({ kind: 'look', dx: event.movementX, dy: event.movementY, zoom: 0 });
      vehicle.look(event.movementX, event.movementY, settings);
    }
    else {
      const optic = settings.optics[combat.rifle.id];
      const magnification = optics[optic].magnification;
      const opticalAim = combat.armed && optic !== 'iron' && player.atEyeView && player.canAim
        && (magnification === 1 || scope >= .48);
      applyInput({ kind: 'look', dx: event.movementX, dy: event.movementY, zoom: opticalAim ? magnification : 0 });
    }
  }, { signal });
  canvas.addEventListener('pointerleave', () => tactical.pointerAway(), { signal });
  window.addEventListener('wheel', event => {
    if (flightInputActive()) { event.preventDefault(); return; }
    if (tactical.active) { tactical.wheel(event); return; }
    if (restoringTacticalPointer) return;
    if (active && !scoreboard.hidden) {
      event.preventDefault();
      scoreboard.scrollTop += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scoreboard.clientHeight : 1);
      return;
    }
    if (!active || respawnAt || !mapPanel.hidden || event.deltaY === 0) return;
    event.preventDefault();
    if (fleet.occupied) {
      if (fleet.occupied.gunnery && !fleet.occupied.gunnerLocked) {
        const factor = event.deltaY < 0 ? 1.35 : 1 / 1.35;
        if (authority) authority.command({ kind: 'gunZoom', factor });
        else fleet.occupied.scopePower = MathUtils.clamp(fleet.occupied.scopePower * factor, 2, 32);
      }
      return;
    }
    applyInput({ kind: 'cycleWeapon', direction: event.deltaY });
    reloadInput.clear();
    scope = 0;
    simulationInput.fireHeld = simulationInput.firePressed = false;
  }, { passive: false, signal });
  document.addEventListener('mousedown', event => {
    if (flightInputActive()) {
      if (active && event.button === 0) {
        flightFiring = true;
        authority?.command({ kind: 'flightFire', down: true });
      }
      if (active && flight && event.button === 2) {
        event.preventDefault();
        flightFocused = !flightFocused;
      }
      return;
    }
    if (tactical.active) { tactical.down(event, rendering.camera, arena, fleet.vehicles); return; }
    if (restoringTacticalPointer) return;
    if (!active || respawnAt || !mapPanel.hidden) return;
    const ride = fleet.occupied;
    if (ride) {
      if (event.button === 2 && ride.kind === 'xm30') {
        if (ride.gunnerLocked) gunnerWarningUntil = performance.now() + 2400;
        else if (authority) authority.command({ kind: 'gunner', active: true });
        else ride.gunnery = true;
      }
      if (event.button === 0 && !ride.gunnerLocked) {
        if (authority) authority.command({ kind: 'fire', down: true });
        else simulationInput.fireHeld = true;
      }
      return;
    }
    if (event.button === 1) {
      event.preventDefault();
      if (settings.bindings.view === 'MouseMiddle') applyInput({ kind: 'view' });
    }
    if (event.button === 2) {
      event.preventDefault();
      applyInput({ kind: 'aim', down: true });
    }
    if (event.button === 0 && combat.armed && combat.rifle.id === 'bandage') {
      event.preventDefault();
      if (!grapple.climbing) {
        if (authority) {
          rendering.aimRay(player, sightOrigin, sightLine);
          authority.command({ kind: 'bandage', ray: { origin: sightOrigin, direction: sightLine } });
        } else startBandage();
      }
      return;
    }
    if (event.button === 0 && combat.armed && combat.rifle.id === 'designator') {
      event.preventDefault();
      rendering.aimRay(player, sightOrigin, sightLine);
      authority?.command({ kind: 'airDesignate', ray: { origin: sightOrigin, direction: sightLine } });
      return;
    }
    if (event.button === 0 && combat.armed && combat.rifle.id === 'grapple') {
      event.preventDefault();
      rendering.camera.getWorldDirection(sightLine);
      applyInput({ kind: 'cover', ray: sightLine, deploy: true });
      return;
    }
    if (event.button === 0 && !combat.armed) {
      event.preventDefault();
      if (performance.now() >= suonaAt) {
        sound.suona();
        suonaAt = performance.now() + 300;
      }
    } else if (event.button === 0 && combat.rifle.id === 'm67') {
      event.preventDefault();
      applyInput({ kind: 'primeGrenade' });
    } else if (event.button === 0 && (player.canFire || combat.rifle.id === 'repair')) {
      event.preventDefault();
      if (authority) {
        rendering.updateCamera(player, combat, 0, scope);
        publishWorkerAim();
        authority.command({ kind: 'fire', down: true });
        if (player.canFire && !isUtility(combat.rifle.id) && combat.rifle.ammo > 0 && combat.rifle.reloadAt === null
          && combat.explosiveCooldown === 0) predictedShot = { start: performance.now(), recoil: combat.rifle.spec.recoilPerShot * .35 };
      } else simulationInput.fireHeld = simulationInput.firePressed = true;
    }
  }, { signal });
  document.addEventListener('auxclick', event => { if (active && event.button === 1) event.preventDefault(); }, { signal });
  document.addEventListener('mouseup', event => {
    if (flightInputActive()) {
      if (event.button === 0) {
        flightFiring = false;
        authority?.command({ kind: 'flightFire', down: false });
      }
      return;
    }
    if (tactical.active || restoringTacticalPointer) {
      if (event.button === 1) tactical.endDrag();
      return;
    }
    if (event.button === 0) {
      authority?.command({ kind: 'fire', down: false });
      simulationInput.fireHeld = false;
      if (combat.grenadeArmed) simulationInput.tossGrenade = true;
    }
    if (event.button === 2) {
      applyInput({ kind: 'aim', down: false });
      authority?.command({ kind: 'gunner', active: false });
      if (fleet.occupied) fleet.occupied.gunnery = false;
      simulationInput.fireHeld = simulationInput.firePressed = false;
    }
  }, { signal });
  document.addEventListener('contextmenu', event => {
    if (active) event.preventDefault();
  }, { signal });
  window.addEventListener('resize', () => { if (active) rendering.resize(); }, { signal });

  rendering.watchGraphics(signal, event => {
    if (event === 'contextRestored') {
      enter.disabled = false;
      status.textContent = '画面已恢复，可以继续。';
      if (active) rendering.resize();
      return;
    }
    enter.disabled = true;
    releasePointer();
    status.textContent = event === 'deviceLost' ? '图形设备已断开，请返回主菜单重新加载地图。'
      : 'WebGL 上下文已丢失，正在等待浏览器恢复。';
  });
  const benchmarkYaw = player.yaw;
  const benchmarkInitial = benchmark && { player: { ...arena.spawn }, yaw: benchmarkYaw,
    bots: combat.targets.map(bot => ({
    id: bot.botId, x: bot.x, y: bot.y, z: bot.z, yaw: bot.yaw, team: bot.cqb.team, squad: bot.cqb.squadId,
  })) };
  let benchmarkFrameId = 0;
  const recordBotPoses = () => ({
    time: combat.time,
    position: { ...arena.position },
    bots: combat.targets.map(bot => ({
      x: bot.x, y: bot.y, z: bot.z, poseAt: bot.poseAt, poseInterval: bot.poseInterval,
      previous: { ...bot.previous }, next: { ...bot.next },
      shotUntil: bot.shotUntil, spottedUntil: bot.spottedUntil,
      aimPose: bot.cqb.aimPose, crouch: bot.cqb.crouch, sprint: bot.cqb.sprint,
      divePose: bot.cqb.divePose, seated: bot.cqb.seated, slidePose: bot.cqb.slidePose,
    })),
  });
  const botReplay: ReturnType<typeof recordBotPoses>[] = [];
  let replayStart: number | undefined;
  let probeFire = false;
  let probeFrames = 0;
  let pauseManualProbe: (() => void) | undefined;
  const workerEffectPoint = new Vector3();
  function applyWorkerEffect({ effect }: AuthorityEvent) {
    switch (effect.kind) {
      case 'airReport': if (!flightInputActive()) sound.airReport(audioPosition.copy(effect.position), Boolean(effect.ambient)); break;
      case 'jetPass': if (!flightInputActive()) sound.jetPass(audioPosition.copy(effect.position)); break;
      case 'tacticalMove': tactical.result(effect.request, effect.point); return;
      case 'shot': {
        const position = workerEffectPoint.copy(effect.position);
        if (effect.weapon === 'xm913') sound.cannonShot(position);
        else if (effect.weapon === 'm2qcb') sound.shot('akm', position);
        else sound.shot(effect.weapon, position, { local: effect.local && !tactical.active, lowMagazine: effect.lowMagazine && !tactical.active });
        if (effect.local) {
          predictedShot = undefined;
          spreadSample.angle = Math.random() * Math.PI * 2;
          spreadSample.radius = Math.sqrt(Math.random());
        }
        break;
      }
      case 'bullet': bulletSound(effect.cue, workerEffectPoint.copy(effect.position)); break;
      case 'foot':
        if (effect.local && !tactical.active) sound.foot(effect.crouched, effect.sprinting);
        else sound.botFoot(workerEffectPoint.copy(effect.position), effect.crouched, effect.sprinting);
        break;
      case 'hurt': sound.botHurt(workerEffectPoint.copy(effect.position)); break;
      case 'reload': if (!tactical.active) sound.reload(effect.finished ? 'finish' : 'start'); break;
      case 'empty': if (!tactical.active) sound.empty(); break;
      case 'death':
        predictedShot = undefined;
        if (flight) spectator.position.set(arena.position.x, arena.position.y + 2.2, arena.position.z);
        else spectator.position.copy(rendering.camera.position);
        spectator.yaw = player.yaw;
        spectator.pitch = player.pitch;
        break;
      case 'respawn': rendering.resetTemporalHistory(); spectatorKeys.clear(); break;
    }
  }

  function applyWorkerFrame(state: BattlefieldAuthorityFrame) {
    if (flight && !state.flight && state.flightExit && state.flightExit !== 'return') {
      flightMessage = state.flightExit === 'collision' ? '飞机触地或撞到障碍物 · 已返回地面角色'
        : '已抵达飞行区域边界 · 已返回地面角色';
      flightMessageUntil = performance.now() + 3500;
    }
    if (!state.flight) {
      flightFocused = flightFiring = false;
      flightAspect = 0;
    }
    flight = state.flight;
    patrol = state.airPatrol;
    flightAmmo = state.flightAmmo;
    airCooldown = state.airCooldown;
    if (flightPending !== undefined && state.lastInput >= flightPending) flightPending = undefined;
    applyBattlefieldAuthority(state, { arena, combat, player, fleet, kit, grapple, mortar: pushMortar }, !tactical.active && state.lastInput < latestLook);
    if (state.push) workerDistricts = state.push.preparing === undefined ? state.push.loaded : [...state.push.loaded, state.push.preparing];
    workerNetwork = state.network;
    if (workerNetwork) {
      testSeat = workerNetwork.seat;
      rideRequest = workerNetwork.ride;
    }
    if (campaign) campaign.won = state.campaignWon ?? false;
    chunk = state.chunk;
    respawnAt = state.respawnTick === undefined ? 0 : performance.now() + (state.respawnTick - state.tick) * controls.fixedStep * 1000;
    const old = new Map(workerCrews.map(crew => [crew.vehicle.authorityId, crew]));
    workerCrews = fleet.vehicles.filter(vehicle => vehicle.kind === 'xm30')
      .map(vehicle => old.get(vehicle.authorityId)?.vehicle === vehicle ? old.get(vehicle.authorityId)! : new Xm30Crew(vehicle, arena));
    const crewOf = (id?: number) => workerCrews.find(crew => crew.vehicle.authorityId === id);
    for (const vehicle of state.vehicles) {
      const crew = crewOf(vehicle.id);
      if (crew) for (let index = 0; index < crew.targets.length; index++) {
        const target = vehicle.targets?.[index];
        crew.targets[index] = target ? (crew.targets[index] ?? new Vector3()).copy(target) : undefined;
      }
    }
    simulation.escort = crewOf(state.vehicles.find(vehicle => vehicle.escort)?.id);
    testCrew = crewOf(state.vehicles.find(vehicle => vehicle.test)?.id);
  }

  if (authorityStartup) {
    waitingForAuthority = true;
    await progress?.(4, authorityStage);
    authority = await authorityStartup;
    waitingForAuthority = false;
    reportAuthorityFailure = error => {
      console.error(error);
      enter.disabled = true;
      releasePointer();
      renderLog.mark(error.message);
      status.textContent = `${error.message.replace(/\s+/g, ' ').slice(0, 240)}。请返回主菜单重新加载。`;
    };
    authority.command({ kind: 'playerName', name: combat.playerName });
    authority.consume(applyWorkerFrame, applyWorkerEffect);
    if (authority.failure) throw authority.failure;
  }

  const simulationProbe = map === 'push' && !match && benchmark?.createSimulationProbe
    ? await (async () => {
      await progress?.(4, '初始化模拟线程与首帧状态');
      return benchmark.createSimulationProbe!(settings, cleanup, { seed, environmentTime: environmentStart });
    })() : undefined;
  if (benchmark?.manualInput && simulationProbe) {
    pauseManualProbe = () => { probeFrames = 0; simulationProbe.pause(); };
  }
  const probeEventPoint = new Vector3();
  const onProbeEvent = (event: SimulationEvent) => {
    probeEventPoint.copy(event.point);
    if (event.kind === 'shot') enemyShot(probeEventPoint, event.weapon);
    else if (event.kind === 'launch') mortarLaunch(probeEventPoint);
    else bulletSound(event.cue, probeEventPoint);
  };
  simulationProbe?.apply(arena, combat, fleet, pushMortar, onProbeEvent);
  rendering.updateCamera(player, combat, 0);
  // Build the real spawn-view pipelines and upload actor buffers behind the loading screen.
  if (rendering.modern) {
    await progress?.(4, '预热出生视角和渲染资源');
    rendering.draw(combat, 0, 0, arena, undefined, false, false, false);
    if (simulationProbe && !benchmark?.manualInput) await rendering.waitForInitialGpuWork();
  }
  frame.resetClock();
  setFpsVisible();
  const simulationEffects: Parameters<BattlefieldSimulation['step']>[2] = {
    alive: () => !respawnAt,
    death,
    bandageReach: target => bandageReach(arena.position, target),
    applyBandage,
    foot: (crouched, sprinting) => tactical.active
      ? sound.botFoot(audioPosition.copy(arena.position), crouched, sprinting) : sound.foot(crouched, sprinting),
    botFoot: botFootSound,
    botHurt: botHurtSound,
    botShot: enemyShot,
    vehicleShot: (point, gun) => gun === 'xm913' ? sound.cannonShot(point) : sound.shot('akm', point),
    mortarLaunch,
    mortarImpact,
    bullet: bulletSound,
    grenade: () => {},
    shotPose() {
      rendering.updateCamera(player, combat, 0, scope);
      shotPose();
      return { origin: sightOrigin, muzzle, direction };
    },
    repairTarget() {
      rendering.updateCamera(player, combat, 0);
      return repairTarget();
    },
    playerShot(weapon, origin, _path, lowMagazine) {
      spreadSample.angle = Math.random() * Math.PI * 2;
      spreadSample.radius = Math.sqrt(Math.random());
      sound.shot(weapon, origin, { local: !tactical.active, lowMagazine: !tactical.active && lowMagazine });
    },
    reload: finished => sound.reload(finished ? 'finish' : 'start'),
    empty: () => sound.empty(),
    testVehicleDestroyed() { testCrew = testSeat = rideRequest = undefined; },
  };
  function tick(now: number) {
    if (loading) return;
    const dt = frame.begin(now);
    if (authority) {
      const pending = authority.pending;
      if (campaign && pending && (pending.chunk.x !== chunk.x || pending.chunk.z !== chunk.z)) {
        void travel(pending.chunk);
        return;
      }
      authority.consume(applyWorkerFrame, applyWorkerEffect);
      const sample = authority.debugSample;
      const visible = sample && (map !== 'random' || sample.chunk.x === chunk.x && sample.chunk.z === chunk.z) ? sample : undefined;
      rendering.setAuthorityBotDebug(visible?.routes ?? [], visible?.vehicles ?? [], visible?.player);
    }
    const measured = Boolean(benchmark && renderLog.recording);
    const benchmarkId = measured ? ++benchmarkFrameId : undefined;
    if (benchmarkId !== undefined) performance.mark(`perf:frame:${benchmarkId}:begin`);
    rendering.benchmarkFrameId = benchmarkId;
    if (benchmark) {
      simulationProbe?.apply(arena, combat, fleet, pushMortar, onProbeEvent);
      if (benchmark.manualInput) {
        const fire = simulationInput.fireHeld || simulationInput.firePressed;
        let shot: Parameters<SimulationProbe['input']>[6];
        if (fire && simulationProbe) {
          rendering.updateCamera(player, combat, 0, scope);
          shotPose(shotAnchor);
          const point = ({ x, y, z }: Vector3) => ({ x, y, z });
          shot = { anchor: point(shotAnchor), origin: point(sightOrigin), muzzle: point(muzzle), direction: point(direction) };
        }
        simulationProbe?.input('', player.yaw, player.pitch, fire, player.aiming, [...player.keys], shot, combat.activeSlot);
        simulationInput.firePressed = false;
      } else {
      if (replayStart !== undefined) {
        const replayStep = Math.floor(Math.max(0, now - replayStart) / (controls.fixedStep * 1000));
        const snapshot = botReplay[replayStep % botReplay.length];
        combat.time = snapshot.time;
        Object.assign(arena.position, snapshot.position);
        combat.targets.forEach((bot, index) => {
          const { aimPose, crouch, sprint, divePose, seated, slidePose, ...pose } = snapshot.bots[index];
          Object.assign(bot, pose);
          Object.assign(bot.cqb, { aimPose, crouch, sprint, divePose, seated, slidePose });
        });
      }
      const t = combat.time;
      const direction = (['right', 'left', 'forward', 'back'] as const)[Math.floor(t / 1.5) % 4];
      player.keys.clear();
      player.keys.add(direction);
      player.yaw = benchmarkYaw + .46 * Math.sin(t * Math.PI / 3);
      player.pitch = -.04 + .04 * Math.cos(t * Math.PI / 6);
      simulationProbe?.input(direction, player.yaw, player.pitch, probeFire || simulationInput.fireHeld, probeFire || player.aiming);
      }
    }
    if (authority && match) authority.command({ kind: 'network', network: { players: match.players, xm30: match.sharedXm30 } });
    if (loading) return;
    const pushIndex = combat.pushRound?.index;
    if (!authority && respawnAt && now >= respawnAt && (pushIndex === undefined || arena.layout.push!.loaded.includes(pushIndex))) respawn();
    if (respawnAt && mapPanel.hidden) {
      const { yaw, pitch } = spectator;
      flyForward.set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
      flyRight.set(Math.cos(yaw), 0, -Math.sin(yaw));
      fly.copy(flyForward).multiplyScalar(Number(spectatorKeys.has('forward')) - Number(spectatorKeys.has('back')));
      fly.addScaledVector(flyRight, Number(spectatorKeys.has('right')) - Number(spectatorKeys.has('left')));
      fly.y += Number(spectatorKeys.has('up')) - Number(spectatorKeys.has('kneel'));
      spectator.position.addScaledVector(fly.normalize(), dt * (spectatorKeys.has('sprint') ? 24 : 10));
    }
    frame.sampleInterval();

    arena.startPhysicsProfile(renderLog.recording);
    combat.beginCombatProfile(renderLog.recording);
    let simulationSteps = 0;
    const simulationProfile = renderLog.recording ? { bots: 0, projectiles: 0 } : undefined;
    const simulationStart = performance.now();
    if (!authority && !simulationProbe && replayStart === undefined && active && mapPanel.hidden && !campaign?.won && !combat.pushRound?.won) {
      frame.queueSimulation(dt);
      if (!guest && frame.stepReady) combat.beginBotNavigationFrame(renderLog.recording);
      while (frame.stepReady) {
        simulationSteps++;
        simulation.step({ arena, player, combat, fleet, grapple, kit, guest, skyRate,
          pushGuards, pushMortar, pushObserver: rendering.camera.position, testCrew,
          externalTestDriver: Boolean(match && (!match.isHost || testSeat)) }, simulationInput, simulationEffects, simulationProfile);
        frame.finishStep();
        if (benchmark?.replayBots && combat.targets.length === 80 && botReplay.length < 600)
          botReplay.push(recordBotPoses());
      }
    }
    const simulationFrameMs = performance.now() - simulationStart;
    const magnification = optics[settings.optics[combat.rifle.id]].magnification;
    const canUseScope = active && !tactical.active && !respawnAt && combat.armed && mapPanel.hidden && !fleet.occupied && player.firstPerson && magnification > 1;
    const scopeRequested = canUseScope && player.canAim && combat.rifle.reloadAt === null;
    scope = MathUtils.clamp(scope + dt * (scopeRequested ? 1 / 0.48 : -1 / 0.22), 0, 1);
    if (!canUseScope) scope = 0;
    const workerTick = authority?.latest;
    const alpha = workerTick ? MathUtils.clamp((performance.timeOrigin + now - workerTick.newTime) / (controls.fixedStep * 1000), 0, 1)
      : simulationProbe?.alpha ?? frame.interpolation;
    const cameraStart = measured ? performance.now() : 0;
    const predictedRecoil = predictedShot ? predictedShot.recoil * MathUtils.clamp(1 - (now - predictedShot.start) / 45, 0, 1) : 0;
    if (tactical.active) tactical.updateCamera(arena, dt);
    if (flight) {
      const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
      if (aspect !== flightAspect || flightFocused !== flightViewFocused) {
        flightAspect = aspect;
        flightViewFocused = flightFocused;
        authority?.command({ kind: 'flightView', aspect, focus: flightFocused });
      }
    }
    const aircraftCamera = aircraft?.update(flight ?? patrol, arena.layout.worldOrigin ?? { x: 0, z: 0 }, alpha, dt, flightFocused);
    const flightCamera = flight ? aircraftCamera : undefined;
    rendering.setFlightVelocity(flight ? flightObserver(flight, controls.fixedStep) : undefined);
    document.documentElement.classList.toggle('battlefield-flight', flight !== undefined);
    flightHud.hidden = !active || !aircraft || !mapPanel.hidden || tactical.active;
    if (!flightHud.hidden) {
      const text = flight ? `A-10 · ${Math.round(flight.speed * 3.6)} km/h · 高度 ${Math.round(flight.pose.y)} m · 离地 ${Math.round(flight.clearance)} m · 油门 ${Math.round(flight.throttle * 100)}% · 机炮 ${flightAmmo}\n鼠标 航向 · W/S 油门 · A/D 滚转 · Q/E 偏航 · 右键 3.5× 聚焦 · 空格/Ctrl 挂载 · F6 返回`
        : now < flightMessageUntil ? flightMessage : combat.rifle.id === 'designator'
          ? airCooldown ? `空中支援冷却 · ${Math.ceil(airCooldown)} 秒` : '左键指示目标 · F6 接管飞机'
          : 'F6 · A-10 飞行测试';
      if (flightHud.textContent !== text) flightHud.textContent = text;
    }
    rendering.updateCamera(player, combat, dt, scope, alpha,
      flightCamera ?? (tactical.active ? tactical.pose : respawnAt ? spectator : undefined), predictedRecoil);
    flightAim.hidden = flightNose.hidden = true;
    if (flight?.aim && aircraft && !flightHud.hidden) {
      const camera = rendering.camera;
      camera.updateMatrixWorld();
      const place = (element: HTMLElement, yaw: number, pitch: number) => {
        const level = Math.cos(pitch);
        flightMarker.set(-Math.sin(yaw) * level, Math.sin(pitch), -Math.cos(yaw) * level)
          .transformDirection(camera.matrixWorldInverse);
        flightMarker.z = Math.min(-.12, flightMarker.z);
        flightMarker.applyMatrix4(camera.projectionMatrix);
        element.style.left = `${50 + 50 * MathUtils.clamp(flightMarker.x, -.94, .94)}%`;
        element.style.top = `${50 - 50 * MathUtils.clamp(flightMarker.y, -.92, .92)}%`;
        element.hidden = false;
      };
      flightAim.style.left = `${50 + 50 * flight.aim.x}%`;
      flightAim.style.top = `${50 - 50 * flight.aim.y}%`;
      flightAim.hidden = false;
      const nose = flightMarker.set(0, 0, -1).applyQuaternion(aircraft.root.quaternion);
      place(flightNose, Math.atan2(-nose.x, -nose.z), Math.atan2(nose.y, Math.hypot(nose.x, nose.z)));
    }
    const mounted = fleet.occupied;
    boreHud.hidden = true;
    if (active && mounted && !mounted.gunnerLocked && !mounted.gunnery && !tactical.active && mapPanel.hidden) {
      const index = mounted.selectedGun;
      const gun = mounted.crew[index];
      const yaw = gun.yaw + gun.recoilYaw, pitch = gun.pitch + gun.recoil;
      boreDirection.set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
      vehicleGunOrigin(mounted, index, boreOrigin).addScaledVector(boreDirection, index ? 1.2 : 2.7);
      const depth = arena.shotDistance(boreOrigin, boreDirection, 650, mounted.collider.handle) ?? 650;
      rendering.camera.updateMatrixWorld();
      borePoint.copy(boreOrigin).addScaledVector(boreDirection, depth).project(rendering.camera);
      if (Math.abs(borePoint.x) < 1 && Math.abs(borePoint.y) < 1 && borePoint.z > -1 && borePoint.z < 1) {
        boreHud.hidden = false;
        boreHud.style.left = `${(borePoint.x + 1) * 50}%`;
        boreHud.style.top = `${(1 - borePoint.y) * 50}%`;
      }
    }
    sound.listen(rendering.camera);
    sound.aircraft(flight?.throttle, Boolean(flight && flightFiring && flightAmmo > 0));
    if (tactical.active) {
      rendering.camera.updateMatrixWorld();
      tacticalVisibility.update(arena, combat.targets, fleet.vehicles, now, combat.health.hp > 0
        ? { ...arena.position, y: arena.position.y + stanceMotion[player.stance].aimHeight + .24 } : undefined, match?.players.flatMap(peer => {
        const pose = peer.pose;
        if (!pose || pose.hp <= 0 || map === 'random' && (pose.chunkX !== chunk.x || pose.chunkZ !== chunk.z)) return [];
        return [{ x: pose.x, y: pose.y + 1.6, z: pose.z }];
      }));
      tactical.updateBadges(rendering.camera, combat.targets, fleet.vehicles, alpha, combat.time + alpha * controls.fixedStep,
        Boolean(authority && (!match || match.isHost)), Boolean(authority),
        { position: arena.position, name: username || "玩家", hp: combat.health.hp, maxHp: combat.health.maxHp,
          shield: combat.health.shield, maxShield: combat.health.maxShield }, tacticalVisibility.visibleSquads);
      rendering.setTacticalVisibility(tacticalVisibility.visibleSquads);
      rendering.setTacticalSelection(tactical.debugSelection(now));
      if ((map === 'push' || map === 'cityplan' || map === 'elimination') && authority && now >= tacticalObserverAt) {
        tacticalObserverAt = now + 200;
        const { x, y, z } = map === 'push' ? tactical.observationPoint : tactical.groundObservation(arena);
        const camera = tactical.pose.position;
        authority.command({ kind: 'tacticalObserver', point: { x, y, z },
          camera: { x: camera.x, y: camera.y, z: camera.z } });
      }
    }
    if (authority && !tactical.active && !flightInputActive() && !respawnAt && mapPanel.hidden) publishWorkerAim();
    const cameraAndAnimationMs = measured ? performance.now() - cameraStart : 0;
    if (active && !flightInputActive() && mapPanel.hidden && !fleet.occupied && combat.armed && combat.rifle.id === 'm67' && player.aiming) {
      if (now >= grenadePreviewAt) {
        grenadeDirection.set(-Math.sin(player.yaw) * Math.cos(player.pitch), Math.sin(player.pitch),
          -Math.cos(player.yaw) * Math.cos(player.pitch));
        rendering.setGrenadePreview(combat.grenadePreview(arena, grenadeDirection));
        grenadePreviewAt = now + 40;
      }
    } else {
      grenadePreviewAt = 0;
      rendering.setGrenadePreview();
    }
    if (active && aircraft && !flightInputActive() && combat.armed && combat.rifle.id === 'designator'
      && mapPanel.hidden && !fleet.occupied && !tactical.active && player.aiming) {
      rendering.aimRay(player, sightOrigin, sightLine);
      rendering.barrelRay(muzzle, laserDirection);
      const range = arena.shotDistance(sightOrigin, sightLine, combat.rifle.spec.range);
      rendering.setPlayerLaser(muzzle, laserEnd.copy(sightOrigin).addScaledVector(sightLine, range ?? combat.rifle.spec.range));
    } else if (active && !flightInputActive() && combat.armed && mapPanel.hidden && !fleet.occupied && rendering.upperAccessoryEnabled(combat.rifle.id) && settings.attachments[combat.rifle.id]?.laser) {
      if (player.canAim) {
        shotPose();
        combat.shotDirection(arena, sightOrigin, direction, muzzle, laserDirection);
      } else rendering.barrelRay(muzzle, laserDirection);
      const range = combat.rifle.spec.range;
      const stop = combat.sightDistance(arena, muzzle, laserDirection, range) ?? range;
      rendering.setPlayerLaser(muzzle, laserEnd.copy(muzzle).addScaledVector(laserDirection, stop));
    } else rendering.setPlayerLaser();
    if (active && !flightInputActive() && combat.armed && mapPanel.hidden && !fleet.occupied && rendering.upperAccessoryEnabled(combat.rifle.id) && settings.attachments[combat.rifle.id]?.flashlight) {
      rendering.barrelRay(muzzle, laserDirection);
      rendering.setFlashlight(muzzle, laserDirection);
    } else rendering.setFlashlight();
    hud.updateNightVision(active && mapPanel.hidden, combat, rendering, settings);
    updateCheckpoint();
    hud.updateKillFeed(combat, active && mapPanel.hidden);
    const vehicle = fleet.occupied;
    sound.updateVehicles(arena, fleet, vehicle, simulation.escort?.vehicle, tactical.active);
    if (!mapPanel.hidden) {
      const origin = arena.layout.worldOrigin;
      if (flight && origin) drawMap(flight.pose.x - origin.x, flight.pose.z - origin.z, flight.pose.yaw, true);
      else drawMap(arena.position.x, arena.position.z, vehicle?.yaw ?? player.yaw);
    }
    hud.update({ arena, player, combat, fleet, rendering, settings, kit, grapple, now, active,
      visible: active && mapPanel.hidden, scope, magnification, viewportHeight: canvas.clientHeight, respawnAt,
      gunnerWarningUntil, inMatch: Boolean(match), reservedVehicle: testSeat ? testCrew?.vehicle : undefined,
      rideRequest: Boolean(rideRequest), checkingMagazine: reloadInput.checkingMagazine(now),
      repairTarget, canChangeLoadout });
    frame.render({
      rendering, combat, arena, log: renderLog, now, dt, active, chunk, skyRate,
      simulationFrameMs, simulationSteps, botStepMs: simulationProfile?.bots ?? 0, projectileMs: simulationProfile?.projectiles ?? 0, stats, fpsHud, performanceHud,
      interpolationOverride: authority || simulationProbe ? alpha : undefined, simulationProbe: workerTick ?? simulationProbe?.snapshot(),
      flight: renderLog.recording && flight ? { speed: flight.speed, clearance: flight.clearance,
        focused: flightFocused, firing: flightFiring, ammo: flightAmmo } : undefined,
      benchmark: benchmarkId === undefined ? undefined : { id: benchmarkId, cameraAndAnimationMs,
        playerPosition: [arena.position.x, arena.position.y, arena.position.z],
        aliveBots: combat.targets.filter(bot => bot.health.hp > 0).length },
      beforeDraw: () => {
        if (match) {
          const { x, y, z } = arena.position;
          match.update(now, { x, y, z, yaw: player.bodyYaw, pitch: player.pitch, gait: player.gait, stride: player.stride,
            pose: player.pose, prone: player.pronePose, seated: player.seatedPose, sprint: player.sprintBlend, hp: combat.health.hp,
            ...(map === 'random' ? { chunkX: chunk.x, chunkZ: chunk.z } : {}), area: vehicleArea(),
            xm30: workerNetwork?.xm30, battle: workerNetwork?.battle, shots: workerNetwork?.shots,
            mark: workerNetwork?.mark, aid: workerNetwork?.aid, ride: workerNetwork?.ride });
          const visiblePlayers = map === 'random' ? match.players.filter(peer => peer.pose?.chunkX === chunk.x && peer.pose?.chunkZ === chunk.z) : match.players;
          rendering.drawMatchPlayers(testSeat ? visiblePlayers.filter(peer => peer.id !== testSeat?.player) : visiblePlayers, dt, combat.time, map);
        }
        if (pushMortar) pushMortarVisuals?.update(pushMortar.mortars, pushMortar.shells, combat.time);
        if (authority) return workerCrews;
        if (pushGuards) return [...(simulation.escort ? [simulation.escort] : []), ...pushGuards.crews];
        return simulation.escort;
      },
      afterDraw: () => {
        if (!scoreboard.hidden && now >= scoreboardAt) {
          updateScoreboard();
          scoreboardAt = now + 250;
        }
      },
      afterBudget: () => {
        if (simulationProbe && ++probeFrames === 2) simulationProbe.start();
      },
    });
  }

  await progress?.(5, '地图就绪');
  return { rendering, play, restartLife, setFpsVisible, dispose, benchmark: benchmark && {
    initial: benchmarkInitial,
    start() {
      active = true;
      clearInput();
      overlay.hidden = true;
      canvas.hidden = false;
      document.documentElement.classList.add('battlefield-active');
      frame.resetClock();
      rendering.resize();
      rendering.setFrameLoop(tick);
    },
    record() {
      if (benchmark.replayBots) {
        if (botReplay.length < 60 || combat.targets.length !== 80)
          throw Error('BOT replay requires at least 60 recorded steps and a full 80-BOT roster');
        replayStart = performance.now();
        frame.resetSimulation();
      }
      renderLog.start(captureMetadata());
    },
    stop() {
      rendering.setFrameLoop(null);
      simulationProbe?.stop();
      return renderLog.snapshot();
    },
    async exercise() {
      async function until(label: string, condition: () => boolean, timeout: number) {
        const deadline = performance.now() + timeout;
        while (!condition()) {
          if (document.hidden || performance.now() >= deadline) throw new Error(`Behavior check stalled: ${label}`);
          await new Promise(requestAnimationFrame);
        }
      }
      const entry = { ...arena.position };
      await until('player movement', () => Math.hypot(arena.position.x - entry.x, arena.position.z - entry.z) > .2, 6000);
      const moved = { ...arena.position };
      if (simulationProbe) {
        const before = simulationProbe.snapshot()!;
        probeFire = true;
        try {
          await until('worker weapon fire', () => (simulationProbe.snapshot()?.userShots ?? 0) > before.userShots, 5000);
        } catch (error) {
          throw Error(`${error}: ${JSON.stringify({ before, after: simulationProbe.snapshot() })}`);
        } finally { probeFire = false; }
        const after = simulationProbe.snapshot()!;
        return { map, entry, moved, before, after, active, hidden: document.hidden };
      }
      const ammoBefore = combat.rifle.ammo;
      player.setAiming(true);
      simulationInput.fireHeld = simulationInput.firePressed = true;
      try { await until('normal weapon fire', () => combat.rifle.ammo < ammoBefore, 5000); }
      finally { simulationInput.fireHeld = simulationInput.firePressed = false; player.setAiming(false); }
      const ammoAfter = combat.rifle.ammo;
      // Set up the death stimulus and let the live tick run its own death and respawn paths.
      combat.health.hp = 0;
      await until('death', () => respawnAt > 0 && combat.corpses.some(corpse => corpse.player), 5000);
      await until('automatic respawn', () => respawnAt === 0 && combat.health.hp > 0, 23000);
      const respawned = { position: { ...arena.position }, health: combat.health.hp };
      if (campaign) {
        const next = campaign.nextChunk(chunk, { x: 249.7, y: 0, z: 0 });
        if (!next) throw new Error('Behavior check did not find the east exit');
        await travel(next);
        await until('adjacent city', () => !loading && chunk.x === next.x && chunk.z === next.z, 5000);
      }
      return { map, entry, moved, ammoBefore, ammoAfter, respawned, chunk, active, hidden: document.hidden };
    },
  } };
}
