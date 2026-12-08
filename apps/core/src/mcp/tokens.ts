import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import type { NoctisDatabase } from "../db/connection.js";

export type McpScope = "agent" | "dot";

const digest = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

/**
 * Mints a bearer token for the MCP endpoint. The plaintext is returned once; only
 * its SHA-256 digest is stored, so a copy of the database presents nothing.
 */
export function mintMcpToken(
  db: NoctisDatabase,
  scope: McpScope,
  ttlMs: number,
  subject: string,
  now: number = Date.now(),
): string {
  const token = randomBytes(32).toString("base64url");

  db.prepare(
    `INSERT INTO mcp_tokens (id, token_hash, scope, subject, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    randomBytes(16).toString("hex"),
    digest(token),
    scope,
    subject,
    new Date(now).toISOString(),
    new Date(now + ttlMs).toISOString(),
  );

  return token;
}

/** The scope and subject of a live token, or nothing for an unknown, expired or revoked one. */
export function verifyMcpToken(
  db: NoctisDatabase,
  token: string,
  now: number = Date.now(),
): { scope: McpScope; subject: string } | undefined {
  if (token === "") return undefined;

  const presented = digest(token);
  const row = db
    .prepare(
      `SELECT token_hash, scope, subject, expires_at, revoked_at FROM mcp_tokens WHERE token_hash = ?`,
    )
    .get(presented) as
    | {
        token_hash: string;
        scope: McpScope;
        subject: string;
        expires_at: string;
        revoked_at: string | null;
      }
    | undefined;

  // The row was found by the digest, so this compare is belt and braces; it keeps
  // the check constant-time whatever the index does.
  if (
    row === undefined ||
    !timingSafeEqual(Buffer.from(row.token_hash), Buffer.from(presented)) ||
    row.revoked_at !== null ||
    Date.parse(row.expires_at) <= now
  ) {
    return undefined;
  }

  return { scope: row.scope, subject: row.subject };
}

/** Revokes every live token of a scope, or of one subject within it. Returns how many. */
export function revokeMcpTokens(
  db: NoctisDatabase,
  scope: McpScope,
  subject?: string,
  now: number = Date.now(),
): number {
  const at = new Date(now).toISOString();
  const result =
    subject === undefined
      ? db
          .prepare(`UPDATE mcp_tokens SET revoked_at = ? WHERE scope = ? AND revoked_at IS NULL`)
          .run(at, scope)
      : db
          .prepare(
            `UPDATE mcp_tokens SET revoked_at = ? WHERE scope = ? AND subject = ? AND revoked_at IS NULL`,
          )
          .run(at, scope, subject);

  return Number(result.changes);
}

/** Revokes the agent tokens of every job of a thread (an agent token's subject is its job). */
export function revokeThreadAgentTokens(
  db: NoctisDatabase,
  threadId: string,
  now: number = Date.now(),
): number {
  const result = db
    .prepare(
      `UPDATE mcp_tokens SET revoked_at = ?
        WHERE scope = 'agent' AND revoked_at IS NULL
          AND subject IN (SELECT node_job_id FROM identity_turns WHERE thread_id = ?)`,
    )
    .run(new Date(now).toISOString(), threadId);

  return Number(result.changes);
}

/** Revokes the agent tokens of every job still running on a node. */
export function revokeNodeAgentTokens(
  db: NoctisDatabase,
  nodeId: string,
  now: number = Date.now(),
): number {
  const result = db
    .prepare(
      `UPDATE mcp_tokens SET revoked_at = ?
        WHERE scope = 'agent' AND revoked_at IS NULL
          AND subject IN (SELECT node_job_id FROM identity_turns
                           WHERE node_id = ? AND status IN ('queued', 'running'))`,
    )
    .run(new Date(now).toISOString(), nodeId);

  return Number(result.changes);
}
