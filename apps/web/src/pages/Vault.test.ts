import type { VaultSphereNode } from "@noctis/ui";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { DotNotes, VaultNote, dotNodeIds, firstDrawnHit } from "./Vault.js";

const nodes: VaultSphereNode[] = [
  { id: "agent", name: "Agent", type: "agent" },
  { id: "partial", name: "Partial", type: "note", x: 0, y: 0 },
  { id: "note", name: "Note", type: "note", x: 0, y: 0, z: 0 },
  { id: "other", name: "Other", type: "note", x: 1, y: 2, z: 3 },
];

it("skips recall hits absent from the drawn graph, including nodes without coordinates", () => {
  expect(firstDrawnHit(["agent", "missing", "partial", "note"], nodes)).toBe("note");
  expect(firstDrawnHit(["agent", "missing", "partial"], nodes)).toBeUndefined();
  expect(firstDrawnHit([], nodes)).toBeUndefined();
  expect(firstDrawnHit(["other", "note"], nodes)).toBe("other");
});

const note = (state: Parameters<typeof VaultNote>[0]["state"]): string =>
  renderToStaticMarkup(createElement(VaultNote, { name: "Tolga", state }));

it("shows the opened node's note as Markdown, with where it lives", () => {
  const markup = note({
    kind: "note",
    path: "people/tolga.md",
    text: "Runs the **Istanbul** office.",
  });

  expect(markup).toContain("people/tolga.md");
  expect(markup).toContain("<strong>Istanbul</strong>");
});

it("says plainly when a name has no note behind it", () => {
  expect(note({ kind: "none" })).toContain("No note has been written for Tolga yet");
});

it("turns a wikilink into a link to that note, and an unwritten one into plain words", () => {
  const markup = renderToStaticMarkup(
    createElement(VaultNote, {
      name: "Hardware panel",
      state: {
        kind: "note",
        path: "projects/hardware-panel.md",
        text: "Related: [[Mira Tallow]], [[Orin Valecrest|Orin]], [[Nobody Yet]] and [[Mira Tallow#Role]].",
      },
      openLink: (target: string) => (target === "Nobody Yet" ? undefined : () => undefined),
    }),
  );

  expect(markup).not.toContain("[[");
  expect(markup).toMatch(/<button[^>]*>Mira Tallow<\/button>/);
  expect(markup).toMatch(/<button[^>]*>Orin<\/button>/);
  expect(markup).not.toContain("Orin Valecrest");
  expect(markup).not.toMatch(/<button[^>]*>Nobody Yet<\/button>/);
  expect(markup).toContain("Nobody Yet");
  expect(markup.match(/<button[^>]*>Mira Tallow<\/button>/g)).toHaveLength(2);
});

it("marks a note Dot saved on the note view, and leaves others plain", () => {
  const withSource = (source?: string): string =>
    renderToStaticMarkup(
      createElement(VaultNote, {
        name: "Gift",
        state: {
          kind: "note",
          path: "inbox/gift.md",
          text: "A kettle.",
          ...(source === undefined ? {} : { source }),
        },
      }),
    );

  expect(withSource("dot")).toContain("Added by Dot");
  expect(withSource("noctis-vesper")).not.toContain("Added by Dot");
  expect(withSource()).not.toContain("Added by Dot");
});

it("lists Dot's notes with the marker, and says so when there are none", () => {
  const list = (items: Array<{ id: string; name: string }>): string =>
    renderToStaticMarkup(createElement(DotNotes, { items, onOpen: () => undefined }));

  const markup = list([{ id: "a", name: "Gift" }]);
  expect(markup).toContain("Gift");
  expect(markup).toContain("Added by Dot");
  expect(list([])).toContain("Dot has not added any notes yet.");
});

it("finds the entities whose note Dot added", () => {
  expect(
    dotNodeIds([{ id: "a", source: "dot" }, { id: "b", source: "noctis-vesper" }, { id: "c" }]),
  ).toEqual(new Set(["a"]));
});
