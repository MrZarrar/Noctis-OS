import type { NoctisDatabase } from "../db/connection.js";
import { extendMcpToken, mintMcpToken } from "./tokens.js";

/**
 * How long a thread's token stays good after its latest turn was sent. Each turn
 * pushes it out again, and an idle runtime process closes long before this.
 */
export const AGENT_TOKEN_TTL_MS = 2 * 3_600_000;

/**
 * The token a Claude or Codex turn carries for Noctis's agent-scope MCP endpoint.
 *
 * One token per thread, not per turn: the runtime keeps a process open between a
 * thread's turns and fixes its MCP configuration when it starts, so a token that
 * died with each turn would leave every later turn on that process with a dead one.
 * The plaintext is held here in memory and goes out only in the frame to the node;
 * the database keeps its digest. Toolless turns read text they do not trust and get
 * nothing, and other agents have no way to use it.
 */
export function createMemoryTokens(db: NoctisDatabase): {
  prepare(now: number, job: { id: string; capability: string }, payload: unknown): unknown;
} {
  const held = new Map<string, string>();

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

      const current = held.get(turn.threadId);
      const memoryToken =
        current !== undefined && extendMcpToken(db, current, AGENT_TOKEN_TTL_MS, now)
          ? current
          : mintMcpToken(db, "agent", AGENT_TOKEN_TTL_MS, turn.threadId, now);

      held.set(turn.threadId, memoryToken);

      return { ...payload, memoryToken };
    },
  };
}
