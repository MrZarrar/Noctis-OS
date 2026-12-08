import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TEST_VAULT_FILES, createTestVault } from "@noctis/test-kit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { migrate } from "../db/migrate.js";
import { openDatabase } from "../db/connection.js";
import type { NoctisDatabase } from "../db/connection.js";
import { createEventBroker } from "../events/broker.js";
import { createLogger } from "../logging.js";
import type { CommandContext, Kernel } from "../kernel.js";
import { readGraph } from "../api/http.js";
import { briefForPrompt, promptWithRecall, recallForPrompt } from "../conversation/recall-context.js";
import { applyBrief } from "./brief.js";
import { indexVault, listVaultItems } from "./indexer.js";
import { readNoteFor, recallFor, recallNamedIn, recordRecall } from "./recall.js";
import type { VaultRoot } from "./root.js";
import { resolveVaultRoot } from "./root.js";
import { VaultConflict, VaultWriteRefused, writeNoteAtomically } from "./writes.js";

import { createIdFactory } from "@noctis/domain";

const START = Date.parse("2026-09-06T12:00:00.000Z");

let directories: string[] = [];
let databases: NoctisDatabase[] = [];
let keys = 0;

const context: CommandContext = {
  correlationId: "01941f29-7c00-7000-8000-0000000000ff",
  actorType: "user",
  actorId: "local",
};

function key(): string {
  keys += 1;
  return `vault-${String(keys)}`;
}

