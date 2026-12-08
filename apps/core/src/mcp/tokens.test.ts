import { describe, expect, it } from "vitest";

import { searchSetup } from "../vault/search-fixture.js";
import {
  mintMcpToken,
  revokeMcpTokens,
  revokeNodeAgentTokens,
  revokeThreadAgentTokens,
  verifyMcpToken,
} from "./tokens.js";

const HOUR = 3_600_000;

describe("mcp tokens", () => {
  it("verifies a minted token with its scope and subject", () => {
    const { kernel } = searchSetup([]);
    const token = mintMcpToken(kernel.db, "agent", HOUR, "thread-1", kernel.clock.now());
    expect(verifyMcpToken(kernel.db, token, kernel.clock.now())).toEqual({
      scope: "agent",
      subject: "thread-1",
    });
  });

  it("stores only a digest of the token", () => {
    const { kernel } = searchSetup([]);
    const token = mintMcpToken(kernel.db, "dot", HOUR, "client", kernel.clock.now());
    const rows = kernel.db.prepare(`SELECT token_hash FROM mcp_tokens`).all() as Array<{
      token_hash: string;
    }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token_hash).not.toContain(token);
    expect(rows[0]?.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("refuses unknown, expired and revoked tokens", () => {
    const { kernel } = searchSetup([]);
    const now = kernel.clock.now();
    const token = mintMcpToken(kernel.db, "agent", HOUR, "t", now);
    expect(verifyMcpToken(kernel.db, "nope", now)).toBeUndefined();
    expect(verifyMcpToken(kernel.db, "", now)).toBeUndefined();
    expect(verifyMcpToken(kernel.db, token, now + HOUR + 1)).toBeUndefined();
    expect(revokeMcpTokens(kernel.db, "agent", "t", now)).toBe(1);
    expect(verifyMcpToken(kernel.db, token, now)).toBeUndefined();
  });

  it("revokes by scope without touching the other scope", () => {
    const { kernel } = searchSetup([]);
    const now = kernel.clock.now();
    const dot = mintMcpToken(kernel.db, "dot", HOUR, "c1", now);
    const agent = mintMcpToken(kernel.db, "agent", HOUR, "c1", now);
    expect(revokeMcpTokens(kernel.db, "dot", undefined, now)).toBe(1);
    expect(verifyMcpToken(kernel.db, dot, now)).toBeUndefined();
    expect(verifyMcpToken(kernel.db, agent, now)?.scope).toBe("agent");
  });

  it("revokes the agent tokens of jobs with a turn running on a node", () => {
    const { kernel } = searchSetup([]);
    const now = kernel.clock.now();
    kernel.db.exec("PRAGMA foreign_keys = OFF");
    const turn = kernel.db.prepare(
      `INSERT INTO identity_turns (id, thread_id, user_message_id, node_id, node_job_id, provider_id, model_json, status, items_json, started_at)
       VALUES (?, ?, ?, ?, ?, 'claude', '{}', ?, '[]', ?)`,
    );
    turn.run("t1", "thread-a", "m1", "node-1", "job-a", "running", "2026-12-08");
    turn.run("t2", "thread-b", "m2", "node-2", "job-b", "running", "2026-12-08");
    turn.run("t3", "thread-c", "m3", "node-1", "job-c", "completed", "2026-12-08");
    const a = mintMcpToken(kernel.db, "agent", HOUR, "job-a", now);
    const b = mintMcpToken(kernel.db, "agent", HOUR, "job-b", now);
    const c = mintMcpToken(kernel.db, "agent", HOUR, "job-c", now);

    expect(revokeNodeAgentTokens(kernel.db, "node-1", now)).toBe(1);
    expect(verifyMcpToken(kernel.db, a, now)).toBeUndefined();
    expect(verifyMcpToken(kernel.db, b, now)).toBeDefined();
    expect(verifyMcpToken(kernel.db, c, now)).toBeDefined();
  });

  it("revokes the agent tokens of every job a thread has run", () => {
    const { kernel } = searchSetup([]);
    const now = kernel.clock.now();
    kernel.db.exec("PRAGMA foreign_keys = OFF");
    const turn = kernel.db.prepare(
      `INSERT INTO identity_turns (id, thread_id, user_message_id, node_job_id, provider_id, model_json, status, items_json, started_at)
       VALUES (?, ?, ?, ?, 'claude', '{}', 'running', '[]', '2026-12-08')`,
    );
    turn.run("t1", "thread-a", "m1", "job-a");
    turn.run("t2", "thread-a", "m2", "job-b");
    turn.run("t3", "thread-b", "m3", "job-c");
    const tokens = ["job-a", "job-b", "job-c"].map((job) =>
      mintMcpToken(kernel.db, "agent", HOUR, job, now),
    );

    expect(revokeThreadAgentTokens(kernel.db, "thread-a", now)).toBe(2);
    expect(tokens.map((t) => verifyMcpToken(kernel.db, t, now) !== undefined)).toEqual([
      false,
      false,
      true,
    ]);
  });
});
