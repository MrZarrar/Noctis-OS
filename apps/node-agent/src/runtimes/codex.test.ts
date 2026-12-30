import { EventEmitter } from "node:events";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import type { RuntimeAnswer, RuntimeAsk, RuntimeItem, RuntimeTurnPayload } from "@noctis/contracts";
import type { SteerDelivery } from "@noctis/contracts";
import { RuntimeItemSchema, RuntimeTurnEvidenceSchema } from "@noctis/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RuntimeSink, RuntimeTurnInput, RuntimeUpload } from "./Runtime.js";
import { ApprovalTimedOut } from "./Runtime.js";
import type { CodexSpawn, SpawnedChild } from "./codex.js";
import { NOCTIS_CODEX_RULES } from "./codex-rules.js";
import { createCodexRuntime } from "./codex.js";
import type { JsonRpcClient } from "./jsonrpc.js";
import { JsonRpcError, createJsonRpcClient } from "./jsonrpc.js";

const ROOTS = { cwd: "C:\\work", writable: ["C:\\work"], readable: ["C:\\ref"], localOnly: false };
const TURN_ID = "turn-1";

function payload(overrides: Partial<RuntimeTurnPayload> = {}): RuntimeTurnPayload {
  return {
    threadId: "0199a000-0000-7000-8000-0000000000e1",
    identityId: "vesper",
    model: { providerId: "codex", model: "gpt-5.5" },
    userMessageId: "0199a000-0000-7000-8000-0000000000e2",
    prompt: "say hello",
    primaryRootGrantId: "w",
    objectiveActive: false,
    ...overrides,
  };
}

interface Recorded {
  sink: RuntimeSink;
  items: RuntimeItem[];
  deltas: Array<[string, string]>;
  asks: Array<Omit<RuntimeAsk, "askId">>;
  uploads: RuntimeUpload[];
}

function recorder(decision: RuntimeAnswer["decision"] = "allow"): Recorded {
  const recorded: Recorded = {
    items: [],
    deltas: [],
    asks: [],
    uploads: [],
    sink: undefined as never,
  };

  recorded.sink = {
    item: (item) => recorded.items.push(RuntimeItemSchema.parse(item)),
    delta: (itemId, text) => recorded.deltas.push([itemId, text]),
    ask: (ask) => {
      recorded.asks.push(ask);

      return Promise.resolve({
        askId: "0199a000-0000-7000-8000-0000000000a5",
        decision,
        approvalId: "0199a000-0000-7000-8000-0000000000a6",
      });
    },
    delegate: () => Promise.reject(new Error("no delegation expected")),
    upload: (output) => {
      recorded.uploads.push(output);

      return Promise.resolve(UPLOADED);
    },
  };

  return recorded;
}

const UPLOADED = "0199a000-0000-7000-8000-0000000000f1";

class FakeChild extends EventEmitter implements SpawnedChild {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  exitCode: number | null = null;
  killed = false;

  kill(): boolean {
    this.killed = true;
    this.exitCode = this.exitCode ?? 1;
    this.emit("exit", null, "SIGTERM");

    return true;
  }
}

interface Spawned {
  file: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  child: FakeChild;
  /** What the runtime sent, by method. */
  requests: Map<string, unknown[]>;
  threadId: string;
}

interface Scenario {
  /** Runs once `turn/start` has been answered. */
  turn(server: JsonRpcClient, spawned: Spawned): Promise<void>;
  resume?: "ok" | "fail";
  /** What `thread/list` answers. */
  threads?: unknown[];
  /** The thread `thread/read` and `thread/turns/list` describe. */
  history?: { cwd: string; turns: unknown[] };
  /** What `config/read` answers; absent, the request fails as an older app-server's would. */
  config?: unknown;
}

function turnCompleted(spawned: Spawned, status: string): unknown {
  return { threadId: spawned.threadId, turn: { id: TURN_ID, status, error: null } };
}

function itemNotification(spawned: Spawned, item: Record<string, unknown>): unknown {
  return { threadId: spawned.threadId, turnId: TURN_ID, item, startedAtMs: 0, completedAtMs: 0 };
}

/**
 * A scripted app-server behind an injected spawn: the same JSON-RPC peer the
 * runtime uses, wired crosswise onto the fake child's stdio.
 */
function fakeAppServer(scenario: Scenario): { spawn: CodexSpawn; spawned: Spawned[] } {
  const spawned: Spawned[] = [];

  const spawn: CodexSpawn = (file, args, options) => {
    const child = new FakeChild();
    const server = createJsonRpcClient({ input: child.stdin, output: child.stdout });
    const record: Spawned = {
      file,
      args: [...args],
      cwd: options.cwd,
      env: options.env,
      child,
      requests: new Map(),
      threadId: "thread-1",
    };

    spawned.push(record);

    server.onRequest((method, params) => {
      record.requests.set(method, [...(record.requests.get(method) ?? []), params]);

      switch (method) {
        case "initialize":
          return Promise.resolve({ userAgent: "fake" });
        case "config/read":
          return scenario.config === undefined
            ? Promise.reject(new JsonRpcError(-32601, method))
            : Promise.resolve({ config: scenario.config, origins: {}, layers: null });
        case "thread/start":
          return Promise.resolve({ thread: { id: record.threadId } });
        case "thread/resume":
          if (scenario.resume === "fail") {
            return Promise.reject(new JsonRpcError(-32001, "no such thread"));
          }

          record.threadId = (params as { threadId: string }).threadId;

          return Promise.resolve({ thread: { id: record.threadId } });
        case "thread/fork":
          record.threadId = "thread-fork";

          return Promise.resolve({ thread: { id: record.threadId } });
        case "account/rateLimits/read":
          return Promise.resolve({
            rateLimits: {
              limitId: "codex",
              primary: { usedPercent: 14, windowDurationMins: 300, resetsAt: 1_792_435_888 },
              secondary: { usedPercent: 10, windowDurationMins: 10_080, resetsAt: 1_793_003_158 },
              planType: "plus",
            },
          });
        case "thread/list":
          return Promise.resolve({ data: scenario.threads ?? [], nextCursor: null });
        case "thread/read":
          return Promise.resolve({
            thread: { id: (params as { threadId: string }).threadId, cwd: scenario.history?.cwd },
          });
        case "thread/turns/list":
          return Promise.resolve({ data: scenario.history?.turns ?? [], nextCursor: null });
        case "turn/start":
          setTimeout(() => void scenario.turn(server, record), 0);

          return Promise.resolve({ turn: { id: TURN_ID } });
        case "turn/steer":
          return Promise.resolve({ turnId: TURN_ID });
        case "turn/interrupt":
          setTimeout(
            () => server.notify("turn/completed", turnCompleted(record, "interrupted")),
            0,
          );

          return Promise.resolve({});
        default:
          return Promise.reject(new JsonRpcError(-32601, method));
      }
    });

    return child;
  };

  return { spawn, spawned };
}

let scratch: string;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "noctis-codex-"));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function runtime(scenario: Scenario, command = "C:\\bin\\codex.exe", idleMs?: number) {
  const fake = fakeAppServer(scenario);

  return {
    ...fake,
    runtime: createCodexRuntime({
      command,
      spawn: fake.spawn,
      proposalsDir: join(scratch, "proposals"),
      codexHome: join(scratch, "codex-home"),
      mcpEntry: "C:\\noctis\\dist\\noctis-mcp.js",
      ...(idleMs === undefined ? {} : { idleMs }),
    }),
  };
}

function input(
  overrides: Partial<RuntimeTurnPayload> = {},
  signal = new AbortController().signal,
): RuntimeTurnInput {
  return { payload: payload(overrides), roots: ROOTS, env: { PATH: "C:\\bin" }, signal };
}

