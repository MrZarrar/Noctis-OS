import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";

import { afterEach, describe, expect, it } from "vitest";

import { searchSetup } from "../vault/search-fixture.js";
import { createReminder, updateReminder } from "../productivity/service.js";
import { revokeDotAccess } from "./oauth.js";
import { registerDotTools } from "./dot-tools.js";
import type { DotDeps } from "./dot-tools.js";
import { recordFeed } from "./feed.js";
import type { FeedItem } from "./feed.js";
import { createPusher } from "./events.js";
import type { PushKind } from "./events.js";
import { handleMcpRequest } from "./server.js";
import type { McpDeps } from "./server.js";
import { mintMcpToken } from "./tokens.js";

const SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
const URL_OK = "https://api.openai.com/v1/hooks/abc";

let servers: Server[] = [];
afterEach(() => {
  for (const server of servers) server.close();
  servers = [];
});

interface Call {
  url: string;
  headers: Record<string, string>;
  body: string;
}
const hookBody = (body: string): { challenge?: string } =>
  JSON.parse(body) as { challenge?: string };
const assignmentBody = (call: Call): { eventId: string; data: { todoId: string } } =>
  JSON.parse(call.body) as { eventId: string; data: { todoId: string } };

async function setup(
  options: {
    kinds?: PushKind[];
    answer?: (call: Call, n: number) => Response | Promise<Response> | Error;
  } = {},
) {
  const fixture = searchSetup([]);
  const calls: Call[] = [];
  const sleeps: number[] = [];
  let active = 0;
  let overlap = 0;
  const answer =
    options.answer ??
    ((call: Call) => {
      const parsed = JSON.parse(call.body) as { type?: string; challenge?: string };
      return parsed.type === "verification"
        ? new Response(JSON.stringify({ challenge: parsed.challenge }), { status: 200 })
        : new Response("", { status: 200 });
    });
  const fakeFetch = (async (url: string, init: RequestInit) => {
    const call = { url, headers: init.headers as Record<string, string>, body: typeof init.body === "string" ? init.body : "" };
    calls.push(call);
    active += 1;
    overlap = Math.max(overlap, active);
    await Promise.resolve();
    try {
      const result = await answer(call, calls.length);
      if (result instanceof Error) throw result;
      return result;
    } finally {
      active -= 1;
    }
  }) as unknown as typeof fetch;
  const events = {
    kernel: fixture.kernel,
    fetch: fakeFetch,
    sleep: (ms: number) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    pushKinds: () => options.kinds ?? (["needs_you", "failed", "finished_dot"] as PushKind[]),
  };
  const pusher = createPusher(events);
  fixture.kernel.broker.subscribe((committed) => {
    pusher.push(recordFeed(fixture.kernel.db, committed, fixture.kernel.clock.now()));
  });
  const dotDeps = {
    kernel: fixture.kernel,
    events: { deps: events, pusher },
  } as unknown as DotDeps;
  const deps: McpDeps = {
    kernel: fixture.kernel,
    dotEnabled: () => true,
    registerDotTools: (server, subject) => registerDotTools(server, dotDeps, subject),
  };
  const server = createServer((req, res) => void handleMcpRequest(deps, req, res));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const url = `http://127.0.0.1:${String(typeof address === "object" && address !== null ? address.port : 0)}/mcp`;
  const token = mintMcpToken(fixture.kernel.db, "dot", 3_600_000, "client-1", fixture.kernel.clock.now());
  const rpc = async (method: string, params: unknown = {}) => {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return (await response.json()) as {
      result?: Record<string, unknown>;
      error?: { code: number; message: string; data?: { reason?: string } };
    };
  };
  const subscribe = (delivery: Record<string, unknown> = {}, args: unknown = {}) =>
    rpc("events/subscribe", {
      name: "noctis.update",
      arguments: args,
      delivery: { mode: "webhook", url: URL_OK, secret: SECRET, ...delivery },
    });
  return { ...fixture, calls, sleeps, overlap: () => overlap, pusher, rpc, subscribe };
}

const item = (over: Partial<FeedItem> = {}): FeedItem => ({
  seq: 5,
  id: "0199a000-0000-7000-8000-0000000000aa",
  kind: "needs_you",
  title: "Approval needed",
  body: "push the branch",
  options: ["approve", "decline"],
  startedByDot: false,
  createdAt: "2026-12-09T10:00:00.000Z",
  ...over,
});

const rows = (t: Awaited<ReturnType<typeof setup>>) =>
  t.kernel.db.prepare(`SELECT * FROM dot_subscriptions`).all();

