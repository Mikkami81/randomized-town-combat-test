import { defineConfig } from 'vite';

const matchOrigin = 'https://cover-lab-playtest.earnedgeode1.chatgpt.site';
const proxy = Object.fromEntries(['/api/match', '/cdn-cgi/trace'].map(path => [path, { target: matchOrigin, changeOrigin: true }]));

export default defineConfig({ base: './', worker: { format: 'es' }, server: { proxy }, preview: { proxy } });