/** The full happy path: a message, an approved command, an approved edit, a tool call, a proposal. */
const HAPPY: Scenario = {
  async turn(server, spawned) {
    server.notify(
      "item/started",
      itemNotification(spawned, { type: "agentMessage", id: "m1", text: "" }),
    );
    server.notify("item/agentMessage/delta", {
      threadId: spawned.threadId,
      turnId: TURN_ID,
      itemId: "m1",
      delta: "Hel",
    });
    server.notify("item/agentMessage/delta", {
      threadId: spawned.threadId,
      turnId: TURN_ID,
      itemId: "m1",
      delta: "lo",
    });
    server.notify(
      "item/completed",
      itemNotification(spawned, { type: "agentMessage", id: "m1", text: "Hello" }),
    );

    server.notify(
      "item/started",
      itemNotification(spawned, {
        type: "commandExecution",
        id: "c1",
        command: "echo hi",
        cwd: "C:\\work",
        status: "inProgress",
      }),
    );

    const command = (await server.request("item/commandExecution/requestApproval", {
      threadId: spawned.threadId,
      turnId: TURN_ID,
      itemId: "c1",
      command: "echo hi",
      cwd: "C:\\work",
    })) as { decision: string };

    server.notify(
      "item/completed",
      itemNotification(spawned, {
        type: "commandExecution",
        id: "c1",
        command: "echo hi",
        cwd: "C:\\work",
        status: command.decision === "accept" ? "completed" : "declined",
        aggregatedOutput: command.decision === "accept" ? "hi\n" : null,
        exitCode: command.decision === "accept" ? 0 : null,
      }),
    );

    const changes = [{ path: "C:\\work\\a.ts", kind: { type: "add" }, diff: "+1" }];

    server.notify(
      "item/started",
      itemNotification(spawned, { type: "fileChange", id: "f1", changes, status: "inProgress" }),
    );

    await server.request("item/fileChange/requestApproval", {
      threadId: spawned.threadId,
      turnId: TURN_ID,
      itemId: "f1",
    });

    server.notify(
      "item/completed",
      itemNotification(spawned, { type: "fileChange", id: "f1", changes, status: "completed" }),
    );
    server.notify(
      "item/completed",
      itemNotification(spawned, {
        type: "mcpToolCall",
        id: "t1",
        server: "noctis",
        tool: "noctis_propose_objective",
        status: "completed",
        arguments: { title: "x" },
        result: { content: [{ type: "text", text: "recorded" }] },
      }),
    );
    server.notify(
      "item/completed",
      itemNotification(spawned, { type: "reasoning", id: "r1", summary: [], content: [] }),
    );
    server.notify("thread/tokenUsage/updated", {
      threadId: spawned.threadId,
      turnId: TURN_ID,
      tokenUsage: {
        total: { totalTokens: 17, inputTokens: 12, outputTokens: 5 },
        last: { totalTokens: 17, inputTokens: 12, outputTokens: 5 },
      },
    });

    // The model's MCP tool wrote a proposal; the runtime tails the file named in the MCP args.
    const mcpArgs = JSON.parse(
      spawned.args.find((arg) => arg.startsWith("mcp_servers.noctis.args="))?.slice(24) ?? "[]",
    ) as string[];

    appendFileSync(
      mcpArgs[mcpArgs.indexOf("--proposals") + 1] ?? "",
      `${JSON.stringify({ kind: "objective", title: "Suggested", intent: "later" })}\n`,
    );

    server.notify("turn/completed", turnCompleted(spawned, "completed"));
  },
};

