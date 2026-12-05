import { describe, expect, test } from "vite-plus/test";
import {
  EditError,
  addNotes,
  addTrack,
  describeSong,
  removeNotes,
  removeTrack,
  resolveTrack,
  updateTrack,
} from "./edit.ts";
import { emptySong } from "./song.ts";

describe("edit operations", () => {
  test("adds tracks with unique names and resolves them by index or name", () => {
    const song = emptySong();
    expect(addTrack(song, "saw")).toBe(0);
    expect(addTrack(song, "saw")).toBe(1);
    expect(song.tracks.map((t) => t.name)).toEqual(["saw", "saw 2"]);
    expect(resolveTrack(song, "SAW 2")).toBe(1);
    expect(resolveTrack(song, 0)).toBe(0);
    expect(() => resolveTrack(song, 5)).toThrow(EditError);
    expect(() => resolveTrack(song, "nope")).toThrow(EditError);
  });

  test("addNotes replaces notes at the same position instead of duplicating", () => {
    const song = emptySong();
    addTrack(song, "pluck", { name: "Lead" });
    addNotes(song, "Lead", [
      { start: 4, length: 1, midi: 60 },
      { start: 0, length: 2, midi: 64 },
    ]);
    addNotes(song, "Lead", [{ start: 4, length: 3, midi: 60 }]);
    expect(song.tracks[0].notes).toEqual([
      { start: 0, length: 2, midi: 64 },
      { start: 4, length: 3, midi: 60 },
    ]);
  });

  test("drum notes are matched by start only", () => {
    const song = emptySong();
    addTrack(song, "kick");
    addNotes(song, 0, [{ start: 0, length: 1, midi: 36 }]);
    addNotes(song, 0, [{ start: 0, length: 1, midi: 40 }]);
    expect(song.tracks[0].notes).toEqual([{ start: 0, length: 1, midi: 60 }]);
  });

  test("removeNotes filters by range and pitch", () => {
    const song = emptySong();
    addTrack(song, "sine");
    addNotes(song, 0, [
      { start: 0, length: 1, midi: 60 },
      { start: 4, length: 1, midi: 62 },
      { start: 8, length: 1, midi: 60 },
    ]);
    expect(removeNotes(song, 0, { fromStep: 4, midi: 60 })).toBe(1);
    expect(song.tracks[0].notes.map((n) => n.start)).toEqual([0, 4]);
    expect(removeNotes(song, 0)).toBe(2);
  });

  test("updateTrack / removeTrack / describeSong", () => {
    const song = emptySong("Test");
    addTrack(song, "bass", { name: "Bass" });
    updateTrack(song, "Bass", { volume: 0.3, muted: true, pan: undefined });
    expect(song.tracks[0]).toMatchObject({ volume: 0.3, muted: true, pan: 0 });
    expect(describeSong(song)).toContain("[0] Bass (bass) 0 notes");
    expect(removeTrack(song, 0).name).toBe("Bass");
    expect(song.tracks).toEqual([]);
  });
});
