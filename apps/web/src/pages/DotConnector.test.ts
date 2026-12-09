import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DotConnectorView } from "./DotConnector.js";

const render = (props: Parameters<typeof DotConnectorView>[0]): string =>
  renderToStaticMarkup(createElement(DotConnectorView, props));

describe("the Dot connector panel", () => {
  it("says it is off and shows no disconnect while nothing is connected", () => {
    const html = render({
      enabled: false,
      status: { addressSet: false, clients: 0, activeTokens: 0 },
      onRevoke: () => undefined,
    });
    expect(html).toContain("Off");
    expect(html).not.toContain("Disconnect Dot");
  });

  it("says when it is on without a published address, and when Dot holds access", () => {
    const noAddress = render({
      enabled: true,
      status: { addressSet: false, clients: 0, activeTokens: 0 },
      onRevoke: () => undefined,
    });
    expect(noAddress).toContain("NOCTIS_PUBLIC_URL");

    const connected = render({
      enabled: true,
      status: { addressSet: true, clients: 1, activeTokens: 2 },
      onRevoke: () => undefined,
    });
    expect(connected).toContain("2 active");
    expect(connected).toContain("Disconnect Dot");
  });

  it("offers what Dot is pushed about as one checkbox each, ticked from the setting", () => {
    const html = render({
      enabled: true,
      status: { addressSet: true, clients: 1, activeTokens: 1 },
      onRevoke: () => undefined,
      push: { value: ["needs_you", "finished_dot"], onSet: () => undefined },
    });
    expect(html).toContain("What Dot is pushed about");
    expect(html.match(/type="checkbox"/g)).toHaveLength(5);
    expect(html).toContain("Something needs me");
    expect(html.match(/checked=""/g)).toHaveLength(2);
    expect(html).toContain("noctis_updates");
  });

  it("shows no push choices while the connector is off", () => {
    const html = render({
      enabled: false,
      status: { addressSet: true, clients: 0, activeTokens: 0 },
      onRevoke: () => undefined,
      push: { value: [], onSet: () => undefined },
    });
    expect(html).not.toContain("What Dot is pushed about");
  });
});
