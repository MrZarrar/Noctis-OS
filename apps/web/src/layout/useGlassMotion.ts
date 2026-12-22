import { useEffect } from "react";
import { onFrame, type Frame } from "../glance/ticker.js";

/** Share Glance's clock and also honour changes while the window is open. */
export function useGlassMotion(draw: Frame): void {
  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    let stop: (() => void) | undefined;
    const sync = (): void => {
      stop?.();
      stop = undefined;
      if (document.hidden) return;
      if (preference.matches) draw(0, 0);
      else stop = onFrame(draw);
    };
    sync();
    preference.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      stop?.();
      preference.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [draw]);
}
