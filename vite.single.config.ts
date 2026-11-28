import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// Inline worker entry points as well as the main application bundle.
function inlineWorkers(): Plugin {
  return {
    name: 'inline-game-workers',
    enforce: 'pre',
    transform(code, id) {
      if (!/[/\\]src[/\\].*\.ts$/.test(id)) return;
      const imports: string[] = [];
      const transformed = code.replace(/new Worker\(new URL\(['"](\.\/[^'"]+worker\.ts)['"],\s*import\.meta\.url\),\s*\{\s*type:\s*['"]module['"]\s*\}\)/g, (_match, path: string) => {
        const name = `InlineGameWorker${imports.length}`;
        imports.push(`import ${name} from '${path}?worker&inline';`);
        return `new ${name}()`;
      });
      return imports.length ? `${imports.join('\n')}\n${transformed}` : undefined;
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [inlineWorkers(), viteSingleFile()],
  build: { outDir: 'single-dist' },
  worker: { format: 'iife', plugins: () => [inlineWorkers()], rollupOptions: { output: { inlineDynamicImports: true } } },
});
