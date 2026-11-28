import type { TacticalVisibility } from './tactical-visibility';
import { defenseEquipment } from './mode-equipment';
import {
  BoxGeometry, BufferGeometry, CanvasTexture, Color, CylinderGeometry, DoubleSide, Float32BufferAttribute,
  Frustum, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, Object3D, PlaneGeometry, RepeatWrapping,
  RingGeometry, DynamicDrawUsage, SRGBColorSpace, Vector2, Vector3, type PerspectiveCamera,
} from 'three';
import type { Arena } from './arena';
import { crowdMember, defenseDetailedRange, defenseGroupRange, type DefenseRound } from './defense';
import { MortarVisuals } from './mortar-visuals';
import { defenseHeight, defenseRamps, defenseRoads, defenseSize, defenseWallCells } from './defense-map';
import { seededRandom } from './terrain';
import { StaticGeometryGroup } from './static-geometry-group';
import { ParkedActorGroup } from './parked-actor-group';
import { operative } from './rendering';
import { bakeCrowdFront, poseZombie, zombieAtlas, zombieShirts, zombieSkin } from './zombie-art';

function texture(color: string, accent: string, stripes = false) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const paint = canvas.getContext('2d')!;
  paint.fillStyle = color;
  paint.fillRect(0, 0, 128, 128);
  const random = seededRandom(73);
  paint.fillStyle = accent;
  for (let i = 0; i < 2200; i++) {
    paint.globalAlpha = .12 + random() * .38;
    paint.fillRect(random() * 128, random() * 128, 1 + random() * (stripes ? 20 : 3), 1 + random() * 2);
  }
  const result = new CanvasTexture(canvas);
  result.colorSpace = SRGBColorSpace;
  result.wrapS = result.wrapT = RepeatWrapping;
  return result;
}

function wireTexture() {
  const map = texture('#b5a685', '#76634d');
  const paint = map.image.getContext('2d') as CanvasRenderingContext2D;
  paint.globalAlpha = .78;
  for (let line = 0; line <= 10; line++) {
    const at = Math.min(127, Math.round(line * 12.8));
    paint.fillStyle = '#4b493b';
    paint.fillRect(at, 0, 1.4, 128); paint.fillRect(0, at, 128, 1.4);
    paint.fillStyle = '#d1c8a7';
    paint.fillRect(at + 1, 0, .7, 128); paint.fillRect(0, at + 1, 128, .7);
  }
  paint.globalAlpha = 1;
  paint.fillStyle = '#746857';
  paint.fillRect(1, 0, 3, 128); paint.fillRect(124, 0, 3, 128);
  map.needsUpdate = true;
  return map;
}

const capacity = 15100;
const parts = [
  [0, 1.12, -.02, .43, .55, .24, 0, 0],
  [0, 1.57, -.04, .33, .32, .32, zombieSkin, 0],
  [-.28, 1.19, -.25, .15, .15, .54, zombieSkin, .31],
  [.28, 1.12, -.23, .15, .15, .49, zombieSkin, -.31],
  [-.12, .41, 0, .19, .76, .21, 0x4b4742, 1],
  [.12, .41, 0, .19, .76, .21, 0x4b4742, -1],
] as const;

