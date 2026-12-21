/**
 * The page's side of the see-through window (`crates/noctis-glance`). In an
 * ordinary browser there is no host, and the panel draws its own dark backdrop.
 */
interface GlassHost {
  postMessage: (message: string) => void;
}

export type Grip = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

function host(): GlassHost | undefined {
  return (window as { ipc?: GlassHost }).ipc;
}

export const isGlass = (): boolean => host() !== undefined;

/** Tells the window the core answered, and lets the desktop show through the page. */
export function announceGlass(): void {
  if (!isGlass()) return;
  document.documentElement.classList.add("glance-glass");
  host()?.postMessage("ready");
}

export const dragWindow = (): void => host()?.postMessage("drag");
export const resizeWindow = (grip: Grip): void => host()?.postMessage(`resize:${grip}`);
