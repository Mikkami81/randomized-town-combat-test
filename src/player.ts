import { MathUtils, PerspectiveCamera, Vector3 } from 'three';
import type { Arena } from './arena';
import type { NavPoint } from './cqb-navigation';
import { controls, gaitStep, coverMotion, movementPace, sprintActions, stanceMotion, standingShoulderHeight, view, type Stance } from './config';
import { Cover } from './cover';
import type { Settings } from './settings';

export class Player {
  yaw = 0;
  bodyYaw = 0;
  turnPhase = 0;
  turnWeight = 0;
  turnDirection = 1;
  pitch = -0.12;
  aiming = false;
  gait = 0;
  jogBlend = 0;
  stride = 0;
  sprintBlend = 0;
  private sprinting = false;
  get sprintFiring() { return this.sprinting && this.moving; }
  private moving = false;
  get isMoving() { return this.moving; }
  private quickMove?: { kind: 'slide' | 'dive'; time: number; x: number; z: number; blocked: boolean };
  private autoCoverEntry = false;
  private sprintEnabled = false;
  private hadMovementInput = false;

  readonly keys = new Set<string>();
  tacticalMoveYaw?: number;
  tacticalMoveDistance?: number;
  tacticalRun = false;
  readonly cover: Cover;
  private blend = 0;
  private shoulderSide = 1;
  private crouchBlend = 0;
  private proneBlend = 0;
  private seatedBlend = 0;
  private coverRestBlend = 0;
  coverRestYaw = 0;
  coverRestHeight = 0;
  coverMovePose = 0;
  private selectedStance: Exclude<Stance, 'seated'> = 'standing';
  private vaultPath?: NonNullable<ReturnType<Cover['vault']>>;
  private vaultTime = 0;
  private readonly origin = new Vector3();
  private readonly travel = new Vector3();
  private readonly look = new Vector3();
  private readonly orbit = new Vector3();
  private readonly eyeCamera = new Vector3();
  private readonly leanProbe = new Vector3();
  private readonly leanTravel = new Vector3();
  roofLean = 0;
  private viewBlend = 0;
  private defaultFirstPerson = false;
  private coverView?: boolean;
  private aimView?: { before: boolean; firstPerson: boolean };
  aimPose = 0;

  constructor(readonly arena: Arena, readonly settings: Settings) {
    this.cover = new Cover(arena);
  }

  authorityPose() {
    return {
      yaw: this.yaw, pitch: this.pitch, bodyYaw: this.bodyYaw, turnPhase: this.turnPhase, turnWeight: this.turnWeight,
      turnDirection: this.turnDirection, aiming: this.aiming, gait: this.gait, jogBlend: this.jogBlend, stride: this.stride,
      sprintBlend: this.sprintBlend, moving: this.moving, sprinting: this.sprinting, sprintEnabled: this.sprintEnabled,
      quickMove: this.quickMove, crouchBlend: this.crouchBlend, proneBlend: this.proneBlend, seatedBlend: this.seatedBlend,
      coverRestBlend: this.coverRestBlend, coverRestYaw: this.coverRestYaw, coverRestHeight: this.coverRestHeight,
      coverMovePose: this.coverMovePose, selectedStance: this.selectedStance, vaultPath: this.vaultPath, vaultTime: this.vaultTime,
      defaultFirstPerson: this.defaultFirstPerson, coverView: this.coverView, aimView: this.aimView, aimPose: this.aimPose,
      cover: this.cover.authorityPose(),
    };
  }

  readAuthorityPose(pose: ReturnType<Player['authorityPose']>, keepLook: boolean) {
    const { cover, yaw, pitch, ...state } = pose;
    Object.assign(this, state);
    if (!keepLook) { this.yaw = yaw; this.pitch = pitch; }
    this.cover.readAuthorityPose(cover);
  }

  get canFire() {
    return !this.vaultPath && !this.quickMove && (!this.cover.attached || this.canAim && (!this.aimsOverCover || this.aimPose >= 0.76))
      && !(this.stance === 'prone' && this.moving);
  }

