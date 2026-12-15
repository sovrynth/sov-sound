import { UnifiedAudioEngine } from "./audio";

export interface MeterTarget {
  channel: number;
  fillEl: HTMLElement;
  level: number;
}

export class MeterLoop {
  private targets: MeterTarget[] = [];
  private raf: number | null = null;
  private buf = new Float32Array(1024);

  constructor(private engine: UnifiedAudioEngine, private win: Window = window) {}

  bind(items: { channel: number; fillEl: HTMLElement }[]): void {
    this.targets = items.map((t) => ({ ...t, level: 0 }));
  }

  start(): void {
    if (this.raf !== null) return;
    const tick = () => {
      this.update();
      this.raf = this.win.requestAnimationFrame(tick);
    };
    this.raf = this.win.requestAnimationFrame(tick);
  }

  stop(): void {
    if (this.raf !== null) {
      this.win.cancelAnimationFrame(this.raf);
      this.raf = null;
    }
  }

  private update(): void {
    for (const target of this.targets) {
      const analyser = this.engine.getAnalyser(target.channel);
      let level = 0;
      if (analyser) {
        const size = analyser.fftSize;
        if (this.buf.length !== size) {
          this.buf = new Float32Array(size);
        }
        analyser.getFloatTimeDomainData(this.buf);
        let sum = 0;
        for (let i = 0; i < size; i++) {
          const s = this.buf[i];
          sum += s * s;
        }
        const rms = Math.sqrt(sum / size);
        level = Math.min(1, rms * 2.8);
      }
      target.level = level > target.level ? level : target.level * 0.86 + level * 0.14;
      target.fillEl.style.height = (target.level * 100).toFixed(1) + "%";
    }
  }
}
