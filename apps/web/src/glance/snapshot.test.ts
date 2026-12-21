import { describe, expect, it } from "vitest";

import type { CoreResponse, CoreTransport } from "../transport/CoreTransport.js";
import { createSnapshotReader } from "./snapshot.js";

const THREAD = "0193a000-0000-7000-8000-00000000000a";
const FREE = "0193a000-0000-7000-8000-00000000000b";
const SESSION = "0193a000-0000-7000-8000-0000000000aa";
const NODE = "0193a000-0000-7000-8000-0000000000bb";
const NOW = Date.parse("2026-12-21T16:00:00.000Z");

function turn(id: string, threadId: string, status: string) {
  return {
    id,
    threadId,
    identityId: "vesper",
    userMessageId: "m",
    model: { providerId: "codex", model: "fake-model" },
    status,
    items: [],
    startedAt: "2026-12-21T15:50:00.000Z",
  };
}

function fakeCore(routes: Record<string, CoreResponse | (() => CoreResponse)>) {
  const calls: string[] = [];
  const transport: CoreTransport = {
    request: (_method, path) => {
      calls.push(path);
      const route = routes[path];
      if (route === undefined) return Promise.resolve({ status: 404, body: {} });
      return Promise.resolve(typeof route === "function" ? route() : route);
    },
    subscribe: () => Promise.resolve({ close: () => undefined }),
  };
  return { transport, calls };
}

const BASE = {
  "/turns?limit=60": {
    status: 200,
    body: { turns: [turn("t1", THREAD, "running"), turn("t0", FREE, "completed")] },
  },
  "/approvals": { status: 200, body: { approvals: [] } },
  "/live-sessions": {
    status: 200,
    body: {
      sessions: [
        {
          id: SESSION,
          nodeId: NODE,
          hostId: "home",
          providerId: "claude",
          sessionRef: "r",
          cwd: "C:\\repo",
          status: "live",
          startedAt: "2026-12-21T15:00:00.000Z",
          updatedAt: "2026-12-21T15:59:00.000Z",
        },
      ],
    },
  },
  "/events?after=0&limit=1": { status: 200, body: { events: [], latestSequence: 900 } },
  "/reminders": { status: 200, body: { reminders: [] } },
  "/events?after=500&limit=400": {
    status: 200,
    body: {
      events: [
        {
          type: "identity.turn_item.v1",
          occurredAt: "2026-12-21T15:58:00.000Z",
          payload: { turnId: "t1" },
        },
        {
          type: "identity.turn_item.v1",
          occurredAt: "2026-12-21T15:59:10.000Z",
          payload: { turnId: "t1" },
        },
      ],
      latestSequence: 900,
    },
  },
  [`/threads/${THREAD}`]: { status: 200, body: { id: THREAD, title: "Glance panel" } },
  [`/threads/${FREE}`]: { status: 200, body: { id: FREE, identityId: "jester" } },
  [`/live-sessions/${SESSION}/entries`]: {
    status: 200,
    body: {
      entries: [
        { id: NODE, role: "agent", body: "Pushed it", createdAt: "2026-12-21T15:59:00.000Z" },
        { id: SESSION, role: "user", body: "thanks", createdAt: "2026-12-21T15:59:00.000Z" },
      ],
    },
  },
} satisfies Record<string, CoreResponse>;

describe("createSnapshotReader", () => {
  it("reads turns, approvals, sessions, titles, activity and session lines in one snapshot", async () => {
    const { transport } = fakeCore(BASE);
    const read = createSnapshotReader(transport);

    const { snapshot, latestSequence } = await read(NOW);

    expect(latestSequence).toBe(900);
    expect(snapshot.turns.map((turn) => turn.id)).toEqual(["t1", "t0"]);
    expect(snapshot.titles.get(THREAD)).toBe("Glance panel");
    expect(snapshot.titles.get(FREE)).toBe("Chat with Jester");
    expect(snapshot.activity.get("t1")).toBe("2026-12-21T15:59:10.000Z");
    expect(snapshot.sessionUpdates.get(SESSION)).toBe("Pushed it");
  });

  it("asks for a thread title and a session's lines only once while they have not changed", async () => {
    const { transport, calls } = fakeCore(BASE);
    const read = createSnapshotReader(transport);

    await read(NOW);
    await read(NOW);

    expect(calls.filter((path) => path.startsWith("/threads/"))).toHaveLength(2);
    expect(calls.filter((path) => path.endsWith("/entries"))).toHaveLength(1);
  });

  it("fails the whole snapshot when the core refuses or answers in the wrong shape", async () => {
    await expect(
      createSnapshotReader(
        fakeCore({ ...BASE, "/approvals": { status: 502, body: "" } }).transport,
      )(NOW),
    ).rejects.toThrow("/approvals answered 502");
    await expect(
      createSnapshotReader(
        fakeCore({ ...BASE, "/turns?limit=60": { status: 200, body: { turns: "no" } } }).transport,
      )(NOW),
    ).rejects.toThrow();
  });
});
