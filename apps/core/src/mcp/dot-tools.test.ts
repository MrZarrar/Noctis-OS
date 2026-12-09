import { createServer } from "node:http";
import type { Server } from "node:http";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ok, serializePalaceEntry } from "@noctis/domain";
import { afterEach, describe, expect, it } from "vitest";

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { listPalaceEntries, readPalaceEntry, savePalaceEntry } from "../palace/service.js";
import { searchSetup } from "../vault/search-fixture.js";
import { registerDotTools } from "./dot-tools.js";
import type { DotDeps } from "./dot-tools.js";
import { handleMcpRequest } from "./server.js";
import type { McpDeps } from "./server.js";
import { mintMcpToken } from "./tokens.js";

const HOUR = 3_600_000;
const THREAD = "0199a000-0000-7000-8000-0000000000e1";
const NODE = "0199a000-0000-7000-8000-0000000000c1";
const FOREIGN = "0199a000-0000-7000-8000-0000000000e2";
const APPROVAL = "0199a000-0000-7000-8000-0000000000a1";
const FOREIGN_APPROVAL = "0199a000-0000-7000-8000-0000000000a2";

let servers: Server[] = [];
afterEach(() => {
  for (const server of servers) server.close();
  servers = [];
});

async function setup(options: { dotEnabled?: boolean; vaultWrites?: boolean } = {}) {
  const fixture = searchSetup([
    { path: "reference/note.md", contents: "# Note\n\nWe settled on the blue plan.\n" },
  ]);
  const calls: Array<{ kind: string; command: Record<string, unknown> }> = [];
  const dotDeps: DotDeps = {
    kernel: fixture.kernel,
    vaultRoot: fixture.root,
    vaultEnv: () => ({ NOCTIS_VAULT_ALLOW_WRITES: String(options.vaultWrites ?? true) }),
    isConnected: () => true,
    folders: () => [
      {
        grantId: "w",
        path: "C:\\work",
        mode: "write",
        localOnly: false,
        nodeId: NODE,
        hostId: "home",
        connected: true,
      },
    ],
    models: () => [{ providerId: "claude", model: "sonnet" }],
    conversations: {
      createThread: (_context, command) => {
        calls.push({ kind: "thread", command });
        return ok({ id: THREAD } as never);
      },
      sendMessage: (_context, command) => {
        calls.push({ kind: "message", command });
        return ok({ id: "turn-1" } as never);
      },
    },
  };
  const deps: McpDeps = {
    kernel: fixture.kernel,
    vaultRoot: fixture.root,
    dotEnabled: () => options.dotEnabled ?? true,
    registerDotTools: (server, subject) => registerDotTools(server, dotDeps, subject),
  };
  const server = createServer((req, res) => void handleMcpRequest(deps, req, res));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const url = `http://127.0.0.1:${String(typeof address === "object" && address !== null ? address.port : 0)}/mcp`;
  const connect = async (scope: "agent" | "dot") => {
    const client = new Client({ name: "test", version: "1" });
    const token = mintMcpToken(
      fixture.kernel.db,
      scope,
      HOUR,
      "client-1",
      fixture.kernel.clock.now(),
    );
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }) as Transport,
    );
    return client;
  };
  return { ...fixture, calls, connect };
}

const text = (result: unknown): string =>
  ((result as { content: Array<{ text: string }> }).content[0] as { text: string }).text;

/** An approval raised in a turn of `thread`, optionally needing a typed phrase. */
function approvalIn(
  t: Awaited<ReturnType<typeof setup>>,
  id: string,
  thread: string,
  outcome = "require_confirmation",
  operationClass = "external_write",
): void {
  const db = t.kernel.db;
  db.exec("PRAGMA foreign_keys = OFF");
  const job = id.replace(/^0199a000/, "0199b000");
  db.prepare(
    `INSERT INTO identity_turns (id, thread_id, user_message_id, node_job_id, provider_id, model_json, status, items_json, started_at)
     VALUES (?, ?, ?, ?, 'claude', '{}', 'running', '[]', '2026-12-08')`,
  ).run(`turn-${id}`, thread, `msg-${id}`, job);
  db.prepare(
    `INSERT INTO approvals (id, actor_id, operation_class, capability, target_json, consequence_summary,
        reversibility, idempotency_key, outcome, policy_id, reason_codes_json, requested_at, decided_at, node_job_id)
     VALUES (?, 'vesper', ?, 'runtime.tool_call', '{"type":"command","id":"x"}', 'run a thing',
        'reversible', ?, ?, 'policy', '[]', '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z', ?)`,
  ).run(id, operationClass, `key-${id}`, outcome, job);
}

