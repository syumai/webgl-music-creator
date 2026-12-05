// A song file on disk, watched for external changes. The single source of truth
// shared by MCP tools, the live preview server, and connected browsers.

import { existsSync, unwatchFile, watchFile } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  type SongData,
  demoSong,
  emptySong,
  parseSongData,
  parseSongText,
  serializeSong,
} from "../core/song.ts";

export interface SongState {
  /** Increases every time the file content changes */
  revision: number;
  /** Who caused the change: "file" (external edit), "mcp", "cli", or a browser client id */
  source: string;
  path: string | null;
  song?: SongData;
  /** Set when the file currently on disk is not a valid song */
  error?: string;
}

export type SongTemplate = "empty" | "demo";

export class SongStore {
  private filePath: string | null = null;
  private text = "";
  private state: SongState = { revision: 0, source: "init", path: null };
  private readonly listeners = new Set<(state: SongState) => void>();

  get path(): string | null {
    return this.filePath;
  }

  get current(): SongState {
    return this.state;
  }

  subscribe(listener: (state: SongState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Open (and optionally create) a song file. Returns true when a new file was created */
  async open(path: string, create?: { template: SongTemplate; title?: string }): Promise<boolean> {
    const abs = resolve(path);
    let created = false;
    if (!existsSync(abs)) {
      if (!create) throw new Error(`File not found: ${abs}`);
      const song = create.template === "demo" ? demoSong() : emptySong();
      if (create.title) song.title = create.title;
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, serializeSong(song));
      created = true;
    }
    if (this.filePath) unwatchFile(this.filePath);
    this.filePath = abs;
    this.text = "";
    await this.reload("open");
    watchFile(abs, { interval: 250 }, () => void this.reload("file"));
    return created;
  }

  close(): void {
    if (this.filePath) unwatchFile(this.filePath);
  }

  /** Read and validate the song currently on disk */
  async read(): Promise<SongData> {
    const path = this.requirePath();
    return parseSongText(await readFile(path, "utf8"));
  }

  /** Validate and write a song, then notify subscribers */
  async write(song: SongData, source: string): Promise<SongState> {
    const path = this.requirePath();
    const normalized = parseSongData(song);
    const text = serializeSong(normalized);
    if (text !== this.text) {
      await writeFile(path, text);
      this.text = text;
      this.emit({ revision: this.state.revision + 1, source, path, song: normalized });
    }
    return this.state;
  }

  /** Read-modify-write helper. The callback mutates the song in place */
  async update<R>(
    source: string,
    fn: (song: SongData) => R,
  ): Promise<{ result: R; song: SongData }> {
    const song = await this.read();
    const result = fn(song);
    const state = await this.write(song, source);
    return { result, song: state.song ?? song };
  }

  private requirePath(): string {
    if (!this.filePath) throw new Error("No song is open. Call open_song (or pass --file) first.");
    return this.filePath;
  }

  private async reload(source: string): Promise<void> {
    const path = this.filePath;
    if (!path) return;
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (e) {
      this.emit({ ...this.state, source, path, error: `Cannot read ${path}: ${String(e)}` });
      return;
    }
    if (text === this.text && source !== "open") return;
    this.text = text;
    const revision = this.state.revision + 1;
    try {
      this.emit({ revision, source, path, song: parseSongText(text) });
    } catch (e) {
      this.emit({ revision, source, path, error: e instanceof Error ? e.message : String(e) });
    }
  }

  private emit(state: SongState): void {
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }
}
