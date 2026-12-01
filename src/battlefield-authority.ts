import { Vector3 } from 'three';
import { createArena, type Arena } from './arena';
import { BandageKit } from './bandage-kit';
import { BattlefieldInput, type BattlefieldCommand } from './battlefield-input';
import { BattlefieldSimulation } from './battlefield-simulation';
import { BattlefieldAuthorityMatch, type AuthorityMatchInput, type AuthorityMatchSetup } from './battlefield-authority-match';
import { EncounterRound, CheckpointRound, CityCampaign, insideCheckpoint } from './checkpoint';
import type { CityChunk } from './cqb';
import { RangeCombat, type Enemy } from './combat';
import { bandage, battlefieldLoadout, controls, type Loadout, type MapId, type VehicleWeapon, type WeaponId, view, vitality, weapons } from './config';
import { Grapple } from './grapple';
import { checkpointEscortDelay, escortVehicle, cityVehicleYaw } from './mode-equipment';
import { Player } from './player';
import { applyPlayerDeath, resetPlayerLife } from './player-life';
import { resolveMuzzleClearance, traceRepairTarget, type PlayerShotPose } from './player-shot';
import { PushRound } from './push';
import { advancePushDistrict, nextPushDistrictToLoad, preparePushDistrictNavigation } from './push-district-simulation';
import { PushGuardFleet } from './push-guard-fleet';
import { PushMortar } from './push-mortar';
import type { Settings } from './settings';
import { Fleet, type Transport } from './transport';
import { vehicleSpecs } from './vehicle-spec';
import { TacticalPlayer } from './tactical-player';
import type { TacticalUnit } from './tactical-view';
import { Xm30Crew } from './xm30';
import { AirPatrol, airCannonCapacity, airCannonRate, isFlightKey, TestFlight, type FlightExit, type FlightKey, type FlightRelease } from './test-flight';
import { cityBattleAttention } from './city-battlefield';
import { EliminationRound } from './elimination';
import { createCityPlan } from './city-plan';
import { createRegionalWorld } from './regional-world';
import { RegionalSurface } from './regional-surface';

type Point = Pick<Vector3, 'x' | 'y' | 'z'>;
type Ray = { origin: Point; direction: Point };
type Aim = { position: Point; camera: Point; shot: PlayerShotPose; repair: PlayerShotPose; headOffset?: Point; chase?: Point; eyeView: boolean };
type SimpleCommand = { [Kind in 'ride' | 'restartLife' | 'reset' | 'spawnVehicle' | 'clearBots']: { kind: Kind } }[
  'ride' | 'restartLife' | 'reset' | 'spawnVehicle' | 'clearBots'];
export type AuthorityCommand = BattlefieldCommand
  | { kind: 'flightToggle' }
  | { kind: 'flightKey'; code: FlightKey; down: boolean }
  | { kind: 'flightLook'; dy: number; dx?: number }
  | { kind: 'flightView'; aspect: number; focus: boolean }
  | { kind: 'flightRelease'; release: FlightRelease }
  | { kind: 'flightFire'; down: boolean }
  | { kind: 'airDesignate'; ray: Ray }
  | { kind: 'camera'; aim: Aim }
  | { kind: 'network'; network: AuthorityMatchInput }
  | { kind: 'settings'; settings: Settings }
  | { kind: 'fire'; down: boolean }
  | SimpleCommand
  | { kind: 'bandage' | 'mark'; ray: Ray }
  | { kind: 'gunner'; active: boolean }
  | { kind: 'gun'; slot: number }
  | { kind: 'gunZoom'; factor: number }
  | { kind: 'squads'; team: 'friendly' | 'hostile'; count: number }
  | { kind: 'squadOrder'; team: 'friendly' | 'hostile'; squad: number; order?: import('./squad-first').SquadOrder }
  | { kind: 'tacticalMove'; unit: TacticalUnit; point: Point; request: number; building?: boolean }
  | { kind: 'playerName'; name: string }
  | { kind: 'tacticalSelection'; squad?: number }
  | { kind: 'tacticalObserver'; point?: Point; camera?: Point }
  | { kind: 'tacticalPlayer'; active: boolean }
  | { kind: 'skyOffset'; seconds: number }
  | { kind: 'skyRate'; multiplier: number };

export type AuthorityEffect =
  | { kind: 'airReport'; position: Point; ambient?: boolean }
  | { kind: 'jetPass'; position: Point }
  | { kind: 'shot'; weapon: WeaponId | VehicleWeapon; position: Point; local?: boolean; lowMagazine?: boolean }
  | { kind: 'bullet'; cue: 'pass' | 'impact' | 'blast'; position: Point }
  | { kind: 'foot'; crouched: boolean; sprinting: boolean; position: Point; local?: boolean }
  | { kind: 'hurt'; position: Point }
  | { kind: 'reload'; finished: boolean }
  | { kind: 'tacticalMove'; request: number; point?: Point }
  | { kind: 'empty' | 'death' | 'respawn' };

const point = ({ x, y, z }: Point): Point => ({ x, y, z });
const cityEntryYaw = cityVehicleYaw;

