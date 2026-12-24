-- Two more public job feeds: Ashby and SmartRecruiters.
ALTER TABLE jobs DROP CONSTRAINT jobs_source_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_source_check CHECK (source IN ('greenhouse', 'lever', 'ashby', 'smartrecruiters', 'employer'));
ALTER TABLE companies DROP CONSTRAINT companies_source_check;
ALTER TABLE companies ADD CONSTRAINT companies_source_check CHECK (source IN ('greenhouse', 'lever', 'ashby', 'smartrecruiters', 'employer'));
