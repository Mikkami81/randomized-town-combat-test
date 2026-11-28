import {
  BoxGeometry, CanvasTexture, CircleGeometry, Color, CylinderGeometry, Group, InstancedMesh, Mesh, MeshBasicMaterial, TorusGeometry,
  MeshLambertMaterial, PointLight, MathUtils, type BufferGeometry, type PerspectiveCamera,
} from 'three';
import { batchOpaqueMeshes } from './opaque-batch';
import type { StreetProp } from './street-layout';
import { texturedBatch, type UrbanMaterials } from './urban-materials';

const cube = new BoxGeometry();
const wheel = new CylinderGeometry(1, 1, 1, 12);
const cone = new CylinderGeometry(.65, 1, 1, 8);
const jar = new CylinderGeometry(.77, .92, 1, 10);
const bicycleRim = new TorusGeometry(.31, .025, 5, 14);

export class StreetVisuals {
  addLightSources(props: readonly StreetProp[]) { this.lamps.push(...props.filter(p => p.kind === 'lamp')); }
  readonly root = new Group();
  private readonly lamps: StreetProp[] = [];
  private readonly lit = new Group();
  private readonly lights = Array.from({ length: 8 }, () => new PointLight(0xffca83, 0, 20, 2));
  private readonly slots: (StreetProp | undefined)[] = Array(8).fill(undefined);
  private readonly glow = new Group();
  private readonly lampGlow = { value: 0 };
  private readonly lampLens: MeshBasicMaterial | NonNullable<ReturnType<UrbanMaterials['streetLampLens']>>;
  private readonly glowMap: CanvasTexture;
  private readonly halo = new MeshBasicMaterial({ name: 'street-lamp-glow', color: 0xffbb68, transparent: true, depthWrite: false, opacity: 0 });
  private readonly dayLens = new Color(0xbda584);
  private readonly nightLens = new Color(0xffdf9c);

