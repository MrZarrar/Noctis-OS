import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import {
  SAMPLE_RATE,
  createClapDetector,
  missingWindows,
  parseAudioDevices,
  placementWindows,
  startClapToOpen,
  windowLaunches,
} from "./clap.js";

vi.mock("node:child_process", { spy: true });
vi.mock("node:fs", { spy: true });
vi.mock("./screen/view.js", () => ({ inInteractiveSession: () => Promise.resolve(true) }));

/** A seeded generator, so a failing run fails the same way twice. */
function noise(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 1_073_741_824 - 1;
  };
}

/**
 * Room tone with sounds laid over it. A clap is a noise burst that dies away in
 * a few tens of milliseconds; `long` is a loud sound that does not.
 */
function audio(
  seconds: number,
  events: { at: number; peak: number; long?: boolean }[],
): Int16Array {
  const random = noise(7);
  const samples = new Int16Array(Math.round(seconds * SAMPLE_RATE));
  for (let index = 0; index < samples.length; index += 1) {
    let value = random() * 0.01;
    const time = index / SAMPLE_RATE;
    for (const event of events) {
      const since = time - event.at;
      if (since < 0) continue;
      const envelope = event.long ? (since < 0.4 ? 1 : 0) : Math.exp(-since / 0.008);
      value += random() * event.peak * envelope;
    }
    samples[index] = Math.max(-32_768, Math.min(32_767, Math.round(value * 32_767)));
  }
  return samples;
}

function doubles(samples: Int16Array, chunk = samples.length): number {
  const detector = createClapDetector({ threshold: 0.3 });
  let count = 0;
  for (let at = 0; at < samples.length; at += chunk) {
    if (detector.push(samples.subarray(at, at + chunk))) count += 1;
  }
  return count;
}

describe("the clap detector", () => {
  it.each([0, 0.005, 0.009])("ignores short clicks at frame offset %s", (offset) => {
    const samples = audio(2, []);
    for (const at of [0.5 + offset, 0.9 + offset]) {
      const start = Math.round(at * SAMPLE_RATE);
      // Even a near-clipping 2 ms click must not count as a clap.
      samples.fill(30_000, start, start + Math.round(0.002 * SAMPLE_RATE));
    }
    const heard: number[] = [];
    const detector = createClapDetector({ threshold: 0.3, onClap: (peak) => heard.push(peak) });
    let fired = false;
    for (let at = 0; at < samples.length; at += 77) {
      fired = detector.push(samples.subarray(at, at + 77)) || fired;
    }
    expect(fired).toBe(false);
    expect(heard).toEqual([]);
  });

  it("does not pair a click with a real clap", () => {
    const samples = audio(2, [{ at: 0.9, peak: 0.9 }]);
    samples.fill(30_000, SAMPLE_RATE / 2, SAMPLE_RATE / 2 + 16);
    expect(doubles(samples)).toBe(0);
  });

  it("still hears moderate claps across frame and chunk boundaries", () => {
    expect(
      doubles(
        audio(2, [
          { at: 0.509, peak: 0.6 },
          { at: 0.909, peak: 0.6 },
        ]),
        77,
      ),
    ).toBe(1);
  });

  it("fires once for two claps close together", () => {
    expect(
      doubles(
        audio(2, [
          { at: 0.5, peak: 0.9 },
          { at: 0.9, peak: 0.9 },
        ]),
      ),
    ).toBe(1);
  });

  it("fires the same however the audio is chunked", () => {
    const pair = audio(2, [
      { at: 0.5, peak: 0.9 },
      { at: 0.9, peak: 0.9 },
    ]);
    expect(doubles(pair, 77)).toBe(1);
  });

  it("ignores a single clap", () => {
    expect(doubles(audio(2, [{ at: 0.5, peak: 0.9 }]))).toBe(0);
  });

  it("ignores two claps too far apart", () => {
    expect(
      doubles(
        audio(3, [
          { at: 0.5, peak: 0.9 },
          { at: 2, peak: 0.9 },
        ]),
      ),
    ).toBe(0);
  });

  it("ignores claps too quiet to reach the threshold", () => {
    expect(
      doubles(
        audio(2, [
          { at: 0.5, peak: 0.1 },
          { at: 0.9, peak: 0.1 },
        ]),
      ),
    ).toBe(0);
  });

  it("ignores loud sounds that do not die away like a clap", () => {
    expect(
      doubles(
        audio(2, [
          { at: 0.3, peak: 0.9, long: true },
          { at: 1, peak: 0.9, long: true },
        ]),
      ),
    ).toBe(0);
  });

  it("ignores claps over loud steady sound such as music", () => {
    const random = noise(3);
    const claps = audio(3, [
      { at: 1, peak: 0.9 },
      { at: 1.4, peak: 0.9 },
    ]);
    const mixed = claps.map((clap) =>
      Math.max(-32_768, Math.min(32_767, clap + Math.round(random() * 0.5 * 32_767))),
    );
    expect(doubles(mixed)).toBe(0);
  });
});