// The Worker owns gameplay state. Keep client snapshots and command handling in sync with changes here.
export class BattlefieldAuthority {
  private tacticalObserver?: Point;
  private tacticalCamera?: Point;
  private cityTactics?: ReturnType<typeof cityBattleAttention>;
  private readonly tacticalReplies = new Map<number, { expires: number; fail: () => void }>();
  private readonly tacticalPlayer = new TacticalPlayer();
  private tacticalAimPosition?: Point;
  playerDebugRoute() {
    if (this.tacticalPlayer.active && this.alive() && !this.fleet.occupied) return this.tacticalPlayer.debug(this.arena.position);
  }
  vehicleDebugRoutes() {
    const crews = new Set([this.simulation.escort, this.testCrew,
      ...(this.pushGuards?.crews ?? []), ...this.simulation.orderedCrews.values()]);
    return [...crews].flatMap(crew => crew && !crew.vehicle.destroyed ? [crew.debugRoute(this.combat)] : []);
  }
  readonly combat = new RangeCombat();
  readonly kit = new BandageKit();
  readonly grapple = new Grapple();
  readonly simulation = new BattlefieldSimulation();
  readonly campaign?: CityCampaign;
  flight?: TestFlight;
  private distantGroundBattle = false;
  flightExit?: FlightExit;
  airPatrol?: AirPatrol;
  flightAmmo = airCannonCapacity;
  private airFire = false;
  private airCadence = 0;
  readonly pushGuards?: PushGuardFleet;
  readonly mortar?: PushMortar;
  readonly match?: BattlefieldAuthorityMatch;
  testCrew?: Xm30Crew;
  chunk: CityChunk = { x: 0, z: 0 };
  player: Player;
  fleet: Fleet;
  tick = 0;
  respawnTick?: number;
  private closed = false;
  private readonly input = new BattlefieldInput();
  private readonly fire = { fireHeld: false, firePressed: false, tossGrenade: false };
  private aim?: Aim;
  private skyRate = 1;
  private readonly shot = { origin: new Vector3(), muzzle: new Vector3(), direction: new Vector3() };
  private readonly anchor = new Vector3();
  private readonly poseOffset = new Vector3();
  private readonly shotTravel = new Vector3();
  private readonly rayOrigin = new Vector3();
  private readonly rayDirection = new Vector3();
  private readonly aidRay = new Vector3();
  private readonly aidOrigin = new Vector3();
  private readonly districts = new Map<number, { patch: Arena['layout']; collision: ReturnType<Arena['prepareScenery']> }>();
  private districtJobs?: { index: number; jobs: Generator<unknown> };
  get preparingDistrict() { return this.districtJobs?.index; }
  private storedEscort?: { chunk: string; hp: number; x: number; z: number; yaw: number };
  private regionalWorld?: ReturnType<typeof createRegionalWorld>;
  private regionalSurface?: RegionalSurface;

  private constructor(public arena: Arena, readonly settings: Settings, private readonly seed: string, private readonly environmentTime: number,
    private readonly emit: (event: AuthorityEffect) => void, match?: AuthorityMatchSetup) {
    this.player = new Player(arena, settings);
    if (match) this.match = new BattlefieldAuthorityMatch(match, this);
    this.fleet = new Fleet(arena);
    this.combat.setVehicleRoster(this.fleet.vehicles);
    this.setLoadout(settings.loadout);
    this.combat.environmentTime = environmentTime;
    this.campaign = arena.map === 'random' && !arena.layout.townBattle ? new CityCampaign(seed, arena.layout.plannedCampaign) : undefined;
    if (arena.map === 'push') {
      this.mortar = new PushMortar(arena);
      this.pushGuards = new PushGuardFleet();
    }
    this.setupRound();
    this.prepareAirTerrain();
  }

  private prepareAirTerrain() {
    const { plannedGround, worldOrigin, terrain, size } = this.arena.layout;
    if (this.match || !plannedGround || !worldOrigin || !terrain) return;
    if (this.regionalWorld?.city.seed !== plannedGround.worldSeed)
      this.regionalWorld = plannedGround.fixedRegion?.world ?? createRegionalWorld(createCityPlan(plannedGround.worldSeed));
    const surface = this.regionalSurface = new RegionalSurface(this.regionalWorld, worldOrigin, terrain);
    surface.prepareRoofs();
    this.combat.airTerrainImpact = (origin, direction, range) => {
      const belowSurface = (distance: number) => {
        const x = origin.x + direction.x * distance, z = origin.z + direction.z * distance;
        if (Math.abs(x) <= size.length / 2 && Math.abs(z) <= size.width / 2) return false;
        return origin.y + direction.y * distance <= surface.impactHeight(x + worldOrigin.x, z + worldOrigin.z);
      };
      const steps = Math.max(1, Math.ceil(range / 3));
      for (let i = 1; i <= steps; i++) {
        let high = range * i / steps;
        if (!belowSurface(high)) continue;
        let low = range * (i - 1) / steps;
        for (let refinement = 0; refinement < 6; refinement++) {
          const middle = (low + high) / 2;
          if (belowSurface(middle)) high = middle;
          else low = middle;
        }
        return high;
      }
      return null;
    };
  }

  static async create(map: MapId, seed: string, settings: Settings, environmentTime: number,
    emit: (event: AuthorityEffect) => void, progress: (message: string) => void, match?: AuthorityMatchSetup) {
    progress('建立模拟碰撞世界');
    const arena = await createArena(map, seed, undefined, progress);
    let world: BattlefieldAuthority | undefined;
    try {
      progress('配置班组、载具和区域地形');
      world = new BattlefieldAuthority(arena, settings, seed, environmentTime, emit, match);
      if (map === 'push') {
        const { generatePushChunk } = await import('./push-map');
        const { layout } = arena, data = layout.push!;
        const plan = { ...layout, push: { ...data, previews: [] }, solids: [], blocks: [], buildings: [],
          architecture: [], interiors: [], sites: [], stairs: [], windows: [], streetProps: [] };
        for (const index of data.entries.keys()) {
          if (data.loaded.includes(index)) continue;
          progress(`准备权威街区 ${index + 1}`);
          const patch = generatePushChunk(plan, index);
          const collision = arena.prepareScenery(patch);
          for (const _ of collision.prepare()) { /* Allocate Rapier shapes during loading. */ }
          world.districts.set(index, { patch, collision });
        }
        progress('准备街道导航');
        preparePushDistrictNavigation(arena, world.combat, [...world.districts.values()]);
      } else if (arena.layout.elimination) world.combat.refreshNavigation(arena);
      else if (!world.match?.guest) world.combat.prepareNavigation(arena);
      return world;
    } catch (error) {
      if (world) world.dispose();
      else arena.dispose();
      throw error;
    }
  }

