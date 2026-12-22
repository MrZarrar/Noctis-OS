import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { IntelligenceState } from "./core.js";
import { IntelligenceRenderer } from "./IntelligenceRenderer.js";

const still = (identityId: "vesper" | "jester", state: IntelligenceState): string =>
  renderToStaticMarkup(createElement(IntelligenceRenderer, { identityId, state }));

describe("IntelligenceRenderer without WebGL", () => {
  it("draws a drop with Vesper's eyes and exposes its state without a live region", () => {
    const html = still("vesper", "idle");
    expect(html).toContain('data-core-state="idle"');
    expect(html).toContain('data-core-renderer="static"');
    expect(html).toContain('data-core-frames="0"');
    expect(html).toContain('data-core-body="true"');
    expect(html).toContain('data-core-eyes="true"');
    expect(html).toContain('role="img"');
    expect(html).not.toContain("aria-live");
    expect(html).not.toContain("data-jester");
    expect(html).not.toContain("#b6ff3b");
  });

  it("turns the eyes and the outline amber when it needs the owner", () => {
    const html = still("vesper", "waiting_for_approval");
    expect(html).toContain('<g data-core-eyes="true" fill="#ffc16c">');
    expect(html).toMatch(/data-core-body="true"[^>]*stroke="#ffc16c"/);
  });

  it("closes the eyes when asleep", () => {
    const eyes = (state: IntelligenceState): string | undefined =>
      /data-core-eyes[^>]*><path d="([^"]+)"/.exec(still("vesper", state))?.[1];
    expect(eyes("asleep")).not.toBe(eyes("idle"));
  });

  it("keeps Jester's face hidden until it thinks or speaks, with lime loose at rest", () => {
    const resting = still("jester", "idle");
    expect(resting).toContain('data-core-profile="jester"');
    expect(resting).toContain("#b6ff3b");
    for (const html of [resting, still("jester", "waiting_for_approval")]) {
      expect(html).not.toContain("data-jester-grin");
      expect(html).not.toContain("#ff3b5c");
    }
    expect(still("jester", "speaking")).toContain('data-jester-grin="true"');
    expect(still("jester", "speaking")).toContain("#ff3b5c");
  });
});