  get canAim() {
    return this.wantsAim;
  }

  get wantsAim() { return !this.vaultPath && !this.quickMove && this.aiming; }
  get slidePose() {
    const action = this.quickMove;
    return action?.kind === 'slide' ? Math.sin(Math.PI * Math.min(1, action.time / sprintActions.slideTime)) : 0;
  }
  get divePose() {
    const action = this.quickMove;
    return action?.kind === 'dive' ? Math.sin(Math.PI * Math.min(1, action.time / sprintActions.diveTime)) : 0;
  }

  get firstPerson() {
    return this.aimView?.firstPerson ?? (this.cover.attached ? this.coverView ?? false : this.defaultFirstPerson);
  }
  get atEyeView() { return this.firstPerson && this.viewBlend > 0.82; }

  toggleView() {
    const firstPerson = !this.firstPerson;
    if (this.aimView) this.aimView.firstPerson = firstPerson;
    else this.setIdleView(firstPerson);
  }

  private setIdleView(firstPerson: boolean) {
    if (this.cover.attached) this.coverView = firstPerson;
    else this.defaultFirstPerson = firstPerson;
  }

  setAiming(aiming: boolean) {
    if (this.aiming === aiming) return;
    if (aiming) {
      const before = this.firstPerson;
      this.aimView = { before, firstPerson: before };
    } else if (this.aimView) {
      const { before } = this.aimView;
      this.aimView = undefined;
      if (this.firstPerson !== before) this.setIdleView(before);
    }
    this.aiming = aiming;
  }

  get vaulting() { return this.vaultPath !== undefined; }
  get vaultPose() {
    const phase = this.vaultPath ? this.vaultTime / coverMotion.vaultTime : 0;
    return MathUtils.smoothstep(phase, 0, 0.23) * (1 - MathUtils.smoothstep(phase, 0.76, 1));
  }
  get windowVaultPose() { return this.vaultPath?.tucked ? this.vaultPose : 0; }
  get pose() { return this.crouchBlend; }
  get pronePose() { return this.proneBlend; }
  get seatedPose() { return this.seatedBlend; }
  get backPose() { return this.coverRestBlend; }
  get aimsOverCover() { return this.canAim && this.cover.aimingOver(this.yaw); }
  get stance(): Stance {
    if (this.vaultPath) return this.vaultPath.tucked ? 'kneeling' : 'standing';
    if (this.cover.level === 'medium') return this.canAim ? 'standing' : 'kneeling';
    if (this.aimsOverCover) return 'kneeling';
    if (this.selectedStance === 'prone') return 'prone';
    if (this.cover.lowHeight > 0) return this.canAim ? 'kneeling' : 'seated';
    return this.selectedStance;
  }

  toggleStance(stance: 'kneeling' | 'prone') {
    if (this.vaultPath || this.quickMove) return;
    if (this.stance === 'standing' && this.sprintEnabled && this.sprintBlend > 0.35
      && this.moving && !this.aiming && !this.cover.attached) {
      this.quickMove = { kind: stance === 'kneeling' ? 'slide' : 'dive', time: 0,
        x: -Math.sin(this.bodyYaw), z: -Math.cos(this.bodyYaw), blocked: false };
      this.sprintEnabled = false;
      this.selectedStance = stance;
    } else {
      this.selectedStance = this.selectedStance === stance ? 'standing' : stance;
    }
    this.moving = false;
    this.arena.setStance(this.stance, this.yaw);
  }

  standForClimb() {
    this.cover.detach();
    this.setAiming(false);
    this.quickMove = this.vaultPath = undefined;
    this.selectedStance = 'standing';
    this.crouchBlend = this.proneBlend = this.seatedBlend = this.sprintBlend = 0;
    this.sprintEnabled = this.sprinting = this.moving = false;
    this.arena.setStance('standing', this.yaw);
  }

  toggleSprint() {
    if (!this.quickMove) this.sprintEnabled = !this.sprintEnabled;
  }

