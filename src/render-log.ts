/** Bounded, in-memory frame capture. Serialization happens only on explicit export. */
export class RenderLog {
  recording = false;
  full = false;
  private frames: Record<string, unknown>[] = [];
  private events: { atMs: number; frame: number; label: string }[] = [];
  private metadata: unknown;
  private startedAt = 0;
  private notice = '';

  start(metadata: unknown) {
    this.frames = [];
    this.events = [];
    this.metadata = metadata;
    this.startedAt = performance.now();
    this.full = false;
    this.recording = true;
    this.notice = '';
    this.mark('开始录制');
  }

  mark(label: string) {
    if (this.recording && this.events.length < 1000)
      this.events.push({ atMs: performance.now() - this.startedAt, frame: this.frames.length, label });
  }

  add(frame: Record<string, unknown>) {
    if (!this.recording) return;
    const atMs = performance.now() - this.startedAt;
    this.frames.push({ ...frame, atMs });
    if (this.frames.length >= 12000 || atMs >= 120000) {
      this.mark('达到录制上限');
      this.recording = false;
      this.full = true;
    }
  }

  get status() {
    const help = 'F9 开始/停止并导出日志 · F10 标记/重导出';
    if (this.recording) return `录制中 ${((performance.now() - this.startedAt) / 1000).toFixed(1)} 秒 / ${this.frames.length} 帧 · ${help}`;
    if (this.full) return `录制已到上限，F9 导出 · ${this.frames.length} 帧`;
    return this.notice || help;
  }
  get hasFrames() { return this.frames.length > 0; }

  snapshot() {
    return {
      schemaVersion: 1, createdAt: new Date().toISOString(), metadata: this.metadata,
      timing: {
        captureStartedAtMs: this.startedAt,
        frameInterval: 'Interval preceding the current frame; includes browser scheduling and waits.',
        cpu: 'Current frame CPU wall times; render phases are nested in renderMs. GPU time overlaps CPU.',
        submitCpuPhases: 'Modern renderer CPU timings nested in submitMs. worldMs includes world-pass setup and any shadow draws; overlayMs includes overlay target setup and draw; postMs is the remaining render-pipeline time.',
        shadowPass: 'Native WebGPU shadow-map pass CPU submission, draw calls and actual target size. GPU pass samples are asynchronous; deduplicate by sampleId. Null means the light was not timed in that sample.',
        physics: 'Rapier World.step count and CPU wall time within this frame.',
        simulationDetail: 'BOT step, projectile and perception times are per frame. Worker counters are cumulative per battle; round-trip time is smoothed.',
        navigation: 'Main-thread search and street preparation are budgeted per displayed frame. Waits measure time to first admission; completed plan times add search slices for the same plan. Street worker CPU and round-trip times are separate.',
        perceptionBatches: 'Per-frame dispatches, completions and fallback causes. Match batches by round. Subtract captureStartedAtMs from batch timestamps to align them with frame atMs. Idle is time from the previous batch finishing to the next dispatch on that worker.',
        gpu: 'Asynchronous draw timing. upscaleGpuPassesMs contains separately sampled compute passes and is not frame-aligned with gpu.',
        scheduling: 'Target frame period, late-frame cooldown, shadow refresh rate, and post-render street work. Promoted geometry can first upload in the following frame.',
        programs: 'newPrograms lists WebGL programs created during draw submission, with their material and pass.',
        profiling: 'Capture enables draw counters and fine CPU timers; measurements include their overhead.',
      },
      events: this.events, frames: this.frames,
    };
  }

  export() {
    this.recording = false;
    this.full = false;
    if (!this.hasFrames) return;
    const blob = new Blob([JSON.stringify(this.snapshot())], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    if (document.pointerLockElement) document.exitPointerLock();
    const link = document.createElement('a');
    link.href = url;
    link.download = `render-log-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    this.notice = `已发起日志下载（${this.frames.length} 帧）· F9 新录制 · F10 再次导出`;
  }
}
