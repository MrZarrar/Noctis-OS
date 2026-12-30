import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join, win32 as winPath } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import type { AgentLogger } from "../agent.js";
import { credentialPath } from "../credential.js";
import { inInteractiveSession } from "../screen/view.js";

/**
 * The glance panel's window on this PC: one see-through window
 * (`crates/noctis-window`) showing `?screen=Glance`, shown and hidden by a global hotkey without taking the focus
 * from whatever is in front (a game, usually). Off unless `glance.json` beside
 * `node.json` says `{ "enabled": true }`; `hotkey` changes the key (Ctrl+Alt+G)
 * and `music` runs the local bridge that lets the panel follow Spotify (`scripts/glance-music`).
 * Where the owner leaves the window is kept in `glance-window.json`.
 */

export type Rect = { x: number; y: number; width: number; height: number };
export type Monitor = Rect & { primary: boolean };

const MOD = { alt: 0x1, ctrl: 0x2, control: 0x2, shift: 0x4, win: 0x8 } as const;
/** Holding the keys (or a controller button mapped to them) must not toggle over and over. */
const MOD_NOREPEAT = 0x4000;
const NAMED_KEYS: Readonly<Record<string, number>> = {
  space: 0x20,
  enter: 0x0d,
  tab: 0x09,
  pause: 0x13,
  home: 0x24,
  end: 0x23,
  pageup: 0x21,
  pagedown: 0x22,
  insert: 0x2d,
  delete: 0x2e,
  up: 0x26,
  down: 0x28,
  left: 0x25,
  right: 0x27,
};

/** "Ctrl+Alt+G" as RegisterHotKey's modifiers and virtual key, or undefined if it is not one. */
export function parseHotkey(text: string): { modifiers: number; key: number } | undefined {
  let modifiers = 0;
  let key: number | undefined;
  const parts = text
    .split("+")
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part !== "");
  for (const part of parts) {
    if (Object.hasOwn(MOD, part)) {
      modifiers |= MOD[part as keyof typeof MOD];
      continue;
    }
    if (key !== undefined) return undefined;
    if (/^[a-z0-9]$/.test(part)) key = part.toUpperCase().charCodeAt(0);
    else if (/^f([1-9]|1[0-9]|2[0-4])$/.test(part)) key = 0x6f + Number(part.slice(1));
    else if (Object.hasOwn(NAMED_KEYS, part)) key = NAMED_KEYS[part];
    else return undefined;
  }
  if (key === undefined || modifiers === 0) return undefined;
  return { modifiers: modifiers | MOD_NOREPEAT, key };
}

const DEFAULT_HOTKEY = "Ctrl+Alt+G";
const ConfigSchema = z
  .object({
    enabled: z.boolean(),
    hotkey: z
      .string()
      .refine((value) => parseHotkey(value) !== undefined)
      .optional(),
    /** Where lyrics come from: Spicy Lyrics' own store, or LRCLIB as well when that has none. */
    music: z.enum(["spicy", "lrclib"]).optional(),
    // Accept older configs while both windows always use the paired core.
    url: z.unknown().optional(),
  })
  .strict();

export interface GlanceConfig {
  hotkey: string;
  music?: "spicy" | "lrclib" | undefined;
  url: string;
  placementPath: string;
}

/** Undefined when the panel is off; throws on a file it cannot trust. */
export function readGlanceConfig(
  env: NodeJS.ProcessEnv,
  coreUrl: string,
): GlanceConfig | undefined {
  const home = dirname(credentialPath(env));
  let raw: string;
  try {
    raw = readFileSync(join(home, "glance.json"), "utf8");
  } catch {
    return undefined;
  }
  let config: z.infer<typeof ConfigSchema>;
  try {
    config = ConfigSchema.parse(JSON.parse(raw));
  } catch {
    throw new Error("invalid glance.json");
  }
  if (!config.enabled) return undefined;
  return {
    hotkey: config.hotkey ?? DEFAULT_HOTKEY,
    music: config.music,
    url: coreUrl,
    placementPath: join(home, "glance-window.json"),
  };
}