  toggleCover() {
    if (this.vaultPath || this.quickMove) return;
    const wasAttached = this.cover.attached;
    if (this.stance !== 'prone' && this.keys.has('forward')) {
      this.vaultPath = this.cover.vaultWindow(this.yaw) ?? this.cover.vault(this.yaw);
      if (this.vaultPath) {
        this.selectedStance = this.stance === 'kneeling' ? 'kneeling' : 'standing';
        this.arena.setStance(this.stance, this.yaw);
        this.coverView = undefined;
        this.autoCoverEntry = false;
        this.sprintEnabled = false;
        this.vaultTime = 0;
        return;
      }
    }
    this.cover.toggle();
    this.autoCoverEntry = false;
    if (!wasAttached && this.cover.attached) this.coverView = undefined;
    if (!this.cover.attached) this.coverView = undefined;
    this.arena.setStance(this.stance, this.yaw);
  }

  mouse(dx: number, dy: number, magnification = 0) {
    const scoped = magnification > 0;
    const sensitivity = magnification === 8 ? this.settings.scopeAim
      : magnification === 4 ? this.settings.scopeAim4
      : magnification === 2 ? this.settings.scopeAim2
      : magnification === 1 ? this.settings.scopeAim1 : this.aiming ? this.settings.aim : 1;
    const multiplier = controls.mouseRadians * sensitivity;
    this.yaw -= dx * multiplier * this.settings.horizontal;
    this.pitch = MathUtils.clamp(
      this.pitch - dy * multiplier * this.settings.vertical * (this.settings.invert ? -1 : 1),
      this.firstPerson || scoped ? view.firstPersonMinPitch : view.minPitch, view.maxPitch,
    );
  }