describe("the ffmpeg device list", () => {
  it("names the audio devices only", () => {
    const listing = [
      '[in#0 @ 0000015d1e9f2f00] "AMD Privacy View camera" (video)',
      '[in#0 @ 0000015d1e9f2f00]   Alternative name "@device_sw_{860BB310}"',
      '[in#0 @ 0000015d1e9f2f00] "Microphone (G55)" (audio)',
      '[in#0 @ 0000015d1e9f2f00]   Alternative name "@device_cm_{33D9A762}"',
      "Error opening input file dummy.",
    ].join("\r\n");

    expect(parseAudioDevices(listing)).toEqual(["Microphone (G55)"]);
  });
});

it("requests the primary Noctis window and shows glance on every detected double clap", async () => {
  const program = String.raw`C:\Local AppData\Noctis\noctis.exe`;
  const stdout = new EventEmitter();
  const child = Object.assign(new EventEmitter(), { stdout, kill: vi.fn(), unref: vi.fn() });
  vi.mocked(existsSync).mockImplementation((path) => path === program);
  vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>);
  const showGlance = vi.fn();
  const url = "https://noctis.example";
  const stop = await startClapToOpen(
    url,
    vi.fn(),
    { LOCALAPPDATA: String.raw`C:\Local AppData`, NOCTIS_CLAP_MIC: "test" },
    showGlance,
  );
  try {
    const pair = audio(5, [
      { at: 0.5, peak: 0.9 },
      { at: 0.9, peak: 0.9 },
    ]);
    stdout.emit("data", Buffer.from(pair.buffer));
    stdout.emit("data", Buffer.from(pair.buffer));
    const args = [url, String.raw`C:\Local AppData\Noctis\glance-window`, "app-primary"];
    expect(spawn).toHaveBeenCalledTimes(3);
    expect(spawn).toHaveBeenNthCalledWith(2, program, args, { detached: true, stdio: "ignore" });
    expect(spawn).toHaveBeenNthCalledWith(3, program, args, { detached: true, stdio: "ignore" });
    expect(showGlance).toHaveBeenCalledTimes(2);
  } finally {
    stop();
    vi.mocked(existsSync).mockReset();
    vi.mocked(spawn).mockReset();
  }
});

describe("the Chrome fallback", () => {
  const [presence, vault] = windowLaunches("https://noctis.example", String.raw`C:\profiles`);

  it("opens only Presence on the primary monitor", () => {
    expect(presence).toMatchObject({ name: "presence", monitor: 1 });
    expect(presence?.profile).toBe(String.raw`C:\profiles\presence`);
    expect(presence?.args).toContain("--app=https://noctis.example/?screen=Presence");
    expect(presence?.args).toContain(String.raw`--user-data-dir=C:\profiles\presence`);
    expect(vault).toBeUndefined();
  });

  it("launches only the windows the placer could not find", () => {
    expect(missingWindows(["presence", "vault"], "placed presence\r\n")).toEqual(["vault"]);
    expect(missingWindows(["presence", "vault"], "placed presence\r\nplaced vault\r\n")).toEqual(
      [],
    );
  });

  it("treats a placer that printed nothing as finding nothing", () => {
    expect(missingWindows(["presence", "vault"], "")).toEqual(["presence", "vault"]);
  });

  it("uses the Chrome processes started by the first clap before rediscovering profiles", () => {
    const windows = windowLaunches("https://noctis.example", String.raw`C:\profiles`);

    expect(placementWindows(windows, new Map([["presence", 1234]]))).toEqual([
      expect.objectContaining({ name: "presence", pids: [1234] }),
    ]);
  });
});