/** Landscape and close to square, centred: a panel to look at, not a sidebar. Shrinks to fit a small monitor. */
const DEFAULT_SIZE = { width: 1360, height: 900 };

function overlap(rect: Rect, area: Rect): number {
  const width = Math.min(rect.x + rect.width, area.x + area.width) - Math.max(rect.x, area.x);
  const height = Math.min(rect.y + rect.height, area.y + area.height) - Math.max(rect.y, area.y);
  return width > 0 && height > 0 ? width * height : 0;
}

function clamp(rect: Rect, area: Rect): Rect {
  const width = Math.min(rect.width, area.width);
  const height = Math.min(rect.height, area.height);
  return {
    x: Math.min(Math.max(rect.x, area.x), area.x + area.width - width),
    y: Math.min(Math.max(rect.y, area.y), area.y + area.height - height),
    width,
    height,
  };
}

/**
 * Where the window goes: the saved place, pulled fully onto the monitor it was
 * on; or, the first time or while that monitor is unplugged, the middle of the
 * second monitor (the primary one when there is no other). `fallback` says
 * the saved place exists but cannot be used right now, so it must not be
 * overwritten by this temporary one.
 */
export function choosePlacement(
  saved: Rect | undefined,
  monitors: readonly Monitor[],
): { rect: Rect; fallback: boolean } {
  if (saved !== undefined) {
    let home: Monitor | undefined;
    let best = 0;
    for (const monitor of monitors) {
      const shared = overlap(saved, monitor);
      if (shared > best) {
        best = shared;
        home = monitor;
      }
    }
    if (home !== undefined) return { rect: clamp(saved, home), fallback: false };
  }
  const area = monitors.find((monitor) => !monitor.primary) ??
    monitors.find((monitor) => monitor.primary) ??
    monitors[0] ?? { x: 0, y: 0, width: 1280, height: 800, primary: true };
  const width = Math.min(DEFAULT_SIZE.width, area.width);
  const height = Math.min(DEFAULT_SIZE.height, area.height);
  return {
    rect: {
      x: area.x + Math.round((area.width - width) / 2),
      y: area.y + Math.round((area.height - height) / 2),
      width,
      height,
    },
    fallback: saved !== undefined,
  };
}

/** What the controller needs from Windows; a fake in tests, `win32GlanceDesktop` for real. */
export interface GlanceDesktop {
  monitors(): Monitor[];
  foreground(): unknown;
  setForeground(handle: unknown): void;
  /** The glance window, shown or hidden, if one is open. */
  find(): unknown;
  /** Starts a new glance window, hidden. */
  launch(rect: Rect): void;
  isVisible(handle: unknown): boolean;
  rect(handle: unknown): Rect | undefined;
  /** Places and shows the window without activating it. */
  show(handle: unknown, rect: Rect): void;
  hide(handle: unknown): void;
}

const RectSchema = z.object({
  x: z.int(),
  y: z.int(),
  width: z.int().positive(),
  height: z.int().positive(),
});

/** How many looks in a row the focus must stay where it was before a launch counts as settled. */
const STEADY_LOOKS = 5;

const same = (one: Rect, other: Rect): boolean =>
  one.x === other.x &&
  one.y === other.y &&
  one.width === other.width &&
  one.height === other.height;

