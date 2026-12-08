import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createIdFactory } from "@noctis/domain";
import { createTestVault } from "@noctis/test-kit";
import type { TestVaultFile } from "@noctis/test-kit";
import { afterEach, describe, expect, it } from "vitest";

import { openDatabase } from "../db/connection.js";
import type { NoctisDatabase } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { createEventBroker } from "../events/broker.js";
import type { CommandContext, Kernel } from "../kernel.js";
import { createLogger } from "../logging.js";
import { indexVault } from "./indexer.js";
import type { VaultRoot } from "./root.js";
import { resolveVaultRoot } from "./root.js";
import { refreshSearchRow } from "./search.js";

const context: CommandContext = {
  correlationId: "01941f29-7c00-7000-8000-0000000000ff",
  actorType: "user",
  actorId: "local",
};

let directories: string[] = [];
let databases: NoctisDatabase[] = [];
let runs = 0;

afterEach(() => {
  for (const db of databases) db.close();
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
  databases = [];
  directories = [];
});

function scratch(prefix: string): string {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

export function searchSetup(files: readonly TestVaultFile[]): {
  kernel: Kernel;
  root: VaultRoot;
  reindex: () => void;
} {
  const db = openDatabase(join(scratch("noctis-search-db-"), "core.db"));
  databases.push(db);
  let now = Date.parse("2026-12-08T12:00:00.000Z");
  const clock = { now: () => (now += 1) };
  migrate(db, { directory: join(process.cwd(), "apps/core/migrations"), clock });
  const kernel: Kernel = {
    db,
    clock,
    ids: createIdFactory(clock),
    broker: createEventBroker(),
    logger: createLogger({ sink: () => undefined, level: "error" }),
  };
  const path = scratch("noctis-search-vault-");
  createTestVault(path, files);
  const root = resolveVaultRoot({ NOCTIS_VAULT_ROOT: path }) as VaultRoot;
  const reindex = (): void => {
    runs += 1;
    const result = indexVault(kernel, context, root, `search-${String(runs)}`);
    if (!result.ok) throw new Error("index failed");
  };
  reindex();
  return { kernel, root, reindex };
}

const itemId = (db: NoctisDatabase, path: string): string =>
  (db.prepare(`SELECT id FROM vault_items WHERE path = ?`).get(path) as { id: string }).id;

const matchIds = (db: NoctisDatabase, term: string): string[] =>
  (
    db.prepare(`SELECT item_id FROM vault_fts WHERE vault_fts MATCH ?`).all(term) as Array<{
      item_id: string;
    }>
  ).map((row) => row.item_id);

const NOTE: TestVaultFile = {
  path: "reference/claude-usage.md",
  contents: "# Claude usage\n\nThe five-hour allowance resets on a rolling window.\n",
};

describe("the full-text index", () => {
  it("indexes note bodies for search", () => {
    const { kernel } = searchSetup([NOTE]);
    expect(matchIds(kernel.db, "allowance")).toEqual([itemId(kernel.db, NOTE.path)]);
  });

  it("drops a note's row when the note is removed", () => {
    const { kernel, root, reindex } = searchSetup([NOTE]);
    writeFileSync(join(root.path, "reference/other.md"), "# Other\n\nunrelated zebra\n");
    reindex();
    expect(matchIds(kernel.db, "zebra")).toHaveLength(1);
    rmSync(join(root.path, "reference/other.md"));
    reindex();
    expect(matchIds(kernel.db, "zebra")).toEqual([]);
  });

  it("uses enrichment only for the current hash", () => {
    const { kernel } = searchSetup([NOTE]);
    const { db } = kernel;
    const id = itemId(db, NOTE.path);
    const item = db.prepare(`SELECT id, path, content_hash FROM vault_items WHERE id = ?`).get(id) as {
      id: string;
      path: string;
      content_hash: string;
    };
    const put = db.prepare(
      `INSERT INTO vault_enrichments (path, content_hash, summary, phrasings_json, created_at) VALUES (?, ?, ?, ?, ?)`,
    );

    put.run(item.path, "an-old-hash", "old", JSON.stringify(["rate limit"]), "2026-12-08");
    refreshSearchRow(db, item, "The five-hour allowance resets.");
    expect(matchIds(db, "rate")).toEqual([]);

    put.run(item.path, item.content_hash, "new", JSON.stringify(["rate limit"]), "2026-12-08");
    refreshSearchRow(db, item, "The five-hour allowance resets.");
    expect(matchIds(db, "rate")).toEqual([id]);
  });
});
