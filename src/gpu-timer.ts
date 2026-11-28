type TimerExtension = { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number };

export class GpuTimer {
  private readonly extension: TimerExtension | null;
  private readonly pending: WebGLQuery[] = [];
  private active?: WebGLQuery;
  private nextSampleAt = 0;
  private milliseconds?: number;
  private resultAt = 0;
  private sampleId = 0;
  private readonly sampleStarts = new WeakMap<WebGLQuery, number>();

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.extension = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  }

  begin(now: number) {
    const { gl, extension } = this;
    if (!extension || gl.isContextLost()) return;
    if (gl.getParameter(extension.GPU_DISJOINT_EXT)) {
      this.clear();
      return;
    }
    while (this.pending.length && gl.getQueryParameter(this.pending[0], gl.QUERY_RESULT_AVAILABLE)) {
      const query = this.pending.shift()!;
      this.milliseconds = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6;
      this.resultAt = this.sampleStarts.get(query) ?? now;
      this.sampleId++;
      gl.deleteQuery(query);
    }
    if (now < this.nextSampleAt || this.pending.length >= 4) return;
    const query = gl.createQuery();
    if (!query) return;
    this.nextSampleAt = now + 80;
    this.sampleStarts.set(query, now);
    gl.beginQuery(extension.TIME_ELAPSED_EXT, query);
    this.active = query;
  }

  end() {
    if (!this.active || !this.extension) return;
    this.gl.endQuery(this.extension.TIME_ELAPSED_EXT);
    this.pending.push(this.active);
    this.active = undefined;
  }

  clear() {
    this.end();
    for (const query of this.pending) this.gl.deleteQuery(query);
    this.pending.length = 0;
    this.milliseconds = undefined;
  }

  get reading() {
    if (!this.extension) return '驱动未提供计时';
    return this.milliseconds === undefined ? '等待采样' : `${this.milliseconds.toFixed(2)} ms`;
  }

  get sample() {
    return { supported: Boolean(this.extension), ms: this.milliseconds ?? null,
      sampleId: this.sampleId, ageMs: this.milliseconds === undefined ? null : performance.now() - this.resultAt };
  }
}
