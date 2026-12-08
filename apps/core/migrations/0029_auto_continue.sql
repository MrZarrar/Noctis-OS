-- apps/core/migrations/0029_auto_continue.sql
-- Auto continue: a thread the owner has switched it on for is sent "continue" when the
-- usage limit that stopped its turn resets.
--
-- `auto_continue` is the owner's switch and stays on until they turn it off.
-- `auto_continue_at` is set only while a limit is being waited out: when to send
-- "continue", and `auto_continue_window` the limit it is waiting for.
ALTER TABLE identity_threads ADD COLUMN auto_continue INTEGER NOT NULL DEFAULT 0;
ALTER TABLE identity_threads ADD COLUMN auto_continue_at TEXT;
ALTER TABLE identity_threads ADD COLUMN auto_continue_window TEXT;
