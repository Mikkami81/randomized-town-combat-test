import {
  BackSide, CanvasTexture, Color, DoubleSide, Group, InstancedMesh, MathUtils, Mesh, MeshLambertMaterial,
  Object3D, PlaneGeometry, RepeatWrapping, ShaderMaterial, SphereGeometry, SRGBColorSpace, Vector3,
  type PerspectiveCamera,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { UrbanLayout } from './cqb';
import { citySeed } from './city-terrain';
import { overlaps } from './street-layout';
import { seededRandom } from './terrain';
import { tileNoise } from './urban-materials';

function canvas2d(size: number) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  return canvas.getContext('2d')!;
}

function grassTexture() {
  const paint = canvas2d(128), random = seededRandom(527);
  for (let i = 0; i < 32; i++) {
    const x = 24 + random() * 80, root = 118 + random() * 9;
    const height = 26 + random() * 89, bend = (random() - .5) * (32 + height * .43);
    const width = 1.1 + random() * 4;
    const shade = 125 + Math.floor(random() * 100);
    paint.fillStyle = `rgb(${shade},${shade},${shade})`;
    paint.beginPath();
    paint.moveTo(x - width, root);
    paint.quadraticCurveTo(x - bend * .35, root - height * .55, x + bend, root - height);
    paint.quadraticCurveTo(x + width + bend * .1, root - height * .44, x + width, root);
    paint.fill();
    if (height > 88 && i % 4 === 0) {
      paint.fillStyle = '#e7dbb5';
      paint.beginPath();
      paint.ellipse(x + bend, root - height, 2.5, 6.5, bend * .028, 0, Math.PI * 2);
      paint.fill();
    }
  }
  const map = new CanvasTexture(paint.canvas);
  map.colorSpace = SRGBColorSpace;
  return map;
}

export class StreetPlants {
  readonly root = new Group();
  private readonly patches: { x: number; z: number; near: InstancedMesh; far: InstancedMesh }[] = [];
  private readonly map = grassTexture();
  private readonly material = new MeshLambertMaterial({ map: this.map, alphaTest: .43, side: DoubleSide });
  private readonly plane = new PlaneGeometry(1, 1).translate(0, .5, 0);
  private readonly cross = (() => {
    const side = this.plane.clone().rotateY(Math.PI / 2);
    const result = mergeGeometries([this.plane, side]);
    side.dispose();
    return result;
  })();

  constructor(layout: UrbanLayout, ground: (x: number, z: number) => number) {
    if (layout.push) return;
    const patch = 24, warm = layout.theme !== 'temperate';
    const origin = layout.worldOrigin ?? { x: 0, z: 0 };
    const seed = citySeed(`${layout.seed ?? 'CQB'}|plants`);
    const mask = [...layout.roads, ...layout.plazas, ...layout.buildings, ...(layout.streetProps ?? []),
      ...layout.blocks.filter(b => b.kind !== 'boundary').map(b => ({ x: b.x, z: b.z, w: b.width, d: b.depth })),
      ...layout.wrecks.map(wreck => ({ ...wreck, w: 8, d: 4 }))];
    const model = new Object3D();
    const a = new Color(warm ? 0x887c41 : 0x48652a), b = new Color(warm ? 0xc3a567 : 0x83a74a), tint = new Color();
    for (let x = -layout.size.length / 2; x < layout.size.length / 2; x += patch) {
      for (let z = -layout.size.width / 2; z < layout.size.width / 2; z += patch) {
        const centerX = x + patch / 2, centerZ = z + patch / 2;
        const excluded = mask.filter(rect => overlaps({ x: centerX, z: centerZ, w: patch, d: patch }, rect, 1));
        const samples: { x: number; z: number; size: number; angle: number; tone: number }[] = [];
        const stride = warm ? 3.8 : 2.5;
        for (let wx = Math.ceil((x + origin.x) / stride) * stride; wx < x + origin.x + patch; wx += stride) {
          for (let wz = Math.ceil((z + origin.z) / stride) * stride; wz < z + origin.z + patch; wz += stride) {
            const roll = seededRandom(seed ^ Math.imul(Math.round(wx / stride), 73856093) ^ Math.imul(Math.round(wz / stride), 19349663));
            const patchiness = tileNoise(wx / 250, wz / 250, 9, seed);
            if (roll() > (warm ? .20 : .64) * (.2 + patchiness * 1.35)) continue;
            const lx = wx - origin.x + (roll() - .5) * stride * .85, lz = wz - origin.z + (roll() - .5) * stride * .85;
            const point = { x: lx, z: lz, w: .26, d: .26 };
            if (Math.abs(lx) > layout.size.length / 2 - .4 || Math.abs(lz) > layout.size.width / 2 - .4
              || excluded.some(rect => overlaps(point, rect, .35))) continue;
            samples.push({ x: lx, z: lz, size: .25 + roll() ** 1.65 * (warm ? .52 : .86), angle: roll() * Math.PI, tone: roll() });
          }
        }
        if (!samples.length) continue;
        const near = new InstancedMesh(this.cross, this.material, samples.length);
        const far = new InstancedMesh(this.plane, this.material, samples.length);
        for (const [i, plant] of samples.entries()) {
          model.position.set(plant.x, ground(plant.x, plant.z) - .012, plant.z);
          model.rotation.y = plant.angle;
          model.scale.set(plant.size * 1.28, plant.size, plant.size * 1.28);
          model.updateMatrix();
          tint.copy(a).lerp(b, plant.tone);
          for (const batch of [near, far]) {
            batch.setMatrixAt(i, model.matrix);
            batch.setColorAt(i, tint);
          }
        }
        for (const batch of [near, far]) {
          batch.computeBoundingSphere();
          batch.receiveShadow = true;
          this.root.add(batch);
        }
        this.patches.push({ x: centerX, z: centerZ, near, far });
      }
    }
  }

