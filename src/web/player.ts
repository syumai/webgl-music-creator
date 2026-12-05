// Looped playback with the Web Audio API. Buffer swaps use a short crossfade.

const FADE = 0.03;

export class Player {
  readonly ctx = new AudioContext();
  readonly analyser: AnalyserNode;
  private readonly master: GainNode;
  private buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;
  private sourceGain: GainNode | null = null;
  private startCtxTime = 0;
  private startOffset = 0;

  constructor() {
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.8;
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.master.connect(this.analyser).connect(this.ctx.destination);
  }

  get sampleRate(): number {
    return this.ctx.sampleRate;
  }

  get playing(): boolean {
    return this.source !== null;
  }

  get duration(): number {
    return this.buffer?.duration ?? 0;
  }

  /** Current playback position (seconds) */
  get position(): number {
    const d = this.duration;
    if (d === 0) return 0;
    if (!this.playing) return this.startOffset % d;
    return (this.startOffset + this.ctx.currentTime - this.startCtxTime) % d;
  }

  set volume(v: number) {
    this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.01);
  }

  /** Replace the waveform. While playing, continues from the same relative position */
  setBuffer(
    left: Float32Array<ArrayBuffer>,
    right: Float32Array<ArrayBuffer>,
    sampleRate: number,
  ): void {
    const ratio = this.duration > 0 ? this.position / this.duration : 0;
    const buffer = this.ctx.createBuffer(2, left.length, sampleRate);
    buffer.copyToChannel(left, 0);
    buffer.copyToChannel(right, 1);
    this.buffer = buffer;
    const offset = ratio * buffer.duration;
    if (this.playing) this.startSource(offset);
    else this.startOffset = offset;
  }

  async play(): Promise<void> {
    if (!this.buffer || this.playing) return;
    await this.ctx.resume();
    this.startSource(this.startOffset);
  }

  stop(): void {
    this.fadeOutCurrent();
    this.startOffset = 0;
  }

  seek(seconds: number): void {
    const d = this.duration;
    if (d === 0) return;
    const offset = ((seconds % d) + d) % d;
    if (this.playing) this.startSource(offset);
    else this.startOffset = offset;
  }

  /** Simple preview tone for piano roll input */
  preview(midi: number): void {
    void this.ctx.resume();
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = "triangle";
    osc.frequency.value = 440 * 2 ** ((midi - 69) / 12);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, now);
    g.gain.linearRampToValueAtTime(0.25, now + 0.005);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
    osc.connect(g).connect(this.master);
    osc.start(now);
    osc.stop(now + 0.3);
  }

  private startSource(offset: number): void {
    if (!this.buffer) return;
    this.fadeOutCurrent();
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.loop = true;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, now);
    g.gain.linearRampToValueAtTime(1, now + FADE);
    src.connect(g).connect(this.master);
    src.start(now, offset);
    this.source = src;
    this.sourceGain = g;
    this.startCtxTime = now;
    this.startOffset = offset;
  }

  private fadeOutCurrent(): void {
    if (!this.source || !this.sourceGain) return;
    const now = this.ctx.currentTime;
    const g = this.sourceGain.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(0, now + FADE);
    this.source.stop(now + FADE + 0.01);
    this.source = null;
    this.sourceGain = null;
  }
}
