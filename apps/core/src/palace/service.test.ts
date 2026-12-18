import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createIdFactory } from "@noctis/domain";
import type { PalaceContents } from "@noctis/contracts";
import { expect, it } from "vitest";
import { openDatabase } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { createEventBroker } from "../events/broker.js";
import { createLogger } from "../logging.js";
import { hashOf, VaultConflict } from "../vault/writes.js";
import {
  readPalaceEntry,
  savePalaceEntry,
  archivePalaceEntry,
  readOriginal,
  listPalaceEntries,
} from "./service.js";

it("stores originals separately, finds transcripts and checks the parent entry on every read", () => {
  const root = { path: mkdtempSync(join(tmpdir(), "noctis-folio-")), live: false };
  const db = openDatabase(":memory:");
  const clock = { now: () => Date.parse("2026-11-06T12:00:00Z") };
  migrate(db, { directory: join(process.cwd(), "apps/core/migrations"), clock });
  const kernel = {
    db,
    clock,
    ids: createIdFactory(clock),
    broker: createEventBroker(),
    logger: createLogger({ sink: () => undefined, level: "error" }),
  };
  const deps = { kernel, root, env: { NOCTIS_VAULT_ALLOW_WRITES: "true" }, principal: "bearer" };
  const context = {
    correlationId: kernel.ids.nextId(),
    actorId: "local",
    actorType: "user" as const,
  };
  const entryId = kernel.ids.nextId();
  const bytes = Buffer.from("%PDF-1.7\nAn original document");
  const hash = hashOf(bytes);
  const contents: PalaceContents = {
    kind: "thought",
    body: "Footnote",
    tags: [],
    sensitive: false,
    archived: false,
    connections: [],
    refined: true,
    transcript: "One snowy evening",
    originals: [{ hash, name: "Page.pdf", type: "application/pdf", role: "manuscript" }],
  };
  const command = {
    entryId,
    contents,
    idempotencyKey: "folio",
    uploads: [{ hash, data: bytes.toString("base64") }],
  };
  try {
    expect(() => savePalaceEntry({ ...deps, env: {} }, context, command)).toThrow();
    expect(() =>
      savePalaceEntry(deps, context, { ...command, uploads: [{ hash, data: "YQ==" }] }),
    ).toThrow();
    expect(() =>
      savePalaceEntry(deps, context, {
        ...command,
        contents: { ...contents, originals: [{ ...contents.originals![0]!, type: "image/png" }] },
      }),
    ).toThrow();
    expect(savePalaceEntry(deps, context, command).ok).toBe(true);
    const page = listPalaceEntries(deps, { query: "SNOWY", limit: 10, archived: "false" });
    expect(page.entries[0]?.originals).toEqual(contents.originals);
    expect(JSON.stringify(page)).not.toContain(bytes.toString("base64"));
    expect(readOriginal(deps, entryId, hash)?.data).toBe(bytes.toString("base64"));
    expect(readOriginal(deps, kernel.ids.nextId(), hash)).toBeUndefined();
    expect(readOriginal(deps, entryId, "../secret")).toBeUndefined();
    const movie = Buffer.from("000000146674797069736f6d0000020069736f6d", "hex");
    const movieHash = hashOf(movie);
    const withVideo = {
      entryId,
      expectedHash: page.entries[0]!.contentHash,
      idempotencyKey: "video",
      contents: {
        ...contents,
        originals: [
          ...contents.originals!,
          { hash: movieHash, type: "video/mp4" as const, name: "Film.mp4", role: "video" as const },
        ],
      },
      uploads: [{ hash: movieHash, data: movie.toString("base64") }],
    };
    expect(() =>
      savePalaceEntry(deps, context, {
        ...withVideo,
        contents: {
          ...contents,
          originals: [{ hash, type: "video/mp4", role: "video", name: "Fake.mp4" }],
        },
        uploads: command.uploads,
      }),
    ).toThrow();
    expect(savePalaceEntry(deps, context, withVideo).ok).toBe(true);
    expect(readOriginal(deps, entryId, movieHash)?.data).toBe(movie.toString("base64"));
    const path = join(root.path, "palace", "entries", entryId + ".md");
    writeFileSync(path, readFileSync(path, "utf8").replace("sensitive: false", "sensitive: true"));
    expect(readOriginal(deps, entryId, hash)).toBeUndefined();
    expect(readOriginal(deps, entryId, movieHash)).toBeUndefined();
  } finally {
    db.close();
  }
});

it("refuses stale saves, creates over existing files, changed retry payloads and locked edits without changing bytes", () => {
  const root = { path: mkdtempSync(join(tmpdir(), "noctis-palace-conflict-")), live: false };
  const db = openDatabase(":memory:");
  const clock = { now: () => Date.parse("2026-11-06T12:00:00Z") };
  migrate(db, { directory: join(process.cwd(), "apps/core/migrations"), clock });
  const kernel = {
    db,
    clock,
    ids: createIdFactory(clock),
    broker: createEventBroker(),
    logger: createLogger({ sink: () => undefined, level: "error" }),
  };
  const deps = { kernel, root, env: { NOCTIS_VAULT_ALLOW_WRITES: "true" }, principal: "bearer" };
  const context = {
    correlationId: kernel.ids.nextId(),
    actorId: "local",
    actorType: "user" as const,
  };
  const entryId = kernel.ids.nextId();
  const contents: PalaceContents = {
    kind: "thought",
    body: "Original\n\nOriginal",
    tags: [],
    archived: false,
    sensitive: false,
    connections: [],
  };
  const command = { entryId, contents, idempotencyKey: "first" };
  try {
    const saved = savePalaceEntry(deps, context, command);
    expect(saved.ok).toBe(true);
    expect(savePalaceEntry(deps, context, command)).toEqual(saved);
    const file = join(root.path, "palace", "entries", `${entryId}.md`);
    const before = readFileSync(file, "utf8");
    const hash = readPalaceEntry(deps, entryId)!.contentHash;
    expect(() =>
      savePalaceEntry(deps, context, { ...command, idempotencyKey: "create-again" }),
    ).toThrow(VaultConflict);
    const reused = savePalaceEntry(deps, context, {
      ...command,
      contents: { ...contents, body: "Changed payload" },
    });
    expect(reused.ok).toBe(false);
    writeFileSync(file, before + "\nExternal edit");
    const external = readFileSync(file);
    expect(() =>
      savePalaceEntry(deps, context, { ...command, idempotencyKey: "stale", expectedHash: hash }),
    ).toThrow(VaultConflict);
    expect(() =>
      archivePalaceEntry(deps, context, { entryId, expectedHash: hash, idempotencyKey: "archive" }),
    ).toThrow(VaultConflict);
    expect(readFileSync(file)).toEqual(external);
    const sensitive = before.replace("sensitive: false", "sensitive: true");
    writeFileSync(file, sensitive);
    expect(readPalaceEntry(deps, entryId)).toBeUndefined();
    expect(savePalaceEntry(deps, context, command).ok).toBe(false);
    expect(readFileSync(file, "utf8")).toBe(sensitive);
  } finally {
    db.close();
  }
});
