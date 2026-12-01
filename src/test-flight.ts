import { Euler, Quaternion, Vector3 } from 'three';
import { regionalWorldEdge, type RegionalObserver } from './regional-world';

type Point = { x: number; y: number; z: number };
export type FlightKey = 'KeyW' | 'KeyS' | 'KeyA' | 'KeyD' | 'KeyQ' | 'KeyE';
export function isFlightKey(code: string): code is FlightKey {
  return ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyQ', 'KeyE'].includes(code);
}
type Rotation = { x: number; y: number; z: number; w: number };
export type FlightPose = Point & { yaw: number; pitch: number; bank: number; attitude?: Rotation };
export type FlightRelease = 'bomb' | 'rocket';
export type FlightFrame = { pose: FlightPose; previous: FlightPose; speed: number; throttle: number; clearance: number;
  aim?: { x: number; y: number }; release?: { kind: FlightRelease; age: number }; rudder: number };
export type FlightExit = 'return' | 'collision' | 'boundary';
export type FlightSurface = (point: Point) => number;

const a10 = {
  launchSpeed: 128, launchClearance: 520, levelSpeed: 676 / 3.6, speedLimit: 695 / 3.6,
  thrust: 6.4, inducedDrag: .28, gravity: 9.81, liftResponse: 2.4, liftReferenceSpeed: 92,
  liftAtReferenceSpeed: 3.1, maxLoad: 5.5, maxBank: 1.06,
  turnRate: 2 * Math.PI / 29, pitchRate: .66, rollRate: 1.45, yawRate: .32,
  stallSpeed: 66, ceiling: 12497, wingspan: 17.5,
} as const;
export type FlightTuning = { [K in keyof typeof a10]: number };
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const damp = (from: number, to: number, response: number, dt: number) => to + (from - to) * Math.exp(-response * dt);
export const flightAngle = (radians: number) => Math.atan2(Math.sin(radians), Math.cos(radians));
export const flightViewFov = (focus: boolean) => focus ? 2 * Math.atan(Math.tan(65 * Math.PI / 360) / 3.5) * 180 / Math.PI : 65;
const forwardAxis = new Vector3(0, 0, -1);
const upAxis = new Vector3(0, 1, 0);
const rightAxis = new Vector3(1, 0, 0);
const rotation = ({ x, y, z, w }: Quaternion): Rotation => ({ x, y, z, w });

export class TestFlight {
  private readonly keys = new Set<FlightKey>();
  private previous: FlightPose;
  private pose: FlightPose;
  private readonly velocity = new Vector3();
  private readonly attitude = new Quaternion();
  private readonly aim = { x: 0, y: 0 };
  private readonly delta = new Quaternion();
  private readonly inverse = new Quaternion();
  private readonly theta = new Euler(0, 0, 0, 'YXZ');
  private readonly course = new Vector3();
  private readonly nose = new Vector3();
  private readonly travel = new Vector3();
  private readonly up = new Vector3();
  private readonly lift = new Vector3();
  private readonly right = new Vector3();
  private readonly screenRight = new Vector3(1, 0, 0);
  private readonly screenUp = new Vector3();
  private readonly maneuverRight = new Vector3();
  private verticalManeuver = false;
  private readonly rates = new Vector3();
  private throttle = .65;
  private clearance: number;
  private rudder = 0;
  private aspect = 16 / 9;
  private focus = false;
  private releaseAnimation?: FlightFrame['release'];

  constructor(origin: Point, yaw: number, private readonly surface: FlightSurface, initial?: FlightFrame,
    private readonly aircraft: FlightTuning = a10) {
    this.pose = initial ? { ...initial.pose } : { ...origin, y: surface(origin) + aircraft.launchClearance, yaw, pitch: 0, bank: 0 };
    const { attitude, pitch, bank } = this.pose;
    if (attitude) this.attitude.set(attitude.x, attitude.y, attitude.z, attitude.w);
    else this.attitude.setFromEuler(this.theta.set(pitch, this.pose.yaw, -bank, 'YXZ'));
    this.clearance = this.pose.y - surface(this.pose);
    const speed = Math.min(initial?.speed ?? aircraft.launchSpeed, aircraft.speedLimit);
    this.velocity.copy(forwardAxis).applyQuaternion(this.attitude).multiplyScalar(speed);
    if (initial) this.throttle = initial.throttle;
    this.previous = { ...this.pose };
  }