export function createGlanceController(
  desktop: GlanceDesktop,
  placementPath: string,
  options: { pollMs?: number; waitMs?: number; settleMs?: number } = {},
) {
  const pollMs = options.pollMs ?? 100;
  const waitMs = options.waitMs ?? 20_000;
  const settleMs = options.settleMs ?? 4_000;
  /** Where the window was last put, and on which monitors, to tell the owner's moves from Windows'. */
  let applied: { handle: unknown; rect: Rect; monitors: string } | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  const saved = (): Rect | undefined => {
    try {
      return RectSchema.parse(JSON.parse(readFileSync(placementPath, "utf8")));
    } catch {
      return undefined;
    }
  };

  const opened = async (): Promise<unknown> => {
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      const handle = desktop.find();
      if (handle !== undefined) return handle;
      await sleep(pollMs);
    }
    return undefined;
  };

  /**
   * Starts the window, then makes sure the focus is where it was. The window
   * never asks for it, but the browser engine inside may as it loads, so the
   * focus is watched until it has stayed put for a few looks in a row.
   */
  const launch = async (rect: Rect): Promise<unknown> => {
    const before = desktop.foreground();
    desktop.launch(rect);
    const handle = await opened();
    if (handle === undefined || before === undefined) return handle;
    const deadline = Date.now() + settleMs;
    let steady = 0;
    while (steady < STEADY_LOOKS && Date.now() < deadline) {
      if (desktop.foreground() !== handle) {
        steady += 1;
      } else {
        steady = 0;
        desktop.setForeground(before);
      }
      await sleep(pollMs);
    }
    return handle;
  };

  const show = (handle: unknown, monitors: Monitor[], rect: Rect): void => {
    desktop.show(handle, rect);
    applied = { handle, rect, monitors: JSON.stringify(monitors) };
  };

  /** Keeps a place the owner chose by dragging; ignores one Windows forced when a monitor went. */
  const remember = (handle: unknown): void => {
    const rect = desktop.rect(handle);
    // A window opened since then sits where it started, which nobody chose.
    if (rect === undefined || applied === undefined || applied.handle !== handle) return;
    if (JSON.stringify(desktop.monitors()) !== applied.monitors || same(rect, applied.rect)) return;
    writeFileSync(placementPath, JSON.stringify(rect));
  };

  const changeVisibility = async (toggle: boolean): Promise<"shown" | "hidden" | "missing"> => {
    const handle = desktop.find();
    const monitors = desktop.monitors();
    const secondary = toggle ? [] : monitors.filter((monitor) => !monitor.primary);
    const screens = secondary.length > 0 ? secondary : monitors;
    if (handle !== undefined && desktop.isVisible(handle)) {
      if (toggle) {
        remember(handle);
        desktop.hide(handle);
        return "hidden";
      }
      const current = desktop.rect(handle);
      if (current !== undefined && same(current, choosePlacement(current, screens).rect)) {
        return "shown";
      }
    }
    // Its own Hide button leaves without passing here, so a move before that is kept now.
    if (handle !== undefined) remember(handle);
    const { rect } = choosePlacement(saved(), screens);
    const target = handle ?? (await launch(rect));
    if (target === undefined) return "missing";
    show(target, monitors, rect);
    return "shown";
  };

  const enqueue = <T>(action: () => Promise<T>): Promise<T> => {
    const next = queue.then(action);
    queue = next.catch(() => undefined);
    return next;
  };

  return {
    /** Opens the window hidden ahead of time, so a toggle mid-game never waits for it to load. */
    prepare: () =>
      enqueue(async () => {
        if (desktop.find() !== undefined) return;
        const handle = await launch(choosePlacement(saved(), desktop.monitors()).rect);
        if (handle !== undefined) desktop.hide(handle);
      }),
    /** One press at a time, so a burst of presses cannot interleave a launch. */
    toggle: () => enqueue(() => changeVisibility(true)),
    ensureShown: () => enqueue(() => changeVisibility(false)),
  };
}

/* ---- Windows ---- */

type Fn = (...args: unknown[]) => unknown;
type Library = { func(signature: string): Fn };
type Koffi = {
  load(path: string): Library;
  proto(signature: string): unknown;
};