describe("MCP Events on the Dot server", () => {
  it("advertises the events capability and lists noctis.update with a kinds filter", async () => {
    const t = await setup();
    const init = await t.rpc("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "t", version: "1" },
    });
    expect(init.result?.capabilities).toMatchObject({ events: {} });

    const listed = await t.rpc("events/list");
    const events = listed.result?.events as Array<Record<string, unknown>>;
    expect(events.map((event) => event.name)).toEqual(["noctis.update", "noctis.todo_assigned"]);
    expect(events[0]).toMatchObject({ name: "noctis.update", delivery: ["webhook"] });
    expect(JSON.stringify(events[0]?.inputSchema)).toContain("kinds");
  });

  it("verifies the callback with a signed challenge, then stores one subscription per identity", async () => {
    const t = await setup();
    const first = await t.subscribe({}, { kinds: ["needs_you"] });
    expect(first.error).toBeUndefined();
    expect(first.result).toMatchObject({ truncated: false, cursor: null });
    expect(typeof first.result?.id).toBe("string");
    expect(typeof first.result?.refreshBefore).toBe("string");

    const verification = t.calls[0];
    expect(JSON.parse(verification?.body ?? "{}")).toMatchObject({ type: "verification" });
    expect(verification?.headers["X-MCP-Subscription-Id"]).toBe(first.result?.id);
    expect(verification?.headers["webhook-signature"]).toMatch(/^v1,/);

    const again = await t.subscribe({}, { kinds: ["needs_you"] });
    expect(again.result?.id).toBe(first.result?.id);
    expect(rows(t)).toHaveLength(1);
    // Unchanged url and secret: the earlier verification still counts.
    expect(t.calls).toHaveLength(1);
  });

  it("refuses a webhook that is not an OpenAI or ChatGPT https host, a bad secret and a failed challenge", async () => {
    const t = await setup();
    for (const url of [
      "http://api.openai.com/x",
      "https://evil.example.com/x",
      "https://openai.com.evil.example/x",
      "https://127.0.0.1/x",
      "https://api.openai.com:8443/x",
    ]) {
      expect((await t.subscribe({ url })).error?.code).toBe(-32602);
    }
    expect((await t.subscribe({ secret: "plain" })).error?.code).toBe(-32602);
    expect((await t.subscribe({ secret: `whsec_${Buffer.alloc(8).toString("base64")}` })).error?.code).toBe(-32602);
    expect(t.calls).toHaveLength(0);

    const wrong = await setup({ answer: () => new Response(JSON.stringify({ challenge: "no" }), { status: 200 }) });
    const failed = await wrong.subscribe();
    expect(failed.error).toMatchObject({ code: -32015, data: { reason: "challenge_failed" } });
    expect(rows(wrong)).toHaveLength(0);

    const down = await setup({ answer: () => new Error("timeout") });
    expect((await down.subscribe()).error?.data?.reason).toBe("timeout");
  }, 30_000);

  it("unsubscribes idempotently, and Disconnect deletes every subscription", async () => {
    const t = await setup();
    await t.subscribe();
    const gone = await t.rpc("events/unsubscribe", {
      name: "noctis.update",
      arguments: {},
      delivery: { url: URL_OK },
    });
    expect(gone.result).toEqual({});
    expect(rows(t)).toHaveLength(0);
    expect((await t.rpc("events/unsubscribe", { name: "noctis.update", arguments: {}, delivery: { url: URL_OK } })).result).toEqual({});

    await t.subscribe();
    revokeDotAccess(t.kernel.db, t.kernel.clock.now());
    expect(rows(t)).toHaveLength(0);
  });
});

function assignmentSubscription(t: Awaited<ReturnType<typeof setup>>) {
  return t.rpc("events/subscribe", {
    name: "noctis.todo_assigned",
    delivery: { mode: "webhook", url: URL_OK, secret: SECRET },
  });
}

async function tool(t: Awaited<ReturnType<typeof setup>>, name: string, args = {}) {
  const response = await t.rpc("tools/call", { name, arguments: args });
  expect(response.error).toBeUndefined();
  const result = response.result as { isError?: boolean; content: Array<{ text: string }> };
  expect(result.isError).not.toBe(true);
  return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
}

