import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

it("draws at a resting rate, and smoothly while something plays", async () => {
  let next: ((now: number) => void) | undefined;
  vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
  vi.stubGlobal("document", {
    hidden: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  vi.stubGlobal("requestAnimationFrame", (tick: (now: number) => void) => {
    next = tick;
    return 1;
  });
  const { onFrame, setPlaying } = await import("./ticker.js");
  let drawn = 0;
  let now = 1000;
  const stop = onFrame(() => (drawn += 1));
  // One second of a 165 Hz screen.
  const second = (): number => {
    const before = drawn;
    for (let i = 0; i < 165; i += 1) next?.((now += 1000 / 165));
    return drawn - before;
  };
  expect(second()).toBeLessThan(35);
  setPlaying(true);
  expect(second()).toBeGreaterThanOrEqual(54);
  setPlaying(false);
  expect(second()).toBeLessThan(35);
  stop();
});
