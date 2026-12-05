import "./style.css";
import { Player } from "./audio/player.ts";
import { ShaderError, SoundRenderer } from "./audio/soundRenderer.ts";
import { generateShader } from "./codegen.ts";
import {
  DRUM_INSTRUMENTS,
  type Instrument,
  MELODIC_INSTRUMENTS,
  STEPS_PER_BAR,
  type Song,
  type Track,
  createTrack,
  defaultSong,
  isDrum,
  isSong,
  songDuration,
  stepDuration,
  totalSteps,
} from "./song.ts";
import { PianoRoll, trackHue } from "./ui/pianoRoll.ts";
import { WaveformView } from "./ui/waveformView.ts";
import { encodeWav } from "./wav.ts";

const STORAGE_KEY = "webgl-music-creator:song";

const app = document.querySelector<HTMLDivElement>("#app")!;
app.innerHTML = `
<header class="topbar">
  <h1>WebGL Music Creator</h1>
  <div class="transport">
    <button id="play" class="primary" title="Space">▶ Play</button>
    <label>BPM <input id="bpm" type="number" min="40" max="240" step="1" /></label>
    <label>Bars <input id="bars" type="number" min="1" max="16" step="1" /></label>
    <label>Volume <input id="volume" type="range" min="0" max="1" step="0.01" value="0.8" /></label>
    <button id="export-wav">Export WAV</button>
    <button id="reset">Reset to demo</button>
  </div>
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
  play: $<HTMLButtonElement>("#play"),
  bpm: $<HTMLInputElement>("#bpm"),
  bars: $<HTMLInputElement>("#bars"),
  volume: $<HTMLInputElement>("#volume"),
  exportWav: $<HTMLButtonElement>("#export-wav"),
  reset: $<HTMLButtonElement>("#reset"),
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

function loadSong(): Song {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (isSong(parsed)) return parsed;
    }
  } catch {
    // Ignore corrupted data and fall back to the demo song
  }
  return defaultSong();
}

let song = loadSong();
let selectedId = song.tracks.at(-1)?.id ?? "";
let currentCode = "";
let lastAudio: {
  left: Float32Array<ArrayBuffer>;
  right: Float32Array<ArrayBuffer>;
  sampleRate: number;
} | null = null;

const selectedTrack = (): Track | null => song.tracks.find((t) => t.id === selectedId) ?? null;

function setStatus(text: string, isError = false): void {
  ui.status.textContent = text;
  ui.status.classList.toggle("is-error", isError);
}

// ---- Engine --------------------------------------------------------

let renderer: SoundRenderer;
try {
  renderer = new SoundRenderer();
} catch (e) {
  app.innerHTML = `<div class="fatal">${e instanceof Error ? e.message : String(e)}</div>`;
  throw e;
}
const player = new Player();

const waveform = new WaveformView(ui.waveform, (ratio) => player.seek(ratio * player.duration));
const pianoRoll = new PianoRoll(ui.pianoRoll, {
  onChange: () => {
    renderTrackList();
    scheduleBuild();
  },
  onPreview: (midi) => player.preview(midi),
});

let buildTimer = 0;
function scheduleBuild(delay = 120): void {
  window.clearTimeout(buildTimer);
  buildTimer = window.setTimeout(() => void build(), delay);
}

/** Song -> generate GLSL -> compile & render the waveform with WebGL -> swap the playback buffer */
async function build(): Promise<void> {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(song));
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

// ---- Track list --------------------------------------------------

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
    scheduleBuild();
  } else if (action === "delete") {
    song.tracks = song.tracks.filter((t) => t !== track);
    if (selectedId === track.id) selectedId = song.tracks[0]?.id ?? "";
    renderTrackList();
    refreshRoll();
    scheduleBuild();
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
      if (wasDrum && !isDrum(track.instrument))
        track.notes.forEach((n) => (n.midi = track.viewBase + 12));
      if (track.id === selectedId) refreshRoll();
      break;
    }
    case "volume":
    case "pan":
    case "delay":
      track[field] = Number(el.value);
      break;
  }
  scheduleBuild(field === "name" ? 400 : 120);
});

ui.addInstrument.innerHTML = instrumentOptions("saw");
ui.addTrack.addEventListener("click", () => {
  const instrument = ui.addInstrument.value as Instrument;
  const track = createTrack(instrument, `${instrument} ${song.tracks.length + 1}`);
  song.tracks.push(track);
  selectTrack(track.id);
  scheduleBuild();
});

// ---- Piano roll actions ------------------------------------------------

function shiftOctave(delta: number): void {
  const t = selectedTrack();
  if (!t) return;
  t.viewBase = Math.max(12, Math.min(96, t.viewBase + delta));
  refreshRoll();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(song));
}
ui.octDown.addEventListener("click", () => shiftOctave(-12));
ui.octUp.addEventListener("click", () => shiftOctave(12));
ui.clearTrack.addEventListener("click", () => {
  const t = selectedTrack();
  if (!t) return;
  t.notes = [];
  renderTrackList();
  refreshRoll();
  scheduleBuild();
});

// ---- Transport --------------------------------------------------

function syncTransportInputs(): void {
  ui.bpm.value = String(song.bpm);
  ui.bars.value = String(song.bars);
}

async function togglePlay(): Promise<void> {
  if (player.playing) player.stop();
  else await player.play();
  ui.play.textContent = player.playing ? "■ Stop" : "▶ Play";
}
ui.play.addEventListener("click", () => void togglePlay());

ui.bpm.addEventListener("change", () => {
  const v = Number(ui.bpm.value);
  song.bpm = Number.isFinite(v) ? Math.max(40, Math.min(240, Math.round(v))) : song.bpm;
  syncTransportInputs();
  scheduleBuild();
});
ui.bars.addEventListener("change", () => {
  const v = Number(ui.bars.value);
  song.bars = Number.isFinite(v) ? Math.max(1, Math.min(16, Math.round(v))) : song.bars;
  syncTransportInputs();
  refreshRoll();
  scheduleBuild();
});
ui.volume.addEventListener("input", () => {
  player.volume = Number(ui.volume.value);
});

ui.reset.addEventListener("click", () => {
  song = defaultSong();
  selectedId = song.tracks.at(-1)?.id ?? "";
  syncTransportInputs();
  renderTrackList();
  refreshRoll();
  scheduleBuild(0);
});

document.addEventListener("keydown", (e) => {
  const tag = (e.target as HTMLElement).tagName;
  if (e.code === "Space" && tag !== "INPUT" && tag !== "SELECT" && tag !== "TEXTAREA") {
    e.preventDefault();
    void togglePlay();
  }
});

// ---- Export --------------------------------------------------------

function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

ui.exportWav.addEventListener("click", () => {
  if (!lastAudio) return;
  const wav = encodeWav(lastAudio.left, lastAudio.right, lastAudio.sampleRate);
  download(new Blob([wav], { type: "audio/wav" }), "song.wav");
});
ui.copyCode.addEventListener("click", async () => {
  await navigator.clipboard.writeText(currentCode);
  setStatus("Copied the shader to the clipboard");
});
ui.downloadCode.addEventListener("click", () => {
  download(new Blob([currentCode], { type: "text/plain" }), "song.glsl");
});

// ---- Playhead display --------------------------------------------------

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

// ---- Bootstrap ------------------------------------------------------------

syncTransportInputs();
renderTrackList();
refreshRoll();
void build();
requestAnimationFrame(tick);
