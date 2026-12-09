import type { OrchestrationEvent } from "@noctis/contracts";

import type { NoctisDatabase } from "../db/connection.js";

/**
 * What Dot is told about Noctis: one feed of short items, written from committed events and
 * read by `noctis_updates` (and announced by `push.ts`). The words are short because the
 * push limit is a lock screen, and nothing from a sensitive note is ever copied in.
 */

export type FeedKind = "needs_you" | "failed" | "finished" | "task_done";
export const FEED_KINDS = ["needs_you", "failed", "finished", "task_done"] as const;

export interface FeedItem {
  seq: number;
  id: string;
  kind: FeedKind;
  threadId?: string;
  title: string;
  body: string;
  options?: string[];
  startedByDot: boolean;
  createdAt: string;
  resolvedAt?: string;
}

const MAX_BODY = 200;
const CAP = 20;

const clip = (value: string, max = MAX_BODY): string =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;
const str = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;
const rec = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

/** The thread an approval was raised in, through the turn that held its job. */
export function approvalThread(db: NoctisDatabase, approvalId: string): string | undefined {
  return (
    db
      .prepare(
        `SELECT t.thread_id AS thread_id
           FROM approvals a JOIN identity_turns t ON t.node_job_id = a.node_job_id
          WHERE a.id = ?`,
      )
      .get(approvalId) as { thread_id: string } | undefined
  )?.thread_id;
}

function startedByDot(db: NoctisDatabase, threadId: string | undefined): boolean {
  return (
    threadId !== undefined &&
    db.prepare(`SELECT 1 AS yes FROM mcp_dot_threads WHERE thread_id = ?`).get(threadId) !==
      undefined
  );
}

function threadTitle(db: NoctisDatabase, threadId: string): string | undefined {
  return (
    (
      db.prepare(`SELECT title FROM identity_threads WHERE id = ?`).get(threadId) as
        | { title: string | null }
        | undefined
    )?.title ?? undefined
  );
}

type Draft = Pick<FeedItem, "kind" | "title" | "body"> &
  Partial<Pick<FeedItem, "threadId" | "options">> & { sourceId: string };

