import { describe, expect, test } from "vite-plus/test";
import { generateShader, glslFloat } from "./codegen.ts";
import { createTrack, defaultSong, type Song } from "./song.ts";

describe("glslFloat", () => {
  test("always produces a literal with a decimal point", () => {
    expect(glslFloat(1)).toBe("1.0");
    expect(glslFloat(-2)).toBe("-2.0");
    expect(glslFloat(0.25)).toBe("0.25");
    expect(glslFloat(1 / 3)).toBe("0.333333");
    expect(glslFloat(Number.NaN)).toBe("0.0");
  });
});

describe("generateShader", () => {
  test("contains a Shadertoy-compatible mainSound", () => {
    const code = generateShader(defaultSong());
    expect(code).toContain("vec2 mainSound(int samp, float time)");
    expect(code).toContain("#define BPM 118.0");
    expect(code).not.toContain("#version");
  });

  test("emits only the functions of instruments in use", () => {
    const song: Song = {
      bpm: 120,
      bars: 1,
      tracks: [{ ...createTrack("kick"), notes: [{ start: 0, length: 1, midi: 60 }] }],
    };
    const code = generateShader(song);
    expect(code).toContain("float inst_kick(float t)");
    expect(code).not.toContain("inst_saw");
    expect(code).toContain("const vec3 NOTES0[1] = vec3[1](\n  vec3(0.0, 1.0, 60.0)\n);");
  });

  test("excludes muted, empty, and out-of-range-only tracks", () => {
    const song: Song = {
      bpm: 120,
      bars: 1,
      tracks: [
        { ...createTrack("saw"), muted: true, notes: [{ start: 0, length: 1, midi: 60 }] },
        { ...createTrack("sine"), notes: [] },
        { ...createTrack("pad"), notes: [{ start: 16, length: 1, midi: 60 }] },
      ],
    };
    const code = generateShader(song);
    expect(code).not.toContain("track0");
    expect(code).toContain("vec2 mainSound(int samp, float time)");
  });

  test("adds delay taps for tracks with delay", () => {
    const song: Song = {
      bpm: 120,
      bars: 1,
      tracks: [{ ...createTrack("pluck"), delay: 0.5, notes: [{ start: 0, length: 2, midi: 72 }] }],
    };
    expect(generateShader(song)).toContain("track0(time - DELAY_TIME) * 0.5");
  });
});
