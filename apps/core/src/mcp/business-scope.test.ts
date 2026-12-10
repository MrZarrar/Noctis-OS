import { fixedClock } from "@noctis/domain";
import { afterEach, beforeEach, expect, it } from "vitest";

import { openDatabase } from "../db/connection.js";
import type { NoctisDatabase } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { vaultTagForTurn } from "./business-scope.js";

let db: NoctisDatabase;
const AT = "2026-12-10T12:00:00.000Z";

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db, { directory: "apps/core/migrations", clock: fixedClock(Date.parse(AT)) });
  db.exec("PRAGMA foreign_keys = OFF");
  const thread = db.prepare(
    `INSERT INTO identity_threads (id, identity_id, kind, role_id, revision, created_at, updated_at)
     VALUES (?, 'vesper', 'named', ?, 0, ?, ?)`,
  );
  thread.run("t-business", "bookkeeper", AT, AT);
  thread.run("t-personal", null, AT, AT);
  const job = db.prepare(
    `INSERT INTO node_jobs (id, capability, status, idempotency_key, payload_version, payload_json, created_at, updated_at)
     VALUES (?, 'runtime.turn', 'leased', ?, 1, ?, ?, ?)`,
  );
  job.run("j-business", "k1", JSON.stringify({ threadId: "t-business" }), AT, AT);
  job.run("j-personal", "k2", JSON.stringify({ threadId: "t-personal" }), AT, AT);
});
afterEach(() => db.close());

it("a business turn's token sees only the business's notes", () => {
  expect(vaultTagForTurn(db, "j-business", "example-joinery")).toBe("example-joinery");
});

it("a personal turn's token sees the whole Vault", () => {
  expect(vaultTagForTurn(db, "j-personal", "example-joinery")).toBeUndefined();
});

it("without a business, nothing is scoped", () => {
  expect(vaultTagForTurn(db, "j-business", undefined)).toBeUndefined();
});

it("an unknown job is scoped to the business, never widened", () => {
  expect(vaultTagForTurn(db, "j-missing", "example-joinery")).toBe("example-joinery");
});
