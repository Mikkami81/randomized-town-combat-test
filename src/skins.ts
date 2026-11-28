import original from './player-skin.png';
import purple from './purple-skin.png';

const outfits = [
  ['cobalt', '钴蓝细条纹', '#3f74bd', '#a8d9ff', (x: number) => x % 4 === 0],
  ['sage', '苔绿格纹', '#5e7950', '#c4cf87', (x: number, y: number) => (x % 6 < 2) !== (y % 6 < 2)],
  ['ember', '砖红斜纹', '#a73440', '#ffd181', (x: number, y: number) => (x + y) % 6 < 2],
  ['ink', '墨蓝横带', '#263353', '#8398d1', (_x: number, y: number) => y % 6 === 2],
  ['sand', '沙色拼布', '#aa825d', '#e8cc9a', (x: number, y: number) => (Math.floor(x / 3) + Math.floor(y / 3)) % 2 === 0],
  ['teal', '水青波纹', '#287c82', '#9ed7cd', (x: number, y: number) => (y + Math.round(Math.sin(x * 0.65) * 2)) % 5 === 0],
  ['plum', '酒红菱格', '#713b64', '#efa2bd', (x: number, y: number) => Math.abs(x % 6 - 3) + Math.abs(y % 6 - 3) === 3],
  ['ivory', '雾白点纹', '#c4c9d2', '#7189a8', (x: number, y: number) => x % 4 === 1 && y % 3 === 1],
  ['graphite', '石墨织纹', '#333b49', '#858f9d', (x: number, y: number) => (x + 2 * y) % 5 === 0],
  ['ochre', '赭黄宽条', '#c08624', '#75461e', (_x: number, y: number) => y % 7 >= 5],
] as const;

export const skins = [
  { id: 'original', label: '一字衫' },
  { id: 'purple', label: '紫衣原版' },
  ...outfits.map(([id, label]) => ({ id, label })),
] as const;

export type SkinId = (typeof skins)[number]['id'];

const atlases = new Map<SkinId, Promise<HTMLCanvasElement>>();

export function skinAtlas(id: SkinId): Promise<HTMLCanvasElement> {
  const cached = atlases.get(id);
  if (cached) return cached;
  const pending = createAtlas(id).catch(error => {
    atlases.delete(id);
    throw error;
  });
  atlases.set(id, pending);
  return pending;
}

async function createAtlas(id: SkinId) {
  const image = new Image();
  image.src = id === 'original' ? original : purple;
  await image.decode();
  const atlas = document.createElement('canvas');
  atlas.width = 64;
  atlas.height = 32;
  const ctx = atlas.getContext('2d')!;
  ctx.drawImage(image, 0, 0);
  const outfit = outfits.find(([name]) => name === id);
  if (!outfit) return atlas;
  const [, , base, accent, pattern] = outfit;
  const colors = [base, accent].map(color => [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)));
  const pixels = ctx.getImageData(0, 0, 64, 32);
  for (let y = 20; y < 32; y += 1) {
    for (let x = 16; x < 56; x += 1) {
      const i = (y * 64 + x) * 4;
      const [r, g, b, alpha] = pixels.data.subarray(i, i + 4);
      if (!alpha || b < g + 13 || r < g + 9) continue;
      const shade = 0.56 + (r + g + b) / 1800;
      const color = colors[Number(pattern(x, y))];
      for (let channel = 0; channel < 3; channel += 1) pixels.data[i + channel] = color[channel] * shade;
    }
  }
  ctx.putImageData(pixels, 0, 0);
  return atlas;
}

export function drawSkinPreview(canvas: HTMLCanvasElement, atlas: HTMLCanvasElement) {
  const paint = canvas.getContext('2d')!;
  paint.clearRect(0, 0, canvas.width, canvas.height);
  paint.imageSmoothingEnabled = false;
  paint.drawImage(atlas, 8, 8, 8, 8, 16, 0, 32, 32);
  paint.drawImage(atlas, 20, 20, 8, 12, 16, 32, 32, 48);
  paint.drawImage(atlas, 44, 20, 4, 12, 0, 32, 16, 48);
  paint.drawImage(atlas, 44, 20, 4, 12, 48, 32, 16, 48);
  paint.drawImage(atlas, 4, 20, 4, 12, 16, 80, 16, 48);
  paint.drawImage(atlas, 4, 20, 4, 12, 32, 80, 16, 48);
}
