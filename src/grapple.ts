import { BoxGeometry, CylinderGeometry, Group, Mesh, MeshLambertMaterial, Vector3 } from 'three';
import type { Arena } from './arena';
import type { Player } from './player';

const steel = new MeshLambertMaterial({ color: 0xa0a9a7 });
const ropeMaterial = new MeshLambertMaterial({ color: 0xb49664 });
const shaft = new CylinderGeometry(.04, .055, .32, 9);
const tooth = new BoxGeometry(.065, .18, .065);
const cable = new CylinderGeometry(.024, .024, 1, 8);
const wallClearance = .78;

export function clawModel() {
  const group = new Group();
  group.add(new Mesh(shaft, steel));
  for (let i = 0; i < 3; i++) {
    const finger = new Group();
    finger.rotation.y = i * 2 * Math.PI / 3;
    const arm = new Mesh(tooth, steel), tip = new Mesh(tooth, steel);
    arm.position.set(.08, .05, 0); arm.rotation.z = -.85;
    tip.position.set(.143, -.026, 0); tip.rotation.z = .4;
    finger.add(arm, tip);
    group.add(finger);
  }
  return group;
}

type Face = {
  x: number; z: number; nx: number; nz: number;
  min: number; max: number; roof: number; lip: number;
};
type Rope = { face: Face; across: number; ground: number; area: string; visual: Group };

function wallAt(arena: Arena, look: Vector3): { face: Face; across: number } | undefined {
  if (look.y < .27 || Math.hypot(look.x, look.z) < .07) return;
  const { x, y, z } = arena.position;
  const geometry = arena.layout.architecture?.length
    ? arena.layout.architecture.map(b => ({ cells: b.cells, roof: b.y + b.levels * 3 }))
    : arena.layout.buildings.filter(b => Math.abs(b.x - x) <= b.w / 2 + 3 && Math.abs(b.z - z) <= b.d / 2 + 3)
      .map(b => ({ cells: [b], roof: arena.surfaceHeight(b.x, b.z, Math.max(y + 48, 65)) }));
  let nearest: { face: Face; across: number } | undefined;
  let best = 2.4;
  for (const { cells, roof } of geometry) {
    if (roof < y + 1.1) continue;
    for (const cell of cells) {
      if (Math.abs(x - cell.x) > cell.w / 2 + 3 || Math.abs(z - cell.z) > cell.d / 2 + 3) continue;
      for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const edgeX = cell.x + nx * cell.w / 2, edgeZ = cell.z + nz * cell.d / 2;
        if (cells.some(c => c !== cell && Math.abs(c.x - edgeX - nx * .1) < c.w / 2
          && Math.abs(c.z - edgeZ - nz * .1) < c.d / 2)) continue;
        const gap = (x - edgeX) * nx + (z - edgeZ) * nz;
        if (gap < .14 || gap > best || -(look.x * nx + look.z * nz) < .07) continue;
        const half = (nx ? cell.d : cell.w) / 2;
        const across = (x - edgeX) * nz - (z - edgeZ) * nx;
        if (Math.abs(across) > half - .65) continue;
        const edgePointX = edgeX + across * nz, edgePointZ = edgeZ - across * nx;
        const landing = { x: edgePointX - nx * 1.12, z: edgePointZ - nz * 1.12 };
        if (Math.abs(arena.surfaceHeight(landing.x, landing.z, roof + .8) - roof) > .2
          || !arena.canOccupy(landing.x, roof + .06, landing.z)) continue;
        const face = { x: edgeX, z: edgeZ, nx, nz, min: -half + .65, max: half - .65, roof, lip: roof + 1.01 };
        nearest = { face, across };
        best = gap;
      }
    }
  }
  return nearest;
}

export class Grapple {
  readonly root = new Group();
  ready = true;
  private area = '0:0';
  private readonly ropes: Rope[] = [];
  private current?: { rope: Rope; across: number; flight?: { progress: number; from: Vector3; to: Vector3; hook: Group; line: Mesh } };
  private replicaClimbing = false;
  get climbing() { return Boolean(this.current) || this.replicaClimbing; }

  authorityVisuals() {
    return { ready: this.ready, climbing: this.climbing, ropes: this.ropes.map(({ visual }) => {
      const line = visual.children[0], hook = visual.children[1];
      return { visible: visual.visible, height: line.scale.y, line: line.position.toArray(),
        lineVisible: line.visible, hook: hook.position.toArray() };
    }) };
  }