  key(code: FlightKey, down: boolean) {
    if (down) this.keys.add(code);
    else this.keys.delete(code);
  }

  clearKeys() { this.keys.clear(); }
  view(aspect: number, focus: boolean) {
    if (Number.isFinite(aspect) && aspect > 0) this.aspect = aspect;
    this.focus = focus;
  }
  look(dy: number, dx = 0, horizontal = 1, vertical = 1) {
    if (Number.isFinite(dx)) this.aim.x = clamp(this.aim.x + dx * horizontal, -.92, .92);
    if (Number.isFinite(dy)) this.aim.y = clamp(this.aim.y - dy * vertical, -.90, .90);
  }
  release(kind: FlightRelease) {
    if (!this.releaseAnimation || this.releaseAnimation.age > .42) this.releaseAnimation = { kind, age: 0 };
  }
  snapshot(): FlightFrame {
    return { pose: { ...this.pose }, previous: { ...this.previous }, speed: this.velocity.length(), throttle: this.throttle,
      aim: { ...this.aim },
      clearance: this.clearance, release: this.releaseAnimation && { ...this.releaseAnimation }, rudder: this.rudder };
  }

  get position(): Readonly<Point> { return this.pose; }

  step(dt: number, instructorResponse = 1): FlightExit | undefined {
    const { pose, rates, aircraft, velocity } = this;
    this.previous = { ...pose };
    const axis = (plus: FlightKey, minus: FlightKey) => Number(this.keys.has(plus)) - Number(this.keys.has(minus));
    this.throttle = clamp(this.throttle + axis('KeyW', 'KeyS') * .43 * dt, 0, 1.1);
    if (this.releaseAnimation && (this.releaseAnimation.age += dt) > .8) this.releaseAnimation = undefined;
    const speed = velocity.length();
    const stall = clamp((aircraft.stallSpeed - speed) / (aircraft.stallSpeed * .42), 0, 1);
    const control = 1 - .65 * stall;
    const response = clamp(instructorResponse, .5, 1.5);
    const inBody = this.inverse.copy(this.attitude).invert();
    const nose = this.nose.copy(forwardAxis).applyQuaternion(this.attitude);
    if (this.verticalManeuver && (Math.abs(nose.y) < .28 || Math.abs(this.aim.y) < .02)) this.verticalManeuver = false;
    if (!this.verticalManeuver && Math.hypot(nose.x, nose.z) > .001) this.screenRight.crossVectors(nose, upAxis).normalize();
    if (!this.verticalManeuver && Math.abs(nose.y) > .88 && Math.abs(this.aim.y) > .15
      && Math.sign(nose.y) === Math.sign(this.aim.y)) {
      this.verticalManeuver = true;
      this.maneuverRight.copy(this.screenRight);
    }
    if (this.verticalManeuver) this.screenRight.copy(this.maneuverRight).addScaledVector(nose, -this.maneuverRight.dot(nose)).normalize();
    this.screenUp.crossVectors(this.screenRight, nose).normalize();
    const lens = Math.tan(flightViewFov(this.focus) * Math.PI / 360);
    const target = this.course.copy(nose).addScaledVector(this.screenRight, this.aim.x * lens * this.aspect)
      .addScaledVector(this.screenUp, this.aim.y * lens).applyQuaternion(inBody);
    const pitchError = this.verticalManeuver ? Math.atan2(target.y, Math.hypot(target.x, target.z))
      : Math.atan(this.aim.y * lens);
    const yawError = this.verticalManeuver ? Math.atan2(-target.x, -target.z) : -Math.atan(this.aim.x * lens * this.aspect);
    const rollInput = axis('KeyD', 'KeyA'), yawInput = axis('KeyE', 'KeyQ');
    this.rudder = damp(this.rudder, yawInput, 6, dt);

    this.up.copy(upAxis).applyQuaternion(this.attitude);
    this.right.copy(rightAxis).applyQuaternion(this.attitude);
    const shore = Math.min(1, Math.hypot(this.up.y, this.right.y) * 2);
    const autoBank = clamp(-yawError * 2.2, -aircraft.maxBank, aircraft.maxBank);
    const currentBank = Math.atan2(this.right.y, this.up.y) * -1;
    const bankError = flightAngle(autoBank - currentBank);
    // Near vertical, keep the existing roll unless the pilot actively rolls the airframe.
    const bankRate = rollInput ? -rollInput * aircraft.rollRate : this.verticalManeuver ? 0 : -bankError * 2.7 * shore;
    const turnRate = aircraft.gravity * Math.tan(clamp(currentBank, -1, 1)) / Math.max(60, speed);
    const pitchRate = pitchError * 2.25 * response - stall * .32;
    const maxTurn = Math.min(aircraft.pitchRate, aircraft.maxLoad * aircraft.gravity / Math.max(speed, 45));
    const pitchCommand = clamp(pitchRate, -maxTurn, maxTurn);
    const yawCommand = clamp(yawError * .8 * response - turnRate * shore - this.rudder * .32, -aircraft.yawRate, aircraft.yawRate);
    const angular = this.verticalManeuver ? this.course.set(pitchCommand, yawCommand, 0)
      : this.course.copy(this.screenRight).multiplyScalar(pitchCommand).addScaledVector(upAxis, yawCommand).applyQuaternion(inBody);
    rates.x = damp(rates.x, angular.x * control, 7.5, dt);
    rates.y = damp(rates.y, angular.y * control, 7, dt);
    rates.z = damp(rates.z, (angular.z + clamp(bankRate, -aircraft.rollRate, aircraft.rollRate)) * control, 8, dt);
    this.attitude.multiply(this.delta.setFromEuler(this.theta.set(rates.x * dt, rates.y * dt, rates.z * dt, 'XYZ'))).normalize();

    nose.copy(forwardAxis).applyQuaternion(this.attitude);
    if (speed > 1e-5) this.travel.copy(velocity).divideScalar(speed);
    else this.travel.copy(nose);
    const flightPath = this.travel;
    const headingDot = nose.dot(flightPath);
    const liftLimit = Math.min(aircraft.maxLoad,
      aircraft.liftAtReferenceSpeed * (speed / aircraft.liftReferenceSpeed) ** 2) * (1 - .55 * stall);
    this.up.copy(upAxis).applyQuaternion(this.attitude);
    this.right.copy(rightAxis).applyQuaternion(this.attitude);
    const lift = this.lift.copy(this.up).addScaledVector(flightPath, -this.up.dot(flightPath)).normalize();
    const trim = aircraft.gravity * lift.y / Math.max(.38, lift.y ** 2);
    const incidence = Math.atan2(-flightPath.dot(this.up), Math.max(.01, headingDot));
    const liftForce = clamp(trim + incidence * speed * aircraft.liftResponse,
      -Math.min(2.2, liftLimit) * aircraft.gravity, liftLimit * aircraft.gravity);
    lift.multiplyScalar(liftForce);
    const load = lift.length() / aircraft.gravity;
    const thrust = aircraft.thrust * (Math.min(1, this.throttle) + .22 * Math.max(0, this.throttle - 1));
    const drag = (aircraft.thrust - aircraft.inducedDrag) * (speed / aircraft.levelSpeed) ** 2
      + aircraft.inducedDrag * load ** 2 * (1 + 2 * stall) + .27 * Math.max(0, speed - aircraft.levelSpeed);
    // Stall protection can lower the nose, but only gravity or engine thrust can add speed.
    velocity.addScaledVector(flightPath, -Math.min(speed, drag * dt)).addScaledVector(nose, thrust * dt)
      .addScaledVector(lift, dt);
    velocity.y -= aircraft.gravity * dt;
    // Resist air moving across the fuselage without snapping the whole velocity to the nose.
    velocity.addScaledVector(this.right, velocity.dot(this.right) * Math.expm1(-7 * dt));
    velocity.clampLength(0, aircraft.speedLimit);
    pose.x += velocity.x * dt;
    pose.z += velocity.z * dt;
    pose.y = Math.min(aircraft.ceiling, pose.y + velocity.y * dt);
    if (pose.y >= aircraft.ceiling && velocity.y > 0) velocity.y = 0;
    pose.attitude = rotation(this.attitude);
    pose.yaw = Math.atan2(-nose.x, -nose.z);
    pose.pitch = Math.atan2(nose.y, Math.hypot(nose.x, nose.z));
    pose.bank = currentBank;
    if (Math.max(Math.abs(pose.x), Math.abs(pose.z)) >= regionalWorldEdge) return 'boundary';
    const count = Math.max(1, Math.ceil(Math.hypot(pose.x - this.previous.x, pose.z - this.previous.z) / 3));
    for (let i = 1; i <= count; i++) {
      const t = i / count;
      const at = { x: this.previous.x + (pose.x - this.previous.x) * t, y: this.previous.y + (pose.y - this.previous.y) * t,
        z: this.previous.z + (pose.z - this.previous.z) * t };
      const clearance = at.y - this.surface(at);
      this.clearance = clearance;
      if (clearance < 2.4) return 'collision';
      if (clearance < 45) {
        for (const side of [-1, 1]) {
          const half = aircraft.wingspan / 2 * side;
          const span = this.right.copy(rightAxis).applyQuaternion(this.attitude);
          const wing = { x: at.x + span.x * half, y: at.y + span.y * half, z: at.z + span.z * half };
          if (wing.y - this.surface(wing) < .55) return 'collision';
        }
        for (const length of [7.4, -5.8]) {
          const end = { x: at.x + nose.x * length, y: at.y + nose.y * length, z: at.z + nose.z * length };
          if (end.y - this.surface(end) < .55) return 'collision';
        }
      }
    }
  }
}

