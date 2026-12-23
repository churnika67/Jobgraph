-- Public H-1B Labor Condition Application data from the US Department of Labor, one row per employer
-- (built by scripts/h1b/build.py, loaded by src/h1b.ts). Companies point at their employer names.
CREATE TABLE h1b_employers (
  key         TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  fiscal_year INT NOT NULL,
  filings     INT NOT NULL,
  entry       INT NOT NULL,
  titles      JSONB NOT NULL,
  families    JSONB NOT NULL
);
ALTER TABLE companies ADD COLUMN h1b_keys TEXT[];
