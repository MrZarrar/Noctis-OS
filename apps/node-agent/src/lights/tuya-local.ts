import {
  LightChangeSchema,
  type LightChange,
  type LightControl,
  type LightState,
} from "@noctis/contracts";
import TuyAPI from "tuyapi";

import { fromPercent, percent } from "./tuya.js";

/**
 * A Tuya bulb driven over the home network (no Tuya cloud). Bulbs come in two
 * datapoint layouts: the old one (1..5, 8-bit values, colour as rrggbb+hhhhssvv)
 * and the v2 one (20..24, 10-bit values, colour as hhhhssssvvvv).
 */
export interface TuyaLink {
  read(): Promise<Record<string, unknown>>;
  write(dps: Record<string, string | number | boolean>): Promise<void>;
}

type Range = { min: number; max: number };
interface Layout {
  on: string;
  mode: string;
  bright: string;
  temp: string;
  colour: string;
  brightness: Range;
  tempMax: number;
  satMax: number;
  rgb: boolean;
}
const V2: Layout = {
  on: "20",
  mode: "21",
  bright: "22",
  temp: "23",
  colour: "24",
  brightness: { min: 10, max: 1000 },
  tempMax: 1000,
  satMax: 1000,
  rgb: false,
};
const V1: Layout = {
  on: "1",
  mode: "2",
  bright: "3",
  temp: "4",
  colour: "5",
  brightness: { min: 25, max: 255 },
  tempMax: 255,
  satMax: 255,
  rgb: true,
};
const CONTROLS: LightControl[] = ["on", "brightness", "whiteMode", "colorTempK", "colour"];

interface Colour {
  rgb: string;
  h: number;
  s: number;
  v: number;
}

function layoutOf(dps: Record<string, unknown>): Layout {
  if ("20" in dps) return V2;
  if ("1" in dps) return V1;
  throw new Error("Tuya light layout unknown");
}

function parseColour(layout: Layout, value: unknown): Colour | undefined {
  if (typeof value !== "string" || !new RegExp(`^[0-9a-f]{${layout.rgb ? 14 : 12}}$`).test(value))
    return undefined;
  const rgb = layout.rgb ? value.slice(0, 6) : "";
  const rest = value.slice(rgb.length);
  const width = layout.rgb ? 2 : 4;
  const at = (i: number, len: number) => parseInt(rest.slice(i, i + len), 16);
  return { rgb, h: at(0, 4), s: at(4, width), v: at(4 + width, width) };
}

function hsvToRgb(h: number, s: number): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round(255 * (1 - s * Math.max(0, Math.min(k, 4 - k, 1))));
  };
  return [f(5), f(3), f(1)].map((c) => c.toString(16).padStart(2, "0")).join("");
}

function encodeColour(layout: Layout, c: Colour): string {
  const hex = (n: number, width: number) => Math.round(n).toString(16).padStart(width, "0");
  const width = layout.rgb ? 2 : 4;
  return c.rgb + hex(c.h, 4) + hex(c.s, width) + hex(c.v, width);
}

export class LocalTuyaClient {
  constructor(private readonly link: TuyaLink) {}

  async state(includeControls = false): Promise<Omit<LightState, "name" | "kind">> {
    const dps = await this.link.read();
    const layout = layoutOf(dps);
    const state: Omit<LightState, "name" | "kind"> = { online: true };
    const on = dps[layout.on];
    const mode = dps[layout.mode];
    if (typeof on === "boolean") state.on = on;
    if (mode === "white" || mode === "colour") state.mode = mode;
    if (includeControls) state.controls = [...CONTROLS];
    const bright = dps[layout.bright];
    if (typeof bright === "number") state.brightness = percent(bright, layout.brightness);
    const temp = dps[layout.temp];
    if (typeof temp === "number") {
      state.colorTempK = Math.round(2500 + Math.max(0, Math.min(1, temp / layout.tempMax)) * 4000);
    }
    const colour = parseColour(layout, dps[layout.colour]);
    if (colour) {
      state.hue = Math.min(360, colour.h);
      state.saturation = percent(colour.s, { min: 0, max: layout.satMax }, 0);
      if (mode === "colour") state.brightness = percent(colour.v, layout.brightness);
    }
    return state;
  }

