import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  choosePlacement,
  createGlanceController,
  keepTrying,
  noctisWindowLaunch,
  parseHotkey,
  readGlanceConfig,
  type GlanceDesktop,
  type Monitor,
  type Rect,
} from "./index.js";

const PRIMARY: Monitor = { x: 0, y: 0, width: 2560, height: 1392, primary: true };
const SECOND: Monitor = { x: 2560, y: 252, width: 1920, height: 1032, primary: false };

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});
function home(): string {
  const path = mkdtempSync(join(tmpdir(), "noctis-glance-"));
  homes.push(path);
  return path;
}

describe("parseHotkey", () => {
  it("reads modifiers and a key, and never repeats while held", () => {
    expect(parseHotkey("Ctrl+Alt+G")).toEqual({ modifiers: 0x4003, key: 0x47 });
    expect(parseHotkey("shift + win + F9")).toEqual({ modifiers: 0x400c, key: 0x78 });
    expect(parseHotkey("Ctrl+Alt+7")).toEqual({ modifiers: 0x4003, key: 0x37 });
  });

  it("refuses a key with no modifier, two keys, or a name it does not know", () => {
    expect(parseHotkey("G")).toBeUndefined();
    expect(parseHotkey("Ctrl+G+H")).toBeUndefined();
    expect(parseHotkey("Ctrl+Banana")).toBeUndefined();
    expect(parseHotkey("")).toBeUndefined();
  });
});

describe("readGlanceConfig", () => {
  it("is off without glance.json, and defaults the hotkey and the page when on", () => {
    const empty = home();
    expect(
      readGlanceConfig({ NOCTIS_NODE_HOME: empty }, "https://core.example:8443"),
    ).toBeUndefined();

    const on = home();
    writeFileSync(join(on, "glance.json"), JSON.stringify({ enabled: true }));
    expect(readGlanceConfig({ NOCTIS_NODE_HOME: on }, "https://core.example:8443")).toEqual({
      hotkey: "Ctrl+Alt+G",
      url: "https://core.example:8443",
      placementPath: join(on, "glance-window.json"),
    });

    const custom = home();
    writeFileSync(
      join(custom, "glance.json"),
      JSON.stringify({ enabled: true, hotkey: "Ctrl+Shift+F10" }),
    );
    expect(readGlanceConfig({ NOCTIS_NODE_HOME: custom }, "https://c.example")?.hotkey).toBe(
      "Ctrl+Shift+F10",
    );

    const off = home();
    writeFileSync(join(off, "glance.json"), JSON.stringify({ enabled: false }));
    expect(readGlanceConfig({ NOCTIS_NODE_HOME: off }, "https://c.example")).toBeUndefined();
  });

  it("refuses a malformed file or hotkey rather than guessing", () => {
    const bad = home();
    writeFileSync(join(bad, "glance.json"), "{ not json");
    expect(() => readGlanceConfig({ NOCTIS_NODE_HOME: bad }, "https://c.example")).toThrow(
      "invalid glance.json",
    );
    const key = home();
    writeFileSync(join(key, "glance.json"), JSON.stringify({ enabled: true, hotkey: "G" }));
    expect(() => readGlanceConfig({ NOCTIS_NODE_HOME: key }, "https://c.example")).toThrow(
      "invalid glance.json",
    );
  });

  it("runs the music bridge only when asked, and refuses a source it does not know", () => {
    const dir = home();
    const read = (music?: string) => {
      writeFileSync(join(dir, "glance.json"), JSON.stringify({ enabled: true, music }));
      return readGlanceConfig({ NOCTIS_NODE_HOME: dir }, "https://core.example")?.music;
    };
    expect(read()).toBeUndefined();
    expect(read("lrclib")).toBe("lrclib");
    expect(() => read("else")).toThrow("invalid glance.json");
  });

  it("uses the paired core even when an old config contains a test URL", () => {
    const dir = home();
    writeFileSync(
      join(dir, "glance.json"),
      JSON.stringify({ enabled: true, url: "https://test.example" }),
    );
    expect(readGlanceConfig({ NOCTIS_NODE_HOME: dir }, "https://core.example")?.url).toBe(
      "https://core.example",
    );
  });
});

