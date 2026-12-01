import { MathUtils, Vector3 } from 'three';
import type { Arena, Block } from './arena';
import { controls, coverMotion, stanceMotion } from './config';
import { exposedCoverThreat } from './cover-safety';

type Axis = 'x' | 'z';
const bodyMargin = .40;
const wallOffset = controls.radius + coverMotion.gap;
const seamTolerance = .14;
export const coverLevel = (height: number) => height < 1.25 ? 'low' : height < 1.62 ? 'medium' : 'high';
export function tacticalCoverHeight(height: number) {
  const level = coverLevel(height);
  if (level === 'low') return .94;
  return stanceMotion[level === 'medium' ? 'kneeling' : 'standing'].aimHeight + .24;
}
const faces = [
  ['x', -1], ['x', 1], ['z', -1], ['z', 1],
] as const;

interface Face {
  block: Block;
  normal: Axis;
  tangent: Axis;
  sign: -1 | 1;
  surface: number;
  plane: number;
  min: number;
  max: number;
  innerMin: number;
  innerMax: number;
  along: number;
  facing: number;
  height: number;
}

type VaultPoint = Pick<Block, 'x' | 'y' | 'z'>;
type Connection = { face: Face; at: number; entry: number; direction: number };

function blockFace(block: Block, normal: Axis, sign: Face['sign'], y: number): Face | undefined {
  if (block.kind === 'boundary' || block.kind === 'structure' && !block.furnitureCover) return;
  const height = block.y + block.height / 2 - y;
  if (height < .45 || (block.base ?? 0) - y > .36) return;
  const tangent = normal === 'x' ? 'z' : 'x';
  const halfNormal = (normal === 'x' ? block.width : block.depth) / 2;
  const halfTangent = (normal === 'x' ? block.depth : block.width) / 2;
  if (halfTangent < bodyMargin) return;
  const surface = block[normal] + sign * halfNormal;
  const min = block[tangent] - halfTangent, max = block[tangent] + halfTangent;
  const facing = normal === 'x' ? sign * Math.PI / 2 : sign === 1 ? 0 : Math.PI;
  return { block, normal, sign, tangent, surface, plane: surface + sign * wallOffset,
    min, max, innerMin: min + bodyMargin, innerMax: max - bodyMargin, height, facing, along: 0 };
}

function findFace(arena: Arena, reach: number, approachYaw?: number, threats: readonly VaultPoint[] = [], tacticalBlocks?: readonly Block[]) {
  let closest: Face | undefined;
  let distance = reach;
  const { position } = arena;
  for (const block of tacticalBlocks ?? arena.blocks) {
    for (const [normal, sign] of faces) {
      const face = blockFace(block, normal, sign, position.y);
      if (!face || (position[normal] - face.surface) * sign < 0) continue;
      if (approachYaw !== undefined && Math.cos(approachYaw - face.facing) < 0.7) continue;
      face.along = MathUtils.clamp(position[face.tangent], face.innerMin, face.innerMax);
      const travel = Math.hypot(position[normal] - face.plane, position[face.tangent] - face.along);
      if (travel > distance) continue;
      if (threats.length || tacticalBlocks) {
        const hide = { x: position.x, y: position.y, z: position.z };
        hide[face.normal] = face.plane;
        hide[face.tangent] = face.along;
        if (!arena.botSegment(position, hide, false, true)) continue;
        if (exposedCoverThreat(arena, hide, tacticalCoverHeight(face.height), threats)) continue;
      }
      distance = travel;
      closest = face;
    }
  }
  return closest;
}

export class Cover {
  private face?: Face;
  private approach?: Face;
  private approachTime = 0;
  private approachReach = coverMotion.landingReach;
  private exitTime = 0;
  private exitDirection = 0;
  private connections = new Map<number, Connection | undefined>();
  private blockedAtSeam = 0;
  private heldLateral = 0;
  private alongDirection = 0;
  moveSide = 0;

  constructor(private readonly arena: Arena) {}

  authorityPose() { return { face: this.face, approach: this.approach, moveSide: this.moveSide }; }

  readAuthorityPose({ face, approach, moveSide }: ReturnType<Cover['authorityPose']>) {
    this.face = face;
    this.approach = approach;
    this.moveSide = moveSide;
  }

