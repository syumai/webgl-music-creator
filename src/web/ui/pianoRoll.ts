// Canvas-based piano roll. Click to add/remove notes, drag right to extend length.

import { type NoteData, STEPS_PER_BAR, isBlackKey, isDrum, midiName } from "../../core/song.ts";
import type { EditorTrack } from "../model.ts";

const KEY_W = 48;
const CELL_W = 22;
const CELL_H = 16;
const DRUM_H = 40;
const MELODIC_ROWS = 24;

export interface PianoRollEvents {
  onChange(): void;
  onPreview(midi: number): void;
}

export class PianoRoll {
  private track: EditorTrack | null = null;
  private steps = 16;
  private playhead = -1;
  private dragging: NoteData | null = null;
  private readonly ctx: CanvasRenderingContext2D;

  private readonly canvas: HTMLCanvasElement;
  private readonly events: PianoRollEvents;

  constructor(canvas: HTMLCanvasElement, events: PianoRollEvents) {
    this.canvas = canvas;
    this.events = events;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D is not available.");
    this.ctx = ctx;
    canvas.addEventListener("pointerdown", (e) => this.onPointerDown(e));
    canvas.addEventListener("pointermove", (e) => this.onPointerMove(e));
    canvas.addEventListener("pointerup", () => this.onPointerUp());
    canvas.addEventListener("pointercancel", () => this.onPointerUp());
  }

  setTrack(track: EditorTrack | null, steps: number): void {
    this.track = track;
    this.steps = steps;
    this.resize();
    this.draw();
  }

  setPlayhead(step: number): void {
    if (step === this.playhead) return;
    this.playhead = step;
    this.draw();
  }

  private get drum(): boolean {
    return this.track !== null && isDrum(this.track.instrument);
  }

  private get rows(): number {
    return this.drum ? 1 : MELODIC_ROWS;
  }

  private get rowH(): number {
    return this.drum ? DRUM_H : CELL_H;
  }

  private resize(): void {
    const dpr = window.devicePixelRatio || 1;
    const w = KEY_W + this.steps * CELL_W;
    const h = this.rows * this.rowH;
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private rowMidi(row: number): number {
    if (!this.track || this.drum) return 60;
    return this.track.viewBase + (MELODIC_ROWS - 1 - row);
  }

  private hit(e: PointerEvent): { step: number; row: number; midi: number; onKeys: boolean } {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const row = Math.max(0, Math.min(this.rows - 1, Math.floor(y / this.rowH)));
    const step = Math.max(0, Math.min(this.steps - 1, Math.floor((x - KEY_W) / CELL_W)));
    return { step, row, midi: this.rowMidi(row), onKeys: x < KEY_W };
  }

  private onPointerDown(e: PointerEvent): void {
    if (!this.track) return;
    const { step, midi, onKeys } = this.hit(e);
    if (onKeys) {
      if (!this.drum) this.events.onPreview(midi);
      return;
    }
    const notes = this.track.notes;
    const idx = notes.findIndex(
      (n) => step >= n.start && step < n.start + n.length && (this.drum || n.midi === midi),
    );
    if (idx >= 0) {
      notes.splice(idx, 1);
      this.draw();
      this.events.onChange();
      return;
    }
    const note: NoteData = { start: step, length: 1, midi };
    notes.push(note);
    this.dragging = note;
    this.canvas.setPointerCapture(e.pointerId);
    if (!this.drum) this.events.onPreview(midi);
    this.draw();
  }

  private onPointerMove(e: PointerEvent): void {
    if (!this.dragging) return;
    const { step } = this.hit(e);
    const len = Math.max(
      1,
      Math.min(this.steps - this.dragging.start, step - this.dragging.start + 1),
    );
    if (len !== this.dragging.length) {
      this.dragging.length = len;
      this.draw();
    }
  }

  private onPointerUp(): void {
    if (!this.dragging) return;
    this.dragging = null;
    this.events.onChange();
  }

  draw(): void {
    const ctx = this.ctx;
    const rows = this.rows;
    const rowH = this.rowH;
    const w = KEY_W + this.steps * CELL_W;
    const h = rows * rowH;
    ctx.clearRect(0, 0, w, h);

    // Background (rows)
    for (let r = 0; r < rows; r++) {
      const midi = this.rowMidi(r);
      ctx.fillStyle = !this.drum && isBlackKey(midi) ? "#14161d" : "#1b1e27";
      ctx.fillRect(KEY_W, r * rowH, w - KEY_W, rowH);
    }

    // Vertical lines (step / beat / bar)
    for (let s = 0; s <= this.steps; s++) {
      const x = KEY_W + s * CELL_W + 0.5;
      ctx.strokeStyle = s % STEPS_PER_BAR === 0 ? "#5b6275" : s % 4 === 0 ? "#363b4a" : "#252935";
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    // Horizontal lines
    ctx.strokeStyle = "#252935";
    for (let r = 0; r <= rows; r++) {
      const y = r * rowH + 0.5;
      ctx.beginPath();
      ctx.moveTo(KEY_W, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Keyboard
    ctx.font = "10px ui-monospace, monospace";
    ctx.textBaseline = "middle";
    for (let r = 0; r < rows; r++) {
      const midi = this.rowMidi(r);
      const black = !this.drum && isBlackKey(midi);
      ctx.fillStyle = black ? "#2a2d38" : "#d9dce6";
      ctx.fillRect(0, r * rowH, KEY_W - 2, rowH - 1);
      ctx.fillStyle = black ? "#b5b9c7" : "#30333d";
      const label = this.drum ? (this.track?.instrument ?? "") : midiName(midi);
      if (this.drum || midi % 12 === 0 || black === false)
        ctx.fillText(label, 4, r * rowH + rowH / 2);
    }

    if (!this.track) return;

    // Notes
    const hue = trackHue(this.track.id);
    for (const n of this.track.notes) {
      let r = 0;
      if (!this.drum) {
        r = MELODIC_ROWS - 1 - (n.midi - this.track.viewBase);
        if (r < 0 || r >= rows) continue;
      }
      const x = KEY_W + n.start * CELL_W + 1;
      const y = r * rowH + 1;
      const nw = n.length * CELL_W - 2;
      ctx.fillStyle = `hsl(${hue} 75% 62%)`;
      ctx.fillRect(x, y, nw, rowH - 2);
      ctx.fillStyle = `hsl(${hue} 80% 80%)`;
      ctx.fillRect(x, y, 3, rowH - 2);
    }

    // Playhead
    if (this.playhead >= 0) {
      const x = KEY_W + this.playhead * CELL_W;
      ctx.fillStyle = "rgba(255,255,255,0.06)";
      ctx.fillRect(KEY_W + Math.floor(this.playhead) * CELL_W, 0, CELL_W, h);
      ctx.strokeStyle = "#ffcf5c";
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
  }
}

export function trackHue(id: string): number {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}