const SWP_NOSIZE = 0x1;
const SWP_NOMOVE = 0x2;
const SWP_NOACTIVATE = 0x10;
const SWP_SHOWWINDOW = 0x40;
const HWND_TOPMOST = -1;
const SW_HIDE = 0;
const VK_MENU = 0x12;
const KEYEVENTF_KEYUP = 0x2;
const SW_SHOWNOACTIVATE = 4;
const WM_HOTKEY = 0x312;
const PM_REMOVE = 1;
/** Both set by `crates/noctis-window/src/host.rs`. */
const WINDOW_CLASS = "NoctisGlance";
const TITLE = "Noctis glance";

let bound: { koffi: Koffi; user: Library } | undefined;
function user32(): { koffi: Koffi; user: Library } {
  if (bound === undefined) {
    const koffi = createRequire(import.meta.url)("koffi") as Koffi;
    const user = koffi.load("user32.dll");
    // Physical pixels everywhere, as `computer/win32.ts` does; fails harmlessly if already set.
    user.func("int SetProcessDpiAwarenessContext(intptr_t)")(-4);
    koffi.proto("int __stdcall NoctisGlanceMonitorProc(intptr_t, intptr_t, void *, intptr_t)");
    bound = { koffi, user };
  }
  return bound;
}

const readRect = (buffer: Buffer, at: number): Rect => {
  const left = buffer.readInt32LE(at);
  const top = buffer.readInt32LE(at + 4);
  return {
    x: left,
    y: top,
    width: buffer.readInt32LE(at + 8) - left,
    height: buffer.readInt32LE(at + 12) - top,
  };
};

/** Handles are plain numbers (`intptr_t`), so the same window compares equal across calls. */
function win32GlanceDesktop(program: string, args: string[]): GlanceDesktop {
  const { koffi, user } = user32();
  const find = user.func("intptr_t FindWindowW(str16, str16)");
  const visible = user.func("int IsWindowVisible(intptr_t)");
  const iconic = user.func("int IsIconic(intptr_t)");
  const showWindow = user.func("int ShowWindow(intptr_t, int)");
  const position = user.func("int SetWindowPos(intptr_t, intptr_t, int, int, int, int, uint32_t)");
  const windowRect = user.func("int GetWindowRect(intptr_t, void *)");
  const foreground = user.func("intptr_t GetForegroundWindow()");
  const setForeground = user.func("int SetForegroundWindow(intptr_t)");
  const threadOf = user.func("uint32_t GetWindowThreadProcessId(intptr_t, void *)");
  const attachInput = user.func("int AttachThreadInput(uint32_t, uint32_t, int)");
  const currentThread = koffi.load("kernel32.dll").func("uint32_t GetCurrentThreadId()");
  const key = user.func("void keybd_event(uint8_t, uint8_t, uint32_t, uintptr_t)");
  const enumMonitors = user.func(
    "int EnumDisplayMonitors(intptr_t, void *, NoctisGlanceMonitorProc *, intptr_t)",
  );
  const monitorInfo = user.func("int GetMonitorInfoW(intptr_t, void *)");

  return {
    monitors: () => {
      const found: Monitor[] = [];
      enumMonitors(
        0,
        null,
        (monitor: unknown) => {
          const info = Buffer.alloc(40);
          info.writeUInt32LE(40, 0);
          if (monitorInfo(monitor, info)) {
            found.push({ ...readRect(info, 20), primary: (info.readUInt32LE(36) & 1) === 1 });
          }
          return 1;
        },
        0,
      );
      return found;
    },
    foreground: () => {
      const handle = foreground() as number;
      return handle === 0 ? undefined : handle;
    },
    // Windows refuses SetForegroundWindow to a background process. Two standard ways round it:
    // join the input state of the thread that has the focus, and be the last to send input,
    // with an Alt tap. Only called after the panel took the focus, so the tap lands in it.
    setForeground: (handle) => {
      key(VK_MENU, 0, 0, 0);
      key(VK_MENU, 0, KEYEVENTF_KEYUP, 0);
      const front = foreground() as number;
      const theirs = front === 0 ? 0 : (threadOf(front, null) as number);
      const mine = currentThread() as number;
      const joined = theirs !== 0 && theirs !== mine && Boolean(attachInput(mine, theirs, 1));
      try {
        setForeground(handle);
      } finally {
        if (joined) attachInput(mine, theirs, 0);
      }
    },
    find: () => {
      const handle = find(WINDOW_CLASS, TITLE) as number;
      return handle === 0 ? undefined : handle;
    },
    launch: () => {
      // It opens hidden; `show` places it and reveals it without activation.
      spawn(program, args, { detached: true, stdio: "ignore" })
        .on("error", () => undefined)
        .unref();
    },
    isVisible: (handle) => Boolean(visible(handle)) && !iconic(handle),
    rect: (handle) => {
      const buffer = Buffer.alloc(16);
      return windowRect(handle, buffer) ? readRect(buffer, 0) : undefined;
    },
    show: (handle, rect) => {
      // Placed while still hidden, then shown without activation and kept above the second monitor's windows.
      position(handle, HWND_TOPMOST, rect.x, rect.y, rect.width, rect.height, SWP_NOACTIVATE);
      showWindow(handle, SW_SHOWNOACTIVATE);
      position(
        handle,
        HWND_TOPMOST,
        0,
        0,
        0,
        0,
        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
      );
    },
    hide: (handle) => {
      showWindow(handle, SW_HIDE);
    },
  };
}

