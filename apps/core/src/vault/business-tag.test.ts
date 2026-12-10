import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { parseNote, tagsOf } from "@noctis/domain";
import { describe, expect, it } from "vitest";

import { setBusinessTag, withTag } from "./business-tag.js";
import { listVaultItems } from "./indexer.js";
import { applyRevision, undoEdit } from "./promote.js";
import { searchSetup } from "./search-fixture.js";

const tag = "example-joinery";
const tags = (raw: string): string[] => tagsOf(parseNote(raw));

describe("withTag", () => {
  it("adds frontmatter to a note that has none", () => {
    const body = "# Example Joinery\n\nA workshop note.\n";
    expect(withTag(body, tag, true)).toBe(`---\ntags: [${tag}]\n---\n${body}`);
    expect(withTag(body, tag, false)).toBe(body);
  });

  it.each([
    ["[]", [tag]],
    ["[a, b]", ["a", "b", tag]],
  ])("appends to inline tags: %s", (value, expected) => {
    expect(tags(withTag(`---\ntags: ${value}\n---\n# Note\n`, tag, true))).toEqual(expected);
  });

  it("appends to a block list", () => {
    const raw = "---\ntags:\n  - a\ntitle: Example Joinery\n---\n# Note\n";
    expect(withTag(raw, tag, true)).toBe(raw.replace("  - a\n", `  - a\n  - ${tag}\n`));
  });

  it("is a no-op when the tag is present", () => {
    const raw = '---\ntags: [a, "Example Joinery"]\n---\n# Note\n';
    expect(withTag(raw, tag, true)).toBe(raw);
  });

  it("removes the tag and leaves other tags", () => {
    expect(tags(withTag(`---\ntags: [a, ${tag}, b]\n---\n`, tag, false))).toEqual(["a", "b"]);
    expect(withTag(`---\ntags:\n  - ${tag}\n---\n`, tag, false)).toBe("---\ntags: []\n---\n");
  });

  it("never changes the body", () => {
    const body = "\r\n# Example Joinery\r\n\r\n---\r\ntags: [keep]  \n\n";
    const raw = `\uFEFF---\r\ntitle: Example Joinery\r\n---\r\n${body}`;
    const added = withTag(raw, tag, true);
    expect(added).toBe(`\uFEFF---\r\ntitle: Example Joinery\r\ntags: [${tag}]\r\n---\r\n${body}`);
    expect(parseNote(withTag(added, tag, false)).body).toBe(body);
  });

  it("adds tags to an empty frontmatter block", () => {
    const body = "# Note\n\n---\n\ntags: [keep]\n";
    expect(withTag(`---\n---\n${body}`, tag, true)).toBe(`---\ntags: [${tag}]\n---\n${body}`);
  });
});

describe("setBusinessTag", () => {
  const path = "inbox/example-joinery.md";
  const contents = "# Example Joinery\n\nA workshop note.\n";
  const command = { idempotencyKey: "example-joinery", paths: [path], on: true, apply: false };

  function setup() {
    const { kernel, root } = searchSetup([{ path, contents }]);
    const file = join(root.path, path);
    const deps = { kernel, root, env: { NOCTIS_VAULT_ALLOW_WRITES: "true" } };
    return { deps, file, read: () => readFileSync(file, "utf8") };
  }

  it("proposes an inbox revision once and applies it only on approval", () => {
    const { deps, read } = setup();
    const [edit] = setBusinessTag(deps, tag, command);
    expect(edit).toMatchObject({ status: "pending", path });
    expect(read()).toBe(contents);
    expect(setBusinessTag(deps, tag, command)).toEqual([edit]);
    expect(applyRevision(deps, edit!.id).status).toBe("applied");
    expect(parseNote(read()).body).toBe(contents);
    expect(undoEdit(deps, edit!.id).status).toBe("undone");
    expect(read()).toBe(contents);
  });

  it("updates business membership immediately when applying and undoing an edit", () => {
    const { deps, read } = setup();
    const businessPaths = () => listVaultItems(deps.kernel.db, { onlyTag: tag }).map((n) => n.path);
    const [added] = setBusinessTag(deps, tag, { ...command, apply: true });
    expect(added).toMatchObject({ status: "applied" });
    expect(businessPaths()).toEqual([path]);
    const [removed] = setBusinessTag(deps, tag, {
      ...command,
      idempotencyKey: "example-joinery-remove",
      on: false,
      apply: true,
    });
    expect(removed).toMatchObject({ status: "applied" });
    expect(tags(read())).toEqual([]);
    expect(businessPaths()).toEqual([]);
    expect(undoEdit(deps, removed!.id).status).toBe("undone");
    expect(businessPaths()).toEqual([path]);
  });

  it("refuses edits when writes are off", () => {
    const { deps, read } = setup();
    expect(setBusinessTag({ ...deps, env: {} }, tag, { ...command, apply: true })).toMatchObject([
      { status: "refused", reason: "writes_disabled" },
    ]);
    expect(read()).toBe(contents);
  });

  it("refuses a pending edit when the frontmatter changed before approval", () => {
    const { deps, file, read } = setup();
    const [edit] = setBusinessTag(deps, tag, command);
    const changed = `---\ntags: [keep]\n---\n${contents}`;
    writeFileSync(file, changed);
    expect(applyRevision(deps, edit!.id).status).toBe("refused");
    expect(read()).toBe(changed);
  });
});
