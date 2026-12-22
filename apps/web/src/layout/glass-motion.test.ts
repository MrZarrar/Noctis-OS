import { afterEach, expect, it, vi } from "vitest";
import { changePage, bloomOrigin } from "./glass-motion.js";

afterEach(() => vi.unstubAllGlobals());

it("navigates immediately for reduced motion, hidden pages and Business", () => {
  const startViewTransition = vi.fn();
  const navigate = vi.fn();
  for (const [hidden, reduced, business] of [
    [true, false, false],
    [false, true, false],
    [false, false, true],
  ] as const) {
    vi.stubGlobal("document", { hidden, startViewTransition });
    vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
    changePage(business, navigate);
  }
  expect(navigate).toHaveBeenCalledTimes(3);
  expect(startViewTransition).not.toHaveBeenCalled();
});

it("changes the page once inside the browser snapshot when available", () => {
  const startViewTransition = vi.fn((update: () => void) => update());
  const navigate = vi.fn();
  vi.stubGlobal("document", { hidden: false, startViewTransition });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  changePage(false, navigate);
  expect(navigate).toHaveBeenCalledOnce();
  expect(startViewTransition).toHaveBeenCalledOnce();
});

it("anchors a menu to the nearest point on its edge facing the opener", () => {
  const menu = { left: 120, top: 80, width: 300, height: 260 };
  expect(bloomOrigin(menu, { x: 150, y: 420 })).toBe("30px 260px");
  expect(bloomOrigin(menu, { x: 800, y: 30 })).toBe("300px 0px");
});
