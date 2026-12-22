import { questionsOf, type Reminder, type RuntimeItem } from "@noctis/contracts";

import { folderName } from "../conversation/PromptForm.js";
import type { Turn } from "../conversation/useConversation.js";
import { agentName } from "../pages/conversations-view.js";
import { compareReminders } from "../pages/productivity-view.js";
import { isWaiting, type ApprovalState } from "../pages/waiting.js";

/**
 * The glance panel's three lists, worked out from one snapshot of what the core
 * already serves: `/turns`, `/approvals` and `/live-sessions`. Pure, so the rules
 * for what counts as running, waiting or finished are tested without a browser.
 * The rules follow the Dot feed's: an approval that asks the owner, a turn that
 * failed, a turn that finished outside Vault upkeep.
 */

export interface GlanceApproval extends ApprovalState {
  id: string;
  actorId: string;
  capability: string;
  consequenceSummary: string;
  requestedAt: string;
}

export interface GlanceSession {
  id: string;
  providerId: string;
  cwd: string;
  title?: string | undefined;
  status: "live" | "ended";
  updatedAt: string;
}

export interface GlanceSnapshot {
  /** Newest first, as `/turns` returns them. */
  turns: readonly Turn[];
  approvals: readonly GlanceApproval[];
  sessions: readonly GlanceSession[];
  /** The newest agent line of each live session shown. */
  sessionUpdates: ReadonlyMap<string, string>;
  /** Thread titles by thread id. */
  titles: ReadonlyMap<string, string>;
  /** When each turn last did something, from its `identity.turn_item.v1` events. */
  activity: ReadonlyMap<string, string>;
  /** Every reminder; the panel shows the open to-dos (the ones with no trigger), as To-dos does. */
  reminders: readonly Reminder[];
}

export interface RunningRow {
  id: string;
  title: string;
  agent: string;
  status: "Queued" | "Running" | "Waiting on you" | "Live";
  update: string;
  updatedAt: string;
  href: string;
}

export interface NeedRow {
  id: string;
  kind: "approval" | "question";
  title: string;
  detail: string;
  raisedAt: string;
  href: string;
  /** Set on approvals, which the panel can decide. */
  approvalId?: string;
  canApprove?: boolean;
  summary?: string;
}

export interface FinishedRow {
  id: string;
  title: string;
  agent: string;
  outcome: "completed" | "failed" | "cancelled";
  detail?: string;
  finishedAt: string;
  href: string;
}

export interface TodoRow {
  id: string;
  text: string;
  withJarvis: boolean;
  href: string;
}

export interface GlanceView {
  running: RunningRow[];
  needs: NeedRow[];
  finished: FinishedRow[];
  todos: TodoRow[];
  /** Open to-dos in all, when more exist than are shown. */
  todoCount: number;
  /** What the Presence sphere should be doing. */
  mood: "idle" | "thinking" | "waiting_for_approval";
}

/** A live session nobody has touched for this long has almost always been closed without an end event. */
const SESSION_QUIET_MS = 6 * 60 * 60 * 1000;
/** How far back Finished looks. */
const FINISHED_WINDOW_MS = 12 * 60 * 60 * 1000;
const MAX_FINISHED = 8;
const MAX_TODOS = 8;
const LINE = 140;

const IDENTITY_NAMES: Readonly<Record<string, string>> = { vesper: "Vesper", jester: "Jester" };

function firstLine(text: string | undefined): string | undefined {
  const line = text
    ?.split("\n")
    .map((part) => part.trim())
    .find((part) => part !== "");
  if (line === undefined) return undefined;
  return line.length > LINE ? `${line.slice(0, LINE - 1)}…` : line;
}

const time = (iso: string): number => Date.parse(iso);