  readAuthorityVisuals(state: ReturnType<Grapple['authorityVisuals']>) {
    this.ready = state.ready;
    this.replicaClimbing = state.climbing;
    while (this.root.children.length > state.ropes.length) this.root.remove(this.root.children[this.root.children.length - 1]);
    for (const [index, rope] of state.ropes.entries()) {
      let visual = this.root.children[index];
      if (!visual) {
        visual = new Group().add(new Mesh(cable, ropeMaterial), clawModel());
        this.root.add(visual);
      }
      const [line, hook] = visual.children;
      visual.visible = rope.visible;
      line.scale.y = rope.height;
      line.position.fromArray(rope.line);
      line.visible = rope.lineVisible;
      hook.position.fromArray(rope.hook);
    }
  }

  detach() {
    const flight = this.current?.flight;
    if (flight) { flight.hook.position.copy(flight.to); flight.line.visible = true; }
    this.current = undefined;
  }
  reset() { this.detach(); this.ropes.length = 0; this.root.clear(); this.ready = true; this.replicaClimbing = false; }

  setArea(x: number, z: number) {
    this.detach();
    this.area = `${x}:${z}`;
    for (const rope of this.ropes) rope.visual.visible = rope.area === this.area;
  }

  engage(arena: Arena, player: Player, look: Vector3, deploy: boolean) {
    if (this.current) return false;
    const { x, y, z } = arena.position;
    let rope = this.ropes.find(entry => {
      const { face, across, ground } = entry;
      return entry.area === this.area && y >= ground - .3 && y <= face.lip + .25
        && Math.hypot(x - (face.x + face.nx * wallClearance + face.nz * across),
          z - (face.z + face.nz * wallClearance - face.nx * across)) < (y >= face.roof - .05 ? 2.12 : 1.2);
    });
    let flight: NonNullable<Grapple['current']>['flight'];
    if (!rope && deploy && this.ready) {
      const anchor = wallAt(arena, look);
      if (!anchor) return false;
      const { face, across } = anchor;
      const rx = face.x + face.nx * .53 + face.nz * across, rz = face.z + face.nz * .53 - face.nx * across;
      const ground = arena.ground(rx, rz);
      const visual = new Group();
      const line = new Mesh(cable, ropeMaterial);
      line.scale.y = face.lip - ground;
      line.position.set(rx, (ground + face.lip) / 2, rz);
      const hook = clawModel();
      const from = new Vector3(x, y + 1.25, z);
      const to = new Vector3(rx - face.nx * .17, face.lip, rz - face.nz * .17);
      hook.position.copy(from);
      line.visible = false;
      flight = { progress: 0, from, to, hook, line };
      visual.add(line, hook);
      this.root.add(visual);
      rope = { face, across, ground, visual, area: this.area };
      this.ropes.push(rope);
      this.ready = false;
    }
    if (!rope) return false;
    player.standForClimb();
    this.current = { rope, across: rope.across, flight };
    return true;
  }

  step(arena: Arena, player: Player, dt: number) {
    const climb = this.current;
    if (!climb) return false;
    if (climb.flight) {
      const flight = climb.flight;
      const t = Math.min(1, flight.progress += dt / .35);
      flight.hook.position.copy(flight.from).lerp(flight.to, t);
      if (t === 1) { flight.line.visible = true; climb.flight = undefined; }
      return true;
    }
    const { face, ground } = climb.rope;
    const keys = player.keys;
    const vertical = Number(keys.has('forward')) - Number(keys.has('back'));
    const lateral = Number(keys.has('right')) - Number(keys.has('left'));
    const across = Math.max(face.min, Math.min(face.max, climb.across + lateral * dt * 1.9));
    const y = Math.max(ground, Math.min(face.lip, arena.position.y + vertical * dt * 2.8));
    const x = face.x + face.nx * wallClearance + face.nz * across;
    const z = face.z + face.nz * wallClearance - face.nx * across;
    if (vertical > 0 && y >= face.lip) {
      const lx = x - face.nx * (wallClearance + 1.12), lz = z - face.nz * (wallClearance + 1.12);
      if (arena.canOccupy(lx, face.roof + .06, lz)) {
        arena.place(lx, face.roof + .025, lz);
        this.detach();
        return true;
      }
    }
    if (arena.canOccupy(x, y + .045, z)) {
      climb.across = across;
      arena.place(x, y, z);
      player.bodyYaw = Math.atan2(face.nx, face.nz);
      if (vertical || lateral) player.gait += dt * 5;
    }
    if (vertical < 0 && y <= ground + .01) this.detach();
    return true;
  }
}
