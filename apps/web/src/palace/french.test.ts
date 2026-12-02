import type { PalaceEntry } from "@noctis/contracts";
import { PalaceContentsSchema } from "@noctis/contracts";
import { describe, expect, it } from "vitest";

import {
  describeStatus,
  expression,
  frenchBookContents,
  phraseNoteContents,
  readSettings,
  readStatus,
  settingsContents,
} from "./french.js";

const entry = (body: string, extra: Partial<PalaceEntry> = {}): PalaceEntry => ({
  kind: "thought",
  body,
  tags: [],
  sensitive: false,
  archived: true,
  connections: [],
  id: "019afe8d-e000-7cc0-87c7-94e3a18ba77b",
  createdAt: "2026-12-01T16:00:00.000Z",
  updatedAt: "2026-12-01T16:00:00.000Z",
  contentHash: "a".repeat(64),
  ...extra,
});

describe("Réplique entries in the French study", () => {
  it("round-trips settings and ignores values Réplique would reject", () => {
    const uses = { context: true, notes: false, check: true, cards: true };
    const contents = settingsContents({ tutor: "codex:gpt-6-luna", deck: " ", uses });
    expect(PalaceContentsSchema.safeParse(contents).success).toBe(true);
    expect(contents.archived).toBe(true);
    expect(readSettings(entry(contents.body))).toEqual({
      tutor: "codex:gpt-6-luna",
      deck: "",
      uses,
    });
    expect(readSettings(entry('{"tutor":"gpt-9","lookup":"tutor"}'))).toEqual({
      tutor: "",
      deck: "",
      uses: { context: true, notes: true, check: true, cards: true },
    });
    expect(readSettings(entry("not json")).uses.cards).toBe(true);
  });

  it("makes valid Palace contents for the book and a phrase note", () => {
    expect(PalaceContentsSchema.safeParse(frenchBookContents()).success).toBe(true);
    const note = phraseNoteContents("  Ça marche  ", new Date("2026-12-01T12:00:00Z"));
    expect(PalaceContentsSchema.safeParse(note).success).toBe(true);
    expect(note.body).toBe("Ça marche");
    expect(note.tags).toContain("french");
  });

  it("reads an expression and describes Réplique's health", () => {
    expect(expression(entry("That works\ncasual", { kind: "quote", title: "Ça marche" }))).toEqual({
      french: "Ça marche",
      meaning: "That works",
    });
    const now = new Date("2026-12-01T16:05:00.000Z");
    expect(describeStatus(undefined, now)[0]).toMatch(/not checked in/);
    const lines = describeStatus(
      readStatus(
        entry(
          '{"updatedAt":"2026-12-01T16:03:00.000Z","anki":"connected","entries":4,"failed":1,"unresolved":2}',
        ),
      ),
      now,
    );
    expect(lines).toEqual([
      "Last checked in 2 min ago.",
      "Anki: connected.",
      "4 expressions, 1 failed.",
      "2 notes need a meaning in the phrasebook.",
    ]);
    expect(describeStatus({ updatedAt: "2026-12-01T15:00:00.000Z" }, now)[0]).toMatch(
      /may not be running/,
    );
  });
});
