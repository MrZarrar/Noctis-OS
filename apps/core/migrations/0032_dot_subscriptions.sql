-- apps/core/migrations/0032_dot_subscriptions.sql
-- MCP Events subscriptions ChatGPT made on the Dot server: where to POST a feed item, the
-- secret that signs it, and which kinds it asked for. The id is a digest of the client, the
-- event, its arguments and the webhook, so a repeat subscribe updates the same row.
-- Disconnect Dot deletes every row.
CREATE TABLE dot_subscriptions (
  id           TEXT PRIMARY KEY,
  client_id    TEXT NOT NULL,
  url          TEXT NOT NULL,
  secret       TEXT NOT NULL,
  kinds_json   TEXT NOT NULL,
  verified_at  TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX idx_dot_subscriptions_client ON dot_subscriptions (client_id);