export function flightObserver(frame: FlightFrame, dt: number): RegionalObserver & { speedX: number; speedZ: number } {
  const { pose, previous } = frame;
  return { ...pose, speedX: (pose.x - previous.x) / dt, speedZ: (pose.z - previous.z) / dt };
}

type Strike = { x: number; z: number; dx: number; dz: number; phase: 'approach' | 'pass'; elapsed: number };
export const airCannonRate = 70;
export const airCannonCapacity = 1174;

export class AirPatrol {
  private angle = 0;
  private pose: FlightPose;
  private previous: FlightPose;
  private strike?: Strike;
  private cooldown = 0;
  private reportAt = 44;
  private flybyAt = 0;
  private approaching = false;
  readonly speed = 175;

  constructor(private center: Point) {
    this.pose = { x: center.x + 4800, y: 730, z: center.z, yaw: Math.PI, pitch: 0, bank: 0 };
    this.previous = { ...this.pose };
  }

  snapshot(): FlightFrame {
    return { pose: { ...this.pose }, previous: { ...this.previous }, speed: this.speed, throttle: .82,
      clearance: this.pose.y - this.center.y, rudder: 0 };
  }
  remaining(time: number) { return Math.max(0, this.cooldown - time); }
  recenter(center: Point) { this.center = center; }
  adopt(pose: FlightPose) {
    this.pose = { ...pose, bank: 0, attitude: undefined };
    this.previous = { ...this.pose };
    this.angle = Math.atan2(pose.z - this.center.z, pose.x - this.center.x);
    this.approaching = false;
  }

