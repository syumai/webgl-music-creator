// Local HTTP server for live preview. Serves the web app and a small API:
//   GET  /api/song    current SongState (JSON)
//   GET  /api/events  Server-Sent Events stream of SongState updates
//   PUT  /api/song    save a song edited in the browser ({ clientId, song })

import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { LIVE_PROTOCOL, type LiveState } from "../core/live.ts";
import { SongFormatError, parseSong, parseSongData } from "../core/song.ts";
import type { SongState, SongStore } from "./store.ts";

export const DEFAULT_PORT = 5299;
const PAGES_ORIGIN = "https://syumai.github.io";
const MAX_BODY = 4 * 1024 * 1024;

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

export interface LiveServerOptions {
  store: SongStore;
  port?: number;
  /** Directory of the built web app (`vp build` output). Auto-detected when omitted */
  appDir?: string | null;
}

export interface LiveServer {
  url: string;
  close(): Promise<void>;
}

/** Find the built web app next to the source (src/cli) or the packed CLI (dist-cli) */
export function findAppDir(): string | null {
  for (const rel of ["../../dist/", "../dist/"]) {
    const dir = fileURLToPath(new URL(rel, import.meta.url));
    if (existsSync(join(dir, "index.html"))) return dir;
  }
  return null;
}

export function payload(state: SongState): string {
  const body: LiveState = { protocol: LIVE_PROTOCOL, ...state };
  return JSON.stringify(body);
}

export async function startLiveServer(options: LiveServerOptions): Promise<LiveServer> {
  const { store } = options;
  const appDir = options.appDir === undefined ? findAppDir() : options.appDir;
  const basePort = options.port ?? DEFAULT_PORT;
  let port = basePort;
  const clients = new Set<ServerResponse>();

  store.subscribe((state) => {
    const data = `event: song\ndata: ${payload(state)}\n\n`;
    for (const res of clients) res.write(data);
  });

  const isAllowedHost = (host: string | undefined) =>
    host === `127.0.0.1:${port}` || host === `localhost:${port}`;

  const allowedOrigin = (origin: string | undefined): string | null => {
    if (!origin) return null;
    if (origin === PAGES_ORIGIN) return origin;
    try {
      const url = new URL(origin);
      if (
        url.protocol === "http:" &&
        (url.hostname === "127.0.0.1" || url.hostname === "localhost")
      ) {
        return origin;
      }
    } catch {
      return null;
    }
    return null;
  };

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    // Reject other host names to prevent DNS rebinding
    if (!isAllowedHost(req.headers.host)) {
      res.writeHead(403).end("Forbidden host");
      return;
    }
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);

    if (url.pathname.startsWith("/api/")) {
      const origin = req.headers.origin;
      const allowed = allowedOrigin(origin);
      if (origin && !allowed) {
        res.writeHead(403).end("Forbidden origin");
        return;
      }
      if (allowed) {
        res.setHeader("Access-Control-Allow-Origin", allowed);
        res.setHeader("Vary", "Origin");
      }
      if (req.method === "OPTIONS") {
        res.setHeader("Access-Control-Allow-Methods", "GET, PUT, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        if (req.headers["access-control-request-private-network"]) {
          res.setHeader("Access-Control-Allow-Private-Network", "true");
        }
        res.writeHead(204).end();
        return;
      }
      await handleApi(req, res, url.pathname);
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405).end();
      return;
    }
    await serveStatic(res, url.pathname);
  };

  const handleApi = async (req: IncomingMessage, res: ServerResponse, path: string) => {
    if (path === "/api/song" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": CONTENT_TYPES[".json"], "Cache-Control": "no-store" });
      res.end(payload(store.current));
      return;
    }
    if (path === "/api/events" && req.method === "GET") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
        Connection: "keep-alive",
      });
      res.write(`event: song\ndata: ${payload(store.current)}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(": ping\n\n"), 20000);
      req.on("close", () => {
        clearInterval(ping);
        clients.delete(res);
      });
      return;
    }
    if (path === "/api/song" && req.method === "PUT") {
      try {
        const body = JSON.parse(await readBody(req)) as { clientId?: unknown; song?: unknown };
        const clientId = typeof body.clientId === "string" ? body.clientId : "browser";
        const song =
          typeof body.song === "object" && body.song !== null && "format" in body.song
            ? parseSong(body.song)
            : parseSongData(body.song);
        const state = await store.write(song, clientId);
        sendJson(res, 200, { revision: state.revision });
      } catch (e) {
        const status = e instanceof SongFormatError || e instanceof SyntaxError ? 400 : 409;
        sendJson(res, status, { error: e instanceof Error ? e.message : String(e) });
      }
      return;
    }
    res.writeHead(404).end();
  };

  const serveStatic = async (res: ServerResponse, pathname: string) => {
    if (!appDir) {
      res.writeHead(200, { "Content-Type": CONTENT_TYPES[".html"] });
      const pages = `${PAGES_ORIGIN}/webgl-music-creator/?live=${encodeURIComponent(`http://127.0.0.1:${port}`)}`;
      res.end(
        `<!doctype html><meta charset="utf-8"><title>WebGL Music Creator live server</title>` +
          `<p>The web app is not built locally (run <code>vp build</code>).</p>` +
          `<p>Open the hosted app connected to this server instead: <a href="${pages}">${pages}</a></p>`,
      );
      return;
    }
    let rel = decodeURIComponent(pathname);
    if (rel.endsWith("/")) rel += "index.html";
    const file = normalize(join(appDir, rel));
    if (!file.startsWith(normalize(appDir).replace(/[\\/]?$/, sep)) || !isFile(file)) {
      res.writeHead(404).end("Not found");
      return;
    }
    const type = CONTENT_TYPES[extname(file)] ?? "application/octet-stream";
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" });
    res.end(await readFile(file));
  };

  const server = createServer((req, res) => {
    handler(req, res).catch((e: unknown) => {
      if (!res.headersSent) res.writeHead(500);
      res.end(String(e));
    });
  });

  // Try a few ports so several sessions can run side by side
  for (let attempt = 0; ; attempt++) {
    port = basePort + attempt;
    try {
      await new Promise<void>((resolveListen, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
          server.off("error", reject);
          resolveListen();
        });
      });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE" || attempt >= 9) throw e;
    }
  }

  return {
    url: `http://127.0.0.1:${port}/`,
    close: () =>
      new Promise((resolveClose) => {
        for (const res of clients) res.end();
        server.close(() => resolveClose());
      }),
  };
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": CONTENT_TYPES[".json"] });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolveBody(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
