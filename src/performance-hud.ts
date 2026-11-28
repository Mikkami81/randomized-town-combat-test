type SystemPerformance = { cpu?: number | null; gpu?: number | null; memoryUsed?: number | null;
  memoryTotal?: number | null; vramUsed?: number | null };

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const gib = (value: number) => `${(value / 1073741824).toFixed(1)} GiB`;
const percent = (value: number) => `${Math.round(value)}%`;

export class PerformanceHud {
  private readonly host = (window as Window & { chrome?: { webview?: EventTarget & { postMessage(value: string): void } } }).chrome?.webview;
  private system?: SystemPerformance;
  private receivedAt = -Infinity;
  private requestedAt = -Infinity;

  constructor(signal: AbortSignal) {
    this.host?.addEventListener('message', event => {
      const performance = (event as MessageEvent<{ performance?: SystemPerformance }>).data?.performance;
      if (!performance || typeof performance !== 'object') return;
      this.system = performance;
      this.receivedAt = window.performance.now();
    }, { signal });
  }

  read(now: number, fps: number, mainMs: number, gpuMs: number | null, backend: string) {
    if (this.host && now - this.requestedAt >= 1000) {
      this.requestedAt = now;
      this.host.postMessage('performance-sample');
    }
    const system = now - this.receivedAt < 4000 ? this.system : undefined;
    const heap = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
    const cpu = finite(system?.cpu) ? `系统 CPU ${percent(system.cpu)}` : `主线程 ${mainMs.toFixed(1)} ms`;
    const gpu = finite(system?.gpu) ? `GPU 最忙引擎 ${percent(system.gpu)}`
      : finite(gpuMs) ? `GPU 绘制 ${gpuMs.toFixed(1)} ms` : 'GPU —';
    const memory = finite(system?.memoryUsed) && finite(system?.memoryTotal)
      ? `内存 ${gib(system.memoryUsed)} / ${gib(system.memoryTotal)}`
      : finite(heap) ? `JS 堆 ${(heap / 1048576).toFixed(0)} MiB` : '内存 —';
    const vram = finite(system?.vramUsed) ? `专用显存 ${gib(system.vramUsed)}` : '显存 —';
    return `${Math.round(fps)} FPS · ${backend} · ${cpu} · ${gpu} · ${memory} · ${vram}`;
  }
}
