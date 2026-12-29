-- Searches a job seeker saved. After each import, jobs first seen since the last check that match
-- the search (and, when asked, the person's eligibility) become one notification.
CREATE TABLE saved_searches (
  id              INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  query           TEXT NOT NULL,
  eligible_only   BOOLEAN NOT NULL DEFAULT false,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX idx_saved_searches_unique ON saved_searches (user_id, lower(query), eligible_only);
CREATE INDEX idx_jobs_first_seen ON jobs (first_seen_at DESC);
