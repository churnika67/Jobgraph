-- Legal employer names in the H-1B data for a company found by search ("ROBINHOOD MARKETS" for Robinhood),
-- so the daily refresh keeps its sponsorship history.
ALTER TABLE discovered_boards ADD COLUMN h1b TEXT[];

-- Adzuna's licensed job listings, for big employers with no public feed of their own.
ALTER TABLE jobs DROP CONSTRAINT jobs_source_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_source_check CHECK (source IN ('greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workday', 'amazon', 'adzuna', 'employer'));
ALTER TABLE companies DROP CONSTRAINT companies_source_check;
ALTER TABLE companies ADD CONSTRAINT companies_source_check CHECK (source IN ('greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workday', 'amazon', 'adzuna', 'employer'));
