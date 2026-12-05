import "./style.css";
import { generateShader } from "../core/codegen.ts";
import type { LiveState } from "../core/live.ts";
import { ShaderError, SoundRenderer, createContextFromCanvas } from "../core/renderer.ts";
import {
  DRUM_INSTRUMENTS,
  FILE_EXTENSION,
  type Instrument,
  MAX_BARS,
  MAX_BPM,
  MELODIC_INSTRUMENTS,
  MIN_BPM,
  STEPS_PER_BAR,
  SongFormatError,
  demoSong,
  isDrum,
  parseSongData,
  parseSongText,
  serializeSong,
  songDuration,
  stepDuration,
  toSongFile,
  totalSteps,
} from "../core/song.ts";
import { encodeWav } from "../core/wav.ts";
import { LiveClient } from "./live.ts";
import {
  type EditorSong,
  type EditorTrack,
  newEditorTrack,
  toEditorSong,
  toSongData,
} from "./model.ts";
import { Player } from "./player.ts";
import { PianoRoll, trackHue } from "./ui/pianoRoll.ts";
import { WaveformView } from "./ui/waveformView.ts";

const STORAGE_KEY = "webgl-music-creator:song.v1";

const app = document.querySelector<HTMLDivElement>("#app")!;
app.innerHTML = `
<header class="topbar">
  <h1>WebGL Music Creator</h1>
  <input id="title" class="title-input" placeholder="Untitled" aria-label="Song title" />
  <div class="transport">
    <button id="play" class="primary" title="Space">▶ Play</button>
    <label>BPM <input id="bpm" type="number" min="${MIN_BPM}" max="${MAX_BPM}" step="1" /></label>
    <label>Bars <input id="bars" type="number" min="1" max="${MAX_BARS}" step="1" /></label>
    <label>Volume <input id="volume" type="range" min="0" max="1" step="0.01" value="0.8" /></label>
  </div>
  <div class="file-actions">
    <button id="open">Open</button>
    <button id="save">Save</button>
    <button id="export-wav">Export WAV</button>
    <button id="reset">Reset to demo</button>
    <input id="file-input" type="file" accept=".json,application/json" hidden />
  </div>
  <span id="live" class="live" hidden></span>
  <div id="status" class="status"></div>
</header>
<main class="layout">
  <aside class="tracks">
    <h2>Tracks</h2>
    <ul id="track-list"></ul>
    <div class="add-track">
      <select id="add-instrument"></select>
      <button id="add-track">+ Add</button>
    </div>
  </aside>
  <section class="editor">
    <div class="waveform-wrap">
      <canvas id="waveform"></canvas>
      <span id="time" class="time"></span>
    </div>
    <div class="roll-header">
      <h2 id="roll-title">Piano Roll</h2>
      <span class="hint">Click to place / drag right to lengthen / click a note to delete</span>
      <span class="spacer"></span>
      <button id="oct-down">▼ Oct</button>
      <button id="oct-up">▲ Oct</button>
      <button id="clear-track">Clear</button>
    </div>
    <div class="roll-scroll"><canvas id="piano-roll"></canvas></div>
    <div class="code-header">
      <h2>Generated GLSL Sound Shader</h2>
      <span class="hint">vec2 mainSound(int samp, float time) — compatible with Shadertoy's Sound tab</span>
      <span class="spacer"></span>
      <button id="copy-code">Copy</button>
      <button id="download-code">Save .glsl</button>
    </div>
    <pre id="shader-error" class="error" hidden></pre>
    <pre id="code" class="code"></pre>
  </section>
</main>
`;

function $<T extends HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`${selector} not found`);
  return el;
}

const ui = {
  title: $<HTMLInputElement>("#title"),
  play: $<HTMLButtonElement>("#play"),
  bpm: $<HTMLInputElement>("#bpm"),
  bars: $<HTMLInputElement>("#bars"),
  volume: $<HTMLInputElement>("#volume"),
  open: $<HTMLButtonElement>("#open"),
  save: $<HTMLButtonElement>("#save"),
  fileInput: $<HTMLInputElement>("#file-input"),
  exportWav: $<HTMLButtonElement>("#export-wav"),
  reset: $<HTMLButtonElement>("#reset"),
  live: $<HTMLSpanElement>("#live"),
  status: $<HTMLDivElement>("#status"),
  trackList: $<HTMLUListElement>("#track-list"),
  addInstrument: $<HTMLSelectElement>("#add-instrument"),
  addTrack: $<HTMLButtonElement>("#add-track"),
  waveform: $<HTMLCanvasElement>("#waveform"),
  time: $<HTMLSpanElement>("#time"),
  rollTitle: $<HTMLHeadingElement>("#roll-title"),
  octDown: $<HTMLButtonElement>("#oct-down"),
  octUp: $<HTMLButtonElement>("#oct-up"),
  clearTrack: $<HTMLButtonElement>("#clear-track"),
  pianoRoll: $<HTMLCanvasElement>("#piano-roll"),
  copyCode: $<HTMLButtonElement>("#copy-code"),
  downloadCode: $<HTMLButtonElement>("#download-code"),
  shaderError: $<HTMLPreElement>("#shader-error"),
  code: $<HTMLPreElement>("#code"),
};

