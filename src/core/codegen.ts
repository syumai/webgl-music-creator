// Generates a GLSL sound shader from a Song.
// The output uses the same `vec2 mainSound(int samp, float time)` signature as
// Shadertoy's Sound tab, and reproduces the whole song on its own.

import { type Instrument, type SongData, type TrackData, isDrum, totalSteps } from "./song.ts";

interface Envelope {
  a: number;
  d: number;
  s: number;
  r: number;
}

/** Envelope of each melodic instrument (seconds) */
const ENVELOPES: Record<string, Envelope> = {
  sine: { a: 0.005, d: 0.2, s: 0.7, r: 0.1 },
  triangle: { a: 0.005, d: 0.2, s: 0.7, r: 0.1 },
  square: { a: 0.005, d: 0.1, s: 0.6, r: 0.08 },
  saw: { a: 0.005, d: 0.15, s: 0.6, r: 0.1 },
  pluck: { a: 0.002, d: 0.3, s: 0.0, r: 0.15 },
  pad: { a: 0.25, d: 0.5, s: 0.8, r: 0.4 },
  bass: { a: 0.004, d: 0.15, s: 0.7, r: 0.05 },
};

/** Maximum length of a drum hit (seconds) */
const DRUM_TAIL = 1.0;

/** GLSL function per instrument. Only instruments in use are emitted */
const INSTRUMENT_GLSL: Record<Instrument, string> = {
  sine: `float inst_sine(float f, float t) {
  return sin(TAU * f * t);
}`,
  triangle: `float inst_triangle(float f, float t) {
  return 4.0 * abs(fract(f * t - 0.25) - 0.5) - 1.0;
}`,
  square: `float inst_square(float f, float t) {
  // Band-limited square wave (sum of odd harmonics)
  float s = 0.0;
  for (int k = 0; k < 24; k++) {
    float n = float(2 * k + 1);
    if (f * n > 18000.0) break;
    s += sin(TAU * f * n * t) / n;
  }
  return s * 0.8;
}`,
  saw: `float inst_saw(float f, float t) {
  // Band-limited sawtooth (additive harmonics)
  float s = 0.0;
  for (int k = 1; k <= 32; k++) {
    float n = float(k);
    if (f * n > 18000.0) break;
    s += sin(TAU * f * n * t) / n;
  }
  return s * 0.6;
}`,
  pluck: `float inst_pluck(float f, float t) {
  // Plucked string: higher harmonics decay faster
  float s = 0.0;
  for (int k = 1; k <= 24; k++) {
    float n = float(k);
    if (f * n > 18000.0) break;
    s += sin(TAU * f * n * t) / n * exp(-t * (2.0 + n * 1.5));
  }
  return s * 0.9;
}`,
  pad: `float inst_pad(float f, float t) {
  // Three detuned soft sawtooths
  float s = 0.0;
  for (int k = 1; k <= 10; k++) {
    float n = float(k);
    float a = 1.0 / pow(n, 1.4);
    s += a * (sin(TAU * f * 0.996 * n * t + n) + sin(TAU * f * n * t) + sin(TAU * f * 1.004 * n * t + 2.0 * n));
  }
  return s * 0.25;
}`,
  bass: `float inst_bass(float f, float t) {
  float s = sin(TAU * f * t) + 0.5 * sin(TAU * f * 0.5 * t);
  for (int k = 2; k <= 6; k++) {
    float n = float(k);
    s += 0.3 * sin(TAU * f * n * t) / n * exp(-t * 6.0);
  }
  return s * 0.6;
}`,
  kick: `float inst_kick(float t) {
  // Sine with a fast pitch drop
  float ph = 45.0 * t + 3.5 * (1.0 - exp(-t * 35.0));
  return sin(TAU * ph) * exp(-t * 6.0) * smoothstep(0.0, 0.002, t);
}`,
  snare: `float inst_snare(float t) {
  return noise(t) * 0.6 * exp(-t * 18.0) + sin(TAU * 185.0 * t) * exp(-t * 25.0) * 0.5;
}`,
  hat: `float inst_hat(float t) {
  // Noise high-passed by a simple difference
  return (noise(t) - noise(t - 1.0 / 48000.0)) * 0.45 * exp(-t * 50.0);
}`,
  clap: `float inst_clap(float t) {
  float burst = exp(-mod(t, 0.011) * 300.0) * step(t, 0.033);
  return noise(t) * (exp(-t * 20.0) * 0.5 + burst * 0.5);
}`,
};

