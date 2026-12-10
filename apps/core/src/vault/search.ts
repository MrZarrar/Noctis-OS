import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { NoctisDatabase } from "../db/connection.js";
import type { VaultRoot } from "./root.js";
import { hashOf } from "./writes.js";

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
        { title: string } | undefined
    )?.title ?? item.path;
  const enrichment = db
    .prepare(
      `SELECT summary, phrasings_json FROM vault_enrichments WHERE path = ? AND content_hash = ?`,
    )
    .get(item.path, item.content_hash) as { summary: string; phrasings_json: string } | undefined;

  let phrasings = "";
  if (enrichment !== undefined) {
    try {
      const parsed: unknown = JSON.parse(enrichment.phrasings_json);
      phrasings = Array.isArray(parsed)
        ? parsed.filter((p): p is string => typeof p === "string").join("\n")
        : "";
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

export interface VaultHit {
  path: string;
  title: string;
  summary?: string;
  snippet: string;
  score: number;
}

export interface VaultNeighbour {
  name: string;
  path?: string;
  direction: "out" | "in";
  type: string;
  quote: string;
}

/** Words that would match nearly every note when terms are OR-joined. */
const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "what",
  "who",
  "how",
  "was",
  "are",
  "about",
  "that",
  "this",
  "have",
  "has",
  "you",
  "can",
  "does",
  "did",
]);

/** A note one edge from what the thread is about is worth more than its text alone says. */
const NEAR_BOOST = 1.5;

/**
 * Every term becomes a quoted prefix term, OR-joined. Quoting turns FTS syntax
 * (`-`, `:`, `AND`, `*`, a stray quote) into plain text, so no query can throw.
 */
function matchExpression(query: string): string | undefined {
  const terms = [
    ...new Set(
      query
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((term) => term.length >= 2 && !STOPWORDS.has(term)),
    ),
  ];

  return terms.length === 0 ? undefined : terms.map((term) => `"${term}"*`).join(" OR ");
}

