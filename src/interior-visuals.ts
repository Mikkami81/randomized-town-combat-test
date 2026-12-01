import { BoxGeometry, CanvasTexture, Frustum, Group, MathUtils, Matrix4, Mesh, MeshStandardMaterial, PlaneGeometry, PointLight, Sphere, SRGBColorSpace, Vector3, type PerspectiveCamera } from 'three';
import type { BuildingInstance, FurnitureInstance, FurnitureKind } from './building-assets';
import { texturedBatch, type Surface, type UrbanMaterials } from './urban-materials';
import { StaticGeometryGroup } from './static-geometry-group';

type Part = { x: number; y: number; z: number; w: number; h: number; d: number; material: Surface };
const box = new BoxGeometry(1, 1, 1);
export function furnitureParts(kind: FurnitureKind, variant: number) {
  const parts: Part[] = [];
  const cloth: Surface = ['fabric', 'greenPaint', 'bluePaint', 'fabric'][variant % 4] as Surface;
  const add = (x: number, y: number, z: number, w: number, h: number, d: number, material: Surface = 'timber') =>
    parts.push({ x, y, z, w, h, d, material });
  const legs = (w: number, d: number, h: number, material: Surface = 'timber') => {
    for (const x of [-1, 1]) for (const z of [-1, 1]) add(x * (w / 2 - .07), h / 2, z * (d / 2 - .07), .07, h, .07, material);
  };
  switch (kind) {
    case 'sofa': case 'armchair': {
      const w = kind === 'sofa' ? 2.2 : .86;
      legs(w - .1, .8, .19, 'darkMetal');
      add(0, .27, 0, w, .22, .82, cloth);
      add(0, .65, -.34, w, .52, .18, cloth);
      for (const s of [-1, 1]) add(s * (w / 2 - .075), .5, .03, .15, .4, .84, cloth);
      const cushions = kind === 'sofa' ? 3 : 1;
      for (let i = 0; i < cushions; i++) add((i - (cushions - 1) / 2) * (w - .34) / cushions, .435, .03,
        (w - .34) / cushions - .035, .13, .57, cloth);
      break;
    }
    case 'coffeeTable':
      legs(1.05, .57, .37); add(0, .4, 0, 1.1, .06, .62); break;
    case 'nightstand':
      add(0, .29, 0, .55, .58, .48);
      add(0, .4, .246, .49, .22, .025); add(0, .4, .27, .12, .025, .025, 'darkMetal'); break;
    case 'diningSet':
      add(0, .75, 0, 1.4, .08, .85); legs(1.3, .75, .72);
      for (const s of [-1, 1]) for (const x of [-.48, .48]) {
        add(x, .44, s * .7, .4, .07, .4);
        add(x, .73, s * .9, .4, .4, .055);
        for (const dx of [-.15, .15]) add(x + dx, .2, s * .7, .045, .4, .32, 'darkMetal');
      }
      break;
    case 'bed':
      legs(1.4, 2.05, .29);
      add(0, .32, 0, 1.5, .12, 2.14); add(0, .47, 0, 1.46, .21, 2.08, 'ceramic');
      add(0, .59, .35, 1.48, .05, 1.37, cloth); add(0, .63, -.72, 1.08, .14, .42, 'ceramic');
      add(0, .48, -1.06, 1.55, .65, .08); break;
    case 'wardrobe': case 'bookshelf': case 'shopShelf': {
      const w = kind === 'wardrobe' ? 1.65 : kind === 'bookshelf' ? 1.1 : 1.4;
      const d = kind === 'wardrobe' ? .62 : kind === 'bookshelf' ? .38 : .58;
      const h = kind === 'wardrobe' ? 2.05 : 1.8;
      const mat: Surface = kind === 'shopShelf' ? 'darkMetal' : 'timber';
      add(0, h / 2, -d / 2 + .03, w, h, .06, mat);
      for (const s of [-1, 1]) add(s * (w / 2 - .03), h / 2, 0, .06, h, d, mat);
      if (kind === 'wardrobe') {
        for (const s of [-1, 1]) { add(s * w / 4, h / 2, d / 2 - .025, w / 2 - .025, h - .1, .05); add(s * .07, 1, d / 2 + .015, .025, .17, .025, 'darkMetal'); }
      } else for (let i = 0; i < 4; i++) {
        add(0, .12 + i * .48, 0, w, .05, d, mat);
        for (let j = 0; j < 3; j++) add((j - 1) * w / 3.5, .3 + i * .48, 0,
          kind === 'bookshelf' ? .12 : .23, .3, d * .63, j % 2 ? 'bluePaint' : 'fabric');
      }
      break;
    }
    case 'tvCabinet':
      add(0, .27, 0, 1.5, .54, .45); add(0, .58, 0, .34, .09, .25, 'darkMetal');
      add(0, .94, 0, 1.08, .62, .07, 'darkMetal'); add(0, .95, .041, .98, .51, .014, 'glass'); break;
    case 'fridge':
      add(0, .89, 0, .72, 1.78, .69, 'ceramic');
      add(0, .56, .354, .67, 1.04, .035, 'concrete'); add(0, 1.43, .354, .67, .61, .035, 'ceramic');
      for (const y of [.87, 1.26]) add(-.24, y, .39, .035, .2, .04, 'darkMetal'); break;
    case 'kitchenCounter': case 'counter': case 'sink': {
      const w = kind === 'sink' ? .78 : kind === 'counter' ? 2 : 2.1;
      const h = kind === 'counter' ? 1.05 : .91;
      add(0, h / 2 - .035, 0, w, h - .07, .61, kind === 'counter' ? 'timber' : 'greenPaint');
      add(0, h - .035, 0, w, .07, .66, 'tile');
      for (const x of [-.25, .25]) add(x * w, h * .75, .32, .18, .025, .035, 'darkMetal');
      if (kind !== 'counter') {
        add(-w * .15, h + .003, 0, w * .45, .015, .39, 'darkMetal');
        add(-w * .15, h + .015, 0, w * .36, .02, .3, 'metal');
        add(-w * .15, h + .15, -.22, .04, .3, .04, 'metal');
        add(-w * .15, h + .29, -.14, .04, .04, .18, 'metal');
      }
      break;
    }
    case 'cooker':
      add(0, .44, 0, .64, .88, .65, 'ceramic'); add(0, .47, .33, .51, .44, .025, 'darkMetal');
      add(0, .47, .347, .4, .32, .014, 'glass'); add(0, .86, 0, .64, .04, .65, 'metal');
      for (const x of [-.17, .17]) for (const z of [-.17, .17]) add(x, .89, z, .16, .02, .16, 'darkMetal'); break;
    case 'washer':
      add(0, .44, 0, .65, .88, .65, 'ceramic'); add(0, .42, .335, .41, .41, .045, 'darkMetal');
      add(0, .42, .362, .29, .29, .015, 'glass'); add(.2, .77, .335, .1, .045, .025, 'darkMetal'); break;
    case 'toilet':
      add(0, .22, -.03, .27, .44, .44, 'ceramic'); add(0, .45, .12, .48, .12, .61, 'ceramic');
      add(0, .51, .12, .34, .015, .37, 'darkMetal'); add(0, .63, -.24, .45, .34, .18, 'ceramic'); break;
    case 'desk':
      add(0, .75, -.2, 1.5, .07, .75); legs(1.42, .68, .71);
      add(.46, .37, -.2, .5, .7, .7); add(-.25, .79, -.16, .34, .02, .26, 'ceramic');
      add(-.2, .44, .38, .43, .07, .42, cloth); add(-.2, .85, .57, .43, .42, .055, 'timber');
      for (const s of [-1, 1]) add(-.2 + s * .16, .22, .38, .05, .44, .32, 'darkMetal'); break;
    case 'cardboardBoxes':
      add(0, .18, 0, .74, .36, .59, 'timber');
      add(-.13, .51, .025, .45, .30, .43, 'sandstone');
      add(-.13, .659, .025, .053, .009, .43, 'mortar');
      add(.12, .22, .296, .18, .10, .008, 'ceramic');
      break;
    case 'pottedPlant':
      add(0, .15, 0, .37, .30, .36, variant % 2 ? 'ceramic' : 'adobe');
      add(0, .305, 0, .33, .018, .32, 'mortar');
      add(0, .46, 0, .04, .30, .046, 'timber');
      for (const x of [-.13, .13]) for (const z of [-.12, .12])
        add(x, .49 + .09 * Number(x > 0), z, .17, .12, .13, 'greenPaint');
      add(0, .645, 0, .16, .14, .14, 'greenPaint');
      break;
    case 'patioSet':
      add(0, .73, 0, .75, .055, .62); legs(.69, .56, .7, 'darkMetal');
      for (const x of [-.67, .67]) {
        add(x, .43, 0, .42, .06, .45, cloth);
        for (const dx of [-.15, .15]) add(x + dx, .21, 0, .04, .42, .41, 'darkMetal');
        add(x + Math.sign(x) * .18, .66, 0, .055, .4, .44, cloth);
      }
      break;
    case 'rug':
      add(0, .009, 0, 2.2, .018, 1.55, cloth);
      for (const s of [-1, 1]) add(s * .97, .019, 0, .08, .006, 1.35, 'tile');
      for (const s of [-1, 1]) add(0, .019, s * .65, 1.94, .006, .08, 'tile'); break;
    case 'ceilingLamp':
      add(0, .08, 0, .48, .1, .48, 'darkMetal'); add(0, .015, 0, .36, .04, .36, 'light'); break;
  }
  return parts;
}

