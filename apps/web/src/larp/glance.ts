import type { OrchestrationEvent, Reminder } from "@noctis/contracts";

import type { Turn } from "../conversation/useConversation.js";
import type { GlanceApproval } from "../glance/model.js";
import type { CoreResponse, CoreTransport } from "../transport/CoreTransport.js";
import { ok, parsePath } from "./area.js";
import { LARP_IDS } from "./ids.js";

/**
 * The glance panel's own LARP show: fictional sessions that join the orbit,
 * report progress, ask for approval, finish and leave, while to-dos are ticked
 * off. It loops for as long as the panel is open.
 *
 * Everything is worked out from how long the show has run, so there is no state
 * to keep: a read is a picture of that moment.
 */

/** One loop of the show, in seconds. */
export const LOOP_S = 180;
/** A new session waits this long for a PC before it starts. */
const QUEUED_S = 5;
/** One to-do is ticked off this often. */
const TODO_S = 38;
const TODOS_SHOWN = 6;

interface Job {
  thread: string;
  title: string;
  identity: "vesper" | "jester";
  model: Turn["model"];
  /** When in the loop it joins, and how long it stays, in seconds. */
  start: number;
  lasts: number;
  /** What it says it is doing, spread evenly over its run. The last is how it ended. */
  steps: string[];
  /** Waits on the owner from one second to the other, counted from its start. */
  asks?: { from: number; to: number; summary: string };
}

const OPUS: Turn["model"] = { providerId: "claude", model: "claude-opus", label: "Claude Opus" };
const SOL: Turn["model"] = { providerId: "codex", model: "gpt-sol", label: "GPT-5.6 Sol" };
const HERMES: Turn["model"] = { providerId: "hermes", model: "hermes", label: "Hermes" };

const JOBS: readonly Job[] = [
  {
    thread: "01a13eca-2e80-7c32-acb3-06a1d4bad948",
    title: "Ultron's pull request",
    identity: "vesper",
    model: OPUS,
    start: 0,
    lasts: 112,
    steps: [
      "Reading the diff. It says 'peace in our time'",
      "He deleted the tests. All of them",
      "Asking why it needs the launch codes",
      "He says there are no strings on him",
      "It passes review. That is the worrying part",
      "Merged. What could go wrong.",
    ],
    asks: { from: 72, to: 98, summary: "Let Ultron push to main" },
  },
  {
    thread: "01a13eca-4ce1-7aa0-ac45-638cf035eaf9",
    title: "Roast ChatGPT's dashes",
    identity: "vesper",
    model: SOL,
    start: 26,
    lasts: 96,
    steps: [
      "Counting them: 4,012 so far",
      "Still counting. Send help",
      "Certainly! It found another one",
      "Writing the roast without any",
      "Roasted. It said 'great point!'",
    ],
  },
  {
    thread: "01a13eca-6b42-741f-a312-0e5ad6f20c64",
    title: "Check 14,000,605 futures",
    identity: "vesper",
    model: SOL,
    start: 52,
    lasts: 118,
    steps: [
      "Doctor Strange said it would be quick",
      "Future 9 million. We lose in all of them",
      "Found one where we win",
      "It needs more RAM",
      "Checking the price of RAM",
      "We win in one. We can't afford the RAM.",
    ],
  },
  {
    thread: "01a13eca-89a3-7317-b9e0-554f5d199b4f",
    title: "Ask Thanos to free up disk space",
    identity: "vesper",
    model: OPUS,
    start: 78,
    lasts: 92,
    steps: [
      "He is putting the glove on",
      "Snap",
      "Looking for the other half",
      "Half the files are gone. Perfectly balanced.",
    ],
  },
  {
    thread: "01a13eca-a804-79a5-b485-49a75aa16871",
    title: "Roast my commit messages",
    identity: "jester",
    model: HERMES,
    start: 104,
    lasts: 84,
    steps: [
      "Reading 'fix'. Reading 'fix 2'",
      "Reading 'please work'",
      "Reading 'final_final_v7'",
      "'please work' was the honest one.",
    ],
  },
  {
    thread: "01a13eca-b000-7000-8000-000000000001",
    title: "Noctis Editor: trim the director's cut",
    identity: "vesper",
    model: OPUS,
    start: 132,
    lasts: 102,
    steps: [
      "It is four hours long",
      "Removing the slow motion",
      "Removing more slow motion",
      "30 seconds left. It's better.",
    ],
  },
  {
    thread: "01a13eca-b000-7000-8000-000000000002",
    title: "Ask glycolens about the doughnut",
    identity: "vesper",
    model: SOL,
    start: 156,
    lasts: 88,
    steps: [
      "Looking at the graph",
      "Looking at the graph again",
      "It wants a word",
      "It was two doughnuts. It knows.",
    ],
  },
];

