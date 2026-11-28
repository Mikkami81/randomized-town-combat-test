export const enemyColors = { wrap: 0x24292d, cloth: 0x625941 } as const;
export const friendlySkinTone = 0xb88767;
export const friendlyColors = { uniform: '#a28b68', vest: '#8b7457', helmet: '#a58e6b' } as const;

export function createFriendlyAtlas() {
  const atlas = document.createElement('canvas');
  atlas.width = 64;
  atlas.height = 32;
  const paint = atlas.getContext('2d')!;
  const fill = (color: string, x: number, y: number, width: number, height: number) => {
    paint.fillStyle = color;
    paint.fillRect(x, y, width, height);
  };
  const camo = ['#71614a', '#858063', friendlyColors.uniform, '#c0ac86', '#d9c8a1'];
  function pattern(x: number, y: number, width: number, height: number) {
    for (let iy = y; iy < y + height; iy += 1) {
      for (let ix = x; ix < x + width; ix += 1) {
        const value = Math.sin(ix * 1.27 + iy * .84) + Math.cos(ix * .72 - iy * 1.19)
          + Math.sin(ix * .31 + iy * .38);
        const index = Math.min(4, Math.max(0, Math.floor((value + 3) / 1.2)));
        fill(camo[index], ix, iy, 1, 1);
      }
    }
  }
  pattern(0, 0, 32, 16);
  pattern(0, 16, 56, 16);

  // Sand-colored helmet above wraparound eyewear, with exposed cheeks and chin straps.
  fill(friendlyColors.helmet, 0, 10, 32, 1);
  fill('#b88767', 8, 11, 8, 5);
  fill('#c49c7d', 10, 13, 4, 2);
  fill('#34342f', 4, 11, 16, 1);
  fill('#141a1d', 9, 11, 6, 2);
  fill('#424b4f', 10, 11, 3, 1);
  fill('#5b5141', 8, 13, 1, 2);
  fill('#5b5141', 15, 13, 1, 2);
  fill('#6f614d', 9, 15, 6, 1);

  // Tan plate carrier, horizontal webbing and pouches.
  for (const x of [20, 32]) {
    fill(friendlyColors.vest, x + 1, 21, 6, 9);
    for (const y of [23, 25, 27, 29]) fill('#aa9068', x + 1, y, 6, 1);
    fill('#ba9f75', x + 1, 20, 1, 5);
    fill('#ba9f75', x + 6, 20, 1, 5);
  }
  for (const x of [21, 23, 25]) {
    fill('#6b5941', x, 26, 2, 4);
    fill('#8e7655', x, 26, 2, 1);
  }
  // Subdued shoulder patch, gloves and boots.
  fill('#a6916c', 40, 21, 4, 4);
  for (let i = 0; i < 4; i += 1) {
    fill('#554b3a', 40 + i, 21 + i, 1, 1);
    fill('#554b3a', 43 - i, 21 + i, 1, 1);
  }
  fill('#5a5543', 40, 28, 16, 4);
  fill('#937c5a', 0, 28, 16, 2);
  fill('#5e503d', 0, 30, 16, 2);
  return atlas;
}

export function createEnemyAtlas() {
  const atlas = document.createElement('canvas');
  atlas.width = 64;
  atlas.height = 32;
  const paint = atlas.getContext('2d')!;
  const rect = (color: string, x: number, y: number, width: number, height: number) => {
    paint.fillStyle = color;
    paint.fillRect(x, y, width, height);
  };

  // The avatar uses a classic 64 × 32 box UV layout.
  rect('#24292d', 0, 0, 32, 16);
  for (let x = 0; x < 32; x += 8) {
    rect('#30373c', x + 1, 9, 6, 1);
    rect('#1c2024', x, 12, 8, 1);
    rect('#30363b', x + 2, 14, 6, 1);
  }
  rect('#785443', 9, 10, 6, 2);
  rect('#c39470', 9, 10, 6, 1);
  rect('#e5d7c2', 9, 11, 2, 1);
  rect('#e5d7c2', 13, 11, 2, 1);
  rect('#221d19', 10, 11, 1, 1);
  rect('#221d19', 13, 11, 1, 1);

  const camo = ['#756849', '#54583f', '#3c412f', '#9d8763', '#62533a'];
  for (const [offset, width] of [[0, 16], [16, 24], [40, 16]]) {
    for (let y = 16; y < 32; y += 1) for (let x = offset; x < offset + width; x += 1) {
      const pattern = Math.sin(x * 1.09 + y * .71) + Math.cos(x * .49 - y * 1.18)
        + Math.sin(x * .27 + y * .57);
      const index = Math.max(0, Math.min(camo.length - 1, Math.floor((pattern + 3) / 1.2)));
      rect(camo[index], x, y, 1, 1);
    }
  }

  rect('#292e30', 21, 20, 6, 2);
  rect('#3f403b', 22, 22, 4, 2);
  rect('#5a5142', 21, 24, 6, 5);
  rect('#3a362f', 20, 29, 8, 1);
  rect('#3a362f', 32, 29, 8, 1);
  for (let y = 21; y < 29; y += 1) {
    rect('#4e3d2c', 20 + Number(y >= 25), y, 2, 1);
    rect('#ae8b59', 20 + Number(y >= 25), y, 1, 1);
    rect('#4e3d2c', 26 - Number(y >= 25), y, 2, 1);
    rect('#ae8b59', 27 - Number(y >= 25), y, 1, 1);
  }

  rect('#302b25', 0, 30, 16, 2);
  rect('#493d32', 0, 28, 16, 2);
  rect('#524435', 40, 27, 16, 1);
  rect('#80624e', 40, 28, 16, 4);
  return atlas;
}
