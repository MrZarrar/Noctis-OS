import { describe, expect, it } from "vitest";

import { ago, freshness, glanceView, latestUpdate, since, type GlanceSnapshot } from "./model.js";

const ORIGIN = "https://noctis.example";
const NOW = Date.parse("2026-12-21T16:00:00.000Z");
const MODEL = { providerId: "claude", model: "claude-opus-5-5", label: "Opus 5.5" } as const;
const THREAD_A = "0193a000-0000-7000-8000-00000000000a";
const THREAD_B = "0193a000-0000-7000-8000-00000000000b";
const THREAD_V = "0193a000-0000-7000-8000-00000000000c";

function turn(overrides: Record<string, unknown>) {
  return {
    id: "turn",
    threadId: THREAD_A,
    identityId: "vesper",
    userMessageId: "m",
    model: MODEL,
    status: "running",
    items: [],
    startedAt: "2026-12-21T15:50:00.000Z",
    ...overrides,
  } as GlanceSnapshot["turns"][number];
}

function approval(overrides: Record<string, unknown>) {
  return {
    id: "approval",
    actorId: "vesper",
    capability: "runtime.command",
    consequenceSummary: "run npm test",
    outcome: "require_confirmation",
    requestedAt: "2026-12-21T15:58:00.000Z",
    ...overrides,
  } as GlanceSnapshot["approvals"][number];
}

function snapshot(overrides: Partial<GlanceSnapshot>): GlanceSnapshot {
  return {
    turns: [],
    approvals: [],
    sessions: [],
    sessionUpdates: new Map(),
    titles: new Map([
      [THREAD_A, "Glance panel"],
      [THREAD_B, "Portfolio"],
      [THREAD_V, "Vault upkeep"],
    ]),
    activity: new Map(),
    reminders: [],
    ...overrides,
  };
}

describe("glanceView: running", () => {
  it("shows a running turn with its thread, agent, latest step and last activity", () => {
    const view = glanceView(
      snapshot({
        turns: [
          turn({
            id: "t1",
            items: [
              { itemId: "a", status: "completed", kind: "agent_message", text: "Looking around" },
              {
                itemId: "b",
                status: "in_progress",
                kind: "command",
                command: "npm test",
                description: "Run the unit tests",
              },
            ],
          }),
        ],
        activity: new Map([["t1", "2026-12-21T15:59:30.000Z"]]),
      }),
      NOW,
      ORIGIN,
    );

    expect(view.running).toEqual([
      {
        id: "turn:t1",
        title: "Glance panel",
        agent: "Vesper · Opus 5.5",
        status: "Running",
        update: "Run the unit tests",
        updatedAt: "2026-12-21T15:59:30.000Z",
        href: `${ORIGIN}/?thread=${THREAD_A}`,
      },
    ]);
  });

  it("says a running turn is waiting on the owner when its approval is open", () => {
    const view = glanceView(
      snapshot({
        turns: [turn({ id: "t1", jobId: "job-1" })],
        approvals: [approval({ nodeJobId: "job-1" })],
      }),
      NOW,
      ORIGIN,
    );

    expect(view.running[0]?.status).toBe("Waiting on you");
    expect(view.running[0]?.updatedAt).toBe("2026-12-21T15:50:00.000Z");
  });

  it("shows live sessions from VS Code and Codex, and drops ones quiet for hours", () => {
    const view = glanceView(
      snapshot({
        sessions: [
          {
            id: "s1",
            providerId: "claude",
            cwd: "C:\\Users\\me\\Noctis-OS",
            status: "live",
            updatedAt: "2026-12-21T15:59:00.000Z",
          },
          {
            id: "s2",
            providerId: "codex",
            cwd: "C:\\old",
            title: "Old one",
            status: "live",
            updatedAt: "2026-12-21T06:00:00.000Z",
          },
          {
            id: "s3",
            providerId: "codex",
            cwd: "C:\\done",
            status: "ended",
            updatedAt: "2026-12-21T15:59:00.000Z",
          },
        ],
        sessionUpdates: new Map([["s1", "Pushed the fix\nand more"]]),
      }),
      NOW,
      ORIGIN,
    );

    expect(view.running).toEqual([
      {
        id: "session:s1",
        title: "Claude in Noctis-OS",
        agent: "Claude",
        status: "Live",
        update: "Pushed the fix",
        updatedAt: "2026-12-21T15:59:00.000Z",
        href: `${ORIGIN}/?screen=Threads`,
      },
    ]);
  });
});

