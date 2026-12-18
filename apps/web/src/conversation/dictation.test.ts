import { expect, it } from "vitest";

import { encodeWav } from "./dictation.js";

it("encodes mono float samples as a 16 kHz 16-bit PCM WAV", () => {
  const wav = new DataView(encodeWav(new Float32Array([0, 1, -1, 2])));
  const text = (at: number) =>
    String.fromCharCode(...[0, 1, 2, 3].map((i) => wav.getUint8(at + i)));
  expect(text(0)).toBe("RIFF");
  expect(text(8)).toBe("WAVE");
  expect(wav.getUint16(22, true)).toBe(1); // mono
  expect(wav.getUint32(24, true)).toBe(16_000);
  expect(wav.getUint16(34, true)).toBe(16);
  expect(wav.getUint32(40, true)).toBe(8); // four samples, two bytes each
  expect([0, 1, 2, 3].map((i) => wav.getInt16(44 + i * 2, true))).toEqual([
    0, 32767, -32767, 32767,
  ]);
});
