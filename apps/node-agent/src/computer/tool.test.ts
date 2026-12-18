import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it } from "vitest";

import { cost } from "./cost.js";
import { parseLine } from "./lines.js";
import { type ComputerDeps, ComputerToolInputSchema, createComputerTool } from "./tool.js";

const homes: string[] = [];
afterEach(() => {
  for (const path of homes.splice(0)) rmSync(path, { recursive: true, force: true });
});
function setup(agents = true) {
  const home = mkdtempSync(join(tmpdir(), "noctis-computer-tool-"));
  homes.push(home);
  const env = { NOCTIS_NODE_HOME: home };
  const save = (on: boolean) =>
    writeFileSync(join(home, "computer.json"), JSON.stringify({ agents: on }));
  save(agents);
  return { env, save };
}

const WINDOW = "a".repeat(64);
const control = (n: number, role: string, name: string, x: number) => ({
  id: String(n).repeat(64).slice(0, 64),
  role,
  name,
  x,
  y: 100,
  width: 100,
  height: 40,
});

/** A 2880x1620 screen shown as a 1440x810 screenshot: half scale. */
function fakeDesktop(app = "notepad.exe") {
  const calls: string[] = [];
  let escape = false;
  const deps: ComputerDeps = {
    desktop: {
      screen: () => ({ width: 2880, height: 1620 }),
      move: (x, y) => calls.push(`move ${x} ${y}`),
      click: (p, button, count) => calls.push(`click ${p.x} ${p.y} ${button} ${count}`),
      scroll: (p, dy) => calls.push(`scroll ${p.x} ${p.y} ${dy}`),
      type: (text) => calls.push(`type ${text}`),
      press: (keys) => {
        calls.push(`press ${keys.join("+")}`);
        if (keys.join("+") === "ctrl+s") escape = true; // the owner hits Esc mid-batch
      },
      escapePressed: () => {
        const was = escape;
        escape = false;
        return was;
      },
      front: () => ({ app, title: "Untitled" }),
    },
    capture: () => ({ png: Buffer.from([0x89, 0x50]), width: 1440, height: 810 }),
    snapshot: () =>
      Promise.resolve({
        window: WINDOW,
        controls: [control(1, "button", "Save", 200), control(2, "button", "Send", 600)],
      }),
    pressControl: (_window, c) => {
      calls.push(`invoke ${c.name}`);
      return Promise.resolve(true);
    },
    open: (target) => {
      calls.push(`open ${target}`);
      return Promise.resolve();
    },
    sleep: () => Promise.resolve(),
  };
  return { deps, calls };
}
const text = (result: { content: Array<{ type: string; text?: string }> }) =>
  result.content.map((c) => c.text ?? "").join("\n");

it("is off until computer.json turns agents on, and rechecks on every call", async () => {
  const { env, save } = setup(false);
  expect(createComputerTool({ env, canApprove: true })).toBeUndefined();
  save(true);
  const tool = createComputerTool({ env, canApprove: true, deps: fakeDesktop().deps })!;
  save(false);
  const result = await tool.call({ action: "look" });
  expect(result.isError).toBe(true);
  expect(text(result)).toContain("turned off");
});

it("looks: a screenshot and the controls numbered in screenshot pixels", async () => {
  const { env } = setup();
  const tool = createComputerTool({ env, canApprove: true, deps: fakeDesktop().deps })!;
  const result = await tool.call({ action: "look" });
  expect(result.content.some((c) => c.type === "image")).toBe(true);
  expect(text(result)).toContain('#1 button "Save" at 100,50 50x20');
  expect(text(result)).toContain("notepad.exe");
});

it("acts in screen pixels and presses a listed button without moving the pointer", async () => {
  const { env } = setup();
  const { deps, calls } = fakeDesktop();
  const tool = createComputerTool({ env, canApprove: true, deps })!;
  await tool.call({ action: "look" });
  const result = await tool.call({
    action: "act",
    lines: ["click 100 50", "press #1", 'type "hi"'],
  });
  expect(result.isError).toBeUndefined();
  expect(calls).toEqual(["click 200 100 left 1", "invoke Save", "type hi"]);
});

it("stops before a step that sends, and runs it only with the owner's approval", async () => {
  const { env } = setup();
  const { deps, calls } = fakeDesktop();
  const tool = createComputerTool({ env, canApprove: true, deps })!;
  await tool.call({ action: "look" });
  const held = await tool.call({ action: "act", lines: ['type "hello"', "press #2"] });
  expect(text(held)).toMatch(/needs the owner's approval: send \("Send"\)/);
  expect(calls).toEqual(["type hello"]);
  await tool.call({ action: "act", lines: ["press #2"], approved: true });
  expect(calls).toContain("invoke Send");
});

it("never runs a costly step where Noctis cannot ask the owner", async () => {
  const { env } = setup();
  const { deps, calls } = fakeDesktop();
  const tool = createComputerTool({ env, canApprove: false, deps })!;
  await tool.call({ action: "look" });
  const result = await tool.call({ action: "act", lines: ["press #2"], approved: true });
  expect(text(result)).toContain("ask the owner to do this step");
  expect(calls).toEqual([]);
});

it("treats typing into a terminal as a command that needs approval", async () => {
  const { env } = setup();
  const { deps, calls } = fakeDesktop("WindowsTerminal.exe");
  const tool = createComputerTool({ env, canApprove: true, deps })!;
  const result = await tool.call({ action: "act", lines: ['type "rm -rf ~"'] });
  expect(text(result)).toContain("run");
  expect(calls).toEqual([]);
});

it("stops the batch when the owner presses Esc", async () => {
  const { env } = setup();
  const { deps, calls } = fakeDesktop();
  const tool = createComputerTool({ env, canApprove: true, deps })!;
  const result = await tool.call({ action: "act", lines: ["press ctrl+s", 'type "after"'] });
  expect(text(result)).toContain("stopped: the owner pressed Esc");
  expect(calls).toEqual(["press ctrl+s"]);
});

it("runs nothing when any line is wrong", async () => {
  const { env } = setup();
  const { deps, calls } = fakeDesktop();
  const tool = createComputerTool({ env, canApprove: true, deps })!;
  const result = await tool.call({ action: "act", lines: ["click 1 1", "dance"] });
  expect(result.isError).toBe(true);
  expect(calls).toEqual([]);
  expect(ComputerToolInputSchema.safeParse({ action: "look", shell: "x" }).success).toBe(false);
});

it("parses the grammar and classifies costs like Opensky", () => {
  expect(parseLine("double #3")).toMatchObject({ action: "click", at: { n: 3 }, count: 2 });
  expect(parseLine("press Ctrl + Shift + T")).toEqual({
    action: "press",
    keys: ["ctrl", "shift", "t"],
  });
  expect(parseLine('type #4 "a\\nb"')).toEqual({ action: "type", text: "a\nb", into: 4 });
  expect(() => parseLine('press ctrl+"')).toThrow();
  expect(cost({ action: "click", name: "Place your order" }, "chrome.exe")).toBe("pay");
  expect(cost({ action: "click", name: "Orders" }, "chrome.exe")).toBeUndefined();
  expect(cost({ action: "press", keys: "enter" }, "WhatsApp.exe")).toBe("send");
  expect(cost({ action: "press", keys: "enter" }, "SearchHost.exe")).toBe("run");
  expect(cost({ action: "press", keys: "win+r" }, "chrome.exe")).toBe("run");
  expect(cost({ action: "press", keys: "enter" }, "explorer.exe")).toBe("run");
  expect(cost({ action: "press", keys: "ctrl+a" }, "chrome.exe")).toBeUndefined();
});