describe("glanceView: needs me", () => {
  it("lists waiting approvals with a link to the Approvals page, and nothing already decided", () => {
    const view = glanceView(
      snapshot({
        approvals: [
          approval({ id: "a1" }),
          approval({ id: "a2", declinedAt: "2026-12-21T15:59:00.000Z" }),
          approval({ id: "a3", nodeJobId: "j", confirmedAt: "2026-12-21T15:59:00.000Z" }),
          approval({ id: "a4", outcome: "allow" }),
          approval({
            id: "a5",
            capability: "vault.write",
            consequenceSummary: "Edit note: secret",
          }),
        ],
      }),
      NOW,
      ORIGIN,
    );

    expect(view.needs.map((need) => need.id)).toEqual(["approval:a1", "approval:a5"]);
    expect(view.needs[0]).toMatchObject({
      kind: "approval",
      title: "run npm test",
      detail: "Vesper · runtime.command",
      href: `${ORIGIN}/?screen=Approvals`,
    });
    // A Vault approval names only its capability, as the Dot feed does.
    expect(view.needs[1]?.title).toBe("vault.write");
  });

  it("lists a question only while it is the newest turn of its thread", () => {
    const ask = {
      itemId: "q",
      status: "completed",
      kind: "tool_call",
      tool: "AskUserQuestion",
      input: {
        questions: [
          {
            question: "Which monitor should it open on?",
            header: "Monitor",
            options: [
              { label: "Left", description: "" },
              { label: "Right", description: "" },
            ],
            multiSelect: false,
          },
        ],
      },
    };
    const asked = turn({
      id: "t1",
      status: "completed",
      items: [ask],
      completedAt: "2026-12-21T15:55:00.000Z",
    });

    const open = glanceView(snapshot({ turns: [asked] }), NOW, ORIGIN);
    expect(open.needs).toEqual([
      {
        id: "question:t1",
        kind: "question",
        title: "Which monitor should it open on?",
        detail: "Glance panel",
        raisedAt: "2026-12-21T15:55:00.000Z",
        href: `${ORIGIN}/?thread=${THREAD_A}`,
      },
    ]);

    // Answered: a newer turn on the same thread started.
    const answered = glanceView(
      snapshot({ turns: [turn({ id: "t2", startedAt: "2026-12-21T15:57:00.000Z" }), asked] }),
      NOW,
      ORIGIN,
    );
    expect(answered.needs).toEqual([]);
  });
});

describe("glanceView: finished", () => {
  it("lists recent completions and failures newest first, skipping Vault upkeep and old work", () => {
    const view = glanceView(
      snapshot({
        turns: [
          turn({
            id: "done",
            status: "completed",
            completedAt: "2026-12-21T15:58:00.000Z",
            items: [
              { itemId: "m", status: "completed", kind: "agent_message", text: "Pushed it." },
            ],
          }),
          turn({
            id: "broke",
            threadId: THREAD_B,
            identityId: "jester",
            status: "failed",
            failureReason: "runtime exited",
            completedAt: "2026-12-21T15:40:00.000Z",
          }),
          turn({
            id: "upkeep",
            threadId: THREAD_V,
            status: "completed",
            completedAt: "2026-12-21T15:59:00.000Z",
          }),
          turn({ id: "old", status: "completed", completedAt: "2026-12-20T10:00:00.000Z" }),
        ],
      }),
      NOW,
      ORIGIN,
    );

    expect(view.finished).toEqual([
      {
        id: "turn:done",
        title: "Glance panel",
        agent: "Vesper · Opus 5.5",
        outcome: "completed",
        detail: "Pushed it.",
        finishedAt: "2026-12-21T15:58:00.000Z",
        href: `${ORIGIN}/?thread=${THREAD_A}`,
      },
      {
        id: "turn:broke",
        title: "Portfolio",
        agent: "Jester · Opus 5.5",
        outcome: "failed",
        detail: "runtime exited",
        finishedAt: "2026-12-21T15:40:00.000Z",
        href: `${ORIGIN}/?thread=${THREAD_B}`,
      },
    ]);
  });

  it("moves a turn from running to finished when the snapshot says it completed", () => {
    const running = glanceView(snapshot({ turns: [turn({ id: "t1" })] }), NOW, ORIGIN);
    const done = glanceView(
      snapshot({
        turns: [turn({ id: "t1", status: "completed", completedAt: "2026-12-21T15:59:59.000Z" })],
      }),
      NOW,
      ORIGIN,
    );

    expect(running.running.map((row) => row.id)).toEqual(["turn:t1"]);
    expect(running.finished).toEqual([]);
    expect(done.running).toEqual([]);
    expect(done.finished.map((row) => row.id)).toEqual(["turn:t1"]);
  });
});

