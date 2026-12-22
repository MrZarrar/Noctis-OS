import { describe, expect, it } from "vitest";

import { focusLine, hear, palette, parseMusic, quietLight, resync, wordsOf } from "./music.js";

const line = (start: number, end: number, text = "One") => ({
  start,
  end,
  words: [{ text, start, end }],
});

describe("messages from the bridge", () => {
  it("drops remote artwork, broken levels and anything it does not know", () => {
    const uri = "spotify:track:1234567890123456789012";
    expect(
      parseMusic(JSON.stringify({ type: "cover", uri, src: "https://bad.example" })),
    ).toBeUndefined();
    expect(parseMusic('{"type":"levels","low":1,"mid":2,"high":1,"beat":0}')).toBeUndefined();
    expect(parseMusic('{"type":"run"}')).toBeUndefined();
    expect(parseMusic("not json")).toBeUndefined();
    expect(parseMusic('{"type":"levels","low":1,"mid":0,"high":1,"beat":0}')?.type).toBe("levels");
  });
});

describe("focusLine", () => {
  const lines = [line(5_000, 7_000), line(6_500, 9_000), line(9_600, 11_000), line(30_000, 32_000)];

  it("follows the song, a duet's second voice and a seek backwards", () => {
    expect(focusLine(lines, 5_500)).toBe(0);
    expect(focusLine(lines, 6_600)).toBe(1);
    expect(focusLine(lines, 5_500)).toBe(0);
  });
  it("holds a line across a short breath and clears for an interlude", () => {
    expect(focusLine(lines, 9_300)).toBe(1);
    expect(focusLine(lines, 20_000)).toBeUndefined();
    expect(focusLine(lines, 60_000)).toBeUndefined();
  });
  it("brings the next line up, unlit, shortly before it is sung", () => {
    expect(focusLine(lines, 1_000)).toBeUndefined();
    expect(focusLine(lines, 3_500)).toBe(0);
    expect(focusLine(lines, 28_500)).toBe(3);
  });
});

describe("wordsOf", () => {
  it("joins syllables into words so a word never breaks across rows", () => {
    const words = wordsOf({
      start: 0,
      end: 3,
      words: [
        { text: "Mu", start: 0, end: 1 },
        { text: "sic ", start: 1, end: 2 },
        { text: "here", start: 2, end: 3 },
      ],
    });
    expect(words.map((word) => word.map((part) => part.text))).toEqual([["Mu", "sic"], ["here"]]);
  });
  it("shares a line's time between its words when only the line is timed", () => {
    const words = wordsOf(line(1_000, 2_000, "oh my darling"));
    expect(words.map(([part]) => part!.text)).toEqual(["oh", "my", "darling"]);
    expect(words[0]![0]!.start).toBe(1_000);
    expect(words[2]![0]!.end).toBeCloseTo(2_000);
    expect(words[1]![0]!.start).toBeGreaterThan(1_000);
  });
  it("does not crawl through a short line that is held on screen for a long time", () => {
    expect(wordsOf(line(0, 10_000, "oh my"))[1]![0]!.end).toBeLessThan(2_000);
  });
});

it("takes the palette from the cover, and gives a grey one a cool light", () => {
  const [red] = palette(new Uint8ClampedArray([234, 12, 23, 255, 0, 0, 0, 255]));
  expect(red[0]).toBeGreaterThan(red[1] * 2);
  const [grey] = palette(new Uint8ClampedArray([120, 120, 120, 255]));
  expect(grey[2]).toBeGreaterThan(grey[0]);
});

it("glides over small clock differences and jumps on a seek", () => {
  const clock = { playing: true, position: 1_000, at: 0 };
  expect(resync(clock, true, 2_040, 1_000).position).toBeCloseTo(2_008);
  expect(resync(clock, true, 60_000, 1_000).position).toBe(60_000);
  expect(resync(clock, false, 2_040, 1_000)).toEqual({
    playing: false,
    position: 2_040,
    at: 1_000,
  });
});

describe("hear", () => {
  const play = (
    light: ReturnType<typeof quietLight>,
    from: number,
    seconds: number,
    level: number,
    beat = 0,
  ): number => {
    let now = from;
    for (; now < from + seconds * 1_000; now += 33) {
      light.sample = { low: level, mid: level, high: level, beat, at: now };
      hear(light, now, 0.033);
    }
    return now;
  };

  it("rises with the sound and settles back to nothing when it stops", () => {
    const light = quietLight();
    const now = play(light, 0, 3, 0.8);
    expect(light.low).toBeGreaterThan(0.7);
    expect(light.presence).toBeGreaterThan(0.8);
    for (let at = now; at < now + 12_000; at += 33) hear(light, at, 0.033);
    expect(Math.max(light.low, light.mid, light.high, light.presence, ...light.kicks)).toBeLessThan(
      0.01,
    );
  });
  it("starts one pulse for each kick", () => {
    const light = quietLight();
    light.sample = { low: 1, mid: 0, high: 0, beat: 1, at: 0 };
    hear(light, 0, 0.033);
    light.sample = { low: 1, mid: 0, high: 0, beat: 0.72, at: 33 };
    hear(light, 33, 0.033);
    expect(light.kicks.filter((life) => life > 0)).toHaveLength(1);
    light.sample = { low: 1, mid: 0, high: 0, beat: 1, at: 400 };
    hear(light, 400, 0.033);
    expect(light.kicks.filter((life) => life > 0)).toHaveLength(2);
  });
  it("sends a wave when a quiet stretch breaks, and not during a steady song", () => {
    const steady = quietLight();
    let now = play(steady, 0, 20, 0.8);
    expect(steady.drop).toBe(0);
    now = play(steady, now, 10, 0.25);
    expect(steady.drop).toBe(0);
    play(steady, now, 0.6, 0.95);
    expect(steady.drop).toBeGreaterThan(0.5);
  });
  it("makes room for lyrics only while a song with lyrics plays", () => {
    const light = quietLight();
    light.lyrics = true;
    play(light, 0, 6, 0.5);
    expect(light.lift).toBeLessThan(0.01);
    light.playing = true;
    play(light, 6_000, 6, 0.5);
    expect(light.lift).toBeGreaterThan(0.98);
  });
});