export class DefenseVisuals {
  readonly root = new StaticGeometryGroup();
  private readonly proxy: InstancedMesh[];
  static async create(arena: Arena, renderer: Parameters<typeof bakeCrowdFront>[0], modern?: typeof import('./modern-rendering')) {
    const skins = Array.from({ length: 5 }, (_, i) => zombieAtlas(i));
    let fronts: CanvasTexture[] | undefined;
    try {
      fronts = await bakeCrowdFront(renderer, skins);
      return new DefenseVisuals(arena, skins, fronts, modern);
    } catch (error) {
      for (const texture of [...skins, ...(fronts ?? [])]) texture.dispose();
      throw error;
    }
  }
  private readonly detail: ReturnType<typeof operative>[] = [];
  private readonly distanceFrustum = new Frustum();
  private readonly projection = new Matrix4();
  private readonly boundsCenter = new Vector3();
  private readonly member = { x: 0, z: 0 };
  private readonly bodies: InstancedMesh;
  private readonly skin = new Color();
  private readonly bodyColors = new Uint32Array(capacity * parts.length);
  private colorsChanged = false;
  private crowdAt = -Infinity;
  private readonly mortars: MortarVisuals;
  private readonly marker = new Group();
  private readonly stamp = new Object3D();
  private constructor(private readonly arena: Arena, private readonly skins: CanvasTexture[], fronts: CanvasTexture[], private readonly modern?: typeof import('./modern-rendering')) {
    const cube = new BoxGeometry(), random = seededRandom(43), tint = new Color();
    const windows = texture('#c8a583', '#5c4e42');
    const paint = windows.image.getContext('2d') as CanvasRenderingContext2D;
    paint.fillStyle = '#695b50';
    for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++) {
      paint.fillRect(8 + col * 32, 8 + row * 32, 11, 13);
    }
    const ocean = new Mesh(new PlaneGeometry(3370, 8000), new MeshLambertMaterial({
      map: texture('#296c85', '#82b9c1', true), color: 0xb9d7dc, emissive: 0x133542,
    }));
    (ocean.material.map!).repeat.set(8, 45);
    ocean.rotation.x = -Math.PI / 2;
    ocean.position.set(-2315, .15, 0);
    this.root.add(ocean);

    const road = texture('#6d625a', '#322e2b');
    const roadPositions: number[] = [], roadUvs: number[] = [];
    function surface(a: { x: number; z: number }, b: { x: number; z: number }, half: number) {
      const span = Math.hypot(b.x - a.x, b.z - a.z);
      if (span < 1) return;
      const sx = (b.z - a.z) / span * half, sz = (a.x - b.x) / span * half;
      const steps = Math.ceil(span / 3);
      for (let i = 0; i < steps; i++) {
        for (const [end, edge] of [[0, -1], [0, 1], [1, -1], [1, -1], [0, 1], [1, 1]]) {
          const t = (i + end) / steps;
          const x = a.x + (b.x - a.x) * t + sx * edge, z = a.z + (b.z - a.z) * t + sz * edge;
          roadPositions.push(x, arena.ground(x, z) + .12, z);
          roadUvs.push((edge + 1) / 2, t * span / 9);
        }
      }
    }
    for (const { a, b, half } of defenseRoads) surface(a, b, half);
    const streets = new BufferGeometry();
    streets.setAttribute('position', new Float32BufferAttribute(roadPositions, 3));
    streets.setAttribute('uv', new Float32BufferAttribute(roadUvs, 2));
    streets.computeVertexNormals();
    this.root.add(new Mesh(streets, new MeshLambertMaterial({ map: road, side: DoubleSide })));