  constructor(props: readonly StreetProp[], surfaces: UrbanMaterials, origin: { x: number; z: number }) {
    this.lampLens = surfaces.streetLampLens(this.lampGlow) ?? new MeshBasicMaterial({ color: 0xbda584 });
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    const gradient = ctx.createRadialGradient(32, 32, 1, 32, 32, 31);
    gradient.addColorStop(0, 'rgba(255,255,255,.82)');
    gradient.addColorStop(.48, 'rgba(255,255,255,.32)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = gradient; ctx.fillRect(0, 0, 64, 64);
    this.glowMap = new CanvasTexture(canvas);
    this.halo.map = this.glowMap;
    const disk = new CircleGeometry(3.2, 20).rotateX(-Math.PI / 2);
    const materials = new Map<number, MeshLambertMaterial>();
    const color = (hex: number) => {
      let material = materials.get(hex);
      if (!material) materials.set(hex, material = new MeshLambertMaterial({ color: hex }));
      return material;
    };
    const chunks = new Map<string, Group>();
    const rust = 0x655043, steel = 0x555956, tire = 0x282925, glass = 0x4b625f, wood = 0x896247, cloth = 0xa99164;
    for (const prop of props) {
      const cell = `${Math.floor(prop.x / 55)}:${Math.floor(prop.z / 55)}`;
      let chunk = chunks.get(cell);
      if (!chunk) chunks.set(cell, chunk = new Group());
      const sin = Math.sin(prop.yaw), cos = Math.cos(prop.yaw);
      const body = [0x8d6b53, 0xa29979, 0x6b7771, 0x90725a, 0x666666][prop.variant];
      const add = (x: number, y: number, z: number, w: number, h: number, d: number, shade: number,
        geometry: BufferGeometry = cube, roll = 0, turn = 0) => {
        const mesh = new Mesh(geometry, color(shade));
        mesh.position.set(prop.x + x * cos + z * sin, prop.y + y, prop.z - x * sin + z * cos);
        mesh.rotation.set(0, prop.yaw + turn, roll, 'YXZ');
        mesh.scale.set(w, h, d);
        chunk!.add(mesh);
        return mesh;
      };
      switch (prop.kind) {
        case 'wreck-shell': {
          const paint = [0x514d47, 0x545c58, 0x635448, 0x626361, 0x655d50][prop.variant];
          add(0, .23, 0, 3.85, .36, 1.5, tire);
          add(-1.58, .52, 0, .83, .35, 1.57, paint);
          add(1.57, .54, 0, .89, .35, 1.58, rust);
          add(.18, 1.22, 0, 1.66, .125, 1.27, paint, cube, -.035);
          for (const side of [-1, 1]) {
            const z = side * .725;
            add(0, .56, z, 3.92, .37, .15, side > 0 ? paint : rust);
            add(-.67, .93, z * .87, .095, .65, .093, paint, cube, -.4);
            add(.12, .94, z * .87, .09, .62, .096, tire);
            add(1.02, .91, z * .87, .11, .63, .10, paint, cube, .31);
            for (const x of [-1.23, 1.25]) {
              add(x, .28, z, .285, .16, .285, tire, wheel).rotation.x = Math.PI / 2;
              add(x, .28, z + side * .075, .14, .035, .14, steel, wheel).rotation.x = Math.PI / 2;
            }
          }
          add(-1.96, .38, 0, .19, .18, 1.59, rust, cube, .11);
          add(1.99, .38, 0, .16, .14, 1.52, tire);
          add(-1.33, .75, -.18, .67, .07, .83, rust, cube, -.24);
          break;
        }
        case 'masonry-stack':
          add(0, .06, 0, 2.04, .12, .82, wood);
          for (let layer = 0; layer < 4; layer++) {
            for (let column = 0; column < 5; column++) {
              const x = (column - 2) * .37 + (layer % 2 ? .09 : -.07);
              const color = [0x9b9082, 0xaaa092, 0x80796c][(layer + column + prop.variant) % 3];
              add(x, .214 + layer * .19, 0, .35, .178, .77, color, cube, (column % 3 - 1) * .022);
            }
          }
          break;
        case 'tire-barricade':
          for (const x of [-.51, 0, .51]) for (let layer = 0; layer < 4; layer++) {
            const radius = .82 + .09 * Math.sin(layer + prop.variant);
            add(x + .025 * Math.sin(layer), .14 + layer * .196, .035 * Math.cos(layer),
              radius, radius, 3.9, layer % 2 ? 0x363632 : tire, bicycleRim).rotation.x = Math.PI / 2;
          }
          add(0, .12, 0, 1.55, .13, .55, 0x736556);
          break;
        case 'market-stand':
        case 'produce-crates': {
          const stand = prop.kind === 'market-stand';
          const shade = [0x8e554a, 0x4e7280, 0x96916c, 0xbbae8e, 0x6c7756][prop.variant];
          if (stand) {
            const parasol = prop.variant === 1 || prop.variant === 4;
            if (parasol) {
              add(0, 1.03, -.1, .06, 2.06, .06, steel);
              add(0, 2.07, -.08, 1.15, .23, .63, shade, cone);
              add(0, 1.97, -.08, 1.16, .06, .64, 0xbbab90, wheel);
            } else {
              for (const x of [-1.04, 1.04]) for (const z of [-.5, .5])
                add(x, .97, z, .06, 1.94, .06, steel);
              for (let i = 0; i < 8; i++) add((i - 3.5) * .3, 1.99, 0, .301, .045, 1.28, i % 2 ? shade : 0xd3c2a0);
              add(0, 1.89, .64, 2.4, .16, .035, shade);
            }
            add(0, .8, 0, 2.07, .09, .9, wood);
          }
          for (let i = 0; i < 3; i++) {
            const x = (i - 1) * .59;
            const base = stand ? .85 : .06 + (i % 2) * .18;
            add(x, base + .09, 0, .51, .18, .59, i % 2 ? 0x63736b : wood);
            for (let fruit = 0; fruit < 8; fruit++)
              add(x + (fruit % 4 - 1.5) * .105, base + .205, (Math.floor(fruit / 4) - .5) * .19,
                .105, .085, .105, [0xac7948, 0x8e5844, 0x718456][i], cone, fruit * .15);
          }
          break;
        }
        case 'garden-bed':
          add(0, .31, 0, prop.w, .62, prop.d, 0xb5a588);
          add(0, .63, 0, prop.w - .27, .035, prop.d - .27, 0x665142);
          for (let i = -2; i <= 2; i++) for (const z of [-.85, .7])
            add(i * .88, .87, z, .71, .55, .65, i % 2 ? 0x64734c : 0x829057, cone, .2 * i);
          break;
        case 'planter':
          add(0, .39, 0, prop.w, .78, prop.d, 0xaca39a);
          add(0, .795, 0, prop.w - .15, .05, prop.d - .15, 0x605347);
          for (let i = -3; i <= 3; i++) add(i * .25, .96, Math.sin(i) * .19, .36, .34, .37, i % 2 ? 0x727454 : 0x686e4d, cone, .24 * i);
          break;
        case 'repair-pile':
          for (let i = 0; i < 3; i++) add(-.53, .12 + .16 * i, 0, 1, 1, 1, tire, bicycleRim, 0, 0).rotation.x = Math.PI / 2;
          add(.4, .24, 0, .71, .48, .62, rust, cube, .15);
          add(.43, .52, .12, .55, .07, .47, steel, cube, -.22);
          break;
        case 'discarded-furniture':
          add(-.2, .29, 0, 1.53, .31, .64, 0x756454, cube, .12);
          add(-.2, .56, -.22, 1.55, .38, .19, 0x8d7c67, cube, .12);
          add(.65, .14, .26, .62, .16, .42, wood, cube, -.28);
          add(-.88, .48, .11, .18, .37, .54, 0x827261, cube, .18);
          break;
        case 'yard-wall':
        case 'yard-gate': {
          const gate = prop.kind === 'yard-gate';
          const shade = gate ? [0x62534b, 0x626f66, 0x585e60, 0x786451, 0x705a49][prop.variant] : 0xa8a295;
          add(0, prop.height / 2, 0, prop.w, prop.height, prop.d, shade);
          if (gate) {
            for (let x = -prop.w / 2 + .15; x < prop.w / 2; x += .17)
              add(x, prop.height / 2, prop.d / 2, .04, prop.height - .12, .045, 0x474541);
            add(0, prop.height * .49, prop.d / 2 + .035, .17, .09, .05, steel);
          } else {
            add(0, prop.height - .055, 0, prop.w + .06, .11, prop.d + .085, 0xbab1a1);
            for (const end of [-1, 1]) add(end * (prop.w / 2 - .19), prop.height / 2, 0, .36, prop.height, .64, 0x918b80);
            for (let i = 0; i < 5; i++) add((i - 2) * .36, .4 + (i % 2) * .15, prop.d / 2 + .005, .33, .12, .018, i % 2 ? 0x8f7763 : 0x9e8875);
          }
          break;
        }
        case 'utility-pole':
          add(0, 3.2, 0, .24, 6.4, .24, 0x85847d);
          add(0, .18, 0, .45, .36, .45, 0xaca49a);
          add(0, 6.02, 0, .28, .09, 1.13, steel);
          for (const z of [-.32, 0, .32]) add(0, 6.1, z, .066, .16, .066, 0x4d4c44, wheel);
          add(.13, 4.4, 0, .31, .58, .4, 0x7d7968);
          break;
        case 'cable':
          for (const offset of [-.31, 0, .31]) for (let i = 0; i < 12; i++) {
            const a = i / 12, b = (i + 1) / 12;
            const sag = (t: number) => -4 * prop.height * t * (1 - t);
            const dx = prop.w / 12, dy = sag(b) - sag(a);
            add(((a + b) / 2 - .5) * prop.w, (sag(a) + sag(b)) / 2, offset,
              Math.hypot(dx, dy) + .018, .024, .024, 0x373531, cube, Math.atan2(dy, dx));
          }
          break;
        case 'jars':
          for (const [x, h, shade] of [[-.43, .79, 0x956347], [.16, .56, 0x9c7956], [.55, .43, 0x78877e]]) {
            add(x, h * .45, 0, .27, h * .9, .27, shade, jar);
            add(x, h * .91, 0, .21, .065, .21, 0x6d5545, wheel);
          }
          break;
        case 'bicycle': {
          for (const x of [-.55, .54]) add(x, .32, 0, 1, 1, 1, tire, bicycleRim);
          for (const [x, y, size, pitch] of [[-.28, .51, .64, .73], [.29, .53, .62, -.93], [-.02, .65, .52, .03], [-.4, .43, .5, .45]]) {
            add(x, y, 0, size, .042, .045, 0x68634d, cube, pitch);
          }
          add(-.21, .77, 0, .23, .065, .11, tire);
          add(.43, .91, -.06, .065, .09, .36, steel);
          // The bent front fork and dark wheel distinguish it from a parked motorcycle.
          add(.46, .62, 0, .045, .62, .045, rust, cube, -.17);
          break;
        }
        case 'trash-pile':
        case 'rubble-pile':
          for (let i = 0; i < 14; i++) {
            const rubble = prop.kind === 'rubble-pile';
            const shade = (rubble ? [0x928b80, 0xaa9d8f, 0xa78570] : [0x4a4a41, 0x5b5748, 0x87826e, 0x737e75])[i % (rubble ? 3 : 4)];
            add(Math.sin(i * 4.17) * (rubble ? .83 : 1.35), .15 + i % 4 * .1, Math.cos(i * 5.23) * .3,
              .32 + i % 3 * .14, .24 + i % 3 * .08, .34, shade, rubble ? cube : cone, i * .45, i * 1.22);
          }
          if (prop.kind === 'trash-pile') {
            add(-.8, .43, -.14, .55, .68, .65, 0x595e56, cube, -.12);
            add(-.82, .77, -.14, .65, .08, .73, 0x484d47, cube, -.17);
          }
          break;
        case 'curb':
        case 'paving-patch':
          add(0, prop.height / 2, 0, prop.w, prop.height, prop.d, prop.kind === 'curb'
            ? 0xa5a096 : [0x877f74, 0x9a9180, 0x726e65, 0xa1998a, 0x8a847b][prop.variant]);
          break;
        case 'weeds':
          for (let i = -2; i <= 2; i++) add(i * .083, .13, Math.cos(i) * .1, .032, .29, .034,
            i % 2 ? 0x777b4f : 0xa29661, cube, i * .24);
          break;
        case 'lamp': {
          this.lamps.push(prop);
          add(0, .15, 0, .29, .30, .29, 0x797373);
          add(0, 2.38, 0, .095, 4.68, .095, steel);
          add(0, 4.68, -.49, .082, .075, 1.04, steel);
          const lens = add(0, 4.62, -.96, .31, .14, .49, steel);
          const bulb = lens.clone();
          bulb.position.y -= .08;
          bulb.scale.y = .028;
          const bulbMesh = new Mesh(bulb.geometry, this.lampLens);
          bulbMesh.position.copy(bulb.position); bulbMesh.quaternion.copy(bulb.quaternion); bulbMesh.scale.copy(bulb.scale);
          this.lit.add(bulbMesh);
          const glow = new Mesh(disk, this.halo);
          glow.position.set(prop.x - sin * 1.4, prop.y + .21, prop.z - cos * 1.4);
          this.glow.add(glow);
          break;
        }
        case 'stall': {
          for (const x of [-1.20, 1.20]) for (const z of [-.69, .69]) add(x, 1, z, .09, 2, .09, wood);
          add(0, .91, 0, 2.65, .12, 1.28, wood);
          add(0, .47, .47, 2.46, .78, .17, wood);
          for (let i = 0; i < 7; i++) add((i - 3) * .39, 2.08, 0, .39, .08, 1.74, i % 2 ? 0xbaa574 : body, cube, .04);
          add(-.65, 1.11, .14, .43, .28, .36, cloth);
          add(.65, 1.08, -.24, .55, .20, .36, wood);
          break;
        }
        case 'car': case 'van': case 'bus': {
          const bus = prop.kind === 'bus', van = prop.kind === 'van';
          const length = Math.max(prop.w, prop.d), width = Math.min(prop.w, prop.d);
          const radius = bus ? .46 : .32;
          add(0, bus ? .89 : .55, 0, length * .94, bus ? .9 : .64, width * .95, body);
          add(-length * .44, bus ? .67 : .43, 0, .14, .20, width, steel);
          add(length * .44, bus ? .66 : .43, 0, .14, .20, width, rust);
          for (const x of [-length * .32, length * .31]) for (const z of [-width * .43, width * .43]) {
            add(x, radius, z, radius, width * .15, radius, tire, wheel, Math.PI / 2, Math.PI / 2);
          }
          if (bus) {
            add(0, 2.69, 0, length * .91, .24, width * .95, body);
            add(0, 1.38, 0, length * .90, .15, width * .88, steel);
            for (let i = 0; i < 7; i++) {
              const x = -length * .41 + i * length * .126;
              for (const side of [-1, 1]) {
                if (i === 1 && side === 1) continue;
                add(x, 1.97, side * width * .46, length * .115, .93, .055, i === 3 ? rust : glass);
                add(x + length * .06, 1.98, side * width * .47, .07, 1.27, .07, steel);
              }
            }
            add(-length * .445, 1.95, 0, .07, 1.12, width * .85, glass);
            add(length * .445, 1.95, 0, .07, 1.12, width * .85, glass);
            add(-length * .29, 1.96, width * .49, .08, 1.24, .51, steel, cube, 0, -.23);
          } else {
            add(van ? .22 : -.20, van ? 1.38 : 1.02, 0, length * (van ? .76 : .48), van ? 1.05 : .64, width * .86, glass);
            add(van ? .22 : -.22, van ? 1.92 : 1.36, 0, length * (van ? .80 : .51), .13, width * .89, body);
            add(.18, van ? 1.15 : .94, 0, .18, van ? 1.12 : .72, width * .91, body);
          }
          break;
        }
        case 'motorcycle': case 'cart': {
          const bike = prop.kind === 'motorcycle';
          for (const x of [-.70, .70]) add(x, .28, 0, .29, bike ? .14 : .45, .29, tire, wheel, Math.PI / 2, Math.PI / 2);
          add(0, .49, 0, 1.65, .16, bike ? .22 : .78, bike ? steel : wood);
          if (bike) {
            add(-.16, .69, 0, .64, .29, .38, body);
            add(.37, .79, 0, .47, .12, .31, tire);
            add(-.77, .86, 0, .08, .58, .1, steel, cube, -.18);
            add(-.78, 1.09, 0, .09, .07, .62, steel);
          } else {
            add(.17, .78, 0, 1.03, .36, .68, wood);
            add(-.72, .85, -.31, .86, .06, .06, steel, cube, -.44);
            add(-.72, .85, .31, .86, .06, .06, steel, cube, -.44);
          }
          break;
        }
        case 'bags': case 'emplacement': {
          for (let tier = 0; tier < (prop.kind === 'bags' ? 3 : 4); tier++) {
            for (let i = 0; i < (tier === 2 ? 3 : 4); i++) add((i - 1.5) * .51 + (tier % 2) * .15,
              .12 + tier * .225, .05 * (i % 2), .55, .22, .82 - tier * .12, i % 3 ? cloth : 0xb59d72, cube, .035 * (i - 2));
          }
          if (prop.kind === 'emplacement') {
            add(.18, 1.05, 0, .64, .18, .19, steel, cube, -.10);
            add(-.35, 1.13, 0, .48, .08, .08, rust, cube, -.24);
          }
          break;
        }
        case 'barricade': {
          add(0, .17, 0, 2.5, .34, .9, 0xb2a38f);
          add(0, .56, 0, 2.4, .62, .46, 0x9b9281);
          for (let i = -2; i <= 2; i++) add(i * .47, .67, .242, .13, .31, .018, i % 2 ? 0x9d5e33 : 0xcfb47d, cube, .25);
          break;
        }
        case 'debris': {
          for (let i = 0; i < 5; i++) add((i - 2) * .25, .12 + i * .043, (i % 2) * .34, .43, .28, .41,
            i % 2 ? rust : cloth, cone, i * .19, i * .81);
          break;
        }
      }
    }
    for (const chunk of chunks.values()) {
      const metal = (chunk.children as Mesh[]).filter(mesh => mesh.material === materials.get(steel));
      if (metal.length) {
        chunk.remove(...metal);
        chunk.add(texturedBatch(metal, 'metal', surfaces, origin, true));
      }
      batchOpaqueMeshes(chunk, { cast: true, receive: true });
      this.root.add(chunk);
    }
    for (const group of [this.lit, this.glow]) {
      const children = group.children as Mesh[];
      if (!children.length) continue;
      const batch = new InstancedMesh(children[0].geometry, children[0].material, children.length);
      for (const [i, mesh] of children.entries()) {
        mesh.updateMatrix();
        batch.setMatrixAt(i, mesh.matrix);
      }
      batch.computeBoundingSphere();
      group.clear();
      group.add(batch);
    }
    this.lit.add(...this.lights);
    this.root.add(this.lit, this.glow);
    this.glow.visible = false;
  }

  update(camera: PerspectiveCamera, daylight: number, lightingDistance: number, dt: number) {
    const night = Math.max(0, 1 - daylight * 2.6);
    this.lampLens.color.copy(this.dayLens).lerp(this.nightLens, night);
    this.lampGlow.value = night;
    this.glow.visible = night > .06;
    this.halo.opacity = night * .27;
    const distanceTo = (lamp: StreetProp) => Math.hypot(lamp.x - camera.position.x, lamp.z - camera.position.z);
    const nearest = night > .001 ? this.lamps.map(lamp => ({ lamp,
      distance: distanceTo(lamp) * (this.slots.includes(lamp) ? .88 : 1) }))
      .filter(entry => distanceTo(entry.lamp) < lightingDistance).sort((a, b) => a.distance - b.distance).slice(0, this.lights.length) : [];
    for (const [i, light] of this.lights.entries()) {
      let lamp = this.slots[i];
      const wanted = lamp && nearest.some(entry => entry.lamp === lamp);
      const fade = wanted ? MathUtils.smoothstep(lightingDistance - distanceTo(lamp!), 0, Math.min(18, lightingDistance * .2)) : 0;
      light.intensity = MathUtils.damp(light.intensity, 96 * night * fade, 7, dt);
      // Keep shader light counts stable and change source locations only after fading out.
      if (!wanted && light.intensity < .08) {
        this.slots[i] = lamp = nearest.find(entry => !this.slots.includes(entry.lamp))?.lamp;
        light.intensity = 0;
      }
      if (!lamp) continue;
      light.position.set(lamp.x - Math.sin(lamp.yaw) * .95, lamp.y + 4.44, lamp.z - Math.cos(lamp.yaw) * .95);
    }
  }

  lampGlowSample() {
    const glow = this.glow.children.find(child => child instanceof InstancedMesh);
    return glow instanceof InstancedMesh ? new InstancedMesh(glow.geometry, this.halo, 1) : undefined;
  }

  dispose() {
    for (const group of [this.lit, this.glow]) for (const mesh of group.children) if (mesh instanceof InstancedMesh) mesh.dispose();
    this.glowMap.dispose();
  }
}
