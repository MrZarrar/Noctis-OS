import type { NoctisDatabase } from "../db/connection.js";
import { mintMcpToken } from "./tokens.js";

/**
 * The longest a turn's token lives. It is revoked sooner than this when the turn
 * settles, fails or is cancelled, when its thread is archived and when its node is
 * revoked, so the window only bounds a turn that runs very long.
 */
export const AGENT_TOKEN_TTL_MS = 2 * 3_600_000;

/**
 * The token a Claude or Codex turn carries for Noctis's agent-scope MCP endpoint.
 * One is minted for every dispatch and goes out only in the frame to the node; the
 * database keeps its digest. The job is its subject, so settling that job's turn
 * revokes it and no other turn on the thread. Toolless turns read text they do not trust and get nothing, and
 * other agents have no way to use one.
 */
export function createMemoryTokens(db: NoctisDatabase): {
  prepare(now: number, job: { id: string; capability: string }, payload: unknown): unknown;
} {
  return {
    prepare(now, job, payload) {
      if (job.capability !== "runtime.turn" || typeof payload !== "object" || payload === null) {
        return payload;
      }

      const turn = payload as {
        threadId?: string;
        toolless?: boolean;
        model?: { providerId?: string };
      };
      const provider = turn.model?.providerId;

      if (
        turn.toolless === true ||
        turn.threadId === undefined ||
        (provider !== "claude" && provider !== "codex")
      ) {
        return payload;
      }

      return {
        ...payload,
        memoryToken: mintMcpToken(db, "agent", AGENT_TOKEN_TTL_MS, job.id, now),
      };
    },
  };
}
