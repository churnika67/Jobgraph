-- Knockout rules read from each posting (see src/eligibility), and the profile facts they are checked against.
ALTER TABLE jobs ADD COLUMN requirements JSONB;

ALTER TABLE users
  ADD COLUMN work_authorization TEXT CHECK (work_authorization IN ('US_CITIZEN', 'PERMANENT_RESIDENT', 'AUTHORIZED', 'STUDENT_VISA', 'NEEDS_SPONSORSHIP')),
  ADD COLUMN graduation TEXT CHECK (graduation ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  ADD COLUMN years_experience SMALLINT CHECK (years_experience BETWEEN 0 AND 60),
  ADD COLUMN has_clearance BOOLEAN NOT NULL DEFAULT false;

-- Give the demo job seeker a profile, so the demo shows verdicts straight away.
UPDATE users SET work_authorization = 'STUDENT_VISA', graduation = '2027-05', years_experience = 1
WHERE email = 'candidate@example.com' AND work_authorization IS NULL;