describe("glanceView: to-dos and mood", () => {
  const reminder = (id: string, text: string, extra: Record<string, unknown> = {}) =>
    ({
      id,
      text,
      trigger: null,
      status: "pending",
      revision: 1,
      createdAt: "2026-12-21T10:00:00.000Z",
      updatedAt: "2026-12-21T10:00:00.000Z",
      ...extra,
    }) as unknown as GlanceSnapshot["reminders"][number];

  it("shows open to-dos only, not reminders with a time or finished ones", () => {
    const view = glanceView(
      snapshot({
        reminders: [
          reminder("a", "Buy a long umbrella\nthe black one"),
          reminder("b", "Done already", { status: "done" }),
          reminder("c", "Call at six", {
            trigger: { kind: "at", at: "2026-12-21T18:00:00.000Z" },
          }),
          reminder("d", "Draft the Mains & Mortar quote", { jarvisAssignmentId: "x" }),
        ],
      }),
      NOW,
      ORIGIN,
    );

    expect(view.todos).toEqual([
      {
        id: "todo:a",
        text: "Buy a long umbrella",
        withJarvis: false,
        href: `${ORIGIN}/?screen=To-dos`,
      },
      {
        id: "todo:d",
        text: "Draft the Mains & Mortar quote",
        withJarvis: true,
        href: `${ORIGIN}/?screen=To-dos`,
      },
    ]);
    expect(view.todoCount).toBe(2);
  });

  it("puts the sphere in the state of the work: waiting beats thinking beats idle", () => {
    expect(glanceView(snapshot({}), NOW, ORIGIN).mood).toBe("idle");
    expect(glanceView(snapshot({ turns: [turn({ id: "t" })] }), NOW, ORIGIN).mood).toBe("thinking");
    expect(
      glanceView(snapshot({ turns: [turn({ id: "t" })], approvals: [approval({})] }), NOW, ORIGIN)
        .mood,
    ).toBe("waiting_for_approval");
  });
});

describe("latestUpdate", () => {
  it("names the newest step in words", () => {
    expect(latestUpdate([])).toBeUndefined();
    expect(
      latestUpdate([
        {
          itemId: "s",
          status: "in_progress",
          kind: "sub_agent",
          label: "bulk",
          activity: "Reading files",
        },
      ]),
    ).toBe("bulk: Reading files");
    expect(
      latestUpdate([{ itemId: "c", status: "in_progress", kind: "command", command: "git push" }]),
    ).toBe("Running git push");
    expect(
      latestUpdate([
        { itemId: "f", status: "completed", kind: "file_change", paths: ["a.ts", "b.ts"] },
      ]),
    ).toBe("Changed 2 files");
    expect(
      latestUpdate([{ itemId: "t", status: "completed", kind: "tool_call", tool: "Read" }]),
    ).toBe("Using Read");
  });
});

describe("freshness and ago", () => {
  it("is live while snapshots succeed, stale when they stop, and disconnected when they fail", () => {
    expect(freshness({ lastOk: NOW - 5_000, failing: false }, NOW)).toEqual({
      level: "live",
      label: "Live · updated 5s ago",
    });
    expect(freshness({ lastOk: NOW - 90_000, failing: false }, NOW)).toEqual({
      level: "stale",
      label: "Stale · last update 1m ago",
    });
    expect(freshness({ lastOk: NOW - 10_000, failing: true }, NOW)).toEqual({
      level: "reconnecting",
      label: "Reconnecting · last update 10s ago",
    });
    expect(freshness({ lastOk: NOW - 120_000, failing: true }, NOW)).toEqual({
      level: "offline",
      label: "Disconnected · last update 2m ago · retrying",
    });
    expect(freshness({ failing: true }, NOW)).toEqual({
      level: "offline",
      label: "Can't reach Noctis · retrying",
    });
    expect(freshness({ failing: false }, NOW)).toEqual({
      level: "connecting",
      label: "Connecting",
    });
  });

  it("says how long ago in the largest whole unit", () => {
    expect(ago("2026-12-21T15:59:58.000Z", NOW)).toBe("now");
    expect(ago("2026-12-21T15:59:30.000Z", NOW)).toBe("30s");
    expect(ago("2026-12-21T15:45:00.000Z", NOW)).toBe("15m");
    expect(ago("2026-12-21T13:00:00.000Z", NOW)).toBe("3h");
    expect(ago("2026-12-19T16:00:00.000Z", NOW)).toBe("2d");
    expect(since("2026-12-21T15:59:58.000Z", NOW)).toBe("just now");
    expect(since("2026-12-21T15:45:00.000Z", NOW)).toBe("15m ago");
  });
});