describe("to-dos assigned to Jarvis", () => {
  const owner = {
    actorId: "fixture-owner",
    actorType: "user" as const,
    correlationId: "0199a000-0000-7000-8000-0000000000f1",
  };

  it("pushes only an explicit checkbox transition and rejects a stale assignment after unchecking", async () => {
    const t = await setup();
    expect((await assignmentSubscription(t)).error).toBeUndefined();
    expect((await t.subscribe()).error).toBeUndefined();
    t.calls.length = 0;
    const text = "Catalogue the observatory's spare lenses";
    const deferred = createReminder(t.kernel, owner, {
      text,
      trigger: null,
      idempotencyKey: "defer",
    });
    if (!deferred.ok) throw new Error("fixture failed to create a to-do");
    const todoId = deferred.value.id;
    t.kernel.db
      .prepare(
        "UPDATE reminders SET data_json = json_remove(data_json, '$.jarvisAssignmentId') WHERE id = ?",
      )
      .run(todoId);
    expect(await tool(t, "read_todo", { todoId })).toMatchObject({ assignedToJarvis: false });
    await t.pusher.idle();
    expect(t.calls).toHaveLength(0);

    const set = (assignToJarvis: boolean, expectedRevision: number) =>
      updateReminder(t.kernel, owner, {
        reminderId: todoId,
        expectedRevision,
        idempotencyKey: `toggle-${expectedRevision}`,
        text,
        trigger: null,
        assignToJarvis,
      });
    expect(set(true, 0).ok).toBe(true);
    expect(set(true, 1).ok).toBe(true);
    await t.pusher.idle();
    expect(t.calls).toHaveLength(1);
    const sent = assignmentBody(t.calls[0]!);
    expect(sent).toMatchObject({
      name: "noctis.todo_assigned",
      data: { todoId, assignmentId: sent.eventId },
    });
    expect(await tool(t, "read_todo", { todoId })).toMatchObject({
      assignedToJarvis: true,
      assignmentId: sent.eventId,
    });
    expect(set(false, 2).ok).toBe(true);
    expect(await tool(t, "read_todo", { todoId })).toMatchObject({ assignedToJarvis: false });
    expect(
      await tool(t, "claim_todo_assignment", { todoId, assignmentId: sent.eventId }),
    ).toMatchObject({ claimed: false });
    expect(set(true, 3).ok).toBe(true);
    await t.pusher.idle();
    expect(t.calls).toHaveLength(2);
    const reassigned = assignmentBody(t.calls[1]!);
    expect(reassigned.data.todoId).toBe(todoId);
    expect(reassigned.eventId).not.toBe(sent.eventId);
    expect(
      await tool(t, "claim_todo_assignment", { todoId, assignmentId: sent.eventId }),
    ).toMatchObject({ claimed: false });
  });

  it("creates assigned and ordinary voice to-dos and claims one start across delivery retries", async () => {
    const t = await setup({
      answer: (call, attempt) => {
        const { challenge } = hookBody(call.body);
        if (challenge) return new Response(JSON.stringify({ challenge }));
        return new Response("", { status: attempt === 2 ? 503 : 200 });
      },
    });
    expect((await assignmentSubscription(t)).error).toBeUndefined();
    const ordinaryArgs = { text: "Check the telescope cover", idempotencyKey: "fixture-voice-0" };
    const ordinary = await tool(t, "create_todo", ordinaryArgs);
    expect(ordinary.assignedToJarvis).toBe(false);
    expect(await tool(t, "create_todo", ordinaryArgs)).toEqual(ordinary);
    await t.pusher.idle();
    expect(t.calls).toHaveLength(1);
    const args = {
      text: "Summarise the fictional star chart",
      assignToJarvis: true,
      idempotencyKey: "fixture-voice-1",
    };
    const assigned = await tool(t, "create_todo", args);
    expect(assigned.assignedToJarvis).toBe(true);
    expect(typeof assigned.assignmentId).toBe("string");
    expect(await tool(t, "create_todo", args)).toEqual(assigned);
    await t.pusher.idle();
    expect(t.calls).toHaveLength(3);
    const [, first, retry] = t.calls;
    expect(first!.body).toBe(retry!.body);
    expect(first!.headers["webhook-id"]).toBe(retry!.headers["webhook-id"]);
    expect(JSON.parse(retry!.body)).toMatchObject({
      eventId: assigned.assignmentId,
      data: { todoId: assigned.id, assignmentId: assigned.assignmentId },
    });
    expect(await tool(t, "noctis_updates")).toMatchObject({
      items: [expect.objectContaining({ kind: "todo_assigned", todoId: assigned.id })],
    });
    const claim = { todoId: assigned.id, assignmentId: assigned.assignmentId };
    const runs = await Promise.all([
      tool(t, "claim_todo_assignment", claim),
      tool(t, "claim_todo_assignment", claim),
    ]);
    expect(runs.filter((run) => run.claimed)).toMatchObject([
      { claimed: true, todo: { text: args.text } },
    ]);
    expect(await tool(t, "noctis_updates")).toMatchObject({ items: [] });
    expect(t.kernel.db.prepare("SELECT count(*) AS count FROM reminders").get()).toEqual({
      count: 2,
    });
  });
});

