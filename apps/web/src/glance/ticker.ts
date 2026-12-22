/**
 * One clock for everything on the panel that never stops moving, so a panel
 * left open beside a game costs one 30 fps loop rather than one per effect.
 * Music runs it at 60: a ring leaving the sphere jumps 30 pixels a frame at 30.
 * It stops while the page is hidden. With reduced motion each effect is drawn
 * once, in its resting place, and again only when something asks.
 */
export type Frame = (seconds: number, delta: number) => void;

let frameMs = 1000 / 30;
const frames = new Set<Frame>();
let handle = 0;
let last = 0;
let elapsed = 0;

export const reducedMotion = (): boolean =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function setPlaying(playing: boolean): void {
  frameMs = 1000 / (playing ? 60 : 30);
}

function tick(now: number): void {
  handle = 0;
  if (frames.size === 0 || document.hidden) return;
  const since = now - last;
  // A little early counts as due, or a 60 Hz screen would settle on every third frame.
  if (since >= frameMs - 4) {
    // Coming back from hidden resumes where it was instead of jumping ahead.
    const delta = Math.min(0.1, since / 1000);
    last = now;
    elapsed += delta;
    for (const frame of frames) frame(elapsed, delta);
  }
  handle = requestAnimationFrame(tick);
}

function start(): void {
  if (handle === 0 && !document.hidden && !reducedMotion()) handle = requestAnimationFrame(tick);
}

export function onFrame(frame: Frame): () => void {
  if (frames.size === 0) document.addEventListener("visibilitychange", start);
  frames.add(frame);
  frame(elapsed, 0);
  start();
  return () => {
    frames.delete(frame);
    if (frames.size === 0) document.removeEventListener("visibilitychange", start);
  };
}
