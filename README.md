# WebGL Music Creator

A browser-based composition tool whose output is a **GLSL sound shader**.
Compose with a GUI (tracks + piano roll), or let an AI agent compose through MCP, and the tool generates a shader that expresses the whole song as a function of time.
The generated shader is executed with WebGL2: each pixel computes one audio sample, and the resulting waveform is played back with the Web Audio API.

**Live demo:** https://syumai.github.io/webgl-music-creator/

## Inspiration

This project was inspired by [0b5vr](https://github.com/0b5vr)'s talk at FEC Tokyo, which presented the technique of using the waveform produced by a WebGL shader as music.

## Features

- The generated code uses the `vec2 mainSound(int samp, float time)` signature, so it can be pasted into Shadertoy's Sound tab as-is
- Note data is embedded in the shader as `const vec3[]` arrays, so the shader alone reproduces the song
- Melodic instruments (sine / triangle / square / saw / pluck / pad / bass) and drums (kick / snare / hat / clap), all synthesized in GLSL
- Per-track volume, pan, and delay; seamless looping including tails that cross the loop boundary
- A versioned song file format (`*.song.json`) shared by the web app, the CLI, and the MCP server
- MCP server for AI-assisted composition with a live browser preview that stays in sync both ways
- Export as WAV, `.glsl`, or `.song.json`

## Song file format

Songs are stored as JSON files with the `.song.json` extension.
The JSON Schema is published at <https://syumai.github.io/webgl-music-creator/schema/song.v1.json>.

```json
{
  "$schema": "https://syumai.github.io/webgl-music-creator/schema/song.v1.json",
  "format": "webgl-music-creator.song",
  "version": 1,
  "title": "Demo",
  "bpm": 118,
  "bars": 4,
  "tracks": [
    {
      "name": "Lead",
      "instrument": "pluck",
      "volume": 0.5,
      "pan": 0.15,
      "delay": 0.4,
      "muted": false,
      "notes": [
        { "start": 0, "length": 3, "midi": 76 },
        { "start": 3, "length": 3, "midi": 74 }
      ]
    }
  ]
}
```

- Time is measured in **steps**: 1 step = a 16th note, 16 steps = 1 bar. The song loops every `bars` bars.
- `midi` is a MIDI note number (60 = C4). Drum instruments ignore it.
- `volume` is 0–1, `pan` is -1 (left) to 1 (right), `delay` is the feedback amount of a 3-step echo (0–0.8).

## CLI

```sh
vp install
vp run build          # builds the web app (dist/) and the CLI (dist-cli/main.mjs)
node dist-cli/main.mjs --help
```

| Command                                 | Description                                                   |
| --------------------------------------- | ------------------------------------------------------------- |
| `wmc new <file> [--demo] [--title <t>]` | Create a song file                                            |
| `wmc validate <file>`                   | Validate a song file                                          |
| `wmc info <file>`                       | Show a summary                                                |
| `wmc glsl <file> [-o out.glsl]`         | Generate the GLSL sound shader                                |
| `wmc render <file> -o out.wav`          | Render to WAV in a headless browser (see below)               |
| `wmc preview <file>`                    | Live preview in the browser; edits are saved back to the file |
| `wmc mcp [--file <file>]`               | Run the MCP server (stdio) with live preview                  |
| `wmc schema`                            | Print the JSON Schema                                         |

During development you can also run the CLI from source with `vp run wmc -- <args>` (Node.js 24+ runs the TypeScript directly).

### Rendering WAV from the CLI

Audio is computed by the GLSL shader on the GPU, which needs WebGL2. Node.js, Bun and Deno do not provide WebGL2 (checked December 2026: Node.js 24 and Bun 1.4 have no `OffscreenCanvas`; Deno 2.9 has one, but `getContext("webgl2")` returns `null`).
So `wmc render` (and the MCP `render_wav` tool) runs the shader in a **headless browser** through [`playwright-core`](https://playwright.dev/): the same `SoundRenderer` class as the web app runs inside the browser, and only the waveform is sent back to be written as WAV.

```sh
wmc render song.song.json -o song.wav
# Wrote song.wav (8.14 s, rendered in 77 ms on headless browser (ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, ...)))
```

- The browser is not bundled. It uses, in order: `--browser <path>` or `$WMC_BROWSER`, Google Chrome, Microsoft Edge, then a Chromium installed with `npx playwright install chromium`.
- The GPU is used when available; otherwise Chrome falls back to SwiftShader (CPU), which also works on CI machines.
- It works the same under Node.js, Bun and Deno (`deno run -A dist-cli/main.mjs render ...`); the output is bit-identical.
- If a runtime provides WebGL2 itself (`OffscreenCanvas` with `webgl2`), it is used directly. `--gl-provider <module>` plugs in any other context source: a module exporting `createWebGL2Context(): WebGL2RenderingContext`.

## MCP server (AI composition + live preview)

`wmc mcp` runs an MCP server over stdio and, in the same process, a local preview server at `http://127.0.0.1:5299/` (the next free port is used if it is taken).
The AI edits the song file through MCP tools; the browser preview re-renders and keeps playing after every edit. Edits made in the browser (or in a text editor) are written to the same file, so the AI sees them too.

Register it with your MCP client. For Claude Code:

```sh
vp run build
claude mcp add webgl-music -- node /path/to/webgl-music-creator/dist-cli/main.mjs mcp
```

Then ask the agent to open a song (e.g. "open `./songs/jam.song.json` and write a lo-fi beat") and open the preview URL it returns.

Tools: `open_song`, `get_song`, `replace_song`, `update_song`, `add_track`, `update_track`, `remove_track`, `add_notes`, `remove_notes`, `get_shader`, `render_wav`, `get_preview_url`.

The preview server serves the locally built app. You can also connect the hosted app to it: `https://syumai.github.io/webgl-music-creator/?live=http://127.0.0.1:5299`.
The server listens on 127.0.0.1 only, and accepts API requests only from localhost origins and the GitHub Pages origin.

## How it works

1. `src/core/codegen.ts` converts the song into GLSL. Only the instruments in use are emitted.
2. `src/core/renderer.ts` compiles the shader and renders it into an `RGBA32F` texture, one sample per pixel (L/R in the R/G channels), then reads it back with `readPixels`. It takes any WebGL2 context, so the same code runs in the browser and in WebGL-capable runtimes.
3. `src/web/player.ts` loops the rendered buffer and crossfades when the song changes during playback.
4. `src/cli/` contains the CLI, the MCP server, and the live preview server (`/api/song` + Server-Sent Events).

## Development

This project uses [Vite+](https://viteplus.dev/) (`vp`).

```sh
vp install
vp dev         # start the dev server
vp check       # format, lint, and type check
vp test        # run tests
vp run build   # production build (web app + CLI)
vp run schema  # regenerate public/schema/song.v1.json after changing the format
```