// ---- State ------------------------------------------------------------

function loadLocalSong(): EditorSong {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return toEditorSong(parseSongText(raw));
  } catch {
    // Ignore corrupted data and fall back to the demo song
  }
  return toEditorSong(demoSong());
}

let song: EditorSong = toEditorSong(demoSong());
let selectedId = "";
let currentCode = "";
let lastAudio: {
  left: Float32Array<ArrayBuffer>;
  right: Float32Array<ArrayBuffer>;
  sampleRate: number;
} | null = null;
let live: LiveClient | null = null;

const selectedTrack = (): EditorTrack | null =>
  song.tracks.find((t) => t.id === selectedId) ?? null;

function setStatus(text: string, isError = false): void {
  ui.status.textContent = text;
  ui.status.classList.toggle("is-error", isError);
}

// ---- Engine -----------------------------------------------------------

let renderer: SoundRenderer;
try {
  renderer = new SoundRenderer(createContextFromCanvas(document.createElement("canvas")));
} catch (e) {
  app.innerHTML = `<div class="fatal">${e instanceof Error ? e.message : String(e)}</div>`;
  throw e;
}
const player = new Player();

const waveform = new WaveformView(ui.waveform, (ratio) => player.seek(ratio * player.duration));
const pianoRoll = new PianoRoll(ui.pianoRoll, {
  onChange: () => {
    renderTrackList();
    commit();
  },
  onPreview: (midi) => player.preview(midi),
});

/** Called after every local edit: save (to the live server or localStorage) and rebuild */
function commit(delay = 120): void {
  const data = toSongData(song);
  if (live) live.push(toSongFile(data));
  else localStorage.setItem(STORAGE_KEY, serializeSong(data));
  scheduleBuild(delay);
}

let buildTimer = 0;
function scheduleBuild(delay = 120): void {
  window.clearTimeout(buildTimer);
  buildTimer = window.setTimeout(() => void build(), delay);
}

/** Song -> generate GLSL -> compile & render the waveform with WebGL -> swap the playback buffer */
async function build(): Promise<void> {
  currentCode = generateShader(song);
  ui.code.textContent = currentCode;

  try {
    renderer.compile(currentCode);
    ui.shaderError.hidden = true;
  } catch (e) {
    ui.shaderError.hidden = false;
    ui.shaderError.textContent = e instanceof ShaderError ? e.message : String(e);
    setStatus("Shader compilation failed", true);
    return;
  }

  const duration = songDuration(song);
  const bars = song.bars;
  setStatus("Rendering on GPU…");
  const result = await renderer.render(duration, player.sampleRate, (r) =>
    setStatus(`Rendering on GPU… ${Math.round(r * 100)}%`),
  );
  if (!result) return; // superseded by a newer build
  lastAudio = result;
  player.setBuffer(result.left, result.right, result.sampleRate);
  waveform.setAudio(result.left, result.right, bars);
  setStatus(
    `Generated ${result.left.length.toLocaleString("en-US")} samples (${duration.toFixed(2)} s) in ${result.elapsedMs.toFixed(0)} ms`,
  );
}

/** Replace the whole song (file open, reset, or a remote update) */
function replaceSong(next: EditorSong): void {
  const selectedIndex = Math.max(
    0,
    song.tracks.findIndex((t) => t.id === selectedId),
  );
  song = next;
  const keep = song.tracks.find((t) => t.id === selectedId);
  selectedId = keep?.id ?? song.tracks[Math.min(selectedIndex, song.tracks.length - 1)]?.id ?? "";
  syncTransportInputs();
  renderTrackList();
  refreshRoll();
}

// ---- Track list -------------------------------------------------------

