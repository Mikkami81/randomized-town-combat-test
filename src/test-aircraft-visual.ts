import { BoxGeometry, CylinderGeometry, DataTexture, Euler, ExtrudeGeometry, Group, LinearMipmapLinearFilter, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, NearestFilter, Quaternion, RepeatWrapping, Shape, ShapeGeometry, SRGBColorSpace, Vector3 } from 'three';
import { flightAngle, flightViewFov, type FlightFrame, type FlightPose } from './test-flight';

function camouflage() {
  const size = 32, pixels = new Uint8Array(size * size * 4);
  const palette = [[226, 226, 221], [195, 199, 199], [160, 168, 172], [124, 135, 142]];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const cell = Math.floor(x / 3) * 13 + Math.floor(y / 2) * 17;
    const patch = (cell * 31 ^ (x >> 2) * 19 ^ (y >> 2) * 51) >>> 0;
    pixels.set([...palette[patch % 4], 255], (y * size + x) * 4);
  }
  const map = new DataTexture(pixels, size, size);
  map.colorSpace = SRGBColorSpace;
  map.wrapS = map.wrapT = RepeatWrapping;
  map.magFilter = NearestFilter;
  map.minFilter = LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return map;
}

export class TestAircraftVisual {
  readonly root = new Group();
  readonly camera = { position: new Vector3(), quaternion: new Quaternion(), yaw: 0, pitch: 0, fov: 65, flight: true };
  private readonly paint = camouflage();
  private readonly materials = [new MeshStandardMaterial({ map: this.paint, roughness: .86 }),
    new MeshStandardMaterial({ color: 0x3e4b50, roughness: .32, metalness: .15 }),
    new MeshStandardMaterial({ color: 0x303337, roughness: .8 })];
  private readonly forward = new Vector3();
  private readonly rear = new Quaternion();
  private readonly next = new Quaternion();
  private readonly euler = new Euler(0, 0, 0, 'YXZ');
  private readonly decalMaterials = [new MeshBasicMaterial({ color: 0x27374d }), new MeshBasicMaterial({ color: 0xe4e6e8 }),
    new MeshBasicMaterial({ color: 0x9b3a39 })];
  private readonly released = new Map<string, Mesh[]>();
  private readonly rudders: Mesh[] = [];
  private readonly ailerons: Mesh[] = [];
  private readonly mountedBombs: Mesh[] = [];
  private followingPilot = false;
  private focused = false;

  constructor() {
    const [shell, canopy, dark] = this.materials;
    const add = (geometry: BoxGeometry | CylinderGeometry | ExtrudeGeometry, material: MeshStandardMaterial,
      x: number, y: number, z: number) => {
      const mesh = new Mesh(geometry, material);
      mesh.position.set(x, y, z);
      this.root.add(mesh);
      return mesh;
    };
    const axial = (front: number, back: number, length: number, material: MeshStandardMaterial,
      x: number, y: number, z: number) => {
      const mesh = add(new CylinderGeometry(front, back, length, 16), material, x, y, z);
      mesh.rotation.x = -Math.PI / 2;
      return mesh;
    };
    axial(1.1, .98, 9.5, shell, 0, 0, -.8);
    axial(.32, 1.1, 2.7, shell, 0, -.05, -6.9);
    axial(.98, .37, 3.2, shell, 0, .03, 5.5);
    axial(.64, .47, 2.5, canopy, 0, 1, -3.9).scale.x = .75;
    for (const side of [-1, 1]) {
      const wing = new Shape();
      wing.moveTo(0, -2.25);
      wing.lineTo(7.95 * side, -1.35);
      wing.lineTo(8.5 * side, -.4);
      wing.lineTo(8.3 * side, 1.15);
      wing.lineTo(1.2 * side, 2.8);
      wing.lineTo(0, 2);
      wing.closePath();
      const surface = add(new ExtrudeGeometry(wing, { depth: .24, bevelEnabled: false }), shell, 0, -.32, .6);
      surface.rotation.x = Math.PI / 2;
      this.wingInsignia(side * 5.35, .55);
      this.ailerons.push(add(new BoxGeometry(2.85, .17, .55), shell, 6.8 * side, -.38, 1.78));
      axial(.92, .72, 3.25, shell, 1.42 * side, .62, 2.9);
      axial(.69, .58, .08, dark, 1.42 * side, .62, 1.25);
      axial(.45, .57, .15, dark, 1.42 * side, .62, 4.6);
      this.rudders.push(add(new BoxGeometry(.24, 2.05, 1.82), shell, 2.65 * side, 1.03, 6.15));
      axial(.27, .25, 1.75, shell, 3.1 * side, -.75, -.45);
      this.mountedBombs.push(axial(.21, .14, 1.45, dark, 4.15 * side, -.85, -.9));
      const rocket = axial(.13, .1, .9, dark, 3.1 * side, -.75, -.6);
      const bomb = axial(.24, .14, 1.55, dark, 4.15 * side, -.85, -.9);
      for (const [kind, mesh] of [['rocket', rocket], ['bomb', bomb]] as const) {
        const row = this.released.get(kind) ?? [];
        row.push(mesh);
        this.released.set(kind, row);
        mesh.visible = false;
      }
    }
    add(new BoxGeometry(6.3, .22, 2.25), shell, 0, .28, 5.85);
    this.root.visible = false;
  }