  step(dt: number) {
    this.moving = false;
    const lateral = Number(this.keys.has('right')) - Number(this.keys.has('left'));
    const forward = Number(this.keys.has('forward')) - Number(this.keys.has('back'));
    const length = Math.hypot(lateral, forward);
    if (length === 0 && this.hadMovementInput) {
      this.sprintEnabled = false;
      this.sprintBlend = 0;
    }
    this.hadMovementInput = length > 0;
    const sprintRequested = length > 0 && (this.sprintEnabled || this.tacticalRun);
    this.sprinting = false;
    if (!this.vaultPath && !this.quickMove && !this.cover.attached && !this.cover.attaching && sprintRequested) {
      this.selectedStance = 'standing';
    }
    this.crouchBlend = MathUtils.damp(this.crouchBlend, Number(this.stance === 'kneeling'), 8, dt);
    this.proneBlend = MathUtils.damp(this.proneBlend, Number(this.stance === 'prone'), 6, dt);
    this.seatedBlend = MathUtils.damp(this.seatedBlend, Number(this.stance === 'seated'), 8, dt);
    this.aimPose = MathUtils.damp(this.aimPose, Number(this.canAim), 9, dt);
    const restYaw = this.cover.backYaw;
    if (restYaw !== undefined) {
      const turn = restYaw - this.coverRestYaw;
      this.coverRestYaw += MathUtils.damp(0, Math.atan2(Math.sin(turn), Math.cos(turn)), 11, dt);
      this.coverRestHeight = MathUtils.damp(this.coverRestHeight, this.cover.lowHeight, 10, dt);
    }
    this.coverRestBlend = MathUtils.damp(this.coverRestBlend,
      Number(this.cover.attached && !this.canAim && this.stance !== 'prone'), 7, dt);
    this.coverMovePose = MathUtils.damp(this.coverMovePose, this.cover.moveSide, 7, dt);
    const followCamera = !this.quickMove && (this.vaultPath?.tucked
      || !this.vaultPath && (length > 0 || this.canAim || this.firstPerson || this.roofLean > 0.02));
    const offset = Math.atan2(Math.sin(this.yaw - this.bodyYaw), Math.cos(this.yaw - this.bodyYaw));
    const turn = followCamera ? MathUtils.clamp(offset, -dt * 11, dt * 11) : 0;
    this.bodyYaw += turn;
    if (Math.abs(turn) > 0.001) {
      this.turnDirection = Math.sign(turn);
      this.turnPhase += Math.abs(turn) * 4;
    }
    this.turnWeight = MathUtils.damp(this.turnWeight, Math.min(1, Math.abs(turn) / (dt * 7)), 15, dt);
    if (this.quickMove) {
      const action = this.quickMove;
      const duration = action.kind === 'slide' ? sprintActions.slideTime : sprintActions.diveTime;
      const previous = Math.min(1, action.time / duration);
      action.time += dt;
      const next = Math.min(1, action.time / duration);
      const progress = action.kind === 'slide' ? (1 - previous) ** 2 - (1 - next) ** 2 : next - previous;
      const distance = action.blocked ? 0 : progress * sprintActions.distance;
      const y = this.arena.groundHeight() + (action.kind === 'dive' && next < 1
        ? Math.sin(Math.PI * next) * sprintActions.diveHeight : 0);
      const { x, z } = this.arena.position;
      this.arena.move(action.x * distance, action.z * distance, y - this.arena.position.y, true);
      if (distance > 0 && (this.arena.position.x - x) * action.x + (this.arena.position.z - z) * action.z < distance - 0.005) {
        action.blocked = true;
      }
      this.sprintBlend = MathUtils.damp(this.sprintBlend, 0, 16, dt);
      this.stride = MathUtils.damp(this.stride, 0, 16, dt);
      if (next === 1 && this.arena.position.y - this.arena.groundHeight() < 0.06) {
        this.quickMove = undefined;
        const direction = Math.atan2(-action.x, -action.z);
        if (Math.cos(this.yaw - direction) >= 0.7) this.cover.attachNearby(coverMotion.landingReach, direction);
        this.autoCoverEntry = this.cover.attaching;
      }
      return;
    }
    if (this.vaultPath) {
      const { start, end, height } = this.vaultPath;
      this.vaultTime += dt;
      const t = Math.min(1, this.vaultTime / coverMotion.vaultTime);
      const cross = MathUtils.smoothstep(t, 0.23, 0.76);
      const lift = MathUtils.smoothstep(t, 0, 0.23) * (1 - MathUtils.smoothstep(t, 0.76, 1));
      this.arena.place(MathUtils.lerp(start.x, end.x, cross), MathUtils.lerp(MathUtils.lerp(start.y, end.y, cross), height, lift),
        MathUtils.lerp(start.z, end.z, cross));
      if (t === 1) this.vaultPath = undefined;
      return;
    }
    const rising = sprintRequested && Math.max(this.crouchBlend, this.proneBlend) > 0.16;
    const sprinting = !this.cover.attached && this.stance === 'standing' && sprintRequested && !rising;
    this.sprinting = sprinting;
    this.sprintBlend = MathUtils.damp(this.sprintBlend, Number(sprinting), 13, dt);
    const jogging = !this.aiming && !this.cover.attached && !this.cover.attaching && this.stance === 'standing';
    this.jogBlend = MathUtils.damp(this.jogBlend, Number(jogging && length > 0), 12, dt);
    const pace = movementPace[this.stance];
    const speed = MathUtils.lerp((this.aiming ? controls.aim : jogging ? controls.jog : controls.walk) * pace,
      controls.sprint, this.sprintBlend);
    const beforeX = this.arena.position.x;
    const beforeZ = this.arena.position.z;

    if (this.cover.attaching) {
      this.cover.stepApproach(dt);
      if (this.cover.attached) {
        this.coverView = undefined;
        this.coverRestYaw = this.cover.backYaw!;
        this.coverRestHeight = this.cover.lowHeight;
        if (this.autoCoverEntry) this.selectedStance = this.cover.height > standingShoulderHeight ? 'kneeling' : 'standing';
        this.sprintEnabled = false;
      }
      if (!this.cover.attaching) this.autoCoverEntry = false;
    }
    if (this.cover.attached) {
      this.cover.step(lateral, forward, this.canAim, this.yaw, dt, stanceMotion[this.stance].speed * pace);
    }
    this.arena.setStance(this.stance, this.bodyYaw);
    if (!this.cover.attached && !this.cover.attaching && length > 0 && !rising) {
      const sin = Math.sin(this.tacticalMoveYaw ?? this.yaw);
      const cos = Math.cos(this.tacticalMoveYaw ?? this.yaw);
      const distance = Math.min(speed * stanceMotion[this.stance].speed * dt / length, this.tacticalMoveDistance ?? Infinity);
      this.arena.move((cos * lateral - sin * forward) * distance, (-sin * lateral - cos * forward) * distance);
    } else if (!this.cover.attached && !this.cover.attaching) {
      this.arena.settle();
    }

    const traveled = Math.hypot(this.arena.position.x - beforeX, this.arena.position.z - beforeZ);
    this.moving = traveled > 0.0005;
    const stepLength = this.stance === 'prone' ? gaitStep.prone
      : this.stance === 'kneeling' || this.stance === 'seated' ? gaitStep.kneel
        : MathUtils.lerp(jogging ? gaitStep.jog : gaitStep.walk, gaitStep.sprint, this.sprintBlend);
    this.gait += traveled * Math.PI / stepLength;
    this.stride = MathUtils.damp(this.stride, Math.min(1, traveled / dt / (speed * stanceMotion[this.stance].speed)), 14, dt);
  }

