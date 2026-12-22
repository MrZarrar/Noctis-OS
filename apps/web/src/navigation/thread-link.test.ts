import { describe, it, expect, vi } from "vitest";
import { linkedScreen, linkedThread, openShellLink } from "./thread-link.js";
describe("notification thread link", () => {
  it("accepts only a Noctis thread UUID", () => {
    expect(linkedThread("https://local/?thread=00000000-0000-7000-8000-000000000001")).toBe(
      "00000000-0000-7000-8000-000000000001",
    );
    expect(linkedThread("https://local/?thread=../../secrets")).toBeUndefined();
  });
});
describe("screen link", () => {
  it("opens on a page Noctis has, and nothing else", () => {
    expect(linkedScreen("https://local/?screen=Vault")).toBe("Vault");
    expect(linkedScreen("https://local/?screen=Presence")).toBe("Presence");
    expect(linkedScreen("https://local/?screen=../../secrets")).toBeUndefined();
    expect(linkedScreen("https://local/")).toBeUndefined();
  });
});

describe("opening a link from the shell", () => {
  it("uses the existing thread action once, even with a screen in the URL", () => {
    const thread = vi.fn();
    const select = vi.fn();
    const id = "00000000-0000-7000-8000-000000000001";
    openShellLink(
      new URL("https://local/?thread=" + id + "&screen=Vault"),
      thread,
      select,
      vi.fn(),
    );
    expect(thread).toHaveBeenCalledExactlyOnceWith(id);
    expect(select).not.toHaveBeenCalled();
  });

  it("passes valid pages to normal navigation and ignores invalid destinations", () => {
    const thread = vi.fn();
    const select = vi.fn();
    const talk = vi.fn();
    for (const query of [
      "?thread=../../bad",
      "?screen=Glance",
      "?screen=Vault",
      "?screen=Unknown",
    ]) {
      openShellLink(new URL("https://local/" + query), thread, select, talk);
    }
    expect(thread).not.toHaveBeenCalled();
    expect(select).toHaveBeenCalledExactlyOnceWith("Vault");
    expect(talk).not.toHaveBeenCalled();
  });

  it("hands the talk key's link to the composer and goes nowhere else", () => {
    const thread = vi.fn();
    const select = vi.fn();
    const talk = vi.fn();
    openShellLink(new URL("https://local/?talk"), thread, select, talk);
    expect(talk).toHaveBeenCalledOnce();
    expect(thread).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  });
});