  get attached() { return this.face !== undefined; }
  get height() { return this.face?.height ?? 0; }
  get level() { return this.face ? coverLevel(this.height) : null; }
  get attaching() { return this.approach !== undefined; }
  get lowHeight() { return this.level === 'low' ? this.height : 0; }
  cameraSide(yaw: number) {
    const face = this.face;
    if (!face) return 1;
    const delta = this.arena.position[face.tangent] - face.along;
    if (Math.abs(delta) < .08) return 1;
    const cameraRight = face.tangent === 'x' ? Math.cos(yaw) : -Math.sin(yaw);
    return delta * cameraRight < 0 ? -1 : 1;
  }
  get backYaw() { return this.face ? this.face.facing + Math.PI : undefined; }
  get leanRoom() {
    const face = this.face;
    if (!face) return 1;
    const along = this.arena.position[face.tangent];
    const clearance = Math.min(along - face.min, face.max - along);
    return MathUtils.clamp((clearance - .45) / .75, 0, 1);
  }

  aimingOver(yaw: number) {
    return (this.level === 'low' || this.level === 'medium') && this.face !== undefined
      && Math.cos(yaw - this.face.facing) > 0.08;
  }

  toggle() {
    if (this.face || this.approach) {
      this.detach();
      return;
    }
    this.attachNearby();
  }

  attachNearby(reach = coverMotion.reach, approachYaw?: number, protectedFrom?: VaultPoint) {
    if (this.face || this.approach) return;
    this.approach = findFace(this.arena, reach, approachYaw, protectedFrom ? [protectedFrom] : []);
    this.approachReach = protectedFrom ? reach : coverMotion.landingReach;
    this.approachTime = 0;
  }

  exposedTo(threats: readonly VaultPoint[]) {
    const face = this.face ?? this.approach;
    if (!face) return false;
    const point = { ...this.arena.position };
    point[face.normal] = face.plane;
    point[face.tangent] = face.along;
    return Boolean(exposedCoverThreat(this.arena, point, tacticalCoverHeight(face.height), threats));
  }

  attachTactical(reach: number, block?: Block, threats: readonly VaultPoint[] = []) {
    if (this.face || this.approach) return;
    const { position } = this.arena;
    this.approach = findFace(this.arena, reach, undefined, threats,
      block ? [block] : this.arena.nearbyCover(position.x, position.z, reach));
    this.approachReach = reach;
    this.approachTime = 0;
  }

  stepApproach(dt: number) {
    const face = this.approach;
    if (!face) return;
    this.approachTime += dt;
    this.moveTo(face, face.along, coverMotion.attachSpeed * dt);
    if (this.at(face, face.along)) {
      face.height = face.block.y + face.block.height / 2 - this.arena.position.y;
      this.face = face;
      this.approach = undefined;
    } else if (this.approachTime >= this.approachReach / coverMotion.attachSpeed + 0.2) {
      this.approach = undefined;
    }
  }

