import { WebGLRenderer } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import type { Settings } from './settings';

type Renderer = WebGLRenderer | WebGPURenderer;

export async function createRenderBackend(canvas: HTMLCanvasElement, settings: Pick<Settings, 'renderer' | 'power'>) {
  if (settings.renderer === 'modern') {
    const modern = await import('./modern-rendering');
    return { renderer: await modern.initialize(canvas, settings.power), modern };
  }
  return { renderer: new WebGLRenderer({ canvas, powerPreference: settings.power, antialias: false }) };
}

export function watchGraphicsLifecycle(renderer: Renderer, signal: AbortSignal,
  notify: (event: 'contextLost' | 'contextRestored' | 'deviceLost') => void) {
  const canvas = renderer.domElement;
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    notify('contextLost');
  }, { signal });
  canvas.addEventListener('webglcontextrestored', () => notify('contextRestored'), { signal });

  if (signal.aborted || !('onDeviceLost' in renderer)) return;
  const original = renderer.onDeviceLost;
  const handleLoss: typeof original = info => {
    original.call(renderer, info);
    if (!signal.aborted) notify('deviceLost');
  };
  renderer.onDeviceLost = handleLoss;
  signal.addEventListener('abort', () => {
    if (renderer.onDeviceLost === handleLoss) renderer.onDeviceLost = original;
  }, { once: true });
}
