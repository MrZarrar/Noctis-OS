-- apps/core/migrations/0031_dot_feed.sql
-- What Dot is told about Noctis: one owner-facing feed, written from committed events.
-- `source_id` is the approval, turn or task run the item came from, so a replayed event adds nothing.
CREATE TABLE dot_feed (
  seq              INTEGER PRIMARY KEY AUTOINCREMENT,
  id               TEXT NOT NULL UNIQUE,
  kind             TEXT NOT NULL,
  source_id        TEXT NOT NULL,
  thread_id        TEXT,
  title            TEXT NOT NULL,
  body             TEXT NOT NULL,
  options_json     TEXT,
  started_by_dot   INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL,
  resolved_at      TEXT,
  UNIQUE (kind, source_id)
);

-- How far each connected app has read, so a call starts with what is new.
CREATE TABLE dot_feed_cursors (
  client_id  TEXT PRIMARY KEY,
  last_seq   INTEGER NOT NULL
);
