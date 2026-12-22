import { describe, expect, it } from "vitest";

import { orbitAngle, place, stageFor, toward } from "./path.js";

const stage = stageFor(1360, 900);
/** Half a session card at full size. */
const HALF = { width: 132, height: 62 };

describe("the orbit", () => {
  it("keeps every card inside the window all the way round, at the default and smallest sizes", () => {
    for (const [width, height] of [
      [1360, 900],
      [760, 560],
      [1920, 1032],
    ] as const) {
      const room = stageFor(width, height);
      for (let step = 0; step < 200; step += 1) {
        const at = place(room, orbitAngle(step / 2, 0, 1));
        expect(at.x - HALF.width * at.scale).toBeGreaterThan(-HALF.width * 0.6);
        expect(at.x + HALF.width * at.scale).toBeLessThan(width + HALF.width * 0.6);
        if (width >= 1360) {
          expect(at.x - HALF.width * at.scale).toBeGreaterThan(0);
          expect(at.x + HALF.width * at.scale).toBeLessThan(width);
        }
      }
    }
  });

  it("clears the lyrics' three lines once it has lifted, and is unmoved without them", () => {
    expect(stageFor(1360, 900, 0)).toEqual(stage);
    const lifted = stageFor(1360, 900, 1);
    // Where music.css puts the line above the one being sung.
    const lyricsTop = 900 * 0.638 - 42 - 14;
    for (let step = 0; step < 200; step += 1) {
      const at = place(lifted, (step / 200) * Math.PI * 2);
      // A card also bobs by 4 pixels.
      expect(at.y + HALF.height * at.scale + 4).toBeLessThan(lyricsTop);
    }
  });

  it("spends most of its time in front, where a card can be read", () => {
    const looks = Array.from({ length: 1000 }, (_, step) =>
      place(stage, orbitAngle(step / 10, 0, 1)),
    );
    expect(looks.filter((at) => at.front).length / looks.length).toBeGreaterThan(0.6);
  });

  it("spaces several sessions out rather than stacking them", () => {
    const at = [0, 1, 2].map((index) => place(stage, orbitAngle(0, index, 3)));
    for (const [one, other] of [
      [0, 1],
      [1, 2],
      [0, 2],
    ] as const) {
      expect(Math.hypot(at[one]!.x - at[other]!.x, at[one]!.y - at[other]!.y)).toBeGreaterThan(150);
    }
  });

  it("re-spaces the short way round", () => {
    expect(toward(0.1, Math.PI * 2 - 0.1, 1)).toBeCloseTo(-0.1);
    expect(toward(0, 1, 0.5)).toBeCloseTo(0.5);
    expect(toward(Math.PI * 6, 0.4, 1)).toBeCloseTo(Math.PI * 6 + 0.4);
  });
});