function nearItemIds(db: NoctisDatabase, entityIds: readonly string[]): Set<string> {
  if (entityIds.length === 0) return new Set();
  const marks = entityIds.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT DISTINCT e.item_id AS item_id
         FROM vault_edges ed
         JOIN vault_entities e
           ON e.id = CASE WHEN ed.src_entity_id IN (${marks}) THEN ed.dst_entity_id ELSE ed.src_entity_id END
        WHERE (ed.src_entity_id IN (${marks}) OR ed.dst_entity_id IN (${marks}))
          AND e.item_id IS NOT NULL`,
    )
    .all(...entityIds, ...entityIds, ...entityIds) as Array<{ item_id: string }>;

  return new Set(rows.map((row) => row.item_id));
}

/** Whether a note's stored tags (`|a|b|`) hold this whole tag. */
export function hasTag(tags: string, tag: string): boolean {
  return tags.includes(`|${tag}|`);
}

/** SQL for "the note aliased `alias` carries the tag bound at this position", or always true. */
export function tagClause(alias: string, onlyTag: string | undefined): string {
  return onlyTag === undefined ? "1" : `instr(${alias}.tags, '|' || @onlyTag || '|') > 0`;
}

export function searchVault(
  db: NoctisDatabase,
  query: string,
  options: {
    limit?: number;
    nearEntityIds?: readonly string[];
    includeSensitive?: boolean;
    /** The business slice: only notes carrying this tag. */
    onlyTag?: string;
  } = {},
): VaultHit[] {
  const match = matchExpression(query);
  if (match === undefined) return [];

  const limit = options.limit ?? 8;
  const rows = db
    .prepare(
      `SELECT i.id AS id, i.path AS path, i.title AS title, f.summary AS summary,
              snippet(vault_fts, 2, '', '', '...', 24) AS snippet,
              -bm25(vault_fts, 0, 4, 1, 3, 3) AS score
         FROM vault_fts f
         JOIN vault_items i ON i.id = f.item_id
        WHERE vault_fts MATCH @match AND (@sensitive = 1 OR i.sensitive = 0)
          AND ${tagClause("i", options.onlyTag)}
        ORDER BY score DESC
        LIMIT @limit`,
    )
    .all({
      match,
      sensitive: options.includeSensitive === true ? 1 : 0,
      limit: Math.max(limit * 4, 30),
      ...(options.onlyTag === undefined ? {} : { onlyTag: options.onlyTag }),
    }) as Array<{
    id: string;
    path: string;
    title: string;
    summary: string;
    snippet: string;
    score: number;
  }>;

  const near = nearItemIds(db, options.nearEntityIds ?? []);

  return rows
    .map((row) => ({
      path: row.path,
      title: row.title,
      ...(row.summary === "" ? {} : { summary: row.summary }),
      snippet: row.snippet,
      score: near.has(row.id) ? row.score * NEAR_BOOST : row.score,
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

const QUOTE_MAX = 300;

/**
 * The sentence a link sits in: from the sentence start before the link to the
 * sentence end after it, within the line. Needs the file as indexed; a changed
 * note's spans point at the wrong bytes, so the caller falls back to the link.
 */
function sentenceAround(raw: string, start: number, end: number): string {
  const lineStart = raw.lastIndexOf("\n", start - 1) + 1;
  const nextBreak = raw.indexOf("\n", end);
  const line = raw.slice(lineStart, nextBreak === -1 ? raw.length : nextBreak);
  const s = start - lineStart;
  const e = end - lineStart;

  let from = 0;
  for (const boundary of line.slice(0, s).matchAll(/[.!?](?=\s)\s+/g)) {
    from = boundary.index + boundary[0].length;
  }
  const after = /[.!?](?=\s|$)/.exec(line.slice(e));
  const to = after === null ? line.length : e + after.index + 1;

  const sentence = line
    .slice(from, to)
    .replace(/^\s*[-*]\s+/, "")
    .trim();

  return sentence.length <= QUOTE_MAX ? sentence : `${sentence.slice(0, QUOTE_MAX - 3)}...`;
}

export function neighboursOf(
  db: NoctisDatabase,
  path: string,
  options: { limit?: number; includeSensitive?: boolean; root?: VaultRoot; onlyTag?: string } = {},
): VaultNeighbour[] {
  const includeSensitive = options.includeSensitive === true;
  const { onlyTag } = options;
  const self = db
    .prepare(
      `SELECT e.id AS entity_id, i.sensitive AS sensitive, i.tags AS tags
         FROM vault_items i JOIN vault_entities e ON e.item_id = i.id
        WHERE i.path = ?`,
    )
    .get(path) as { entity_id: string; sensitive: number; tags: string } | undefined;

  if (self === undefined || (self.sensitive === 1 && !includeSensitive)) return [];
  if (onlyTag !== undefined && !hasTag(self.tags, onlyTag)) return [];

  const rows = db
    .prepare(
      `SELECT ed.src_entity_id AS src, ed.type AS type,
              other.name AS name, oi.path AS path, oi.sensitive AS other_sensitive,
              oi.tags AS other_tags, si.tags AS source_tags,
              si.path AS source_path, si.content_hash AS source_hash, si.sensitive AS source_sensitive,
              m.span_start AS span_start, m.span_end AS span_end, m.quote AS quote
         FROM vault_edges ed
         JOIN vault_entities other
           ON other.id = CASE WHEN ed.src_entity_id = ?1 THEN ed.dst_entity_id ELSE ed.src_entity_id END
         LEFT JOIN vault_items oi ON oi.id = other.item_id
         JOIN vault_items si ON si.id = ed.source_item_id
         LEFT JOIN vault_mentions m ON m.edge_id = ed.id
        WHERE (ed.src_entity_id = ?1 OR ed.dst_entity_id = ?1)
          AND other.id <> ?1
        GROUP BY ed.id
        ORDER BY other.name, ed.src_entity_id <> ?1`,
    )
    .all(self.entity_id) as Array<{
    src: string;
    type: string;
    name: string;
    path: string | null;
    other_sensitive: number | null;
    other_tags: string | null;
    source_tags: string;
    source_path: string;
    source_hash: string;
    source_sensitive: number;
    span_start: number | null;
    span_end: number | null;
    quote: string | null;
  }>;

  const files = new Map<string, string | undefined>();
  const current = (sourcePath: string, hash: string): string | undefined => {
    if (options.root === undefined) return undefined;
    if (!files.has(sourcePath)) {
      try {
        const bytes = readFileSync(join(options.root.path, sourcePath));
        // Spans are only trusted for the file the index saw.
        files.set(sourcePath, hashOf(bytes) === hash ? bytes.toString("utf8") : undefined);
      } catch {
        files.set(sourcePath, undefined);
      }
    }
    return files.get(sourcePath);
  };

  const out: VaultNeighbour[] = [];
  for (const row of rows) {
    if (!includeSensitive && (row.other_sensitive === 1 || row.source_sensitive === 1)) continue;
    // In the business slice a neighbour is shown only when it is a business note itself,
    // reached through a business note: a bare name could be a personal one.
    if (
      onlyTag !== undefined &&
      (!hasTag(row.other_tags ?? "", onlyTag) || !hasTag(row.source_tags, onlyTag))
    )
      continue;

    const raw = current(row.source_path, row.source_hash);
    const quote =
      raw !== undefined && row.span_start !== null && row.span_end !== null
        ? sentenceAround(raw, row.span_start, row.span_end)
        : (row.quote ?? "");

    out.push({
      name: row.name,
      ...(row.path === null ? {} : { path: row.path }),
      direction: row.src === self.entity_id ? "out" : "in",
      type: row.type,
      quote,
    });
    if (out.length >= (options.limit ?? 20)) break;
  }

  return out;
}