    const park = texture('#718247', '#53643b');
    const parks = new InstancedMesh(new CylinderGeometry(1, 1, .16, 24), new MeshLambertMaterial({ map: park }), 17);
    for (let i = 0; i < 17; i++) {
      const x = i < 9 ? 458 + (i % 3) * 58 : 851 + (i % 3) * 50;
      const z = i < 9 ? 618 + Math.floor(i / 3) * 72 : -810 + (i % 4) * 51;
      this.set(parks, i, x, arena.ground(x, z) + .05, z, 34 + random() * 7, 1, 50 + random() * 12, random());
      parks.setColorAt(i, tint.set(i % 3 ? 0xbac98b : 0x9aab73));
    }
    this.root.add(parks);
    const trees = new InstancedMesh(new CylinderGeometry(.25, 2.8, 5, 5),
      new MeshLambertMaterial({ color: 0x5d7043 }), 90);
    const bunkers = new InstancedMesh(new CylinderGeometry(1, 1, .12, 12),
      new MeshLambertMaterial({ map: texture('#d5bf90', '#ad8e62') }), 12);
    for (let i = 0; i < trees.count; i++) {
      const x = (i < 44 ? 427 : 821) + random() * 155;
      const z = (i < 44 ? 570 : -836) + random() * 182;
      this.set(trees, i, x, arena.ground(x, z) + 2.5, z, 1, 1, 1);
    }
    for (let i = 0; i < bunkers.count; i++) {
      const x = 836 + (i % 4) * 46, z = -828 + Math.floor(i / 4) * 63;
      this.set(bunkers, i, x, arena.ground(x, z) + .16, z, 8, 1, 13, random());
    }
    this.root.add(trees, bunkers);
    const villages = new InstancedMesh(cube, new MeshLambertMaterial({ map: windows, color: 0xe1bf9a }), 65);
    for (let i = 0; i < villages.count; i++) {
      const x = [-339, 865, 12, 923, 132][i % 5] + (random() - .5) * 88;
      const z = [-716, 725, 878, 285, -760][i % 5] + (random() - .5) * 95;
      this.set(villages, i, x, arena.ground(x, z) + 1.55, z, 6 + random() * 5, 4, 5 + random() * 5);
    }
    this.root.add(villages);
    const canopies = new InstancedMesh(new CylinderGeometry(.25, 2.7, .9, 8),
      new MeshLambertMaterial({ map: texture('#f6dfaa', '#b87f68', true) }), 42);
    const poles = new InstancedMesh(cube, new MeshLambertMaterial({ color: 0x775740 }), canopies.count);
    for (let i = 0; i < canopies.count; i++) {
      const z = (i < 21 ? -1 : 1) * (190 + (i % 21) * 15);
      const x = -defenseSize * .3 + 33 + (i % 3) * 9;
      const y = arena.ground(x, z);
      this.set(canopies, i, x, y + 2.2, z, 1, 1, 1);
      this.set(poles, i, x, y + .95, z, .11, 2.2, .11);
      canopies.setColorAt(i, tint.set([0xeeaa86, 0x91cbcb, 0xe5cc79][i % 3]));
    }
    this.root.add(canopies, poles);

