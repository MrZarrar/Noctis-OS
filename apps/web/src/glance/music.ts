import { z } from "zod";

/**
 * What the panel does with music, apart from the DOM so it can be tested: the
 * messages it accepts from the local bridge, which lyric is being sung, the
 * colours of a cover, and how sound turns into movement.
 */

const ms = z.number().nonnegative().max(86_400_000);
const uri = z.string().regex(/^spotify:track:[a-zA-Z0-9]{22}$/);
const unit = z.number().min(0).max(1);
const wordSchema = z.object({ text: z.string().max(1024), start: ms, end: ms });
const lineSchema = z.object({ start: ms, end: ms, words: z.array(wordSchema).min(1).max(256) });
const messageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("clear") }),
  z.object({
    type: z.literal("track"),
    uri,
    title: z.string().max(512),
    artist: z.string().max(512),
    duration: ms,
  }),
  z.object({
    type: z.literal("cover"),
    uri,
    src: z
      .string()
      .max(200_000)
      .regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/),
  }),
  z.object({ type: z.literal("lyrics"), uri, lines: z.array(lineSchema).max(3000) }),
  z.object({ type: z.literal("time"), uri, playing: z.boolean(), position: ms }),
  z.object({ type: z.literal("levels"), low: unit, mid: unit, high: unit, beat: unit }),
]);

export type Word = z.infer<typeof wordSchema>;
export type Line = z.infer<typeof lineSchema>;
type Message = z.infer<typeof messageSchema>;
export type Track = Extract<Message, { type: "track" }>;

export function parseMusic(raw: string): Message | undefined {
  if (raw.length > 524_288) return undefined;
  try {
    return messageSchema.safeParse(JSON.parse(raw)).data;
  } catch {
    return undefined;
  }
}

/* ---- Lyrics ---- */

/** How long a sung line stays up, and how early the next one appears after an interlude. */
const HOLD_MS = 1_500;
const EARLY_MS = 2_000;

/** The line in the middle: the one being sung, or the next one just before it, or none in an interlude. */
export function focusLine(lines: readonly Line[], position: number): number | undefined {
  const index = lines.findLastIndex((line) => line.start <= position);
  const sung = lines[index];
  if (sung !== undefined && position < sung.end + HOLD_MS) return index;
  const next = lines[index + 1];
  if (next === undefined) return undefined;
  const gap = next.start - (sung?.end ?? 0);
  // Across a short breath the old line stays until the new one starts.
  if (sung !== undefined && gap < HOLD_MS + EARLY_MS) return index;
  return next.start - position <= EARLY_MS ? index + 1 : undefined;
}

/** A line as words, each made of its syllables. */
export function wordsOf(line: Line): Word[][] {
  const only = line.words[0]!;
  if (line.words.length === 1) {
    // Only the line is timed, so its words share the time by length, no slower than speech.
    const texts = only.text.split(/\s+/).filter(Boolean);
    const letters = texts.reduce((sum, text) => sum + text.length + 1, 0);
    const each = Math.min((only.end - only.start) / letters, 130);
    let at = only.start;
    return texts.map((text) => {
      const start = at;
      at += each * (text.length + 1);
      return [{ text, start, end: at }];
    });
  }
  const words: Word[][] = [[]];
  for (const part of line.words) {
    words.at(-1)!.push({ ...part, text: part.text.trim() });
    if (/\s$/.test(part.text)) words.push([]);
  }
  return words.filter((word) => word.length > 0);
}

/* ---- The clock ---- */

export interface Clock {
  playing: boolean;
  position: number;
  /** When `position` was true, by performance.now(). */
  at: number;
}
export const positionAt = (clock: Clock, now: number): number =>
  clock.position + (clock.playing ? now - clock.at : 0);

/** Takes Spotify's word for where the song is, but glides over jitter so lyrics never twitch. */
export function resync(clock: Clock, playing: boolean, position: number, now: number): Clock {
  const expected = positionAt(clock, now);
  const drift = position - expected;
  const smooth = playing && clock.playing && Math.abs(drift) < 250;
  return { playing, position: smooth ? expected + drift * 0.2 : position, at: now };
}

/* ---- Colour ---- */

export type Rgb = readonly [number, number, number];
export type Colours = readonly [Rgb, Rgb, Rgb];

