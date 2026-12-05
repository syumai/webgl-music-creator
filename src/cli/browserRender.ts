// Render a sound shader in a headless browser, which provides the WebGL2
// implementation that Node.js, Bun and Deno lack. The browser runs the same
// SoundRenderer class as the web app; only the waveform comes back to Node.

import { type Browser, chromium } from "playwright-core";
import { type RenderedAudio, ShaderError, SoundRenderer } from "../core/renderer.ts";

export interface BrowserRenderOptions {
  /** Path to a Chromium-based browser executable. Defaults to $WMC_BROWSER or an installed browser */
  executablePath?: string;
}

// SwiftShader keeps WebGL working on machines without a usable GPU (e.g. CI)
const LAUNCH_ARGS = ["--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];

function firstLine(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).split("\n")[0];
}

/**
 * Launch a headless Chromium-based browser. Tries, in order: the given executable
 * (or $WMC_BROWSER), Google Chrome, Microsoft Edge, and browsers installed with
 * `npx playwright install chromium`.
 */
export async function launchHeadlessBrowser(options: BrowserRenderOptions = {}): Promise<Browser> {
  const executablePath = options.executablePath ?? process.env.WMC_BROWSER;
  if (executablePath) {
    return chromium.launch({ executablePath, headless: true, args: LAUNCH_ARGS });
  }
  const errors: string[] = [];
  const candidates: { label: string; channel?: string }[] = [
    { label: "Google Chrome", channel: "chrome" },
    { label: "Microsoft Edge", channel: "msedge" },
    { label: "Playwright headless shell" },
    { label: "Playwright Chromium", channel: "chromium" },
  ];
  for (const { label, channel } of candidates) {
    try {
      return await chromium.launch({ channel, headless: true, args: LAUNCH_ARGS });
    } catch (e) {
      errors.push(`  ${label}: ${firstLine(e)}`);
    }
  }
  throw new Error(
    "Could not launch a headless browser. Install Google Chrome or Microsoft Edge, " +
      'run "npx playwright install chromium", or pass --browser <path> (or set WMC_BROWSER).\n' +
      errors.join("\n"),
  );
}

interface PageResult {
  left?: string;
  right?: string;
  elapsedMs?: number;
  gpu?: string;
  error?: string;
  shaderError?: boolean;
}

export interface BrowserRenderedAudio extends RenderedAudio {
  /** WebGL renderer string reported by the browser (GPU or SwiftShader) */
  gpu: string;
}

/** Compile and render GLSL sound shader code in a headless browser */
export async function renderInHeadlessBrowser(
  code: string,
  duration: number,
  sampleRate: number,
  options: BrowserRenderOptions = {},
): Promise<BrowserRenderedAudio> {
  const browser = await launchHeadlessBrowser(options);
  try {
    const page = await browser.newPage();
    // This function runs inside the browser and must not reference anything outside itself
    const result: PageResult = await page.evaluate(
      async (args: {
        rendererSource: string;
        code: string;
        duration: number;
        sampleRate: number;
      }) => {
        try {
          // oxlint-disable-next-line no-eval -- the renderer class source comes from this package
          const Renderer = (0, eval)(`(${args.rendererSource})`) as typeof SoundRenderer;
          const gl = new OffscreenCanvas(1, 1).getContext("webgl2", {
            antialias: false,
            depth: false,
            stencil: false,
          });
          if (!gl) return { error: "WebGL2 is not available in the headless browser." };
          const renderer = new Renderer(gl);
          try {
            renderer.compile(args.code);
          } catch (e) {
            return { error: e instanceof Error ? e.message : String(e), shaderError: true };
          }
          const audio = await renderer.render(args.duration, args.sampleRate);
          if (!audio) return { error: "Rendering was cancelled." };
          const toBase64 = (data: Float32Array) => {
            const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
            let binary = "";
            for (let i = 0; i < bytes.length; i += 0x8000) {
              binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
            }
            return btoa(binary);
          };
          return {
            left: toBase64(audio.left),
            right: toBase64(audio.right),
            elapsedMs: audio.elapsedMs,
            gpu: String(
              gl.getParameter(
                gl.getExtension("WEBGL_debug_renderer_info")?.UNMASKED_RENDERER_WEBGL ??
                  gl.RENDERER,
              ),
            ),
          };
        } catch (e) {
          return { error: e instanceof Error ? e.message : String(e) };
        }
      },
      { rendererSource: SoundRenderer.toString(), code, duration, sampleRate },
    );

    if (result.error !== undefined) {
      throw result.shaderError ? new ShaderError(result.error) : new Error(result.error);
    }
    return {
      left: fromBase64(result.left ?? ""),
      right: fromBase64(result.right ?? ""),
      sampleRate,
      elapsedMs: result.elapsedMs ?? 0,
      gpu: result.gpu ?? "unknown",
    };
  } finally {
    await browser.close();
  }
}

function fromBase64(b64: string): Float32Array<ArrayBuffer> {
  const bytes = Buffer.from(b64, "base64");
  const out = new Float32Array(bytes.length / 4);
  new Uint8Array(out.buffer).set(bytes);
  return out;
}