function instrumentOptions(selected: Instrument): string {
  const group = (label: string, list: readonly string[]) =>
    `<optgroup label="${label}">${list
      .map((i) => `<option value="${i}" ${i === selected ? "selected" : ""}>${i}</option>`)
      .join("")}</optgroup>`;
  return group("Melodic", MELODIC_INSTRUMENTS) + group("Drums", DRUM_INSTRUMENTS);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function renderTrackList(): void {
  ui.trackList.innerHTML = song.tracks
    .map(
      (t) => `
    <li class="track ${t.id === selectedId ? "selected" : ""} ${t.muted ? "muted" : ""}" data-id="${t.id}">
      <div class="track-row">
        <span class="swatch" style="background:hsl(${trackHue(t.id)} 75% 62%)"></span>
        <input class="name" data-field="name" value="${escapeHtml(t.name)}" />
        <button class="icon" data-action="mute" title="Mute">${t.muted ? "🔇" : "🔊"}</button>
        <button class="icon" data-action="delete" title="Delete">✕</button>
      </div>
      <div class="track-row">
        <select data-field="instrument">${instrumentOptions(t.instrument)}</select>
        <span class="count">${t.notes.length} notes</span>
      </div>
      <div class="track-params">
        <label>Vol<input type="range" data-field="volume" min="0" max="1" step="0.01" value="${t.volume}" /></label>
        <label>Pan<input type="range" data-field="pan" min="-1" max="1" step="0.01" value="${t.pan}" /></label>
        <label>Delay<input type="range" data-field="delay" min="0" max="0.8" step="0.01" value="${t.delay}" /></label>
      </div>
    </li>`,
    )
    .join("");
}

function selectTrack(id: string): void {
  selectedId = id;
  renderTrackList();
  refreshRoll();
}

function refreshRoll(): void {
  const t = selectedTrack();
  ui.rollTitle.textContent = t ? `Piano Roll: ${t.name} (${t.instrument})` : "Piano Roll";
  const drum = t ? isDrum(t.instrument) : true;
  ui.octDown.disabled = drum;
  ui.octUp.disabled = drum;
  pianoRoll.setTrack(t, totalSteps(song));
}

ui.trackList.addEventListener("click", (e) => {
  const target = e.target as HTMLElement;
  const li = target.closest<HTMLLIElement>("li.track");
  if (!li?.dataset.id) return;
  const track = song.tracks.find((t) => t.id === li.dataset.id);
  if (!track) return;
  const action = target.closest<HTMLElement>("[data-action]")?.dataset.action;
  if (action === "mute") {
    track.muted = !track.muted;
    renderTrackList();
    commit();
  } else if (action === "delete") {
    song.tracks = song.tracks.filter((t) => t !== track);
    if (selectedId === track.id) selectedId = song.tracks[0]?.id ?? "";
    renderTrackList();
    refreshRoll();
    commit();
  } else if (track.id !== selectedId) {
    selectTrack(track.id);
  }
});

ui.trackList.addEventListener("input", (e) => {
  const el = e.target as HTMLInputElement | HTMLSelectElement;
  const id = el.closest<HTMLLIElement>("li.track")?.dataset.id;
  const track = song.tracks.find((t) => t.id === id);
  const field = el.dataset.field;
  if (!track || !field) return;
  switch (field) {
    case "name":
      track.name = el.value;
      if (track.id === selectedId) refreshRoll();
      break;
    case "instrument": {
      const wasDrum = isDrum(track.instrument);
      track.instrument = el.value as Instrument;
      if (wasDrum && !isDrum(track.instrument)) {
        track.notes.forEach((n) => (n.midi = track.viewBase + 12));
      }
      if (track.id === selectedId) refreshRoll();
      break;
    }
    case "volume":
    case "pan":
    case "delay":
      track[field] = Number(el.value);
      break;
  }
  commit(field === "name" ? 400 : 120);
});

ui.addInstrument.innerHTML = instrumentOptions("saw");
ui.addTrack.addEventListener("click", () => {
  const instrument = ui.addInstrument.value as Instrument;
  const track = newEditorTrack(instrument, `${instrument} ${song.tracks.length + 1}`);
  song.tracks.push(track);
  selectTrack(track.id);
  commit();
});

// ---- Piano roll actions -----------------------------------------------

function shiftOctave(delta: number): void {
  const t = selectedTrack();
  if (!t) return;
  t.viewBase = Math.max(12, Math.min(96, t.viewBase + delta));
  refreshRoll();
}
ui.octDown.addEventListener("click", () => shiftOctave(-12));
ui.octUp.addEventListener("click", () => shiftOctave(12));
ui.clearTrack.addEventListener("click", () => {
  const t = selectedTrack();
  if (!t) return;
  t.notes = [];
  renderTrackList();
  refreshRoll();
  commit();
});

// ---- Transport --------------------------------------------------------

function syncTransportInputs(): void {
  ui.bpm.value = String(song.bpm);
  ui.bars.value = String(song.bars);
  if (document.activeElement !== ui.title) ui.title.value = song.title;
}

async function togglePlay(): Promise<void> {
  if (player.playing) player.stop();
  else await player.play();
  ui.play.textContent = player.playing ? "■ Stop" : "▶ Play";
}
ui.play.addEventListener("click", () => void togglePlay());

ui.title.addEventListener("input", () => {
  song.title = ui.title.value;
  commit(400);
});
ui.bpm.addEventListener("change", () => {
  const v = Number(ui.bpm.value);
  song.bpm = Number.isFinite(v) ? Math.max(MIN_BPM, Math.min(MAX_BPM, Math.round(v))) : song.bpm;
  syncTransportInputs();
  commit();
});
ui.bars.addEventListener("change", () => {
  const v = Number(ui.bars.value);
  song.bars = Number.isFinite(v) ? Math.max(1, Math.min(MAX_BARS, Math.round(v))) : song.bars;
  syncTransportInputs();
  refreshRoll();
  commit();
});
ui.volume.addEventListener("input", () => {
  player.volume = Number(ui.volume.value);
});

ui.reset.addEventListener("click", () => {
  replaceSong(toEditorSong(demoSong()));
  commit(0);
});

document.addEventListener("keydown", (e) => {
  const tag = (e.target as HTMLElement).tagName;
  if (e.code === "Space" && tag !== "INPUT" && tag !== "SELECT" && tag !== "TEXTAREA") {
    e.preventDefault();
    void togglePlay();
  }
});

// ---- Files ------------------------------------------------------------

function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function baseName(): string {
  return (
    song.title
      .trim()
      .replace(/[^\w-]+/g, "-")
      .replace(/^-|-$/g, "")
      .toLowerCase() || "song"
  );
}

ui.save.addEventListener("click", () => {
  download(
    new Blob([serializeSong(toSongData(song))], { type: "application/json" }),
    `${baseName()}${FILE_EXTENSION}`,
  );
});
ui.open.addEventListener("click", () => ui.fileInput.click());
ui.fileInput.addEventListener("change", async () => {
  const file = ui.fileInput.files?.[0];
  ui.fileInput.value = "";
  if (!file) return;
  try {
    replaceSong(toEditorSong(parseSongText(await file.text())));
    commit(0);
    setStatus(`Opened ${file.name}`);
  } catch (e) {
    setStatus(e instanceof SongFormatError ? e.issues.join(" / ") : String(e), true);
  }
});
ui.exportWav.addEventListener("click", () => {
  if (!lastAudio) return;
  const wav = encodeWav(lastAudio.left, lastAudio.right, lastAudio.sampleRate);
  download(new Blob([wav], { type: "audio/wav" }), `${baseName()}.wav`);
});
ui.copyCode.addEventListener("click", async () => {
  await navigator.clipboard.writeText(currentCode);
  setStatus("Copied the shader to the clipboard");
});
ui.downloadCode.addEventListener("click", () => {
  download(new Blob([currentCode], { type: "text/plain" }), `${baseName()}.glsl`);
});

// ---- Live preview -----------------------------------------------------

let livePath: string | null = null;
function setLiveBadge(connected: boolean): void {
  ui.live.hidden = false;
  ui.live.classList.toggle("is-offline", !connected);
  const name = livePath ? livePath.split(/[\\/]/).pop() : "no file";
  ui.live.textContent = connected ? `● Live: ${name}` : "○ Live: disconnected";
  ui.live.title = livePath ?? "";
}

function applyLiveState(state: LiveState): void {
  livePath = state.path;
  setLiveBadge(true);
  if (state.error) {
    setStatus(`Song file is invalid: ${state.error}`, true);
    return;
  }
  if (!state.song) {
    setStatus("Waiting for a song to be opened (call open_song from your MCP client)");
    return;
  }
  try {
    replaceSong(toEditorSong(parseSongData(state.song), song));
    scheduleBuild(0);
  } catch (e) {
    setStatus(String(e), true);
  }
}

async function connectLive(): Promise<boolean> {
  const found = await LiveClient.detect({
    onState: applyLiveState,
    onConnection: setLiveBadge,
    onPushError: (message) => setStatus(`Could not save to the live server: ${message}`, true),
  });
  if (!found) return false;
  live = found.client;
  live.connect();
  applyLiveState(found.state);
  return true;
}

// ---- Playhead display -------------------------------------------------

function tick(): void {
  const duration = player.duration;
  if (duration > 0) {
    const pos = player.position;
    const step = pos / stepDuration(song.bpm);
    pianoRoll.setPlayhead(player.playing ? step : -1);
    waveform.setPlayRatio(pos / duration);
    const bar = Math.floor(step / STEPS_PER_BAR) + 1;
    const beat = Math.floor((step % STEPS_PER_BAR) / 4) + 1;
    ui.time.textContent = `${pos.toFixed(2)}s / ${duration.toFixed(2)}s  |  ${bar}.${beat}`;
  }
  requestAnimationFrame(tick);
}

// ---- Bootstrap --------------------------------------------------------

async function start(): Promise<void> {
  if (!(await connectLive())) {
    replaceSong(loadLocalSong());
    scheduleBuild(0);
  }
  requestAnimationFrame(tick);
}

void start();
