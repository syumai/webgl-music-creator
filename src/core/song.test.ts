import { readFileSync } from "node:fs";
import { describe, expect, test } from "vite-plus/test";
import {
  FORMAT_ID,
  SongFormatError,
  demoSong,
  parseSong,
  parseSongText,
  serializeSong,
  songJsonSchema,
  songWarnings,
} from "./song.ts";

describe("song file format", () => {
  test("round-trips through serializeSong / parseSongText", () => {
    const song = demoSong();
    const text = serializeSong(song);
    expect(parseSongText(text)).toEqual(song);
  });

  test("writes each note on a single line", () => {
    const text = serializeSong(demoSong());
    expect(text).toContain('{ "start": 0, "length": 1, "midi": 60 }');
    expect(text).toContain(`"format": "${FORMAT_ID}"`);
  });

  test("fills defaults for optional fields", () => {
    const song = parseSong({
      format: FORMAT_ID,
      version: 1,
      bpm: 100,
      bars: 2,
      tracks: [{ instrument: "kick", notes: [{ start: 0, length: 1 }] }],
    });
    expect(song.title).toBe("Untitled");
    expect(song.tracks[0]).toMatchObject({ volume: 0.7, pan: 0, delay: 0, muted: false });
    expect(song.tracks[0].notes[0].midi).toBe(60);
  });

  test("reports readable issues for invalid data", () => {
    try {
      parseSong({
        format: FORMAT_ID,
        version: 1,
        bpm: 1000,
        bars: 2,
        tracks: [{ instrument: "kazoo" }],
      });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(SongFormatError);
      const issues = (e as SongFormatError).issues.join("\n");
      expect(issues).toContain("bpm");
      expect(issues).toContain("tracks.0.instrument");
    }
  });

  test("rejects invalid JSON and wrong format id", () => {
    expect(() => parseSongText("{")).toThrow(SongFormatError);
    expect(() => parseSong({ format: "other", version: 1, bpm: 120, bars: 1, tracks: [] })).toThrow(
      SongFormatError,
    );
  });

  test("warns about notes after the song end", () => {
    const song = demoSong();
    song.bars = 2;
    expect(songWarnings(song).length).toBeGreaterThan(0);
    expect(songWarnings(demoSong())).toEqual([]);
  });

  test("the published JSON Schema is up to date (run `vp run schema` to regenerate)", () => {
    const published: unknown = JSON.parse(
      readFileSync(new URL("../../public/schema/song.v1.json", import.meta.url), "utf8"),
    );
    expect(published).toEqual(songJsonSchema());
  });
});