/** The newest step of a turn, said in words. */
export function latestUpdate(items: readonly RuntimeItem[]): string | undefined {
  for (let at = items.length - 1; at >= 0; at -= 1) {
    const item = items[at];
    let said: string | undefined;
    switch (item?.kind) {
      case "sub_agent":
        said = `${item.label}: ${firstLine(item.activity ?? item.task) ?? item.status}`;
        break;
      case "command":
        said = firstLine(item.description) ?? `Running ${firstLine(item.command) ?? "a command"}`;
        break;
      case "tool_call":
        said = item.tool === "AskUserQuestion" ? "Asked you a question" : `Using ${item.tool}`;
        break;
      case "file_change":
        said =
          firstLine(item.summary) ??
          `Changed ${String(item.paths.length)} file${item.paths.length === 1 ? "" : "s"}`;
        break;
      case "agent_message":
        said = firstLine(item.text);
        break;
      case "proposal":
        said = `Proposed a ${item.proposal.kind}`;
        break;
      case "output":
        said = "Produced an output";
        break;
      default:
        said = undefined;
    }
    if (said !== undefined) return said;
  }
  return undefined;
}

function agentOf(turn: Turn): string {
  const identity = IDENTITY_NAMES[turn.identityId] ?? turn.identityId;
  return `${identity} · ${turn.model.label ?? turn.model.model}`;
}

export function glanceView(snapshot: GlanceSnapshot, now: number, origin: string): GlanceView {
  const thread = (id: string) => `${origin}/?thread=${id}`;
  const titleOf = (turn: Turn) => snapshot.titles.get(turn.threadId) ?? "Untitled thread";
  const waiting = snapshot.approvals.filter(isWaiting);
  const waitingJobs = new Set(waiting.flatMap((approval) => approval.nodeJobId ?? []));

  const running: RunningRow[] = [
    ...snapshot.turns
      .filter((turn) => turn.status === "queued" || turn.status === "running")
      .map((turn): RunningRow => {
        const asking = turn.jobId !== undefined && waitingJobs.has(turn.jobId);
        return {
          id: `turn:${turn.id}`,
          title: titleOf(turn),
          agent: agentOf(turn),
          status: asking ? "Waiting on you" : turn.status === "queued" ? "Queued" : "Running",
          update:
            latestUpdate(turn.items) ??
            (turn.status === "queued" ? "Waiting for a PC" : "Starting"),
          updatedAt: snapshot.activity.get(turn.id) ?? turn.startedAt,
          href: thread(turn.threadId),
        };
      }),
    ...snapshot.sessions
      .filter(
        (session) => session.status === "live" && now - time(session.updatedAt) < SESSION_QUIET_MS,
      )
      .map((session): RunningRow => ({
        id: `session:${session.id}`,
        title: session.title ?? `${agentName(session.providerId)} in ${folderName(session.cwd)}`,
        agent: agentName(session.providerId),
        status: "Live",
        update: firstLine(snapshot.sessionUpdates.get(session.id)) ?? "Working",
        updatedAt: session.updatedAt,
        href: `${origin}/?screen=Threads`,
      })),
  ].sort((one, other) => time(other.updatedAt) - time(one.updatedAt));

  // A question is open while its turn is the newest on the thread (`openQuestions`).
  const newestPerThread = new Map<string, Turn>();
  for (const turn of snapshot.turns) {
    const seen = newestPerThread.get(turn.threadId);
    if (seen === undefined || time(turn.startedAt) > time(seen.startedAt)) {
      newestPerThread.set(turn.threadId, turn);
    }
  }
  const questions = [...newestPerThread.values()].flatMap((turn): NeedRow[] => {
    if (turn.status !== "completed") return [];
    const asked = turn.items.flatMap((item) => questionsOf(item) ?? []);
    const first = asked[0];
    if (first === undefined) return [];
    return [
      {
        id: `question:${turn.id}`,
        kind: "question",
        title:
          asked.length === 1
            ? first.question
            : `${first.question} (+${String(asked.length - 1)} more)`,
        detail: titleOf(turn),
        raisedAt: turn.completedAt ?? turn.startedAt,
        href: thread(turn.threadId),
      },
    ];
  });

  const needs: NeedRow[] = [
    ...waiting.map((approval): NeedRow => ({
      id: `approval:${approval.id}`,
      kind: "approval",
      // A Vault action names only its capability: the summary could quote a sensitive note.
      title: approval.capability.startsWith("vault")
        ? approval.capability
        : (firstLine(approval.consequenceSummary) ?? approval.capability),
      detail: `${IDENTITY_NAMES[approval.actorId] ?? approval.actorId} · ${approval.capability}`,
      raisedAt: approval.requestedAt,
      href: `${origin}/?screen=Approvals`,
      approvalId: approval.id,
      // A typed phrase, a step still to execute, or a Vault summary the panel hides: not from here.
      canApprove:
        approval.outcome === "require_confirmation" &&
        approval.nodeJobId !== undefined &&
        !approval.capability.startsWith("vault"),
      summary: approval.capability.startsWith("vault")
        ? approval.capability
        : approval.consequenceSummary,
    })),
    ...questions,
  ].sort((one, other) => time(other.raisedAt) - time(one.raisedAt));

  const finished = snapshot.turns
    .filter(
      (turn) =>
        (turn.status === "completed" || turn.status === "failed" || turn.status === "cancelled") &&
        turn.completedAt !== undefined &&
        now - time(turn.completedAt) < FINISHED_WINDOW_MS &&
        // ponytail: Vault upkeep threads are all titled "Vault ...", and their turns are not news.
        !titleOf(turn).startsWith("Vault "),
    )
    .sort((one, other) => time(other.completedAt ?? "") - time(one.completedAt ?? ""))
    .slice(0, MAX_FINISHED)
    .map((turn): FinishedRow => {
      const detail =
        turn.status === "failed"
          ? (firstLine(turn.failureReason) ?? "No reason recorded")
          : turn.status === "cancelled"
            ? "Stopped"
            : firstLine(
                [...turn.items].reverse().find((item) => item.kind === "agent_message")?.text,
              );
      return {
        id: `turn:${turn.id}`,
        title: titleOf(turn),
        agent: agentOf(turn),
        outcome: turn.status as FinishedRow["outcome"],
        ...(detail === undefined ? {} : { detail }),
        finishedAt: turn.completedAt ?? turn.startedAt,
        href: thread(turn.threadId),
      };
    });

  const open = snapshot.reminders
    .filter((reminder) => reminder.trigger === null && reminder.status !== "done")
    .sort(compareReminders);
  const todos = open.slice(0, MAX_TODOS).map((reminder): TodoRow => ({
    id: `todo:${reminder.id}`,
    text: firstLine(reminder.text) ?? reminder.text,
    withJarvis: reminder.jarvisAssignmentId !== undefined,
    href: `${origin}/?screen=To-dos`,
  }));

  return {
    running,
    needs,
    finished,
    todos,
    todoCount: open.length,
    mood: needs.length > 0 ? "waiting_for_approval" : running.length > 0 ? "thinking" : "idle",
  };
}

