import { createRequire } from "node:module";
import { basename } from "node:path";

/**
 * Mouse, keyboard and the window in front, straight through user32 with koffi.
 * Ported from Opensky (saadkamal/opensky@4c1b65e, MIT): app/native.js windows(),
 * app/input-guard.js windowsClick and app/headless/capture.js user32(). See
 * docs/architecture/DONOR-PORT-LEDGER.md.
 */

type Fn = (...args: unknown[]) => unknown;
type Koffi = {
  load(path: string): { func(signature: string): Fn };
};

// Windows virtual-key codes for the names a `press` line may use.
const KEYS: Record<string, number> = {
  enter: 13,
  tab: 9,
  space: 32,
  escape: 27,
  backspace: 8,
  delete: 46,
  left: 37,
  right: 39,
  down: 40,
  up: 38,
  home: 36,
  end: 35,
  pageup: 33,
  pagedown: 34,
  ctrl: 17,
  shift: 16,
  alt: 18,
  win: 91,
  "-": 189,
  "=": 187,
  ",": 188,
  ".": 190,
  "/": 191,
  "[": 219,
  "]": 221,
};
for (let i = 0; i < 26; i++) KEYS[String.fromCharCode(97 + i)] = 65 + i;
for (let i = 0; i < 10; i++) KEYS[String(i)] = 48 + i;
for (let i = 1; i <= 12; i++) KEYS[`f${i}`] = 111 + i;
const ALIASES: Record<string, string> = {
  control: "ctrl",
  return: "enter",
  esc: "escape",
  del: "delete",
  option: "alt",
  cmd: "ctrl",
  command: "ctrl",
  meta: "win",
  windows: "win",
  arrowleft: "left",
  arrowright: "right",
  arrowup: "up",
  arrowdown: "down",
  pgup: "pageup",
  pgdn: "pagedown",
};
const MODIFIERS = new Set(["ctrl", "shift", "alt", "win"]);
// Page Up through the arrows and Delete share scan codes with the keypad.
// Without the extended flag, Num Lock makes Windows release Shift around them.
const EXTENDED = new Set([33, 34, 35, 36, 37, 38, 39, 40, 46, 91]);

/** "Ctrl + Shift + T" to ["ctrl","shift","t"], or undefined when a part is unknown. */
export function chord(value: string): string[] | undefined {
  const parts = value
    .toLowerCase()
    .replace(/\s*\+\s*/g, "+")
    .trim()
    .split("+")
    .map((part) => ALIASES[part] ?? part);
  if (parts.length === 0 || parts.length > 5) return undefined;
  const ok = parts.every(
    (part, i) => part in KEYS && (i === parts.length - 1 || MODIFIERS.has(part)),
  );
  // Approve, decline and talk (which opens the microphone) are the owner's alone, never an agent's.
  const owners = parts.includes("ctrl") && parts.includes("alt") && /^[ynv]$/.test(parts.at(-1)!);
  return ok && !owners ? parts : undefined;
}

/** MOUSEINPUT records: one that places the pointer, then each press and release. */
export function clickRecords(
  { x, y }: { x: number; y: number },
  [left, top, width, height]: number[],
  flag: number,
  count: number,
): Buffer {
  // Windows counts positions across all displays in 65,536 steps. Rounding up
  // lands on the same pixel when Windows rounds down.
  const step = (value: number, size: number) => Math.ceil((value * 65536) / size);
  const flags = [0xc001]; // Move, absolute, all displays.
  for (let i = 0; i < count; i++) flags.push(flag, flag * 2);
  const events = Buffer.alloc(flags.length * 40);
  flags.forEach((value, i) => {
    if (i === 0) {
      events.writeInt32LE(step(x - left!, width!), 8);
      events.writeInt32LE(step(y - top!, height!), 12);
    }
    events.writeUInt32LE(value, i * 40 + 20);
  });
  return events;
}

export type Point = { x: number; y: number };
export type Desktop = {
  screen(): { width: number; height: number };
  move(x: number, y: number): void;
  click(p: Point, button: "left" | "right" | "middle", count: number): void;
  scroll(p: Point, dy: number): void;
  type(text: string): void;
  press(keys: string[]): void;
  escapePressed(): boolean;
  front(): { app: string; title: string };
};

let loaded: Desktop | undefined;

