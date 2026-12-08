-- apps/core/migrations/0026_vault_search.sql
-- Full-text search over the Vault, and the model-written enrichment that lets a
-- note be found by words it does not contain. Both are derived and disposable:
-- the Markdown stays the authority, and owner notes are never edited to hold
-- enrichment.

-- One row per (note path, content hash). A note that changes gets a new hash, so
-- its old enrichment is ignored by search until a new one is written.
CREATE TABLE vault_enrichments (
  path          TEXT NOT NULL,
  content_hash  TEXT NOT NULL,
  summary       TEXT NOT NULL,
  phrasings_json TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  PRIMARY KEY (path, content_hash)
);

-- One row per indexed note. Virtual tables take no foreign keys, so the indexer
-- deletes a note's row when the note goes.
CREATE VIRTUAL TABLE vault_fts USING fts5(
  item_id UNINDEXED,
  title,
  body,
  summary,
  phrasings,
  tokenize = 'porter unicode61'
);
