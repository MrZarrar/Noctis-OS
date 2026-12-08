import { describe, expect, it } from "vitest";

import { searchSetup } from "../vault/search-fixture.js";
import { AGENT_TOKEN_TTL_MS, createMemoryTokens } from "./agent.js";
import { revokeMcpTokens, verifyMcpToken } from "./tokens.js";

const turn = { threadId: "thread-1", model: { providerId: "claude", model: "m" }, prompt: "hi" };
const job = { id: "job-1", capability: "runtime.turn" };

describe("the memory token a Claude or Codex turn carries", () => {
  it("is scoped to the job and lapses after the window", () => {
    const { kernel } = searchSetup([]);
    const now = kernel.clock.now();
    const tokens = createMemoryTokens(kernel.db);
    for (const providerId of ["claude", "codex"]) {
      const out = tokens.prepare(now, job, { ...turn, model: { providerId, model: "m" } }) as {
        memoryToken: string;
      };
      expect(verifyMcpToken(kernel.db, out.memoryToken, now)).toEqual({
        scope: "agent",
        subject: "job-1",
      });
      expect(
        verifyMcpToken(kernel.db, out.memoryToken, now + AGENT_TOKEN_TTL_MS + 1),
      ).toBeUndefined();
    }
  });

  it("is new for every dispatch, never reused or extended", () => {
    const { kernel } = searchSetup([]);
    const now = kernel.clock.now();
    const tokens = createMemoryTokens(kernel.db);
    const first = tokens.prepare(now, job, turn) as { memoryToken: string };
    const second = tokens.prepare(now + 1000, job, turn) as { memoryToken: string };
    expect(second.memoryToken).not.toBe(first.memoryToken);
    // The first keeps its original expiry.
    expect(
      verifyMcpToken(kernel.db, first.memoryToken, now + AGENT_TOKEN_TTL_MS + 1),
    ).toBeUndefined();
  });

  it("is the job's own: revoking one job leaves a concurrent job's token alone", () => {
    const { kernel } = searchSetup([]);
    const now = kernel.clock.now();
    const tokens = createMemoryTokens(kernel.db);
    const a = tokens.prepare(now, { ...job, id: "job-a" }, turn) as { memoryToken: string };
    const b = tokens.prepare(now, { ...job, id: "job-b" }, turn) as { memoryToken: string };
    expect(revokeMcpTokens(kernel.db, "agent", "job-a", now)).toBe(1);
    expect(verifyMcpToken(kernel.db, a.memoryToken, now)).toBeUndefined();
    expect(verifyMcpToken(kernel.db, b.memoryToken, now)).toBeDefined();
  });

  it("dies with the job's other agent tokens when they are revoked", () => {
    const { kernel } = searchSetup([]);
    const now = kernel.clock.now();
    const tokens = createMemoryTokens(kernel.db);
    const a = tokens.prepare(now, job, turn) as { memoryToken: string };
    const b = tokens.prepare(now, job, turn) as { memoryToken: string };
    expect(revokeMcpTokens(kernel.db, "agent", "job-1", now)).toBe(2);
    expect(verifyMcpToken(kernel.db, a.memoryToken, now)).toBeUndefined();
    expect(verifyMcpToken(kernel.db, b.memoryToken, now)).toBeUndefined();
  });

  it("is left off toolless turns, other agents and other jobs", () => {
    const { kernel } = searchSetup([]);
    const now = kernel.clock.now();
    const tokens = createMemoryTokens(kernel.db);
    const bare = (payload: unknown) => tokens.prepare(now, job, payload) === payload;
    expect(bare({ ...turn, toolless: true })).toBe(true);
    expect(bare({ ...turn, model: { providerId: "hermes", model: "m" } })).toBe(true);
    expect(tokens.prepare(now, { id: "j", capability: "runtime.warm" }, turn)).toBe(turn);
    expect(kernel.db.prepare(`SELECT COUNT(*) AS n FROM mcp_tokens`).get()).toEqual({ n: 0 });
  });
});
