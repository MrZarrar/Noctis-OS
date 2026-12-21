import { ReminderSchema } from "@noctis/contracts";
import { z } from "zod";

import { TurnSchema } from "../conversation/useConversation.js";
import { EntriesSchema, SessionsSchema } from "../pages/LiveSessions.js";
import type { CoreTransport } from "../transport/CoreTransport.js";
import type { GlanceSnapshot } from "./model.js";

/**
 * Reads everything the glance panel shows from routes the core already has.
 * One call is one consistent snapshot: any refusal fails the whole read, so the
 * panel keeps its last good lists and says they are stale rather than mixing
 * old and new halves. Thread titles and live-session lines are cached between
 * reads, so a refresh every few seconds costs five small requests.
 */

const TURN_LIMIT = 60;
/** How many recent events are scanned to learn when each turn last did something. */
const ACTIVITY_WINDOW = 400;
/** Lines are read for this many of the newest live sessions; the rest show their folder. */
const MAX_SESSION_LINES = 4;
const SESSION_QUIET_MS = 6 * 60 * 60 * 1000;

const TurnsSchema = z.object({ turns: z.array(TurnSchema) });
const RemindersSchema = z.object({ reminders: z.array(ReminderSchema) });
const ApprovalsSchema = z.object({
  approvals: z.array(
    z
      .object({
        id: z.string(),
        actorId: z.string(),
        capability: z.string(),
        consequenceSummary: z.string(),
        outcome: z.string(),
        requestedAt: z.string(),
        confirmedAt: z.string().optional(),
        executedAt: z.string().optional(),
        declinedAt: z.string().optional(),
        nodeJobId: z.string().optional(),
      })
      .loose(),
  ),
});
const EventsSchema = z.object({
  latestSequence: z.int().nonnegative(),
  events: z.array(
    z.object({ type: z.string(), occurredAt: z.string(), payload: z.unknown() }).loose(),
  ),
});
const ThreadSchema = z
  .object({
    identityId: z.string().optional(),
    title: z.string().optional(),
    objectiveId: z.string().optional(),
    parentThreadId: z.string().optional(),
  })
  .loose();

const IDENTITY_NAMES: Readonly<Record<string, string>> = { vesper: "Vesper", jester: "Jester" };

/** What a thread is called on the panel; free and delegated threads have no title of their own. */
function threadName(thread: z.infer<typeof ThreadSchema>): string {
  if (thread.title !== undefined && thread.title.trim() !== "") return thread.title.trim();
  if (thread.parentThreadId !== undefined) return "Delegated work";
  if (thread.objectiveId !== undefined) return "Objective";
  const identity = thread.identityId === undefined ? undefined : IDENTITY_NAMES[thread.identityId];
  return identity === undefined ? "Untitled thread" : `Chat with ${identity}`;
}

async function read<T>(transport: CoreTransport, path: string, schema: z.ZodType<T>): Promise<T> {
  const response = await transport.request("GET", path);
  if (response.status !== 200) throw new Error(`${path} answered ${String(response.status)}`);
  return schema.parse(response.body);
}

export function createSnapshotReader(
  transport: CoreTransport,
): (now: number) => Promise<{ snapshot: GlanceSnapshot; latestSequence: number }> {
  const titles = new Map<string, string>();
  const lines = new Map<string, { updatedAt: string; line: string | undefined }>();

  return async (now) => {
    const [{ turns }, { approvals }, { sessions }, head, { reminders }] = await Promise.all([
      read(transport, `/turns?limit=${String(TURN_LIMIT)}`, TurnsSchema),
      read(transport, "/approvals", ApprovalsSchema),
      read(transport, "/live-sessions", SessionsSchema),
      read(transport, "/events?after=0&limit=1", EventsSchema),
      read(transport, "/reminders", RemindersSchema),
    ]);
    const after = Math.max(0, head.latestSequence - ACTIVITY_WINDOW);
    const live = sessions
      .filter(
        (session) =>
          session.status === "live" && now - Date.parse(session.updatedAt) < SESSION_QUIET_MS,
      )
      .sort((one, other) => Date.parse(other.updatedAt) - Date.parse(one.updatedAt))
      .slice(0, MAX_SESSION_LINES);
    const unknownThreads = [...new Set(turns.map((turn) => turn.threadId))].filter(
      (id) => !titles.has(id),
    );
    const staleLines = live.filter(
      (session) => lines.get(session.id)?.updatedAt !== session.updatedAt,
    );

    const [recent] = await Promise.all([
      read(
        transport,
        `/events?after=${String(after)}&limit=${String(ACTIVITY_WINDOW)}`,
        EventsSchema,
      ),
      ...unknownThreads.map(async (id) => {
        titles.set(id, threadName(await read(transport, `/threads/${id}`, ThreadSchema)));
      }),
      ...staleLines.map(async (session) => {
        const { entries } = await read(
          transport,
          `/live-sessions/${session.id}/entries`,
          EntriesSchema,
        );
        const line = entries.filter((entry) => entry.role === "agent").at(-1)?.body;
        lines.set(session.id, { updatedAt: session.updatedAt, line });
      }),
    ]);

    const activity = new Map<string, string>();
    for (const event of recent.events) {
      const turnId = (event.payload as { turnId?: unknown } | null)?.turnId;
      if (!event.type.startsWith("identity.turn") || typeof turnId !== "string") continue;
      const seen = activity.get(turnId);
      if (seen === undefined || Date.parse(event.occurredAt) > Date.parse(seen)) {
        activity.set(turnId, event.occurredAt);
      }
    }
    const sessionUpdates = new Map<string, string>();
    for (const session of live) {
      const line = lines.get(session.id)?.line;
      if (line !== undefined) sessionUpdates.set(session.id, line);
    }

    return {
      snapshot: {
        turns,
        approvals,
        sessions,
        sessionUpdates,
        titles: new Map(titles),
        activity,
        reminders,
      },
      latestSequence: head.latestSequence,
    };
  };
}