const COMMON_GLSL = `float mtof(float m) {
  return 440.0 * exp2((m - 69.0) / 12.0);
}

float noise(float t) {
  uint n = uint(int(floor(t * 48000.0)));
  n = (n << 13u) ^ n;
  n = n * (n * n * 15731u + 789221u) + 1376312589u;
  return float(n & 0x7fffffffu) / 1073741823.5 - 1.0;
}

float adsr(float t, float gate, float a, float d, float s, float r) {
  if (t < 0.0) return 0.0;
  float tg = min(t, gate);
  float v = tg < a ? tg / a : s + (1.0 - s) * exp(-(tg - a) / d);
  if (t > gate) v *= exp(-(t - gate) / r);
  return v;
}

vec2 pan(float x, float p) {
  float a = (p + 1.0) * PI * 0.25;
  return x * vec2(cos(a), sin(a)) * 1.41421356;
}`;

/** Convert to a GLSL float literal (always includes a decimal point) */
export function glslFloat(n: number): string {
  if (!Number.isFinite(n)) return "0.0";
  if (Number.isInteger(n)) return `${n}.0`;
  const s = n.toFixed(6).replace(/0+$/, "");
  return s.endsWith(".") ? `${s}0` : s;
}

function sanitizeComment(s: string): string {
  return s.replace(/[^\w\- ]/g, "_");
}

function activeTracks(song: SongData): TrackData[] {
  const steps = totalSteps(song);
  return song.tracks
    .map((t) => ({ ...t, notes: t.notes.filter((n) => n.start >= 0 && n.start < steps) }))
    .filter((t) => !t.muted && t.notes.length > 0 && t.volume > 0);
}

function trackFunction(track: TrackData, index: number): string {
  const notes = [...track.notes].sort((a, b) => a.start - b.start);
  const n = notes.length;
  const arr = notes
    .map(
      (note) =>
        `vec3(${glslFloat(note.start)}, ${glslFloat(note.length)}, ${glslFloat(note.midi)})`,
    )
    .join(",\n  ");
  const name = `track${index}`;
  const header = `// Track ${index}: ${sanitizeComment(track.name)} (${track.instrument})\n// vec3(start step, length in steps, MIDI note)\nconst vec3 NOTES${index}[${n}] = vec3[${n}](\n  ${arr}\n);`;

  let body: string;
  if (isDrum(track.instrument)) {
    body = `    if (t > ${glslFloat(DRUM_TAIL)}) continue;
    s += inst_${track.instrument}(t);`;
  } else {
    const e = ENVELOPES[track.instrument];
    const tail = glslFloat(e.r * 6);
    body = `    float gate = n.y * STEP;
    if (t > gate + ${tail}) continue;
    s += inst_${track.instrument}(mtof(n.z), t) * adsr(t, gate, ${glslFloat(e.a)}, ${glslFloat(e.d)}, ${glslFloat(e.s)}, ${glslFloat(e.r)});`;
  }

  return `${header}

vec2 ${name}(float time) {
  float s = 0.0;
  for (int i = 0; i < ${n}; i++) {
    vec3 n = NOTES${index}[i];
    // Wrap with mod so tails crossing the loop boundary still sound
    float t = mod(time - n.x * STEP, SONG_LEN);
${body}
  }
  return pan(s, ${glslFloat(track.pan)}) * ${glslFloat(track.volume)};
}`;
}

/** Generate GLSL sound shader source from a Song */
export function generateShader(song: SongData): string {
  const tracks = activeTracks(song);
  const instruments = [...new Set(tracks.map((t) => t.instrument))];

  const mix = tracks
    .map((t, i) => {
      const lines = [`  o += track${i}(time);`];
      if (t.delay > 0) {
        const fb = glslFloat(t.delay);
        lines.push(
          `  o += track${i}(time - DELAY_TIME) * ${fb} * vec2(1.0, 0.45);`,
          `  o += track${i}(time - DELAY_TIME * 2.0) * ${fb} * ${fb} * vec2(0.45, 1.0);`,
        );
      }
      return lines.join("\n");
    })
    .join("\n");

  return `// ============================================================
//  "${sanitizeComment(song.title)}" - generated by WebGL Music Creator
//  BPM ${song.bpm} / ${song.bars} bars / ${tracks.length} tracks
//  Paste it into Shadertoy's Sound tab as-is to play it.
// ============================================================

#define PI 3.14159265359
#define TAU 6.28318530718
#define BPM ${glslFloat(song.bpm)}
#define STEP (60.0 / BPM / 4.0)
#define SONG_STEPS ${glslFloat(totalSteps(song))}
#define SONG_LEN (STEP * SONG_STEPS)
#define DELAY_TIME (STEP * 3.0)

${COMMON_GLSL}

${instruments.map((i) => INSTRUMENT_GLSL[i]).join("\n\n")}

${tracks.map((t, i) => trackFunction(t, i)).join("\n\n")}

vec2 mainSound(int samp, float time) {
  time = mod(time, SONG_LEN);
  vec2 o = vec2(0.0);
${mix}
  // Soft clip
  return tanh(o * 0.6);
}
`;
}
