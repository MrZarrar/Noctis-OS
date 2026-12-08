import { describe, expect, it } from "vitest";

import { autoContinueNote } from "./auto-continue.js";

const at = (iso: string): Date => new Date(iso);

describe("what auto continue says while it waits", () => {
  it("says nothing until a limit is being waited out", () => {
    expect(autoContinueNote({}, at("2026-12-08T10:00:00Z"), "UTC")).toBeUndefined();
  });

  it("names the 5-hour limit and the time it continues", () => {
    expect(
      autoContinueNote(
        { autoContinueAt: "2026-12-08T16:43:00Z", autoContinueWindow: "five_hour" },
        at("2026-12-08T15:00:00Z"),
        "UTC",
      ),
    ).toBe("Waiting for the 5-hour limit to reset. Sends continue at 16:43.");
  });

  it("names the day when the wait is not today", () => {
    expect(
      autoContinueNote(
        { autoContinueAt: "2026-12-10T09:01:00Z", autoContinueWindow: "weekly" },
        at("2026-12-08T15:00:00Z"),
        "UTC",
      ),
    ).toBe("Waiting for the weekly limit to reset. Sends continue on Thursday at 09:01.");
  });
});
