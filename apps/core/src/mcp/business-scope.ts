import type { NoctisDatabase } from "../db/connection.js";

/**
 * The tag an agent turn's Vault tools are limited to: the business's, when the turn runs on a
 * business conversation. An agent token's subject is its job. A job that cannot be traced
 * back to a personal conversation stays scoped: the failure narrows, never widens.
 */
export function vaultTagForTurn(
  db: NoctisDatabase,
  jobId: string,
  businessTag: string | undefined,
): string | undefined {
  if (businessTag === undefined) return undefined;
  const row = db
    .prepare(
      `SELECT t.role_id AS role_id
         FROM node_jobs j
         JOIN identity_threads t ON t.id = json_extract(j.payload_json, '$.threadId')
        WHERE j.id = ?`,
    )
    .get(jobId) as { role_id: string | null } | undefined;

  return row !== undefined && row.role_id === null ? undefined : businessTag;
}
