import { describe, expect, it } from "vitest";

import {
  coreAppearance,
  coreBeat,
  JESTER_PROFILE,
  profileFor,
  shouldAnimateCore,
  VESPER_PROFILE,
} from "./core.js";
import { Spring } from "./scene.js";

describe("Presence core scheduling", () => {
  it("animates whenever it can be seen, unless motion is reduced", () => {
    expect(shouldAnimateCore(false, true, false)).toBe(true);
    expect(shouldAnimateCore(true, true, false)).toBe(false);
    expect(shouldAnimateCore(false, false, false)).toBe(false);
    expect(shouldAnimateCore(false, true, true)).toBe(false);
  });

  it("keeps the pulse in range, and always moving, in every state", () => {
    for (const state of [
      "asleep",
      "idle",
      "listening",
      "thinking",
      "speaking",
      "waiting_for_approval",
    ] as const) {
      const beats = Array.from({ length: 600 }, (_, step) => coreBeat(state, step / 30));
      expect(Math.min(...beats)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...beats)).toBeLessThanOrEqual(1.05);
      expect(Math.max(...beats) - Math.min(...beats)).toBeGreaterThan(0.2);
    }
  });

  it("turns the whole heart amber for approval while preserving the violet shell", () => {
    expect(coreAppearance("waiting_for_approval", VESPER_PROFILE)).toMatchObject({
      approval: true,
      coreColor: VESPER_PROFILE.approval,
      color: VESPER_PROFILE.violet,
    });
    expect(coreAppearance("idle", VESPER_PROFILE)).toMatchObject({
      approval: false,
      coreColor: VESPER_PROFILE.violet,
    });
    expect(coreAppearance("speaking", VESPER_PROFILE).light).toBeGreaterThan(
      coreAppearance("idle", VESPER_PROFILE).light,
    );
  });
});

describe("Jester's core profile (the owner's pick: the hidden grin)", () => {
  it("is the profile for Jester, and Vesper's stays Vesper's", () => {
    expect(profileFor("jester")).toBe(JESTER_PROFILE);
    expect(profileFor("vesper")).toBe(VESPER_PROFILE);
    expect(JESTER_PROFILE.jester).toEqual({ lime: "#b6ff3b", red: "#ff3b5c" });
    expect(VESPER_PROFILE.jester).toBeUndefined();
  });

  it("hides the face at rest and while listening, shows it thinking and speaking, and drops it for approval", () => {
    const face = (state: Parameters<typeof coreAppearance>[0]): number =>
      coreAppearance(state, JESTER_PROFILE).face;

    expect(face("idle")).toBe(0);
    expect(face("listening")).toBe(0);
    expect(face("thinking")).toBeGreaterThan(0.5);
    expect(face("speaking")).toBe(1);
    expect(face("waiting_for_approval")).toBe(0);
    expect(coreAppearance("waiting_for_approval", JESTER_PROFILE).coreColor).toBe(
      JESTER_PROFILE.approval,
    );
  });

  it("lets more lime loose as Jester gets busier, and never on Vesper", () => {
    const fault = (state: Parameters<typeof coreAppearance>[0]): number =>
      coreAppearance(state, JESTER_PROFILE).fault;

    expect(fault("idle")).toBeGreaterThan(0);
    expect(fault("listening")).toBeGreaterThan(fault("idle"));
    expect(fault("thinking")).toBeGreaterThan(fault("listening"));
    expect(fault("speaking")).toBeGreaterThan(fault("thinking"));
    expect(fault("waiting_for_approval")).toBeLessThan(fault("idle"));
    for (const state of ["idle", "speaking", "waiting_for_approval"] as const) {
      expect(coreAppearance(state, VESPER_PROFILE)).toMatchObject({ face: 0, fault: 0 });
    }
  });
});

describe("the springs that move the eyes and the liquid", () => {
  it("settle on their target even when frames are slow", () => {
    for (const delta of [1 / 60, 1 / 30, 0.05]) {
      const eye = new Spring(0, 420, 36);
      let furthest = 0;
      for (let frame = 0; frame < 200; frame += 1) {
        furthest = Math.max(furthest, Math.abs(eye.to(0.4, delta)));
      }
      expect(eye.value).toBeCloseTo(0.4, 3);
      expect(furthest).toBeLessThan(0.5);
    }
  });
});