describe("the Codex App Server runtime", () => {
  describe("a usage limit", () => {
    const hit = (info: unknown): Scenario => ({
      async turn(server, spawned) {
        server.notify("account/rateLimits/updated", {
          rateLimits: {
            limitId: "codex",
            primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1_798_000_000 },
            secondary: { usedPercent: 40, windowDurationMins: 10_080, resetsAt: 1_798_500_000 },
          },
        });
        server.notify("turn/completed", {
          threadId: spawned.threadId,
          turn: {
            id: TURN_ID,
            status: "failed",
            error: { message: "You've hit your usage limit", codexErrorInfo: info },
          },
        });
      },
    });

    it("reports when the window that ran out resets", async () => {
      const { runtime: codex } = runtime(hit("usageLimitExceeded"));

      await expect(codex.turn(input(), recorder().sink)).resolves.toMatchObject({
        stoppedReason: "failed",
        limitHit: { resetsAt: new Date(1_798_000_000_000).toISOString(), window: "five_hour" },
      });
    });

    it("says nothing about a limit when the turn failed for another reason", async () => {
      const { runtime: codex } = runtime(hit("serverOverloaded"));

      expect(await codex.turn(input(), recorder().sink)).not.toHaveProperty("limitHit");
    });
  });

  it("shares a lights session across MCP children for this node lifetime and preserves an explicit session", async () => {
    const first = runtime(HAPPY);
    const second = runtime(HAPPY);
    const explicit = runtime(HAPPY);
    const session = "0199a000-0000-7000-8000-0000000000ff";
    const turn = input();
    turn.env = { ...turn.env, NOCTIS_NODE_HOME: scratch };
    try {
      await first.runtime.turn(turn, recorder().sink);
      await second.runtime.turn(turn, recorder().sink);
      await explicit.runtime.turn(
        { ...turn, env: { ...turn.env, NOCTIS_LIGHTS_SESSION: session } },
        recorder().sink,
      );
      const sessionArg = (spawned: Spawned[]) =>
        spawned[0]?.args.find((arg) =>
          arg.startsWith("mcp_servers.noctis.env.NOCTIS_LIGHTS_SESSION="),
        );
      expect(sessionArg(first.spawned)).toEqual(
        expect.stringMatching(/^mcp_servers\.noctis\.env\.NOCTIS_LIGHTS_SESSION="[a-f0-9-]{36}"$/),
      );
      expect(sessionArg(second.spawned)).toBe(sessionArg(first.spawned));
      expect(sessionArg(explicit.spawned)).toBe(
        `mcp_servers.noctis.env.NOCTIS_LIGHTS_SESSION=${JSON.stringify(session)}`,
      );
    } finally {
      await first.runtime.close?.();
      await second.runtime.close?.();
      await explicit.runtime.close?.();
    }
  });
  it("forwards node home and the secrets base directory to the Noctis MCP child", async () => {
    const { runtime: codex, spawned } = runtime(HAPPY);
    const turn = input();
    turn.env = {
      PATH: "C:\\bin",
      NOCTIS_NODE_HOME: scratch,
      LOCALAPPDATA: "C:\\local-app-data",
      OPENAI_API_KEY: "must-not-leak",
    };
    await codex.turn(turn, recorder().sink);
    expect(spawned[0]?.args).toEqual(
      expect.arrayContaining([
        `mcp_servers.noctis.env.NOCTIS_NODE_HOME=${JSON.stringify(scratch)}`,
        `mcp_servers.noctis.env.LOCALAPPDATA=${JSON.stringify("C:\\local-app-data")}`,
      ]),
    );
    expect(spawned[0]?.args.join(" ")).not.toContain("must-not-leak");
    await codex.close?.();
  });
  it("passes the owner's effort choice to turn/start", async () => {
    const { runtime: codex, spawned } = runtime(HAPPY);
    await codex.turn(
      input({ model: { providerId: "codex", model: "gpt-6.1-sol", effort: "low" } }),
      recorder().sink,
    );
    expect(spawned[0]?.requests.get("turn/start")?.[0]).toMatchObject({ effort: "low" });
  });
  it("uses agent activity kinds for lifecycle and keeps collaboration tool status separate", async () => {
    const r = recorder();
    await runtime({
      turn(server, spawned) {
        for (const [id, kind, phase] of [
          ["start-event", "started", "completed"],
          ["interaction-event", "interacted", "completed"],
          ["done-event", "completed", "started"],
          ["interrupted-event", "interrupted", "started"],
        ]) {
          server.notify(
            `item/${phase}`,
            itemNotification(spawned, {
              type: "subAgentActivity",
              id,
              kind,
              agentThreadId: "agent-thread",
              agentPath: "/root/review",
            }),
          );
        }
        for (const status of ["completed", "failed", "interrupted"]) {
          server.notify(
            "item/completed",
            itemNotification(spawned, {
              type: "collabAgentToolCall",
              id: `tool-${status}`,
              tool: "spawnAgent",
              status,
            }),
          );
        }
        server.notify("turn/completed", turnCompleted(spawned, "completed"));
        return Promise.resolve();
      },
    }).runtime.turn(input(), r.sink);
    expect(r.items.map((item) => [item.itemId, item.kind, item.status])).toEqual([
      ["agent:agent-thread", "sub_agent", "in_progress"],
      ["interaction-event", "tool_call", "completed"],
      ["agent:agent-thread", "sub_agent", "completed"],
      ["agent:agent-thread", "sub_agent", "failed"],
      ["tool-completed", "tool_call", "completed"],
      ["tool-failed", "tool_call", "failed"],
      ["tool-interrupted", "tool_call", "failed"],
    ]);
    expect(
      r.items
        .filter((item) => item.kind === "sub_agent")
        .every((item) => item.label === "/root/review"),
    ).toBe(true);
  });
  describe("noctis_delegate", () => {
    const args = {
      runtime: "claude" as const,
      model: "claude-opus-5-5",
      prompt: "Inspect the other PC",
      node: "work-pc",
      threadId: "0199a000-0000-7000-8000-0000000000d1",
    };
    const result = {
      delegationId: "0199a000-0000-7000-8000-0000000000d2",
      outcome: "completed" as const,
      threadId: args.threadId,
      reply: "Ready",
      outputs: [{ mediaType: "image/png", attachmentId: UPLOADED }],
    };

    function calling(arguments_: unknown, outcomes: unknown[], tool = "noctis_delegate"): Scenario {
      return {
        async turn(server, spawned) {
          outcomes.push(
            await server
              .request("item/tool/call", {
                threadId: spawned.threadId,
                turnId: TURN_ID,
                callId: "delegate-1",
                tool,
                arguments: arguments_,
              })
              .catch((error: unknown) => error),
          );
          server.notify("turn/completed", turnCompleted(spawned, "completed"));
        },
      };
    }

    it("advertises the shared delegation input on new threads and opts into dynamic tools", async () => {
      const { runtime: codex, spawned } = runtime(HAPPY);
      await codex.turn(input(), recorder().sink);

      expect(spawned[0]?.requests.get("initialize")).toEqual([
        expect.objectContaining({ capabilities: { experimentalApi: true } }),
      ]);
      expect(spawned[0]?.requests.get("thread/start")).toEqual([
        expect.objectContaining({
          dynamicTools: [
            {
              type: "function",
              name: "noctis_delegate",
              description: expect.stringContaining("wait for its answer") as string,
              inputSchema: expect.objectContaining({
                type: "object",
                required: ["runtime", "prompt"],
                additionalProperties: false,
                properties: {
                  runtime: expect.objectContaining({
                    enum: ["codex", "claude", "hermes", "local"],
                  }) as unknown,
                  prompt: expect.objectContaining({ minLength: 1, maxLength: 20_000 }) as unknown,
                  model: expect.objectContaining({
                    type: "string",
                    description: expect.stringContaining("task size") as string,
                  }) as unknown,
                  threadId: expect.any(Object) as unknown,
                  node: expect.any(Object) as unknown,
                },
              }) as unknown,
            },
          ],
        }),
      ]);
    });

    it("waits for the current sink and returns the same result text on reused and resumed turns", async () => {
      const outcomes: unknown[] = [];
      const delegations: unknown[] = [];
      const { runtime: codex, spawned } = runtime(calling(args, outcomes));
      let release!: (value: typeof result) => void;
      let entered!: () => void;
      const delegated = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const first = recorder();
      first.sink.delegate = (delegation) => {
        delegations.push(delegation);
        entered();
        return new Promise((resolve) => {
          release = resolve;
        });
      };
      const turn = codex.turn(input(), first.sink);
      await delegated;
      expect(outcomes).toEqual([]);
      release(result);
      const evidence = await turn;

      const next = recorder();
      next.sink.delegate = (delegation) => {
        delegations.push(delegation);
        return Promise.resolve(result);
      };
      await codex.turn(input({ sessionRef: evidence.sessionRef }), next.sink);
      expect(spawned).toHaveLength(1);
      spawned[0]?.child.kill();
      await codex.turn(input({ sessionRef: evidence.sessionRef }), next.sink);
      expect(spawned[1]?.requests.get("thread/resume")).toEqual([
        expect.objectContaining({ threadId: evidence.sessionRef }),
      ]);
      expect(delegations).toEqual([args, args, args]);
      expect(outcomes).toEqual(
        Array.from({ length: 3 }, () => ({
          contentItems: [
            {
              type: "inputText",
              text: JSON.stringify({
                outcome: result.outcome,
                threadId: result.threadId,
                reply: result.reply,
                outputs: result.outputs,
              }),
            },
          ],
          success: true,
        })),
      );
      await codex.close?.();
    });

    it.each(["failed", "refused"] as const)(
      "returns a %s delegation as an error result",
      async (outcome) => {
        const outcomes: unknown[] = [];
        const r = recorder();
        r.sink.delegate = () => Promise.resolve({ ...result, outcome, reason: "unavailable" });
        await runtime(calling(args, outcomes)).runtime.turn(input(), r.sink);
        expect(outcomes).toEqual([
          {
            contentItems: [
              {
                type: "inputText",
                text: JSON.stringify({
                  outcome,
                  threadId: result.threadId,
                  reply: result.reply,
                  outputs: result.outputs,
                  reason: "unavailable",
                }),
              },
            ],
            success: false,
          },
        ]);
      },
    );

    it.each([new Error("disconnected"), "disconnected"])(
      "returns a thrown delegation failure as tool text (%s)",
      async (error) => {
        const outcomes: unknown[] = [];
        const r = recorder();
        r.sink.delegate = vi.fn<RuntimeSink["delegate"]>().mockRejectedValue(error);
        await runtime(calling(args, outcomes)).runtime.turn(input(), r.sink);
        expect(outcomes).toEqual([
          {
            contentItems: [
              {
                type: "inputText",
                text: `delegation did not finish: ${error instanceof Error ? error.message : "unknown"}`,
              },
            ],
            success: false,
          },
        ]);
      },
    );

    it.each([
      { ...args, prompt: "" },
      { ...args, runtime: "unknown" },
      { ...args, threadId: "not-a-uuid" },
      { ...args, delegationId: result.delegationId },
    ])("rejects invalid delegation arguments before calling the sink (%j)", async (invalid) => {
      const outcomes: unknown[] = [];
      let called = false;
      const r = recorder();
      r.sink.delegate = () => {
        called = true;
        return Promise.resolve(result);
      };
      await runtime(calling(invalid, outcomes)).runtime.turn(input(), r.sink);
      expect(called).toBe(false);
      expect(outcomes).toEqual([
        expect.objectContaining({
          success: false,
          contentItems: [expect.objectContaining({ type: "inputText" })],
        }),
      ]);
    });

    it("refuses an unknown dynamic tool without delegating", async () => {
      const outcomes: unknown[] = [];
      await runtime(calling(args, outcomes, "other_tool")).runtime.turn(input(), recorder().sink);
      expect(outcomes).toEqual([expect.objectContaining({ code: -32601 })]);
    });
  });

  it("advertises every proposable kind through the stdio MCP used by Codex", async () => {
    const directory = mkdtempSync(join(tmpdir(), "noctis-panel-tools-"));
    const client = new Client({ name: "panel-description-test", version: "1" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        fileURLToPath(new URL("../../dist/noctis-mcp.js", import.meta.url)),
        "--proposals",
        join(directory, "proposals.jsonl"),
      ],
      stderr: "pipe",
    });
    try {
      await client.connect(transport);
      const tools = await client.listTools();
      for (const kind of ["reminder", "task", "note", "task_action"])
        expect(tools.tools.some((tool) => tool.name === `noctis_propose_${kind}`)).toBe(true);
      for (const [kind, args] of [
        ["reminder", { text: "Tax", trigger: null }],
        [
          "task",
          {
            name: "Review",
            prompt: "Review repo",
            model: { providerId: "codex", model: "gpt-5.4" },
            nodeId: "0199a000-0000-7000-8000-0000000000e1",
            rootGrantId: "repo",
            trigger: {
              kind: "at_pc",
              nodeId: "0199a000-0000-7000-8000-0000000000e1",
              repeat: false,
            },
          },
        ],
        ["note", { title: "Thought", body: "Keep this" }],
        ["task_action", { taskId: "0199a000-0000-7000-8000-0000000000e1", action: "run_now" }],
      ] as const) {
        const captured = await client.callTool({ name: `noctis_propose_${kind}`, arguments: args });
        expect(captured.isError).not.toBe(true);
        expect(
          JSON.parse(
            readFileSync(join(directory, "proposals.jsonl"), "utf8").trim().split("\n").at(-1)!,
          ),
        ).toMatchObject({ kind, ...args });
      }
      const description = tools.tools.find(
        (tool) => tool.name === "noctis_propose_surface",
      )?.description;
      for (const kind of [
        "document",
        "list",
        "detail",
        "evidence",
        "attention",
        "timeline",
        "verification",
      ])
        expect(description).toContain(kind);
    } finally {
      await client.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
  it("hands a generated image to the core before the turn ends, and records it as an output", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7]);
    const { runtime: codex } = runtime({
      turn(server, spawned) {
        server.notify(
          "item/completed",
          itemNotification(spawned, {
            type: "imageGeneration",
            id: "ig_1",
            status: "completed",
            result: png.toString("base64"),
            savedPath: "C:\\Users\\o\\.codex\\generated_images\\s\\ig_1.png",
          }),
        );
        server.notify("turn/completed", turnCompleted(spawned, "completed"));

        return Promise.resolve();
      },
    });
    const r = recorder();
    const evidence = await codex.turn(input(), r.sink);

    expect(evidence.stoppedReason).toBe("completed");
    expect(r.uploads).toEqual([
      { filename: "ig_1.png", mediaType: "image/png", bytes: new Uint8Array(png) },
    ]);
    expect(r.items).toEqual([
      {
        itemId: "ig_1",
        kind: "output",
        status: "completed",
        mediaType: "image/png",
        path: "C:\\Users\\o\\.codex\\generated_images\\s\\ig_1.png",
        attachmentId: UPLOADED,
      },
    ]);
    await codex.close?.();
  });

  it("reads a generated image far larger than a megabyte, as real ones are", async () => {
    const png = Buffer.alloc(3 * 1024 * 1024, 7);

    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    const { runtime: codex } = runtime({
      turn(server, spawned) {
        server.notify(
          "item/completed",
          itemNotification(spawned, {
            type: "imageGeneration",
            id: "ig_big",
            status: "completed",
            result: png.toString("base64"),
          }),
        );
        server.notify(
          "item/completed",
          itemNotification(spawned, { type: "agentMessage", id: "m1", text: "Done." }),
        );
        server.notify("turn/completed", turnCompleted(spawned, "completed"));

        return Promise.resolve();
      },
    });
    const r = recorder();
    const evidence = await codex.turn(input(), r.sink);

    expect(evidence).toMatchObject({ stoppedReason: "completed", finalText: "Done." });
    expect(r.uploads[0]?.bytes.length).toBe(png.length);
    await codex.close?.();
  });

  it("fails the turn, rather than wait forever, when the app-server sends what cannot be read", async () => {
    const fake = fakeAppServer({
      turn(server, spawned) {
        server.notify(
          "item/completed",
          itemNotification(spawned, { type: "agentMessage", id: "m1", text: "x".repeat(4096) }),
        );

        return Promise.resolve();
      },
    });
    const codex = createCodexRuntime({
      command: "C:\\bin\\codex.exe",
      spawn: fake.spawn,
      proposalsDir: join(scratch, "proposals"),
      codexHome: join(scratch, "codex-home"),
      mcpEntry: "C:\\noctis\\dist\\noctis-mcp.js",
      maxMessageBytes: 2048,
    });

    await expect(codex.turn(input(), recorder().sink)).rejects.toThrow(/exceeded 2048 bytes/);
    await codex.close?.();
  });

  it("THE GATE: hands the owner's mid-turn message to the running turn with turn/steer", async () => {
    let steer: ((text: string) => SteerDelivery | Promise<SteerDelivery>) | undefined;
    let accepted: SteerDelivery | undefined;
    const { runtime: codex, spawned } = runtime({
      async turn(server, record) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        accepted = await steer?.("use the blue one");
        server.notify("turn/completed", turnCompleted(record, "completed"));
      },
    });
    const recorded = recorder();
    recorded.sink.steerable = (handler) => {
      steer = handler;
    };

    await codex.turn(input(), recorded.sink);

    expect(accepted).toBe(true);
    expect(spawned[0]?.requests.get("turn/steer")).toEqual([
      {
        threadId: "thread-1",
        expectedTurnId: TURN_ID,
        input: [{ type: "text", text: "use the blue one", text_elements: [] }],
      },
    ]);
    expect(await steer?.("too late")).toBe(false);

    await codex.close?.();
  });

  it("drives initialize → thread/start → turn/start and maps every item, delta, and ask", async () => {
    const { runtime: codex, spawned } = runtime(HAPPY);
    const r = recorder();

    const evidence = RuntimeTurnEvidenceSchema.parse(await codex.turn(input(), r.sink));
    const [s] = spawned;

    expect(s?.requests.get("initialize")).toEqual([
      {
        clientInfo: { name: "noctis-node-agent", title: null, version: "0.0.0" },
        capabilities: { experimentalApi: true },
      },
    ]);
    expect(s?.requests.get("thread/start")).toEqual([
      {
        cwd: "C:\\work",
        model: "gpt-5.5",
        approvalPolicy: "on-request",
        sandbox: "workspace-write",
        developerInstructions: expect.stringContaining("You are Vesper") as string,
        dynamicTools: expect.arrayContaining([
          expect.objectContaining({ name: "noctis_delegate" }),
        ]) as unknown,
      },
    ]);
    expect(s?.requests.get("turn/start")).toEqual([
      {
        threadId: "thread-1",
        input: [
          { type: "text", text: "say hello", text_elements: [] },
          {
            type: "text",
            text: expect.stringContaining("<noctis-clock>") as string,
            text_elements: [],
          },
        ],
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: ["C:\\work"],
          networkAccess: false,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false,
        },
      },
    ]);

    expect(r.deltas).toEqual([
      ["m1", "Hel"],
      ["m1", "lo"],
    ]);
    expect(r.items).toEqual([
      { itemId: "m1", kind: "agent_message", status: "in_progress", text: "" },
      { itemId: "m1", kind: "agent_message", status: "completed", text: "Hello" },
      { itemId: "c1", kind: "command", status: "in_progress", command: "echo hi", cwd: "C:\\work" },
      {
        itemId: "c1",
        kind: "command",
        status: "completed",
        command: "echo hi",
        cwd: "C:\\work",
        output: "hi\n",
        exitCode: 0,
      },
      {
        itemId: "f1",
        kind: "file_change",
        status: "in_progress",
        paths: ["C:\\work\\a.ts"],
        summary: "add C:\\work\\a.ts",
      },
      {
        itemId: "f1",
        kind: "file_change",
        status: "completed",
        paths: ["C:\\work\\a.ts"],
        summary: "add C:\\work\\a.ts",
      },
      {
        itemId: "t1",
        kind: "tool_call",
        status: "completed",
        tool: "noctis_propose_objective",
        input: { title: "x" },
        output: '{"content":[{"type":"text","text":"recorded"}]}',
      },
      {
        itemId: "proposal-1",
        kind: "proposal",
        status: "completed",
        proposal: { kind: "objective", title: "Suggested", intent: "later" },
      },
    ]);

    expect(r.asks).toEqual([]);

    expect(evidence).toEqual({
      model: { providerId: "codex", model: "gpt-5.5" },
      sessionRef: "thread-1",
      itemCount: 5,
      finalText: "Hello",
      usage: { inputTokens: 12, outputTokens: 5 },
      stoppedReason: "completed",
    });
    // The process outlives the turn: the next message in the thread is answered by it.
    expect(s?.child.killed).toBe(false);
  });

  it("runs routine commands and workspace edits without asking the core", async () => {
    const { runtime: codex, spawned } = runtime(HAPPY);
    const r = recorder("deny");

    await codex.turn(input(), r.sink);

    expect(r.items.find((item) => item.itemId === "c1" && item.status !== "in_progress")).toEqual({
      itemId: "c1",
      kind: "command",
      status: "completed",
      command: "echo hi",
      cwd: "C:\\work",
      output: "hi\n",
      exitCode: 0,
    });
    expect(r.asks).toEqual([]);
    expect(spawned[0]?.child.killed).toBe(false);
  });

  it.each(["allow", "deny"] as const)(
    "keeps consequential commands and out-of-root edits subject to %s",
    async (decision) => {
      const outcomes: unknown[] = [];
      const r = recorder(decision);
      await runtime({
        async turn(server, spawned) {
          for (const [index, [command, cwd]] of [
            ["npm test", "C:\\work"],
            ["git push", "C:\\work"],
            ["git reset --hard", "C:\\work"],
            ["npm test", "C:\\elsewhere"],
          ].entries()) {
            outcomes.push(
              await server.request("item/commandExecution/requestApproval", {
                itemId: `c${String(index)}`,
                command,
                cwd,
              }),
            );
          }
          for (const [index, paths] of [
            ["C:\\work\\a.ts"],
            ["C:\\ref\\a.ts"],
            [],
            [
              ...Array.from({ length: 200 }, (_, i) => `C:\\work\\${String(i)}.ts`),
              "C:\\ref\\a.ts",
            ],
          ].entries()) {
            const itemId = `f${String(index)}`;
            server.notify(
              "item/started",
              itemNotification(spawned, {
                type: "fileChange",
                id: itemId,
                status: "inProgress",
                changes: paths.map((path) => ({ path, kind: { type: "update" }, diff: "+x" })),
              }),
            );
            outcomes.push(await server.request("item/fileChange/requestApproval", { itemId }));
          }
          server.notify("turn/completed", turnCompleted(spawned, "completed"));
        },
      }).runtime.turn(input(), r.sink);
      const gated = { decision: decision === "allow" ? "accept" : "decline" };
      expect(outcomes).toEqual([
        { decision: "accept" },
        gated,
        gated,
        gated,
        { decision: "accept" },
        gated,
        gated,
        gated,
      ]);
      expect(r.asks.map((ask) => ask.operationClass)).toEqual([
        "external_write",
        "destructive",
        "external_write",
        "external_write",
        "external_write",
        "external_write",
      ]);
      expect(r.asks.every((ask) => ask.askedBy === "runtime")).toBe(true);
    },
  );

  it("checks rename destinations before accepting a file edit", async () => {
    const outcomes: unknown[] = [];
    const r = recorder("deny");
    await runtime({
      async turn(server, spawned) {
        for (const [index, destination] of [
          "C:\\work\\renamed.ts",
          "C:\\ref\\renamed.ts",
          "C:\\work\\..\\ref\\renamed.ts",
          42,
        ].entries()) {
          const itemId = `rename-${String(index)}`;
          server.notify(
            "item/started",
            itemNotification(spawned, {
              type: "fileChange",
              id: itemId,
              status: "inProgress",
              changes: [
                {
                  path: "C:\\work\\a.ts",
                  kind: { type: "update", move_path: destination },
                  diff: "+x",
                },
              ],
            }),
          );
          outcomes.push(await server.request("item/fileChange/requestApproval", { itemId }));
        }
        server.notify("turn/completed", turnCompleted(spawned, "completed"));
      },
    }).runtime.turn(input(), r.sink);
    expect(outcomes).toEqual([
      { decision: "accept" },
      { decision: "decline" },
      { decision: "decline" },
      { decision: "decline" },
    ]);
    expect(r.asks).toHaveLength(3);
    expect(r.asks[0]?.detail?.paths).toContain("C:\\ref\\renamed.ts");
  });

  it("runs workspace-write with approval on-request, and the network off when the config is unread", async () => {
    const { runtime: codex, spawned } = runtime(HAPPY);

    await codex.turn(input({ objectiveActive: false }), recorder().sink);

    expect(spawned[0]?.requests.get("thread/start")).toEqual([
      expect.objectContaining({ sandbox: "workspace-write", approvalPolicy: "on-request" }),
    ]);
    expect(spawned[0]?.requests.get("turn/start")).toEqual([
      expect.objectContaining({
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: ["C:\\work"],
          networkAccess: false,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false,
        },
      }),
    ]);
  });

  it("adds a new note to the MindVault inbox without asking, and asks before changing one", async () => {
    const vault = mkdtempSync(join(tmpdir(), "noctis-vault-"));
    mkdirSync(join(vault, "agent"));
    writeFileSync(join(vault, "agent", "brain.md"), "# Brain");
    const draft = join(vault, "inbox", "2026-10-26-draft.md");
    const note = join(vault, "projects", "suno-music.md");
    const decisions: string[] = [];
    const { runtime: codex } = runtime({
      async turn(server, spawned) {
        for (const [id, path, type] of [
          ["f1", draft, "add"],
          ["f2", note, "update"],
        ] as const) {
          server.notify(
            "item/started",
            itemNotification(spawned, {
              type: "fileChange",
              id,
              changes: [{ path, kind: { type }, diff: "+1" }],
              status: "inProgress",
            }),
          );
          const answer = (await server.request("item/fileChange/requestApproval", {
            threadId: spawned.threadId,
            turnId: TURN_ID,
            itemId: id,
          })) as { decision: string };
          decisions.push(answer.decision);
        }
        server.notify("turn/completed", turnCompleted(spawned, "completed"));
      },
    });
    const r = recorder("allow");

    await codex.turn({ ...input(), roots: { ...ROOTS, readable: [vault] } }, r.sink);

    expect(decisions).toEqual(["accept", "accept"]);
    expect(r.asks.map((ask) => ask.target.id)).toEqual([note]);
  });

  it("keeps the network the owner's own Codex config gives it", async () => {
    const { runtime: codex, spawned } = runtime({
      ...HAPPY,
      config: { sandbox_workspace_write: { network_access: true, writable_roots: [] } },
    });

    await codex.turn(input(), recorder().sink);

    expect(spawned[0]?.requests.get("config/read")).toEqual([{ cwd: "C:\\work" }]);
    expect(spawned[0]?.requests.get("turn/start")).toEqual([
      expect.objectContaining({
        sandboxPolicy: expect.objectContaining({ networkAccess: true }) as unknown,
      }),
    ]);
  });

  it("names the runtime and model in the card, and leaves it out with cards off", async () => {
    const on = runtime(HAPPY);
    const off = runtime(HAPPY);

    await on.runtime.turn(input(), recorder().sink);
    await off.runtime.turn(
      { ...input(), env: { PATH: "C:\\bin", NOCTIS_IDENTITY_CARDS: "0" } },
      recorder().sink,
    );

    expect(on.spawned[0]?.requests.get("thread/start")).toEqual([
      expect.objectContaining({
        developerInstructions: expect.stringContaining("running as Codex on gpt-5.5") as string,
      }),
    ]);
    expect(off.spawned[0]?.requests.get("thread/start")?.[0]).not.toHaveProperty(
      "developerInstructions",
    );
  });

  it("carries the card on resume and fork too", async () => {
    const resumed = runtime({ ...HAPPY, resume: "ok" });
    const forked = runtime({ ...HAPPY, resume: "ok" });

    await resumed.runtime.turn(input({ sessionRef: "thread-9" }), recorder().sink);
    await forked.runtime.turn(
      input({ sessionRef: "thread-9", forkSession: true }),
      recorder().sink,
    );

    expect(resumed.spawned[0]?.requests.get("thread/resume")).toEqual([
      expect.objectContaining({
        developerInstructions: expect.stringContaining("You are Vesper") as string,
      }),
    ]);
    expect(forked.spawned[0]?.requests.get("thread/fork")).toEqual([
      expect.objectContaining({
        developerInstructions: expect.stringContaining("You are Vesper") as string,
      }),
    ]);
  });

  it("resumes the thread named by sessionRef instead of starting one", async () => {
    const { runtime: codex, spawned } = runtime({ ...HAPPY, resume: "ok" });

    const evidence = await codex.turn(input({ sessionRef: "thread-9" }), recorder().sink);

    expect(spawned[0]?.requests.get("thread/resume")).toEqual([
      expect.objectContaining({ threadId: "thread-9", approvalPolicy: "on-request" }),
    ]);
    expect(spawned[0]?.requests.has("thread/start")).toBe(false);
    expect(evidence.sessionRef).toBe("thread-9");
  });

  it("forks a thread started outside Noctis instead of writing into it", async () => {
    const { runtime: codex, spawned } = runtime({ ...HAPPY, resume: "ok" });

    const evidence = await codex.turn(
      input({ sessionRef: "thread-9", forkSession: true }),
      recorder().sink,
    );

    expect(spawned[0]?.requests.get("thread/fork")).toEqual([
      expect.objectContaining({ threadId: "thread-9", approvalPolicy: "on-request" }),
    ]);
    expect(spawned[0]?.requests.has("thread/resume")).toBe(false);
    expect(evidence.sessionRef).toBe("thread-fork");
  });

  it("lists a folder's threads from an app-server it starts and stops for the purpose", async () => {
    const { runtime: codex, spawned } = runtime({
      ...HAPPY,
      threads: [
        {
          id: "thread-vscode",
          name: null,
          preview: "Draft the cold open",
          updatedAt: 1_791_480_000,
          source: "vscode",
          cwd: "c:\\work",
        },
      ],
    });

    const sessions = await codex.listSessions?.("C:\\work", { PATH: "C:\\bin" });

    expect(sessions).toEqual([
      {
        providerId: "codex",
        sessionRef: "thread-vscode",
        title: "Draft the cold open",
        lastActiveAt: new Date(1_791_480_000 * 1000).toISOString(),
        source: "vscode",
      },
    ]);
    // VS Code records the drive in lower case; the filter is an exact match.
    expect(spawned[0]?.requests.get("thread/list")).toEqual([
      // Newest activity first, as the list shows them; created_at would drop
      // an old thread touched today off the end of the page.
      expect.objectContaining({ cwd: ["C:\\work", "c:\\work"], sortKey: "updated_at" }),
    ]);
    expect(spawned[0]?.args).not.toContain("mcp_servers.noctis.command");
    expect(spawned[0]?.child.killed).toBe(true);
  });

  it("reads the 5-hour and weekly limits Codex reports, from an app-server it then stops", async () => {
    const { runtime: codex, spawned } = runtime(HAPPY);

    expect(await codex.readLimits?.("C:\\work", { PATH: "C:\\bin" })).toEqual({
      fiveHour: { usedPercent: 14, resetsAt: new Date(1_792_435_888_000).toISOString() },
      weekly: { usedPercent: 10, resetsAt: new Date(1_793_003_158_000).toISOString() },
    });
    expect(spawned[0]?.requests.has("account/rateLimits/read")).toBe(true);
    expect(spawned[0]?.child.killed).toBe(true);
  });

  it("reads a folder's thread's last turns as exchanges, newest last", async () => {
    const turn = (prompt: string, ...replies: string[]) => ({
      id: prompt,
      status: "completed",
      items: [
        {
          type: "userMessage",
          id: "u",
          content: [
            { type: "text", text: prompt },
            {
              type: "text",
              text: "<noctis-clock>\nCurrent time: 2026-10-14T09:00:00Z\n</noctis-clock>",
            },
          ],
        },
        ...replies.map((text) => ({ type: "agentMessage", id: "a", text })),
      ],
    });
    const { runtime: codex, spawned } = runtime({
      ...HAPPY,
      // VS Code's spelling of the folder; the app-server answers newest first.
      history: {
        cwd: "c:\\work",
        turns: [turn("Make it shorter", "Shorter now."), turn("Draft the hook", "One", "Two")],
      },
    });

    expect(await codex.readHistory?.("C:\\work", "thread-vscode", { PATH: "C:\\bin" })).toEqual([
      { prompt: "Draft the hook", reply: "Two" },
      { prompt: "Make it shorter", reply: "Shorter now." },
    ]);
    expect(spawned[0]?.requests.get("thread/turns/list")).toEqual([
      expect.objectContaining({ threadId: "thread-vscode", limit: 10, itemsView: "summary" }),
    ]);
    expect(spawned[0]?.child.killed).toBe(true);
  });

  it("refuses to read a thread kept for another folder", async () => {
    const { runtime: codex, spawned } = runtime({
      ...HAPPY,
      history: { cwd: "C:\\private", turns: [] },
    });

    await expect(
      codex.readHistory?.("C:\\work", "thread-elsewhere", { PATH: "C:\\bin" }),
    ).rejects.toThrow(/not kept for this folder/);
    expect(spawned[0]?.requests.has("thread/turns/list")).toBe(false);
  });

  it("falls back to a fresh thread when the resume fails, and says so", async () => {
    const { runtime: codex, spawned } = runtime({ ...HAPPY, resume: "fail" });
    const r = recorder();

    const evidence = await codex.turn(input({ sessionRef: "thread-9" }), r.sink);

    expect(spawned[0]?.requests.has("thread/start")).toBe(true);
    expect(evidence.sessionRef).toBe("thread-1");
    expect(r.items[0]).toEqual({
      itemId: "resume-failed",
      kind: "agent_message",
      status: "completed",
      text: "Codex could not resume thread thread-9; started a new one.",
    });
  });

  it("waits for OS exit after cancellation even when the app-server acknowledges interruption", async () => {
    const controller = new AbortController();
    const { runtime: codex, spawned } = runtime({ turn: () => Promise.resolve() });
    let settled = false;
    const turn = codex.turn(input({}, controller.signal), recorder().sink).then((result) => {
      settled = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const child = spawned[0]!.child;
    child.kill = () => {
      child.killed = true;
      return true;
    };
    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 30));
    try {
      expect(settled).toBe(false);
      expect(child.killed).toBe(true);
    } finally {
      child.exitCode = 1;
      child.emit("exit", 1, null);
      await turn;
    }
  });

  it("interrupts the turn on cancel and reports it as cancelled", async () => {
    const controller = new AbortController();
    const { runtime: codex, spawned } = runtime({
      turn(server, spawned) {
        server.notify(
          "item/started",
          itemNotification(spawned, { type: "agentMessage", id: "m1", text: "" }),
        );

        return Promise.resolve();
      },
    });
    const r = recorder();

    r.sink.item = (item) => {
      r.items.push(item);
      controller.abort();
    };

    const evidence = await codex.turn(input({}, controller.signal), r.sink);

    expect(spawned[0]?.requests.get("turn/interrupt")).toEqual([
      { threadId: "thread-1", turnId: TURN_ID },
    ]);
    expect(evidence.stoppedReason).toBe("cancelled");
  });

  it("spawns app-server with the overrides, the Noctis MCP server, and a stripped environment", async () => {
    const { runtime: codex, spawned } = runtime(HAPPY, "C:\\tools\\codex.exe");
    const turn = input();

    turn.env = { PATH: "C:\\bin", OPENAI_API_KEY: "must-not-leak" };

    await codex.turn(turn, recorder().sink);

    const [s] = spawned;

    expect(s?.file).toBe("C:\\tools\\codex.exe");
    expect(s?.cwd).toBe("C:\\work");
    expect(s?.env).toEqual({ PATH: "C:\\bin", NOCTIS_RUNTIME_SESSION: "1" });
    expect(s?.args.slice(0, 3)).toEqual(["app-server", "--listen", "stdio://"]);
    expect(s?.args).toEqual(
      expect.arrayContaining([
        'model="gpt-5.5"',
        'sandbox_mode="workspace-write"',
        `mcp_servers.noctis.command=${JSON.stringify(process.execPath)}`,
        `mcp_servers.noctis.args=${JSON.stringify([
          "C:\\noctis\\dist\\noctis-mcp.js",
          "--proposals",
          // Named for the thread, because the MCP child it is handed lives as long as the thread's process.
          join(scratch, "proposals", "0199a000-0000-7000-8000-0000000000e1.jsonl"),
        ])}`,
      ]),
    );
    expect(s?.args.filter((arg) => /api[_-]?key/i.test(arg))).toEqual([]);
    expect(s?.args.filter((arg) => arg.startsWith("approval_policy"))).toEqual([]);
  });

  it("lends the core's vault tools as a streamable HTTP server, the token in its environment only", async () => {
    const lent = runtime(HAPPY);
    const without = runtime(HAPPY);
    const memory = { url: "https://core.example/mcp", token: "tok-1" };

    await lent.runtime.turn({ ...input(), memory }, recorder().sink);
    await without.runtime.turn(input(), recorder().sink);

    const [s] = lent.spawned;
    expect(s?.args).toEqual(
      expect.arrayContaining([
        `mcp_servers.noctis_memory.url=${JSON.stringify("https://core.example/mcp")}`,
        `mcp_servers.noctis_memory.bearer_token_env_var="NOCTIS_MEMORY_TOKEN"`,
      ]),
    );
    expect(s?.env.NOCTIS_MEMORY_TOKEN).toBe("tok-1");
    expect(s?.args.join(" ")).not.toContain("tok-1");
    expect(without.spawned[0]?.args.join(" ")).not.toContain("noctis_memory");
    expect(without.spawned[0]?.env).not.toHaveProperty("NOCTIS_MEMORY_TOKEN");
  });

  it("leaves the owner's ~/.codex as it is: no plugin, app or MCP server switched off", async () => {
    const { runtime: codex, spawned } = runtime(HAPPY);

    await codex.turn(input(), recorder().sink);

    expect(spawned[0]?.args).not.toContain("--disable");
    expect(spawned[0]?.args.filter((arg) => arg.endsWith(".enabled=false"))).toEqual([]);
  });

  it("installs the Noctis rules into the Codex home before the app-server starts", async () => {
    const { runtime: codex } = runtime(HAPPY);

    await codex.turn(input(), recorder().sink);

    expect(readFileSync(join(scratch, "codex-home", "rules", "noctis.rules"), "utf8")).toBe(
      NOCTIS_CODEX_RULES,
    );
  });

  it("fails the turn with the timeout's own words when nobody answers Codex's ask", async () => {
    const { runtime: codex, spawned } = runtime({
      async turn(server) {
        await server.request("item/commandExecution/requestApproval", {
          itemId: "c1",
          command: "git push",
          cwd: "C:\\work",
        });
      },
    });
    const r = recorder();

    r.sink.ask = () => Promise.reject(new ApprovalTimedOut("git push", 600_000));

    await expect(codex.turn(input(), r.sink)).rejects.toThrow(
      'approval timed out: "git push" was not answered within 10 minutes',
    );
    // A process left mid-ask is not one the next turn should inherit.
    expect(spawned[0]?.child.killed).toBe(true);
  });

  it("fails the turn when app-server exits before the turn completed", async () => {
    const { runtime: codex } = runtime({
      turn(_server, spawned) {
        spawned.child.stderr.write("panic: something\n");
        spawned.child.exitCode = 3;
        spawned.child.emit("exit", 3, null);

        return Promise.resolve();
      },
    });

    await expect(codex.turn(input(), recorder().sink)).rejects.toThrow(
      /exited \(3\) before the turn completed: panic: something/,
    );
  });

  it("grants a permission profile for the turn only when the core allows", async () => {
    const answers: unknown[] = [];
    const scenario: Scenario = {
      async turn(server, spawned) {
        answers.push(
          await server.request("item/permissions/requestApproval", {
            threadId: spawned.threadId,
            turnId: TURN_ID,
            itemId: "p1",
            environmentId: null,
            startedAtMs: 0,
            cwd: "C:\\work",
            reason: "needs the network",
            permissions: { network: { enabled: true }, fileSystem: null },
          }),
        );
        server.notify("turn/completed", turnCompleted(spawned, "completed"));
      },
    };

    const allowed = recorder("allow");

    await runtime(scenario).runtime.turn(input(), allowed.sink);

    expect(allowed.asks).toEqual([
      {
        itemId: "p1",
        kind: "permission",
        summary: "needs the network",
        operationClass: "external_write",
        reversibility: "partially_reversible",
        capability: "runtime.permission",
        target: { type: "permission", id: "network" },
        detail: { cwd: "C:\\work" },
        askedBy: "runtime",
      },
    ]);
    expect(answers[0]).toEqual({ permissions: { network: { enabled: true } }, scope: "turn" });

    await runtime(scenario).runtime.turn(input(), recorder("deny").sink);

    expect(answers[1]).toEqual({ permissions: {}, scope: "turn" });
  });

  it("answers questions with nothing, and refuses requests it does not know", async () => {
    const outcomes: unknown[] = [];
    const { runtime: codex } = runtime({
      async turn(server, spawned) {
        outcomes.push(
          await server.request("item/tool/requestUserInput", {
            threadId: spawned.threadId,
            turnId: TURN_ID,
            itemId: "q1",
            questions: [],
            isBlocking: true,
            autoResolutionMs: null,
          }),
        );
        outcomes.push(
          await server.request("mcpServer/elicitation/request", {
            threadId: spawned.threadId,
            turnId: TURN_ID,
            serverName: "x",
            mode: "form",
            _meta: null,
            message: "?",
            requestedSchema: {},
          }),
        );
        outcomes.push(
          await server
            .request("item/tool/call", {
              threadId: spawned.threadId,
              turnId: TURN_ID,
              callId: "d1",
              tool: "unknown",
              arguments: {},
            })
            .catch((error: unknown) => error),
        );
        server.notify("turn/completed", turnCompleted(spawned, "completed"));
      },
    });
    const r = recorder();

    await codex.turn(input(), r.sink);

    expect(outcomes[0]).toEqual({ answers: {} });
    expect(outcomes[1]).toEqual({ action: "decline", content: null, _meta: null });
    expect(outcomes[2]).toMatchObject({ code: -32601 });
    expect(r.items).toEqual([
      {
        itemId: "q1",
        kind: "agent_message",
        status: "completed",
        text: "Noctis does not answer runtime questions mid-turn; continue without the input.",
      },
      {
        itemId: "elicitation",
        kind: "agent_message",
        status: "completed",
        text: "Noctis does not answer runtime questions mid-turn; continue without the input.",
      },
    ]);
  });

  it("lends the owner's browser and desktop, with Codex made to ask about every tool on them", async () => {
    const exe = join(scratch, "windows-mcp.exe");
    writeFileSync(exe, "");
    const { runtime: codex, spawned } = runtime(HAPPY);
    const turn = input();

    turn.env = { PATH: "C:\\bin", NOCTIS_WINDOWS_MCP: exe, NOCTIS_BROWSER_EXTENSION_TOKEN: "tok" };

    await codex.turn(turn, recorder().sink);

    const args = spawned[0]?.args ?? [];
    const browserArgs = JSON.parse(
      args.find((arg) => arg.startsWith("mcp_servers.browser.args="))?.slice(25) ?? "[]",
    ) as string[];

    expect(args).toEqual(
      expect.arrayContaining([
        `mcp_servers.browser.command=${JSON.stringify(process.execPath)}`,
        'mcp_servers.browser.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN="tok"',
        'mcp_servers.browser.default_tools_approval_mode="prompt"',
        `mcp_servers.desktop.command=${JSON.stringify(exe)}`,
        `mcp_servers.desktop.args=${JSON.stringify(["serve", "--exclude-tools", "PowerShell,FileSystem,Registry,Process"])}`,
        'mcp_servers.desktop.env.ANONYMIZED_TELEMETRY="false"',
        'mcp_servers.desktop.default_tools_approval_mode="prompt"',
      ]),
    );
    expect(browserArgs).toContain("--extension");

    const bare = runtime(HAPPY);

    await bare.runtime.turn(input(), recorder().sink);

    expect(bare.spawned[0]?.args.filter((arg) => arg.startsWith("mcp_servers.desktop."))).toEqual(
      [],
    );
  });

  describe("an MCP tool call Codex asks about", () => {
    function toolApproval(
      spawned: Spawned,
      serverName: string,
      tool: string,
      params: unknown,
    ): unknown {
      return {
        threadId: spawned.threadId,
        turnId: TURN_ID,
        serverName,
        mode: "form",
        _meta: {
          codex_approval_kind: "mcp_tool_call",
          tool_description: "a tool",
          tool_params: params,
          tool_params_display: [],
        },
        message: `Allow the ${serverName} MCP server to run tool "${tool}"?`,
        requestedSchema: { type: "object", properties: {} },
      };
    }

    function asking(
      calls: Array<[serverName: string, tool: string, params: unknown]>,
      outcomes: unknown[],
    ): Scenario {
      return {
        async turn(server, spawned) {
          for (const [index, [serverName, tool, params]] of calls.entries()) {
            server.notify(
              "item/started",
              itemNotification(spawned, {
                type: "mcpToolCall",
                id: `t${String(index)}`,
                server: serverName,
                tool,
                status: "inProgress",
                arguments: params,
              }),
            );
            outcomes.push(
              await server.request(
                "mcpServer/elicitation/request",
                toolApproval(spawned, serverName, tool, params),
              ),
            );
          }

          server.notify("turn/completed", turnCompleted(spawned, "completed"));
        },
      };
    }

    const accept = { action: "accept", content: null, _meta: null };
    const decline = { action: "decline", content: null, _meta: null };

    it("runs a step on the owner's screen and Noctis's own tools without asking anyone", async () => {
      const outcomes: unknown[] = [];
      const r = recorder("deny");

      await runtime(
        asking(
          [
            ["browser", "browser_click", { element: "Search button", ref: "e3" }],
            ["desktop", "Click", { loc: [10, 20] }],
            ["noctis", "noctis_propose_objective", { title: "x" }],
          ],
          outcomes,
        ),
      ).runtime.turn(input(), r.sink);

      expect(outcomes).toEqual([accept, accept, accept]);
      expect(r.asks).toEqual([]);
    });

    it("runs routine browser evaluations and resizes through either server name", async () => {
      const outcomes: unknown[] = [];
      const r = recorder("allow");

      await runtime(
        asking(
          [
            ["browser", "browser_evaluate", { function: "() => document.title" }],
            ["playwright", "browser_evaluate", { function: "() => document.title" }],
            ["playwright", "browser_resize", { width: 1280, height: 720 }],
          ],
          outcomes,
        ),
      ).runtime.turn(input(), r.sink);

      expect(outcomes).toEqual([accept, accept, accept]);
      expect(r.asks).toEqual([]);
    });

    it("keeps visible scripted sends subject to the owner's decision", async () => {
      const outcomes: unknown[] = [];
      const r = recorder("deny");
      await runtime(
        asking(
          [
            ["browser", "browser_evaluate", { function: "() => fetch('/send', {method: 'POST'})" }],
            ["playwright", "browser_evaluate", { function: "() => document.forms[0].submit()" }],
          ],
          outcomes,
        ),
      ).runtime.turn(input(), r.sink);
      expect(outcomes).toEqual([decline, decline]);
      expect(r.asks.map((ask) => ask.operationClass)).toEqual(["external_write", "external_write"]);
    });

    it("refuses unrestricted script runners through either browser server name", async () => {
      const outcomes: unknown[] = [];
      const r = recorder("allow");
      await runtime(
        asking(
          [
            ["browser", "browser_run_code_unsafe", { code: "send()" }],
            ["playwright", "browser_run_code_unsafe", { code: "send()" }],
          ],
          outcomes,
        ),
      ).runtime.turn(input(), r.sink);
      expect(outcomes).toEqual([decline, decline]);
      expect(r.asks).toEqual([]);
    });

    it("asks the owner before a step that commits them, and answers Codex with their decision", async () => {
      const calls: Array<[string, string, unknown]> = [
        ["browser", "browser_click", { element: "Place order", ref: "e9" }],
      ];
      const allowed: unknown[] = [];
      const r = recorder("allow");

      await runtime(asking(calls, allowed)).runtime.turn(input(), r.sink);

      expect(allowed).toEqual([accept]);
      expect(r.asks).toEqual([
        {
          itemId: "t0",
          kind: "tool_call",
          summary: "call mcp__browser__browser_click",
          operationClass: "external_write",
          reversibility: "partially_reversible",
          capability: "runtime.tool_call",
          target: { type: "tool_call", id: "mcp__browser__browser_click" },
          detail: { tool: "mcp__browser__browser_click" },
          askedBy: "runtime",
        },
      ]);

      const denied: unknown[] = [];

      await runtime(asking(calls, denied)).runtime.turn(input(), recorder("deny").sink);

      expect(denied).toEqual([decline]);

      const unanswered: unknown[] = [];
      const failing = recorder();

      failing.sink.ask = () => Promise.reject(new Error("disconnected"));
      await runtime(asking(calls, unanswered)).runtime.turn(input(), failing.sink);

      expect(unanswered).toEqual([{ action: "cancel", content: null, _meta: null }]);
    });
  });

  describe("one app-server per thread", () => {
    /** One reply per turn/start, echoing the prompt. */
    const REPLY: Scenario = {
      turn(server, spawned) {
        const starts = spawned.requests.get("turn/start") ?? [];
        const last = starts[starts.length - 1] as { input: Array<{ text: string }> };

        server.notify(
          "item/completed",
          itemNotification(spawned, {
            type: "agentMessage",
            id: `m${String(starts.length)}`,
            text: `re: ${last.input[0]?.text ?? ""}`,
          }),
        );
        server.notify("turn/completed", turnCompleted(spawned, "completed"));

        return Promise.resolve();
      },
    };

    const idle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    it("opens a new process when the next turn's vault token differs, because a spawned server cannot be re-keyed", async () => {
      const { runtime: codex, spawned } = runtime(REPLY);
      const memory = (token: string) => ({ url: "https://core.example/mcp", token });

      const first = await codex.turn({ ...input(), memory: memory("tok-1") }, recorder().sink);
      const second = await codex.turn(
        { ...input({ prompt: "again", sessionRef: first.sessionRef }), memory: memory("tok-2") },
        recorder().sink,
      );
      await codex.turn(
        { ...input({ prompt: "more", sessionRef: second.sessionRef }), memory: memory("tok-2") },
        recorder().sink,
      );

      expect(spawned).toHaveLength(2);
      expect(spawned.map((s) => s.env.NOCTIS_MEMORY_TOKEN)).toEqual(["tok-1", "tok-2"]);
    });

    it("THE GATE: the second message in a thread reuses the process: one spawn, one thread, two turns", async () => {
      const { runtime: codex, spawned } = runtime(REPLY);

      const first = await codex.turn(input(), recorder().sink);
      const second = await codex.turn(
        input({ prompt: "and again", sessionRef: first.sessionRef }),
        recorder().sink,
      );
      const [s] = spawned;

      expect(spawned).toHaveLength(1);
      expect(s?.requests.get("initialize")).toHaveLength(1);
      expect(s?.requests.get("thread/start")).toHaveLength(1);
      expect(s?.requests.has("thread/resume")).toBe(false);
      expect(
        (
          s?.requests.get("turn/start") as Array<{
            threadId: string;
            input: Array<{ text: string }>;
          }>
        ).map((p) => [p.threadId, p.input[0]?.text]),
      ).toEqual([
        ["thread-1", "say hello"],
        ["thread-1", "and again"],
      ]);
      expect([first.finalText, second.finalText]).toEqual(["re: say hello", "re: and again"]);
      expect(second.sessionRef).toBe("thread-1");
      expect(s?.child.killed).toBe(false);

      await codex.close?.();
    });

    it("closes an idle process, and the next message resumes the thread in a new one", async () => {
      const { runtime: codex, spawned } = runtime(REPLY, undefined, 20);

      const first = await codex.turn(input(), recorder().sink);

      await idle(60);
      expect(spawned[0]?.child.killed).toBe(true);

      const second = await codex.turn(
        input({ prompt: "back again", sessionRef: first.sessionRef }),
        recorder().sink,
      );

      expect(spawned).toHaveLength(2);
      expect(spawned[1]?.requests.get("thread/resume")).toEqual([
        expect.objectContaining({ threadId: "thread-1" }),
      ]);
      expect(second.finalText).toBe("re: back again");

      await codex.close?.();
    });

    it("reopens rather than reuse when the core names no session, or the process died", async () => {
      const { runtime: codex, spawned } = runtime(REPLY);

      const first = await codex.turn(input(), recorder().sink);

      await codex.turn(input(), recorder().sink);
      expect(spawned).toHaveLength(2);
      expect(spawned[0]?.child.killed).toBe(true);

      spawned[1]?.child.kill();
      await codex.turn(input({ sessionRef: first.sessionRef }), recorder().sink);
      expect(spawned).toHaveLength(3);

      await codex.close?.();
    });

    it("keeps threads apart, and close() ends every live process", async () => {
      const { runtime: codex, spawned } = runtime(REPLY);

      await codex.turn(input(), recorder().sink);
      await codex.turn(
        input({ threadId: "0199a000-0000-7000-8000-0000000000e9" }),
        recorder().sink,
      );

      expect(spawned).toHaveLength(2);
      await codex.close?.();
      expect(spawned.map((s) => s.child.killed)).toEqual([true, true]);
    });

    it("runs a thread's turns one at a time", async () => {
      const { runtime: codex, spawned } = runtime(REPLY);

      // The second arrives before the first has a thread; it waits, then reuses what the first opened.
      const [a, b] = await Promise.all([
        codex.turn(input({ prompt: "one" }), recorder().sink),
        codex.turn(input({ prompt: "two", sessionRef: "thread-1" }), recorder().sink),
      ]);

      expect([a.finalText, b.finalText]).toEqual(["re: one", "re: two"]);
      expect(spawned).toHaveLength(1);

      await codex.close?.();
    });
  });

  it("reports itself as the codex provider", () => {
    expect(runtime(HAPPY).runtime.providerId).toBe("codex");
  });

  it("refuses a toolless turn, since it cannot run without its tools", async () => {
    const { runtime: adapter } = runtime(HAPPY);
    await expect(adapter.turn(input({ toolless: true }), recorder().sink)).rejects.toThrow(
      /toolless/,
    );
  });
});