  step(lateral: number, forward: number, aiming: boolean, yaw: number, dt: number, pace = 1) {
    const face = this.face;
    if (!face) return;

    const cameraRight = face.tangent === 'x' ? Math.cos(yaw) : -Math.sin(yaw);
    const right = Math.abs(cameraRight) > 0.1 ? Math.sign(cameraRight)
      : face.tangent === 'x' ? Math.cos(face.facing) : -Math.sin(face.facing);
    const awayFromCover = Math.cos(yaw - face.facing) <= 0;
    const steppingAway = forward < 0 || (forward > 0 && awayFromCover);
    if (lateral !== this.heldLateral || steppingAway) this.blockedAtSeam = 0;
    if (!lateral || steppingAway || !this.heldLateral) this.alongDirection = lateral * right;
    else if (lateral !== this.heldLateral) this.alongDirection *= -1;
    this.heldLateral = steppingAway ? 0 : lateral;
    const restRight = face.tangent === 'x' ? -Math.cos(face.facing) : Math.sin(face.facing);
    const direction = steppingAway ? 0 : this.alongDirection;
    const alongWall = this.arena.position[face.tangent];
    // Do not retain unconsumed strafe movement after collision or a seam transition.
    if (this.level !== 'high') face.along = alongWall;
    this.moveSide = direction * restRight;
    const step = coverMotion.speed * pace * dt;
    const next = face.along + direction * step;
    const edge = direction < 0 ? face.innerMin : face.innerMax;
    const joint = direction && Math.abs(next - edge) < .82 ? this.connection(face, direction) : undefined;
    if (joint) {
      const reached = (next - joint.at) * direction >= 0;
      face.along = reached ? joint.at : next;
      const { x, z } = this.arena.position;
      this.moveTo(face, face.along, coverMotion.peekSpeed * dt);
      this.exitTime = this.exitDirection = 0;
      if (reached && this.at(face, joint.at)) {
        this.face = joint.face;
        this.face.along = joint.entry;
        this.alongDirection = joint.direction;
        this.connections.clear();
        this.blockedAtSeam = 0;
      } else {
        const position = this.arena.position;
        const moved = Math.hypot(position.x - x, position.z - z);
        this.blockedAtSeam = moved < .001 ? this.blockedAtSeam + dt : 0;
        if (this.blockedAtSeam >= coverMotion.exitHold) {
          this.connections.set(direction, undefined);
          face.along = MathUtils.clamp(position[face.tangent], face.innerMin, face.innerMax);
        }
      }
      return;
    }
    const crossingEdge = direction && (next - edge) * direction > 0 ? direction : 0;
    const exit = steppingAway ? (forward < 0 ? 2 : 3) : crossingEdge;
    if (!exit || exit !== this.exitDirection) this.exitTime = 0;
    else this.exitTime += dt;
    this.exitDirection = exit;
    if (this.exitTime >= coverMotion.exitHold) {
      this.detach();
      return;
    }
    face.along = crossingEdge ? edge : next;
    const leftDistance = face.along - face.innerMin;
    const rightDistance = face.innerMax - face.along;
    const offset = controls.radius + coverMotion.gap + 0.28;
    let peek: number | undefined;
    const peekSide = leftDistance < rightDistance ? -1 : 1;
    if (aiming && !awayFromCover && !crossingEdge && this.level === 'high'
      && Math.min(leftDistance, rightDistance) <= coverMotion.edgeReach) {
      const adjacent = this.connection(face, peekSide);
      if (!adjacent || adjacent.face.normal !== face.normal && adjacent.face.sign === peekSide) {
        peek = peekSide < 0 ? face.min - offset : face.max + offset;
      }
    }

    const destination = peek ?? face.along;
    const along = this.arena.position[face.tangent];
    const retracting = peek === undefined && (along < face.innerMin || along > face.innerMax);
    this.moveTo(face, destination, coverMotion.peekSpeed * (retracting ? 2 : 1) * dt);
    if (peek === undefined) face.height = face.block.y + face.block.height / 2 - this.arena.position.y;
  }

  conceal() {
    this.moveSide = 0;
    this.heldLateral = 0;
    this.exitTime = this.exitDirection = 0;
    if (!this.face) return;
    this.moveTo(this.face, this.face.along);
  }

  detach() {
    this.moveSide = 0;
    this.face = undefined;
    this.approach = undefined;
    this.connections.clear();
    this.heldLateral = this.alongDirection = 0;
    this.blockedAtSeam = 0;
    this.exitTime = this.exitDirection = 0;
  }

  vault(yaw: number) {
    const face = this.face;
    if (!face || this.level !== 'low' || Math.cos(yaw - face.facing) < 0.6) return;
    const { block, normal, tangent } = face;
    const destination = { ...this.arena.position, [normal]: 2 * block[normal] - face.plane, [tangent]: face.along };
    const height = block.y + block.height / 2 + 0.08;
    const { x, y, z } = this.arena.position;
    destination.y = this.arena.surfaceHeight(destination.x, destination.z, height);
    return this.planVault({ x, y, z }, destination, height, false);
  }