  private setupRound() {
    const { arena, combat, fleet } = this;
    const checkpoints = arena.layout.checkpoints;
    if (checkpoints) combat.checkpoint = arena.map === 'push' ? new PushRound(checkpoints, arena.spawn)
      : arena.map === 'encounter' ? new EncounterRound(checkpoints)
        : arena.layout.elimination ? new EliminationRound(checkpoints)
        : this.campaign?.round(this.chunk, checkpoints) ?? new CheckpointRound(checkpoints);
    if (arena.layout.elimination && !this.match?.guest) {
      for (const [index, point] of arena.layout.elimination.friendly.entries()) {
        if (index % 4 !== 0) continue;
        const yaw = Math.atan2(point.x, point.z);
        const spawn = [14, -14, 22, -22].map(offset => ({
          x: point.x + Math.cos(yaw) * offset, z: point.z - Math.sin(yaw) * offset,
        })).find(p => Math.max(Math.abs(p.x), Math.abs(p.z)) < 742 && arena.ground(p.x, p.z) > .2
          && arena.canPlaceVehicle(p.x, p.z, yaw, 'xm30'));
        if (!spawn) continue;
        const vehicle = fleet.add('xm30', spawn.x, spawn.z, yaw);
        const crew = new Xm30Crew(vehicle, arena);
        crew.infantryEscort = true;
        this.simulation.orderedCrews.set(vehicle, crew);
      }
    }
    if (!this.match?.guest) combat.seedCitySquads(arena);
    const escort = arena.map === 'push' ? fleet.vehicles.find(vehicle => vehicle.kind === escortVehicle) : undefined;
    this.simulation.escort = escort && new Xm30Crew(escort, arena);
    this.simulation.escortSpawnAt = arena.map === 'random' ? checkpointEscortDelay : arena.map === 'push' && !escort ? 0 : undefined;
    if (arena.map !== 'cqb') this.player.bodyYaw = this.player.yaw = cityEntryYaw;
  }

  private clearInput() {
    this.player.clearInput();
    if (this.fleet.occupied) this.fleet.occupied.gunnery = false;
    this.clearFire();
  }

  clearFire() { this.fire.fireHeld = this.fire.firePressed = this.fire.tossGrenade = false; }

  private reset() {
    this.cityTactics = undefined;
    this.flight = undefined;
    this.flightExit = undefined;
    this.airPatrol = undefined;
    this.airFire = false;
    this.flightAmmo = airCannonCapacity;
    for (const pending of this.tacticalReplies.values()) pending.fail();
    const { arena, combat, kit, grapple, fleet } = this;
    this.respawnTick = undefined;
    this.tacticalPlayer.release(this.combat);
    this.clearInput();
    kit.reset();
    grapple.reset();
    this.mortar?.reset();
    this.pushGuards?.reset();
    this.storedEscort = undefined;
    this.testCrew = undefined;
    this.match?.clearVehicle();
    combat.reset();
    combat.environmentTime = this.environmentTime;
    if (arena.layout.push) arena.setSpawn(arena.layout.push.entries[0]);
    if (!this.match) arena.randomizeSpawn();
    fleet.reset();
    this.simulation.orderedCrews.clear();
    this.player.reset();
    this.setupRound();
    if (arena.layout.push) combat.refreshNavigation(arena);
  }

  setLoadout(loadout: Loadout) {
    this.combat.setLoadout(battlefieldLoadout(this.arena.map, loadout));
    this.grapple.ready = true;
    this.kit.use = undefined;
  }

