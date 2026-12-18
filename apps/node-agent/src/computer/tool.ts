import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { z } from "zod";

import { type Control, pressControl, type Snapshot, snapshot } from "./controls.js";
import { cost, type CostStep } from "./cost.js";
import { GRAMMAR, parseLine, type Step } from "./lines.js";
import { openTarget } from "./open.js";
import { captureScreen, fit } from "./screen.js";
import { type Desktop, win32 } from "./win32.js";

/**
 * Whole-desktop computer use for Noctis agents, ported from Opensky
 * (saadkamal/opensky@4c1b65e, MIT; see docs/architecture/DONOR-PORT-LEDGER.md). The runtime is
 * the planner: it looks, sends command lines, and looks again. Deterministic code owns the risk
 * check: a step Opensky would ask about stops here until the owner approves it in Noctis.
 */

export const COMPUTER_TOOL_DESCRIPTION = `See and use this Windows PC's whole primary screen with the owner's mouse and keyboard. They see it happen, and pressing Esc stops it.
{action:"look"}: a screenshot plus the window in front and its numbered buttons, links, tabs and menu items. Coordinates are screenshot pixels.
{action:"act", lines:[...]}: up to 20 lines, run in order, then a fresh look. Lines: ${GRAMMAR}.
Prefer press #N for listed buttons: it presses without moving the pointer. Fields are not listed: click them by pixels, then type. Look again after anything that changes the screen.
A step that pays, deletes, runs a command, sends, moves files or agrees to something stops with "needs the owner's approval". Tell the owner what it will do, then repeat only that act with approved:true; Noctis asks them. Never set approved on a first try.`;

export const ComputerToolInputSchema = z
  .object({
    action: z.enum(["look", "act"]),
    lines: z.array(z.string().max(2100)).min(1).max(20).optional(),
    approved: z.boolean().optional(),
  })
  .strict();

const ConfigSchema = z.object({ agents: z.boolean() });

export function readComputerConfig(env: NodeJS.ProcessEnv = process.env) {
  try {
    const home = env.NOCTIS_NODE_HOME?.trim() || join(homedir(), ".noctis");
    const config = ConfigSchema.parse(
      JSON.parse(readFileSync(join(home, "computer.json"), "utf8")),
    );
    return config.agents ? config : undefined;
  } catch {
    return undefined;
  }
}

export type ComputerDeps = {
  desktop: Pick<
    Desktop,
    "screen" | "move" | "click" | "scroll" | "type" | "press" | "escapePressed" | "front"
  >;
  capture: (screen: { width: number; height: number }) => {
    png: Buffer;
    width: number;
    height: number;
  };
  snapshot: () => Promise<Snapshot | undefined>;
  pressControl: (window: string, control: Control) => Promise<boolean>;
  open: (target: string) => Promise<void>;
  sleep: (ms: number) => Promise<unknown>;
};

const realDeps = (): ComputerDeps => ({
  desktop: win32(),
  capture: captureScreen,
  snapshot,
  pressControl,
  open: openTarget,
  sleep: (ms) => sleep(ms),
});

type Content =
  { type: "text"; text: string } | { type: "image"; data: string; mimeType: "image/png" };
type ToolResult = { content: Content[]; isError?: boolean };
const fail = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