it("launches both roles with the installed binary and the existing shared profile", () => {
  const env = { LOCALAPPDATA: String.raw`C:\Local AppData` };
  const url = "https://core.example:8443";
  const profile = String.raw`C:\Local AppData\Noctis\glance-window`;
  expect(noctisWindowLaunch(url, "app", env)).toEqual({
    program: String.raw`C:\Local AppData\Noctis\noctis.exe`,
    args: [url, profile, "app"],
  });
  expect(noctisWindowLaunch(url, "glance", { ...env, NOCTIS_GLANCE_WINDOW: "test.exe" })).toEqual({
    program: "test.exe",
    args: [url, profile, "glance"],
  });
});

describe("choosePlacement", () => {
  it("opens in the middle of the second monitor the first time, landscape", () => {
    expect(choosePlacement(undefined, [PRIMARY, SECOND])).toEqual({
      rect: { x: 2560 + 280, y: 252 + 66, width: 1360, height: 900 },
      fallback: false,
    });
  });

  it("shrinks to fit a monitor smaller than the panel", () => {
    const small = { x: 0, y: 0, width: 1280, height: 680, primary: true };
    expect(choosePlacement(undefined, [small]).rect).toEqual({
      x: 0,
      y: 0,
      width: 1280,
      height: 680,
    });
  });

  it("goes back where the owner left it, kept inside that monitor", () => {
    const saved = { x: 3000, y: 300, width: 700, height: 2000 };
    expect(choosePlacement(saved, [PRIMARY, SECOND])).toEqual({
      // As tall as the monitor allows, so it moves up to fit rather than hanging off the bottom.
      rect: { x: 3000, y: 252, width: 700, height: 1032 },
      fallback: false,
    });
  });

  it("falls back to the primary monitor while the second is unplugged, and says so", () => {
    const saved = { x: 3000, y: 300, width: 600, height: 900 };
    expect(choosePlacement(saved, [PRIMARY])).toEqual({
      rect: { x: 600, y: 246, width: 1360, height: 900 },
      fallback: true,
    });
  });
});

function fakeDesktop(monitors: Monitor[] = [PRIMARY, SECOND]) {
  const state = {
    monitors,
    window: undefined as { visible: boolean; rect: Rect } | undefined,
    foreground: "game",
    launches: 0,
    handle: "glance",
    calls: [] as string[],
  };
  const desktop: GlanceDesktop = {
    monitors: () => state.monitors,
    foreground: () => state.foreground,
    setForeground: (handle) => {
      state.calls.push(`focus ${String(handle)}`);
      state.foreground = String(handle);
    },
    find: () => (state.window === undefined ? undefined : state.handle),
    launch: (rect) => {
      state.launches += 1;
      // The worst case: the new window takes the focus.
      state.window = { visible: true, rect };
      state.foreground = "glance";
    },
    isVisible: () => state.window?.visible ?? false,
    rect: () => state.window?.rect,
    show: (_handle, rect) => {
      state.calls.push("show");
      if (state.window) state.window = { visible: true, rect };
    },
    hide: () => {
      state.calls.push("hide");
      if (state.window) state.window.visible = false;
    },
  };
  return { state, desktop };
}

