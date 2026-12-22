import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

import { WindowFrame } from "./WindowFrame.js";
import { GRIPS } from "./host.js";

afterEach(() => vi.unstubAllGlobals());

function render(host: object): string {
  vi.stubGlobal("window", host);
  return renderToStaticMarkup(
    createElement(WindowFrame, {
      page: "Vault",
      children: createElement("main", null, "A note"),
    }),
  );
}

it("leaves a browser, an unbridged page and Glance alone", () => {
  for (const host of [{}, { __noctisWindow: "app" }, { ipc: {}, __noctisWindow: "glance" }]) {
    expect(render(host)).toBe("<main>A note</main>");
  }
});

it("provides the native window controls and every resize direction around the page", () => {
  const html = render({ ipc: { postMessage: vi.fn() }, __noctisWindow: "app" });
  expect(html).toContain("<main>A note</main>");
  expect(html).toContain("Vault");
  for (const label of ["Minimize", "Maximize", "Close"]) {
    expect(html).toMatch(new RegExp('<button[^>]*aria-label="' + label + '"'));
  }
  for (const grip of GRIPS) expect(html).toContain('data-grip="' + grip + '"');
});