/** How long ago, in the largest whole unit. */
export function ago(iso: string | number, now: number): string {
  const seconds = Math.max(
    0,
    Math.floor((now - (typeof iso === "number" ? iso : time(iso))) / 1000),
  );
  if (seconds < 5) return "now";
  if (seconds < 60) return `${String(seconds)}s`;
  if (seconds < 3600) return `${String(Math.floor(seconds / 60))}m`;
  if (seconds < 86_400) return `${String(Math.floor(seconds / 3600))}h`;
  return `${String(Math.floor(seconds / 86_400))}d`;
}

/** "just now" or "4m ago", for a row. */
export function since(iso: string | number, now: number): string {
  const said = ago(iso, now);
  return said === "now" ? "just now" : `${said} ago`;
}

/** A snapshot older than this is stale even if nothing has reported an error. */
export const STALE_MS = 45_000;

export interface Freshness {
  level: "connecting" | "live" | "stale" | "reconnecting" | "offline";
  label: string;
}

/** How much the panel can be trusted right now, from its last good snapshot and whether reads are failing. */
export function freshness(
  state: { lastOk?: number | undefined; failing: boolean },
  now: number,
): Freshness {
  if (state.lastOk === undefined) {
    return state.failing
      ? { level: "offline", label: "Can't reach Noctis · retrying" }
      : { level: "connecting", label: "Connecting" };
  }
  const age = now - state.lastOk;
  const when = since(state.lastOk, now);
  if (state.failing) {
    return age > STALE_MS
      ? { level: "offline", label: `Disconnected · last update ${when} · retrying` }
      : { level: "reconnecting", label: `Reconnecting · last update ${when}` };
  }
  return age > STALE_MS
    ? { level: "stale", label: `Stale · last update ${when}` }
    : { level: "live", label: `Live · updated ${when}` };
}
