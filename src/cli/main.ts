#!/usr/bin/env node
// wmc: command-line interface for WebGL Music Creator song files.

import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { generateShader } from "../core/codegen.ts";
import { describeSong } from "../core/edit.ts";
import {
  type SongData,
  demoSong,
  emptySong,
  parseSongText,
  serializeSong,
  songJsonSchema,
  songWarnings,
} from "../core/song.ts";
import { DEFAULT_PORT, startLiveServer } from "./liveServer.ts";
import { runMcpServer } from "./mcp.ts";
import { DEFAULT_SAMPLE_RATE, renderSongToWav } from "./render.ts";
import { SongStore } from "./store.ts";

const VERSION = "0.1.0";

const USAGE = `wmc ${VERSION} - WebGL Music Creator CLI

Usage:
  wmc new <file> [--demo] [--title <title>]   Create a song file
  wmc validate <file>                         Validate a song file
  wmc info <file>                             Show a summary of a song
  wmc glsl <file> [-o <out.glsl>]             Generate the GLSL sound shader
  wmc render <file> -o <out.wav>              Render to WAV in a headless browser
        [--sample-rate <hz>] [--browser <path>] [--gl-provider <module>]
  wmc preview <file> [--port <port>]          Live preview in the browser (edits sync to the file)
  wmc mcp [--file <file>] [--port <port>]     Run the MCP server (stdio) with live preview
        [--no-preview] [--browser <path>]
  wmc schema                                  Print the JSON Schema of the song format

Song files use the *.song.json format: https://syumai.github.io/webgl-music-creator/schema/song.v1.json`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string", short: "o" },
    demo: { type: "boolean" },
    title: { type: "string" },
    "sample-rate": { type: "string" },
    "gl-provider": { type: "string" },
    browser: { type: "string" },
    port: { type: "string" },
    file: { type: "string" },
    "no-preview": { type: "boolean" },
    help: { type: "boolean", short: "h" },
    version: { type: "boolean", short: "v" },
  },
});

async function readSong(path: string | undefined): Promise<SongData> {
  if (!path) throw new UsageError("Missing <file> argument.");
  return parseSongText(await readFile(path, "utf8"));
}

class UsageError extends Error {}

function port(): number {
  const p = values.port === undefined ? DEFAULT_PORT : Number(values.port);
  if (!Number.isInteger(p) || p <= 0 || p > 65535)
    throw new UsageError(`Invalid port: ${values.port}`);
  return p;
}

async function main(): Promise<void> {
  const [command, file] = positionals;
  if (values.version) {
    console.log(VERSION);
    return;
  }
  if (values.help || !command) {
    console.log(USAGE);
    return;
  }

  switch (command) {
    case "new": {
      if (!file) throw new UsageError("Missing <file> argument.");
      if (existsSync(file)) throw new Error(`${file} already exists.`);
      const song = values.demo ? demoSong() : emptySong();
      if (values.title) song.title = values.title;
      await writeFile(file, serializeSong(song));
      console.log(`Created ${file}`);
      return;
    }
    case "validate": {
      const song = await readSong(file);
      for (const w of songWarnings(song)) console.warn(`warning: ${w}`);
      console.log(`${file} is valid.`);
      return;
    }
    case "info": {
      console.log(describeSong(await readSong(file)));
      return;
    }
    case "glsl": {
      const code = generateShader(await readSong(file));
      if (values.out) {
        await writeFile(values.out, code);
        console.error(`Wrote ${values.out}`);
      } else {
        process.stdout.write(code);
      }
      return;
    }
    case "render": {
      if (!values.out) throw new UsageError("Missing -o <out.wav>.");
      const song = await readSong(file);
      const sampleRate = Number(values["sample-rate"] ?? DEFAULT_SAMPLE_RATE);
      if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000) {
        throw new UsageError(`Invalid sample rate: ${values["sample-rate"]}`);
      }
      const result = await renderSongToWav(song, {
        sampleRate,
        browser: values.browser,
        glProvider: values["gl-provider"],
      });
      await writeFile(values.out, result.wav);
      console.error(
        `Wrote ${values.out} (${result.duration.toFixed(2)} s, rendered in ${result.elapsedMs.toFixed(0)} ms on ${result.backend})`,
      );
      return;
    }
    case "preview": {
      if (!file) throw new UsageError("Missing <file> argument.");
      const store = new SongStore();
      await store.open(file);
      const server = await startLiveServer({ store, port: port() });
      console.log(`Live preview of ${store.path}\n  ${server.url}\nPress Ctrl+C to stop.`);
      store.subscribe((s) => {
        if (s.error) console.error(`error: ${s.error}`);
        else console.log(`revision ${s.revision} (${s.source})`);
      });
      return;
    }
    case "mcp": {
      // stdout is the MCP channel: log to stderr only
      const store = new SongStore();
      if (values.file) await store.open(values.file, { template: "empty" });
      let previewUrl: string | null = null;
      if (!values["no-preview"]) {
        const server = await startLiveServer({ store, port: port() });
        previewUrl = server.url;
        console.error(`wmc: live preview at ${previewUrl}`);
      }
      await runMcpServer({ store, previewUrl, version: VERSION, browser: values.browser });
      return;
    }
    case "schema": {
      console.log(JSON.stringify(songJsonSchema(), null, 2));
      return;
    }
    default:
      throw new UsageError(`Unknown command: ${command}`);
  }
}

main().catch((e: unknown) => {
  console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
  if (e instanceof UsageError) console.error(`\n${USAGE}`);
  process.exitCode = 1;
});