  command(command: AuthorityCommand) {
    const { arena, player, combat, fleet, kit, grapple } = this;
    const vehicle = fleet.occupied;
    switch (command.kind) {
      case 'flightToggle': {
        if (arena.map === 'encounter') return;
        if (this.flight) {
          this.airPatrol?.adopt(this.flight.snapshot().pose);
          this.flight = undefined;
          this.airFire = false;
          this.flightExit = 'return';
          return;
        }
        const { plannedGround, terrain, worldOrigin, size } = arena.layout;
        if (this.match || !(plannedGround || arena.layout.townBattle === 'checkpoint') || !terrain || !worldOrigin || vehicle || !this.alive()
          || this.tacticalPlayer.active || grapple.climbing) return;
        this.clearInput();
        this.aim = undefined;
        this.flightExit = undefined;
        this.airCadence = 0;
        const surface = this.regionalSurface;
        this.flight = new TestFlight({ x: arena.position.x + worldOrigin.x, y: arena.position.y,
          z: arena.position.z + worldOrigin.z }, player.yaw, point => {
          const x = point.x - worldOrigin.x, z = point.z - worldOrigin.z;
          if (Math.abs(x) <= size.length / 2 && Math.abs(z) <= size.width / 2) {
            const floor = arena.ground(x, z);
            return point.y - floor < 85 ? Math.max(floor, arena.surfaceHeight(x, z, floor + 75)) : floor;
          }
          return surface?.impactHeight(point.x, point.z) ?? arena.ground(x, z);
        }, arena.map === 'cityplan' ? undefined : this.airPatrol?.snapshot());
        return;
      }
      case 'flightKey':
        if (isFlightKey(command.code)) this.flight?.key(command.code, command.down);
        return;
      case 'flightLook': {
        const { horizontal, vertical, invert, flightSensitivity } = this.settings;
        this.flight?.look(command.dy, command.dx, horizontal * flightSensitivity, vertical * flightSensitivity * (invert ? -1 : 1));
        return;
      }
      case 'flightView': this.flight?.view(command.aspect, command.focus); return;
      case 'flightRelease': this.flight?.release(command.release); return;
      case 'flightFire':
        this.airFire = Boolean(this.flight && command.down);
        return;
      case 'airDesignate': {
        if (arena.map === 'encounter') return;
        if (!this.airPatrol || this.flight || !this.alive() || vehicle || this.flightAmmo <= 0
          || !combat.armed || combat.rifle.id !== 'designator') return;
        const { origin, direction } = command.ray;
        if (![origin.x, origin.y, origin.z, direction.x, direction.y, direction.z].every(Number.isFinite)
          || Math.hypot(origin.x - arena.position.x, origin.y - arena.position.y, origin.z - arena.position.z) > 12
          || Math.hypot(direction.x, direction.y, direction.z) < .01) return;
        const ray = this.rayDirection.copy(direction).normalize();
        const range = arena.shotDistance(this.rayOrigin.copy(origin), ray, weapons.designator.range);
        if (range === null) return;
        const point = this.rayOrigin.addScaledVector(ray, range);
        const offset = arena.layout.worldOrigin!;
        if (Math.abs(point.x) > arena.layout.size.length / 2 || Math.abs(point.z) > arena.layout.size.width / 2) return;
        this.airPatrol.queue({ x: point.x + offset.x, y: point.y, z: point.z + offset.z }, ray.x, ray.z, combat.time);
        return;
      }
      case 'camera': this.aim = command.aim; return;
      case 'tacticalPlayer':
        this.tacticalPlayer.active = command.active;
        if (vehicle) vehicle.commandControl = command.active;
        this.tacticalPlayer.release(combat);
        this.tacticalAimPosition = undefined;
        this.player.tacticalMoveYaw = undefined;
        this.clearInput();
        return;
      case 'playerName': combat.playerName = command.name.trim().slice(0, 48) || '玩家'; return;
      case 'tacticalSelection':
        if (!this.match?.guest) combat.squadFirst.selectedPlayerSquad = command.squad;
        return;
      case 'tacticalObserver':
        this.tacticalObserver = command.point;
        this.tacticalCamera = command.camera;
        this.cityTactics = undefined;
        return;
      case 'network': this.match?.update(command.network); return;
      case 'settings': Object.assign(this.settings, command.settings); return;
      case 'reset': this.reset(); return;
      case 'clearInput': this.clearInput(); this.flight?.clearKeys(); this.airFire = false; return;
      case 'loadout': this.setLoadout(command.loadout); return;
      case 'restartLife': combat.abandonLife(); this.die(); return;
      case 'skyOffset': combat.environmentTime += command.seconds; return;
      case 'skyRate': this.skyRate = command.multiplier; return;
    }
    if (this.respawnTick !== undefined && command.kind !== 'tacticalMove') return;
    switch (command.kind) {
      case 'fire':
        if (command.down && (vehicle ? !vehicle.gunnerLocked : !!this.aim && (player.canFire || combat.rifle.id === 'repair'))) {
          this.fire.firePressed ||= !vehicle && !this.fire.fireHeld;
          this.fire.fireHeld = true;
        } else if (!command.down) {
          this.fire.fireHeld = false;
          this.fire.tossGrenade ||= combat.grenadeArmed;
        }
        return;
      case 'ride':
        if (this.match) this.match.rideVehicle();
        else {
          (vehicle ?? fleet.nearest(player))?.toggle(player);
          combat.setPlayerVehicle(fleet.occupied);
        }
        this.fire.fireHeld = this.fire.firePressed = false;
        return;
      case 'look':
        if (vehicle) vehicle.look(command.dx, command.dy, this.settings);
        else this.input.apply(player, combat, grapple, command);
        return;
      case 'gunner':
        if (vehicle && !vehicle.gunnerLocked) vehicle.gunnery = command.active;
        if (!command.active) this.fire.fireHeld = this.fire.firePressed = false;
        return;
      case 'gun':
        if (vehicle && !vehicle.gunnerLocked && (command.slot === 0 || command.slot === 1)) vehicle.selectedGun = command.slot;
        return;
      case 'gunZoom':
        if (vehicle?.gunnery && !vehicle.gunnerLocked) vehicle.scopePower = Math.max(2, Math.min(32, vehicle.scopePower * command.factor));
        return;
      case 'mark': {
        const origin = this.rayOrigin.copy(command.ray.origin), direction = this.rayDirection.copy(command.ray.direction);
        combat.markEnemy(arena, origin, direction, view.far);
        this.match?.recordMark(origin, direction);
        return;
      }
      case 'bandage':
        if (!vehicle && !grapple.climbing && combat.armed && combat.rifle.id === 'bandage' && !kit.use && kit.count) this.startBandage(command.ray);
        return;
      case 'reload': {
        const previous = combat.rifle.reloadAt;
        this.input.apply(player, combat, grapple, command);
        if (previous === null && combat.rifle.reloadAt !== null) {
          this.emit({ kind: 'reload', finished: false });
          combat.notifyBotSound(arena, this.aidOrigin.set(arena.position.x, arena.position.y + 1, arena.position.z), 'friendly');
        }
        return;
      }
      case 'squads': if (arena.map !== 'encounter' && !this.match) combat.addSquads(arena, command.team, command.count); return;
      case 'tacticalMove': {
        const { unit, point: goal, request } = command;
        if (!Number.isSafeInteger(request)) return;
        const reportBlocked = () => this.emit({ kind: 'tacticalMove', request });
        this.tacticalReplies.get(request)?.fail();
        let confirmed = false;
        const report = (accepted: boolean, resolved?: Point) => {
          if (this.tacticalReplies.get(request)?.fail !== fail) return;
          this.tacticalReplies.delete(request);
          confirmed = accepted;
          this.emit({ kind: 'tacticalMove', request, point: accepted ? point(resolved ?? goal) : undefined });
        };
        const fail = () => report(false);
        this.tacticalReplies.set(request, { expires: this.tick + Math.ceil(20 / controls.fixedStep), fail });
        if (this.campaign?.won || combat.pushRound?.won) { fail(); return; }
        const { length, width } = arena.layout.size;
        if ((this.match?.guest && unit.kind !== 'player') || !Number.isSafeInteger(unit.id) || ![goal.x, goal.y, goal.z].every(Number.isFinite)
          || Math.abs(goal.x) >= length / 2 || Math.abs(goal.z) >= width / 2) { report(false); return; }
        if (unit.kind !== 'vehicle') {
          let destination = point(goal);
          if (command.building) {
            const site = arena.layout.sites?.find(site => site.cells.some(cell =>
              Math.abs(goal.x - cell.x) <= cell.w / 2 + .3 && Math.abs(goal.z - cell.z) <= cell.d / 2 + .3));
            const fallback = arena.map === 'cqb' && arena.layout.buildings.find(cell =>
              Math.abs(goal.x - cell.x) <= cell.w / 2 + .3 && Math.abs(goal.z - cell.z) <= cell.d / 2 + .3);
            const station = site ?? (fallback && { x: fallback.x, z: fallback.z, y: 0, floors: 2, cells: [fallback] });
            const destinations = station ? [point(station), ...station.cells.flatMap(cell =>
              [[-2, -2], [-2, 2], [2, -2], [2, 2], [0, -2], [0, 2], [-3.6, 0], [3.6, 0], [-3.6, 3.6], [3.6, 3.6], [-3.6, -3.6], [3.6, -3.6]].map(([dx, dz]) =>
                ({ x: cell.x + dx, y: station.y, z: cell.z + dz })))].filter(candidate =>
              insideCheckpoint(station, candidate) && arena.canOccupy(candidate.x, candidate.y + .06, candidate.z)) : [];
            const destination = destinations[0];
            if (unit.kind === 'player') {
              report(Boolean(destination && this.tacticalPlayer.active && this.alive() && !vehicle
                && this.tacticalPlayer.order(player, destination, combat, reportBlocked)));
              return;
            }
            if (station && destination) {
              if (!combat.squadFirst.playerCommand(unit.id, { kind: 'deploy', point: destination,
                contains: actor => insideCheckpoint(station, actor) }, combat.time, report, destinations)) report(false);
              return;
            }
          }
          const groundAtClick = arena.surfaceHeight(goal.x, goal.z, goal.y + .25);
          const occupiable = (candidate: Point) => arena.canOccupy(candidate.x, candidate.y + .06, candidate.z);
          if (Math.abs(groundAtClick - goal.y) > .2 || !occupiable(destination)) {
            const options = [];
            for (const radius of [0, 1.2, 2.4, 4.8, 8, 12]) {
              for (let index = 0; index < (radius ? 16 : 1); index++) {
                const angle = index * Math.PI / 8;
                const x = goal.x + Math.cos(angle) * radius, z = goal.z + Math.sin(angle) * radius;
                if (Math.abs(x) >= length / 2 - .35 || Math.abs(z) >= width / 2 - .35) continue;
                const y = arena.surfaceHeight(x, z, goal.y + .3);
                const option = { x, y, z };
                if (occupiable(option)) options.push(option);
              }
            }
            options.sort((a, b) => Math.hypot(a.x - goal.x, a.y - goal.y, a.z - goal.z)
              - Math.hypot(b.x - goal.x, b.y - goal.y, b.z - goal.z));
            if (options.length) destination = options[0];
          }
          if (unit.kind === 'player') {
            report(this.tacticalPlayer.active && this.alive() && !vehicle
              && occupiable(destination) && this.tacticalPlayer.order(player, destination, combat, reportBlocked), destination);
            return;
          }
          const destinations = [destination];
          for (const radius of [1.8, 3.6, 5.4]) for (let i = 0; i < 8; i++) {
            const angle = i * Math.PI / 4;
            const x = destination.x + radius * Math.cos(angle), z = destination.z + radius * Math.sin(angle);
            const y = arena.surfaceHeight(x, z, destination.y + .25);
            const candidate = { x, y, z };
            if (Math.abs(y - destination.y) <= .35 && arena.canOccupy(x, y + .06, z)
              && arena.botSegment(destination, candidate)) destinations.push(candidate);
          }
          if (!combat.squadFirst.playerCommand(unit.id, { kind: 'move', point: destination }, combat.time,
            (accepted, resolved) => report(accepted, resolved ?? destination), destinations)) report(false);
          return;
        }
        const target = fleet.vehicles.find(vehicle => vehicle.authorityId === unit.id && !vehicle.destroyed);
        if (!target) { report(false); return; }
        const crew = [this.simulation.escort, this.testCrew, ...(this.pushGuards?.crews ?? [])]
          .find(crew => crew?.vehicle === target) ?? this.simulation.orderedCrews.get(target) ?? new Xm30Crew(target, arena);
        if (!crew.orderMove({ ...point(goal), y: target.ground(goal.x, goal.z) }, report, resolved => {
          if (confirmed) this.emit({ kind: 'tacticalMove', request, point: point(resolved) });
        })) { report(false); return; }
        if (crew !== this.simulation.escort && !this.pushGuards?.manages(target))
          this.simulation.orderedCrews.set(target, crew);
        return;
      }
      case 'squadOrder': {
        if (this.match?.guest || this.match && command.team !== 'friendly') return;
        const { team, squad, order } = command;
        if (!order) { combat.squadFirst.order(team, squad); return; }
        const target = order.targetId === undefined ? undefined : combat.targets.find(actor =>
          actor.botId === order.targetId && actor.health.hp > 0 && actor.cqb.team !== team);
        if (!Number.isSafeInteger(squad) || ![order.point.x, order.point.y, order.point.z,
          ...(order.facing ? [order.facing.x, order.facing.y, order.facing.z] : [])].every(Number.isFinite)) return;
        const mission = { kind: order.kind, point: point(order.point), facing: order.facing && point(order.facing), target };
        if (team === 'friendly') combat.squadFirst.playerCommand(squad, mission, combat.time);
        else combat.squadFirst.order(team, squad, mission);
        return;
      }
      case 'clearBots': if (arena.map !== 'encounter' && !this.match) combat.clearBots(); return;
      case 'spawnVehicle': {
        if (arena.map === 'encounter') return;
        if (vehicle || this.match?.guest) return;
        const spawned = fleet.spawnTestVehicle();
        if (spawned && spawned !== this.testCrew?.vehicle) {
          this.testCrew = new Xm30Crew(spawned, arena);
          this.match?.vehicleSpawned();
        }
        return;
      }
      default:
        if (command.kind === 'slot' || command.kind === 'cycleWeapon' || command.kind === 'fireMode'
          || command.kind === 'aim' && !command.down) this.fire.fireHeld = this.fire.firePressed = false;
        this.input.apply(player, combat, grapple, command);
    }
  }

