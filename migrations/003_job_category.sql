-- A broad job family for filtering (Engineering, Data & AI, Product, Design, ...), set by the importer.
ALTER TABLE jobs ADD COLUMN category TEXT NOT NULL DEFAULT 'OTHER'
  CHECK (category IN ('ENGINEERING', 'DATA_AI', 'PRODUCT', 'DESIGN', 'SALES_MARKETING', 'OPERATIONS', 'OTHER'));
CREATE INDEX idx_jobs_category ON jobs (category) WHERE status = 'OPEN';
