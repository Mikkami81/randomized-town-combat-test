import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer } from 'vite';

const seed = process.argv[2] ?? 'riverside-01';
const output = resolve(process.argv[3] ?? 'diagnostics/city-plan-preview.html');
const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
try {
  const { createCityPlan, tileBounds } = await vite.ssrLoadModule('/src/city-plan.ts');
  const plan = createCityPlan(seed);
  const { bounds } = plan;
  const width = bounds.maxX - bounds.minX, height = bounds.maxZ - bounds.minZ;
  const viewBox = [bounds.minX, bounds.minZ, width, height].join(' ');
  const point = ({ x, z }) => x.toFixed(1) + ' ' + z.toFixed(1);
  const outline = points => 'M' + points.map(point).join('L') + 'Z';
  const roadPath = ({ a, b }) => 'M' + point(a) + 'L' + point(b);
  const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  const themes = {
    'old-town': ['沿河老城', '#b69b78', '#755f4d'],
    residential: ['住宅区', '#cebda1', '#8d7961'],
    commercial: ['商业街区', '#d5ac83', '#93624d'],
    industrial: ['仓储与工业', '#b5b6a5', '#69716d'],
    suburban: ['城郊', '#d9cbb2', '#9d8c73'],
    agriculture: ['农地', '#b5b08d', '#979472'],
    riverbank: ['滨河带', '#9ba68a', '#77876d'],
  };
  const roads = [
    ['alley', '#ded5c3'], ['street', '#eae2d2'], ['rural', '#5e5f51'],
    ['arterial', '#686662'], ['highway', '#403e39'],
  ];
  const blockPaths = Object.entries(themes).map(([theme, [, fill]]) =>
    '<path fill="' + fill + '" d="' + plan.blocks.filter(block => block.theme === theme).map(block => outline(block.outline)).join('') + '"/>');
  const lotPaths = Object.entries(themes).map(([theme, [, , fill]]) =>
    '<path fill="' + fill + '" d="' + plan.blocks.filter(block => block.theme === theme).flatMap(block => block.lots.map(lot =>
      outline(lot.outline))).join('') + '"/>');
  const roadPaths = roads.map(([kind, color]) => {
    const matches = plan.roads.filter(road => road.kind === kind && !road.bridgeId);
    return '<path stroke="' + color + '" stroke-width="' + Math.max(matches[0].width, kind === 'arterial' ? 11 : 4)
      + '" d="' + matches.map(roadPath).join('') + '"/>';
  });
  const tilePaths = plan.coverage.map(tile => {
    const b = tileBounds(tile);
    return '<rect x="' + b.minX + '" y="' + b.minZ + '" width="500" height="500"/>';
  });
  const layer = (id, markup, attributes = '') => '<g id="' + id + '" ' + attributes + '>' + markup.join('') + '</g>';
  const markup = [
    layer('blocks', blockPaths), layer('lots', lotPaths),
    layer('water', ['<path fill="#4d858a" d="' + outline(plan.river.outline) + '"/>']),
    layer('roads', roadPaths, 'fill="none" stroke-linecap="round"'),
    layer('bridges', plan.bridges.map(bridge => '<path d="' + roadPath(bridge)
      + '" stroke="#f3e4c7" stroke-width="24"/><path d="' + roadPath(bridge) + '" stroke="#514b42" stroke-width="13"/>')),
    layer('tiles', tilePaths, 'fill="none" stroke="#264b62" stroke-dasharray="17 10" stroke-width="4" visibility="hidden"'),
  ].join('');
  const toggles = [['blocks', '主题分区'], ['lots', '建筑地块'], ['water', '河道'], ['roads', '道路'], ['bridges', '桥梁'], ['tiles', '500 米区界']];
  const html = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>河畔城市规划 · 掩体实验场</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#eae6dc;background:#222724;font:15px system-ui,sans-serif}
main{display:grid;grid-template-columns:265px 1fr;height:100dvh}aside{padding:30px 22px;background:#212723;overflow:auto}
h1{font-size:25px;margin:0 0 12px}p{line-height:1.65;margin:0 0 24px;color:#cbc9bb}
fieldset{margin:0 0 24px;padding:10px 12px 14px;border:1px solid #626b5f}label{display:block;margin:7px 0}
ul{list-style:none;padding:0;display:grid;gap:8px}li span{display:inline-block;width:12px;height:12px;margin-right:8px}
figure{position:relative;margin:0;min-width:0;background:#dcd0b7;overflow:hidden}
svg{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;cursor:grab}svg:active{cursor:grabbing}
.controls{position:absolute;right:14px;bottom:14px;display:flex;gap:6px}
button{color:#f7f3e9;background:#212723;border:1px solid #626b5f;border-radius:5px;padding:8px 12px;cursor:pointer}
@media(max-width:720px){main{grid-template-columns:1fr;height:auto}figure{height:70dvh;min-height:350px}aside{padding:18px}fieldset label{display:inline-block;margin-right:12px}ul{grid-template-columns:repeat(3,1fr)}}
</style>
<main><aside>
<h1>河畔城市规划</h1>
<p>种子 <strong>${escape(seed)}</strong><br>${plan.coverage.length} 个区块 · ${plan.coverage.length / 4} km²<br>${plan.bridges.length} 座桥</p>
<fieldset><legend>图层</legend>${toggles.map(([id, label]) =>
    '<label><input type="checkbox" data-layer="' + id + '"' + (id === 'tiles' ? '' : ' checked') + '> ' + label + '</label>').join('')}</fieldset>
<ul aria-label="主题分区">${Object.values(themes).map(([label, color]) => '<li><span style="background:' + color + '"></span>' + label + '</li>').join('')}</ul>
<p>滚轮缩放，拖动平移。</p>
</aside><figure>
<svg role="img" aria-label="河畔城市俯视规划图，北朝上" viewBox="${viewBox}">${markup}</svg>
<div class="controls"><button id="out" aria-label="缩小">−</button><button id="in" aria-label="放大">+</button><button id="reset">全城</button></div>
</figure></main>
<script>
const map = document.querySelector('svg'), initial = [${[bounds.minX, bounds.minZ, width, height].join(',')}];
const box = map.viewBox.baseVal;
const set = values => map.setAttribute('viewBox', values.join(' '));
function position(x, y) {
  return new DOMPoint(x, y).matrixTransform(map.getScreenCTM().inverse());
}
function zoom(factor, anchor = { x: box.x + box.width / 2, y: box.y + box.height / 2 }) {
  const ratio = Math.min(1.45, Math.max(.09, box.width / initial[2] * factor));
  factor = ratio * initial[2] / box.width;
  set([anchor.x + (box.x - anchor.x) * factor, anchor.y + (box.y - anchor.y) * factor,
    box.width * factor, box.height * factor]);
}
for (const input of document.querySelectorAll('[data-layer]')) input.onchange = () =>
  document.getElementById(input.dataset.layer).setAttribute('visibility', input.checked ? 'visible' : 'hidden');
document.getElementById('in').onclick = () => zoom(.75);
document.getElementById('out').onclick = () => zoom(1.33);
document.getElementById('reset').onclick = () => set(initial);
map.addEventListener('wheel', event => {
  event.preventDefault();
  zoom(event.deltaY > 0 ? 1.15 : .87, position(event.clientX, event.clientY));
}, { passive: false });
let drag;
map.onpointerdown = event => {
  if (event.button !== 0 || drag) return;
  map.setPointerCapture(event.pointerId);
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
};
map.onpointermove = event => {
  if (drag?.id !== event.pointerId) return;
  const previous = position(drag.x, drag.y), current = position(event.clientX, event.clientY);
  set([box.x + previous.x - current.x, box.y + previous.y - current.y, box.width, box.height]);
  drag.x = event.clientX;
  drag.y = event.clientY;
};
map.onlostpointercapture = () => { drag = undefined; };
</script></html>`;
  await mkdir(resolve(output, '..'), { recursive: true });
  await writeFile(output, html);
  console.log(output);
} finally {
  await vite.close();
}
