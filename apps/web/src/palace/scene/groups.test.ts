import type { PalaceEntry } from "@noctis/contracts";
import { describe, expect, it } from "vitest";
import { groupEntries, statusLabel } from "./groups.js";

const base = {
  body: "",
  tags: [],
  sensitive: false,
  archived: false,
  connections: [],
  createdAt: "2026-12-16T00:00:00.000Z",
  updatedAt: "2026-12-16T00:00:00.000Z",
  contentHash: "0".repeat(64),
} as const;
const at = (n: number, rest: Partial<PalaceEntry>): PalaceEntry =>
  ({
    ...base,
    id: `01a05c32-8000-7000-8000-00000000000${n}`,
    kind: "thought",
    ...rest,
  }) as PalaceEntry;

describe("palace groups", () => {
  it("puts refined pieces before jottings in the gallery", () => {
    const jot = at(1, {});
    const piece = at(2, { refined: true });
    expect(groupEntries("gallery", [jot, piece])).toEqual([
      { heading: "Refined pieces", entries: [piece] },
      { heading: "Jottings", entries: [jot] },
    ]);
  });

  it("groups works by status, then their notes, and names statuses by medium", () => {
    const reading = at(1, { kind: "book", title: "Dune", readingStatus: "reading" });
    const next = at(2, { kind: "film", title: "The Prestige", readingStatus: "planned" });
    const done = at(3, { kind: "show", title: "Sherlock", readingStatus: "finished" });
    const note = at(4, { bookId: reading.id });
    expect(groupEntries("lists", [done, note, next, reading]).map((g) => g.heading)).toEqual([
      "Now",
      "Up next",
      "Finished",
      "Notes and quotes",
    ]);
    expect(statusLabel(next)).toBe("to watch");
    expect(statusLabel(reading)).toBe("reading");
    expect(statusLabel(done)).toBe("watched");
  });
});
