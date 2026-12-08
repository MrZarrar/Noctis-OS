import { describe, expect, it } from "vitest";

import { searchSetup } from "../vault/search-fixture.js";
import { mintMcpToken, revokeMcpTokens, verifyMcpToken } from "./tokens.js";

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
});