export class InteriorVisuals {
  readonly root = new StaticGeometryGroup();
  readonly lightRoot = new StaticGeometryGroup();
  private readonly chunks: { root: Group; center: Vector3; radius: number }[] = [];
  private readonly frustum = new Frustum();
  private readonly projection = new Matrix4();
  private readonly lights = Array.from({ length: 4 }, () => new PointLight(0xffd9a2, 0, 9, 2));
  private readonly lightSources: (FurnitureInstance | undefined)[] = Array(4);
  private readonly emitters = new Map<string, FurnitureInstance[]>();
  private readonly signs: MeshStandardMaterial[] = [];
  private readonly sphere = new Sphere();

  addLightSources(props: readonly FurnitureInstance[]) {
    for (const prop of props) {
      if (prop.kind !== 'ceilingLamp') continue;
      const key = `${Math.floor(prop.x / 16)}:${Math.floor(prop.z / 16)}`;
      const bucket = this.emitters.get(key);
      if (bucket) bucket.push(prop);
      else this.emitters.set(key, [prop]);
    }
  }

  constructor(props: readonly FurnitureInstance[], materials: UrbanMaterials, origin: { x: number; z: number },
    buildings: readonly BuildingInstance[] = [], ownsLights = true) {
    if (ownsLights) {
      this.addLightSources(props);
      this.lightRoot.addDynamic(...this.lights);
    }
    const signMaterials = new Map<string, MeshStandardMaterial>();
    for (const building of buildings) {
      const label = ({ police: 'POLICE', government: 'MUNICIPAL OFFICE', mall: 'MARKET HALL', mosque: 'MOSQUE' } as Record<string, string>)[building.use];
      if (!label) continue;
      let material = signMaterials.get(label);
      if (!material) {
        const canvas = document.createElement('canvas'); canvas.width = 512; canvas.height = 64;
        const ctx = canvas.getContext('2d')!;
        ctx.fillStyle = building.use === 'police' ? '#244b68' : building.use === 'government' ? '#485b42' : '#655548'; ctx.fillRect(0, 0, 512, 64);
        ctx.strokeStyle = '#e6d9b7'; ctx.lineWidth = 3; ctx.strokeRect(4, 4, 504, 56);
        ctx.font = 'bold 34px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#efe4c9'; ctx.fillText(label, 256, 34, 480);
        const map = new CanvasTexture(canvas); map.colorSpace = SRGBColorSpace;
        material = new MeshStandardMaterial({ map, roughness: .8 }); signMaterials.set(label, material); this.signs.push(material);
      }
      const sign = new Mesh(new PlaneGeometry(4.6, .48), material);
      const e = building.entrance;
      sign.position.set(e.x + e.dx * .43, building.y + 2.73, e.z + e.dz * .43);
      sign.rotation.y = Math.atan2(e.dx, e.dz); this.root.add(sign);
    }
    const chunks = new Map<string, Map<Surface, Mesh[]>>();
    const prototypes = new Map<string, Part[]>();
    for (const prop of props) {
      const key = `${Math.floor(prop.x / 30)}:${Math.floor(prop.z / 30)}`;
      const chunk = chunks.get(key) ?? new Map<Surface, Mesh[]>(); chunks.set(key, chunk);
      const modelKey = `${prop.kind}:${prop.variant}`;
      const parts = prototypes.get(modelKey) ?? furnitureParts(prop.kind, prop.variant); prototypes.set(modelKey, parts);
      const c = Math.cos(prop.yaw), s = Math.sin(prop.yaw);
      for (const p of parts) {
        const mesh = new Mesh(box, materials.get(p.material));
        mesh.position.set(prop.x + p.x * c + p.z * s, prop.y + p.y, prop.z - p.x * s + p.z * c);
        mesh.rotation.y = prop.yaw; mesh.scale.set(p.w, p.h, p.d);
        const list = chunk.get(p.material) ?? []; list.push(mesh); chunk.set(p.material, list);
      }
    }
    for (const [key, surfaces] of chunks) {
      const [x, z] = key.split(':').map(Number), root = new Group();
      for (const [surface, parts] of surfaces) {
        const mesh = texturedBatch(parts, surface, materials, origin, false);
        mesh.castShadow = false; root.add(mesh);
      }
      // Use actual vertical extent rather than the terrain's sea level.
      root.updateMatrixWorld();
      const center = new Vector3((x + .5) * 30, 8, (z + .5) * 30);
      this.chunks.push({ root, center, radius: 28 }); this.root.add(root);
    }
  }

