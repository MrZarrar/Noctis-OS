import { useEffect, useState } from "react";

/**
 * The page's side of the Noctis app's windows (`crates/noctis-window`). One
 * program shows two: `app`, the main window, and `glance`, the see-through
 * panel. Both have no frame of their own, so the page draws it and asks the
 * window to move. In an ordinary browser there is no shell and all of this is
 * inert.
 *
 * To the window, through `window.ipc.postMessage`: `ready`, `drag`,
 * `resize:<grip>`, and from `app` only `minimize`, `maximize` (toggles) and
 * `close` (hides). From the window, as events on `window`: `noctis:open` with a
 * same-origin url to go to without a reload, and `noctis:maximized` with a boolean.
 */
export type ShellWindow = "app" | "glance";
export type Grip = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export const GRIPS: readonly Grip[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

type Host = Window & {
  ipc?: { postMessage: (message: string) => void };
  /** Set by the window before the page runs. */
  __noctisWindow?: ShellWindow;
};

export function shellWindow(): ShellWindow | undefined {
  const host = window as Host;
  return host.ipc === undefined ? undefined : host.__noctisWindow;
}

function say(message: string): void {
  if (shellWindow() !== undefined) (window as Host).ipc?.postMessage(message);
}

/** Says the core answered, and marks the root `shell-app` or `shell-glance` so the desktop can show through. */
export function announceShell(): void {
  const kind = shellWindow();
  if (kind === undefined) return;
  document.documentElement.classList.add("shell", `shell-${kind}`);
  say("ready");
}

export const dragWindow = (): void => say("drag");
export const resizeWindow = (grip: Grip): void => say(`resize:${grip}`);
export const minimizeWindow = (): void => say("minimize");
export const toggleMaximizeWindow = (): void => say("maximize");
export const closeWindow = (): void => say("close");

/** Whether the main window fills its monitor. */
export function useMaximized(): boolean {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    const changed = (event: Event): void => {
      setMaximized((event as CustomEvent<unknown>).detail === true);
    };
    window.addEventListener("noctis:maximized", changed);
    return () => {
      window.removeEventListener("noctis:maximized", changed);
    };
  }, []);
  return maximized;
}

/** Links clicked in the glance panel arrive here, so this window goes there instead of a browser. */
export function useShellLinks(open: (url: URL) => void): void {
  useEffect(() => {
    const opened = (event: Event): void => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (typeof detail !== "string") return;
      const url = new URL(detail, window.location.href);
      if (url.origin === window.location.origin) open(url);
    };
    window.addEventListener("noctis:open", opened);
    return () => {
      window.removeEventListener("noctis:open", opened);
    };
  }, [open]);
}
