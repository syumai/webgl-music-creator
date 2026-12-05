// Song file format (`*.song.json`), shared by the web app, the CLI, and the MCP server.

import { z } from "zod";

export const FORMAT_ID = "webgl-music-creator.song";
export const FORMAT_VERSION = 1;
export const SCHEMA_URL = "https://syumai.github.io/webgl-music-creator/schema/song.v1.json";
export const FILE_EXTENSION = ".song.json";

export const STEPS_PER_BAR = 16;
export const MIN_BPM = 40;
export const MAX_BPM = 240;
export const MAX_BARS = 16;
export const MAX_TRACKS = 16;
export const MAX_NOTES_PER_TRACK = 1024;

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
export const INSTRUMENTS = [...MELODIC_INSTRUMENTS, ...DRUM_INSTRUMENTS] as const;

export type MelodicInstrument = (typeof MELODIC_INSTRUMENTS)[number];
export type DrumInstrument = (typeof DRUM_INSTRUMENTS)[number];
export type Instrument = (typeof INSTRUMENTS)[number];

// ---- Schema -----------------------------------------------------------

export const NoteSchema = z
  .object({
    start: z
      .int()
      .min(0)
      .describe("Start position in steps (1 step = a 16th note, 16 steps per bar)"),
    length: z.int().min(1).describe("Length in steps"),
    midi: z
      .int()
      .min(0)
      .max(127)
      .default(60)
      .describe("MIDI note number (60 = C4). Ignored by drum instruments"),
  })
  .describe("A note");

export const TrackSchema = z
  .object({
    name: z.string().max(64).default(""),
    instrument: z
      .enum(INSTRUMENTS)
      .describe(
        "Melodic: sine, triangle, square, saw, pluck, pad, bass. Drums: kick, snare, hat, clap",
      ),
    volume: z.number().min(0).max(1).default(0.7),
    pan: z.number().min(-1).max(1).default(0).describe("-1 = left, 1 = right"),
    delay: z
      .number()
      .min(0)
      .max(0.8)
      .default(0)
      .describe("Delay feedback amount (delay time is 3 steps)"),
    muted: z.boolean().default(false),
    notes: z.array(NoteSchema).max(MAX_NOTES_PER_TRACK).default([]),
  })
  .describe("A track playing one instrument");

export const SongFileSchema = z
  .object({
    $schema: z.string().optional(),
    format: z.literal(FORMAT_ID),
    version: z.literal(FORMAT_VERSION),
    title: z.string().max(128).default("Untitled"),
    bpm: z.int().min(MIN_BPM).max(MAX_BPM),
    bars: z.int().min(1).max(MAX_BARS).describe("Loop length in bars (16 steps each)"),
    tracks: z.array(TrackSchema).max(MAX_TRACKS),
  })
  .describe("WebGL Music Creator song file");

export type NoteData = z.output<typeof NoteSchema>;
export type TrackData = z.output<typeof TrackSchema>;
export type SongFile = z.output<typeof SongFileSchema>;
/** Song content without the file envelope (`$schema`, `format`, `version`) */
export type SongData = Omit<SongFile, "$schema" | "format" | "version">;

/** JSON Schema for `*.song.json` */
export function songJsonSchema(): Record<string, unknown> {
  return {
    $id: SCHEMA_URL,
    title: "WebGL Music Creator song",
    ...z.toJSONSchema(SongFileSchema, { io: "input" }),
  };
}

// ---- Parse / serialize -------------------------------------------------

export class SongFormatError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`Invalid song file:\n${issues.map((i) => `  - ${i}`).join("\n")}`);
    this.name = "SongFormatError";
    this.issues = issues;
  }
}

function formatIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    return `${path}: ${issue.message}`;
  });
}

/** Validate a parsed JSON value as a song file. Throws SongFormatError */
export function parseSong(value: unknown): SongData {
  const result = SongFileSchema.safeParse(value);
  if (!result.success) throw new SongFormatError(formatIssues(result.error));
  const { $schema: _schema, format: _format, version: _version, ...data } = result.data;
  return data;
}

/** Validate song content (without the file envelope). Throws SongFormatError */
export function parseSongData(value: unknown): SongData {
  if (typeof value !== "object" || value === null)
    throw new SongFormatError(["(root): expected an object"]);
  return parseSong({ ...value, format: FORMAT_ID, version: FORMAT_VERSION });
}

export function parseSongText(text: string): SongData {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    throw new SongFormatError([
      `(root): invalid JSON (${e instanceof Error ? e.message : String(e)})`,
    ]);
  }
  return parseSong(value);
}

