import { describe, expect, it } from "vitest";

import { searchSetup } from "../vault/search-fixture.js";
import { AGENT_TOKEN_TTL_MS, createMemoryTokens } from "./agent.js";
import { revokeMcpTokens, verifyMcpToken } from "./tokens.js";

const turn = { threadId: "thread-1", model: { providerId: "claude", model: "m" }, prompt: "hi" };
const job = { id: "job-1", capability: "runtime.turn" };

describe("the memory token a Claude or Codex turn carries", () => {
  it("is scoped to the thread", () => {
    const { kernel } = searchSetup([]);
    const now = kernel.clock.now();
    const tokens = createMemoryTokens(kernel.db);
    for (const providerId of ["claude", "codex"]) {
      const out = tokens.prepare(now, job, { ...turn, model: { providerId, model: "m" } }) as {
        memoryToken: string;
      };
      expect(verifyMcpToken(kernel.db, out.memoryToken, now)).toEqual({
        scope: "agent",
        subject: "thread-1",
      });
    }
  });

  it("is the same token for the next turn, so a warm process keeps working, and its window slides", () => {
    const { kernel } = searchSetup([]);
    const now = kernel.clock.now();
    const tokens = createMemoryTokens(kernel.db);
    const first = tokens.prepare(now, job, turn) as { memoryToken: string };
    const later = now + AGENT_TOKEN_TTL_MS - 1000;
    const second = tokens.prepare(later, job, turn) as { memoryToken: string };
    expect(second.memoryToken).toBe(first.memoryToken);
    expect(
      verifyMcpToken(kernel.db, first.memoryToken, later + AGENT_TOKEN_TTL_MS - 1000),
    ).toBeDefined();
    expect(kernel.db.prepare(`SELECT COUNT(*) AS n FROM mcp_tokens`).get()).toEqual({ n: 1 });
  });

  it("is replaced once it has lapsed or been revoked", () => {
    const { kernel } = searchSetup([]);
    const now = kernel.clock.now();
    const tokens = createMemoryTokens(kernel.db);
    const first = tokens.prepare(now, job, turn) as { memoryToken: string };
    expect(revokeMcpTokens(kernel.db, "agent", "thread-1", now)).toBe(1);
    const second = tokens.prepare(now, job, turn) as { memoryToken: string };
    expect(second.memoryToken).not.toBe(first.memoryToken);
    expect(verifyMcpToken(kernel.db, second.memoryToken, now)).toBeDefined();
    const third = tokens.prepare(now + 2 * AGENT_TOKEN_TTL_MS, job, turn) as {
      memoryToken: string;
    };
    expect(third.memoryToken).not.toBe(second.memoryToken);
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