/**
 * A system-wide hotkey through RegisterHotKey, with no window: WM_HOTKEY goes to
 * this thread's queue, which a short timer drains. Returns undefined if another
 * program already owns the combination.
 */
export function listenHotkey(
  hotkey: { modifiers: number; key: number },
  onPress: () => void,
): (() => void) | undefined {
  const { user } = user32();
  const register = user.func("int RegisterHotKey(intptr_t, int, uint32_t, uint32_t)");
  const unregister = user.func("int UnregisterHotKey(intptr_t, int)");
  const peek = user.func("int PeekMessageW(void *, intptr_t, uint32_t, uint32_t, uint32_t)");
  const id = 0x4e47;
  if (!register(0, id, hotkey.modifiers, hotkey.key)) return undefined;
  const message = Buffer.alloc(48);
  // ponytail: a 40 ms poll on the main thread; a message-only window on a worker if that ever shows.
  const timer = setInterval(() => {
    while (peek(message, 0, WM_HOTKEY, WM_HOTKEY, PM_REMOVE)) {
      if (Number(message.readBigUInt64LE(16)) === id) onPress();
    }
  }, 40);
  return () => {
    clearInterval(timer);
    unregister(0, id);
  };
}

/**
 * Keeps asking for something another process may be about to let go of. A node
 * restarted in one go starts while the old one is still closing and still owns
 * the hotkey, so one refusal must not turn the panel off until the next restart.
 */
export function keepTrying(
  attempt: () => (() => void) | undefined,
  options: { everyMs: number; onWait: () => void; onDone: () => void },
): () => void {
  let release = attempt();
  if (release !== undefined) {
    options.onDone();
    return release;
  }
  options.onWait();
  const timer = setInterval(() => {
    release = attempt();
    if (release === undefined) return;
    clearInterval(timer);
    options.onDone();
  }, options.everyMs);
  return () => {
    clearInterval(timer);
    release?.();
  };
}

/** The scheduled task keeps none of the node's output, so the panel writes its own few lines. */
function fileLog(path: string, log: AgentLogger): AgentLogger {
  try {
    writeFileSync(path, "");
  } catch {
    return log;
  }
  return (level, message, fields) => {
    log(level, message, fields);
    try {
      appendFileSync(
        path,
        `${JSON.stringify({ at: new Date().toISOString(), level, message, ...fields })}\n`,
      );
    } catch {
      // The node's own log still has it.
    }
  };
}

