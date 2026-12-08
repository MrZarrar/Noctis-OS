import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { MemoryBrief, coreChangedSinceCopy, coreFingerprint } from "./MemoryBrief.js";

const brief = {
  core: "- Builds Noctis.",
  living: "- Memory work.",
  generatedAt: "2026-12-08T12:00:00.000Z",
};

const render = (changed: boolean): string =>
  renderToStaticMarkup(createElement(MemoryBrief, { brief, changed, onCopy: () => undefined }));

it("shows Core with a copy button and not the Living part", () => {
  const markup = render(false);

  expect(markup).toContain("Copy for ChatGPT");
  expect(markup).toContain("Builds Noctis.");
  expect(markup).not.toContain("Memory work.");
  expect(markup).not.toContain("Changed since you last copied it");
  expect(markup).not.toContain("—");
});

it("says when Core has changed since it was last copied", () => {
  expect(render(true)).toContain("Changed since you last copied it");
});

it("tells a changed Core from the one that was copied, ignoring spacing", () => {
  const copied = coreFingerprint("- Builds Noctis.");

  expect(coreChangedSinceCopy("- Builds Noctis.", copied)).toBe(false);
  expect(coreChangedSinceCopy("-  Builds   Noctis. ", copied)).toBe(false);
  expect(coreChangedSinceCopy("- Builds Noctis and a car.", copied)).toBe(true);
  expect(coreChangedSinceCopy("- Builds Noctis.", null)).toBe(true);
});
