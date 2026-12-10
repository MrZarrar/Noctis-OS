import { describe, expect, it, vi } from "vitest";
import type { BusinessInfo } from "@noctis/contracts";
import { BUSINESS_ITEMS, railItems } from "@noctis/ui";
import type { CoreTransport } from "../transport/CoreTransport.js";
import {
  getBusiness,
  productivityCommand,
  productivityListPath,
  setBusiness,
} from "../core-client.js";
import { businessModeEnabled, pageFor, pagesFor, storeBusinessMode, themeVars } from "./mode.js";

/** Any idempotency key: each call makes a fresh one. Typed, so the matcher is not `any`. */
const anyKey: unknown = expect.any(String);

const business: BusinessInfo = {
  name: "Example Joinery",
  vaultTag: "example-joinery",
  folders: [],
  roles: [],
  brand: {
    colors: { background: "#112233", surface: "#223344", text: "#eeddcc", accent: "#aabbcc" },
  },
};

describe("business mode", () => {
  it("mode stays off without a business even if storage says on", () => {
    const storage = { getItem: vi.fn().mockReturnValue("1") };
    expect(businessModeEnabled(undefined, storage)).toBe(false);
    expect(businessModeEnabled(business, storage)).toBe(true);
  });

  it("remembers the switch on this device", () => {
    const storage = { setItem: vi.fn(), removeItem: vi.fn() };
    storeBusinessMode(true, storage);
    expect(storage.setItem).toHaveBeenCalledWith("noctis.businessMode", "1");
    storeBusinessMode(false, storage);
    expect(storage.removeItem).toHaveBeenCalledWith("noctis.businessMode");
  });

  it("pagesFor(true) drops Health, Lights and Thought Palace and keeps Settings", () => {
    const pages = ["Presence", "Health", "Lights", "Thought Palace", "Notes", "Settings"] as const;
    expect(pagesFor(true, pages)).toEqual(["Presence", "Notes", "Settings"]);
    expect(pagesFor(false, pages)).toEqual(pages);
  });

  it("themeVars maps accent to the accent variable", () => {
    expect(themeVars(business.brand)).toEqual({
      "--noctis-background": "#112233",
      "--noctis-surface": "#223344",
      "--noctis-text": "#eeddcc",
      "--noctis-accent": "#aabbcc",
    });
  });

  it("shows Jobs and Books only in business mode", () => {
    const pages = ["Presence", "Jobs", "Books", "Settings"] as const;
    expect(pagesFor(true, pages)).toEqual(pages);
    expect(pagesFor(false, pages)).toEqual(["Presence", "Settings"]);
  });

  it("offers Home and Team only in business mode and uses Home as its landing page", () => {
    const pages = ["Home", "Team", "Presence"] as const;
    expect(pagesFor(true, pages)).toEqual(pages);
    expect(pagesFor(false, pages)).toEqual(["Presence"]);
    expect(pageFor(true)).toBe("Home");
    expect(pageFor(true, "Health")).toBe("Home");
    expect(pageFor(true, "Team")).toBe("Team");
    expect(pageFor(false, "Home")).toBe("Presence");
  });

  it("puts business destinations first and keeps shared destinations in rail order", () => {
    expect(pagesFor(true, [...BUSINESS_ITEMS, ...railItems(false)])).toEqual([
      "Home",
      "Jobs",
      "Books",
      "Team",
      "Presence",
      "Threads",
      "Files",
      "Nodes",
      "Approvals",
      "Vault",
      "Reminders",
      "To-dos",
      "Notes",
    ]);
  });
});

describe("business API", () => {
  const request = vi.fn<CoreTransport["request"]>();
  const transport: CoreTransport = { request, subscribe: vi.fn() };

  it("loads the business through the authenticated transport and handles an unconfigured core", async () => {
    request.mockResolvedValueOnce({ status: 200, body: business });
    request.mockResolvedValueOnce({ status: 404, body: {} });
    await expect(getBusiness(transport)).resolves.toEqual(business);
    expect(request).toHaveBeenCalledWith("GET", "/business");
    await expect(getBusiness(transport)).resolves.toBeUndefined();
  });

  it("scopes reminders and notes in business mode and uses all records in personal mode", () => {
    for (const list of ["reminders", "notes"] as const) {
      expect(productivityListPath(list, true)).toBe(`/${list}?scope=business`);
      expect(productivityListPath(list, false)).toBe(`/${list}`);
    }
  });

  it("marks business creates only, including undated reminders used for to-dos", async () => {
    request.mockResolvedValue({ status: 200, body: {} });
    await productivityCommand(transport, "reminder.create", { text: "Quote", trigger: null }, true);
    expect(request).toHaveBeenLastCalledWith("POST", "/commands/reminder.create", {
      idempotencyKey: anyKey,
      text: "Quote",
      trigger: null,
      business: true,
    });
    await productivityCommand(transport, "note.create", { title: "Quote", body: "Draft" }, true);
    expect(request).toHaveBeenLastCalledWith("POST", "/commands/note.create", {
      idempotencyKey: anyKey,
      title: "Quote",
      body: "Draft",
      business: true,
    });
    await productivityCommand(transport, "note.create", { title: "Reading", body: "Draft" });
    expect(request).toHaveBeenLastCalledWith("POST", "/commands/note.create", {
      idempotencyKey: anyKey,
      title: "Reading",
      body: "Draft",
    });
    await productivityCommand(
      transport,
      "note.update",
      { id: "note-id", expectedRevision: 3 },
      true,
    );
    expect(request).toHaveBeenLastCalledWith("POST", "/commands/note.update", {
      idempotencyKey: anyKey,
      noteId: "note-id",
      expectedRevision: 3,
    });
  });

  it("moves records with the entity, raw ID and expected revision", async () => {
    request.mockResolvedValue({ status: 200, body: {} });
    await setBusiness(transport, {
      entity: "reminder",
      id: "r",
      expectedRevision: 2,
      business: true,
    });
    expect(request).toHaveBeenLastCalledWith("POST", "/commands/productivity.set_business", {
      idempotencyKey: anyKey,
      entity: "reminder",
      id: "r",
      expectedRevision: 2,
      business: true,
    });
    await setBusiness(transport, { entity: "note", id: "n", expectedRevision: 4, business: false });
    expect(request).toHaveBeenLastCalledWith("POST", "/commands/productivity.set_business", {
      idempotencyKey: anyKey,
      entity: "note",
      id: "n",
      expectedRevision: 4,
      business: false,
    });
  });
});