  private aidSubject(target: string | number) {
    if (target === (this.match?.setup.id ?? 'self')) return { ...this.arena.position, hp: this.combat.health.hp, height: 1.05 };
    if (typeof target === 'string') {
      const pose = this.match?.peerPose(target);
      return pose && { ...pose, height: 1.05 - pose.prone * .6 };
    }
    const bot = this.combat.targets.find(actor => actor.botId === target && !actor.cqb.retreatExited);
    return bot && { x: bot.x, y: bot.y, z: bot.z, hp: bot.health.hp, height: 1.05 - bot.cqb.divePose * .6 };
  }

  bandageReach(target: string | number, source = this.arena.position) {
    const subject = this.aidSubject(target);
    if (!subject || subject.hp <= 0 || subject.hp >= vitality.hp
      || Math.hypot(source.x - subject.x, source.y - subject.y, source.z - subject.z) > bandage.range) return false;
    const origin = this.aidOrigin.set(source.x, source.y + 1.05, source.z);
    const ray = this.aidRay.set(subject.x, subject.y + subject.height, subject.z).sub(origin);
    const span = ray.length();
    return span < .01 || this.arena.shotDistance(origin, ray.multiplyScalar(1 / span), span) === null;
  }

  private startBandage(ray: Ray) {
    let target: string | number = this.match?.setup.id ?? 'self', nearest = Infinity;
    const origin = this.rayOrigin.copy(ray.origin), direction = this.rayDirection.copy(ray.direction);
    const ids = [...this.combat.targets.map(bot => bot.botId), ...(this.match?.targets() ?? [])];
    for (const id of ids) {
      const subject = this.aidSubject(id);
      if (!subject || !this.bandageReach(id)) continue;
      this.shotTravel.set(subject.x, subject.y + subject.height, subject.z).sub(origin);
      const along = this.shotTravel.dot(direction);
      if (along <= 0 || along >= nearest || this.shotTravel.lengthSq() - along * along > .45 ** 2) continue;
      if (this.arena.shotDistance(origin, direction, Math.max(0, along - .25)) !== null) continue;
      target = id;
      nearest = along;
    }
    if (this.bandageReach(target)) this.kit.start(this.combat.time, target);
  }

