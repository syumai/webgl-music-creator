// Editing operations on SongData, used by the MCP server and the CLI.
// Each function mutates the song in place; callers validate with parseSongData before saving.

import {
  type Instrument,
  type NoteData,
  type SongData,
  type TrackData,
  createTrackData,
  isDrum,
  midiName,
  songDuration,
  totalSteps,
} from "./song.ts";

export class EditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EditError";
  }
}

/** A track reference: a 0-based index or an exact (case-insensitive) track name */
export type TrackRef = number | string;

export function resolveTrack(song: SongData, ref: TrackRef): number {
  if (typeof ref === "number") {
    if (Number.isInteger(ref) && ref >= 0 && ref < song.tracks.length) return ref;
    throw new EditError(`Track index ${ref} is out of range (0..${song.tracks.length - 1})`);
  }
  const name = ref.trim().toLowerCase();
  const index = song.tracks.findIndex((t) => t.name.toLowerCase() === name);
  if (index < 0) {
    const names = song.tracks.map((t, i) => `${i}: ${t.name}`).join(", ");
    throw new EditError(`No track named "${ref}". Tracks: ${names || "(none)"}`);
  }
  return index;
}

export interface SongSettings {
  title?: string;
  bpm?: number;
  bars?: number;
}

export function updateSettings(song: SongData, settings: SongSettings): void {
  if (settings.title !== undefined) song.title = settings.title;
  if (settings.bpm !== undefined) song.bpm = settings.bpm;
  if (settings.bars !== undefined) song.bars = settings.bars;
}

export interface TrackSettings {
  name?: string;
  instrument?: Instrument;
  volume?: number;
  pan?: number;
  delay?: number;
  muted?: boolean;
}

export function addTrack(
  song: SongData,
  instrument: Instrument,
  settings: TrackSettings = {},
): number {
  const track: TrackData = {
    ...createTrackData(instrument),
    ...stripUndefined(settings),
    instrument,
  };
  if (!settings.name) track.name = uniqueName(song, instrument);
  song.tracks.push(track);
  return song.tracks.length - 1;
}

export function updateTrack(song: SongData, ref: TrackRef, settings: TrackSettings): number {
  const index = resolveTrack(song, ref);
  Object.assign(song.tracks[index], stripUndefined(settings));
  return index;
}

export function removeTrack(song: SongData, ref: TrackRef): TrackData {
  const index = resolveTrack(song, ref);
  return song.tracks.splice(index, 1)[0];
}

/**
 * Add notes to a track. Notes identical to an existing note (same start and pitch,
 * or same start for drums) replace it instead of being duplicated.
 * Returns the number of notes added or replaced.
 */
export function addNotes(song: SongData, ref: TrackRef, notes: NoteData[]): number {
  const track = song.tracks[resolveTrack(song, ref)];
  const drum = isDrum(track.instrument);
  for (const note of notes) {
    const existing = track.notes.findIndex(
      (n) => n.start === note.start && (drum || n.midi === note.midi),
    );
    const copy = { start: note.start, length: note.length, midi: drum ? 60 : note.midi };
    if (existing >= 0) track.notes[existing] = copy;
    else track.notes.push(copy);
  }
  track.notes.sort((a, b) => a.start - b.start || a.midi - b.midi);
  return notes.length;
}

export interface NoteFilter {
  /** Remove notes starting at or after this step */
  fromStep?: number;
  /** Remove notes starting before this step */
  toStep?: number;
  /** Remove only notes with this MIDI number */
  midi?: number;
}

/** Remove notes matching the filter (all notes when the filter is empty). Returns the count removed */
export function removeNotes(song: SongData, ref: TrackRef, filter: NoteFilter = {}): number {
  const track = song.tracks[resolveTrack(song, ref)];
  const before = track.notes.length;
  track.notes = track.notes.filter(
    (n) =>
      !(
        (filter.fromStep === undefined || n.start >= filter.fromStep) &&
        (filter.toStep === undefined || n.start < filter.toStep) &&
        (filter.midi === undefined || n.midi === filter.midi)
      ),
  );
  return before - track.notes.length;
}

/** Human-readable overview of a song, used in CLI output and MCP tool results */
export function describeSong(song: SongData): string {
  const lines = [
    `Title: ${song.title}`,
    `Tempo: ${song.bpm} BPM, ${song.bars} bar(s) = ${totalSteps(song)} steps, ${songDuration(song).toFixed(2)} s loop`,
    `Tracks (${song.tracks.length}):`,
  ];
  song.tracks.forEach((t, i) => {
    const flags = [
      `vol ${t.volume}`,
      `pan ${t.pan}`,
      t.delay > 0 ? `delay ${t.delay}` : "",
      t.muted ? "MUTED" : "",
    ].filter(Boolean);
    let range = "";
    if (t.notes.length > 0 && !isDrum(t.instrument)) {
      const midis = t.notes.map((n) => n.midi);
      range = `, ${midiName(Math.min(...midis))}..${midiName(Math.max(...midis))}`;
    }
    lines.push(
      `  [${i}] ${t.name} (${t.instrument}) ${t.notes.length} notes${range}; ${flags.join(", ")}`,
    );
  });
  return lines.join("\n");
}

function uniqueName(song: SongData, base: string): string {
  const names = new Set(song.tracks.map((t) => t.name.toLowerCase()));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) {
    if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
  }
}

function stripUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}
