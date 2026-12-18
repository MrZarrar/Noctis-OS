import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it } from "vitest";

import { ComputerToolInputSchema, createComputerTool } from "./tool.js";

const homes: string[] = [];
afterEach(() => {
  for (const path of homes.splice(0)) rmSync(path, { recursive: true, force: true });
});
function setup() {
  const home = mkdtempSync(join(tmpdir(), "noctis-computer-tool-"));
  homes.push(home);
  return {
    env: { NOCTIS_NODE_HOME: home },
    save: (agents: boolean) =>
      writeFileSync(join(home, "computer.json"), JSON.stringify({ agents, binary: "C:\\ff.exe" })),
  };
}

it("is off until computer.json turns agents on", () => {
  const { env, save } = setup();
  expect(createComputerTool({ env })).toBeUndefined();
  save(false);
  expect(createComputerTool({ env })).toBeUndefined();
  save(true);
  expect(createComputerTool({ env })).toBeDefined();
});

it("rechecks the switch on every call", async () => {
  const { env, save } = setup();
  save(true);
  const tool = createComputerTool({ env })!;
  save(false);
  const result = await tool.call({ action: "look" });
  expect(result.isError).toBe(true);
  expect(result.content[0]?.type === "text" && result.content[0].text).toContain("turned off");
});

it("accepts the four actions and rejects extra fields", async () => {
  for (const value of [
    { action: "start", app: "notepad", task: "save" },
    { action: "look" },
    { action: "act", lines: ["press #2"] },
    { action: "stop" },
  ])
    expect(ComputerToolInputSchema.safeParse(value).success).toBe(true);
  for (const value of [
    { action: "drive" },
    { action: "act", lines: [] },
    { action: "look", shell: "rm" },
  ])
    expect(ComputerToolInputSchema.safeParse(value).success).toBe(false);
  const { env, save } = setup();
  save(true);
  const tool = createComputerTool({ env })!;
  expect((await tool.call({ action: "act", lines: ["press #1"] })).isError).toBe(true);
  expect((await tool.call({ action: "start", app: "notepad" })).isError).toBe(true);
});