  private readonly alive = () => this.respawnTick === undefined;

  private die() {
    this.kit.use = undefined;
    this.grapple.detach();
    if (!this.alive()) return;
    this.tacticalPlayer.clearOrder();
    this.respawnTick = this.arena.map === 'encounter' ? Infinity : this.tick + Math.round(15 / controls.fixedStep);
    applyPlayerDeath(this.arena, this.player, this.combat, this.fleet);
    this.match?.leaveLife();
    this.clearInput();
    this.emit({ kind: 'death' });
  }

  private setShotPose(pose: PlayerShotPose, position = this.aim!.position) {
    const offset = this.poseOffset.copy(this.arena.position).sub(position);
    this.shot.origin.copy(pose.origin).add(offset);
    this.shot.muzzle.copy(pose.muzzle).add(offset);
    this.shot.direction.copy(pose.direction);
    resolveMuzzleClearance(this.arena, this.anchor.copy(pose.anchor).add(offset), this.shot.muzzle, this.shot.origin, this.shot.direction, this.shotTravel);
    return this.shot;
  }

  private readonly shotEffect = (position: Point, weapon: WeaponId | VehicleWeapon) =>
    this.emit({ kind: 'shot', position: point(position), weapon });
  private readonly bulletEffect = (cue: 'pass' | 'impact' | 'blast', position: Point) =>
    this.emit({ kind: 'bullet', cue, position: point(position) });
  playMortarLaunch(position: Point) { this.shotEffect(position, 'xm913'); }

  applyBandage(target: string | number) {
    if (target === (this.match?.setup.id ?? 'self')) return this.combat.health.applyBandage();
    if (this.match?.guest || typeof target === 'string') return this.match?.sendAid(target) ?? false;
    return this.combat.targets.find(actor => actor.botId === target)?.health.applyBandage() ?? false;
  }

  private readonly effects: Parameters<BattlefieldSimulation['step']>[2] = {
    alive: this.alive,
    death: () => this.die(),
    bandageReach: target => this.bandageReach(target),
    applyBandage: target => this.applyBandage(target),
    foot: (crouched, sprinting) => this.emit({ kind: 'foot', crouched, sprinting, position: point(this.arena.position), local: true }),
    botFoot: ({ x, y, z, cqb }: Enemy) => this.emit({ kind: 'foot', crouched: cqb.crouch > .5, sprinting: cqb.sprint > .5, position: { x, y, z } }),
    botHurt: ({ x, y, z }: Enemy) => this.emit({ kind: 'hurt', position: { x, y: y + 1.25, z } }),
    botShot: this.shotEffect,
    vehicleShot: this.shotEffect,
    mortarLaunch: position => this.shotEffect(position, 'xm913'),
    mortarImpact: position => this.bulletEffect('blast', position),
    bullet: this.bulletEffect,
    grenade: (origin, velocity, fuse) => this.match?.recordShot('m67', origin, velocity, fuse),
    botAim: () => this.tacticalAimPosition !== undefined,
    shotPose: () => this.tacticalAimPosition
      ? this.setShotPose(this.tacticalPlayer.shotPose(), this.tacticalAimPosition) : this.setShotPose(this.aim!.shot),
    repairTarget: () => {
      if (!this.aim || !this.combat.armed || !this.player.canAim || this.fleet.occupied) return;
      const shot = this.setShotPose(this.aim.repair);
      return traceRepairTarget(this.arena, this.combat, this.aim.eyeView, this.fleet, shot.origin, shot.direction, shot.muzzle, this.shotTravel);
    },
    playerShot: (weapon, muzzle, path, lowMagazine) => {
      this.match?.recordShot(weapon, muzzle, path);
      this.emit({ kind: 'shot', position: point(muzzle), weapon, local: true, lowMagazine });
    },
    reload: finished => this.emit({ kind: 'reload', finished }),
    empty: () => this.emit({ kind: 'empty' }),
    testVehicleDestroyed: () => { this.testCrew = undefined; this.match?.clearVehicle(); },
  };