  updateRoofLean(dt: number) {
    let target = 0;
    const canLean = !this.cover.attached || this.aimsOverCover;
    if (canLean && !this.quickMove && !this.vaultPath && this.stance !== 'prone' && this.pitch < -0.48) {
      const { x, y, z } = this.arena.position;
      if (y - this.arena.botGround(x, z) > 1.25) {
        const dx = -Math.sin(this.yaw), dz = -Math.cos(this.yaw);
        const edge = [0.42, 0.68, 0.94, 1.20].find(distance =>
          this.arena.surfaceHeight(x + dx * distance, z + dz * distance, y + 1.06) < y - 0.9);
        if (edge !== undefined) {
          const low = Math.max(this.crouchBlend, this.seatedBlend);
          this.leanProbe.set(x, y + MathUtils.lerp(1.62, 1.38, low), z);
          this.leanTravel.set(dx * 1.07, -0.18, dz * 1.07);
          const headClearance = this.arena.cameraFraction(this.leanProbe, this.leanTravel);
          this.leanProbe.y -= MathUtils.lerp(.26, .20, low);
          this.leanTravel.set(dx * 0.53, -0.02, dz * 0.53);
          const chestClearance = this.arena.cameraFraction(this.leanProbe, this.leanTravel);
          target = MathUtils.smoothstep(-this.pitch, .48, .88)
            * MathUtils.lerp(1, 0.84, MathUtils.smoothstep(edge, .42, 1.2))
            * Math.min(headClearance, chestClearance);
        }
      }
    }
    this.roofLean = MathUtils.damp(this.roofLean, target, 10, dt);
  }

