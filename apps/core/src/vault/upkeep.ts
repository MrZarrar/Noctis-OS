import type { ModelRef } from "@noctis/contracts";
import { ok } from "@noctis/domain";
import type { Result } from "@noctis/domain";

import type { ConversationService } from "../conversation/service.js";
import { getTurn } from "../conversation/service.js";
import type { NoctisDatabase } from "../db/connection.js";
import type { CommandContext, Kernel } from "../kernel.js";

/**
 * Model-written upkeep (enrichment, the memory brief) is an ordinary Vesper turn
 * in a thread of its own, like the promoter's. This holds the parts they share:
 * the thread, the cheapest subscription model, and a record of what each turn was
 * given so its reply can be applied when it settles.
 */

/** Cheapest tier that does the job. Subscription runtime, never a metered API. */
export const UPKEEP_MODEL: ModelRef = { providerId: "claude", model: "claude-haiku-5-5" };

/** A turn that never reports back stops blocking its notes after this long. */
const PENDING_TTL_MS = 6 * 3_600_000;

export interface UpkeepDeps {
  kernel: Kernel;
  conversations: Pick<ConversationService, "createThread" | "sendMessage">;
}

interface PendingRow {
  value_json: string;
  updated_at: string;
}

const threadKey = (kind: string): string => `vault-upkeep:thread:${kind}`;
const turnKey = (turnId: string): string => `vault-upkeep:turn:${turnId}`;

function setKv(db: NoctisDatabase, key: string, value: unknown, at: string): void {
  db.prepare(
    `INSERT INTO runtime_kv (key, value_version, value_json, updated_at) VALUES (?, 1, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value_version = value_version + 1,
       value_json = excluded.value_json, updated_at = excluded.updated_at`,
  ).run(key, JSON.stringify(value), at);
}

/** Sends one turn in the kind's own thread and remembers what it was given. */
export function startUpkeepTurn<T>(
  deps: UpkeepDeps,
  context: CommandContext,
  input: {
    kind: string;
    title: string;
    prompt: string;
    idempotencyKey: string;
    pending: T;
    /** Defaults to the cheapest model; a job that needs judgement names its own. */
    model?: ModelRef;
  },
): Result<{ turnId: string }> {
  const { db } = deps.kernel;
  const at = new Date(deps.kernel.clock.now()).toISOString();

  let threadId = (
    db.prepare(`SELECT value_json FROM runtime_kv WHERE key = ?`).get(threadKey(input.kind)) as
      { value_json: string } | undefined
  )?.value_json;
  threadId = threadId === undefined ? undefined : (JSON.parse(threadId) as string);

  if (threadId === undefined) {
    const thread = deps.conversations.createThread(context, {
      idempotencyKey: `${input.idempotencyKey}-thread`,
      identityId: "vesper",
      title: input.title,
    });
    if (!thread.ok) return thread;
    threadId = thread.value.id;
    setKv(db, threadKey(input.kind), threadId, at);
  }

  const turn = deps.conversations.sendMessage(context, {
    idempotencyKey: input.idempotencyKey,
    identityId: "vesper",
    threadId,
    text: input.prompt,
    model: input.model ?? UPKEEP_MODEL,
    // The prompt carries the owner's notes, which may hold text from anywhere.
    toolless: true,
  });
  if (!turn.ok) return turn;

  setKv(db, turnKey(turn.value.id), { kind: input.kind, pending: input.pending }, at);
  return ok({ turnId: turn.value.id });
}

/** What a turn that has not settled is still holding, by kind. Expired entries are dropped. */
export function pendingUpkeep<T>(db: NoctisDatabase, kind: string, nowMs: number): T[] {
  const rows = db
    .prepare(`SELECT value_json, updated_at FROM runtime_kv WHERE key LIKE 'vault-upkeep:turn:%'`)
    .all() as unknown as PendingRow[];
  const held: T[] = [];

  for (const row of rows) {
    if (nowMs - Date.parse(row.updated_at) > PENDING_TTL_MS) continue;
    const value = JSON.parse(row.value_json) as { kind: string; pending: T };
    if (value.kind === kind) held.push(value.pending);
  }
  return held;
}

export interface FinishedTurn {
  status: string;
  reply?: string;
}

/** The turn's status and reply text, read from the conversation tables. */
export function readFinishedTurn(db: NoctisDatabase, turnId: string): FinishedTurn | undefined {
  const turn = getTurn(db, turnId);
  if (turn === undefined) return undefined;
  const body =
    turn.replyMessageId === undefined
      ? undefined
      : (
          db
            .prepare(`SELECT body FROM identity_message_content WHERE message_id = ?`)
            .get(turn.replyMessageId) as { body: string } | undefined
        )?.body;

  return { status: turn.status, ...(body === undefined ? {} : { reply: body }) };
}

/**
 * Closes the record of a turn once it is over. Returns what the turn was given
 * and, if it completed, its reply; a turn still running or unknown returns nothing
 * and its record stays.
 */
export function settleUpkeepTurn(
  db: NoctisDatabase,
  turnId: string,
  kind: string,
  finished: FinishedTurn | undefined = readFinishedTurn(db, turnId),
): { kind: string; pending: unknown; reply?: string } | undefined {
  const row = db.prepare(`SELECT value_json FROM runtime_kv WHERE key = ?`).get(turnKey(turnId)) as
    { value_json: string } | undefined;
  if (row === undefined || finished === undefined) return undefined;
  if (finished.status === "running" || finished.status === "queued") return undefined;

  const value = JSON.parse(row.value_json) as { kind: string; pending: unknown };
  // Every completed turn is offered to each kind's settler; only its own may close it.
  if (value.kind !== kind) return undefined;
  db.prepare(`DELETE FROM runtime_kv WHERE key = ?`).run(turnKey(turnId));
  return {
    ...value,
    ...(finished.status === "completed" && finished.reply !== undefined
      ? { reply: finished.reply }
      : {}),
  };
}