  beginBatch() { this.combat.beginBotNavigationFrame(false); }

  creditPausedRespawn(durationMs: number) {
    if (this.respawnTick !== undefined) this.respawnTick -= Math.floor(Math.max(0, durationMs) / (controls.fixedStep * 1000));
  }

  crewTargets(vehicle: Transport) {
    const crew = this.simulation.escort?.vehicle === vehicle ? this.simulation.escort
      : this.testCrew?.vehicle === vehicle ? this.testCrew

      : this.pushGuards?.crews.find(candidate => candidate.vehicle === vehicle);
    return crew?.targets.map(target => target && point(target));
  }

  advance() {
    if (this.closed) return;
    this.tick++;
    this.stepAir();
    const flightExit = this.flight?.step(controls.fixedStep, this.settings.flightInstructor)
      ?? (this.arena.layout.townBattle === 'checkpoint' && this.flight
        && !this.arena.withinBounds(this.flight.position.x, this.flight.position.z) ? 'boundary' : undefined);
    if (flightExit) {
      this.flight = undefined;
      this.flightExit = flightExit;
    }
    for (const pending of this.tacticalReplies.values()) if (this.tick >= pending.expires) pending.fail();
    const push = this.combat.pushRound;
    if (this.respawnTick !== undefined && this.tick >= this.respawnTick
      && (!push || this.arena.layout.push!.loaded.includes(push.index))) {
      const cqb = this.arena.map === 'cqb';
      resetPlayerLife(this.arena, this.player, this.combat, cqb ? this.match?.spawn : undefined, cqb ? undefined : cityEntryYaw);
      this.respawnTick = undefined;
      this.clearInput();
      this.emit({ kind: 'respawn' });
    }
    if (!this.campaign?.won && !this.combat.pushRound?.won
      && !(this.combat.checkpoint instanceof EncounterRound && this.combat.checkpoint.outcome)) {
      this.player.updateRoofLean(controls.fixedStep);
      const occupied = this.fleet.occupied;
      this.tacticalAimPosition = undefined;
      if (this.tacticalPlayer.active && this.alive() && !occupied && !this.grapple.climbing) {
        this.tacticalAimPosition = point(this.arena.position);
        this.tacticalPlayer.step(this.player, this.combat, this.fire);
      }
      const head = occupied ? undefined : this.tacticalPlayer.active
        ? this.tacticalPlayer.headOffset(this.player) : this.aim?.headOffset;
      this.arena.setPlayerHead(head && this.anchor.copy(this.arena.position).add(head));
      if (occupied) {
        const chase = !occupied.gunnerLocked ? this.aim?.chase : undefined;
        occupied.hasChaseAim = Boolean(chase);
        if (chase) {
          const pivot = this.anchor.set(occupied.x, occupied.ground(occupied.x, occupied.z) + vehicleSpecs[occupied.kind].cameraHeight, occupied.z);
          const range = this.arena.shotDistance(pivot, chase, 1000, occupied.collider.handle) ?? 1000;
          occupied.chaseAim.copy(pivot).addScaledVector(chase, range);
        }
      }
      this.simulation.step({ arena: this.arena, player: this.player, combat: this.combat,
        fleet: this.fleet, grapple: this.grapple, kit: this.kit, guest: this.match?.guest ?? false, skyRate: this.skyRate,
        testCrew: this.testCrew, pushGuards: this.pushGuards,
        pushMortar: this.mortar, pushObserver: this.aim?.camera, externalTestDriver: this.match?.externalDriver ?? false,
        distantGroundBattle: this.arena.map !== 'cityplan' && !this.arena.layout.elimination && this.updateGroundBattleDistance(),
        cityTacticsHz: this.cityBattleTactics() }, this.fire, this.effects);
    }
    if (this.campaign && this.combat.checkpoint?.phase === 'clear') {
      this.campaign.clear(this.chunk);
      const x = this.campaign.goal.x - this.chunk.x * 500, z = this.campaign.goal.z - this.chunk.z * 500;
      const arrival = this.arena.layout.plannedCampaign?.arrival;
      if (this.alive() && x === 0 && z === 0
        && Math.hypot(this.arena.position.x - (arrival?.x ?? 0), this.arena.position.z - (arrival?.z ?? 0)) < 10)
        this.campaign.won = true;
    }
    const advanced = !this.match?.guest ? advancePushDistrict(this.arena, this.combat, this.alive()) : undefined;
    if (advanced !== undefined) this.chunk = { x: advanced, z: 0 };
  }

  private airLocal(p: Point): Point {
    const origin = this.arena.layout.worldOrigin!;
    return { x: p.x - origin.x, y: p.y, z: p.z - origin.z };
  }

  private cityBattleTactics() {
    const origin = this.arena.layout.worldOrigin;
    if ((this.arena.map !== 'cityplan' && !this.arena.layout.elimination) || !origin) return;
    if (this.cityTactics && this.tick % 6 !== 0) return this.cityTactics;
    const fly = this.flight?.snapshot();
    const camera = this.tacticalCamera, focus = this.tacticalObserver;
    let air: { from: Point; to: Point } | undefined;
    if (fly) {
      const from = new Vector3().copy(this.airLocal(fly.pose));
      const look = new Vector3(-Math.sin(fly.pose.yaw) * Math.cos(fly.pose.pitch), Math.sin(fly.pose.pitch),
        -Math.cos(fly.pose.yaw) * Math.cos(fly.pose.pitch));
      const hit = this.arena.shotDistance(from, look, 1800, undefined, true);
      const distantHit = look.y < -.08 ? this.combat.airTerrainImpact?.(from, look, 1800) : null;
      const impact = Math.min(hit ?? Infinity, distantHit ?? Infinity);
      const reach = Number.isFinite(impact) ? impact : Math.max(500, fly.speed * 4);
      air = { from, to: new Vector3().copy(from).addScaledVector(look, reach) };
    }
    const indirect = Boolean(fly || camera && focus);
    const body = this.alive() ? this.arena.position : undefined;
    return this.cityTactics = cityBattleAttention(origin, {
      ground: indirect ? undefined : body,
      reserve: indirect ? body : undefined,
      remoteGround: this.combat.remotePlayers,
      view: camera && focus ? { from: camera, to: focus } : undefined,
      air,
    });
  }

