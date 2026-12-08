-- apps/core/migrations/0027_mcp_tokens.sql
-- Noctis's MCP endpoint: bearer tokens for its two scopes. Secrets are stored as
-- SHA-256 digests only.

CREATE TABLE mcp_tokens (
  id          TEXT PRIMARY KEY,
  token_hash  TEXT NOT NULL UNIQUE,
  scope       TEXT NOT NULL CHECK (scope IN ('agent', 'dot')),
  -- The thread for an agent token, the OAuth client for a dot token.
  subject     TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  revoked_at  TEXT
);

CREATE INDEX mcp_tokens_subject ON mcp_tokens (scope, subject);
