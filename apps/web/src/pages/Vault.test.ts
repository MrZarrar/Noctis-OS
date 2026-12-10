import type { VaultSphereNode } from "@noctis/ui";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import type * as ActionButtonModule from "../layout/ActionButton.js";
import type { CoreTransport } from "../transport/CoreTransport.js";
import { DotNotes, VaultNote, dotNodeIds, firstDrawnHit } from "./Vault.js";

const captureNoteAction = vi.hoisted(() => vi.fn<(run: () => unknown) => void>());
vi.mock("../layout/ActionButton.js", async (importOriginal) => {
  const original = await importOriginal<typeof ActionButtonModule>();
  return {
    ...original,
    ActionButton(props: Parameters<typeof original.ActionButton>[0]) {
      captureNoteAction(props.onAction);
      return createElement(original.ActionButton, props);
    },
  };
});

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

it.each([
  ["Add to business", false],
  ["Remove from business", true],
])("%s sends apply: true for the open note", async (label, on) => {
  const path = "inbox/example-joinery.md";
  const request = vi.fn<CoreTransport["request"]>().mockResolvedValue({ status: 200, body: [] });
  const transport: CoreTransport = { request, subscribe: vi.fn() };
  captureNoteAction.mockClear();

  const markup = renderToStaticMarkup(
    createElement(VaultNote, {
      name: "Example Joinery",
      state: { kind: "note", path, text: "A workshop note." },
      business: { transport, on, onChanged: () => undefined },
    }),
  );

  expect(markup).toContain(label);
  const run = captureNoteAction.mock.lastCall?.[0];
  expect(run).toBeTypeOf("function");
  await run?.();
  expect(request).toHaveBeenCalledExactlyOnceWith("POST", "/commands/vault.set_business_tag", {
    idempotencyKey: expect.any(String) as unknown,
    paths: [path],
    on: !on,
    apply: true,
  });
});