    const wood = new MeshLambertMaterial({ map: texture('#9a7145', '#4e3426', true) });
    const ramps = new InstancedMesh(cube, wood, defenseRamps.length);
    for (const [i, ramp] of defenseRamps.entries()) {
      const span = ramp.to - ramp.from;
      this.stamp.position.set(ramp.x, defenseHeight + .45, (ramp.from + ramp.to) / 2);
      this.stamp.rotation.set(-Math.atan2(1, span), 0, 0);
      this.stamp.scale.set(ramp.width, .12, Math.hypot(span, 1));
      this.stamp.updateMatrix(); ramps.setMatrixAt(i, this.stamp.matrix);
    }
    this.root.add(ramps);
    const wire = new MeshLambertMaterial({ map: wireTexture() });
    const sand = new MeshLambertMaterial({ map: texture('#bfaa80', '#82724e') });
    const rimMaterial = new MeshLambertMaterial({ color: 0xb9ad8d });
    const bins = new InstancedMesh(cube, wire, defenseWallCells.length);
    const fill = new InstancedMesh(cube, sand, defenseWallCells.length);
    const rims = new InstancedMesh(cube, rimMaterial, defenseWallCells.length * 4);
    defenseWallCells.forEach(({ x, z }, i) => {
      this.set(bins, i, x, defenseHeight + .47, z, .995, .94, .995);
      this.set(fill, i, x, defenseHeight + .953, z, .901, .046, .901);
      for (let side = 0; side < 4; side++) {
        const a = side * Math.PI / 2;
        this.set(rims, i * 4 + side, x + Math.sin(a) * .467, defenseHeight + .977, z + Math.cos(a) * .467, .987, .049, .065, a);
      }
    });
    bins.castShadow = bins.receiveShadow = true;
    fill.receiveShadow = rims.receiveShadow = true;
    this.root.add(bins, fill, rims);
    function tower(y: number, top: number, bottom: number, height: number, color: number) {
      const mesh = new Mesh(new CylinderGeometry(top, bottom, height, 24), new MeshLambertMaterial({ color }));
      mesh.position.set(-666, defenseHeight + y - 100, -9);
      return mesh;
    }
    this.root.add(tower(106.2, 4, 4, 12.4, 0xe1d3b7), tower(109, 4.04, 4.04, 2.3, 0x9b4c37),
      tower(112.4, 5, 5, .6, 0x66605a), tower(114, 3.65, 3.65, 2.6, 0x6d9298),
      tower(116, .45, 4.35, 1.6, 0x9b4c37));
    this.proxy = fronts.map(map => {
      const mesh = new InstancedMesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ map, alphaTest: .36, side: DoubleSide }), 650);
      mesh.count = 0;
      mesh.frustumCulled = false;
      this.root.addDynamic(mesh);
      return mesh;
    });
    this.bodies = new InstancedMesh(cube, new MeshLambertMaterial({ map: texture('#d4ccc0', '#5c5147') }), capacity * parts.length);
    this.bodies.instanceMatrix.setUsage(DynamicDrawUsage);
    this.bodies.count = 0;
    this.bodies.frustumCulled = false;
    this.root.addDynamic(this.bodies);
    this.mortars = new MortarVisuals(defenseEquipment.mortars.map(point => ({ ...point, y: arena.ground(point.x, point.z) })));
    this.root.addDynamic(this.mortars.root);
    const markMaterial = new MeshBasicMaterial({ color: 0xffbf55, side: DoubleSide });
    const ring = new Mesh(new RingGeometry(2.9, 3.3, 24), markMaterial);
    ring.rotation.x = -Math.PI / 2;
    const pointer = new Mesh(new CylinderGeometry(.4, 0, 1.4, 4), markMaterial);
    pointer.position.y = 2.5;
    this.marker.add(ring, pointer);
    this.marker.visible = false;
    this.root.addDynamic(this.marker);
  }

  private set(mesh: InstancedMesh, index: number, x: number, y: number, z: number, w: number, h: number, d: number,
    yaw = 0) {
    this.stamp.position.set(x, y, z);
    this.stamp.rotation.set(0, yaw, 0);
    this.stamp.scale.set(w, h, d);
    this.stamp.updateMatrix();
    mesh.setMatrixAt(index, this.stamp.matrix);
  }

  dispose() {
    this.root.removeFromParent();
    this.mortars.dispose();
    const geometries = new Set<BufferGeometry>();
    const materials = new Set<MeshBasicMaterial | MeshLambertMaterial>();
    this.root.traverse(object => {
      if (!(object instanceof Mesh)) return;
      geometries.add(object.geometry);
      materials.add(object.material);
      if (object instanceof InstancedMesh) object.dispose();
    });
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) { material.map?.dispose(); material.dispose(); }
    for (const skin of this.skins) skin.dispose();
  }

  private body(index: number, x: number, y: number, z: number, yaw: number, gait: number, id: number, prone = false, soldier = false) {
    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    const gaitX = Math.sin(gait) * .35;
    for (const [side, up, back, w, h, d, dye, swing] of parts) {
      const along = prone ? up - .65 : back + gaitX * swing * .52;
      const color = soldier ? (up > 1.35 ? 0x2f3431 : dye ? 0x525247 : 0x665f48) : dye || zombieShirts[id % zombieShirts.length];
      this.stamp.position.set(x + cos * side + sin * along, y + (prone ? .12 : up), z - sin * side + cos * along);
      this.stamp.rotation.set(prone ? Math.PI / 2 : gaitX * swing, yaw, 0, 'YXZ');
      this.stamp.scale.set(w, h, d);
      this.stamp.updateMatrix();
      this.bodies.setMatrixAt(index, this.stamp.matrix);
      if (this.bodyColors[index] !== color) {
        this.bodyColors[index] = color;
        this.bodies.setColorAt(index, this.skin.setHex(color));
        this.colorsChanged = true;
      }
      index++;
    }
    return index;
  }

  private detailed(index: number, x: number, y: number, z: number, yaw: number, gait: number, id: number, moving: boolean, soldier: boolean) {
    let model = this.detail[index];
    if (!model) {
      model = operative(this.skins[0], ['akm'], true, this.modern, new ParkedActorGroup());
      this.detail[index] = model;
      this.root.addDynamic(model.root);
    }
    model.root.visible = true;
    model.setBotSkin(this.skins[soldier ? 4 : id % zombieShirts.length], soldier ? 0x24292d : zombieSkin);
    poseZombie(model, x, y, z, yaw, gait, moving);
  }

  update(round: DefenseRound, camera: PerspectiveCamera, player: { x: number; z: number }, time: number, tactical?: TacticalVisibility) {
    this.mortars.update(round.mortars, round.mortarShells, time);
    this.marker.visible = Boolean(round.playerMark && round.playerMark.until > time);
    if (round.playerMark && this.marker.visible) {
      const { x, y, z } = round.playerMark;
      this.marker.position.set(x, y + .35, z);
    }
    camera.updateMatrixWorld();
    this.distanceFrustum.setFromProjectionMatrix(this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem, camera.reversedDepth);
    let detail = 0;
    for (const { actor } of round.attackers) {
      if (tactical && !tactical.visible.has(actor.botId) || actor.health.hp <= 0 || actor.zombie === 'soldier' || round.simulationDistance(actor, player) > defenseDetailedRange) continue;
      if (this.distanceFrustum.planes.some(plane => plane.distanceToPoint(this.boundsCenter.set(actor.x, actor.y + 1, actor.z)) < -2)) continue;
      this.detailed(detail++, actor.x, actor.y, actor.z, actor.yaw, actor.gait, actor.botId, actor.moving, false);
    }
    for (let i = detail; i < this.detail.length; i++) this.detail[i].root.visible = false;
    if (time < this.crowdAt && time > this.crowdAt - .11) return;
    this.crowdAt = time + 1 / 24;
    let body = 0;
    const patches = [0, 0, 0];
    for (const { actor } of round.attackers) {
      if (tactical && !tactical.visible.has(actor.botId) || actor.health.hp <= 0 || round.simulationDistance(actor, player) <= defenseDetailedRange) continue;
      body = this.body(body, actor.x, actor.y, actor.z, actor.yaw, actor.gait, actor.botId, false, actor.zombie === 'soldier');
    }
    for (const [i, actor] of round.dead.entries()) body = this.body(body, actor.x, actor.y, actor.z, actor.yaw, 0, i, true);
    for (const group of round.groups) {
      if (!group.count || tactical && !tactical.sees(this.boundsCenter.set(group.x, this.arena.ground(group.x, group.z) + 1.5, group.z))) continue;
      const d = round.simulationDistance(group, player);
      const sample = this.boundsCenter.set(group.x + 4, this.arena.ground(group.x, group.z) + 1, group.z);
      if (this.distanceFrustum.planes.some(plane => plane.distanceToPoint(sample) < -14)) continue;
      const yaw = Math.atan2(group.vx ?? -1, group.vz ?? 0) + Math.PI;
      if (d > defenseGroupRange || body + group.count * parts.length > this.bodies.instanceMatrix.count) {
        if (tactical) continue;
        const variant = (group.lane + (group.split ? 2 : 0)) % this.proxy.length;
        const mesh = this.proxy[variant];
        if (patches[variant] >= mesh.instanceMatrix.count) continue;
        const x = group.x + 3.8, z = group.z;
        this.set(mesh, patches[variant]++, x, this.arena.ground(x, z) + 1.22, z,
          (group.split ? 6.8 : 14) * Math.min(1, group.count / 17), 2.7, 1,
          Math.atan2(camera.position.x - x, camera.position.z - z));
        continue;
      }
      for (let member = 0; member < group.count; member++) {
        const { x, z } = crowdMember(group, member, this.member);
        const y = this.arena.ground(x, z);
        if (tactical && !tactical.sees(this.boundsCenter.set(x, y + 1.5, z))) continue;
        const id = member + group.lane * 7;
        const gait = time * 9.5 + id * 1.71;
        body = this.body(body, x, y, z, yaw, gait, id, false, member < group.soldiers);
      }
    }
    this.bodies.count = body;
    this.bodies.instanceMatrix.clearUpdateRanges();
    if (body) this.bodies.instanceMatrix.addUpdateRange(0, body * 16);
    this.bodies.instanceMatrix.needsUpdate = body > 0;
    if (this.colorsChanged && this.bodies.instanceColor && body) {
      this.bodies.instanceColor.clearUpdateRanges();
      this.bodies.instanceColor.addUpdateRange(0, body * 3);
      this.bodies.instanceColor.needsUpdate = true;
    }
    this.colorsChanged = false;
    this.proxy.forEach((mesh, i) => {
      mesh.count = patches[i];
      if (mesh.count) mesh.instanceMatrix.needsUpdate = true;
    });
  }
}
