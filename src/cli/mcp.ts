// MCP server (stdio). Lets an AI agent create and edit a song file while the
// browser plays a live preview. Never write to stdout here: it is the MCP channel.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { generateShader } from "../core/codegen.ts";
import {
  addNotes,
  addTrack,
  describeSong,
  removeNotes,
  removeTrack,
  updateSettings,
  updateTrack,
} from "../core/edit.ts";
import {
  INSTRUMENTS,
  MAX_BARS,
  MAX_BPM,
  MIN_BPM,
  NoteSchema,
  SCHEMA_URL,
  type SongData,
  TrackSchema,
  parseSongData,
  serializeSong,
  songJsonSchema,
  songWarnings,
} from "../core/song.ts";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { renderSongToWav } from "./render.ts";
import type { SongStore } from "./store.ts";

const INSTRUCTIONS = `WebGL Music Creator: compose music as a song file (*.song.json) that is compiled into a GLSL sound shader.
The user listens in a browser live preview that updates automatically after every edit.

Workflow: call open_song first (it creates the file if needed), then edit with the other tools.
Share the preview URL from open_song / get_preview_url with the user so they can listen.

Music model:
- Time is measured in steps: 1 step = a 16th note, 4 steps = 1 beat, 16 steps = 1 bar.
- The song is a loop of \`bars\` bars (1-${MAX_BARS}); valid note starts are 0 .. bars*16-1.
- Pitches are MIDI numbers: 60 = C4 (middle C), 69 = A4. Bass usually sits around 36-52, chords 52-72, leads 64-84.
- Melodic instruments: sine, triangle, square, saw, pluck, pad, bass. Drum instruments: kick, snare, hat, clap (pitch ignored; length 1).
- Each track has volume (0-1), pan (-1..1), delay feedback (0-0.8, 3-step echo) and mute.
- Several notes at the same start on one melodic track form a chord.
- Keep total loudness moderate: around 0.3-0.6 volume for melodic tracks; the mix is soft-clipped.

Edits are validated; invalid input returns an error describing the problem.`;

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const text = (t: string): ToolResult => ({ content: [{ type: "text", text: t }] });

const trackRef = z
  .union([z.int().min(0), z.string().min(1)])
  .describe("Track index (0-based) or track name");

export interface McpOptions {
  store: SongStore;
  previewUrl: string | null;
  version: string;
  /** Browser executable for render_wav (headless rendering) */
  browser?: string;
}