  private updateGroundBattleDistance() {
    if (!this.flight) return this.distantGroundBattle = false;
    const position = this.airLocal(this.flight.position);
    const threshold = this.distantGroundBattle ? 1250 : 1550;
    const near = (p: Point) => (p.x - position.x) ** 2 + (p.y - position.y) ** 2
      + (p.z - position.z) ** 2 <= threshold ** 2;
    const objective = this.combat.pushRound?.point ?? this.combat.checkpoint?.point;
    return this.distantGroundBattle = !(near(this.arena.position) || objective && near(objective)
      || this.combat.targets.some(bot => bot.health.hp > 0 && !bot.cqb.retreatExited && near(bot)));
  }

  private stepAir() {
    if (this.match || !(this.arena.layout.plannedGround || this.arena.layout.townBattle === 'checkpoint')) return;
    const origin = this.arena.layout.worldOrigin!;
    const dt = controls.fixedStep;
    if (!this.flight) {
      this.airPatrol ??= new AirPatrol({ ...origin, y: 0 });
      this.airPatrol.step(dt, this.combat.time, (p, ambient) => this.emit({ kind: 'airReport', position: this.airLocal(p), ambient }),
        (p, impact) => {
          const at = this.airLocal({ ...impact, y: 0 });
          if (this.flightAmmo <= 0 || Math.abs(at.x) >= this.arena.layout.size.length / 2
            || Math.abs(at.z) >= this.arena.layout.size.width / 2) return;
          at.y = this.arena.surfaceHeight(at.x, at.z, this.arena.ground(at.x, at.z) + 60);
          const from = new Vector3().copy(this.airLocal(p));
          this.combat.fireAirCannon(from, new Vector3().copy(at).sub(from).normalize());
          this.flightAmmo--;
        });
      const ear = this.arena.position;
      const passing = this.airPatrol.flyby({ x: ear.x + origin.x, y: ear.y + 1.6, z: ear.z + origin.z }, this.combat.time);
      if (passing) this.emit({ kind: 'jetPass', position: this.airLocal(passing) });
      return;
    }
    if (!this.airFire || this.flightAmmo <= 0) { this.airCadence = 0; return; }
    const { pose } = this.flight.snapshot();
    const vector = new Vector3(-Math.sin(pose.yaw) * Math.cos(pose.pitch), Math.sin(pose.pitch),
      -Math.cos(pose.yaw) * Math.cos(pose.pitch));
    this.airCadence += dt * airCannonRate;
    while (this.airCadence >= 1 && this.flightAmmo > 0) {
      this.airCadence--;
      this.flightAmmo--;
      this.combat.fireAirCannon(new Vector3().copy(this.airLocal(pose)).addScaledVector(vector, 7.4), vector);
    }
  }

  /** Prepare at most one collision batch between fixed-step batches. */
  workDistrict() {
    if (this.districts.size === 0) return;
    if (!this.districtJobs) {
      const index = nextPushDistrictToLoad(this.arena, this.combat, this.fleet, this.tacticalObserver);
      const district = index === undefined ? undefined : this.districts.get(index);
      if (index === undefined || !district) return;
      this.districtJobs = { index, jobs: district.collision.activateBatches() };
    }
    if (!this.districtJobs.jobs.next().done) return;
    const { index } = this.districtJobs;
    const { patch, collision } = this.districts.get(index)!;
    this.arena.appendScenery(patch, collision);
    this.arena.layout.push!.loaded.push(index);
    this.combat.refreshNavigation(this.arena);
    this.districts.delete(index);
    this.districtJobs = undefined;
  }

  nextCity() {
    if (this.flight) return;
    if (this.match?.guest) return this.match.nextCity();
    return this.alive() && this.combat.checkpoint?.phase === 'clear' ? this.campaign?.nextChunk(this.chunk, this.arena.position) : undefined;
  }

  async travel(next: CityChunk) {
    const campaign = this.campaign;
    if (!campaign) return;
    this.clearInput();
    const arena = await createArena('random', this.seed, next);
    if (this.closed) { arena.dispose(); return; }
    const escort = this.simulation.escort?.vehicle;
    if (escort && !escort.destroyed) {
      const { x, z, yaw, hp } = escort;
      this.storedEscort = { chunk: `${this.chunk.x}:${this.chunk.z}`, x, z, yaw, hp };
    }
    this.combat.switchArena(arena);
    this.arena.dispose();
    this.arena = arena;
    this.prepareAirTerrain();
    if (arena.layout.worldOrigin) this.airPatrol?.recenter({ ...arena.layout.worldOrigin, y: 0 });
    this.chunk = next;
    this.grapple.setArea(next.x, next.z);
    this.fleet = new Fleet(arena);
    this.testCrew = undefined;
    this.match?.clearVehicle();
    this.match?.clearShots();
    this.combat.setPlayerVehicle();
    this.combat.setVehicleRoster(this.fleet.vehicles);
    this.simulation.escort = undefined;
    if (this.storedEscort?.chunk === `${next.x}:${next.z}`) {
      const { x, z, yaw, hp } = this.storedEscort;
      const vehicle = this.fleet.add(escortVehicle, x, z, yaw);
      vehicle.hp = hp;
      this.simulation.escort = new Xm30Crew(vehicle, arena);
      this.simulation.escortSpawnAt = undefined;
      this.storedEscort = undefined;
    }
    this.combat.checkpoint = campaign.round(next, arena.layout.checkpoints!);
    if (!this.match?.guest) this.combat.seedCitySquads(arena);
    this.tacticalPlayer.clearOrder();
    this.player = new Player(arena, this.settings);
    this.player.bodyYaw = this.player.yaw = cityEntryYaw;
    this.aim = undefined;
  }

  dispose() {
    if (this.closed) return;
    this.closed = true;
    this.combat.disposeNavigation();
    this.combat.disposePerception();
    this.arena.dispose();
  }
}
