-- apps/core/migrations/0028_mcp_oauth.sql
-- The OAuth state that lets ChatGPT's Dot connect. Secrets are stored as SHA-256 digests only.

-- Clients ChatGPT registered itself. Public clients only: no secret is kept.
CREATE TABLE mcp_oauth_clients (
  client_id   TEXT PRIMARY KEY,
  info_json   TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

-- What an authorize request asked for, waiting for the owner's Approve. The id is
-- unguessable and tied to the owner's session, which is what stops a forged approval.
CREATE TABLE mcp_oauth_requests (
  id              TEXT PRIMARY KEY,
  session_id      TEXT NOT NULL,
  client_id       TEXT NOT NULL,
  redirect_uri    TEXT NOT NULL,
  code_challenge  TEXT NOT NULL,
  state           TEXT,
  resource        TEXT,
  expires_at      TEXT NOT NULL
);

-- One use, ten minutes.
CREATE TABLE mcp_oauth_codes (
  code_hash       TEXT PRIMARY KEY,
  client_id       TEXT NOT NULL,
  redirect_uri    TEXT NOT NULL,
  code_challenge  TEXT NOT NULL,
  expires_at      TEXT NOT NULL,
  used_at         TEXT
);

-- Rotated on every use: a refresh token is exchanged once.
CREATE TABLE mcp_oauth_refresh (
  token_hash  TEXT PRIMARY KEY,
  client_id   TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  used_at     TEXT,
  revoked_at  TEXT
);

-- Threads Dot started, so Dot may answer approvals from those and no others.
CREATE TABLE mcp_dot_threads (
  thread_id   TEXT PRIMARY KEY,
  client_id   TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
