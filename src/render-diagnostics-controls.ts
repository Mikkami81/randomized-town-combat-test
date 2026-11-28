import type { Rendering } from './rendering';
import type { RenderLog } from './render-log';

export class RenderDiagnosticsControls {
  private readonly recordButton = document.querySelector<HTMLButtonElement>('#debug-render-record')!;
  private readonly exportButton = document.querySelector<HTMLButtonElement>('#debug-render-export')!;
  private readonly modeButton = document.querySelector<HTMLButtonElement>('#debug-render-mode')!;
  private readonly controls = document.querySelector<HTMLFieldSetElement>('#developer-debug-controls')!;
  private readonly status = document.querySelector<HTMLElement>('#developer-debug-status')!;

  constructor(private readonly log: RenderLog, private readonly rendering: Rendering,
    private readonly startCapture: () => void, signal: AbortSignal) {
    this.controls.disabled = false;
    this.refresh();
    document.querySelector('[data-settings-tab="developer"]')!.addEventListener('click', () => this.refresh(), { signal });
    this.recordButton.addEventListener('click', () => this.toggleCapture(true), { signal });
    this.exportButton.addEventListener('click', () => {
      this.log.export();
      this.refresh();
    }, { signal });
    this.modeButton.addEventListener('click', () => this.cycleMode(), { signal });
  }

  toggleCapture(showPauseHint = false) {
    if (this.log.recording || this.log.full) this.log.export();
    else this.startCapture();
    this.refresh(showPauseHint && this.log.recording ? '录制已开始，返回游戏后采集；暂停时不采集帧。' : this.log.status);
  }

  cycleMode() {
    this.rendering.cycleDiagnosticMode();
    this.log.mark(this.rendering.diagnosticLabel);
    this.refresh();
  }

  markOrExport() {
    if (this.log.recording) this.log.mark('手动标记');
    else this.log.export();
    this.refresh();
  }

  dispose() {
    this.controls.disabled = true;
    this.exportButton.disabled = true;
    this.recordButton.textContent = '开始录制渲染日志';
    this.modeButton.textContent = 'BOT 绘制对比：正常';
    this.status.textContent = '进入游戏后可使用渲染诊断。';
  }

  private refresh(message = this.log.status) {
    this.recordButton.textContent = this.log.recording ? '停止并导出渲染日志' : '开始录制渲染日志';
    this.exportButton.disabled = !this.log.hasFrames;
    this.modeButton.textContent = `BOT 绘制对比：${this.rendering.diagnosticLabel}`;
    this.status.textContent = message;
  }
}