function scratch(prefix: string): string {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

function makeKernel(): Kernel {
  const directory = scratch("noctis-vault-db-");
  const db = openDatabase(join(directory, "core.db"));
  databases.push(db);

  let now = START;
  const clock = {
    now: () => {
      now += 1;
      return now;
    },
  };

  migrate(db, { directory: join(process.cwd(), "apps/core/migrations"), clock });

  return {
    db,
    clock,
    ids: createIdFactory(clock),
    broker: createEventBroker(),
    logger: createLogger({ sink: () => undefined, level: "error" }),
  };
}

function vaultRoot(): VaultRoot {
  const root = scratch("noctis-vault-");
  createTestVault(root);

  const resolved = resolveVaultRoot({ NOCTIS_VAULT_ROOT: root });

  if (resolved === undefined) {
    throw new Error("the fixture Vault did not resolve");
  }

  return resolved;
}

afterEach(() => {
  for (const db of databases) {
    db.close();
  }

  databases = [];

  for (const directory of directories) {
    rmSync(directory, { recursive: true, force: true });
  }

  directories = [];
});

beforeEach(() => {
  keys = 0;
});

interface VaultCounts {
  items: number;
  entities: number;
  edges: number;
  mentions: number;
  layout: number;
}

function counts(db: NoctisDatabase): VaultCounts {
  const one = (table: string): number =>
    (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as unknown as { count: number })
      .count;

  return {
    items: one("vault_items"),
    entities: one("vault_entities"),
    edges: one("vault_edges"),
    mentions: one("vault_mentions"),
    layout: one("vault_layout"),
  };
}

describe("indexing a test Vault", () => {
  it("THE GATE: indexes every note and leaves the prose byte-identical", () => {
    const kernel = makeKernel();
    const root = vaultRoot();
    const before = TEST_VAULT_FILES.map((file) => readNote(root.path, file.path));

    const outcome = indexVault(kernel, context, root, key());

    expect(outcome.ok).toBe(true);

    if (!outcome.ok) {
      return;
    }

    expect(outcome.value.scanned).toBe(TEST_VAULT_FILES.length);
    expect(outcome.value.added).toBe(TEST_VAULT_FILES.length);
    expect(counts(kernel.db).items).toBe(TEST_VAULT_FILES.length);

    // Markdown is the memory authority: indexing reads it and never writes it.
    expect(TEST_VAULT_FILES.map((file) => readNote(root.path, file.path))).toEqual(before);
  });

  it("THE GATE: leaves generated code-graph notes out, and drops ones indexed before", () => {
    const kernel = makeKernel();
    const root = vaultRoot();
    const generated = join(root.path, "projects/demo/codegraph");
    mkdirSync(generated, { recursive: true });
    const note = join(generated, "$$t().md");

    // First as an ordinary note, so it is indexed the way the live Vault's were.
    writeFileSync(note, "# $$t()\n\n## Connections\n- [[_0n()]]\n- [[Shared Ghost]]\n");
    writeFileSync(
      join(root.path, "inbox/keeper.md"),
      "# Keeper\n\nStill waiting on [[Shared Ghost]].\n",
    );
    indexVault(kernel, context, root, key());

    writeFileSync(
      note,
      '---\ntype: "code"\ntags:\n  - graphify/code\n---\n\n# $$t()\n\n## Connections\n- [[_0n()]]\n- [[Shared Ghost]]\n',
    );
    const after = indexVault(kernel, context, root, key());
    expect(after.ok).toBe(true);
    const rows = kernel.db
      .prepare(`SELECT COUNT(*) AS n FROM vault_items WHERE path LIKE 'projects/demo/codegraph/%'`)
      .get() as { n: number };
    expect(rows.n).toBe(0);
    const entity = (name: string): unknown =>
      kernel.db.prepare(`SELECT id FROM vault_entities WHERE name = ?`).get(name);
    expect(entity("$$t()")).toBeUndefined();
    expect(entity("_0n()")).toBeUndefined();
    // A placeholder an owner note still links to is not an orphan.
    expect(entity("Shared Ghost")).toBeDefined();
  });

  it("THE GATE: repeated indexing is stable", () => {
    const kernel = makeKernel();
    const root = vaultRoot();

    indexVault(kernel, context, root, key());

    const first = kernel.db
      .prepare(`SELECT id, path, content_hash FROM vault_items ORDER BY path`)
      .all();
    const firstLayout = kernel.db
      .prepare(`SELECT entity_id, x, y, z FROM vault_layout ORDER BY entity_id`)
      .all();
    const firstCounts = counts(kernel.db);

    const second = indexVault(kernel, context, root, key());

    expect(second.ok).toBe(true);

    if (second.ok) {
      expect(second.value.added).toBe(0);
      expect(second.value.updated).toBe(0);
      expect(second.value.unchanged).toBe(second.value.scanned);
    }

    expect(
      kernel.db.prepare(`SELECT id, path, content_hash FROM vault_items ORDER BY path`).all(),
    ).toEqual(first);
    expect(
      kernel.db.prepare(`SELECT entity_id, x, y, z FROM vault_layout ORDER BY entity_id`).all(),
    ).toEqual(firstLayout);
    expect(counts(kernel.db)).toEqual(firstCounts);
  });

  it("THE GATE: a changed note invalidates only its own derivations", () => {
    const kernel = makeKernel();
    const root = vaultRoot();

    indexVault(kernel, context, root, key());

    const untouched = kernel.db
      .prepare(
        `SELECT m.id FROM vault_mentions m JOIN vault_items i ON i.id = m.item_id
          WHERE i.path = 'people/alex-kerr.md' ORDER BY m.id`,
      )
      .all();

    appendFileSync(join(root.path, "daily/2026-09-01.md"), "\nAlso saw [[Sam Oyelaran]].\n");

    const second = indexVault(kernel, context, root, key());

    expect(second.ok).toBe(true);

    if (second.ok) {
      expect(second.value.updated).toBe(1);
      expect(second.value.unchanged).toBe(second.value.scanned - 1);
    }

    // The edited note gained an edge; the note nobody edited kept the exact
    // mention rows it already had, ids included.
    expect(
      kernel.db
        .prepare(
          `SELECT m.id FROM vault_mentions m JOIN vault_items i ON i.id = m.item_id
            WHERE i.path = 'people/alex-kerr.md' ORDER BY m.id`,
        )
        .all(),
    ).toEqual(untouched);

    const daily = kernel.db
      .prepare(
        `SELECT COUNT(*) AS count FROM vault_edges e JOIN vault_items i ON i.id = e.source_item_id
          WHERE i.path = 'daily/2026-09-01.md'`,
      )
      .get() as { count: number };

    expect(daily.count).toBe(3);
  });

  it("rebalances existing notes when content is added", () => {
    const kernel = makeKernel();
    const root = vaultRoot();

    indexVault(kernel, context, root, key());

    const before = kernel.db
      .prepare(
        `SELECT x, y, z FROM vault_layout WHERE entity_id =
           (SELECT id FROM vault_entities WHERE key = 'alex-kerr')`,
      )
      .get();

    writeFileSync(join(root.path, "inbox/another.md"), "# Another\n\nMentions [[Alex Kerr]].\n");
    indexVault(kernel, context, root, key());

    expect(
      kernel.db
        .prepare(
          `SELECT x, y, z FROM vault_layout WHERE entity_id =
             (SELECT id FROM vault_entities WHERE key = 'alex-kerr')`,
        )
        .get(),
    ).not.toEqual(before);
  });

  it("resolves a link written through an alias", () => {
    const kernel = makeKernel();
    const root = vaultRoot();

    indexVault(kernel, context, root, key());

    // sam-oyelaran.md links [[Alex]], which is an alias of the Alex Kerr note.
    const edge = kernel.db
      .prepare(
        `SELECT e.lifecycle, dst.key AS dst_key, dst.item_id AS dst_item
           FROM vault_edges e
           JOIN vault_items i ON i.id = e.source_item_id
           JOIN vault_entities dst ON dst.id = e.dst_entity_id
          WHERE i.path = 'people/sam-oyelaran.md'`,
      )
      .get() as { lifecycle: string; dst_key: string; dst_item: string | null };

    expect(edge.lifecycle).toBe("resolved");
    expect(edge.dst_item).not.toBeNull();
  });

  it("keeps a link to an unwritten note as an unresolved edge", () => {
    const kernel = makeKernel();
    const root = vaultRoot();

    indexVault(kernel, context, root, key());

    const pending = kernel.db
      .prepare(
        `SELECT e.lifecycle FROM vault_edges e
           JOIN vault_entities dst ON dst.id = e.dst_entity_id
          WHERE dst.key = 'future-retrospective'`,
      )
      .get() as { lifecycle: string } | undefined;

    expect(pending?.lifecycle).toBe("unresolved");
  });

  it("resolves that edge once the note is written, without rewriting anything", () => {
    const kernel = makeKernel();
    const root = vaultRoot();

    indexVault(kernel, context, root, key());

    writeFileSync(
      join(root.path, "projects/future-retrospective.md"),
      "# Future Retrospective\n\nNow it exists.\n",
    );
    indexVault(kernel, context, root, key());

    const resolved = kernel.db
      .prepare(
        `SELECT e.lifecycle FROM vault_edges e
           JOIN vault_entities dst ON dst.id = e.dst_entity_id
          WHERE dst.key = 'future-retrospective'`,
      )
      .get() as { lifecycle: string };

    expect(resolved.lifecycle).toBe("resolved");
  });

  it("never indexes a link that only appears inside a code fence", () => {
    const kernel = makeKernel();
    const root = vaultRoot();

    indexVault(kernel, context, root, key());

    expect(
      kernel.db.prepare(`SELECT id FROM vault_entities WHERE key = 'not-a-real-link'`).get(),
    ).toBeUndefined();
  });

  it("removes a deleted note and its derivations", () => {
    const kernel = makeKernel();
    const root = vaultRoot();

    indexVault(kernel, context, root, key());
    unlinkSync(join(root.path, "daily/2026-09-01.md"));

    const outcome = indexVault(kernel, context, root, key());

    expect(outcome.ok && outcome.value.removed).toBe(1);
    expect(
      kernel.db.prepare(`SELECT id FROM vault_items WHERE path = 'daily/2026-09-01.md'`).get(),
    ).toBeUndefined();
  });
});

describe("focused recall", () => {
  it("returns provenance that points back at real prose", () => {
    const kernel = makeKernel();
    const root = vaultRoot();

    indexVault(kernel, context, root, key());

    const found = recallFor(kernel.db, "Alex Kerr", { root });

    expect(found.evidence.length).toBeGreaterThan(0);
    expect(found.freshness).toBe("current");

    for (const evidence of found.evidence) {
      const contents = readNote(root.path, evidence.path);

      expect(contents.slice(evidence.span.start, evidence.span.end)).toBe(evidence.quote);
    }
  });

  it("quotes the paragraph a link sits in, so recall says something about the name", () => {
    const kernel = makeKernel();
    const root = vaultRoot();

    indexVault(kernel, context, root, key());

    const quotes = recallFor(kernel.db, "Alex Kerr", { root }).evidence.map((item) => item.quote);

    expect(quotes).toContain(
      "Kicked off with [[Alex Kerr]] in early 2026. The client is [[Acme Travel]].",
    );
  });

  it("leads with the opening of the name's own note, without its frontmatter", () => {
    const kernel = makeKernel();
    const root = vaultRoot();

    indexVault(kernel, context, root, key());

    const [first] = recallFor(kernel.db, "Alex Kerr", { root }).evidence;

    expect(first?.path).toBe("people/alex-kerr.md");
    expect(first?.quote).toContain("Prefers async updates.");
    expect(first?.quote).not.toContain("aliases:");
    expect(first?.freshness).toBe("current");
  });

  it("THE GATE: opens a subgraph, not the whole Vault", () => {
    const kernel = makeKernel();
    const root = vaultRoot();

    indexVault(kernel, context, root, key());

    const total = counts(kernel.db).entities;
    const found = recallFor(kernel.db, "Alex Kerr", { root });

    expect(found.entityIds.length).toBeGreaterThan(0);
    expect(found.entityIds.length).toBeLessThan(total);
  });

  it("THE GATE: calls evidence stale once the note behind it changes", () => {
    const kernel = makeKernel();
    const root = vaultRoot();

    indexVault(kernel, context, root, key());

    // Provenance is the note that *cites* the claim, not the note the claim is
    // about: evidence for "Alex Kerr" is sourced from jarvis-project.md, which
    // links him. Editing that note on disk without reindexing is what leaves a
    // mention holding a hash the file no longer has.
    appendFileSync(join(root.path, "projects/jarvis-project.md"), "\nEdited outside Noctis.\n");

    const found = recallFor(kernel.db, "Alex Kerr", { root });

    expect(found.evidence.some((item) => item.freshness === "stale")).toBe(true);
    expect(found.freshness).toBe("stale");
  });

  it("THE GATE: calls evidence unavailable when the note is gone", () => {
    const kernel = makeKernel();
    const root = vaultRoot();

    indexVault(kernel, context, root, key());
    // Deleted but not reindexed, which is exactly when a remembered claim has
    // to say its source is gone rather than quietly keeping it.
    unlinkSync(join(root.path, "projects/jarvis-project.md"));

    const found = recallFor(kernel.db, "Alex Kerr", { root });

    expect(found.evidence.some((item) => item.freshness === "unavailable")).toBe(true);
    expect(found.freshness).toBe("unavailable");
  });

  it("says unknown when nothing matched rather than claiming nothing exists", () => {
    const kernel = makeKernel();
    const root = vaultRoot();

    indexVault(kernel, context, root, key());

    const found = recallFor(kernel.db, "nobody has ever written this", { root });

    expect(found.evidence).toEqual([]);
    expect(found.freshness).toBe("unknown");
  });

  it("records the recall for audit, including an empty one", () => {
    const kernel = makeKernel();
    const root = vaultRoot();

    indexVault(kernel, context, root, key());

    const outcome = recordRecall(
      kernel,
      context,
      { idempotencyKey: key(), query: "nothing matches this" },
      root,
    );

    expect(outcome.ok).toBe(true);
    expect(
      (kernel.db.prepare(`SELECT COUNT(*) AS count FROM vault_recalls`).get() as { count: number })
        .count,
    ).toBe(1);
  });
});

describe("recall from what the owner typed", () => {
  function indexed(): { db: NoctisDatabase; root: VaultRoot } {
    const kernel = makeKernel();
    const root = vaultRoot();

    indexVault(kernel, context, root, key());
    return { db: kernel.db, root };
  }

  it("finds a name anywhere in a sentence, through an alias too", () => {
    const { db, root } = indexed();

    const found = recallNamedIn(db, "ok what do u know about alex", { root });

    expect(found.evidence[0]?.path).toBe("people/alex-kerr.md");
    expect(found.evidence[0]?.quote).toContain("Prefers async updates.");
  });

  it("finds a person by one of their names", () => {
    const { db, root } = indexed();

    const found = recallNamedIn(db, "what do you know about sam", { root });

    expect(found.evidence[0]?.path).toBe("people/sam-oyelaran.md");
  });

  it("finds a name two words long", () => {
    const { db, root } = indexed();

    const paths = recallNamedIn(db, "tell me about the Jarvis Project", { root }).evidence.map(
      (item) => item.path,
    );

    expect(paths).toContain("projects/jarvis-project.md");
  });

  it("THE GATE: a turn asking about a name carries what that name's note says", () => {
    const { db, root } = indexed();

    const prompt = promptWithRecall(
      "what do you know about alex",
      recallForPrompt(db, "what do you know about alex", { vaultRoot: root }),
    );

    expect(prompt).toContain("people/alex-kerr.md (current): Engineer on [[Jarvis Project]]");
    expect(prompt.endsWith("what do you know about alex")).toBe(true);
  });

  it("recalls nothing for a message that names no person or project, whatever else it matches", () => {
    const kernel = makeKernel();
    const root = vaultRoot();
    writeFileSync(
      join(root.path, "reference/claude-usage.md"),
      "# Claude usage\n\nThe five-hour allowance resets on a rolling window.\n",
    );
    indexVault(kernel, context, root, key());

    expect(
      recallNamedIn(kernel.db, "can you fix the claude usage reading", { root }).evidence,
    ).toEqual([]);
    expect(recallNamedIn(kernel.db, "open the runbook", { root }).evidence).toEqual([]);
  });

  it("still finds a person by one name part", () => {
    const kernel = makeKernel();
    const root = vaultRoot();
    writeFileSync(
      join(root.path, "people/kasha-huda-amer.md"),
      "# Kasha Huda Amer\n\nOld friend from university.\n",
    );
    indexVault(kernel, context, root, key());

    const paths = recallNamedIn(kernel.db, "what does huda think", { root }).evidence.map(
      (item) => item.path,
    );

    expect(paths).toContain("people/kasha-huda-amer.md");
  });

  it("no longer recalls a note because a word is one of its tags", () => {
    const kernel = makeKernel();
    const root = vaultRoot();
    writeFileSync(
      join(root.path, "people/mikaeel.md"),
      "---\ntags: [people, family, sibling]\n---\n\nMy younger brother.\n",
    );
    indexVault(kernel, context, root, key());

    expect(recallNamedIn(kernel.db, "tell me about my family", { root }).evidence).toEqual([]);
    expect(recallNamedIn(kernel.db, "any project news", { root }).evidence).toEqual([]);
  });

  it("carries no empty stub, and no note this thread was already given", () => {
    const kernel = makeKernel();
    const root = vaultRoot();
    const threadId = "0199a000-0000-7000-8000-0000000000e1";
    writeFileSync(
      join(root.path, "reference/codex.md"),
      "*Auto-created by the vault engine - mentioned across your notes. Backlinks show where.*\n",
    );
    indexVault(kernel, context, root, key());
    const ask = (text: string) =>
      recallForPrompt(kernel.db, text, { vaultRoot: root }, threadId).map((item) => item.path);

    expect(ask("ask codex about alex")).toContain("people/alex-kerr.md");
    expect(ask("ask codex about alex")).not.toContain("reference/codex.md");

    kernel.db
      .prepare(
        `INSERT INTO node_jobs (id, capability, status, idempotency_key, payload_version, payload_json, created_at, updated_at)
         VALUES ('j1', 'runtime.turn', 'succeeded', 'k1', 1, ?, '2026-09-06', '2026-09-06')`,
      )
      .run(
        JSON.stringify({
          threadId,
          prompt: promptWithRecall("ask codex about alex", [
            ...recallForPrompt(kernel.db, "ask codex about alex", { vaultRoot: root }, threadId),
          ]),
        }),
      );

    expect(ask("and what else about alex")).toEqual([]);
    expect(
      recallForPrompt(kernel.db, "and what else about alex", { vaultRoot: root }).length,
    ).toBeGreaterThan(0);
    // A slash command is Claude Code's, not a question for the Vault.
    expect(ask("/compact")).toEqual([]);
  });

  it("shows the memory brief once per thread, and never for a slash command or when there is none", () => {
    const kernel = makeKernel();
    const root = vaultRoot();
    const threadId = "0199a000-0000-7000-8000-0000000000e2";
    const ask = (text: string, thread?: string) =>
      briefForPrompt(kernel.db, text, { vaultRoot: root }, thread);

    // No brief file yet: nothing to inject, and no crash.
    expect(ask("hello", threadId)).toBeUndefined();

    applyBrief(
      { root, env: { NOCTIS_VAULT_ALLOW_WRITES: "true" }, now: START },
      "## Core\n- Builds Noctis.\n\n## Living\n- Memory work.\n",
    );
    const brief = ask("hello", threadId);
    expect(brief).toContain("- Builds Noctis.");
    expect(ask("/compact", threadId)).toBeUndefined();

    kernel.db
      .prepare(
        `INSERT INTO node_jobs (id, capability, status, idempotency_key, payload_version, payload_json, created_at, updated_at)
         VALUES ('jb', 'runtime.turn', 'succeeded', 'kb', 1, ?, '2026-09-06', '2026-09-06')`,
      )
      .run(JSON.stringify({ threadId, prompt: promptWithRecall("hello", [], brief) }));

    expect(ask("and again", threadId)).toBeUndefined();
    expect(ask("hello", "0199a000-0000-7000-8000-0000000000e3")).toContain("- Builds Noctis.");
  });

  it("finds nothing in small talk", () => {
    const { db, root } = indexed();

    expect(recallNamedIn(db, "hey how are you", { root })).toEqual({
      entityIds: [],
      evidence: [],
      freshness: "unknown",
    });
  });
});

describe("reading a note", () => {
  it("returns a note's text without its frontmatter", () => {
    const kernel = makeKernel();
    const root = vaultRoot();

    indexVault(kernel, context, root, key());

    const note = readNoteFor(kernel.db, root, entityKeyed(kernel.db, "alex-kerr"));

    expect(note?.path).toBe("people/alex-kerr.md");
    expect(note?.text).toContain("Engineer on [[Jarvis Project]]. Prefers async updates.");
    expect(note?.text).not.toContain("aliases:");
  });

  it("has nothing for a name nobody has written a note for", () => {
    const kernel = makeKernel();
    const root = vaultRoot();

    indexVault(kernel, context, root, key());

    expect(
      readNoteFor(kernel.db, root, entityKeyed(kernel.db, "future-retrospective")),
    ).toBeUndefined();
  });
});

function entityKeyed(db: NoctisDatabase, entityKey: string): string {
  const row = db.prepare("SELECT id FROM vault_entities WHERE key = ?").get(entityKey) as
    { id: string } | undefined;

  if (row === undefined) {
    throw new Error(`no entity ${entityKey}`);
  }

  return row.id;
}

describe("Vault writes", () => {
  it("THE GATE: are disabled by default", () => {
    const root = vaultRoot();

    expect(() =>
      writeNoteAtomically({ root, env: {} }, { path: "inbox/new.md", contents: "# New\n" }),
    ).toThrow(VaultWriteRefused);
  });

  it("refuses a path that escapes the root even when enabled", () => {
    const root = vaultRoot();
    const env = { NOCTIS_VAULT_ALLOW_WRITES: "true" };

    for (const path of ["../escape.md", "inbox/../../escape.md", "/etc/passwd", "C:\\escape.md"]) {
      expect(() => writeNoteAtomically({ root, env }, { path, contents: "x" }), path).toThrow();
    }
  });

  it("writes atomically when explicitly enabled", () => {
    const root = vaultRoot();
    const env = { NOCTIS_VAULT_ALLOW_WRITES: "true" };

    writeNoteAtomically({ root, env }, { path: "inbox/written.md", contents: "# Written\n" });

    expect(readNote(root.path, "inbox/written.md")).toBe("# Written\n");
  });

  it("refuses to overwrite a note that changed since it was read", () => {
    const root = vaultRoot();
    const env = { NOCTIS_VAULT_ALLOW_WRITES: "true" };

    expect(() =>
      writeNoteAtomically(
        { root, env },
        { path: "people/alex-kerr.md", contents: "# Replaced\n", expectedHash: "0".repeat(64) },
      ),
    ).toThrow(VaultConflict);
  });

  it("leaves no temporary file behind", () => {
    const root = vaultRoot();
    const env = { NOCTIS_VAULT_ALLOW_WRITES: "true" };

    writeNoteAtomically({ root, env }, { path: "inbox/clean.md", contents: "# Clean\n" });

    const strays = readdirSync(join(root.path, "inbox")).filter((name) => name.includes(".tmp"));

    expect(strays).toEqual([]);
  });
});

function readNote(root: string, path: string): string {
  return readFileSync(join(root, path), "utf8");
}

describe("sensitive notes", () => {
  function indexedWithSecret(): { kernel: Kernel; root: VaultRoot } {
    const kernel = makeKernel();
    const root = vaultRoot();
    writeFileSync(
      join(root.path, "people/secret-person.md"),
      "---\nsensitive: true\n---\n# Secret Person\n\nMet [[Hidden Contact]] about [[Jarvis Project]].\n",
    );
    expect(indexVault(kernel, context, root, key()).ok).toBe(true);
    return { kernel, root };
  }

  it("THE GATE: a sensitive note is hidden from the list, the sphere and recall while locked", () => {
    const { kernel, root } = indexedWithSecret();
    const db = kernel.db;
    const paths = (open: boolean) =>
      listVaultItems(db, { includeSensitive: open }).map((item) => item.path);
    const names = (open: boolean) =>
      (readGraph(db, 5000, open).nodes as Array<{ name: string }>).map((node) => node.name);
    const recalled = (query: string, open: boolean) =>
      recallFor(db, query, { root, includeSensitive: open });

    expect(paths(false)).not.toContain("people/secret-person.md");
    expect(paths(true)).toContain("people/secret-person.md");

    // The note, and a name only it mentions, are gone; what others link to stays.
    expect(names(false)).not.toContain("Secret Person");
    expect(names(false)).not.toContain("Hidden Contact");
    expect(names(false)).toContain("Jarvis Project");
    expect(names(true)).toEqual(expect.arrayContaining(["Secret Person", "Hidden Contact"]));

    expect(recalled("Jarvis Project", false).evidence.map((e) => e.path)).not.toContain(
      "people/secret-person.md",
    );
    expect(recalled("Jarvis Project", true).evidence.map((e) => e.path)).toContain(
      "people/secret-person.md",
    );
    expect(recalled("Hidden Contact", false).entityIds).toEqual([]);
    // Agents' recall passes no option, so it is always the locked view.
    expect(recallFor(db, "Hidden Contact", { root }).entityIds).toEqual([]);
    expect(recallNamedIn(db, "who is hidden contact", { root }).entityIds).toEqual([]);

    const secret = entityKeyed(db, "secret-person");
    expect(readNoteFor(db, root, secret)).toBeUndefined();
    expect(readNoteFor(db, root, secret, { includeSensitive: true })?.text).toContain(
      "Met [[Hidden Contact]]",
    );
  });

  it("a note indexed before sensitivity was read learns it on the next reindex", () => {
    const { kernel, root } = indexedWithSecret();
    kernel.db.prepare("UPDATE vault_items SET sensitive = 0").run();

    indexVault(kernel, context, root, key());

    expect(listVaultItems(kernel.db).map((item) => item.path)).not.toContain(
      "people/secret-person.md",
    );
  });
});
