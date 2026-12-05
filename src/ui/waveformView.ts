// Overview of the shader-generated waveform. Click to seek.

export class WaveformView {
  private left: Float32Array | null = null;
  private right: Float32Array | null = null;
  private bars = 1;
  private playRatio = -1;
  private readonly ctx: CanvasRenderingContext2D;
  /** The waveform is cached offscreen; each frame only redraws the playhead */
  private readonly cache = document.createElement("canvas");
  private cacheDirty = true;

  private readonly canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement, onSeek: (ratio: number) => void) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D is not available.");
    this.ctx = ctx;
    canvas.addEventListener("pointerdown", (e) => {
      const rect = canvas.getBoundingClientRect();
      onSeek(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)));
    });
    new ResizeObserver(() => {
      this.cacheDirty = true;
      this.draw();
    }).observe(canvas);
  }

  setAudio(left: Float32Array, right: Float32Array, bars: number): void {
    this.left = left;
    this.right = right;
    this.bars = bars;
    this.cacheDirty = true;
    this.draw();
  }

  setPlayRatio(ratio: number): void {
    if (ratio === this.playRatio) return;
    this.playRatio = ratio;
    this.draw();
  }

  draw(): void {
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
      this.cacheDirty = true;
    }
    if (this.cacheDirty) {
      this.renderCache(w, h, dpr);
      this.cacheDirty = false;
    }
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.cache, 0, 0);
    if (this.playRatio >= 0) {
      const x = Math.round(this.playRatio * pw) + 0.5;
      ctx.strokeStyle = "#ffcf5c";
      ctx.lineWidth = dpr;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, ph);
      ctx.stroke();
    }
  }

  private renderCache(w: number, h: number, dpr: number): void {
    this.cache.width = Math.round(w * dpr);
    this.cache.height = Math.round(h * dpr);
    const ctx = this.cache.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#101219";
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = "#2c3140";
    for (let b = 1; b < this.bars; b++) {
      const x = Math.round((b / this.bars) * w) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    const half = h / 2;
    this.drawChannel(ctx, this.left, w, 0, half, "#6ad1ff");
    this.drawChannel(ctx, this.right, w, half, half, "#b28bff");
  }

  private drawChannel(
    ctx: CanvasRenderingContext2D,
    data: Float32Array | null,
    w: number,
    top: number,
    height: number,
    color: string,
  ): void {
    if (!data || data.length === 0 || w === 0) return;
    const mid = top + height / 2;
    const per = data.length / w;
    ctx.fillStyle = color;
    for (let x = 0; x < w; x++) {
      const from = Math.floor(x * per);
      const to = Math.min(data.length, Math.floor((x + 1) * per));
      let min = 1;
      let max = -1;
      for (let i = from; i < to; i++) {
        const v = data[i];
        if (v < min) min = v;
        if (v > max) max = v;
      }
      if (max < min) continue;
      const y1 = mid - max * (height / 2 - 2);
      const y2 = mid - min * (height / 2 - 2);
      ctx.fillRect(x, y1, 1, Math.max(1, y2 - y1));
    }
  }
}
