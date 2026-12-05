// Obtain a WebGL2 context outside the browser.
// The CLI assumes a JavaScript runtime that provides WebGL2, either through the
// standard OffscreenCanvas API or through a provider module given with --gl-provider.

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createContextFromCanvas } from "../core/renderer.ts";

interface OffscreenCanvasLike {
  getContext(type: "webgl2", options?: WebGLContextAttributes): unknown;
}

/**
 * @param providerModule Path or specifier of a module exporting
 *   `createWebGL2Context(): WebGL2RenderingContext | Promise<WebGL2RenderingContext>`
 */
export async function createWebGL2Context(
  providerModule?: string,
): Promise<WebGL2RenderingContext> {
  if (providerModule) {
    const specifier =
      providerModule.startsWith(".") || providerModule.startsWith("/")
        ? pathToFileURL(resolve(providerModule)).href
        : providerModule;
    const mod = (await import(specifier)) as {
      createWebGL2Context?: () => WebGL2RenderingContext | Promise<WebGL2RenderingContext>;
    };
    if (typeof mod.createWebGL2Context !== "function") {
      throw new Error(`${providerModule} does not export createWebGL2Context()`);
    }
    return await mod.createWebGL2Context();
  }

  const Offscreen = (
    globalThis as { OffscreenCanvas?: new (w: number, h: number) => OffscreenCanvasLike }
  ).OffscreenCanvas;
  if (Offscreen) {
    try {
      return createContextFromCanvas(new Offscreen(1, 1));
    } catch {
      // fall through to the error below
    }
  }
  throw new Error(
    "This JavaScript runtime does not provide WebGL2 (OffscreenCanvas with a webgl2 context).\n" +
      "Run the CLI on a WebGL2-capable runtime, pass --gl-provider <module>, or export WAV from the web app.",
  );
}
