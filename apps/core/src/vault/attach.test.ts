import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createIdFactory } from "@noctis/domain";
import { createTestVault } from "@noctis/test-kit";
import { afterEach, describe, expect, it } from "vitest";

import { openDatabase } from "../db/connection.js";
import type { NoctisDatabase } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { createEventBroker } from "../events/broker.js";
import type { Kernel } from "../kernel.js";
import { createLogger } from "../logging.js";
import { attachFile } from "./attach.js";
import { undoEdit } from "./promote.js";
import type { PromoteDeps } from "./promote.js";
import type { VaultRoot } from "./root.js";
import { resolveVaultRoot } from "./root.js";

let directories: string[] = [];
let databases: NoctisDatabase[] = [];

function scratch(prefix: string): string {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

afterEach(() => {
  for (const db of databases) db.close();
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
  databases = [];
  directories = [];
});

function setup(): { deps: PromoteDeps; root: VaultRoot } {
  const db = openDatabase(join(scratch("noctis-attach-db-"), "core.db"));
  databases.push(db);
  let now = Date.parse("2026-12-11T12:00:00.000Z");
  const clock = { now: () => (now += 1) };
  migrate(db, { directory: join(process.cwd(), "apps/core/migrations"), clock });
  const kernel: Kernel = {
    db,
    clock,
    ids: createIdFactory(clock),
    broker: createEventBroker(),
    logger: createLogger({ sink: () => undefined, level: "error" }),
  };
  const path = scratch("noctis-attach-vault-");
  createTestVault(path);
  const root = resolveVaultRoot({ NOCTIS_VAULT_ROOT: path }) as VaultRoot;
  return { deps: { kernel, root, env: { NOCTIS_VAULT_ALLOW_WRITES: "true" } }, root };
}

const NOTE = "people/alex-kerr.md";
const read = (root: VaultRoot, path: string): string => readFileSync(join(root.path, path), "utf8");
const cv = new Uint8Array([37, 80, 68, 70, 1, 2, 3]);

describe("attaching a file to a note", () => {
  it("stores the file under attachments/ and embeds it in the note's Noctis block", () => {
    const { deps, root } = setup();
    const before = read(root, NOTE);

    const edit = attachFile(deps, { path: NOTE, filename: "cv.pdf", bytes: cv });

    expect(edit.status).toBe("applied");
    expect([...readFileSync(join(root.path, "attachments/cv.pdf"))]).toEqual([...cv]);
    const after = read(root, NOTE);
    expect(after.startsWith(before.trimEnd())).toBe(true);
    expect(after).toContain("![[attachments/cv.pdf]]");
  });

  it("keeps a different file that has the same name instead of overwriting it", () => {
    const { deps, root } = setup();
    attachFile(deps, { path: NOTE, filename: "cv.pdf", bytes: cv });

    const second = attachFile(deps, {
      path: "people/alex-kerr.md",
      filename: "cv.pdf",
      bytes: new Uint8Array([9, 9, 9]),
    });

    expect(second.status).toBe("applied");
    expect([...readFileSync(join(root.path, "attachments/cv.pdf"))]).toEqual([...cv]);
    expect([...readFileSync(join(root.path, "attachments/cv-2.pdf"))]).toEqual([9, 9, 9]);
    expect(read(root, NOTE)).toContain("![[attachments/cv-2.pdf]]");
  });

  it("refuses attaching the same file twice, and writes no second copy", () => {
    const { deps, root } = setup();
    attachFile(deps, { path: NOTE, filename: "cv.pdf", bytes: cv });

    const again = attachFile(deps, { path: NOTE, filename: "cv.pdf", bytes: cv });

    expect(again.status).toBe("refused");
    expect(again.reason).toBe("already_known");
    expect(existsSync(join(root.path, "attachments/cv-2.pdf"))).toBe(false);
  });

  it("writes no file when the note may not be edited", () => {
    const { deps, root } = setup();

    const edit = attachFile(deps, { path: "inbox/nope.md", filename: "cv.pdf", bytes: cv });

    expect(edit.status).toBe("refused");
    expect(existsSync(join(root.path, "attachments/cv.pdf"))).toBe(false);
  });

  it("writes nothing while Vault writes are off", () => {
    const { deps, root } = setup();

    const edit = attachFile({ ...deps, env: {} }, { path: NOTE, filename: "cv.pdf", bytes: cv });

    expect(edit.reason).toBe("writes_disabled");
    expect(existsSync(join(root.path, "attachments"))).toBe(false);
  });

  it("undoes the embed through the normal edit undo", () => {
    const { deps, root } = setup();
    const before = read(root, NOTE);
    const edit = attachFile(deps, { path: NOTE, filename: "cv.pdf", bytes: cv });

    expect(undoEdit(deps, edit.id).status).toBe("undone");
    expect(read(root, NOTE)).toBe(before);
  });
});
