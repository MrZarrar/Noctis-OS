ALTER TABLE identity_messages ADD COLUMN steer_job_id TEXT;
ALTER TABLE identity_messages ADD COLUMN steering TEXT
  CHECK (steering IN ('sending', 'delivered', 'unconfirmed'));
CREATE INDEX identity_messages_pending_steers
  ON identity_messages(steer_job_id) WHERE steering = 'sending';

ALTER TABLE node_jobs ADD COLUMN resume_after_job_id TEXT;
ALTER TABLE node_jobs ADD COLUMN resume_deadline TEXT;
CREATE INDEX node_jobs_resume_after ON node_jobs(resume_after_job_id)
  WHERE resume_after_job_id IS NOT NULL;