const TODOS = [
  "Teach Vesper sarcasm",
  "Return Thor's hammer",
  "Tell Jester no",
  "Tell Jester no again",
  "Touch grass (ask Vesper where)",
  "Rename final_final_v7.mp4",
  "Stop saying please to the AI",
  "Say please to the AI, just in case",
  "Explain Noctis to Mum",
  "Find out who Jester is emailing",
];

/** What the one Claude Code session outside Noctis is saying, a new line every so often. */
const CLIENT_LINES = [
  "Making the rain wetter",
  "Adding potholes for realism",
  "Teaching traffic to indicate",
  "Too realistic. Now there's traffic",
];
const CLIENT_S = 24;
const LIVE_SESSION = "01a13eca-c000-7000-8000-000000000001";

const NOT_FOUND: CoreResponse = {
  status: 404,
  body: { error: { code: "not_found", message: "No such resource" } },
};

const uuid = (kind: string, n: number): string =>
  `01a13eca-${kind}-7000-8000-${n.toString(16).padStart(12, "0")}`;

interface Moment {
  turns: Turn[];
  approvals: GlanceApproval[];
  reminders: Reminder[];
  /** When each running turn last said something. */
  activity: Map<string, string>;
}

/** The show `seconds` in, for a panel that opened at `opened` (epoch milliseconds). */
function momentAt(seconds: number, opened: number): Moment {
  const iso = (at: number): string => new Date(opened + at * 1000).toISOString();
  const turns: Turn[] = [];
  const approvals: GlanceApproval[] = [];
  const activity = new Map<string, string>();

  JOBS.forEach((job, index) => {
    const latest = Math.floor((seconds - job.start) / LOOP_S);
    // The run before is there too, so Recently finished is full from the moment the panel opens.
    for (const loop of [latest, latest - 1]) {
      const began = job.start + loop * LOOP_S;
      const age = seconds - began;
      const done = age >= job.lasts;
      const queued = age < QUEUED_S;
      const run = (loop + 10) * 16 + index;
      const id = uuid("d000", run);
      const jobId = uuid("e000", run);
      const last = job.steps.length - 1;
      const every = (job.lasts - QUEUED_S) / last;
      const step = done ? last : Math.min(last - 1, Math.floor((age - QUEUED_S) / every));

      turns.push({
        id,
        threadId: job.thread,
        identityId: job.identity,
        userMessageId: uuid("f000", run),
        jobId,
        model: job.model,
        status: done ? "completed" : queued ? "queued" : "running",
        items: job.steps.slice(0, step + 1).map((text, at) => ({
          itemId: `step-${String(at)}`,
          status: "completed",
          kind: "agent_message",
          text,
        })),
        startedAt: iso(began),
        ...(done ? { completedAt: iso(began + job.lasts) } : {}),
      });
      if (!done && !queued) activity.set(id, iso(began + QUEUED_S + step * every));
      if (job.asks !== undefined && age >= job.asks.from && age < job.asks.to) {
        approvals.push({
          id: uuid("a000", run),
          actorId: job.identity,
          capability: "runtime.command",
          consequenceSummary: job.asks.summary,
          outcome: "require_confirmation",
          requestedAt: iso(began + job.asks.from),
          nodeJobId: jobId,
        });
      }
    }
  });
  turns.sort((one, other) => other.startedAt.localeCompare(one.startedAt));

  const ticked = Math.floor(seconds / TODO_S);
  const reminders = Array.from({ length: TODOS_SHOWN }, (_, at): Reminder => {
    const n = ticked + at;
    return {
      id: uuid("b000", n),
      revision: 0,
      createdAt: iso(-3600),
      updatedAt: iso(-3600),
      text: TODOS[n % TODOS.length] ?? "",
      trigger: null,
      status: "pending",
    };
  });
  return { turns, approvals, reminders, activity };
}