describe("pushing a feed item", () => {
  it("skips and deletes a subscription whose client has no live token", async () => {
    for (const kill of [
      `UPDATE mcp_tokens SET revoked_at = '2000-01-01T00:00:00.000Z'`,
      `UPDATE mcp_tokens SET expires_at = '2000-01-01T00:00:00.000Z'`,
    ]) {
      const t = await setup();
      await t.subscribe();
      t.calls.length = 0;
      t.kernel.db.prepare(kill).run();
      t.pusher.push([item()]);
      await t.pusher.idle();

      expect(t.calls).toHaveLength(0);
      expect(rows(t)).toHaveLength(0);
    }
  });

  it("signs a one-event delivery the Standard Webhooks way", async () => {
    const t = await setup();
    await t.subscribe();
    t.calls.length = 0;
    t.pusher.push([item()]);
    await t.pusher.idle();

    const call = t.calls[0];
    expect(call?.url).toBe(URL_OK);
    const body: unknown = JSON.parse(call?.body ?? "{}");
    expect(body).toMatchObject({
      eventId: item().id,
      name: "noctis.update",
      data: { kind: "needs_you", title: "Approval needed", options: ["approve", "decline"] },
      cursor: "5",
    });
    expect(Buffer.byteLength(call?.body ?? "")).toBeLessThan(262_144);
    const headers = call?.headers ?? {};
    expect(headers["webhook-id"]).toBe(item().id);
    expect(headers["X-MCP-Subscription-Id"]).toBeDefined();
    const expected = createHmac("sha256", Buffer.from(SECRET.slice(6), "base64"))
      .update(`${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${call?.body}`)
      .digest("base64");
    expect(headers["webhook-signature"]).toBe(`v1,${expected}`);
  });

  it("pushes by the dotPushKinds setting and the subscription's own kinds", async () => {
    const t = await setup();
    await t.subscribe({}, { kinds: ["needs_you", "finished"] });
    t.calls.length = 0;
    t.pusher.push([
      item({ id: "a", kind: "failed" }),
      item({ id: "b", kind: "finished", startedByDot: false }),
      item({ id: "c", kind: "task_done" }),
      item({ id: "d", kind: "finished", startedByDot: true }),
      item({ id: "e", kind: "needs_you" }),
    ]);
    await t.pusher.idle();
    expect(t.calls.map((c) => c.headers["webhook-id"])).toEqual(["d", "e"]);

    const all = await setup({ kinds: ["finished", "task_done"] });
    await all.subscribe();
    all.calls.length = 0;
    all.pusher.push([item({ id: "b", kind: "finished" }), item({ id: "c", kind: "task_done" }), item({ id: "n" })]);
    await all.pusher.idle();
    expect(all.calls.map((c) => c.headers["webhook-id"])).toEqual(["b", "c"]);
  });

  it("keeps one delivery in flight per subscription and retries with backoff on the same event id", async () => {
    let failures = 2;
    const t = await setup({
      answer: (call) => {
        const parsed = JSON.parse(call.body) as { type?: string; challenge?: string };
        if (parsed.type === "verification") {
          return new Response(JSON.stringify({ challenge: parsed.challenge }), { status: 200 });
        }
        if (failures > 0) {
          failures -= 1;
          return new Response("", { status: 503 });
        }
        return new Response("", { status: 200 });
      },
    });
    await t.subscribe();
    t.calls.length = 0;
    t.pusher.push([item({ id: "a" }), item({ id: "b" })]);
    await t.pusher.idle();

    expect(t.calls.map((c) => c.headers["webhook-id"])).toEqual(["a", "a", "a", "b"]);
    expect(t.sleeps).toEqual([1000, 5000]);
    expect(t.overlap()).toBe(1);
  });

  it("gives up after the last retry, drops the subscription on 410 and does not retry 413", async () => {
    const stuck = await setup({
      answer: (call) =>
        call.body.includes('"verification"')
          ? new Response(JSON.stringify({ challenge: hookBody(call.body).challenge }), { status: 200 })
          : new Response("", { status: 500 }),
    });
    await stuck.subscribe();
    stuck.calls.length = 0;
    stuck.pusher.push([item()]);
    await stuck.pusher.idle();
    expect(stuck.calls).toHaveLength(5);

    for (const status of [410, 413]) {
      const t = await setup({
        answer: (call) =>
          call.body.includes('"verification"')
            ? new Response(JSON.stringify({ challenge: hookBody(call.body).challenge }), { status: 200 })
            : new Response("", { status }),
      });
      await t.subscribe();
      t.calls.length = 0;
      t.pusher.push([item()]);
      await t.pusher.idle();
      expect(t.calls).toHaveLength(1);
      expect(rows(t)).toHaveLength(status === 410 ? 0 : 1);
    }
  }, 30_000);

  it("does not deliver to an expired subscription", async () => {
    const t = await setup();
    await t.subscribe();
    t.kernel.db.prepare(`UPDATE dot_subscriptions SET expires_at = '2000-01-01T00:00:00.000Z'`).run();
    t.calls.length = 0;
    t.pusher.push([item()]);
    await t.pusher.idle();
    expect(t.calls).toHaveLength(0);
    expect(rows(t)).toHaveLength(0);
  });
});