/** The cover's strongest colour, a second one clearly different from it, and a pale tint for highlights. */
export function palette(data: Uint8ClampedArray): Colours {
  const bins = new Map<number, { score: number; rgb: Rgb }>();
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [data[i]! / 255, data[i + 1]! / 255, data[i + 2]! / 255];
    const high = Math.max(r, g, b);
    const chroma = high - Math.min(r, g, b);
    if (high < 0.1 || chroma < 0.035) continue;
    // At full brightness, because the aurora is light: a dark red cover gives red light.
    const rgb: Rgb = [r / high, g / high, b / high];
    const key = rgb.reduce((sum, value) => sum * 6 + Math.round(5 * value), 0);
    const bin = bins.get(key) ?? { score: 0, rgb };
    bin.score += chroma;
    bins.set(key, bin);
  }
  const sorted = [...bins.values()].sort((a, b) => b.score - a.score);
  const one: Rgb = sorted[0]?.rgb ?? [0.5, 0.73, 0.98];
  const two: Rgb = sorted.find(({ rgb }) => rgb.some((value, i) => Math.abs(value - one[i]!) > 0.4))
    ?.rgb ?? [one[0] * 0.6 + 0.06, one[1] * 0.6 + 0.08, one[2] * 0.6 + 0.16];
  const pale = (value: number): number => 0.34 + 0.66 * value;
  return [one, two, [pale(one[0]), pale(one[1]), pale(one[2])]];
}

/* ---- Movement ---- */

interface Sample {
  low: number;
  mid: number;
  high: number;
  /** 1 on a kick, then falling. */
  beat: number;
  at: number;
}

/** Shared by the aurora, the orbit and the lyrics, and eased once a frame by `hear`. */
export interface MusicLight {
  /** Spotify is playing a song; its colours apply and lyrics may show. */
  playing: boolean;
  lyrics: boolean;
  colours: Colours | undefined;
  sample: Sample;
  low: number;
  mid: number;
  high: number;
  /** How much the panel is moving to sound at all, from 0 to 1. */
  presence: number;
  /** How far the orbit has risen to make room for lyrics, from 0 to 1. */
  lift: number;
  /** The kicks still travelling outward, each falling from 1 to 0. */
  kicks: [number, number, number, number];
  /** The wave after a quiet stretch breaks, falling from 1 to 0. */
  drop: number;
  /** How loud it has been over seconds and over an instant, and how long it has been playing. */
  calm: number;
  sudden: number;
  heard: number;
  sinceDrop: number;
}

export const quietLight = (): MusicLight => ({
  playing: false,
  lyrics: false,
  colours: undefined,
  sample: { low: 0, mid: 0, high: 0, beat: 0, at: 0 },
  low: 0,
  mid: 0,
  high: 0,
  presence: 0,
  lift: 0,
  kicks: [0, 0, 0, 0],
  drop: 0,
  calm: 0,
  sudden: 0,
  heard: 0,
  sinceDrop: 0,
});

/** The helper reports 30 times a second, so a reading older than this means silence. */
const STALE_MS = 250;
const KICK_SECONDS = 1.3;
const DROP_SECONDS = 3;

const lastBeat = new WeakMap<MusicLight, Sample>();

/** Moves the light one frame toward what is being played. */
export function hear(light: MusicLight, now: number, delta: number): void {
  const fresh = now - light.sample.at < STALE_MS;
  const { low, mid, high } = fresh ? light.sample : { low: 0, mid: 0, high: 0 };
  const ease = (from: number, to: number, up: number, down: number): number =>
    from + (to - from) * (1 - Math.exp(-delta / (to > from ? up : down)));

  light.low = ease(light.low, low, 0.05, 0.3);
  light.mid = ease(light.mid, mid, 0.14, 0.5);
  light.high = ease(light.high, high, 0.05, 0.22);
  const loud = low * 0.55 + mid * 0.3 + high * 0.15;
  light.presence = ease(light.presence, loud > 0.04 ? 1 : 0, 0.9, 1.6);
  light.lift = ease(light.lift, light.playing && light.lyrics ? 1 : 0, 1.1, 1.1);

  light.kicks = light.kicks.map((life) => Math.max(0, life - delta / KICK_SECONDS)) as [
    number,
    number,
    number,
    number,
  ];
  const before = lastBeat.get(light);
  if (fresh && light.sample !== before) {
    if (light.sample.beat > (before?.beat ?? 0) + 0.25) {
      light.kicks[light.kicks.indexOf(Math.min(...light.kicks))] = 1;
    }
    lastBeat.set(light, light.sample);
  }

  // A drop: much louder than the last few seconds, which were quiet. Rare on purpose.
  light.drop = Math.max(0, light.drop - delta / DROP_SECONDS);
  light.heard = light.presence > 0.5 ? light.heard + delta : 0;
  light.sinceDrop += delta;
  light.sudden = ease(light.sudden, loud, 0.2, 0.2);
  light.calm = ease(light.calm, loud, 5, 2.5);
  if (light.heard > 5 && light.sinceDrop > 12 && light.sudden > light.calm + 0.28) {
    light.drop = 1;
    light.sinceDrop = 0;
  }
}
