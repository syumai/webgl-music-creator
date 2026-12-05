// Song data model and the default demo song

export const STEPS_PER_BAR = 16;

export const MELODIC_INSTRUMENTS = [
  "sine",
  "triangle",
  "square",
  "saw",
  "pluck",
  "pad",
  "bass",
] as const;
export const DRUM_INSTRUMENTS = ["kick", "snare", "hat", "clap"] as const;

export type MelodicInstrument = (typeof MELODIC_INSTRUMENTS)[number];
export type DrumInstrument = (typeof DRUM_INSTRUMENTS)[number];
export type Instrument = MelodicInstrument | DrumInstrument;

export interface Note {
  /** Start step (in 16th notes) */
  start: number;
  /** Length in steps */
  length: number;
  /** MIDI note number (unused for drums) */
  midi: number;
}

export interface Track {
  id: string;
  name: string;
  instrument: Instrument;
  /** 0..1 */
  volume: number;
  /** -1 (left) .. 1 (right) */
  pan: number;
  /** Delay feedback amount 0..0.8 */
  delay: number;
  muted: boolean;
  notes: Note[];
  /** Lowest note shown in the piano roll */
  viewBase: number;
}

export interface Song {
  bpm: number;
  bars: number;
  tracks: Track[];
}

export function isDrum(instrument: Instrument): instrument is DrumInstrument {
  return (DRUM_INSTRUMENTS as readonly string[]).includes(instrument);
}

export function totalSteps(song: Song): number {
  return song.bars * STEPS_PER_BAR;
}

export function stepDuration(bpm: number): number {
  return 60 / bpm / 4;
}

export function songDuration(song: Song): number {
  return totalSteps(song) * stepDuration(song.bpm);
}

let idCounter = 0;
export function newTrackId(): string {
  idCounter += 1;
  return `t${Date.now().toString(36)}${idCounter}`;
}

export function createTrack(instrument: Instrument, name?: string): Track {
  return {
    id: newTrackId(),
    name: name ?? instrument,
    instrument,
    volume: 0.7,
    pan: 0,
    delay: 0,
    muted: false,
    notes: [],
    viewBase: instrument === "bass" ? 36 : 60,
  };
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export function midiName(midi: number): string {
  return `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
}
export function isBlackKey(midi: number): boolean {
  return [1, 3, 6, 8, 10].includes(midi % 12);
}

function repeatPerBar(bars: number, steps: number[]): Note[] {
  const notes: Note[] = [];
  for (let b = 0; b < bars; b++) {
    for (const s of steps) notes.push({ start: b * STEPS_PER_BAR + s, length: 1, midi: 60 });
  }
  return notes;
}

function fromTuples(tuples: [number, number, number][]): Note[] {
  return tuples.map(([start, length, midi]) => ({ start, length, midi }));
}

/** Default song: a 4-bar Am - F - C - G loop */
export function defaultSong(): Song {
  const bars = 4;
  const kick = {
    ...createTrack("kick", "Kick"),
    volume: 0.9,
    notes: repeatPerBar(bars, [0, 4, 8, 12]),
  };
  const snare = {
    ...createTrack("snare", "Snare"),
    volume: 0.55,
    pan: 0.1,
    notes: repeatPerBar(bars, [4, 12]),
  };
  const hat = {
    ...createTrack("hat", "Hat"),
    volume: 0.45,
    pan: -0.3,
    notes: repeatPerBar(bars, [2, 6, 10, 14]),
  };

  const bassRoots = [45, 41, 48, 43];
  const bassPattern: [number, number][] = [
    [0, 2],
    [3, 1],
    [6, 2],
    [8, 2],
    [11, 1],
    [14, 2],
  ];
  const bass = {
    ...createTrack("bass", "Bass"),
    volume: 0.65,
    viewBase: 36,
    notes: bassRoots.flatMap((root, bar) =>
      bassPattern.map(([s, len]) => ({ start: bar * STEPS_PER_BAR + s, length: len, midi: root })),
    ),
  };

  const chords = [
    [57, 60, 64],
    [57, 60, 65],
    [55, 60, 64],
    [55, 59, 62],
  ];
  const pad = {
    ...createTrack("pad", "Chords"),
    volume: 0.35,
    viewBase: 48,
    notes: chords.flatMap((c, bar) =>
      c.map((midi) => ({ start: bar * STEPS_PER_BAR, length: STEPS_PER_BAR, midi })),
    ),
  };

  const lead = {
    ...createTrack("pluck", "Lead"),
    volume: 0.5,
    pan: 0.15,
    delay: 0.4,
    viewBase: 64,
    notes: fromTuples([
      [0, 3, 76],
      [3, 3, 74],
      [6, 2, 72],
      [8, 4, 69],
      [12, 2, 72],
      [14, 2, 74],
      [16, 3, 72],
      [19, 3, 69],
      [22, 2, 65],
      [24, 6, 69],
      [30, 2, 72],
      [32, 3, 72],
      [35, 3, 76],
      [38, 2, 79],
      [40, 4, 76],
      [44, 2, 74],
      [46, 2, 72],
      [48, 3, 71],
      [51, 3, 74],
      [54, 2, 79],
      [56, 6, 74],
      [62, 2, 71],
    ]),
  };

  return { bpm: 118, bars, tracks: [kick, snare, hat, bass, pad, lead] };
}

/** Minimal validation of saved data */
export function isSong(value: unknown): value is Song {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.bpm === "number" && typeof v.bars === "number" && Array.isArray(v.tracks);
}
