import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Rail } from "./Rail.js";

describe("Rail", () => {
  const html = renderToStaticMarkup(
    createElement(Rail, { active: "Presence", onSelect: () => undefined, allPages: true }),
  );

  it("never scrolls sideways, which pushed the icons off centre", () => {
    expect(html).toContain("overflow-x:hidden");
  });

  it("cuts a label too long for the column instead of widening it", () => {
    expect(html).toMatch(/<span[^>]*text-overflow:ellipsis[^>]*>Automations<\/span>/);
  });

  it.each([false, true])("places the Business switch directly before Settings (on: %s)", (on) => {
    const markup = renderToStaticMarkup(
      createElement(Rail, {
        active: "Home",
        onSelect: () => undefined,
        items: ["Home", "Jobs"],
        modeSwitch: { label: "Business", on, onToggle: () => undefined },
        brand: createElement("img", { alt: "Example Joinery", src: "/business/logo" }),
      }),
    );

    const buttons = markup.match(/<button\b.*?<\/button>/g);
    expect(buttons).toHaveLength(4);
    expect(buttons?.[0]).toMatch(/aria-current="page".*>Home<\/span>/);
    expect(buttons?.[1]).toContain(">Jobs</span>");
    expect(buttons?.[2]).toContain('role="switch"');
    expect(buttons?.[2]).toContain(`aria-checked="${String(on)}"`);
    expect(buttons?.[2]).toMatch(/<svg\b.*>Business<\/span>/);
    expect(buttons?.[2]?.includes("box-shadow:inset 2px")).toBe(on);
    expect(buttons?.[3]).toContain(">Settings</span>");
    expect(markup).toContain('alt="Example Joinery"');
    expect(markup).not.toContain("noctis-mark-stroke");
  });
});