export async function runMcpServer(options: McpOptions): Promise<void> {
  const { store, previewUrl, version } = options;
  const server = new McpServer(
    { name: "webgl-music-creator", version },
    { instructions: INSTRUCTIONS },
  );

  const previewLine = () =>
    previewUrl ? `Live preview: ${previewUrl}` : "Live preview is disabled (--no-preview).";

  const summary = (song: SongData, message: string) => {
    const warnings = songWarnings(song);
    return [
      message,
      "",
      describeSong(song),
      ...(warnings.length > 0 ? ["", "Warnings:", ...warnings.map((w) => `- ${w}`)] : []),
    ].join("\n");
  };

  // Wrap a handler so thrown errors become MCP tool errors
  const safe =
    <A>(fn: (args: A) => Promise<ToolResult>) =>
    async (args: A): Promise<ToolResult> => {
      try {
        return await fn(args);
      } catch (e) {
        return { ...text(e instanceof Error ? e.message : String(e)), isError: true };
      }
    };

  const edit = async (fn: (song: SongData) => string) => {
    const { result, song } = await store.update("mcp", fn);
    return text(summary(song, result));
  };

  server.registerTool(
    "open_song",
    {
      title: "Open song",
      description:
        "Open a song file (*.song.json) for editing and live preview. Creates it when it does not exist.",
      inputSchema: {
        path: z.string().min(1).describe("Path to the song file, e.g. ./my-track.song.json"),
        template: z
          .enum(["empty", "demo"])
          .default("empty")
          .describe("Content for a newly created file"),
        title: z.string().optional().describe("Title for a newly created file"),
      },
    },
    safe(async ({ path, template, title }) => {
      const created = await store.open(path, { template, title });
      const song = await store.read();
      return text(
        summary(song, `${created ? "Created" : "Opened"} ${store.path}\n${previewLine()}`),
      );
    }),
  );

  server.registerTool(
    "get_song",
    {
      title: "Get song",
      description: "Return the current song: the full JSON file, or a short summary.",
      inputSchema: { view: z.enum(["json", "summary"]).default("json") },
      annotations: { readOnlyHint: true },
    },
    safe(async ({ view }) => {
      const song = await store.read();
      return text(view === "json" ? serializeSong(song) : summary(song, `File: ${store.path}`));
    }),
  );

  server.registerTool(
    "replace_song",
    {
      title: "Replace song",
      description:
        "Replace the whole song in one call. Useful for writing a complete arrangement at once.",
      inputSchema: {
        title: z.string().optional(),
        bpm: z.int().min(MIN_BPM).max(MAX_BPM),
        bars: z.int().min(1).max(MAX_BARS),
        tracks: z.array(TrackSchema),
      },
    },
    safe(async (args) => {
      const song = parseSongData({ ...args, title: args.title ?? "Untitled" });
      await store.write(song, "mcp");
      return text(summary(song, "Replaced the song."));
    }),
  );

  server.registerTool(
    "update_song",
    {
      title: "Update song settings",
      description: "Change the title, tempo (BPM), or loop length (bars).",
      inputSchema: {
        title: z.string().optional(),
        bpm: z.int().min(MIN_BPM).max(MAX_BPM).optional(),
        bars: z.int().min(1).max(MAX_BARS).optional(),
      },
    },
    safe(async (settings) =>
      edit((song) => {
        updateSettings(song, settings);
        return "Updated song settings.";
      }),
    ),
  );

  const trackSettings = {
    name: z.string().max(64).optional(),
    volume: z.number().min(0).max(1).optional(),
    pan: z.number().min(-1).max(1).optional(),
    delay: z.number().min(0).max(0.8).optional(),
    muted: z.boolean().optional(),
  };

  server.registerTool(
    "add_track",
    {
      title: "Add track",
      description: "Add a track with an instrument. Returns its index.",
      inputSchema: { instrument: z.enum(INSTRUMENTS), ...trackSettings },
    },
    safe(async ({ instrument, ...settings }) =>
      edit((song) => {
        const index = addTrack(song, instrument, settings);
        return `Added track [${index}] ${song.tracks[index].name}.`;
      }),
    ),
  );

  server.registerTool(
    "update_track",
    {
      title: "Update track",
      description: "Change a track's name, instrument, volume, pan, delay, or mute state.",
      inputSchema: {
        track: trackRef,
        instrument: z.enum(INSTRUMENTS).optional(),
        ...trackSettings,
      },
    },
    safe(async ({ track, ...settings }) =>
      edit((song) => {
        const index = updateTrack(song, track, settings);
        return `Updated track [${index}] ${song.tracks[index].name}.`;
      }),
    ),
  );

  server.registerTool(
    "remove_track",
    {
      title: "Remove track",
      description: "Delete a track and all of its notes.",
      inputSchema: { track: trackRef },
      annotations: { destructiveHint: true },
    },
    safe(async ({ track }) => edit((song) => `Removed track ${removeTrack(song, track).name}.`)),
  );

  server.registerTool(
    "add_notes",
    {
      title: "Add notes",
      description:
        "Add notes to a track. A note at the same start and pitch as an existing one replaces it.",
      inputSchema: { track: trackRef, notes: z.array(NoteSchema).min(1) },
    },
    safe(async ({ track, notes }) =>
      edit((song) => `Added ${addNotes(song, track, notes)} note(s).`),
    ),
  );

  server.registerTool(
    "remove_notes",
    {
      title: "Remove notes",
      description:
        "Remove notes from a track. Filters combine with AND; with no filter, all notes are removed.",
      inputSchema: {
        track: trackRef,
        fromStep: z.int().min(0).optional().describe("Only notes starting at or after this step"),
        toStep: z.int().min(0).optional().describe("Only notes starting before this step"),
        midi: z.int().min(0).max(127).optional().describe("Only notes with this pitch"),
      },
      annotations: { destructiveHint: true },
    },
    safe(async ({ track, ...filter }) =>
      edit((song) => `Removed ${removeNotes(song, track, filter)} note(s).`),
    ),
  );

  server.registerTool(
    "get_shader",
    {
      title: "Get GLSL shader",
      description:
        "Return the GLSL sound shader generated from the song (Shadertoy Sound tab compatible).",
      annotations: { readOnlyHint: true },
    },
    safe(async () => text(generateShader(await store.read()))),
  );

  server.registerTool(
    "render_wav",
    {
      title: "Render WAV",
      description:
        "Render the song to a WAV file. The GLSL shader runs in a headless browser (an installed Chrome or Edge), which takes a few seconds.",
      inputSchema: {
        output: z.string().min(1).describe("Output path, e.g. ./my-track.wav"),
        sampleRate: z.int().min(8000).max(192000).default(48000),
      },
    },
    safe(async ({ output, sampleRate }) => {
      const song = await store.read();
      const result = await renderSongToWav(song, { sampleRate, browser: options.browser });
      const path = resolve(output);
      await writeFile(path, result.wav);
      return text(
        `Wrote ${path} (${result.duration.toFixed(2)} s at ${sampleRate} Hz, rendered in ${result.elapsedMs.toFixed(0)} ms on ${result.backend}).`,
      );
    }),
  );

  server.registerTool(
    "get_preview_url",
    {
      title: "Get preview URL",
      description: "Return the URL of the browser live preview for the current song.",
      annotations: { readOnlyHint: true },
    },
    safe(async () => text(previewLine())),
  );

  server.registerResource(
    "song-schema",
    SCHEMA_URL,
    {
      title: "Song file JSON Schema",
      description: "JSON Schema of the *.song.json format",
      mimeType: "application/schema+json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/schema+json",
          text: JSON.stringify(songJsonSchema(), null, 2),
        },
      ],
    }),
  );

  await server.connect(new StdioServerTransport());
}