export function createGlanceShow(now: () => number = Date.now): CoreTransport {
  const opened = now();
  const elapsed = (): number => (now() - opened) / 1000;

  const read = (path: string): CoreResponse => {
    const seconds = elapsed();
    const moment = momentAt(seconds, opened);
    const [collection, id, sub] = parsePath(path).segments;
    const beat = Math.floor(seconds / CLIENT_S);
    const spoke = new Date(opened + beat * CLIENT_S * 1000).toISOString();

    if (collection === "events") {
      return ok({
        latestSequence: 0,
        events: [...moment.activity].map(([turnId, occurredAt]) => ({
          type: "identity.turn_item.v1",
          occurredAt,
          payload: { turnId },
        })),
      });
    }
    if (collection === "threads" && id !== undefined && sub === undefined) {
      const job = JOBS.find((candidate) => candidate.thread === id);
      return job === undefined ? NOT_FOUND : ok({ identityId: job.identity, title: job.title });
    }
    if (collection === "live-sessions" && id === LIVE_SESSION && sub === "entries") {
      return ok({
        entries: [
          {
            id: uuid("c100", beat),
            role: "agent",
            body: CLIENT_LINES[beat % CLIENT_LINES.length],
            createdAt: spoke,
          },
        ],
      });
    }
    if (id !== undefined) return NOT_FOUND;
    switch (collection) {
      case "turns":
        return ok({ turns: moment.turns });
      case "approvals":
        return ok({ approvals: moment.approvals });
      case "reminders":
        return ok({ reminders: moment.reminders });
      case "live-sessions":
        return ok({
          sessions: [
            {
              id: LIVE_SESSION,
              nodeId: LARP_IDS.homeNode,
              hostId: "Home PC",
              providerId: "claude",
              sessionRef: "larp",
              cwd: "C:\\\\Projects\\\\noctis-realism",
              title: "Noctis Realism Mod",
              status: "live",
              startedAt: new Date(opened - 3_600_000).toISOString(),
              updatedAt: spoke,
            },
          ],
        });
      default:
        return NOT_FOUND;
    }
  };

  return {
    request: (method, path) => Promise.resolve(method === "GET" ? read(path) : NOT_FOUND),
    // The panel re-reads on any session event, so it gets one whenever the picture has changed.
    subscribe: ({ onEvent }) => {
      const picture = (): string => {
        const seconds = elapsed();
        const { turns, approvals } = momentAt(seconds, opened);
        return JSON.stringify([
          turns.map((turn) => [turn.id, turn.status, turn.items.length]),
          approvals.length,
          Math.floor(seconds / TODO_S),
          Math.floor(seconds / CLIENT_S),
        ]);
      };
      let shown = picture();
      const timer = setInterval(() => {
        const next = picture();
        if (next === shown) return;
        shown = next;
        onEvent({ type: "identity.turn_item.v1" } as OrchestrationEvent);
      }, 500);
      return Promise.resolve({
        close: () => {
          clearInterval(timer);
        },
      });
    },
  };
}