/** Binds once per process. Only call on Windows. */
export function win32(): Desktop {
  if (loaded) return loaded;
  const koffi = createRequire(import.meta.url)("koffi") as Koffi;
  const user = koffi.load("user32.dll");
  const kernel = koffi.load("kernel32.dll");
  // Per-monitor awareness: cursor, metrics and the PowerShell capture all use physical pixels.
  // If something already fixed the awareness this fails harmlessly.
  user.func("int SetProcessDpiAwarenessContext(intptr_t)")(-4);
  const metric = user.func("int GetSystemMetrics(int)") as (index: number) => number;
  const send = user.func("uint32_t SendInput(uint32_t, const void *, int)") as (
    count: number,
    records: Buffer,
    size: number,
  ) => number;
  const wheel = user.func("void mouse_event(uint32_t, uint32_t, uint32_t, uint32_t, uintptr_t)");
  const setCursor = user.func("int SetCursorPos(int, int)");
  const keyState = user.func("int16_t GetAsyncKeyState(int)") as (key: number) => number;
  const foreground = user.func("void *GetForegroundWindow()");
  const threadOf = user.func("uint32_t GetWindowThreadProcessId(void *, _Out_ uint32_t *)");
  const titleOf = user.func("int GetWindowTextW(void *, void *, int)");
  const open = kernel.func("void *OpenProcess(uint32_t, int, uint32_t)");
  const imageOf = kernel.func(
    "int QueryFullProcessImageNameW(void *, uint32_t, void *, _Inout_ uint32_t *)",
  );
  const close = kernel.func("int CloseHandle(void *)");

  function key(code: number, down: boolean, unicode = false) {
    const record = Buffer.alloc(40);
    record.writeUInt32LE(1); // INPUT_KEYBOARD
    record.writeUInt16LE(code, unicode ? 10 : 8);
    record.writeUInt32LE((unicode ? 4 : EXTENDED.has(code) ? 1 : 0) | (down ? 0 : 2), 12);
    if (!send(1, record, 40)) throw new Error("Windows blocked input to this window");
  }

  const move = (x: number, y: number) => {
    if (!setCursor(x, y)) throw new Error("Windows could not move the pointer");
  };

  loaded = {
    /** The primary screen in physical pixels. */
    screen: () => ({ width: metric(0), height: metric(1) }),
    move,
    click(p: { x: number; y: number }, button: "left" | "right" | "middle", count: number) {
      const flag = button === "right" ? 8 : button === "middle" ? 32 : 2;
      const area = [76, 77, 78, 79].map((index) => metric(index));
      const records = clickRecords(p, area, flag, count);
      const size = records.length / 40;
      if (send(size, records, 40) !== size) throw new Error("Windows blocked input to this window");
    },
    scroll(p: { x: number; y: number }, dy: number) {
      move(p.x, p.y);
      wheel(2048, 0, 0, -dy >>> 0, 0); // MOUSEEVENTF_WHEEL; positive dy scrolls down
    },
    type(text: string) {
      for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code === 10) {
          key(13, true);
          key(13, false);
          continue;
        }
        if (code === 13) continue;
        key(code, true, true);
        key(code, false, true);
      }
    },
    press(keys: string[]) {
      const held: number[] = [];
      try {
        for (const name of keys) {
          const code = KEYS[name]!;
          key(code, true);
          held.unshift(code);
        }
      } finally {
        for (const code of held) key(code, false);
      }
    },
    /** True when Escape went down since the last call. */
    escapePressed: () => (keyState(27) & 1) === 1 || keyState(27) < 0,
    /** The program and title of the window in front. */
    front(): { app: string; title: string } {
      const window = foreground();
      if (!window) return { app: "", title: "" };
      const pid = [0];
      threadOf(window, pid);
      const titleBuffer = Buffer.alloc(512);
      const titleLength = titleOf(window, titleBuffer, 256) as number;
      const title = titleBuffer.toString("utf16le", 0, titleLength * 2);
      const handle = open(0x1000, 0, pid[0]); // PROCESS_QUERY_LIMITED_INFORMATION
      if (!handle) return { app: "", title };
      try {
        const path = Buffer.alloc(1040);
        const size = [520];
        if (!imageOf(handle, 0, path, size)) return { app: "", title };
        return { app: basename(path.toString("utf16le", 0, size[0]! * 2)), title };
      } finally {
        close(handle);
      }
    },
  };
  return loaded;
}
