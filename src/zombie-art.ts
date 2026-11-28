import {
  AmbientLight, CanvasTexture, Color, DirectionalLight, LinearFilter, OrthographicCamera, Scene, SRGBColorSpace,
  WebGLRenderTarget, WebGLRenderer, WebGPUCoordinateSystem,
} from 'three';
import { Rifle } from './combat';
import { createEnemyAtlas } from './enemy-skin';
import { operative } from './rendering';
import { seededRandom } from './terrain';

export const zombieShirts = [0x6e7063, 0x775652, 0x455b67, 0x8a7960];
export const zombieSkin = 0x998e75;
const rifle = new Rifle('akm');
const unarmed = { rifle, shotUntil: 0, time: 0, armed: false };
const pose = {
  arena: { position: { x: 0, y: 0, z: 0 } }, aimPose: 0, aimsOverCover: false, backPose: 0, bodyYaw: 0,
  canAim: false, coverMovePose: 0, coverRestHeight: 0, coverRestYaw: 0, divePose: 0, firstPerson: false,
  gait: 0, jogBlend: .82, pitch: 0, pose: 0, pronePose: 0, seatedPose: 0, slidePose: 0, sprintBlend: 0,
  stride: 1, turnDirection: 0, turnPhase: 0, turnWeight: 0, vaultPose: 0, yaw: 0, undead: 1,
  cover: { attached: false, backYaw: undefined, height: 0, leanRoom: 1 },
};

export function zombieAtlas(variant: number) {
  if (variant >= zombieShirts.length) return new CanvasTexture(createEnemyAtlas());
  const atlas = document.createElement('canvas');
  atlas.width = 64; atlas.height = 32;
  const ctx = atlas.getContext('2d')!;
  const dye = new Color(zombieShirts[variant]).getStyle();
  const fill = (color: string, x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };
  fill('#42413d', 0, 0, 64, 32);
  fill('#9a9077', 0, 0, 32, 16);
  fill(dye, 16, 16, 40, 16);
  fill('#a2957c', 40, 24, 16, 8);
  fill('#524b40', 0, 30, 16, 2);
  fill('#4e4539', 0, 8, 32, 2);
  fill('#453e35', 0, 0, 32, 8);
  const random = seededRandom(18 + variant);
  const stain = ['#332e27', '#5a3932', '#9d9377', '#3d4840', '#72715f'];
  for (let i = 0; i < 205; i++) {
    const x = Math.floor(random() * 56), y = Math.floor(random() * 32);
    if (y < 16 && x >= 32) continue;
    ctx.globalAlpha = .3 + random() * .45;
    fill(stain[i % 5], x, y, i % 11 === 0 ? 2 : 1, 1 + (i % 7 === 0 ? 1 : 0));
  }
  ctx.globalAlpha = 1;
  fill('#52483b', 8, 10, 8, 2);
  fill('#d5cfb2', 9, 10, 2, 1); fill('#c7c2a7', 13, 10, 2, 1);
  fill('#4a352e', 10, 13, 5, 2); fill('#ad9d84', 11, 13, 3, 1);
  fill('#6d463c', 14, 12, 2, 3);
  fill('#414139', 20, 21, 4, 1); fill('#63544a', 22, 24, 2, 4);
  fill('#84685b', 23, 25, 2, 2); fill('#5b433b', 34, 23, 3, 3);
  return new CanvasTexture(atlas);
}

export function poseZombie(model: ReturnType<typeof operative>, x: number, y: number, z: number, yaw: number, gait: number, moving: boolean) {
  Object.assign(pose.arena.position, { x, y, z });
  pose.bodyYaw = pose.yaw = yaw;
  pose.gait = gait;
  pose.stride = moving ? .94 : 0;
  model.update(pose, unarmed);
}

export async function bakeCrowdFront(renderer: WebGLRenderer | import('three/webgpu').WebGPURenderer, skins: readonly CanvasTexture[]) {
  const w = 80, h = 128;
  const target = new WebGLRenderTarget(w, h);
  target.texture.colorSpace = SRGBColorSpace;
  const previous = renderer.getRenderTarget();
  const clearColor = renderer.getClearColor(Object.assign(new Color(), { a: 1 })), clearAlpha = renderer.getClearAlpha();
  const scene = new Scene();
  const light = new DirectionalLight(0xffebd4, 1.5);
  light.position.set(-3, 5, -4);
  scene.add(new AmbientLight(0xe8efff, 1.2), light);
  const camera = new OrthographicCamera(-.70, .70, 1.95, -.08, .1, 10);
  camera.position.set(0, 0, -4);
  camera.lookAt(0, 0, 0);
  const model = operative(skins[0], ['akm'], false);
  scene.add(model.root);
  const pixels = new Uint8Array(w * h * 4), fronts: HTMLCanvasElement[] = [];
  try {
    renderer.setRenderTarget(target);
    renderer.setClearColor(0, 0);
    for (let frame = 0; frame < 8; frame++) {
      model.setBotSkin(skins[frame % 4], zombieSkin);
      poseZombie(model, 0, 0, 0, (frame % 3 - 1) * .20, frame * 1.53, true);
      renderer.clear();
      renderer.render(scene, camera);
      const topDown = !(renderer instanceof WebGLRenderer) && renderer.coordinateSystem === WebGPUCoordinateSystem;
      if (renderer instanceof WebGLRenderer) renderer.readRenderTargetPixels(target, 0, 0, w, h, pixels);
      else {
        const raw = await renderer.readRenderTargetPixelsAsync(target, 0, 0, w, h);
        const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
        pixels.set(bytes);
      }
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d')!;
      const data = ctx.createImageData(w, h);
      if (topDown) data.data.set(pixels);
      else for (let row = 0; row < h; row++) data.data.set(pixels.subarray((h - row - 1) * w * 4, (h - row) * w * 4), row * w * 4);
      ctx.putImageData(data, 0, 0);
      fronts.push(canvas);
    }
  } finally {
    if (renderer instanceof WebGLRenderer) renderer.setRenderTarget(previous as WebGLRenderTarget | null);
    else renderer.setRenderTarget(previous);
    renderer.setClearColor(clearColor, clearAlpha);
    target.dispose();
    model.root.traverse(node => {
      if ('geometry' in node) (node.geometry as { dispose(): void }).dispose();
      if ('material' in node) (node.material as { dispose(): void }).dispose();
    });
  }
  return [0, 1, 2].map(variation => {
    const canvas = document.createElement('canvas');
    canvas.width = 512; canvas.height = 196;
    const ctx = canvas.getContext('2d')!;
    const random = seededRandom(653 + variation * 74);
    const ranks = Array.from({ length: 29 }, (_, i) => ({ x: i % 10 * 45 + 10 + random() * 45, depth: random() }))
      .sort((a, b) => b.depth - a.depth);
    for (const [i, entry] of ranks.entries()) {
      const size = 102 + 35 * (1 - entry.depth) + random() * 6;
      ctx.drawImage(fronts[i % fronts.length], entry.x - size * .20, 182 - entry.depth * 49 - size, size * .58, size);
    }
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    texture.magFilter = LinearFilter;
    return texture;
  });
}