  update(camera: PerspectiveCamera, daylight: number, dt: number) {
    const { x, y, z } = camera.position;
    if (this.root.visible) {
      this.frustum.setFromProjectionMatrix(this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem, camera.reversedDepth);
      for (const chunk of this.chunks) chunk.root.visible = Math.hypot(x - chunk.center.x, z - chunk.center.z)
        < (chunk.root.visible ? 85 : 78) && this.frustum.intersectsSphere(this.sphere.set(chunk.center, chunk.radius));
    }
    if (!this.lightRoot.children.length) return;
    const night = Math.max(0, 1 - daylight * 2.6);
    const nearest: { prop: FurnitureInstance; distance: number }[] = [];
    if (this.root.visible && night > .001) {
      for (let ix = Math.floor(x / 16) - 1; ix <= Math.floor(x / 16) + 1; ix++)
        for (let iz = Math.floor(z / 16) - 1; iz <= Math.floor(z / 16) + 1; iz++)
          for (const prop of this.emitters.get(`${ix}:${iz}`) ?? []) {
            const distance = (prop.x - x) ** 2 + (prop.y - y) ** 2 + (prop.z - z) ** 2;
            if (distance < 16 ** 2) nearest.push({ prop, distance });
          }
    }
    nearest.sort((a, b) => a.distance - b.distance);
    const selected = nearest.slice(0, this.lights.length).map(entry => entry.prop);
    this.lights.forEach((light, i) => {
      let emitter = this.lightSources[i];
      if ((!emitter || !selected.includes(emitter)) && light.intensity < .05) {
        emitter = selected.find(source => !this.lightSources.includes(source));
        this.lightSources[i] = emitter;
        if (emitter) light.position.set(emitter.x, emitter.y - .15, emitter.z);
      }
      light.intensity = MathUtils.damp(light.intensity, emitter && selected.includes(emitter) ? 4 * night : 0, 6, dt);
    });
  }

  dispose() {
    this.root.traverse(object => { if (object instanceof Mesh) object.geometry.dispose(); });
    for (const material of this.signs) { material.map?.dispose(); material.dispose(); }
    this.root.removeFromParent();
    this.lightRoot.removeFromParent();
  }
}
