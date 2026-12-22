import { describe, expect, it } from "vitest";

import { glanceView } from "../glance/model.js";
import { createSnapshotReader } from "../glance/snapshot.js";
import { createGlanceShow, LOOP_S } from "./glance.js";

const OPENED = Date.parse("2026-12-22T02:00:00.000Z");

describe("the glance panel's LARP show", () => {
  it("keeps the orbit busy for two loops, with sessions joining, asking and finishing", async () => {
    let now = OPENED;
    const read = createSnapshotReader(createGlanceShow(() => now));
    const seen = new Set<string>();
    const statuses = new Set<string>();
    const todos = new Set<string>();
    const moods = new Set<string>();
    const crowd: number[] = [];

    for (let seconds = 0; seconds < LOOP_S * 2; seconds += 2) {
      now = OPENED + seconds * 1000;
      const view = glanceView((await read(now)).snapshot, now, "http://larp");
      crowd.push(view.running.length);
      moods.add(view.mood);
      expect(view.finished.length).toBeGreaterThan(3);
      expect(view.finished.every((row) => Date.parse(row.finishedAt) <= now)).toBe(true);
      for (const row of view.running) {
        seen.add(row.title);
        statuses.add(row.status);
      }
      for (const row of view.todos) todos.add(row.text);
    }

    expect(Math.min(...crowd)).toBeGreaterThanOrEqual(3);
    expect(Math.max(...crowd)).toBeLessThanOrEqual(6);
    expect(seen.size).toBe(8);
    expect(statuses).toEqual(new Set(["Queued", "Running", "Waiting on you", "Live"]));
    expect(moods).toEqual(new Set(["thinking", "waiting_for_approval"]));
    expect(todos.size).toBe(10);
  });
});
