import { MathUtils, Raycaster, Vector2, Vector3, WebGPUCoordinateSystem, type PerspectiveCamera } from 'three';
import type { Arena } from './arena';
import type { Enemy } from './combat';
import type { Settings } from './settings';
import type { Transport } from './transport';
import { vehicleSpecs } from './vehicle-spec';

export type TacticalUnit = { kind: 'squad' | 'vehicle' | 'player'; id: number };
export type TacticalPoint = { x: number; y: number; z: number };
export const tacticalUnitKey = ({ kind, id }: TacticalUnit) => kind + ':' + id;
const pitch = MathUtils.degToRad(55);
const speeds = [[5, 8], [10, 12], [35, 30], [100, 75], [200, 140]];
type BadgeStatus = { hp?: number; maxHp?: number; shield?: number; maxShield?: number; count?: number };
type Badge = { button: HTMLButtonElement; health?: HTMLProgressElement; shield?: HTMLProgressElement; members: HTMLElement[] };
const keys = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD']);

export class TacticalView {
  active = false;
  readonly pose = { position: new Vector3(), yaw: 0, pitch: -pitch, fov: 50 };
  private readonly focus = new Vector3();
  get observationPoint() { return this.free ? this.pose.position : this.focus; }
  groundObservation(arena: Arena) {
    const { position, yaw, pitch } = this.pose;
    const direction = new Vector3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    const distance = arena.shotDistance(position, direction, 1800, undefined, true);
    return distance === null ? this.observationPoint : new Vector3().copy(position).addScaledVector(direction, distance);
  }
  private height = 35;
  private desiredHeight = 35;
  private readonly held = new Set<string>();
  private readonly mouse = new Vector2(-1, -1);
  private drag = false;
  private lockedFree = false;
  private resyncAltitude = false;
  private pointerLocked = false;
  private readonly travel = new Vector3();
  get free() { return this.drag || this.lockedFree; }
  toggleFree() {
    this.lockedFree = !this.lockedFree;
    this.updatePointerLock();
  }

  private updatePointerLock() {
    this.pointerAway();
    if (!this.free) {
      this.resyncAltitude = true;
      this.pointerLocked = false;
      if (document.pointerLockElement === this.canvas) document.exitPointerLock();
      return;
    }
    if (document.pointerLockElement !== this.canvas) {
      void this.canvas.requestPointerLock()?.catch(() => this.pointerLockFailed());
    } else this.pointerLocked = true;
  }

  pointerLockChanged() {
    if (document.pointerLockElement === this.canvas) {
      this.pointerLocked = true;
      if (!this.free) document.exitPointerLock();
    } else if (this.pointerLocked) {
      this.pointerLocked = false;
      this.stopFree();
    }
  }

  pointerLockFailed() {
    if (!this.free || document.pointerLockElement === this.canvas) return;
    this.stopFree();
    this.message('鼠标锁定失败，请重新按住中键');
  }

  stopFree() {
    this.drag = this.lockedFree = false;
    this.updatePointerLock();
  }
  private readonly root = document.createElement('div');
  private readonly feedback = document.createElement('output');
  private readonly ring = document.createElement('div');
  private readonly badges = new Map<string, Badge>();
  private readonly alive = new Set<string>();
  private readonly squadLeads = new Map<string, { leader: Enemy; count: number }>();
  private readonly occupied = new Set<string>();
  private readonly projected = new Vector3();
  private readonly outline = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  private readonly outlinePath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  private highlighted?: { cells: readonly { x: number; z: number; w: number; d: number }[]; y: number; until: number };
  private readonly ndc = new Vector2();
  private readonly ray = new Raycaster();
  private selected?: string;
  private readonly recentSelections = new Map<string, number>();
  private readonly debugUnits = new Set<string>();
  debugSelection(now: number): ReadonlySet<string> {
    this.debugUnits.clear();
    if (this.selected) this.debugUnits.add(this.selected);
    for (const [key, until] of this.recentSelections) {
      if (now >= until) this.recentSelections.delete(key);
      else this.debugUnits.add(key);
    }
    return this.debugUnits;
  }

