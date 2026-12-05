// Protocol shared by the live preview server (CLI) and the web app.

import type { SongData } from "./song.ts";

export const LIVE_PROTOCOL = "webgl-music-creator.live/1";

/** Payload of GET /api/song and of each `song` event on /api/events */
export interface LiveState {
  protocol: typeof LIVE_PROTOCOL;
  /** Increases every time the file content changes */
  revision: number;
  /** Who caused the change: "file" (external edit), "mcp", "open", or a browser client id */
  source: string;
  /** Absolute path of the song file, or null when no song is open yet */
  path: string | null;
  song?: SongData;
  /** Set when the file on disk is not a valid song */
  error?: string;
}
