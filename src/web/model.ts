// Editor-side song model: SongData plus UI-only fields (track ids, piano roll scroll).

import {
  type Instrument,
  type SongData,
  type TrackData,
  createTrackData,
  isDrum,
} from "../core/song.ts";

export interface EditorTrack extends TrackData {
  id: string;
  /** Lowest note shown in the piano roll */
  viewBase: number;
}

export interface EditorSong extends Omit<SongData, "tracks"> {
  tracks: EditorTrack[];
}

let idCounter = 0;
function newId(): string {
  idCounter += 1;
  return `t${Date.now().toString(36)}${idCounter}`;
}

/** Pick a piano roll range that shows the track's notes */
export function defaultViewBase(track: TrackData): number {
  if (isDrum(track.instrument)) return 60;
  if (track.notes.length === 0) return track.instrument === "bass" ? 36 : 60;
  const lowest = Math.min(...track.notes.map((n) => n.midi));
  return Math.max(12, Math.min(96, Math.floor(lowest / 12) * 12));
}

/**
 * Convert SongData into the editor model. When `previous` is given, tracks at the
 * same index keep their id and piano roll range, so remote updates do not reset the UI.
 */
export function toEditorSong(data: SongData, previous?: EditorSong): EditorSong {
  return {
    ...data,
    tracks: data.tracks.map((t, i) => {
      const prev = previous?.tracks[i];
      const keep = prev && isDrum(prev.instrument) === isDrum(t.instrument);
      return {
        ...t,
        notes: t.notes.map((n) => ({ ...n })),
        id: prev?.id ?? newId(),
        viewBase: keep ? prev.viewBase : defaultViewBase(t),
      };
    }),
  };
}

export function toSongData(song: EditorSong): SongData {
  return {
    title: song.title,
    bpm: song.bpm,
    bars: song.bars,
    tracks: song.tracks.map(({ id: _id, viewBase: _viewBase, ...t }) => ({
      ...t,
      notes: t.notes.map((n) => ({ ...n })),
    })),
  };
}

export function newEditorTrack(instrument: Instrument, name: string): EditorTrack {
  const track = createTrackData(instrument, name);
  return { ...track, id: newId(), viewBase: defaultViewBase(track) };
}
