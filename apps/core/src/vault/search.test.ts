import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { TestVaultFile } from "@noctis/test-kit";
import { describe, expect, it } from "vitest";

import type { NoctisDatabase } from "../db/connection.js";
import { listVaultItems } from "./indexer.js";
import { hasTag, neighboursOf, refreshSearchRow, searchVault } from "./search.js";
import { searchSetup } from "./search-fixture.js";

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
    const item = db
      .prepare(`SELECT id, path, content_hash FROM vault_items WHERE id = ?`)
      .get(id) as {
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

const entityId = (db: NoctisDatabase, path: string): string =>
  (
    db
      .prepare(
        `SELECT e.id FROM vault_entities e JOIN vault_items i ON i.id = e.item_id WHERE i.path = ?`,
      )
      .get(path) as { id: string }
  ).id;

function enrich(db: NoctisDatabase, path: string, summary: string, phrasings: string[]): void {
  const item = db
    .prepare(`SELECT id, path, content_hash FROM vault_items WHERE path = ?`)
    .get(path) as { id: string; path: string; content_hash: string };
  const body = (
    db.prepare(`SELECT body FROM vault_fts WHERE item_id = ?`).get(item.id) as { body: string }
  ).body;
  db.prepare(
    `INSERT INTO vault_enrichments (path, content_hash, summary, phrasings_json, created_at) VALUES (?, ?, ?, ?, ?)`,
  ).run(path, item.content_hash, summary, JSON.stringify(phrasings), "2026-12-08");
  refreshSearchRow(db, item, body);
}

describe("searchVault", () => {
  it("finds a note by a word in its body", () => {
    const { kernel } = searchSetup([NOTE]);
    const hits = searchVault(kernel.db, "allowances");
    expect(hits.map((hit) => hit.path)).toEqual([NOTE.path]);
    expect(hits[0]).toMatchObject({ title: "Claude usage" });
    expect(hits[0]?.snippet).toContain("allowance");
  });

  it("finds a note by an enrichment phrasing", () => {
    const { kernel } = searchSetup([NOTE]);
    expect(searchVault(kernel.db, "rate limit")).toEqual([]);
    enrich(kernel.db, NOTE.path, "How the usage window resets.", ["rate limit", "quota"]);
    const hits = searchVault(kernel.db, "rate limit");
    expect(hits.map((hit) => hit.path)).toEqual([NOTE.path]);
    expect(hits[0]?.summary).toBe("How the usage window resets.");
  });

  it("escapes FTS syntax", () => {
    const { kernel } = searchSetup([NOTE]);
    for (const query of ['claude "usage" -limit*', "AND OR NOT", "a:b (c", '"', "*", ""]) {
      expect(() => searchVault(kernel.db, query)).not.toThrow();
    }
    expect(searchVault(kernel.db, 'claude "usage" -limit*').map((hit) => hit.path)).toEqual([
      NOTE.path,
    ]);
  });

  it("hides sensitive notes unless asked", () => {
    const { kernel } = searchSetup([
      NOTE,
      {
        path: "reference/private.md",
        contents: "---\nsensitive: true\n---\n# Private\n\nsecret zebra\n",
      },
    ]);
    expect(searchVault(kernel.db, "zebra")).toEqual([]);
    expect(
      searchVault(kernel.db, "zebra", { includeSensitive: true }).map((hit) => hit.path),
    ).toEqual(["reference/private.md"]);
  });

  it("ranks notes linked to nearEntityIds higher", () => {
    const { kernel } = searchSetup([
      { path: "reference/aaa-plain.md", contents: "# Plain\n\nTravel budget spreadsheet.\n" },
      { path: "reference/zzz-linked.md", contents: "# Linked\n\nTravel budget spreadsheet.\n" },
      { path: "projects/trip.md", contents: "# Trip\n\nSee [[zzz-linked]] for money.\n" },
    ]);
    const plain = searchVault(kernel.db, "budget").map((hit) => hit.path);
    expect(plain[0]).toBe("reference/aaa-plain.md");

    const near = searchVault(kernel.db, "budget", {
      nearEntityIds: [entityId(kernel.db, "projects/trip.md")],
    }).map((hit) => hit.path);
    expect(near[0]).toBe("reference/zzz-linked.md");
  });
});

describe("neighboursOf", () => {
  const files: TestVaultFile[] = [
    {
      path: "people/alex.md",
      contents: "# Alex\n\nAlex works with [[Acme Travel]] every week.\n\nNothing else.\n",
    },
    {
      path: "reference/acme-travel.md",
      contents: "# Acme Travel\n\nFounded in Lisbon. [[Alex]] is the contact there.\n",
    },
    {
      path: "projects/secret.md",
      contents: "---\nsensitive: true\n---\n# Secret\n\nAbout [[Alex]] privately.\n",
    },
  ];

  it("lists links both ways with the linking sentence", () => {
    const { kernel, root } = searchSetup(files);
    const found = neighboursOf(kernel.db, "people/alex.md", { root });
    expect(found).toContainEqual(
      expect.objectContaining({
        name: "Acme Travel",
        path: "reference/acme-travel.md",
        direction: "out",
        type: "link",
        quote: "Alex works with [[Acme Travel]] every week.",
      }),
    );
    expect(found).toContainEqual(
      expect.objectContaining({
        name: "Acme Travel",
        direction: "in",
        quote: "[[Alex]] is the contact there.",
      }),
    );
  });

  it("leaves out sensitive neighbours and sensitive notes", () => {
    const { kernel, root } = searchSetup(files);
    const found = neighboursOf(kernel.db, "people/alex.md", { root });
    expect(found.some((n) => n.name === "Secret")).toBe(false);
    expect(neighboursOf(kernel.db, "projects/secret.md", { root })).toEqual([]);
    expect(
      neighboursOf(kernel.db, "projects/secret.md", { root, includeSensitive: true }).length,
    ).toBeGreaterThan(0);
  });

  it("returns nothing for a path that is not indexed", () => {
    const { kernel } = searchSetup(files);
    expect(neighboursOf(kernel.db, "nope.md")).toEqual([]);
  });
});

describe("the business slice", () => {
  const TAGGED: TestVaultFile = {
    path: "inbox/joinery-prices.md",
    contents:
      "---\ntags: [example-joinery]\n---\n# Joinery prices\n\nOak doors cost more. See [[Kitchen fitting]] and [[Family plans]].\n",
  };
  const KITCHEN: TestVaultFile = {
    path: "inbox/kitchen-fitting.md",
    contents: "---\ntags:\n  - example-joinery\n---\n# Kitchen fitting\n\nOak worktops.\n",
  };
  const PERSONAL: TestVaultFile = {
    path: "inbox/family-plans.md",
    contents: "---\ntags: [family]\n---\n# Family plans\n\nOak tree in the garden.\n",
  };
  const NEAR_MISS: TestVaultFile = {
    path: "inbox/old.md",
    contents: "---\ntags: [example-joinery-old]\n---\n# Old\n\nOak offcuts.\n",
  };

  it("hasTag matches whole tags only", () => {
    expect(hasTag("|example-joinery|family|", "example-joinery")).toBe(true);
    expect(hasTag("|example-joinery-old|", "example-joinery")).toBe(false);
    expect(hasTag("", "example-joinery")).toBe(false);
  });

  it("searchVault with onlyTag returns tagged notes only", () => {
    const { kernel } = searchSetup([TAGGED, KITCHEN, PERSONAL, NEAR_MISS]);
    const paths = searchVault(kernel.db, "oak", { onlyTag: "example-joinery" }).map((h) => h.path);
    expect(paths.sort()).toEqual([TAGGED.path, KITCHEN.path]);
    expect(searchVault(kernel.db, "oak").length).toBe(4);
  });

  it("neighboursOf with onlyTag drops untagged neighbours", () => {
    const { kernel, root } = searchSetup([TAGGED, KITCHEN, PERSONAL]);
    const names = neighboursOf(kernel.db, TAGGED.path, { root, onlyTag: "example-joinery" }).map(
      (n) => n.name,
    );
    expect(names).toEqual(["Kitchen fitting"]);
    expect(neighboursOf(kernel.db, PERSONAL.path, { root, onlyTag: "example-joinery" })).toEqual(
      [],
    );
  });

  it("listVaultItems with onlyTag still hides sensitive notes", () => {
    const SECRET: TestVaultFile = {
      path: "inbox/secret.md",
      contents: "---\ntags: [example-joinery]\nsensitive: true\n---\n# Secret\n\nOak.\n",
    };
    const { kernel } = searchSetup([TAGGED, PERSONAL, SECRET]);
    expect(listVaultItems(kernel.db, { onlyTag: "example-joinery" }).map((i) => i.path)).toEqual([
      TAGGED.path,
    ]);
  });
});
