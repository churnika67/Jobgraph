-- Ghost-job signals: how often a job came back after closing, and a lookup for reposts of the same role.
ALTER TABLE jobs ADD COLUMN reopened INT NOT NULL DEFAULT 0,
  ADD COLUMN first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX idx_jobs_repost ON jobs (company_id, lower(title), location) WHERE status = 'CLOSED';
