import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createIdFactory } from "@noctis/domain";
import { createTestVault } from "@noctis/test-kit";
import type { TestVaultFile } from "@noctis/test-kit";
import { afterEach } from "vitest";

import { openDatabase } from "../db/connection.js";
import type { NoctisDatabase } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { createEventBroker } from "../events/broker.js";
import type { CommandContext, Kernel } from "../kernel.js";
import { createLogger } from "../logging.js";
import { indexVault } from "./indexer.js";
import type { VaultRoot } from "./root.js";
import { resolveVaultRoot } from "./root.js";

/** A temp database and a temp Vault, indexed, for tests. Never the real MindVault. */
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

