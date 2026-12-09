ALTER TABLE dot_feed ADD COLUMN todo_id TEXT;
ALTER TABLE dot_subscriptions ADD COLUMN event_name TEXT NOT NULL DEFAULT 'noctis.update';
