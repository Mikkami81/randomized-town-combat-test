import { CanvasTexture, CubeTexture, SRGBColorSpace } from 'three';
import px from './sky/sky_pos_x.jpg';
import nx from './sky/sky_neg_x.jpg';
import py from './sky/sky_pos_y.jpg';
import ny from './sky/sky_neg_y.jpg';
import pz from './sky/sky_pos_z.jpg';
import nz from './sky/sky_neg_z.jpg';

export async function loadSky() {
  const faces = await Promise.all([px, nx, py, ny, pz, nz].map(async url => {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  }));
  const source = faces[0];
  const plate = document.createElement('canvas');
  plate.width = source.width;
  plate.height = source.height;
  const ctx = plate.getContext('2d')!;
  ctx.drawImage(source, 0, 0);
  // The exported +X face contains the fixed sun and its label. Replace that area
  // from a quiet part of the same sky face, with a feathered edge.
  const x = plate.width * 0.321, y = plate.height * 0.171;
  const patch = document.createElement('canvas');
  patch.width = plate.width;
  patch.height = plate.height;
  const paint = patch.getContext('2d')!;
  paint.drawImage(source, plate.width * 0.67, 0, plate.width * 0.33, plate.height * 0.49,
    plate.width * 0.015, 0, plate.width * 0.64, plate.height * 0.49);
  paint.globalCompositeOperation = 'destination-in';
  const feather = paint.createRadialGradient(x, y, plate.width * 0.18, x, y, plate.width * 0.31);
  feather.addColorStop(0, '#fff');
  feather.addColorStop(1, '#fff0');
  paint.fillStyle = feather;
  paint.fillRect(0, 0, patch.width, patch.height);
  ctx.drawImage(patch, 0, 0);
  const sky = new CubeTexture([plate, ...faces.slice(1)]);
  sky.colorSpace = SRGBColorSpace;
  sky.needsUpdate = true;

  const sun = document.createElement('canvas');
  sun.width = sun.height = 128;
  const sunPaint = sun.getContext('2d')!;
  const core = plate.width * 0.035;
  sunPaint.drawImage(source, x - core, y - core, core * 2, core * 2, 0, 0, 128, 128);
  sunPaint.globalCompositeOperation = 'destination-in';
  const edge = sunPaint.createRadialGradient(64, 64, 26, 64, 64, 63);
  edge.addColorStop(0, '#fff');
  edge.addColorStop(1, '#fff0');
  sunPaint.fillStyle = edge;
  sunPaint.fillRect(0, 0, 128, 128);
  const sunMap = new CanvasTexture(sun);
  sunMap.colorSpace = SRGBColorSpace;
  return { sky, sunMap };
}