function draftFor(db: NoctisDatabase, event: OrchestrationEvent): Draft | undefined {
  const payload = rec(event.payload);
  const threadId = str(payload.threadId);
  const thread = threadId === undefined ? {} : { threadId };

  switch (event.type) {
    case "authority.decision_recorded.v1": {
      if (
        payload.outcome !== "require_confirmation" &&
        payload.outcome !== "require_typed_confirmation"
      ) {
        return undefined;
      }

      const summary = (
        db.prepare(`SELECT consequence_summary AS s FROM approvals WHERE id = ?`).get(event.streamId) as
          | { s: string }
          | undefined
      )?.s;
      const capability = str(payload.capability) ?? "an action";
      // A vault action names only its capability: the summary could quote a sensitive note.
      const vault = capability.startsWith("vault") || rec(payload.target).type === "vault";
      const raisedIn = approvalThread(db, event.streamId);

      return {
        kind: "needs_you",
        sourceId: event.streamId,
        title: "Approval needed",
        body: clip(vault ? capability : (summary ?? capability)),
        ...(raisedIn === undefined ? {} : { threadId: raisedIn }),
        options: ["approve", "decline"],
      };
    }
    case "identity.turn_completed.v1": {
      const turnId = str(payload.turnId);
      const title = threadId === undefined ? undefined : threadTitle(db, threadId);

      if (turnId === undefined) return undefined;
      if (payload.status === "failed") {
        return {
          kind: "failed",
          sourceId: turnId,
          title: "Turn failed",
          body: clip(str(payload.failureReason) ?? "no reason recorded"),
          ...thread,
        };
      }
      // ponytail: Vault upkeep threads are all titled "Vault ...", and their turns are not news.
      if (payload.status === "completed" && !(title ?? "").startsWith("Vault ")) {
        return {
          kind: "finished",
          sourceId: turnId,
          title: title ?? "Session finished",
          body: "A turn finished.",
          ...thread,
        };
      }
      return undefined;
    }
    case "task.run_completed.v1": {
      const name = str(payload.name) ?? "Scheduled task";
      const sourceId = str(payload.id);

      if (sourceId === undefined) return undefined;
      if (payload.status === "completed") {
        return {
          kind: "task_done",
          sourceId,
          title: name,
          body: clip(str(payload.result) ?? "Finished."),
          ...thread,
        };
      }
      if (payload.status === "failed") {
        return {
          kind: "failed",
          sourceId,
          title: `${name} failed`,
          body: clip(str(payload.reason) ?? "no reason recorded"),
          ...thread,
        };
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

interface Row {
  seq: number;
  id: string;
  kind: FeedKind;
  thread_id: string | null;
  title: string;
  body: string;
  options_json: string | null;
  started_by_dot: number;
  created_at: string;
  resolved_at: string | null;
}

const toItem = (row: Row): FeedItem => ({
  seq: row.seq,
  id: row.id,
  kind: row.kind,
  ...(row.thread_id === null ? {} : { threadId: row.thread_id }),
  title: row.title,
  body: row.body,
  ...(row.options_json === null ? {} : { options: JSON.parse(row.options_json) as string[] }),
  startedByDot: row.started_by_dot === 1,
  createdAt: row.created_at,
  ...(row.resolved_at === null ? {} : { resolvedAt: row.resolved_at }),
});

/** Turns committed events into feed items and returns the ones that were new. */
export function recordFeed(
  db: NoctisDatabase,
  events: readonly OrchestrationEvent[],
  now: number,
): FeedItem[] {
  const at = new Date(now).toISOString();
  const added: FeedItem[] = [];

  for (const event of events) {
    if (event.type === "authority.confirmed.v1" || event.type === "authority.declined.v1") {
      db.prepare(
        `UPDATE dot_feed SET resolved_at = ? WHERE kind = 'needs_you' AND source_id = ? AND resolved_at IS NULL`,
      ).run(at, event.streamId);
      continue;
    }

    const draft = draftFor(db, event);
    if (draft === undefined) continue;

    const result = db
      .prepare(
        `INSERT OR IGNORE INTO dot_feed
           (id, kind, source_id, thread_id, title, body, options_json, started_by_dot, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.id,
        draft.kind,
        draft.sourceId,
        draft.threadId ?? null,
        draft.title,
        draft.body,
        draft.options === undefined ? null : JSON.stringify(draft.options),
        startedByDot(db, draft.threadId) ? 1 : 0,
        at,
      );

    if (Number(result.changes) === 1) {
      added.push(
        toItem(db.prepare(`SELECT * FROM dot_feed WHERE id = ?`).get(event.id) as unknown as Row),
      );
    }
  }

  return added;
}

/**
 * Unresolved `needs_you` items plus everything newer than `since` (an ISO time) or, without
 * it, than this client's last read; newest first, at most 20. The needs_you items go first
 * when the cap bites, and `omitted` says how many items did not fit. The cursor moves to the
 * newest item either way.
 */
export function readFeed(
  db: NoctisDatabase,
  clientId: string,
  options: { since?: string },
): { items: FeedItem[]; omitted: number } {
  const cursor =
    (
      db.prepare(`SELECT last_seq FROM dot_feed_cursors WHERE client_id = ?`).get(clientId) as
        | { last_seq: number }
        | undefined
    )?.last_seq ?? 0;
  const rows = (
    options.since === undefined
      ? db
          .prepare(
            `SELECT * FROM dot_feed
              WHERE seq > ? OR (kind = 'needs_you' AND resolved_at IS NULL)
              ORDER BY seq DESC`,
          )
          .all(cursor)
      : db
          .prepare(
            `SELECT * FROM dot_feed
              WHERE created_at > ? OR (kind = 'needs_you' AND resolved_at IS NULL)
              ORDER BY seq DESC`,
          )
          .all(options.since)
  ) as unknown as Row[];
  const open = rows.filter((row) => row.kind === "needs_you" && row.resolved_at === null);
  const rest = rows.filter((row) => !open.includes(row));
  const kept = [...open.slice(0, CAP), ...rest.slice(0, Math.max(0, CAP - open.length))];

  kept.sort((a, b) => b.seq - a.seq);

  const newest = (
    db.prepare(`SELECT COALESCE(MAX(seq), 0) AS seq FROM dot_feed`).get() as { seq: number }
  ).seq;

  db.prepare(
    `INSERT INTO dot_feed_cursors (client_id, last_seq) VALUES (?, ?)
       ON CONFLICT (client_id) DO UPDATE SET last_seq = excluded.last_seq`,
  ).run(clientId, newest);

  return { items: kept.map(toItem), omitted: rows.length - kept.length };
}
