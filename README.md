# JobGraph

A job portal with real jobs and two kinds of accounts. Job seekers search thousands of open roles pulled from company career boards, upload a resume, apply, and track every application. Employers post jobs, review applicants and their resumes, and move them through the hiring pipeline. Both sides get live notifications.

**Live:** [jobgraph-eight.vercel.app](https://jobgraph-eight.vercel.app). Try it with the demo accounts on the sign-in page (job seeker `candidate@example.com`, employer `employer@example.com`, password `demo-password`), or create your own. The free API server sleeps when idle, so the first request can take about a minute.

![Search across real jobs](docs/search.png)

## What it does

**For job seekers**
- Search about 8,600 open jobs from 38 companies (Stripe, Airbnb, Databricks, Figma, Coinbase, Palantir and more) in plain English, such as `new grad data engineer in New York` or `remote ml engineer over 150k`. The results say how the query was understood.
- Filter by experience level, job family, date posted, salary, remote, location and Easy Apply. Filters live in the URL, so searches can be shared.
- Upload a resume (PDF or text). Skills are read from it, and every job shows a skill match and the skills that are missing.
- **Easy Apply** to jobs posted on JobGraph with the profile and resume. For jobs imported from company sites, apply there and track the application here.
- Save jobs, and follow applications on a board (Applied, Interview, Offer, Rejected).
- Get a live notification when an employer moves an application.

**For employers**
- Post jobs (plain text, `-` lines become bullets) and close them.
- See each job's applicants grouped by stage, with their note, skills, resume text and the original resume file.
- Move applicants to Interview, Offer or Rejected. The candidate is notified at once.
- Get a live notification when someone applies.

![Employer reviewing an applicant](docs/applicants.png)

![The job seeker sees the employer's move live](docs/live-update.png)

## How it works

| Part | Built with |
|---|---|
| API | TypeScript, Node.js 22, GraphQL Yoga (queries, mutations, file uploads, subscriptions over Server-Sent Events), DataLoader, Zod, JWT + scrypt |
| Database | PostgreSQL (Neon in production), versioned SQL migrations, full-text search with a weighted `tsvector` and a GIN index |
| Job import | Greenhouse and Lever public job board APIs, HTML sanitizing, level, job family, salary and skill extraction |
| Web app | React 19, TypeScript, Vite, React Router, a small hand-written GraphQL client (fetch, multipart upload, SSE with reconnect) |
| Tests | Vitest integration tests on PGlite (in-process PostgreSQL) and on PostgreSQL 16, Testing Library component tests, Playwright end-to-end test |
| Hosting | Render (API, Docker), Vercel (web), Neon (database), GitHub Actions (CI and a daily refresh), all on free tiers |

### Real jobs
`src/ingest/` pulls every board in `src/ingest/sources.ts`, cleans the HTML, and works out level (`levelFromTitle`), job family, remote, salary (from pay ranges or the text) and skills. It upserts on `(company, source, external_id)` and only writes rows that changed, so a refresh of 8,600 jobs is cheap; jobs that disappear from a board are closed. One failing board never stops the others. The server imports on start when the last run is over 20 hours old, then checks hourly; a GitHub Actions job wakes the free server daily. Run it by hand with `npm run import`.

### Search
`searchJobs(query: "...")` turns the sentence into a typed filter with a free rules parser (titles, levels like "new grad" or "intern", cities and states, remote, salary, skills), and the words left over become full-text keywords. Ranking uses `ts_rank_cd` over a weighted document (title and company first, then team, then description). Most recent sort uses keyset cursors, so pages never skip or repeat rows.

### Accounts and permissions
- Two roles. Employers belong to a company and can't claim the name of an imported company.
- Only the company's employers can see a job's applicants or move Easy Apply applications. Candidates move only their own tracked applications. Status moves are conditional updates, so two racing moves can't both win, and `UNIQUE (user_id, job_id)` stops double applies.
- Resume files are served only to their owner or to an employer the candidate applied to.
- Sign-in and sign-up are rate limited per email, writes per user. Query depth and an estimated query cost are capped before any SQL runs. Unknown errors are masked so SQL never leaks.

### Performance
A nested query for 50 jobs with company, skills and applicant counts runs **5 SQL queries instead of 152** with DataLoader. On PostgreSQL 16, median latency drops from 10.4 ms to 3.1 ms (70% lower) over 200 requests (`npm run bench`). A test fails if the query count regresses.

## Run it

```bash
npm install
npm run dev            # API on http://localhost:4000/graphql, in-process PostgreSQL, demo accounts seeded
npm run import         # pull real jobs into the database (needs internet)
cd web && npm install && npm run dev   # web app on http://localhost:5173

npm test               # 52 API tests (no database install needed)
TEST_DATABASE_URL=postgres://postgres@localhost/postgres npm test   # same tests on a real server
cd web && npm test     # component tests
cd web && npm run e2e  # browser test against a running API and web app
```

Set `DATABASE_URL` to use PostgreSQL. `SEED=0` skips the demo accounts and `IMPORT=0` skips the job import. In production the API needs `JWT_SECRET`, and `CORS_ORIGIN` limits browser access to the web app's address. The web app reads `VITE_API_URL`.

## Tests

- **API (52 tests):** import (parsing, upserts, closing missing jobs, broken boards), search and filters, pagination, sign-up and sign-in, resume upload (PDF and text), Easy Apply and tracked applications, employer permissions, notifications and subscriptions (one user never receives another's events), race conditions, rate limits and cost limits. CI runs them on PostgreSQL 16 and on PGlite.
- **Web (8 tests):** search, filters, Easy Apply, external jobs, the board, employer review and role checks.
- **End to end:** a new job seeker signs up, uploads a resume, searches and applies; in a second browser the employer opens the applicant and moves them to Interview; the job seeker's window updates live.

## Search evals

`npm run eval` scores the search parser on 55 labeled queries:

| Set | Queries | Contains | Exact match |
|---|---|---|---|
| `dev` | 20 | plain phrasing, used while writing the rules | 20/20 |
| `test` | 20 | plain phrasing, written separately | 20/20 |
| `hard` | 15 | typos, nicknames (Big Apple), ranges, "six figures", negation | 1/15 |

The `hard` set marks where rules stop working, and is the target for the next step: resume-to-job matching with an open-source embedding model.

## Project layout

```
src/schema.ts, resolvers.ts   GraphQL API
src/loaders.ts                DataLoader batching
src/ingest/                   job board import (sources, fetch, normalize, save)
src/search/                   plain-English query parser
src/resume.ts                 PDF and text resume reading
src/db.ts, migrations/        PostgreSQL and PGlite drivers, migrations, demo seed
src/server.ts, limits.ts      server, file route, depth, cost and rate limits
web/src/                      React app (pages, components, GraphQL client)
test/, web/test/, web/e2e/    tests
scripts/                      import, benchmark, search eval
```
