import { describe, expect, it } from "vitest";

import { LocalTuyaClient, type TuyaLink } from "./tuya-local.js";

/** A bulb's datapoints as the real Sitting Light / Main Light report them. */
const v2Dps = {
  "20": true,
  "21": "white",
  "22": 1000,
  "23": 500,
  "24": "012503e803e8",
};
const v1Dps = {
  "1": false,
  "2": "colour",
  "3": 255,
  "4": 102,
  "5": "c1ffbd007440ff",
};

function link(dps: Record<string, unknown>) {
  const writes: Record<string, unknown>[] = [];
  const value: TuyaLink = {
    read: () => Promise.resolve(dps),
    write: (change) => {
      writes.push(change);
      return Promise.resolve();
    },
  };
  return { value, writes };
}

describe("LocalTuyaClient state", () => {
  it("reads a v2 white bulb", async () => {
    const state = await new LocalTuyaClient(link(v2Dps).value).state(true);
    expect(state).toMatchObject({
      online: true,
      on: true,
      mode: "white",
      brightness: 100,
      colorTempK: 4500,
      hue: 293,
      saturation: 100,
      controls: ["on", "brightness", "whiteMode", "colorTempK", "colour"],
    });
  });

  it("reads a v1 colour bulb, with the colour's brightness", async () => {
    const state = await new LocalTuyaClient(link(v1Dps).value).state();
    expect(state).toMatchObject({
      online: true,
      on: false,
      mode: "colour",
      hue: 116,
      saturation: 25,
      brightness: 100,
      colorTempK: 4100,
    });
    expect(state.controls).toBeUndefined();
  });

  it("refuses a reply with no known datapoints", async () => {
    await expect(new LocalTuyaClient(link({ "99": 1 }).value).state()).rejects.toThrow(
      "Tuya light layout unknown",
    );
  });
});

describe("LocalTuyaClient set", () => {
  it("switches a v2 bulb to white at a temperature in one write", async () => {
    const { value, writes } = link(v2Dps);
    await new LocalTuyaClient(value).set({
      light: "x",
      on: true,
      mode: "white",
      colorTempK: 6500,
    });
    expect(writes).toEqual([{ "20": true, "21": "white", "23": 1000 }]);
  });

  it("switches to a colour and writes it in the bulb's own format", async () => {
    const v2 = link(v2Dps);
    await new LocalTuyaClient(v2.value).set({ light: "x", hue: 270, saturation: 100 });
    expect(v2.writes).toEqual([{ "21": "colour", "24": "010e" + "03e8" + "03e8" }]);

    const v1 = link(v1Dps);
    await new LocalTuyaClient(v1.value).set({ light: "x", hue: 120, saturation: 100 });
    // 14 chars: rrggbb + hhhh + ss + vv. Brightness stays at the bulb's current 255.
    expect(v1.writes).toEqual([{ "2": "colour", "5": "00ff00" + "0078" + "ff" + "ff" }]);
  });

  it("changes only brightness in white mode, on the bulb's own scale", async () => {
    const { value, writes } = link(v2Dps);
    await new LocalTuyaClient(value).set({ light: "x", brightness: 50 });
    expect(writes).toEqual([{ "22": 500 }]);
  });

  it("changes brightness in colour mode through the colour datapoint", async () => {
    const { value, writes } = link(v1Dps);
    await new LocalTuyaClient(value).set({ light: "x", brightness: 100 });
    expect(writes).toEqual([{ "5": "c1ffbd" + "0074" + "40" + "ff" }]);
  });
});
