import type { ParsedNote } from "@noctis/domain";

/** The frontmatter `source:` of a note ("dot", "noctis-vesper"), or "" when it has none. */
export function sourceOf(note: ParsedNote): string {
  const match = /^source:[ \t]*["']?([^"'\r\n]*?)["']?[ \t]*$/m.exec(note.frontmatter?.raw ?? "");

  return match?.[1] ?? "";
}
