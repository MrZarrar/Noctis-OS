-- apps/core/migrations/0030_vault_source.sql
-- A note's frontmatter `source:`, so the Vault page can mark notes Dot saved.
-- Derived like `tags`: a reindex sets it, and until then a note has no source.
ALTER TABLE vault_items ADD COLUMN source TEXT NOT NULL DEFAULT '';
