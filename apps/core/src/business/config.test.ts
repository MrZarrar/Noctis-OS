import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BusinessConfigRefused, loadBusiness } from "./config.js";

const valid = {
  name: "Example Joinery",
  vaultTag: "example-joinery",
  brand: {
    colors: { background: "#101820", surface: "#1b2633", text: "#f4efe6", accent: "#b08d57" },
    logo: "logo.svg",
  },
};

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "noctis-business-"));
  writeFileSync(join(dir, "logo.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const write = (config: unknown) =>
  writeFileSync(join(dir, "business.json"), JSON.stringify(config));

describe("loadBusiness", () => {
  it("returns undefined when NOCTIS_BUSINESS_DIR is unset", () => {
    expect(loadBusiness({})).toBeUndefined();
    expect(loadBusiness({ NOCTIS_BUSINESS_DIR: "  " })).toBeUndefined();
  });

  it("loads Example Joinery", () => {
    write(valid);
    const business = loadBusiness({ NOCTIS_BUSINESS_DIR: dir });
    expect(business?.config.vaultTag).toBe("example-joinery");
    expect(business?.logoPath.endsWith("logo.svg")).toBe(true);
  });

  it("refuses a logo that climbs out with ../", () => {
    write({ ...valid, brand: { ...valid.brand, logo: "../logo.svg" } });
    expect(() => loadBusiness({ NOCTIS_BUSINESS_DIR: dir })).toThrow(BusinessConfigRefused);
  });

  it("refuses an absolute logo path", () => {
    write({ ...valid, brand: { ...valid.brand, logo: join(dir, "logo.svg") } });
    expect(() => loadBusiness({ NOCTIS_BUSINESS_DIR: dir })).toThrow(BusinessConfigRefused);
  });

  it("refuses a logo that is not svg, png or webp", () => {
    writeFileSync(join(dir, "logo.exe"), "x");
    write({ ...valid, brand: { ...valid.brand, logo: "logo.exe" } });
    expect(() => loadBusiness({ NOCTIS_BUSINESS_DIR: dir })).toThrow(BusinessConfigRefused);
  });

  it("refuses invalid JSON with the file name in the message", () => {
    writeFileSync(join(dir, "business.json"), "{ nope");
    expect(() => loadBusiness({ NOCTIS_BUSINESS_DIR: dir })).toThrow(/business\.json/);
  });

  it("refuses an uppercase vault tag", () => {
    write({ ...valid, vaultTag: "Example" });
    expect(() => loadBusiness({ NOCTIS_BUSINESS_DIR: dir })).toThrow(BusinessConfigRefused);
  });
});
