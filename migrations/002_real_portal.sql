-- Turns the demo tracker into a two-sided job portal: real imported jobs, employer accounts,
-- resumes, saved jobs, notifications and import runs. Earlier rows were generated demo data only.
TRUNCATE applications, job_skills, jobs, companies, users RESTART IDENTITY CASCADE;

ALTER TABLE companies
  ADD COLUMN slug TEXT UNIQUE,
  ADD COLUMN source TEXT NOT NULL DEFAULT 'employer' CHECK (source IN ('greenhouse', 'lever', 'employer')),
  ADD COLUMN board_token TEXT,
  ADD COLUMN website TEXT,
  ADD COLUMN about TEXT NOT NULL DEFAULT '',
  ALTER COLUMN industry SET DEFAULT '',
  ALTER COLUMN hq_city SET DEFAULT '';

ALTER TABLE users
  ADD COLUMN role TEXT NOT NULL DEFAULT 'CANDIDATE' CHECK (role IN ('CANDIDATE', 'EMPLOYER')),
  ADD COLUMN company_id INTEGER REFERENCES companies(id),
  ADD COLUMN headline TEXT NOT NULL DEFAULT '',
  ADD COLUMN location TEXT NOT NULL DEFAULT '',
  ADD COLUMN resume_text TEXT,
  ADD COLUMN resume_file BYTEA,
  ADD COLUMN resume_filename TEXT,
  ADD COLUMN resume_updated_at TIMESTAMPTZ,
  ADD COLUMN created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD CONSTRAINT employer_has_company CHECK (role <> 'EMPLOYER' OR company_id IS NOT NULL);

ALTER TABLE jobs
  ALTER COLUMN salary_min DROP NOT NULL,
  ALTER COLUMN salary_max DROP NOT NULL,
  ADD COLUMN source TEXT NOT NULL DEFAULT 'employer' CHECK (source IN ('greenhouse', 'lever', 'employer')),
  ADD COLUMN external_id TEXT,
  ADD COLUMN apply_url TEXT,
  ADD COLUMN department TEXT NOT NULL DEFAULT '',
  -- Copied from companies so full-text search can match the company name too.
  ADD COLUMN company_name TEXT NOT NULL DEFAULT '',
  ADD COLUMN level TEXT NOT NULL DEFAULT 'MID' CHECK (level IN ('INTERN', 'ENTRY', 'MID', 'SENIOR', 'MANAGER')),
  ADD COLUMN employment_type TEXT NOT NULL DEFAULT 'Full-time',
  ADD COLUMN description_html TEXT NOT NULL DEFAULT '',
  ADD COLUMN description_text TEXT NOT NULL DEFAULT '',
  ADD COLUMN status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  ADD COLUMN posted_by INTEGER REFERENCES users(id),
  ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN last_seen_at TIMESTAMPTZ,
  ADD CONSTRAINT jobs_board_external_id UNIQUE (company_id, source, external_id);

-- Full-text search: title and company matter most, then team, then the description.
ALTER TABLE jobs ADD COLUMN search tsvector GENERATED ALWAYS AS (
  setweight(to_tsvector('english', title), 'A') ||
  setweight(to_tsvector('simple', company_name), 'A') ||
  setweight(to_tsvector('english', department), 'B') ||
  setweight(to_tsvector('english', left(description_text, 20000)), 'C')
) STORED;

CREATE INDEX idx_jobs_search ON jobs USING GIN (search);
CREATE INDEX idx_jobs_open_posted ON jobs (status, posted_at DESC, id DESC);
CREATE INDEX idx_jobs_level ON jobs (level) WHERE status = 'OPEN';

ALTER TABLE applications
  ADD COLUMN kind TEXT NOT NULL DEFAULT 'EASY_APPLY' CHECK (kind IN ('EASY_APPLY', 'TRACKED')),
  ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX idx_apps_user ON applications (user_id, applied_at DESC);

CREATE TABLE saved_jobs (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_id     INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, job_id)
);

CREATE TABLE notifications (
  id             INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL,
  message        TEXT NOT NULL,
  job_id         INTEGER REFERENCES jobs(id) ON DELETE CASCADE,
  application_id INTEGER REFERENCES applications(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at        TIMESTAMPTZ
);
CREATE INDEX idx_notifications_user ON notifications (user_id, created_at DESC);

CREATE TABLE import_runs (
  id          INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  boards      INTEGER NOT NULL DEFAULT 0,
  seen        INTEGER NOT NULL DEFAULT 0,
  inserted    INTEGER NOT NULL DEFAULT 0,
  updated     INTEGER NOT NULL DEFAULT 0,
  closed      INTEGER NOT NULL DEFAULT 0,
  errors      TEXT NOT NULL DEFAULT ''
);
