// Client for the local live preview server started by `wmc mcp` / `wmc preview`.

import { LIVE_PROTOCOL, type LiveState } from "../core/live.ts";
import type { SongFile } from "../core/song.ts";

export interface LiveHandlers {
  /** A new state from the server (changes made by this client are filtered out) */
  onState(state: LiveState): void;
  onConnection(connected: boolean): void;
  onPushError(message: string): void;
}

const PUSH_DELAY = 150;

function isLiveState(value: unknown): value is LiveState {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { protocol?: unknown }).protocol === LIVE_PROTOCOL
  );
}

export class LiveClient {
  readonly clientId = crypto.randomUUID();
  readonly base: string;
  private readonly handlers: LiveHandlers;
  private source: EventSource | null = null;
  private pushTimer = 0;
  private pending: SongFile | null = null;

  private constructor(base: string, handlers: LiveHandlers) {
    this.base = base;
    this.handlers = handlers;
  }

  /**
   * Look for a live server: the `?live=<url>` query parameter, or the page's own
   * origin when served from localhost. Returns the client and the initial state.
   */
  static async detect(
    handlers: LiveHandlers,
  ): Promise<{ client: LiveClient; state: LiveState } | null> {
    const param = new URLSearchParams(location.search).get("live");
    const local = location.hostname === "127.0.0.1" || location.hostname === "localhost";
    const base = param ? param.replace(/\/+$/, "") : local ? location.origin : null;
    if (!base) return null;
    try {
      const res = await fetch(`${base}/api/song`, { cache: "no-store" });
      if (!res.ok) return null;
      const state: unknown = await res.json();
      if (!isLiveState(state)) return null;
      return { client: new LiveClient(base, handlers), state };
    } catch {
      if (param) handlers.onConnection(false);
      return null;
    }
  }

  connect(): void {
    this.source?.close();
    const source = new EventSource(`${this.base}/api/events`);
    source.addEventListener("open", () => this.handlers.onConnection(true));
    source.addEventListener("error", () => this.handlers.onConnection(false));
    source.addEventListener("song", (e) => {
      let state: unknown;
      try {
        state = JSON.parse((e as MessageEvent<string>).data);
      } catch {
        return;
      }
      if (!isLiveState(state) || state.source === this.clientId) return;
      this.handlers.onState(state);
    });
    this.source = source;
  }

  /** Save the song to the server (debounced) */
  push(song: SongFile): void {
    this.pending = song;
    window.clearTimeout(this.pushTimer);
    this.pushTimer = window.setTimeout(() => void this.flush(), PUSH_DELAY);
  }

  private async flush(): Promise<void> {
    const song = this.pending;
    this.pending = null;
    if (!song) return;
    try {
      const res = await fetch(`${this.base}/api/song`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId: this.clientId, song }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        this.handlers.onPushError(body.error ?? `HTTP ${res.status}`);
      }
    } catch (e) {
      this.handlers.onPushError(e instanceof Error ? e.message : String(e));
    }
  }
}
