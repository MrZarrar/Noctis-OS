import { describe, expect, it } from "vitest";

import { press, type Choice } from "./choice.js";

const one = { approvalId: "a", canApprove: true };
const two = { approvalId: "b", canApprove: false };
const NEEDS = [one, two];

describe("press", () => {
  it("approves only on a second press of the same thing", () => {
    const first = press({}, "approve", NEEDS, 1000);
    expect(first.send).toBeUndefined();
    expect(first.choice.armed).toEqual({ id: "a", action: "approve", at: 1000 });
    expect(press(first.choice, "approve", NEEDS, 2000).send).toEqual({
      id: "a",
      action: "approve",
    });
  });

  it("starts again after a bounce, a long wait or the other button", () => {
    const armed: Choice = { armed: { id: "a", action: "approve", at: 1000 } };
    expect(press(armed, "approve", NEEDS, 1100).send).toBeUndefined();
    expect(press(armed, "approve", NEEDS, 8000).send).toBeUndefined();
    expect(press(armed, "decline", NEEDS, 2000).send).toBeUndefined();
  });

  it("never carries a press over to the approval that took its place", () => {
    const armed: Choice = { picked: "a", armed: { id: "a", action: "approve", at: 1000 } };
    expect(press(armed, "decline", [two], 2000).send).toBeUndefined();
    expect(press(armed, "approve", [{ approvalId: "c", canApprove: true }], 2000).send).toBe(
      undefined,
    );
  });

  it("moves round the list, and will decline what it may not approve", () => {
    const next = press({}, "next", NEEDS, 0).choice;
    expect(next.picked).toBe("b");
    expect(press(next, "next", NEEDS, 0).choice.picked).toBe("a");
    expect(press(next, "approve", NEEDS, 0).choice.armed).toBeUndefined();
    const armed = press(next, "decline", NEEDS, 0).choice;
    expect(press(armed, "decline", NEEDS, 1000).send).toEqual({ id: "b", action: "decline" });
  });
});