describe("the Dot scope", () => {
  it("lists the full tool set for a dot token and only the vault tools for an agent token", async () => {
    const t = await setup();
    const dot = (await (await t.connect("dot")).listTools()).tools;
    const agent = (await (await t.connect("agent")).listTools()).tools;
    expect(agent.map((tool) => tool.name).sort()).toEqual([
      "vault_neighbours",
      "vault_read",
      "vault_search",
    ]);
    expect(dot.map((tool) => tool.name).sort()).toEqual(
      [
        "vault_search",
        "vault_read",
        "vault_neighbours",
        "noctis_status",
        "noctis_updates",
        "list_threads",
        "read_thread",
        "list_tasks",
        "list_reminders",
        "list_todos",
        "list_notes",
        "list_approvals",
        "list_folders",
        "save_inbox_note",
        "save_palace_thought",
        "find_palace_thoughts",
        "read_palace_thought",
        "link_palace_thoughts",
        "create_reminder",
        "create_todo",
        "create_note",
        "start_session",
        "steer_session",
        "propose_task",
        "propose_vault_revision",
        "answer_approval",
      ].sort(),
    );
    const byName = new Map(dot.map((tool) => [tool.name, tool.annotations]));
    for (const name of ["propose_task", "propose_vault_revision", "answer_approval"]) {
      expect(byName.get(name)).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    }
    for (const name of [
      "save_inbox_note",
      "save_palace_thought",
      "link_palace_thoughts",
      "create_reminder",
      "create_todo",
      "create_note",
      "start_session",
      "steer_session",
    ]) {
      expect(byName.get(name)).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    }
    for (const name of [
      "list_threads",
      "list_todos",
      "list_notes",
      "noctis_updates",
      "find_palace_thoughts",
      "read_palace_thought",
    ]) {
      expect(byName.get(name)).toMatchObject({ readOnlyHint: true });
    }
  });

  it("saves only the chosen idea as a new thought visible in the Palace gallery", async () => {
    const t = await setup();
    const client = await t.connect("dot");
    const idea = "Try a five-minute walk before making the decision.";
    for (const args of [{ idea: " " }, { idea: "x".repeat(501) }, { idea, transcript: "Full call" }]) {
      const invalid = await client.callTool({ name: "save_palace_thought", arguments: args });
      expect(invalid.isError).toBe(true);
    }
    const result = await client.callTool({ name: "save_palace_thought", arguments: { idea } });
    expect(result.isError).not.toBe(true);
    const { entryId } = JSON.parse(text(result)) as { entryId: string };
    const { entries } = listPalaceEntries(
      { kernel: t.kernel, root: t.root, env: {}, principal: "owner" },
      { room: "gallery", archived: "false", limit: 100 },
    );
    expect(entries).toEqual([expect.objectContaining({ id: entryId, kind: "thought", body: idea })]);
  });

  it("refuses to save a Palace thought when Vault writes are off", async () => {
    const t = await setup({ vaultWrites: false });
    const client = await t.connect("dot");
    const result = await client.callTool({
      name: "save_palace_thought",
      arguments: { idea: "One idea" },
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/vault writes are disabled/i);
    expect(readdirSync(t.root.path)).not.toContain("palace");
  });

  it("recalls older thoughts and links a chosen pair without changing their writing", async () => {
    const t = await setup();
    const client = await t.connect("dot");
    const palace = {
      kernel: t.kernel,
      root: t.root,
      env: { NOCTIS_VAULT_ALLOW_WRITES: "true" },
      principal: "owner",
    };
    const contents = {
      kind: "thought" as const,
      title: "Thinking outdoors",
      body: "Go for a walk when an idea gets stuck.",
      tags: ["brainstorming"],
      sensitive: false,
      archived: false,
      connections: [],
    };
    const sourceId = t.kernel.ids.nextId();
    const targetId = t.kernel.ids.nextId();
    const context = { correlationId: sourceId, actorType: "user" as const, actorId: "owner" };
    expect(
      savePalaceEntry(palace, context, { idempotencyKey: sourceId, entryId: sourceId, contents }).ok,
    ).toBe(true);
    expect(
      savePalaceEntry(palace, context, {
        idempotencyKey: targetId,
        entryId: targetId,
        contents: { ...contents, title: "Moving before a decision", body: "Try moving before a difficult decision." },
      }).ok,
    ).toBe(true);
    const targetBefore = readPalaceEntry(palace, targetId);
    const privateId = t.kernel.ids.nextId();
    const archiveId = t.kernel.ids.nextId();
    const at = new Date(t.kernel.clock.now()).toISOString();
    for (const [id, sensitive, archived] of [
      [privateId, true, false],
      [archiveId, false, true],
    ] as const) {
      writeFileSync(
        join(t.root.path, "palace", "entries", `${id}.md`),
        serializePalaceEntry({
          ...contents, id, sensitive, archived, createdAt: at, updatedAt: at, contentHash: "0".repeat(64),
        }),
      );
    }

    const found = await client.callTool({ name: "find_palace_thoughts", arguments: { query: "walk" } });
    expect(JSON.parse(text(found))).toMatchObject({
      entries: [expect.objectContaining({ entryId: sourceId })],
    });
    for (const entryId of [privateId, archiveId]) {
      const hidden = await client.callTool({ name: "read_palace_thought", arguments: { entryId } });
      expect(hidden.isError).toBe(true);
      const refused = await client.callTool({
        name: "link_palace_thoughts",
        arguments: { sourceId, targetId: entryId },
      });
      expect(refused.isError).toBe(true);
    }
    const selfLink = await client.callTool({
      name: "link_palace_thoughts",
      arguments: { sourceId, targetId: sourceId },
    });
    expect(selfLink.isError).toBe(true);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const linked = await client.callTool({
        name: "link_palace_thoughts",
        arguments: { sourceId, targetId },
      });
      expect(linked.isError).not.toBe(true);
    }
    const expected = { ...contents, connections: [{ relationship: "related", targetId }] };
    const recalled = await client.callTool({ name: "read_palace_thought", arguments: { entryId: sourceId } });
    expect(JSON.parse(text(recalled))).toMatchObject({
      body: contents.body,
      connections: expected.connections,
    });
    expect(readPalaceEntry(palace, sourceId)).toMatchObject(expected);
    expect(readPalaceEntry(palace, targetId)).toEqual(targetBefore);
  });

  it("noctis_updates reads the feed per client and leaves seq out", async () => {
    const t = await setup();
    t.kernel.db
      .prepare(
        `INSERT INTO dot_feed (id, kind, source_id, title, body, created_at) VALUES ('i1', 'failed', 's1', 'Turn failed', 'boom', '2026-12-09T10:00:00.000Z')`,
      )
      .run();
    const client = await t.connect("dot");
    const first = JSON.parse(text(await client.callTool({ name: "noctis_updates", arguments: {} })));
    expect(first.items).toEqual([
      {
        id: "i1",
        kind: "failed",
        title: "Turn failed",
        body: "boom",
        startedByDot: false,
        createdAt: "2026-12-09T10:00:00.000Z",
      },
    ]);
    const second = JSON.parse(text(await client.callTool({ name: "noctis_updates", arguments: {} })));
    expect(second.items).toEqual([]);
  });

  it("refuses an agent token calling a dot tool", async () => {
    const t = await setup();
    const client = await t.connect("agent");
    const result = await client.callTool({ name: "start_session", arguments: {} }).catch((e: unknown) => e);
    expect(JSON.stringify(result)).toMatch(/not found|unknown|-32602|isError/i);
    expect(t.calls).toEqual([]);
  });

  it("starts a session as Dot, remembers the thread, and steers only its own", async () => {
    const t = await setup();
    const client = await t.connect("dot");
    const started = await client.callTool({
      name: "start_session",
      arguments: { folderGrantId: "w", providerId: "claude", prompt: "fix the thing" },
    });
    expect(JSON.parse(text(started))).toEqual({ threadId: THREAD, turnId: "turn-1" });
    expect(t.calls[0]?.command.title).toBe("Dot: fix the thing");
    expect(t.calls[1]?.command).toMatchObject({
      threadId: THREAD,
      rootGrantId: "w",
      model: { providerId: "claude", model: "sonnet" },
    });
    expect(t.kernel.db.prepare(`SELECT client_id FROM mcp_dot_threads`).all()).toEqual([
      { client_id: "client-1" },
    ]);

    const steered = await client.callTool({
      name: "steer_session",
      arguments: { threadId: THREAD, message: "also this" },
    });
    expect(steered.isError).not.toBe(true);
    const foreign = await client.callTool({
      name: "steer_session",
      arguments: { threadId: FOREIGN, message: "hello" },
    });
    expect(foreign.isError).toBe(true);

    const nowhere = await client.callTool({
      name: "start_session",
      arguments: { folderGrantId: "nope", providerId: "claude", prompt: "x" },
    });
    expect(nowhere.isError).toBe(true);
  });

  it("answers approvals only from threads Dot started, and never a typed-confirmation one", async () => {
    const t = await setup();
    const client = await t.connect("dot");
    t.kernel.db
      .prepare(
        `INSERT INTO mcp_dot_threads (thread_id, client_id, created_at) VALUES (?, 'client-1', 'x')`,
      )
      .run(THREAD);
    approvalIn(t, APPROVAL, THREAD);
    approvalIn(t, FOREIGN_APPROVAL, FOREIGN);
    const typed = "0199a000-0000-7000-8000-0000000000a3";
    approvalIn(t, typed, THREAD, "require_typed_confirmation");

    const refused = await client.callTool({
      name: "answer_approval",
      arguments: { approvalId: FOREIGN_APPROVAL, decision: "approve" },
    });
    expect(refused.isError).toBe(true);
    const needsTyping = await client.callTool({
      name: "answer_approval",
      arguments: { approvalId: typed, decision: "approve" },
    });
    expect(needsTyping.isError).toBe(true);
    const missing = await client.callTool({
      name: "answer_approval",
      arguments: { approvalId: "0199a000-0000-7000-8000-0000000000ff", decision: "approve" },
    });
    expect(missing.isError).toBe(true);
    expect(
      t.kernel.db.prepare(`SELECT confirmed_at FROM approvals WHERE id = ?`).get(FOREIGN_APPROVAL),
    ).toEqual({ confirmed_at: null });
    const waiting = JSON.parse(
      text(await client.callTool({ name: "list_approvals", arguments: {} })),
    ) as Array<{
      id: string;
      raisedByThisConnector: boolean;
    }>;
    expect(waiting.find((a) => a.id === APPROVAL)?.raisedByThisConnector).toBe(true);

    const approved = await client.callTool({
      name: "answer_approval",
      arguments: { approvalId: APPROVAL, decision: "approve" },
    });
    expect(approved.isError).not.toBe(true);
    expect(
      t.kernel.db.prepare(`SELECT confirmed_by FROM approvals WHERE id = ?`).get(APPROVAL),
    ).toEqual({ confirmed_by: "dot" });
  });

  it("scopes steer and approvals to the calling client, not just to any Dot thread", async () => {
    const t = await setup();
    const client = await t.connect("dot");
    t.kernel.db
      .prepare(
        `INSERT INTO mcp_dot_threads (thread_id, client_id, created_at) VALUES (?, 'other-client', 'x')`,
      )
      .run(THREAD);
    approvalIn(t, APPROVAL, THREAD);

    const steered = await client.callTool({
      name: "steer_session",
      arguments: { threadId: THREAD, message: "hi" },
    });
    const answered = await client.callTool({
      name: "answer_approval",
      arguments: { approvalId: APPROVAL, decision: "approve" },
    });
    expect(steered.isError).toBe(true);
    expect(answered.isError).toBe(true);
    expect(t.calls).toEqual([]);
  });

  it("leaves approvals for settings, deletion, spending and posting to the owner in Noctis", async () => {
    const t = await setup();
    const client = await t.connect("dot");
    t.kernel.db
      .prepare(
        `INSERT INTO mcp_dot_threads (thread_id, client_id, created_at) VALUES (?, 'client-1', 'x')`,
      )
      .run(THREAD);
    const classes = [
      "destructive",
      "spend",
      "message_send",
      "publish",
      "production_deploy",
      "credential_security",
    ];

    for (const [i, operationClass] of classes.entries()) {
      const id = `0199a000-0000-7000-8000-00000000b${String(i).padStart(3, "0")}`;
      approvalIn(t, id, THREAD, "require_confirmation", operationClass);
      const result = await client.callTool({
        name: "answer_approval",
        arguments: { approvalId: id, decision: "approve" },
      });
      expect(result.isError, operationClass).toBe(true);
      expect(text(result), operationClass).toContain("in Noctis");
      expect(
        t.kernel.db.prepare(`SELECT confirmed_at FROM approvals WHERE id = ?`).get(id),
        operationClass,
      ).toEqual({ confirmed_at: null });
    }
  });

  it("checks a proposed task's folder and PC against the shared folders", async () => {
    const t = await setup();
    const client = await t.connect("dot");
    const base = {
      name: "n",
      prompt: "p",
      model: { providerId: "claude", model: "sonnet" },
      trigger: { kind: "repeat", rule: { kind: "interval", hours: 1 } },
    };
    for (const args of [
      { ...base, nodeId: NODE, rootGrantId: "nope" },
      { ...base, nodeId: "0199a000-0000-7000-8000-0000000000c2", rootGrantId: "w" },
    ]) {
      const result = await client.callTool({ name: "propose_task", arguments: args });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain("list_folders");
    }

    // A real pair passes the check and reaches the task service, which makes tasks paused.
    const through = await client.callTool({
      name: "propose_task",
      arguments: { ...base, nodeId: NODE, rootGrantId: "w" },
    });
    expect(text(through)).not.toContain("list_folders");
  });

  it("saves an inbox note and returns notes read-only", async () => {
    const t = await setup();
    const client = await t.connect("dot");
    const saved = await client.callTool({
      name: "save_inbox_note",
      arguments: { title: "Plan", body: "On 2026-12-08 we picked the blue plan. See [[Note]]." },
    });
    const path = (JSON.parse(text(saved)) as { saved: string }).saved;
    expect(path).toMatch(/^inbox\/2.*plan\.md$/);
    expect(readFileSync(join(t.root.path, path), "utf8")).toContain("\nsource: dot\n");
    expect(readdirSync(join(t.root.path, "inbox")).length).toBe(1);

    const found = text(
      await client.callTool({ name: "vault_search", arguments: { query: "blue" } }),
    );
    expect(found).toContain("reference/note.md");
  });

  it("creates a reminder and proposes a note change that waits for the owner", async () => {
    const t = await setup();
    const client = await t.connect("dot");
    const reminder = await client.callTool({
      name: "create_reminder",
      arguments: {
        text: "call mum",
        trigger: { kind: "at", at: "2030-01-01T10:00:00.000Z" },
      },
    });
    expect(reminder.isError).not.toBe(true);
    expect(
      JSON.parse(text(await client.callTool({ name: "list_reminders", arguments: {} }))),
    ).toHaveLength(1);

    const revision = await client.callTool({
      name: "propose_vault_revision",
      arguments: {
        path: "reference/note.md",
        find: "blue plan",
        replace: "green plan",
        reason: "The owner changed their mind on the call.",
      },
    });
    expect(JSON.parse(text(revision))).toMatchObject({ status: "pending" });
    expect(readFileSync(join(t.root.path, "reference/note.md"), "utf8")).toContain("blue plan");
  });

  it("creates and lists to-dos and Noctis notes without asking, keeping to-dos apart from reminders", async () => {
    const t = await setup();
    const client = await t.connect("dot");
    const todo = await client.callTool({
      name: "create_todo",
      arguments: { text: "renew passport" },
    });
    expect(todo.isError).not.toBe(true);
    await client.callTool({
      name: "create_reminder",
      arguments: { text: "call mum", trigger: { kind: "at", at: "2030-01-01T10:00:00.000Z" } },
    });
    const todos = JSON.parse(
      text(await client.callTool({ name: "list_todos", arguments: {} })),
    ) as Array<{ text: string }>;
    expect(todos.map((x) => x.text)).toEqual(["renew passport"]);

    const note = await client.callTool({
      name: "create_note",
      arguments: { title: "Gift ideas", body: "A kettle for Mum." },
    });
    expect(note.isError).not.toBe(true);
    await client.callTool({ name: "create_note", arguments: { title: "Other", body: "x" } });
    const all = JSON.parse(text(await client.callTool({ name: "list_notes", arguments: {} }))) as unknown[];
    expect(all).toHaveLength(2);
    const found = JSON.parse(
      text(await client.callTool({ name: "list_notes", arguments: { query: "kettle" } })),
    ) as Array<{ title: string; body: string }>;
    expect(found).toMatchObject([{ title: "Gift ideas", body: "A kettle for Mum." }]);
    expect(
      t.kernel.db.prepare(`SELECT json_extract(data_json,'$.identityId') AS i FROM notes LIMIT 1`).get(),
    ).toEqual({ i: "vesper" });
  });
});
