import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { type ComputerElement, type ComputerSession, startComputer } from "./brain.js";

export const COMPUTER_TOOL_DESCRIPTION = `Use one running Windows app on this PC through Freefall in background mode: the owner's pointer never moves and they can keep working. Esc twice on the keyboard stops it.
{action:"start", app, task}: app is the executable name of a running, visible app (notepad, chrome, Code); open it first if needed. Returns a screenshot and the app's numbered accessibility elements.
{action:"act", lines:[...]}: up to 20 command lines, run in order, then a fresh screenshot and element table. Prefer elements: press #N, type #N "text", focus #N. Pixel lines use screenshot coordinates: click X Y [right] [x2], double X Y, scroll X Y DX DY, type "text", press KEY[+KEY] (ctrl+s, enter), wait MS.
{action:"look"}: the newest screenshot and elements without acting. {action:"stop", summary}: end the session.
Check the screenshot after each act. Stop and ask the owner before anything that sends, posts, pays, signs up or deletes.`;

export const ComputerToolInputSchema = z
  .object({
    action: z.enum(["start", "look", "act", "stop"]),
    app: z.string().trim().min(1).max(80).optional(),
    task: z.string().trim().min(1).max(500).optional(),
    lines: z.array(z.string().max(1200)).min(1).max(20).optional(),
    summary: z.string().max(300).optional(),
  })
  .strict();

const ConfigSchema = z.object({ agents: z.boolean(), binary: z.string().min(1) });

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

type Content =
  { type: "text"; text: string } | { type: "image"; data: string; mimeType: "image/jpeg" };
type ToolResult = { content: Content[]; isError?: boolean };

const fail = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

function describe(element: ComputerElement): string {
  const name = element.title ?? element.label ?? element.placeholder ?? "";
  const value =
    element.value === undefined ? "" : ` value=${JSON.stringify(element.value.slice(0, 80))}`;
  return `#${element.n} ${element.role}${name ? ` ${JSON.stringify(name.slice(0, 80))}` : ""}${value} at ${element.x},${element.y} ${element.w}x${element.h}`;
}

function observation(view: ReturnType<ComputerSession["look"]>, head: string[] = []): ToolResult {
  const elements = view.elements.filter((e) => e.n !== undefined);
  const lines = [
    ...head,
    ...view.log,
    view.ended ? `session ended: ${view.failure ?? "stopped"}` : "",
    view.frame
      ? `screenshot ${view.frame.width}x${view.frame.height} (frame ${view.frame.seq})`
      : "no screenshot yet",
    elements.length > 0
      ? `elements (${view.table}):`
      : "no accessibility elements; use pixel lines",
    ...elements.slice(0, 200).map(describe),
  ].filter((line) => line !== "");
  const content: Content[] = [{ type: "text", text: lines.join("\n") }];
  if (view.frame)
    content.push({
      type: "image",
      data: view.frame.jpeg.toString("base64"),
      mimeType: "image/jpeg",
    });
  return { content };
}

export function createComputerTool(options: { env?: NodeJS.ProcessEnv } = {}) {
  const env = options.env ?? process.env;
  if (readComputerConfig(env) === undefined) return undefined;
  // ponytail: one session per runtime process; a second app means stop, then start.
  let session: ComputerSession | undefined;

  return {
    async call(input: unknown): Promise<ToolResult> {
      const config = readComputerConfig(env);
      if (config === undefined) {
        await session?.stop("disabled");
        session = undefined;
        return fail("computer use is turned off on this PC");
      }
      const parsed = ComputerToolInputSchema.safeParse(input);
      if (!parsed.success) return fail("expected {action:start|look|act|stop} with its fields");
      const args = parsed.data;
      try {
        switch (args.action) {
          case "start": {
            if (args.app === undefined || args.task === undefined)
              return fail("start needs app and task");
            await session?.stop("replaced");
            let stderr = "";
            session = undefined;
            session = await startComputer({
              task: args.task,
              app: args.app,
              launch: ({ env: extra, args: argv }) => {
                const child = spawn(config.binary, argv, {
                  env: { ...process.env, ...extra },
                  windowsHide: true,
                  stdio: ["ignore", "ignore", "pipe"],
                });
                child.stderr.on(
                  "data",
                  (chunk: Buffer) => (stderr = (stderr + chunk.toString("utf8")).slice(-800)),
                );
                return {
                  kill: () => child.kill(),
                  exited: new Promise((resolve) => {
                    child.on("exit", resolve);
                    child.on("error", () => resolve(null));
                  }),
                };
              },
            }).catch((error: Error) => {
              throw new Error(`${error.message}${stderr ? `\n${stderr.trim()}` : ""}`);
            });
            return observation(session.look(), [`started in ${args.app}`]);
          }
          case "look":
            return session ? observation(session.look()) : fail("no computer session; start one");
          case "act": {
            if (!session) return fail("no computer session; start one");
            if (args.lines === undefined) return fail("act needs lines");
            const done = await session.act(args.lines);
            return observation(
              done,
              done.results.map(
                (r, i) => `${args.lines![i]}: ${r.ok ? "ok" : `failed (${r.error})`}`,
              ),
            );
          }
          case "stop":
            await session?.stop(args.summary);
            session = undefined;
            return { content: [{ type: "text", text: "stopped" }] };
        }
      } catch (error) {
        return fail(`computer: ${(error as Error).message}`);
      }
    },
  };
}