  update(camera: PerspectiveCamera) {
    for (const patch of this.patches) {
      const distance = Math.hypot(camera.position.x - patch.x, camera.position.z - patch.z);
      patch.near.visible = distance < 43;
      patch.far.visible = distance >= 43 && distance < 82;
    }
  }

  dispose() {
    for (const { near, far } of this.patches) { near.dispose(); far.dispose(); }
    this.map.dispose(); this.material.dispose(); this.plane.dispose(); this.cross.dispose();
  }
}

export class SkyClouds {
  readonly mesh: Mesh<SphereGeometry, ShaderMaterial | ReturnType<typeof import('./modern-rendering').cloudMaterial>>;
  private readonly map: CanvasTexture;
  private readonly phase: [number, number];
  private readonly wind: [number, number];

  private readonly observer = new Vector3();
  private readonly shift = new Vector3();
  private readonly light = { value: 1 };

  constructor(seed: string, modern?: typeof import('./modern-rendering')) {
    const size = 512, paint = canvas2d(size), field = paint.createImageData(size, size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      const broad = tileNoise(u, v, 5, 741) * .56 + tileNoise(u, v, 10, 1941) * .25;
      const fine = tileNoise(u, v, 20, 719) * .12 + tileNoise(u, v, 43, 1239) * .07;
      const density = MathUtils.smoothstep(broad + fine, .43, .66);
      const i = (y * size + x) * 4;
      field.data[i] = 224 + density * 31;
      field.data[i + 1] = 232 + density * 23;
      field.data[i + 2] = 243 + density * 12;
      field.data[i + 3] = density * 246;
    }
    paint.putImageData(field, 0, 0);
    this.map = new CanvasTexture(paint.canvas);
    this.map.colorSpace = SRGBColorSpace;
    this.map.wrapS = this.map.wrapT = RepeatWrapping;
    const random = seededRandom(citySeed(`${seed}|clouds`));
    this.phase = [random(), random()];
    const angle = random() * Math.PI * 2, speed = .00105 + random() * .00095;
    this.wind = [Math.cos(angle) * speed, Math.sin(angle) * speed];
    const material = modern?.cloudMaterial(this.map, this.observer, this.shift, this.light) ?? new ShaderMaterial({
      transparent: true, depthWrite: false, side: BackSide,
      uniforms: { clouds: { value: this.map }, observer: { value: this.observer }, shift: { value: this.shift }, daylight: this.light },
      vertexShader: `varying vec3 skyDirection;
        void main(){ skyDirection = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `uniform sampler2D clouds;
        uniform vec3 observer;
        uniform vec3 shift;
        uniform float daylight;
        varying vec3 skyDirection;
        void main() {
          vec3 ray = normalize(skyDirection);
          float delta = 760.0 - observer.y;
          float distance = delta / (sign(ray.y) * max(abs(ray.y), .001) + 1e-7);
          if(distance <= 0.0) discard;
          vec2 p = (observer.xz + ray.xz * distance) / 2900.0;
          vec4 color = texture2D(clouds, p + shift.xz);
          float alpha = color.a * smoothstep(.055, .22, abs(ray.y)) * smoothstep(0.0, 36.0, abs(delta));
          gl_FragColor = vec4(color.rgb * mix(vec3(.004,.007,.014), vec3(1.0), daylight), alpha);
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new Mesh(new SphereGeometry(3600, 24, 16), material);
    this.mesh.renderOrder = -20;
  }

  update(camera: PerspectiveCamera, origin: { x: number; z: number }, time: number, daylight: number) {
    this.mesh.position.copy(camera.position);
    this.observer.set(camera.position.x + origin.x, camera.position.y, camera.position.z + origin.z);
    this.shift.set(this.phase[0] + time * this.wind[0], 0, this.phase[1] + time * this.wind[1]);
    this.light.value = daylight;
  }

  dispose() { this.map.dispose(); }
}