  updateCamera(camera: PerspectiveCamera, dt: number, recoil = 0, eyes?: Vector3,
    recoilYaw = 0, scope = 0, magnification = 1) {
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    const minPitch = this.firstPerson ? view.firstPersonMinPitch : view.minPitch;
    const pitch = Math.max(this.pitch, minPitch);
    const cosPitch = Math.cos(pitch);
    const { x, y, z } = this.arena.position;

    this.orbit.set(-sin * cosPitch, Math.sin(pitch), -cos * cosPitch);
    const aimPitch = MathUtils.clamp(pitch + recoil, minPitch, Math.PI / 2 - 0.02);
    const aimCos = Math.cos(aimPitch);
    this.look.set(-Math.sin(this.yaw + recoilYaw) * aimCos, Math.sin(aimPitch), -Math.cos(this.yaw + recoilYaw) * aimCos);
    this.blend = MathUtils.damp(this.blend, Number(this.canAim), 3 / view.transition, dt);
    const distance = MathUtils.lerp(view.follow.distance, view.aim.distance, this.blend);
    const side = this.cover.attached && this.canAim && !this.firstPerson ? this.cover.cameraSide(this.yaw) : 1;
    this.shoulderSide = MathUtils.damp(this.shoulderSide, side, 16, dt);
    const shoulder = MathUtils.lerp(view.follow.shoulder, view.aim.shoulder, this.blend) * this.shoulderSide;
    const uprightHeight = MathUtils.lerp(view.follow.height, view.aim.height, this.blend);
    const kneel = uprightHeight - this.crouchBlend * coverMotion.cameraHeightDrop;
    const seated = MathUtils.lerp(kneel, 1.03, this.seatedBlend);
    const height = this.aimsOverCover ? Math.max(seated, this.cover.height + 0.19)
      : MathUtils.lerp(seated, 0.48, this.proneBlend);
    this.viewBlend = MathUtils.damp(this.viewBlend, Number(this.firstPerson), 15, dt);
    const baseFov = MathUtils.lerp(view.follow.fov, view.aim.fov, this.blend);
    const zoom = MathUtils.lerp(1, magnification, MathUtils.smoothstep(scope, 0.48, 1));
    const fov = 2 * MathUtils.radToDeg(Math.atan(Math.tan(MathUtils.degToRad(baseFov / 2)) / zoom));
    this.origin.set(x, y + height, z);
    this.placeCamera(camera.position, shoulder, distance, sin, cos);
    if (this.viewBlend > 0.001 && eyes) {
      // Keep the eye point inside free space if the head leans toward solid cover.
      this.origin.set(x, eyes.y, z);
      this.travel.subVectors(eyes, this.origin);
      const fraction = this.travel.lengthSq() > 1e-8 ? this.arena.cameraFraction(this.origin, this.travel) : 1;
      this.eyeCamera.copy(this.origin).addScaledVector(this.travel, fraction);
      const eyeWeight = MathUtils.smoothstep(this.viewBlend, 0, 0.82);
      this.travel.subVectors(camera.position, this.eyeCamera).multiplyScalar(1 - eyeWeight);
      const clear = this.travel.lengthSq() > 1e-8 ? this.arena.cameraFraction(this.eyeCamera, this.travel) : 1;
      camera.position.copy(this.eyeCamera).addScaledVector(this.travel, clear);
    }
    camera.lookAt(this.travel.copy(camera.position).add(this.look));
    if (Math.abs(camera.fov - fov) > 0.01) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
  }

  private placeCamera(out: Vector3, shoulder: number, distance: number, sin: number, cos: number) {
    this.travel.set(cos * shoulder, 0, -sin * shoulder).addScaledVector(this.orbit, -distance);
    const fraction = this.arena.cameraFraction(this.origin, this.travel);
    out.copy(this.origin).addScaledVector(this.travel, fraction);
  }

  clearInput() {
    this.tacticalMoveYaw = this.tacticalMoveDistance = undefined;
    this.tacticalRun = false;
    this.keys.clear();
    this.sprintEnabled = false;
    this.hadMovementInput = false;
    this.setAiming(false);
    this.moving = false;
    this.cover.conceal();
    this.arena.setStance(this.stance, this.yaw);
  }

  reset(at?: NavPoint) {
    this.clearInput();
    this.cover.detach();
    this.vaultPath = undefined;
    this.quickMove = undefined;
    this.autoCoverEntry = false;
    this.vaultTime = 0;
    this.selectedStance = 'standing';
    this.arena.reset(at);
    this.jogBlend = 0;
    this.yaw = this.gait = this.stride = this.blend = this.crouchBlend = 0;
    this.bodyYaw = this.turnPhase = this.turnWeight = 0;
    this.turnDirection = 1;
    this.proneBlend = 0;
    this.shoulderSide = 1;
    this.seatedBlend = this.coverRestBlend = 0;
    this.coverRestYaw = 0;
    this.coverRestHeight = 0;
    this.coverMovePose = 0;
    this.sprintBlend = 0;
    this.aimPose = 0;
    this.roofLean = 0;
    this.viewBlend = Number(this.defaultFirstPerson);
    this.coverView = undefined;
    this.pitch = -0.12;
  }
}
