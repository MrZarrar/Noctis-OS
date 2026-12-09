import type { OrchestrationEvent } from "@noctis/contracts";
import { describe, expect, it } from "vitest";

import { searchSetup } from "../vault/search-fixture.js";
import { readFeed, recordFeed } from "./feed.js";

const THREAD = "0199a000-0000-7000-8000-0000000000e1";
const APPROVAL = "0199a000-0000-7000-8000-0000000000a1";
const TURN = "0199a000-0000-7000-8000-0000000000b1";
const NOW = Date.parse("2026-12-09T10:00:00.000Z");

let sequence = 0;
function event(type: string, streamId: string, payload: Record<string, unknown>): OrchestrationEvent {
  sequence += 1;
  return {
    id: `0199a000-0000-7000-8000-${String(sequence).padStart(12, "0")}`,
    sequence,
    streamType: "identity",
    streamId,
    type,
    actorType: "system",
    actorId: "system",
    payloadVersion: 1,
    payload,
    correlationId: "0199a000-0000-7000-8000-0000000000ff",
    occurredAt: new Date(NOW).toISOString(),
  } as OrchestrationEvent;
}

function setup() {
  const t = searchSetup([]);
  const db = t.kernel.db;
  db.exec("PRAGMA foreign_keys = OFF");
  db.prepare(
    `INSERT INTO identity_turns (id, thread_id, user_message_id, node_job_id, provider_id, model_json, status, items_json, started_at)
     VALUES (?, ?, 'm', 'job-1', 'claude', '{}', 'running', '[]', '2026-12-09')`,
  ).run(TURN, THREAD);
  db.prepare(
    `INSERT INTO approvals (id, actor_id, operation_class, capability, target_json, consequence_summary,
        reversibility, idempotency_key, outcome, policy_id, reason_codes_json, requested_at, decided_at, node_job_id)
     VALUES (?, 'vesper', 'external_write', 'runtime.tool_call', '{"type":"command","id":"x"}', 'push the branch',
        'reversible', 'k', 'require_confirmation', 'p', '[]', '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z', 'job-1')`,
  ).run(APPROVAL);
  return t;
}

const asked = () =>
  event("authority.decision_recorded.v1", APPROVAL, {
    requestId: APPROVAL,
    outcome: "require_confirmation",
    capability: "runtime.tool_call",
    target: { type: "command", id: "x" },
    nodeJobId: "job-1",
  });

describe("the Dot feed", () => {
  it("writes needs_you for a waiting approval, marked when Dot started the thread, and resolves it when decided", () => {
    const t = setup();
    t.kernel.db
      .prepare(`INSERT INTO mcp_dot_threads (thread_id, client_id, created_at) VALUES (?, 'c', 'x')`)
      .run(THREAD);

    const added = recordFeed(t.kernel.db, [asked()], NOW);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({
      kind: "needs_you",
      threadId: THREAD,
      body: "push the branch",
      options: ["approve", "decline"],
      startedByDot: true,
    });

    recordFeed(t.kernel.db, [asked()], NOW);
    expect(readFeed(t.kernel.db, "c", {}).items).toHaveLength(1);

    recordFeed(t.kernel.db, [event("authority.confirmed.v1", APPROVAL, {})], NOW + 1000);
    expect(readFeed(t.kernel.db, "fresh", {}).items[0]?.resolvedAt).toBe(
      new Date(NOW + 1000).toISOString(),
    );
  });

  it("ignores decisions nobody has to make, and writes failed, finished and task_done", () => {
    const t = setup();
    const out = recordFeed(
      t.kernel.db,
      [
        event("authority.decision_recorded.v1", APPROVAL, { outcome: "allow", requestId: APPROVAL }),
        event("identity.turn_completed.v1", THREAD, {
          turnId: TURN,
          threadId: THREAD,
          status: "failed",
          failureReason: "runtime_declined",
        }),
        event("identity.turn_completed.v1", THREAD, { turnId: "t2", threadId: THREAD, status: "completed" }),
        event("identity.turn_completed.v1", THREAD, { turnId: "t3", threadId: THREAD, status: "cancelled" }),
        event("task.run_completed.v1", "task-1", { id: "run-1", name: "Nightly", status: "completed", result: "ok" }),
        event("task.run_completed.v1", "task-1", { id: "run-2", name: "Nightly", status: "failed", reason: "boom" }),
      ],
      NOW,
    );
    expect(out.map((i) => i.kind)).toEqual(["failed", "finished", "task_done", "failed"]);
    expect(out[0]?.startedByDot).toBe(false);
  });

  it("never records vault upkeep turns as finished", () => {
    const t = setup();
    t.kernel.db
      .prepare(
        `INSERT INTO identity_threads (id, identity_id, title, created_at, updated_at) VALUES (?, 'vesper', 'Vault upkeep', 'x', 'x')`,
      )
      .run(THREAD);
    const out = recordFeed(
      t.kernel.db,
      [event("identity.turn_completed.v1", THREAD, { turnId: "t2", threadId: THREAD, status: "completed" })],
      NOW,
    );
    expect(out).toEqual([]);
  });

  it("reads from a per-client cursor, keeps unresolved needs_you, and caps at 20", () => {
    const t = setup();
    recordFeed(t.kernel.db, [asked()], NOW);
    const done = (n: number) =>
      event("identity.turn_completed.v1", THREAD, { turnId: `t${String(n)}`, threadId: THREAD, status: "completed" });
    recordFeed(t.kernel.db, Array.from({ length: 25 }, (_, i) => done(i)), NOW + 5);

    const first = readFeed(t.kernel.db, "a", {});
    expect(first.items).toHaveLength(20);
    expect(first.items.some((i) => i.kind === "needs_you")).toBe(true);
    expect(first.omitted).toBe(6);

    // Nothing new for "a", but the open needs_you stays; "b" has its own cursor.
    const second = readFeed(t.kernel.db, "a", {});
    expect(second.items.map((i) => i.kind)).toEqual(["needs_you"]);
    expect(readFeed(t.kernel.db, "b", {}).items).toHaveLength(20);

    recordFeed(t.kernel.db, [done(99)], NOW + 10);
    expect(readFeed(t.kernel.db, "a", {}).items.map((i) => i.kind)).toEqual(["finished", "needs_you"]);
  });

  it("honours since over the cursor", () => {
    const t = setup();
    recordFeed(t.kernel.db, [asked()], NOW);
    readFeed(t.kernel.db, "a", {});
    const again = readFeed(t.kernel.db, "a", { since: "2026-12-09T09:00:00.000Z" });
    expect(again.items).toHaveLength(1);
  });
});