/** Keeps the music bridge running while the node does. It leaves by itself when the node goes. */
function keepMusicBridge(
  music: NonNullable<GlanceConfig["music"]>,
  coreUrl: string,
  log: AgentLogger,
): () => void {
  const script = fileURLToPath(
    new URL("../../../../scripts/glance-music/bridge.mjs", import.meta.url),
  );
  let retry: NodeJS.Timeout | undefined;
  let stopped = false;
  let bridge: ReturnType<typeof spawn>;
  const start = (): void => {
    bridge = spawn(
      process.execPath,
      [script, coreUrl, ...(music === "lrclib" ? ["--lrclib"] : [])],
      { windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"] },
    );
    bridge.on("error", () => undefined);
    bridge.on("exit", (code) => {
      if (stopped) return;
      // After a quick restart the old node's bridge may hold the port for a moment.
      log("warn", "the glance music bridge stopped; starting it again", { code });
      retry = setTimeout(start, 5_000);
    });
  };
  start();
  log("info", "glance music bridge started", { music });
  return () => {
    stopped = true;
    clearTimeout(retry);
    bridge.kill();
  };
}

export function noctisWindowLaunch(
  coreUrl: string,
  request: "app" | "app-primary" | "glance",
  env: NodeJS.ProcessEnv,
): { program: string; args: string[] } {
  const home = winPath.join(env.LOCALAPPDATA ?? homedir(), "Noctis");
  return {
    program: env.NOCTIS_GLANCE_WINDOW?.trim() || winPath.join(home, "noctis.exe"),
    args: [coreUrl, winPath.join(home, "glance-window"), request],
  };
}

export async function startGlance(
  coreUrl: string,
  nodeLog: AgentLogger,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ show: () => void; stop: () => void }> {
  const off = { show: () => undefined, stop: () => undefined };
  let log = nodeLog;
  let config: GlanceConfig | undefined;
  try {
    config = readGlanceConfig(env, coreUrl);
  } catch (error) {
    log("warn", "the glance panel is off", { error: (error as Error).message });
    return off;
  }
  if (config === undefined) return off;
  log = fileLog(join(dirname(config.placementPath), "glance.log"), nodeLog);
  if (process.platform !== "win32" || !(await inInteractiveSession())) {
    log("warn", "the glance panel needs the desktop session, so it is off");
    return off;
  }
  const { program, args } = noctisWindowLaunch(config.url, "glance", env);
  if (!existsSync(program)) {
    log("warn", "the glance panel's window is not installed, so it is off", { program });
    return off;
  }
  const desktop = win32GlanceDesktop(program, args);
  const controller = createGlanceController(desktop, config.placementPath);
  const hotkey = config.hotkey;
  const request = (toggle: boolean): void => {
    void (toggle ? controller.toggle() : controller.ensureShown()).then(
      (result) => {
        log("info", "glance panel visibility requested", { result });
      },
      (error: unknown) => {
        log("warn", "the glance panel could not change visibility", {
          error: (error as Error).message,
        });
      },
    );
  };
  void controller.prepare().then(
    () => {
      log("info", "glance window open", { found: desktop.find() !== undefined });
    },
    (error: unknown) => {
      log("warn", "the glance panel could not open its window", {
        error: (error as Error).message,
      });
    },
  );
  const stop = keepTrying(() => listenHotkey(parseHotkey(hotkey)!, () => request(true)), {
    everyMs: 2_000,
    onWait: () => {
      log("warn", "another program owns the glance hotkey; still asking for it", { hotkey });
    },
    onDone: () => {
      log("info", "glance panel ready", { hotkey });
    },
  });
  const stopMusic =
    config.music === undefined ? undefined : keepMusicBridge(config.music, config.url, log);
  return {
    show: () => request(false),
    stop: () => {
      stop();
      stopMusic?.();
    },
  };
}
