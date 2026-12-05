import { describe, expect, test } from "vite-plus/test";
import { generateShader } from "../core/codegen.ts";
import { ShaderError } from "../core/renderer.ts";
import { type SongData, createTrackData, songDuration } from "../core/song.ts";
import { launchHeadlessBrowser, renderInHeadlessBrowser } from "./browserRender.ts";

// These tests need a Chromium-based browser (Chrome, Edge, or Playwright's Chromium)
const browserAvailable = await launchHeadlessBrowser()
  .then(async (b) => {
    await b.close();
    return true;
  })
  .catch(() => false);

describe.skipIf(!browserAvailable)("renderInHeadlessBrowser", () => {
  test("produces the waveform the generated shader describes", async () => {
    // One A4 (440 Hz) sine note, 4 steps long, at 120 BPM
    const volume = 0.5;
    const song: SongData = {
      title: "sine",
      bpm: 120,
      bars: 1,
      tracks: [{ ...createTrackData("sine"), volume, notes: [{ start: 0, length: 4, midi: 69 }] }],
    };
    const sampleRate = 48000;
    const audio = await renderInHeadlessBrowser(
      generateShader(song),
      songDuration(song),
      sampleRate,
    );
    expect(audio.left.length).toBe(Math.round(songDuration(song) * sampleRate));

    // Same math as the shader: adsr(t, gate, 0.005, 0.2, 0.7, 0.1) for "sine", then tanh(o * 0.6)
    const gate = 4 * (60 / 120 / 4);
    const expected = (t: number) => {
      const tg = Math.min(t, gate);
      let env = tg < 0.005 ? tg / 0.005 : 0.7 + 0.3 * Math.exp(-(tg - 0.005) / 0.2);
      if (t > gate) env *= Math.exp(-(t - gate) / 0.1);
      return Math.tanh(Math.sin(2 * Math.PI * 440 * t) * env * volume * 0.6);
    };
    for (const i of [1000, 4800, 12345, 23999, 30000]) {
      const t = i / sampleRate;
      expect(audio.left[i]).toBeCloseTo(expected(t), 3);
      expect(audio.right[i]).toBeCloseTo(expected(t), 3);
    }
  }, 60000);

  test("reports shader compile errors as ShaderError", async () => {
    await expect(
      renderInHeadlessBrowser("vec2 mainSound(int s, float t) { return oops; }", 0.1, 48000),
    ).rejects.toBeInstanceOf(ShaderError);
  }, 60000);
});
