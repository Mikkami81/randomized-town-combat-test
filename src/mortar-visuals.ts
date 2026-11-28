import { BoxGeometry, CylinderGeometry, Group, InstancedMesh, LatheGeometry, Matrix4, Mesh,
  MeshBasicMaterial, MeshLambertMaterial, RingGeometry, Vector2, Vector3, type BufferGeometry } from 'three';
import { mortarShellPosition, type DefenseMortar, type MortarShell } from './defense-mortar';

export class MortarVisuals {
  readonly root = new Group();
  private readonly tubes: Group[] = [];
  private readonly flashes: Mesh[] = [];
  private readonly supports: Group[] = [];
  private readonly shells: InstancedMesh;
  private readonly shellPosition = new Vector3();
  private readonly shellMatrix = new Matrix4();

  constructor(positions: readonly { x: number; y: number; z: number }[]) {
    const steel = new MeshLambertMaterial({ color: 0x424c3b });
    const dark = new MeshLambertMaterial({ color: 0x292e29 });
    const flash = new MeshBasicMaterial({ color: 0xffbd62 });
    for (const point of positions) {
      const platform = new Group();
      platform.position.set(point.x, point.y, point.z);
      const support = new Group(); platform.add(support);
      const foot = new Mesh(new CylinderGeometry(.43, .46, .055, 24), dark);
      foot.position.y = .038; support.add(foot);
      const plateRing = new Mesh(new RingGeometry(.30, .43, 24), steel);
      plateRing.rotation.x = -Math.PI / 2; plateRing.position.y = .069;
      support.add(plateRing);
      const swivel = new Mesh(new CylinderGeometry(.126, .19, .12, 14), steel);
      swivel.position.y = .11; support.add(swivel);
      for (const side of [-1, 1]) {
        const from = new Vector3(side * .46, .09, .68);
        const to = new Vector3(side * .095, .67, .22);
        const leg = new Mesh(new CylinderGeometry(.021, .029, from.distanceTo(to), 10), dark);
        leg.position.copy(from).lerp(to, .5);
        leg.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), to.sub(from).normalize());
        const pad = new Mesh(new BoxGeometry(.13, .045, .19), dark);
        pad.position.copy(from).y = .041;
        support.add(leg, pad);
      }
      const brace = new Mesh(new BoxGeometry(.28, .065, .09), steel);
      brace.position.set(0, .57, .26); support.add(brace);
      const ammo = new Mesh(new BoxGeometry(.66, .27, .37), steel);
      ammo.position.set(1.28, .135, .93); platform.add(ammo);
      const tube = new Group();
      tube.position.y = .103;
      const barrel = new Mesh(new LatheGeometry([
        [.034, 0], [.066, .04], [.075, .14], [.060, .27], [.060, .81], [.069, .82],
        [.069, 1.18], [.088, 1.25], [.092, 1.42], [.061, 1.42], [.056, 1.28], [.048, 1.08],
      ].map(([r, h]) => new Vector2(r, h)), 22), dark);
      tube.add(barrel);
      for (const h of [.27, .68, .79, 1.12]) {
        const collar = new Mesh(new CylinderGeometry(.081, .079, .038, 18), steel);
        collar.position.y = h; tube.add(collar);
      }
      const sight = new Mesh(new BoxGeometry(.095, .135, .076), steel);
      sight.position.set(-.091, .77, 0); tube.add(sight);
      const blast = new Mesh(new CylinderGeometry(.14, .065, .26, 8), flash);
      blast.position.y = 1.52;
      blast.visible = false;
      tube.add(blast);
      platform.add(tube);
      this.tubes.push(tube);
      this.supports.push(support);
      this.flashes.push(blast);
      this.root.add(platform);
    }
    this.shells = new InstancedMesh(new BoxGeometry(.2, .62, .2), flash, 16);
    this.shells.frustumCulled = false;
    this.shells.count = 0;
    this.root.add(this.shells);
  }

  update(mortars: readonly DefenseMortar[], shells: readonly MortarShell[], time: number) {
    for (const [i, mortar] of mortars.entries()) {
      this.tubes[i].rotation.set(Math.PI / 2 - mortar.pitch, mortar.yaw, 0, 'YXZ');
      this.supports[i].rotation.y = mortar.yaw;
      this.flashes[i].visible = time - mortar.firedAt < .10;
    }
    let shellIndex = 0;
    for (const shell of shells) {
      if (shellIndex === this.shells.instanceMatrix.count) break;
      const position = mortarShellPosition(shell, time, this.shellPosition);
      this.shellMatrix.makeScale(1, 2.5, 1).setPosition(position);
      this.shells.setMatrixAt(shellIndex++, this.shellMatrix);
    }
    this.shells.count = shellIndex;
    this.shells.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.root.removeFromParent();
    const geometries = new Set<BufferGeometry>();
    const materials = new Set<MeshBasicMaterial | MeshLambertMaterial>();
    this.root.traverse(object => {
      if (!(object instanceof Mesh)) return;
      geometries.add(object.geometry);
      materials.add(object.material);
      if (object instanceof InstancedMesh) object.dispose();
    });
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) { material.dispose(); }
  }
}