  private wingInsignia(x: number, z: number) {
    const polygon = (points: [number, number][], material: number, height: number) => {
      const shape = new Shape();
      shape.moveTo(...points[0]);
      for (const p of points.slice(1)) shape.lineTo(...p);
      shape.closePath();
      const mesh = new Mesh(new ShapeGeometry(shape), this.decalMaterials[material]);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(x, height, z);
      this.root.add(mesh);
    };
    const bar = (width: number, height: number): [number, number][] =>
      [[-width, -height], [width, -height], [width, height], [-width, height]];
    polygon(bar(.84, .21), 0, -.305);
    polygon(bar(.78, .154), 1, -.303);
    polygon(bar(.76, .044), 2, -.301);
    polygon(Array.from({ length: 32 }, (_, i) => [Math.sin(i * Math.PI / 16) * .41, Math.cos(i * Math.PI / 16) * .41]), 0, -.298);
    polygon(Array.from({ length: 10 }, (_, i) => {
      const radius = i % 2 ? .139 : .36, angle = i * Math.PI / 5;
      return [Math.sin(angle) * radius, Math.cos(angle) * radius];
    }), 1, -.295);
  }

  private orientation(out: Quaternion, pose: FlightPose) {
    const q = pose.attitude;
    return q ? out.set(q.x, q.y, q.z, q.w) : out.setFromEuler(this.euler.set(pose.pitch, pose.yaw, -pose.bank));
  }

  update(frame: FlightFrame | undefined, origin: { x: number; z: number }, alpha: number, dt = 1 / 60, focus = false) {
    this.root.visible = frame !== undefined;
    if (!frame) { this.followingPilot = false; return; }
    const { pose, previous } = frame;
    const mix = (a: number, b: number) => a + (b - a) * alpha;
    this.root.position.set(mix(previous.x, pose.x) - origin.x, mix(previous.y, pose.y), mix(previous.z, pose.z) - origin.z);
    this.root.quaternion.copy(this.orientation(this.rear, previous).slerp(this.orientation(this.next, pose), alpha));
    for (const rudder of this.rudders) rudder.rotation.set(-.25, frame.rudder * .33, 0);
    for (const [i, aileron] of this.ailerons.entries()) aileron.rotation.x = (i ? 1 : -1) * pose.bank * .32;
    for (const bomb of this.mountedBombs) bomb.visible = frame.release?.kind !== 'bomb';
    for (const [kind, pieces] of this.released) {
      const age = frame.release?.kind === kind ? frame.release.age : undefined;
      for (const [index, piece] of pieces.entries()) {
        piece.visible = age !== undefined;
        if (age === undefined) continue;
        const elapsed = age - (kind === 'rocket' ? index * .07 : 0);
        piece.visible = elapsed >= 0;
        piece.position.y = -.85 - (kind === 'bomb' ? elapsed ** 2 * 11 : elapsed * 1.4);
        piece.position.z = -.8 + (kind === 'bomb' ? elapsed * 14 : -elapsed * 84);
      }
    }
    this.forward.set(0, 0, -1).applyQuaternion(this.root.quaternion);
    const horizontal = Math.hypot(this.forward.x, this.forward.z);
    const yaw = horizontal > .004 ? Math.atan2(-this.forward.x, -this.forward.z) : this.camera.yaw;
    const pitch = Math.atan2(this.forward.y, horizontal);
    const yawDelta = flightAngle(yaw - this.camera.yaw);
    const poleCrossed = Math.abs(yawDelta) > Math.PI / 2 && horizontal < .35;
    const blend = frame.aim && this.followingPilot && focus === this.focused && !focus && !poleCrossed
      ? 1 - Math.exp(-18 * dt) : 1;
    this.camera.yaw += yawDelta * blend;
    this.camera.pitch += (pitch - this.camera.pitch) * blend;
    this.camera.quaternion.setFromEuler(this.euler.set(this.camera.pitch, this.camera.yaw, 0, 'YXZ'));
    this.camera.position.copy(this.root.position).addScaledVector(this.forward, focus ? 8.2 : -30);
    this.camera.position.y += focus ? .52 : 8.5;
    this.camera.fov = flightViewFov(focus);
    this.focused = focus;
    this.followingPilot = Boolean(frame.aim);
    return this.camera;
  }

  dispose() {
    this.root.removeFromParent();
    for (const mesh of this.root.children) if (mesh instanceof Mesh) mesh.geometry.dispose();
    for (const material of this.materials) material.dispose();
    for (const material of this.decalMaterials) material.dispose();
    this.paint.dispose();
  }
}
