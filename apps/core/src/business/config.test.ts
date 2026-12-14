import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { employeeName } from "@noctis/contracts";

import { BusinessConfigRefused, businessCard, loadBusiness, resolveEmployee } from "./config.js";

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

  it("names a role after its character, and plainly when it has none", () => {
    const role = {
      id: "estimator",
      name: "Estimator",
      summary: "Quotes",
      runner: "jarvis",
      model: "m",
    };
    write({
      ...valid,
      roles: [
        { ...role, character: { name: "Sherlock Holmes", from: "Sherlock" } },
        { ...role, id: "plain" },
      ],
    });
    const business = loadBusiness({ NOCTIS_BUSINESS_DIR: dir })!;
    const [cast, plain] = business.config.roles;
    expect(employeeName(cast!)).toBe("Sherlock Holmes");
    expect(businessCard(business, cast!)).toMatch(
      /^You are Sherlock Holmes \(from Sherlock\), the Estimator for Example Joinery/,
    );
    expect(businessCard(business, cast!)).toContain("never in anything a customer");
    expect(businessCard(business, cast!)).toContain("in the business's own voice");
    expect(employeeName(plain!)).toBe("Estimator");
    expect(businessCard(business, plain!)).toMatch(/^You are the Estimator for Example Joinery/);
  });

  it("resolves unique names and refuses ambiguous first names", () => {
    const role = { summary: "Plans", runner: "jarvis", model: "m" };
    write({
      ...valid,
      roles: ["Sam Red", "Sam Blue", "The Planner"].map((name, index) => ({
        ...role,
        id: "role-" + index,
        name: "Role " + index,
        character: { name, from: "Example Film" },
      })),
    });
    const business = loadBusiness({ NOCTIS_BUSINESS_DIR: dir })!;
    expect(resolveEmployee(business, "Sam")).toBeUndefined();
    expect(resolveEmployee(business, "the")).toBeUndefined();
    expect(resolveEmployee(business, "planner")?.id).toBe("role-2");
    expect(resolveEmployee(business, "sam blue")?.id).toBe("role-1");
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
