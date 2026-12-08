import type { NoctisDatabase } from "../db/connection.js";

export interface SearchableItem {
  id: string;
  path: string;
  content_hash: string;
}

/**
 * Replaces a note's full-text row. Enrichment is joined only when it was written
 * for the note's current hash, so a note edited after enrichment stops matching
 * on stale phrasings.
 */
export function refreshSearchRow(db: NoctisDatabase, item: SearchableItem, body: string): void {
  const title =
    (
      db.prepare(`SELECT title FROM vault_items WHERE id = ?`).get(item.id) as
        | { title: string }
        | undefined
    )?.title ?? item.path;
  const enrichment = db
    .prepare(
      `SELECT summary, phrasings_json FROM vault_enrichments WHERE path = ? AND content_hash = ?`,
    )
    .get(item.path, item.content_hash) as
    | { summary: string; phrasings_json: string }
    | undefined;

  let phrasings = "";
  if (enrichment !== undefined) {
    try {
      const parsed: unknown = JSON.parse(enrichment.phrasings_json);
      phrasings = Array.isArray(parsed) ? parsed.filter((p) => typeof p === "string").join("\n") : "";
    } catch {
      phrasings = "";
    }
  }

  db.prepare(`DELETE FROM vault_fts WHERE item_id = ?`).run(item.id);
  db.prepare(
    `INSERT INTO vault_fts (item_id, title, body, summary, phrasings) VALUES (?, ?, ?, ?, ?)`,
  ).run(item.id, title, body, enrichment?.summary ?? "", phrasings);
}

export function removeSearchRow(db: NoctisDatabase, itemId: string): void {
  db.prepare(`DELETE FROM vault_fts WHERE item_id = ?`).run(itemId);
}
