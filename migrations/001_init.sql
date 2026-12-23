-- Initial schema. Applied once by the migration runner in src/db.ts.
CREATE TABLE users (
  id            INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  skills        TEXT NOT NULL DEFAULT ''
);

CREATE TABLE companies (
  id       INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name     TEXT NOT NULL UNIQUE,
  industry TEXT NOT NULL,
  hq_city  TEXT NOT NULL
);

CREATE TABLE jobs (
  id         INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  title      TEXT NOT NULL,
  location   TEXT NOT NULL,
  remote     BOOLEAN NOT NULL,
  salary_min INTEGER NOT NULL,
  salary_max INTEGER NOT NULL,
  posted_at  DATE NOT NULL,
  CHECK (salary_min <= salary_max)
);

CREATE TABLE job_skills (
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  skill  TEXT NOT NULL,
  PRIMARY KEY (job_id, skill)
);

CREATE TABLE applications (
  id         INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_id     INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  status     TEXT NOT NULL CHECK (status IN ('APPLIED', 'INTERVIEW', 'OFFER', 'REJECTED')),
  notes      TEXT NOT NULL DEFAULT '',
  applied_at DATE NOT NULL,
  UNIQUE (user_id, job_id)
);

CREATE INDEX idx_jobs_company ON jobs (company_id);
CREATE INDEX idx_job_skills_skill ON job_skills (skill);
CREATE INDEX idx_apps_job ON applications (job_id);
