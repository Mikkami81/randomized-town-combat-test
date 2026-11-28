import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite'))('esbuild');
const fallback = process.argv.includes('--fallback');
const modern = fallback || process.argv.includes('--modern');
const output = resolve(process.env.COVERLAB_CHECK_OUTPUT || (fallback ? 'diagnostics/character-fallback'
  : modern ? 'diagnostics/character-webgpu' : 'diagnostics/character-gpu'));
mkdirSync(output, { recursive: true });
const bundle = await build({ entryPoints: ['scripts/character-check.ts'], bundle: true, write: false,
  format: 'iife', platform: 'browser', loader: { '.png': 'dataurl' }, define: { 'import.meta.env': '{}' } });
const page = join(output, 'check.html');
writeFileSync(page, '<!doctype html><html><body><pre id="result">RUNNING</pre><script>' + bundle.outputFiles[0].text.replaceAll('</script', '<\\/script') + '</script></body></html>');
const executable = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const profile = mkdtempSync(join(tmpdir(), 'cover-lab-character-check-'));
let finish;
const completed = new Promise(resolve => { finish = resolve; });
const server = createServer((request, response) => {
  if (request.method === 'POST' && request.url === '/result') {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => { response.end('OK'); finish(JSON.parse(Buffer.concat(chunks).toString())); });
  } else { response.setHeader('Content-Type', 'text/html'); response.end(readFileSync(page)); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const child = spawn(executable, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--use-angle=d3d11',
  '--user-data-dir=' + profile, `http://127.0.0.1:${server.address().port}/${fallback ? '?modern&fallback' : modern ? '?modern' : ''}`], { windowsHide: true, stdio: ['ignore','ignore','pipe'] });
let stderr = ''; child.stderr.on('data', data => { stderr += data; });
const timeout = setTimeout(() => finish({ pass: false, error: 'Browser check timed out' }), modern ? 180000 : 60000);
const result = await completed;
clearTimeout(timeout); child.kill(); server.close();
writeFileSync(join(output, 'browser-stderr.txt'), stderr);
for (const [name, data] of Object.entries(result.images ?? {})) writeFileSync(join(output, name + '.png'), Buffer.from(data.split(',')[1], 'base64'));
delete result.images;
writeFileSync(join(output, 'results.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
if (!result.pass) process.exitCode = 1;
