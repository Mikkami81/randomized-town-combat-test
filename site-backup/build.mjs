import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const game = new URL('../../dist/', import.meta.url);
const output = new URL('./dist/server/', import.meta.url);
const types = { html: 'text/html', css: 'text/css', js: 'text/javascript', txt: 'text/plain' };
const assets = {};
for (const file of await readdir(game, { recursive: true, withFileTypes: true })) {
  if (!file.isFile()) continue;
  const path = relative(fileURLToPath(game), resolve(file.parentPath, file.name)).split(sep).join('/');
  const type = types[file.name.split('.').pop()];
  if (!type) throw new Error(`Unhandled game asset ${path}`);
  assets[`/${path}`] = [type, gzipSync(await readFile(new URL(path, game))).toString('base64')];
}
if (!assets['/index.html']) throw new Error('Run the game build first.');

await mkdir(output, { recursive: true });
const worker = await readFile(new URL('./worker/index.js', import.meta.url), 'utf8');
const turn = await readFile(new URL('./worker/turn.js', import.meta.url), 'utf8');
await writeFile(new URL('index.js', output), `const packedAssets = ${JSON.stringify(assets)};\n${turn}\n${worker.replace("import { turnServers } from './turn.js';", '')}`);