export function createComputerTool(options: {
  env?: NodeJS.ProcessEnv;
  canApprove: boolean;
  deps?: ComputerDeps;
}) {
  const env = options.env ?? process.env;
  if (readComputerConfig(env) === undefined) return undefined;
  let deps: ComputerDeps | undefined = options.deps;
  // What the last look showed: the numbering of #N and the screenshot scale.
  let seen: Snapshot | undefined;

  const scale = () => {
    const screen = deps!.desktop.screen();
    return screen.width / fit(screen.width, screen.height).width;
  };
  const toScreen = (x: number, y: number) => {
    const k = scale();
    return { x: Math.round(x * k), y: Math.round(y * k) };
  };
  const centre = (c: Control) => ({
    x: Math.floor(c.x + c.width / 2),
    y: Math.floor(c.y + c.height / 2),
  });
  const control = (n: number) => {
    const found = seen?.controls[n - 1];
    if (!found) throw new Error(`no control #${n}; look first`);
    return found;
  };
  const under = (p: { x: number; y: number }) =>
    seen?.controls.find(
      (c) => p.x >= c.x && p.x < c.x + c.width && p.y >= c.y && p.y < c.y + c.height,
    );

  async function look(head: string[] = []): Promise<ToolResult> {
    const d = deps!;
    const shot = d.capture(d.desktop.screen());
    seen = await d.snapshot();
    const k = scale();
    const px = (v: number) => Math.round(v / k);
    const front = d.desktop.front();
    const lines = [
      ...head,
      `in front: ${front.app || "unknown"}${front.title ? ` "${front.title.slice(0, 120)}"` : ""}`,
      `screenshot ${shot.width}x${shot.height}`,
      seen && seen.controls.length > 0
        ? "controls:"
        : "no listed controls in this window; use pixel lines",
      ...(seen?.controls ?? []).map(
        (c, i) =>
          `#${i + 1} ${c.role} ${JSON.stringify(c.name.slice(0, 80))} at ${px(c.x)},${px(c.y)} ${px(c.width)}x${px(c.height)}`,
      ),
    ];
    return {
      content: [
        { type: "text", text: lines.join("\n") },
        { type: "image", data: shot.png.toString("base64"), mimeType: "image/png" },
      ],
    };
  }

  /** What a step would press or send, for the risk check. */
  function costStep(step: Step): CostStep | undefined {
    if (step.action === "click") {
      const item = "n" in step.at ? control(step.at.n) : under(toScreen(step.at.x, step.at.y));
      return { action: step.count > 1 ? "double_click" : "click", name: item?.name };
    }
    if (step.action === "press") return { action: "press", keys: step.keys.join("+") };
    if (step.action === "type") return { action: "type", text: step.text };
    return undefined;
  }

  async function run(step: Step) {
    const d = deps!;
    switch (step.action) {
      case "click": {
        if ("n" in step.at) {
          const c = control(step.at.n);
          // A listed button is pressed by UI Automation: the pointer stays with the owner.
          if (step.count === 1 && step.button === "left" && (await d.pressControl(seen!.window, c)))
            return;
          d.desktop.click(centre(c), step.button, step.count);
          return;
        }
        d.desktop.click(toScreen(step.at.x, step.at.y), step.button, step.count);
        return;
      }
      case "move": {
        const p = toScreen(step.x, step.y);
        d.desktop.move(p.x, p.y);
        return;
      }
      case "scroll":
        d.desktop.scroll(toScreen(step.x, step.y), step.notches * 120);
        return;
      case "type":
        if (step.into !== undefined) {
          d.desktop.click(centre(control(step.into)), "left", 1);
          await d.sleep(120);
        }
        d.desktop.type(step.text);
        return;
      case "press":
        d.desktop.press(step.keys);
        if (step.keys.join("+") === "escape") d.desktop.escapePressed(); // ours, not the owner's
        return;
      case "wait":
        await d.sleep(step.ms);
        return;
      case "open":
        await d.open(step.target);
        await d.sleep(1_200);
    }
  }

  return {
    async call(input: unknown): Promise<ToolResult> {
      if (readComputerConfig(env) === undefined)
        return fail("computer use is turned off on this PC");
      const parsed = ComputerToolInputSchema.safeParse(input);
      if (!parsed.success) return fail('expected {action:"look"} or {action:"act", lines}');
      try {
        deps ??= realDeps();
        if (parsed.data.action === "look") return await look();
        const { lines = [], approved = false } = parsed.data;
        if (lines.length === 0) return fail("act needs lines");
        const steps: Step[] = [];
        for (const line of lines) {
          try {
            steps.push(parseLine(line));
          } catch (error) {
            return fail(`nothing ran. "${line}": ${(error as Error).message}. Lines: ${GRAMMAR}`);
          }
        }
        const report: string[] = [];
        deps.desktop.escapePressed(); // forget presses from before this batch
        for (const [i, step] of steps.entries()) {
          if (deps.desktop.escapePressed()) {
            report.push("stopped: the owner pressed Esc");
            break;
          }
          const check = costStep(step);
          const risk = check && cost(check, deps.desktop.front().app);
          if (risk && !(approved && options.canApprove)) {
            const what = "name" in check && check.name ? ` (${JSON.stringify(check.name)})` : "";
            report.push(
              options.canApprove
                ? `"${lines[i]}" needs the owner's approval: ${risk}${what}. Nothing after it ran. Tell the owner, then repeat from this line with approved:true.`
                : `"${lines[i]}" would ${risk}${what}. This runtime cannot ask the owner: ask the owner to do this step themselves.`,
            );
            break;
          }
          await run(step);
          report.push(`${lines[i]}: done`);
          await deps.sleep(80);
        }
        await deps.sleep(400);
        return await look(report);
      } catch (error) {
        return fail(`computer: ${(error as Error).message}`);
      }
    },
  };
}