export function toSongFile(data: SongData): SongFile {
  return {
    $schema: SCHEMA_URL,
    format: FORMAT_ID,
    version: FORMAT_VERSION,
    title: data.title,
    bpm: data.bpm,
    bars: data.bars,
    tracks: data.tracks.map((t) => ({
      name: t.name,
      instrument: t.instrument,
      volume: t.volume,
      pan: t.pan,
      delay: t.delay,
      muted: t.muted,
      notes: [...t.notes]
        .sort((a, b) => a.start - b.start || a.midi - b.midi)
        .map((n) => ({ start: n.start, length: n.length, midi: n.midi })),
    })),
  };
}

/** Serialize to pretty JSON, keeping each note on a single line */
export function serializeSong(data: SongData): string {
  const json = JSON.stringify(toSongFile(data), null, 2);
  return `${json.replace(
    /\{\n\s+"start": (\d+),\n\s+"length": (\d+),\n\s+"midi": (\d+)\n\s+\}/g,
    '{ "start": $1, "length": $2, "midi": $3 }',
  )}\n`;
}

/** Non-fatal problems worth reporting (the song still plays) */
export function songWarnings(data: SongData): string[] {
  const warnings: string[] = [];
  const steps = totalSteps(data);
  data.tracks.forEach((t, i) => {
    const outside = t.notes.filter((n) => n.start >= steps).length;
    if (outside > 0) {
      warnings.push(
        `tracks.${i} (${t.name || t.instrument}): ${outside} note(s) start after the song end (step ${steps}) and are ignored`,
      );
    }
  });
  return warnings;
}

// ---- Helpers ----------------------------------------------------------

export function isDrum(instrument: Instrument): instrument is DrumInstrument {
  return (DRUM_INSTRUMENTS as readonly string[]).includes(instrument);
}

export function totalSteps(song: Pick<SongData, "bars">): number {
  return song.bars * STEPS_PER_BAR;
}

export function stepDuration(bpm: number): number {
  return 60 / bpm / 4;
}

export function songDuration(song: Pick<SongData, "bars" | "bpm">): number {
  return totalSteps(song) * stepDuration(song.bpm);
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export function midiName(midi: number): string {
  return `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
}
export function isBlackKey(midi: number): boolean {
  return [1, 3, 6, 8, 10].includes(midi % 12);
}

export function createTrackData(instrument: Instrument, name?: string): TrackData {
  return {
    name: name ?? instrument,
    instrument,
    volume: 0.7,
    pan: 0,
    delay: 0,
    muted: false,
    notes: [],
  };
}

export function emptySong(title = "Untitled"): SongData {
  return { title, bpm: 120, bars: 4, tracks: [] };
}

function repeatPerBar(bars: number, steps: number[]): NoteData[] {
  const notes: NoteData[] = [];
  for (let b = 0; b < bars; b++) {
    for (const s of steps) notes.push({ start: b * STEPS_PER_BAR + s, length: 1, midi: 60 });
  }
  return notes;
}

/** Demo song: a 4-bar Am - F - C - G loop */
export function demoSong(): SongData {
  const bars = 4;
  const bassRoots = [45, 41, 48, 43];
  const bassPattern: [number, number][] = [
    [0, 2],
    [3, 1],
    [6, 2],
    [8, 2],
    [11, 1],
    [14, 2],
  ];
  const chords = [
    [57, 60, 64],
    [57, 60, 65],
    [55, 60, 64],
    [55, 59, 62],
  ];
  const lead: [number, number, number][] = [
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
  ];

  return {
    title: "Demo",
    bpm: 118,
    bars,
    tracks: [
      { ...createTrackData("kick", "Kick"), volume: 0.9, notes: repeatPerBar(bars, [0, 4, 8, 12]) },
      {
        ...createTrackData("snare", "Snare"),
        volume: 0.55,
        pan: 0.1,
        notes: repeatPerBar(bars, [4, 12]),
      },
      {
        ...createTrackData("hat", "Hat"),
        volume: 0.45,
        pan: -0.3,
        notes: repeatPerBar(bars, [2, 6, 10, 14]),
      },
      {
        ...createTrackData("bass", "Bass"),
        volume: 0.65,
        notes: bassRoots.flatMap((root, bar) =>
          bassPattern.map(([s, length]) => ({
            start: bar * STEPS_PER_BAR + s,
            length,
            midi: root,
          })),
        ),
      },
      {
        ...createTrackData("pad", "Chords"),
        volume: 0.35,
        notes: chords.flatMap((c, bar) =>
          c.map((midi) => ({ start: bar * STEPS_PER_BAR, length: STEPS_PER_BAR, midi })),
        ),
      },
      {
        ...createTrackData("pluck", "Lead"),
        volume: 0.5,
        pan: 0.15,
        delay: 0.4,
        notes: lead.map(([start, length, midi]) => ({ start, length, midi })),
      },
    ],
  };
}
