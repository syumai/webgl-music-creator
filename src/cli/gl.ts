// In-process WebGL2 contexts. Used instead of the headless browser when the
// runtime provides WebGL2 itself, or when a provider module is given.

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createContextFromCanvas } from "../core/renderer.ts";

interface OffscreenCanvasLike {
  getContext(type: "webgl2", options?: WebGLContextAttributes): unknown;
}

/**
 * Load a provider module exporting
 * `createWebGL2Context(): WebGL2RenderingContext | Promise<WebGL2RenderingContext>`.
 */
export async function createWebGL2Context(providerModule: string): Promise<WebGL2RenderingContext> {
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

/** WebGL2 from the runtime's own OffscreenCanvas, or null (Node.js, Bun and Deno have none today) */
export function runtimeWebGL2Context(): WebGL2RenderingContext | null {
  const Offscreen = (
    globalThis as { OffscreenCanvas?: new (w: number, h: number) => OffscreenCanvasLike }
  ).OffscreenCanvas;
  if (!Offscreen) return null;
  try {
    return createContextFromCanvas(new Offscreen(1, 1));
  } catch {
    return null;
  }
}
