import { describe, expect, test } from "vite-plus/test";
import { encodeWav } from "./wav.ts";

describe("encodeWav", () => {
  test("writes the RIFF/WAVE header and samples", () => {
    const left = new Float32Array([0, 1, -1]);
    const right = new Float32Array([0.5, -0.5, 2]);
    const buf = encodeWav(left, right, 48000);
    const view = new DataView(buf);
    const ascii = (o: number) => String.fromCharCode(...new Uint8Array(buf, o, 4));

    expect(buf.byteLength).toBe(44 + 3 * 4);
    expect(ascii(0)).toBe("RIFF");
    expect(ascii(8)).toBe("WAVE");
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(48000);
    expect(view.getInt16(44 + 4, true)).toBe(0x7fff);
    expect(view.getInt16(44 + 8, true)).toBe(-0x8000);
    // out-of-range values are clipped
    expect(view.getInt16(44 + 10, true)).toBe(0x7fff);
  });
});