  flyby(listener: Point, time: number) {
    const { pose, previous } = this;
    const dx = pose.x - previous.x, dz = pose.z - previous.z;
    const span = Math.hypot(dx, dz);
    const range = Math.hypot(pose.x - listener.x, pose.y - listener.y, pose.z - listener.z);
    if (span < .03 || range > 32000 || pose.y - listener.y > 2400) { this.approaching = false; return; }
    const projection = ((pose.x - listener.x) * dx + (pose.z - listener.z) * dz) / span;
    if (projection < -75) this.approaching = true;
    if (!this.approaching || projection <= 12 || time < this.flybyAt) return;
    this.approaching = false;
    this.flybyAt = time + 18;
    return pose;
  }
  queue(target: Point, dx: number, dz: number, time: number) {
    const span = Math.hypot(dx, dz);
    if (span < .01 || this.strike || time < this.cooldown) return false;
    this.strike = { x: target.x, z: target.z, dx: dx / span, dz: dz / span, phase: 'approach', elapsed: 0 };
    this.cooldown = time + 300;
    return true;
  }
  step(dt: number, time: number, report: (point: Point, ambient: boolean) => void,
    cannon: (origin: Point, target: { x: number; z: number }) => void) {
    this.previous = { ...this.pose };
    const pass = this.strike;
    if (pass?.phase === 'pass') {
      const before = pass.elapsed;
      pass.elapsed = Math.min(100 / this.speed, before + dt);
      const along = pass.elapsed * this.speed - 50;
      this.flyTo(pass.x + pass.dx * (along - 90), 143 - pass.elapsed * 20, pass.z + pass.dz * (along - 90), dt);
      for (let shot = Math.floor(before * airCannonRate); shot < Math.floor(pass.elapsed * airCannonRate); shot++) {
        const hit = Math.min(50, shot / airCannonRate * this.speed - 50);
        cannon(this.pose, { x: pass.x + pass.dx * hit, z: pass.z + pass.dz * hit });
      }
      if (pass.elapsed >= 100 / this.speed) this.strike = undefined;
      return;
    }
    if (pass) {
      const x = pass.x - 140 * pass.dx, z = pass.z - 140 * pass.dz;
      if (this.flyTo(x, 143, z, dt) < this.speed * dt) {
        pass.phase = 'pass';
        report(this.pose, false);
      }
      return;
    }
    this.angle += dt * this.speed / 4800;
    const t = this.angle;
    const cycle = (time + 8) % 48;
    const height = cycle < 8 ? 730 - 330 * Math.sin(cycle / 8 * Math.PI) : 730;
    this.flyTo(this.center.x + Math.cos(t) * 4800, height, this.center.z + Math.sin(t) * 4800, dt);
    if (time >= this.reportAt) {
      this.reportAt = time + 48;
      report(this.pose, true);
    }
  }
  private flyTo(x: number, y: number, z: number, dt: number) {
    const dx = x - this.pose.x, dz = z - this.pose.z, dy = y - this.pose.y;
    const span = Math.hypot(dx, dz, dy);
    if (span < 1e-8) return span;
    const travel = Math.min(1, this.speed * dt / span);
    if (Math.hypot(dx, dz) > .05) this.pose.yaw = Math.atan2(-dx, -dz);
    this.pose.pitch = Math.atan2(dy, Math.hypot(dx, dz));
    this.pose.x += dx * travel;
    this.pose.y += dy * travel;
    this.pose.z += dz * travel;
    return span;
  }
}
export function flightObjectiveScreen(x: number, y: number, z: number, horizontal: number, vertical: number) {
  const projectedX = x * horizontal, projectedY = y * vertical;
  const depth = Math.max(.01, -z);
  const scale = Math.max(Math.abs(projectedX) / .87, Math.abs(projectedY) / .73);
  if (z < 0 && scale <= depth) return { x: projectedX / depth, y: projectedY / depth, bearing: '' };
  const straightBehind = z >= 0 && scale < .001;
  const angle = straightBehind ? Math.PI : Math.atan2(projectedY, projectedX);
  const edgeX = Math.cos(angle), edgeY = Math.sin(angle);
  const edge = 1 / Math.max(Math.abs(edgeX) / .87, Math.abs(edgeY) / .73);
  const bearing = straightBehind ? '↶' : ['→', '↗', '↑', '↖', '←', '↙', '↓', '↘'][
    (Math.round(angle / (Math.PI / 4)) + 8) % 8];
  return { x: edgeX * edge, y: edgeY * edge, bearing };
}
