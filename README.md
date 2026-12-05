# WebGL Music Creator

A browser-based composition tool whose output is a **GLSL sound shader**.
Compose with a GUI (tracks + piano roll), and the tool generates a shader that expresses the whole song as a function of time.
The generated shader is executed with WebGL2: each pixel computes one audio sample, and the resulting waveform is played back with the Web Audio API.

**Live demo:** https://syumai.github.io/webgl-music-creator/

## Inspiration

This project was inspired by [0b5vr](https://github.com/0b5vr)'s talk at FEC Tokyo, which presented the technique of using the waveform produced by a WebGL shader as music.

## Features

- The generated code uses the `vec2 mainSound(int samp, float time)` signature, so it can be pasted into Shadertoy's Sound tab as-is
- Note data is embedded in the shader as `const vec3[]` arrays, so the shader alone reproduces the song
- Melodic instruments (sine / triangle / square / saw / pluck / pad / bass) and drums (kick / snare / hat / clap), all synthesized in GLSL
- Per-track volume, pan, and delay
- Seamless looping, including release and delay tails that cross the loop boundary
- Export as WAV or save the shader as `.glsl`

## How it works

1. The song (tracks and notes) is converted into GLSL by `src/codegen.ts`. Only the instruments in use are emitted.
2. `src/audio/soundRenderer.ts` compiles the shader and renders it into an `RGBA32F` texture, one sample per pixel (L/R in the R/G channels), then reads it back with `readPixels`.
3. `src/audio/player.ts` loops the rendered buffer and crossfades when the song is edited during playback.

## Development

This project uses [Vite+](https://viteplus.dev/) (`vp`).

```sh
vp install
vp dev       # start the dev server
vp check     # format, lint, and type check
vp test      # run tests
vp run build # production build
```