  private select(key?: string) {
    if (key === this.selected) return;
    if (this.selected) this.recentSelections.set(this.selected, performance.now() + 5000);
    this.selected = key;
    this.selectionChanged?.(key?.startsWith('squad:') ? Number(key.slice(6)) : undefined);
    if (key) this.recentSelections.delete(key);
  }
  private marker?: { point: TacticalPoint; until: number };
  private request = 0;
  private requestedPoint?: TacticalPoint;
  private feedbackUntil = 0;
  private interactionEnabled = true;
  private selfEnabled = true;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly settings: Settings,
    private readonly send: (unit: TacticalUnit, point: TacticalPoint, request: number, building: boolean) => void,
    private readonly selectionChanged?: (squad?: number) => void) {
    this.root.className = 'tactical-layer';
    this.root.hidden = true;
    const panel = document.createElement('div');
    panel.className = 'tactical-panel';
    panel.append('Home 退出 · 长按 Home 切换漫游 · 中键按住漫游 · WASD 移动 · 右键下令', this.feedback);
    this.feedback.setAttribute('aria-live', 'polite');
    this.ring.className = 'tactical-marker';
    this.ring.hidden = true;
    this.outline.classList.add('tactical-building-outline');
    this.outline.append(this.outlinePath);
    this.root.append(this.outline, panel, this.ring);
    canvas.after(this.root);
  }

  enter(point: TacticalPoint, yaw: number) {
    this.focus.copy(point);
    this.pose.yaw = yaw;
    this.pose.pitch = -pitch;
    this.height = this.desiredHeight = 35;
    const span = this.height / Math.tan(pitch);
    this.pose.position.set(point.x + Math.sin(yaw) * span, point.y + this.height, point.z + Math.cos(yaw) * span);
    this.active = true;
    this.root.hidden = false;
    this.canvas.classList.add('tactical-cursor');
  }

  leave() {
    this.active = false;
    this.root.hidden = true;
    this.canvas.classList.remove('tactical-cursor');
    this.lockedFree = this.drag = this.pointerLocked = this.resyncAltitude = false;
    this.held.clear();
    this.pointerAway();
    this.select();
    this.recentSelections.clear();
    this.debugUnits.clear();
    this.marker = undefined;
    this.highlighted = undefined;
    this.feedback.textContent = '';
    this.request++;
  }

  dispose() { this.leave(); this.root.remove(); }

  resetInput() { this.held.clear(); this.stopFree(); }
  pointerAway() { this.mouse.set(-1, -1); }

  key(code: string, down: boolean) {
    if (!keys.has(code)) return false;
    if (down) this.held.add(code);
    else this.held.delete(code);
    return true;
  }

  motion(event: MouseEvent) {
    if (event.target === this.canvas) this.mouse.set(event.clientX, event.clientY);
    else this.mouse.set(-1, -1);
    if (!this.free || document.pointerLockElement !== this.canvas) return;
    this.pose.yaw -= event.movementX * .005;
    this.pose.pitch = MathUtils.clamp(this.pose.pitch - event.movementY * .005, -1.55, 1.55);
  }

  endDrag() {
    if (!this.drag) return;
    this.drag = false;
    this.updatePointerLock();
  }

  wheel(event: WheelEvent) {
    if (event.target !== this.canvas || !event.deltaY) return;
    event.preventDefault();
    if (this.free) return;
    const steps = event.deltaMode === 0 ? Math.max(.2, Math.min(4, Math.abs(event.deltaY) / 100)) : 1;
    this.desiredHeight = MathUtils.clamp(this.desiredHeight * 1.13 ** (Math.sign(event.deltaY) * steps), 5, 200);
  }

  updateCamera(arena: Arena, dt: number) {
    const rect = this.canvas.getBoundingClientRect();
    let x = Number(this.held.has('KeyD')) - Number(this.held.has('KeyA'));
    let z = Number(this.held.has('KeyS')) - Number(this.held.has('KeyW'));
    if (this.free) {
      if (!x && !z) return;
      const { position, yaw, pitch: tilt } = this.pose;
      const c = Math.cos(yaw), s = Math.sin(yaw), flat = Math.cos(tilt);
      const ground = arena.ground(position.x, position.z);
      const altitude = position.y - ground;
      const step = MathUtils.clamp(altitude * .7 + 7, 7, 100) * dt / Math.max(1, Math.hypot(x, z));
      const dx = (c * x + s * z * flat) * step, dz = (-s * x + c * z * flat) * step;
      const dy = -z * Math.sin(tilt) * step;
      const { minX, maxX, minZ, maxZ } = arena.playBounds;
      const travel = this.travel.set(
        MathUtils.clamp(position.x + dx, minX + .3, maxX - .3) - position.x,
        Math.min(position.y + dy, Math.max(250, ground + 200)) - position.y,
        MathUtils.clamp(position.z + dz, minZ + .3, maxZ - .3) - position.z);
      if (travel.lengthSq() > 0) {
        const fraction = arena.roamingCameraFraction(position, travel);
        position.addScaledVector(travel, fraction);
        if (fraction < 1) for (const axis of ['x', 'z', 'y'] as const) {
          const remainder = travel[axis] * (1 - fraction);
          if (!remainder) continue;
          this.projected.set(0, 0, 0)[axis] = remainder;
          position.addScaledVector(this.projected, arena.roamingCameraFraction(position, this.projected));
        }
      }
      return;
    }
    if (this.resyncAltitude) {
      this.resyncAltitude = false;
      const { position } = this.pose;
      this.height = this.desiredHeight = MathUtils.clamp(position.y - arena.ground(position.x, position.z), .3, 200);
    }
    if (this.settings.tacticalEdgeScroll && this.mouse.x >= rect.left && this.mouse.x < rect.right
      && this.mouse.y >= rect.top && this.mouse.y < rect.bottom) {
      x += Number(this.mouse.x >= rect.right - 15) - Number(this.mouse.x < rect.left + 15);
      z += Number(this.mouse.y >= rect.bottom - 15) - Number(this.mouse.y < rect.top + 15);
    }
    const previousHeight = this.height;
    this.height = MathUtils.damp(this.height, this.desiredHeight, 12, dt);
    const index = speeds.findIndex(([height]) => this.height <= height);
    const [low, slow] = speeds[Math.max(0, index - 1)];
    const [high, fast] = speeds[Math.max(0, index)];
    const speed = high === low ? fast : MathUtils.lerp(slow, fast, (this.height - low) / (high - low));
    const c = Math.cos(this.pose.yaw), s = Math.sin(this.pose.yaw);
    const step = speed * dt / Math.max(1, Math.hypot(x, z));
    const { minX, maxX, minZ, maxZ } = arena.playBounds;
    const { position } = this.pose;
    if (x || z) {
      position.x = MathUtils.clamp(position.x + (c * x + s * z) * step, minX + .3, maxX - .3);
      position.z = MathUtils.clamp(position.z + (-s * x + c * z) * step, minZ + .3, maxZ - .3);
    }
    position.y += this.height - previousHeight;
    const span = Math.max(0, position.y - arena.ground(position.x, position.z)) / Math.tan(pitch);
    this.focus.x = MathUtils.clamp(position.x - s * span, minX, maxX);
    this.focus.z = MathUtils.clamp(position.z - c * span, minZ, maxZ);
    this.focus.y = arena.ground(this.focus.x, this.focus.z);
  }

  down(event: MouseEvent, camera: PerspectiveCamera, arena: Arena, vehicles: readonly Transport[]) {
    if (event.target !== this.canvas) return;
    event.preventDefault();
    if (event.button === 1) { this.drag = true; this.updatePointerLock(); return; }
    if (this.free) return;
    const rect = this.canvas.getBoundingClientRect();
    this.ndc.set((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2);
    this.ray.setFromCamera(this.ndc, camera);
    const { origin, direction } = this.ray.ray;
    const span = arena.shotDistance(origin, direction, camera.far);
    if (event.button === 0) {
      let picked: string | undefined;
      let nearest = (span ?? camera.far) + .1;
      for (const vehicle of vehicles) {
        if (vehicle.destroyed) continue;
        const hit = vehicle.collider.hitDistance(origin, direction, nearest);
        if (hit === null || hit >= nearest) continue;
        nearest = hit;
        picked = tacticalUnitKey({ kind: 'vehicle', id: vehicle.authorityId });
      }
      this.select(picked);
      return;
    }
    if (event.button !== 2 || !this.selected) return;
    if (this.selected === 'player:0' ? !this.selfEnabled : !this.interactionEnabled) { this.message('此席位只能观察战场'); return; }
    if (span === null) { this.message('请选择可通行的地面'); return; }
    const hit = arena.throwableImpact(origin, direction, span + .1);
    const [kind, id] = this.selected.split(':') as [TacticalUnit['kind'], string];
    if (!hit) { this.message('请选择可通行的地面'); return; }
    this.ray.ray.at(span, this.projected);
    const building = kind !== 'vehicle' && arena.layout.buildings.find(b =>
      Math.abs(this.projected.x - b.x) <= b.w / 2 + .3 && Math.abs(this.projected.z - b.z) <= b.d / 2 + .3
      && this.projected.y >= (b.floors?.[0] ?? arena.ground(b.x, b.z) + 3) - 3.5);
    if (building) {
      const cells = arena.layout.sites?.find(site => site.cells.some(cell => cell.x === building.x && cell.z === building.z))?.cells;
      this.highlighted = { cells: cells ?? [building], y: arena.surfaceHeight(building.x, building.z, 220) + .1,
        until: performance.now() + 1200 };
    }
    this.marker = undefined;
    this.message('正在规划路线…');
    this.requestedPoint = { x: this.projected.x, y: this.projected.y, z: this.projected.z };
    this.send({ kind, id: Number(id) }, this.requestedPoint, ++this.request, Boolean(building));
  }

  result(request: number, point?: TacticalPoint) {
    if (!this.active || request !== this.request) return;
    const adjusted = point && this.requestedPoint && Math.hypot(point.x - this.requestedPoint.x, point.z - this.requestedPoint.z) > .8;
    this.message(point ? adjusted ? '已改为前往附近可达位置' : '已下达移动命令' : '无法到达该位置');
    if (point) this.marker = { point, until: performance.now() + 1600 };
  }

  private message(value: string) {
    this.feedback.textContent = value;
    this.feedbackUntil = performance.now() + 4000;
  }

  updateBadges(camera: PerspectiveCamera, bots: readonly Enemy[], vehicles: readonly Transport[],
    alpha: number, time: number, canCommand: boolean, canCommandSelf: boolean, local: BadgeStatus & { position: TacticalPoint; name: string }, enemySquads: ReadonlySet<number> = new Set()) {
    if (!this.active) return;
    this.interactionEnabled = canCommand;
    this.selfEnabled = canCommandSelf;
    this.alive.clear();
    this.occupied.clear();
    this.squadLeads.clear();
    const rect = this.canvas.getBoundingClientRect();
    const now = performance.now();
    for (const bot of bots) {
      if (bot.health.hp <= 0 || bot.cqb.retreatExited
        || (bot.cqb.team === 'hostile' && !enemySquads.has(bot.cqb.squadId))) continue;
      const key = bot.cqb.team + ':' + bot.cqb.squadId;
      const entry = this.squadLeads.get(key);
      if (!entry) this.squadLeads.set(key, { leader: bot, count: 1 });
      else {
        entry.count++;
        if (bot.cqb.isLeader) entry.leader = bot;
      }
    }
    if ((local.hp ?? 0) > 0) {
      this.projected.copy(local.position);
      this.projected.y += 2;
      this.badge({ kind: 'player', id: 0 }, local.name, local, "infantry", camera, rect);
    }
    for (const { leader: bot, count } of this.squadLeads.values()) {
      const t = MathUtils.clamp((time - bot.poseAt) / bot.poseInterval, 0, 1);
      const { previous, next } = bot;
      this.projected.set(MathUtils.lerp(previous.x, next.x, t),
        MathUtils.lerp(previous.y, next.y, t) + bot.boxes[1].bounds.max.y - bot.y + .3,
        MathUtils.lerp(previous.z, next.z, t));
      this.badge({ kind: 'squad', id: bot.cqb.squadId }, '步兵班', { count }, 'infantry', camera, rect, bot.cqb.team === 'hostile');
    }
    for (const vehicle of vehicles) if (!vehicle.destroyed) {
      const x = MathUtils.lerp(vehicle.previous.x, vehicle.x, alpha), z = MathUtils.lerp(vehicle.previous.z, vehicle.z, alpha);
      this.projected.set(x, vehicle.ground(x, z) + vehicleSpecs[vehicle.kind].height + .38, z);
      this.badge({ kind: 'vehicle', id: vehicle.authorityId }, vehicle.kind.toUpperCase(), vehicle, vehicle.kind === "xm30" || vehicle.kind === "aav7" ? "mechanized" : "transport", camera, rect);
    }
    for (const [key, badge] of this.badges) if (!this.alive.has(key)) { badge.button.remove(); this.badges.delete(key); }
    let edges = '';
    if (this.highlighted && now < this.highlighted.until) {
      for (const cell of this.highlighted.cells) {
        const corners = [[-1, -1], [-1, 1], [1, 1], [1, -1]].map(([x, z]) => {
          this.projected.set(cell.x + x * cell.w / 2, this.highlighted!.y, cell.z + z * cell.d / 2).project(camera);
          return `${rect.left + (this.projected.x + 1) * rect.width / 2} ${rect.top + (1 - this.projected.y) * rect.height / 2}`;
        });
        edges += 'M' + corners.join('L') + 'Z';
      }
    }
    this.outlinePath.setAttribute('d', edges);
    if (this.selected && !this.alive.has(this.selected)) this.select();
    if (this.feedbackUntil < performance.now()) this.feedback.textContent = '';
    this.ring.hidden = true;
    if (this.marker && this.marker.until > performance.now()) {
      this.projected.copy(this.marker.point);
      if (this.project(camera)) {
        this.ring.hidden = false;
        this.ring.style.transform = `translate(${rect.left + (this.projected.x + 1) * rect.width / 2}px,${rect.top + (1 - this.projected.y) * rect.height / 2}px)`;
      }
    }
  }

  private project(camera: PerspectiveCamera) {
    this.projected.project(camera);
    const clip = camera.coordinateSystem === WebGPUCoordinateSystem ? 0 : -1;
    return this.projected.z >= clip && this.projected.z <= 1
      && Math.abs(this.projected.x) <= 1 && Math.abs(this.projected.y) <= 1;
  }

  private badge(unit: TacticalUnit, title: string, status: BadgeStatus, symbolType: string, camera: PerspectiveCamera, rect: DOMRect, hostile = false) {
    const key = (hostile ? 'enemy:' : '') + tacticalUnitKey(unit);
    this.alive.add(key);
    let badge = this.badges.get(key);
    if (!this.project(camera)) { if (badge) badge.button.hidden = true; return; }
    if (!badge) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tactical-badge';
      if (hostile) {
        button.classList.add('hostile');
        button.tabIndex = -1;
      }
      else button.addEventListener('click', () => this.select(key));
      const makeBar = (label: string, className: string) => {
        const bar = document.createElement('progress');
        bar.className = className;
        bar.setAttribute('aria-label', label);
        button.append(bar);
        return bar;
      };
      const shield = status.shield === undefined ? undefined : makeBar('护盾', 'tactical-shield');
      const health = status.hp === undefined ? undefined : makeBar('生命', 'tactical-health');
      const members: HTMLElement[] = [];
      if (status.count !== undefined) {
        const grid = document.createElement('span');
        grid.className = 'tactical-members';
        grid.setAttribute('aria-hidden', 'true');
        for (let index = 0; index < 8; index++) members.push(grid.appendChild(document.createElement('i')));
        button.append(grid);
      }
      const name = document.createElement('span');
      name.className = 'tactical-name';
      const symbol = document.createElement('i');
      symbol.className = 'tactical-symbol ' + symbolType;
      symbol.setAttribute('aria-hidden', 'true');
      name.append(symbol, title);
      button.append(name);
      this.root.append(button);
      badge = { button, health, shield, members };
      this.badges.set(key, badge);
    }
    const x = rect.left + (this.projected.x + 1) * rect.width / 2;
    let y = rect.top + (1 - this.projected.y) * rect.height / 2;
    const column = Math.floor(x / 96);
    let row = Math.floor(y / 53);
    while (this.occupied.has(column + ':' + row)) { y += 53; row++; }
    this.occupied.add(column + ':' + row);
    const { button, health, shield, members } = badge;
    const invulnerable = status.maxHp === Infinity;
    if (health) {
      health.max = invulnerable ? 1 : Math.max(1, status.maxHp ?? 1);
      health.value = invulnerable ? 1 : status.hp ?? 0;
    }
    if (shield) {
      shield.max = Math.max(1, status.maxShield ?? 1);
      shield.value = status.shield ?? 0;
    }
    for (let index = 0; index < members.length; index++)
      members[index].classList.toggle('alive', index < (status.count ?? 0));
    const remaining = status.count === undefined ? '' : '，存活 ' + status.count + ' 人';
    const shieldText = status.shield === undefined ? '' : '，护盾 ' + Math.ceil(status.shield);
    const healthText = status.hp === undefined ? '' : invulnerable ? '，无敌' : '，生命 ' + Math.ceil(status.hp);
    button.setAttribute('aria-label', (hostile ? '敌军 ' : '') + title + healthText + shieldText + remaining);
    button.hidden = false;
    button.setAttribute('aria-pressed', String(this.selected === key));
    button.style.transform = `translate(${x}px,${y}px) translate(-50%, -100%)`;
  }
}
