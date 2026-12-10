-- A business role on a conversation: set, the thread is the business's and runs that role's skill.
ALTER TABLE identity_threads ADD COLUMN role_id TEXT;