describe("createGlanceController", () => {
  it("shows the panel for repeated claps without toggling it off", async () => {
    const { state, desktop } = fakeDesktop();
    const glance = createGlanceController(desktop, join(home(), "glance-window.json"), {
      pollMs: 1,
    });

    await Promise.all([glance.prepare(), glance.ensureShown(), glance.ensureShown()]);
    expect(state.launches).toBe(1);
    expect(state.window?.visible).toBe(true);
    expect(state.calls.filter((call) => call === "show")).toHaveLength(1);
  });

  it.each([undefined, false, true])(
    "puts glance on the second monitor on clap with prior visibility %s",
    async (visible) => {
      const { state, desktop } = fakeDesktop();
      const path = join(home(), "glance-window.json");
      const saved = { x: 200, y: 100, width: 1360, height: 900 };
      writeFileSync(path, JSON.stringify(saved));
      if (visible !== undefined) state.window = { rect: saved, visible };
      const glance = createGlanceController(desktop, path, { pollMs: 1 });

      await glance.ensureShown();
      expect(state.window).toEqual({
        visible: true,
        rect: { x: 2840, y: 318, width: 1360, height: 900 },
      });
      await glance.toggle();
      await glance.toggle();
      expect(state.window).toEqual({ visible: true, rect: saved });
    },
  );

  it("opens hidden at start, then toggles without ever taking the focus", async () => {
    const { state, desktop } = fakeDesktop();
    const dir = home();
    const glance = createGlanceController(desktop, join(dir, "glance-window.json"), {
      pollMs: 1,
    });

    await glance.prepare();
    expect(state.launches).toBe(1);
    expect(state.window?.visible).toBe(false);

    state.foreground = "game";
    for (let press = 0; press < 6; press += 1) {
      await glance.toggle();
      expect(state.window?.visible).toBe(press % 2 === 0);
      expect(state.foreground).toBe("game");
    }
    expect(state.launches).toBe(1);
  });

  it("gives the focus back when it has to start the window again mid-game", async () => {
    const { state, desktop } = fakeDesktop();
    const glance = createGlanceController(desktop, join(home(), "glance-window.json"), {
      pollMs: 1,
    });

    await glance.toggle();
    expect(state.launches).toBe(1);
    expect(state.window?.visible).toBe(true);
    expect(state.foreground).toBe("game");
  });

  it("takes the focus back even when the window is activated a moment after it appears", async () => {
    const { state, desktop } = fakeDesktop();
    let polls = 0;
    desktop.launch = (rect) => {
      state.launches += 1;
      state.window = { visible: false, rect };
    };
    // It steals the focus on the third look, after the window was already found.
    desktop.foreground = () => {
      polls += 1;
      if (polls === 3) state.foreground = "glance";
      return state.foreground;
    };
    const glance = createGlanceController(desktop, join(home(), "glance-window.json"), {
      pollMs: 1,
    });

    await glance.prepare();
    expect(state.foreground).toBe("game");
    expect(state.calls).toContain("focus game");
  });

  it("remembers where the owner moved it, and does not forget it while a monitor is unplugged", async () => {
    const { state, desktop } = fakeDesktop();
    const path = join(home(), "glance-window.json");
    const glance = createGlanceController(desktop, path, { pollMs: 1 });

    await glance.prepare();
    await glance.toggle();
    const moved = { x: 2700, y: 400, width: 640, height: 800 };
    state.window!.rect = moved;
    await glance.toggle();
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(moved);

    // Unplugged: it shows on the primary monitor without overwriting the saved place.
    state.monitors = [PRIMARY];
    await glance.toggle();
    expect(state.window?.rect.x).toBe(600);
    await glance.toggle();
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(moved);

    // Plugged back in: it returns to the second monitor.
    state.monitors = [PRIMARY, SECOND];
    await glance.toggle();
    expect(state.window?.rect).toEqual(moved);
  });

  it("keeps a move made before the panel's own Hide button hid it", async () => {
    const { state, desktop } = fakeDesktop();
    const glance = createGlanceController(desktop, join(home(), "glance-window.json"), {
      pollMs: 1,
    });

    await glance.prepare();
    await glance.toggle();
    const moved = { x: 2700, y: 400, width: 640, height: 800 };
    state.window = { visible: false, rect: moved };
    await glance.toggle();
    expect(state.window).toEqual({ visible: true, rect: moved });
  });

  it("does not take a restarted window's first position for the owner's", async () => {
    const { state, desktop } = fakeDesktop();
    const path = join(home(), "glance-window.json");
    const glance = createGlanceController(desktop, path, { pollMs: 1 });

    await glance.prepare();
    await glance.toggle();
    const shown = state.window!.rect;
    state.handle = "restarted";
    state.window = { visible: false, rect: { x: 0, y: 0, width: 1360, height: 900 } };
    await glance.toggle();
    expect(state.window).toEqual({ visible: true, rect: shown });
    expect(() => readFileSync(path, "utf8")).toThrow();
  });

  it("does not save a place Windows chose while the monitors changed under a shown panel", async () => {
    const { state, desktop } = fakeDesktop();
    const path = join(home(), "glance-window.json");
    const glance = createGlanceController(desktop, path, { pollMs: 1 });

    await glance.prepare();
    await glance.toggle();
    state.monitors = [PRIMARY];
    state.window!.rect = { x: 100, y: 100, width: 560, height: 1032 };
    await glance.toggle();
    expect(() => readFileSync(path, "utf8")).toThrow();
  });
});

describe("keepTrying", () => {
  it("gets the hotkey once the old node lets go of it, and releases it when stopped", async () => {
    let owned = true;
    const said: string[] = [];
    const stop = keepTrying(() => (owned ? undefined : () => said.push("released")), {
      everyMs: 1,
      onWait: () => said.push("waiting"),
      onDone: () => said.push("ready"),
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(said).toEqual(["waiting"]);
    owned = false;
    await expect.poll(() => said).toEqual(["waiting", "ready"]);
    stop();
    expect(said).toEqual(["waiting", "ready", "released"]);
  });
});