  async set(input: LightChange): Promise<void> {
    const change = LightChangeSchema.parse(input);
    const needsState =
      (change.brightness !== undefined &&
        change.colorTempK === undefined &&
        change.hue === undefined) ||
      (change.hue !== undefined && change.brightness === undefined);
    const reading = await this.link.read();
    const layout = layoutOf(reading);
    const current = needsState ? reading : {};
    const dps: Record<string, string | number | boolean> = {};
    if (change.on !== undefined) dps[layout.on] = change.on;
    const colourMode =
      change.hue !== undefined ||
      (change.mode === undefined &&
        change.colorTempK === undefined &&
        current[layout.mode] === "colour");
    if (change.mode === "white" || change.colorTempK !== undefined) dps[layout.mode] = "white";
    if (change.colorTempK !== undefined) {
      dps[layout.temp] = Math.round(((change.colorTempK - 2500) / 4000) * layout.tempMax);
    }
    if (colourMode) {
      const existing = parseColour(layout, current[layout.colour]);
      const h = change.hue ?? existing?.h;
      const s =
        change.saturation === undefined
          ? existing?.s
          : fromPercent(change.saturation, { min: 0, max: layout.satMax }, 0);
      const v =
        change.brightness === undefined
          ? existing?.v
          : fromPercent(change.brightness, layout.brightness);
      if (h === undefined || s === undefined || v === undefined)
        throw new Error("Tuya response invalid");
      const rgb = change.hue === undefined ? (existing?.rgb ?? "") : hsvToRgb(h, s / layout.satMax);
      if (change.hue !== undefined) dps[layout.mode] = "colour";
      dps[layout.colour] = encodeColour(layout, { rgb: layout.rgb ? rgb : "", h, s, v });
    } else if (change.brightness !== undefined) {
      dps[layout.bright] = fromPercent(change.brightness, layout.brightness);
    }
    await this.link.write(dps);
  }
}

const TIMEOUT_MS = 5_000;
function within<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Tuya light unreachable")), TIMEOUT_MS);
    timer.unref();
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/**
 * One short connection per operation, because the bulb accepts a single local client at a time and
 * the node should not hold it. A script that does a read and a write in a row passes `keepOpen`
 * to share one connection and must call `close()` when done.
 */
export function tuyapiLink(options: {
  host: string;
  id: string;
  version: string;
  key: () => Promise<string>;
  keepOpen?: boolean;
}): TuyaLink & { close(): void } {
  let shared: TuyAPI | undefined;
  const run = async <T>(use: (device: TuyAPI) => Promise<T>): Promise<T> => {
    // The key reader throws fixed messages only; everything after it can echo the key.
    const key = shared ? "" : await options.key();
    let device = shared;
    try {
      if (!device) {
        device = new TuyAPI({
          id: options.id,
          ip: options.host,
          key,
          version: options.version,
          issueGetOnConnect: false,
        });
        device.on("error", () => undefined);
        await within(device.connect());
        if (options.keepOpen) shared = device;
      }
      return await within(use(device));
    } catch {
      shared = undefined;
      device?.disconnect();
      throw new Error("Tuya light unreachable");
    } finally {
      if (!options.keepOpen) device?.disconnect();
    }
  };
  return {
    read: () =>
      run(async (device) => {
        const result = await device.get({ schema: true });
        if (typeof result !== "object") throw new Error("Tuya response invalid");
        return result.dps;
      }),
    write: (dps) =>
      run(async (device) => {
        await device.set({ multiple: true, data: dps });
      }),
    close: () => {
      shared?.disconnect();
      shared = undefined;
    },
  };
}
