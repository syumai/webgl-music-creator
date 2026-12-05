// Runs a sound shader with WebGL2 to obtain a PCM waveform.
// Each pixel is one sample: render into a float texture and read it back with readPixels.
//
// SoundRenderer is deliberately self-contained: it references nothing outside the
// class body, so its source (`SoundRenderer.toString()`) can be injected into a
// headless browser and run there unchanged (see src/cli/browserRender.ts).

export interface RenderedAudio {
  left: Float32Array<ArrayBuffer>;
  right: Float32Array<ArrayBuffer>;
  sampleRate: number;
  elapsedMs: number;
}

export class SoundRenderer {
  static readonly TEX_WIDTH = 1024;
  static readonly BLOCK_ROWS = 64;

  static readonly VERTEX_SHADER = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  /** Thrown when the shader fails to compile or link */
  static readonly ShaderError = class ShaderError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "ShaderError";
    }
  };

  /** Wraps generated code. Like Shadertoy, the generated code has no #version or main */
  static wrapFragment(code: string): string {
    return `#version 300 es
precision highp float;
precision highp int;
#line 1
${code}
uniform float iSampleRate;
uniform int iBlockOffset;
uniform int iTexWidth;
out vec4 outColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int samp = iBlockOffset + p.y * iTexWidth + p.x;
  vec2 s = mainSound(samp, float(samp) / iSampleRate);
  outColor = vec4(s, 0.0, 1.0);
}`;
  }

  static sanitize(x: number): number {
    if (!Number.isFinite(x)) return 0;
    return x > 1 ? 1 : x < -1 ? -1 : x;
  }

  private readonly gl: WebGL2RenderingContext;
  private readonly fbo: WebGLFramebuffer;
  private program: WebGLProgram | null = null;
  private renderId = 0;

  /**
   * @param gl A WebGL2 context supporting EXT_color_buffer_float. The renderer only
   *   draws into its own framebuffer, so any context works (a canvas, an
   *   OffscreenCanvas, or one supplied by a WebGL-capable JS runtime).
   */
  constructor(gl: WebGL2RenderingContext) {
    if (!gl.getExtension("EXT_color_buffer_float")) {
      throw new Error(
        "EXT_color_buffer_float is not available, so the waveform cannot be read back as floating point.",
      );
    }
    this.gl = gl;

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(
      gl.TEXTURE_2D,
      1,
      gl.RGBA32F,
      SoundRenderer.TEX_WIDTH,
      SoundRenderer.BLOCK_ROWS,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

    this.fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error("Failed to create a floating-point framebuffer.");
    }
  }

  /** Compile the shader. Throws ShaderError on failure and keeps the previous program */
  compile(code: string): void {
    const gl = this.gl;
    const vs = this.compileShader(gl.VERTEX_SHADER, SoundRenderer.VERTEX_SHADER);
    const fs = this.compileShader(gl.FRAGMENT_SHADER, SoundRenderer.wrapFragment(code));
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) ?? "";
      gl.deleteProgram(program);
      throw new SoundRenderer.ShaderError(log);
    }
    // Cancel any in-flight render
    this.renderId += 1;
    if (this.program) gl.deleteProgram(this.program);
    this.program = program;
  }

  private compileShader(type: number, source: string): WebGLShader {
    const gl = this.gl;
    const shader = gl.createShader(type);
    if (!shader) throw new SoundRenderer.ShaderError("Failed to create a shader.");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) ?? "";
      gl.deleteShader(shader);
      throw new SoundRenderer.ShaderError(log);
    }
    return shader;
  }

  /**
   * Render `duration` seconds of audio.
   * Returns null if compile / render is called again before it finishes.
   */
  async render(
    duration: number,
    sampleRate: number,
    onProgress?: (ratio: number) => void,
  ): Promise<RenderedAudio | null> {
    const program = this.program;
    if (!program) throw new Error("No shader has been compiled.");
    const id = ++this.renderId;
    const gl = this.gl;
    const started = performance.now();
    const width = SoundRenderer.TEX_WIDTH;
    const rows = SoundRenderer.BLOCK_ROWS;

    const total = Math.max(1, Math.round(duration * sampleRate));
    const left = new Float32Array(total);
    const right = new Float32Array(total);
    const blockSize = width * rows;
    const pixels = new Float32Array(blockSize * 4);

    const uBlockOffset = gl.getUniformLocation(program, "iBlockOffset");
    const uSampleRate = gl.getUniformLocation(program, "iSampleRate");
    const uTexWidth = gl.getUniformLocation(program, "iTexWidth");
    let lastYield = performance.now();

    for (let offset = 0; offset < total; offset += blockSize) {
      gl.useProgram(program);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.viewport(0, 0, width, rows);
      gl.uniform1f(uSampleRate, sampleRate);
      gl.uniform1i(uTexWidth, width);
      gl.uniform1i(uBlockOffset, offset);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.readPixels(0, 0, width, rows, gl.RGBA, gl.FLOAT, pixels);

      const n = Math.min(blockSize, total - offset);
      for (let i = 0; i < n; i++) {
        left[offset + i] = SoundRenderer.sanitize(pixels[i * 4]);
        right[offset + i] = SoundRenderer.sanitize(pixels[i * 4 + 1]);
      }

      // Yield to the event loop periodically so the UI stays responsive
      if (performance.now() - lastYield > 30) {
        onProgress?.(Math.min(1, (offset + n) / total));
        await new Promise((resolve) => setTimeout(resolve, 0));
        lastYield = performance.now();
        if (id !== this.renderId) return null;
      }
    }
    if (id !== this.renderId) return null;
    onProgress?.(1);
    return { left, right, sampleRate, elapsedMs: performance.now() - started };
  }
}

export const ShaderError = SoundRenderer.ShaderError;
export type ShaderError = InstanceType<typeof SoundRenderer.ShaderError>;

/** Create a WebGL2 context from a canvas-like object (HTMLCanvasElement or OffscreenCanvas) */
export function createContextFromCanvas(canvas: {
  getContext(type: "webgl2", options?: WebGLContextAttributes): unknown;
}): WebGL2RenderingContext {
  const gl = canvas.getContext("webgl2", {
    antialias: false,
    depth: false,
    stencil: false,
  }) as WebGL2RenderingContext | null;
  if (!gl) throw new Error("WebGL2 is not available.");
  return gl;
}