  vaultWindow(yaw: number) {
    const { position, layout } = this.arena;
    if (!layout) return;
    const forward = { x: -Math.sin(yaw), z: -Math.cos(yaw) };
    for (const window of layout.windows) {
      const { normal, sill, thickness } = window;
      const tangent = normal === 'x' ? 'z' : 'x';
      const distance = position[normal] - window[normal];
      const rise = sill - position.y;
      if (rise < .55 || rise > 1.28 || Math.abs(distance) > 1.15
        || Math.sign(distance) * forward[normal] > -.6
        || Math.abs(position[tangent] - window[tangent]) > window.width / 2 - controls.radius - .06) continue;
      const start = { ...position };
      const end = { ...start, [normal]: window[normal] - Math.sign(distance) * (thickness / 2 + controls.radius + .16) };
      end.y = this.arena.surfaceHeight(end.x, end.z, sill + .06);
      if (sill - end.y < .45 || sill - end.y > 1.3) continue;
      const path = this.planVault(start, end, sill + .045, true);
      if (path) return path;
    }
  }

  private planVault(start: VaultPoint, end: VaultPoint, height: number, tucked: boolean) {
    const path = [start, { ...start, y: height }, { ...end, y: height }, end];
    for (let leg = 1; leg < path.length; leg += 1) {
      const a = path[leg - 1], b = path[leg];
      const samples = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / 0.10);
      for (let sample = 1; sample <= samples; sample += 1) {
        const t = sample / samples;
        if (!this.arena.canOccupy(MathUtils.lerp(a.x, b.x, t), MathUtils.lerp(a.y, b.y, t),
          MathUtils.lerp(a.z, b.z, t), tucked)) return;
      }
    }
    this.detach();
    return { start, end, height, tucked };
  }

  private at(face: Face, along: number) {
    const { position } = this.arena;
    return Math.hypot(position[face.normal] - face.plane, position[face.tangent] - along) < 0.045;
  }

  private connection(face: Face, direction: number) {
    if (this.connections.has(direction)) return this.connections.get(direction);
    const y = this.arena.position.y;
    const edge = direction < 0 ? face.min : face.max;
    let best: Connection | undefined;
    let bestDistance = Infinity;
    const x = face.normal === 'x' ? face.surface : edge;
    const z = face.normal === 'z' ? face.surface : edge;
    for (const block of this.arena.nearbyCover(x, z, 1)) {
      const flat = block === face.block ? undefined : blockFace(block, face.normal, face.sign, y);
      if (flat && Math.abs(flat.surface - face.surface) < .035) {
        const entry = direction < 0 ? flat.max : flat.min;
        const gap = (entry - edge) * direction;
        if (Math.abs(gap) <= seamTolerance && (direction < 0 ? flat.min < face.min : flat.max > face.max)
          && Math.abs(gap) < bestDistance) {
          best = { face: flat, at: edge, entry: edge, direction };
          bestDistance = Math.abs(gap);
        }
      }
      for (const sign of [-1, 1] as const) {
        const corner = blockFace(block, face.tangent, sign, y);
        if (!corner) continue;
        const along = face.plane;
        if (face.surface < corner.min - seamTolerance || face.surface > corner.max + seamTolerance) continue;
        const error = Math.abs(corner.surface - edge);
        if (error > .30 || error >= bestDistance) continue;
        const turn = sign === direction ? -face.sign : face.sign;
        const limit = turn < 0 ? corner.innerMin : corner.innerMax;
        if ((limit - along) * turn < .12) continue;
        const pivot = { [face.normal]: face.plane, [face.tangent]: corner.plane } as Record<Axis, number>;
        const point = { ...pivot, [face.normal]: along + turn * .20 };
        if (this.arena.surfaceHeight(pivot.x, pivot.z, y + .26) < y - .32
          || this.arena.surfaceHeight(point.x, point.z, y + .26) < y - .32) continue;
        best = { face: corner, at: corner.plane, entry: along, direction: turn };
        bestDistance = error;
      }
    }
    this.connections.set(direction, best);
    return best;
  }

  private moveTo(face: Face, along: number, limit = Infinity) {
    const { position } = this.arena;
    const normal = face.plane - position[face.normal];
    const tangent = along - position[face.tangent];
    const distance = Math.hypot(normal, tangent);
    if (distance < 0.0001) return;
    const scale = Math.min(1, limit / distance);
    this.arena.move((face.normal === 'x' ? normal : tangent) * scale, (face.normal === 'x' ? tangent : normal) * scale);
  }
}
