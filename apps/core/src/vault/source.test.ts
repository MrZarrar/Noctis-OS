import { expect, it } from "vitest";

import { readGraph } from "../api/http.js";
import { readNoteFor } from "./recall.js";
import { searchSetup } from "./search-fixture.js";

const note = (title: string, source: string): string =>
  `---\ntitle: "${title}"\ntags: []\nsource: ${source}\n---\n\n# ${title}\n\nA kettle.\n`;

it("carries a note's frontmatter source to the graph and the note view", () => {
  const t = searchSetup([
    { path: "inbox/2026-12-09-dot.md", contents: note("Gift", "dot") },
    { path: "inbox/2026-12-09-other.md", contents: note("Mug", '"noctis-vesper"') },
    { path: "reference/plain.md", contents: "# Plain\n\nNo frontmatter.\n" },
  ]);
  const nodes = readGraph(t.kernel.db, 100).nodes as Array<{
    id: string;
    path: string | null;
    source: string;
  }>;
  const at = (path: string) => nodes.find((n) => n.path === path);

  expect(at("inbox/2026-12-09-dot.md")?.source).toBe("dot");
  expect(at("inbox/2026-12-09-other.md")?.source).toBe("noctis-vesper");
  expect(at("reference/plain.md")?.source).toBe("");

  const id = at("inbox/2026-12-09-dot.md")?.id ?? "";
  expect(readNoteFor(t.kernel.db, t.root, id)).toMatchObject({ source: "dot" });
});
