-- Company job boards found on demand, when someone searches a company JobGraph didn't import yet.
-- Daily imports refresh them with the built-in list. Two more feeds: Workday and amazon.jobs.
ALTER TABLE jobs DROP CONSTRAINT jobs_source_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_source_check CHECK (source IN ('greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workday', 'amazon', 'employer'));
ALTER TABLE companies DROP CONSTRAINT companies_source_check;
ALTER TABLE companies ADD CONSTRAINT companies_source_check CHECK (source IN ('greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workday', 'amazon', 'employer'));

CREATE TABLE discovered_boards (
  token TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  name TEXT NOT NULL,
  website TEXT NOT NULL DEFAULT '',
  found_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Every name looked up, found or not, so the same miss isn't probed again for a day.
CREATE TABLE company_lookups (
  phrase TEXT PRIMARY KEY,
  token TEXT,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
