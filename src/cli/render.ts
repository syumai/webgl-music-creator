// Song -> GLSL -> waveform -> WAV, shared by `wmc render` and the MCP render_wav tool.

import { generateShader } from "../core/codegen.ts";
import { SoundRenderer } from "../core/renderer.ts";
import { type SongData, songDuration } from "../core/song.ts";
import { encodeWav } from "../core/wav.ts";
import { renderInHeadlessBrowser } from "./browserRender.ts";
import { createWebGL2Context, runtimeWebGL2Context } from "./gl.ts";

export const DEFAULT_SAMPLE_RATE = 48000;

export interface RenderOptions {
  sampleRate?: number;
  /** Chromium-based browser executable for headless rendering */
  browser?: string;
  /** Module providing an in-process WebGL2 context (skips the headless browser) */
  glProvider?: string;
}

export interface RenderResult {
  wav: Uint8Array;
  duration: number;
  elapsedMs: number;
  /** Where the shader ran, e.g. "headless browser (ANGLE (Apple, ...))" */
  backend: string;
}

export async function renderSongToWav(
  song: SongData,
  options: RenderOptions = {},
): Promise<RenderResult> {
  const sampleRate = options.sampleRate ?? DEFAULT_SAMPLE_RATE;
  const code = generateShader(song);
  const duration = songDuration(song);

  const gl = options.glProvider
    ? await createWebGL2Context(options.glProvider)
    : runtimeWebGL2Context();

  let left: Float32Array;
  let right: Float32Array;
  let elapsedMs: number;
  let backend: string;
  if (gl) {
    const renderer = new SoundRenderer(gl);
    renderer.compile(code);
    const audio = await renderer.render(duration, sampleRate);
    if (!audio) throw new Error("Rendering was cancelled.");
    ({ left, right, elapsedMs } = audio);
    backend = options.glProvider ? `in-process WebGL2 (${options.glProvider})` : "runtime WebGL2";
  } else {
    const audio = await renderInHeadlessBrowser(code, duration, sampleRate, {
      executablePath: options.browser,
    });
    ({ left, right, elapsedMs } = audio);
    backend = `headless browser (${audio.gpu})`;
  }

  return {
    wav: new Uint8Array(encodeWav(left, right, sampleRate)),
    duration,
    elapsedMs,
    backend,
  };
}
