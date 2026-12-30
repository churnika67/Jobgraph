# JobGraph

**The job portal that tells you, before you apply, whether you can actually get the job.**

Most early-career applications don't fail on skills. They fail on a rule buried in the posting: no visa sponsorship, US citizens only, a graduation window, current students only, an active clearance, years of experience. JobGraph reads those rules from every posting, checks them against your profile, and shows the verdict with the exact sentence it came from. For an F-1 student graduating in December 2026 with one year of experience, 153 of the 226 open entry-level and internship engineering and data jobs in JobGraph have a rule that rules them out. The "Jobs I can get" filter hides those, so the time goes into the 73 that remain.

It is also a full job portal, with real jobs and two kinds of accounts. Job seekers search thousands of open roles pulled from company career boards, upload a resume, apply, and track every application. Employers post jobs, review applicants and their resumes, and move them through the hiring pipeline. Both sides get live notifications.

**Live:** [jobgraph-eight.vercel.app](https://jobgraph-eight.vercel.app). Try it with the demo accounts on the sign-in page (job seeker `candidate@example.com`, employer `employer@example.com`, password `demo-password`), or create your own. The free API server sleeps when idle, so the first request can take about a minute.

![Search results with the eligibility verdict and the sentence it came from](docs/eligibility.png)

## What it does

**Can you get this job?**
- Every posting is read for knockout rules: visa sponsorship (refused, refused only for H-1B, or offered), US citizenship, US person (export control), security clearance (active, or must obtain), graduation window, current-student only, and minimum years of experience. 6,162 of 8,681 open jobs state at least one (measured on December 23, 2026, before JobGraph narrowed to tech roles).
- Add work authorization, graduation month, years of experience and clearance to your profile (only you can see them). Each job then shows **You can apply**, **Worth checking** (for example a soft "may not sponsor" line, or a 1 to 2 year experience gap), or **Not eligible**, with the reason and the quoted sentence.
- **Jobs I can get** filters search to jobs that don't rule you out. The filter runs in SQL over the same rules as the verdict, and a test checks that they agree.

**Will this company sponsor a visa?**
- A posting rarely says. JobGraph loads the US Department of Labor's public H-1B disclosure data for FY2026 (492,941 certified Labor Condition Applications from 57,839 employers) and links it to each company, including companies that file under another legal name (Instacart files as Maplebear).
- Every job shows how many H-1B applications its company filed for that kind of role (engineering, data, product and so on), how many were at the entry wage level, and the median offered wage. Each company page shows the full breakdown. Stripe, for example, filed 298, 91 at the entry level.
- **H-1B sponsors** filters search to companies that filed at least 5 for that kind of role. 6,004 of 8,681 open jobs pass it, and 219 of the 226 entry-level and intern engineering and data jobs do. So at these companies the blocker is usually not the company's history but a rule in the posting itself, which is why the two checks sit side by side.
- A Labor Condition Application is the first step of an H-1B, not an approved visa, and the page says so.

![H-1B record for the job's kind of role](docs/sponsorship.png)

**How well does my resume fit?**
- Each job shows where it ranks among all open jobs for your resume ("Top 3% match"), and the part of your resume closest to it, so the score explains itself.
- **Best match for my resume** sorts any search by fit. Combined with "Jobs I can get", it lists the jobs you both fit and are allowed to get.
- The model is [all-MiniLM-L6-v2](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2), a small open-source sentence embedding model (Apache-2.0, 23 MB quantized) that runs inside the API server. No paid API and no resume text leaves the server.

![Resume fit with the closest resume line](docs/resume-fit.png)

**Is this job real?**
- JobGraph checks every company board daily, so it knows things a copied listing can't: how long a job has really been up, whether it was taken down and posted again, and that it is still on the company's own site (jobs that disappear are closed within a day).
- 1,499 of 8,681 open jobs have been up for more than 6 months, including new grad roles open for years. Those are flagged, talent-pool postings ("Join our talent community", "Evergreen") are labeled, and **Hide stale** removes both.

**For job seekers**
- Search about 13,700 open IT, software, data, product and design jobs from 171 companies (OpenAI, Stripe, DoorDash, Databricks, Snowflake, Cloudflare, Palantir, Jane Street and more) in plain English, such as `new grad data engineer in New York` or `remote ml engineer over 150k`. The results say how the query was understood.
- Name a company and the search goes straight to it: `doordash data engineer` shows DoorDash's data engineering jobs.
- Name a company JobGraph doesn't have yet and it goes and finds it: the app asks Greenhouse, Lever, Ashby and SmartRecruiters for a board under that name, imports its tech jobs in a few seconds (`robinhood`, `coinbase`, `airbnb`), and keeps the company in the daily import from then on. Amazon (amazon.jobs) and Salesforce (Workday) are fetched the same way. A board's name must match the words searched, a name that found nothing isn't asked again for a day, and each visitor gets 6 lookups a minute.
- Google, Microsoft, Apple, Meta and about 30 other big employers publish no public job feed, and their sites don't allow automated access. Their US tech jobs come from Adzuna's licensed listings instead (free key: `ADZUNA_APP_ID`, `ADZUNA_APP_KEY`). Adzuna shows the first part of each posting, and those jobs say so. Without a key, the search links to the company's own careers site.
- Every job shows four bars, read left to right: resume fit, posting rules, H-1B history, still live. Press `/` to search, `Ctrl/Cmd+K` for the command palette, and `j` / `k` to move through results. Light and dark themes follow the system setting.
- Filter by experience level, job family, date posted, salary, remote, location and Easy Apply. Filters live in the URL, so searches can be shared.
- Upload a resume (PDF or text). Skills are read from it, and every job shows a skill match and the skills that are missing.
- **Easy Apply** to jobs posted on JobGraph with the profile and resume. For jobs imported from company sites, apply there and track the application here.
- Save jobs, and follow applications on a board (Applied, Interview, Offer, Rejected).
- Get a live notification when an employer moves an application.
- **Job alerts:** press **Alert me** on any search (optionally with "Jobs I can get" on). After each daily import, jobs that are new since the last check and match the search arrive as one notification, such as `3 new jobs for "new grad data engineer", including Data Engineer at Stripe`. The Saved page lists each alert with how many jobs match now and how many are new this week. Up to 10 alerts per person.

**For employers**
- Post jobs (plain text, `-` lines become bullets) and close them.
- See each job's applicants grouped by stage, with their note, skills, resume text and the original resume file.
- Move applicants to Interview, Offer or Rejected. The candidate is notified at once.
- Get a live notification when someone applies.

![Job alerts on the Saved page](docs/alerts.png)

![Sign-in page](docs/sign-in.png)

![Employer reviewing an applicant](docs/applicants.png)

![The job seeker sees the employer's move live](docs/live-update.png)

## How it works

| Part | Built with |
|---|---|
| API | TypeScript, Node.js 22, GraphQL Yoga (queries, mutations, file uploads, subscriptions over Server-Sent Events), DataLoader, Zod, JWT + scrypt |
| Database | PostgreSQL (Neon in production), versioned SQL migrations, full-text search with a weighted `tsvector` and a GIN index |
| Job import | Greenhouse, Lever, Ashby and SmartRecruiters public job board APIs, HTML sanitizing, level, job family, salary and skill extraction |
| Web app | React 19, TypeScript, Vite, React Router, a small hand-written GraphQL client (fetch, multipart upload, SSE with reconnect) |
| Tests | Vitest integration tests on PGlite (in-process PostgreSQL) and on PostgreSQL 16, Testing Library component tests, Playwright end-to-end test |
| Hosting | Render (API, Docker), Vercel (web), Neon (database), GitHub Actions (CI and a daily refresh), all on free tiers |

### Real jobs
`src/ingest/` pulls every board in `src/ingest/sources.ts`, cleans the HTML, and works out level (`levelFromTitle`), job family, remote, salary (from pay ranges or the text) and skills. It upserts on `(company, source, external_id)` and only writes rows that changed, so a refresh of 13,700 jobs is cheap; jobs that disappear from a board are closed. Only IT, software, data, product and design roles are kept (`isTechRole`), and closed jobs nobody saved or applied to are removed after 30 days, which keeps the database inside a free 0.5 GB plan. Boards with thousands of jobs (SpaceX) are fetched job by job instead of as one 43 MB response, so an import peaks at about 260 MB of memory. One failing board never stops the others. The server imports on start when the last run is over 20 hours old, then checks hourly; a GitHub Actions job wakes the free server daily. Run it by hand with `npm run import`.

### Eligibility
`src/eligibility/extract.ts` splits the posting into sentences and applies rules for each knockout type, with guards against the common false alarms (event "sponsors", employer-sponsored benefits, export licenses, "a plus" or "not required" clearances, "named a best workplace for 5 years"). Each rule keeps its sentence. The result is stored as JSONB on the job, with a flat summary (tags, graduation window, minimum years) for SQL filtering, and versioned so a better extractor re-reads every job on the next start. `src/eligibility/check.ts` turns rules plus a profile into checks (PASS, WARN, FAIL, UNKNOWN) and a verdict, and builds the matching SQL filter. Missing profile fields never guess: they ask the user to fill them in.

### Visa sponsorship
`scripts/h1b/build.py` reads the DOL LCA disclosure files (`LCA_Disclosure_Data_FY2026_Q1..Q4.xlsx` from dol.gov), keeps certified H-1B cases, normalizes employer names (drops Inc, LLC, punctuation), maps SOC titles to job families and annualizes wages. The result is a 2.4 MB gzipped JSON lines file in `data/`, loaded once into `h1b_employers` by `src/h1b.ts`. Companies link to one or more employer keys (aliases live in `sources.ts`), a DataLoader merges them per request, and the filter is a single SQL sum over the job's family. The "positions" column is ignored because some filings report thousands of positions.

### Resume matching
`src/match/` embeds each open job once (the title plus the parts of the posting about the role and the requirements, skipping company boilerplate) and stores the 384-number vector in PostgreSQL. A resume is split into short passages, which are embedded on upload. Scores are computed in the API process: all job vectors fit in about 13 MB of memory, and one user's scores for 8,700 jobs take well under a second, then stay cached until the resume or the jobs change. The fit combines meaning (cosine similarity to the resume) with words (PostgreSQL full-text rank of the resume's words), each standardized across jobs, and is shown as a percentile among open jobs.

`npm run eval:match` measures this. Six sample resumes (data engineer, frontend, backend, ML, product manager, designer) each name the job titles that count as relevant, and the script checks how many of the top 20 and top 50 of 8,679 real open jobs are relevant:

| Ranking | Top 20 relevant | Top 50 relevant |
|---|---|---|
| Skill overlap (the earlier score) | 26.7% | 21.7% |
| Full-text rank of the resume's words | 50.8% | 38.3% |
| Embedding, first 256 words of the resume | 54.2% | 51.0% |
| Embedding, mean of passages | 48.3% | 46.7% |
| Embedding, best passage | 43.3% | 36.7% |
| Embedding, top 3 passages | 47.5% | 47.0% |
| **Mean of passages + full-text (used)** | **53.3%** | **55.3%** |

The combination is best in the top 50 and close to best in the top 20; it reads the whole resume (the model itself stops at 256 word pieces), and the closest passage gives the reason shown on each job.

The labels only count exact title matches ("Data Infrastructure" engineer is not counted for the data engineer resume), so the real share is higher; with six resumes the numbers are a sanity check, not a benchmark. Run `npm run model` once first to download the model (23 MB).

### Search
`searchJobs(query: "...")` turns the sentence into a typed filter with a free rules parser (titles, levels like "new grad" or "intern", cities and states, remote, salary, skills), and the words left over become full-text keywords. Ranking uses `ts_rank_cd` over a weighted document (title and company first, then team, then description). Most recent sort uses keyset cursors, so pages never skip or repeat rows.

### Job alerts
A saved search stores the sentence, not a frozen filter, so it reruns through the same parser and eligibility rules as a live search (`src/alerts.ts`). Each alert remembers when it was last checked. After an import it asks only for open jobs first seen since then, sends one grouped notification, and moves the checkpoint to the time the check started, so a job is never announced twice and none is missed between runs. Notifications go out live over the same subscription the bell already uses.

### Accounts and permissions
- Two roles. Employers belong to a company and can't claim the name of an imported company.
- Only the company's employers can see a job's applicants or move Easy Apply applications. Candidates move only their own tracked applications. Status moves are conditional updates, so two racing moves can't both win, and `UNIQUE (user_id, job_id)` stops double applies.
- Resume files are served only to their owner or to an employer the candidate applied to.
- The web app is members only: every page except sign-in and sign-up sends a signed-out visitor to sign in, then back to the page they asked for.
- **Sign in with Google** (job seekers): the web app shows Google's button, and the API checks the ID token itself against Google's published keys: RS256 signature, this app's client id as the audience, Google as the issuer, not expired, and a verified email (`src/google.ts`). A returning Google user is found by Google's stable account id; an existing JobGraph account with the same verified email is linked to it. Google-only accounts have no password. The button appears only when `GOOGLE_CLIENT_ID` is set on the API.
- Sign-in and sign-up are rate limited per email, writes per user. Query depth and an estimated query cost are capped before any SQL runs. Unknown errors are masked so SQL never leaks.

### Performance
A nested query for 50 jobs with company, skills and applicant counts runs **5 SQL queries instead of 152** with DataLoader. On PostgreSQL 16, median latency drops from 10.4 ms to 3.1 ms (70% lower) over 200 requests (`npm run bench`). A test fails if the query count regresses.

## Run it

```bash
npm install
npm run dev            # API on http://localhost:4000/graphql, in-process PostgreSQL, demo accounts seeded
npm run import         # pull real jobs into the database (needs internet)
cd web && npm install && npm run dev   # web app on http://localhost:5173

npm test               # 99 API tests (no database install needed)
TEST_DATABASE_URL=postgres://postgres@localhost/postgres npm test   # same tests on a real server
cd web && npm test     # component tests
cd web && npm run e2e  # browser test against a running API and web app
```

Set `DATABASE_URL` to use PostgreSQL. `SEED=0` skips the demo accounts and `IMPORT=0` skips the job import. In production the API needs `JWT_SECRET`, and `CORS_ORIGIN` limits browser access to the web app's address. The web app reads `VITE_API_URL`.

## Tests

- **Resume matching (4 tests):** which part of a posting is embedded, resume passages, that the real model puts related text closer than unrelated text, and an API test that a designer resume ranks designer jobs first, pages stay in order, only job seekers see a fit, and deleting the resume removes it.
- **Visa sponsorship (3 tests):** employer-name normalization, merging legal entities, and API tests for the per-job record, the company breakdown and the sponsors filter.
- **Freshness (4 tests):** age grading, reposts (same id reopened, or a new id for a closed role), talent-pool wording and the stale filter.
- **Eligibility (35 tests):** real posting sentences with the rule each one states, sentences that must not trigger a rule, graduation windows, verdicts for different profiles, and API tests that the filter agrees with the verdicts and that profile facts stay private.
- **Google sign-in (4 tests):** first sign-in creates a job seeker and the next one finds it, linking to an existing account by verified email, a second Google account can't take that email, bad tokens, the server without Google set up, and the real token check rejecting a wrong audience, a wrong issuer, an unverified email and a forged signature.
- **Job alerts (3 tests):** saving and de-duplicating, one grouped alert after an import with no repeat on the next run, the "Jobs I can get" variant matching fewer jobs, sign-in, length and count limits, and that nobody can see or delete another person's alerts.
- **API (52 tests):** import (parsing, upserts, closing missing jobs, broken boards), search and filters, pagination, sign-up and sign-in, resume upload (PDF and text), Easy Apply and tracked applications, employer permissions, notifications and subscriptions (one user never receives another's events), race conditions, rate limits and cost limits. CI runs them on PostgreSQL 16 and on PGlite.
- **Web (17 tests):** search, sign-in (email, show password, Google button only when set up, signed-out visitors sent to sign in), job alerts and the Saved page, filters, Easy Apply, external jobs, the board, employer review, role checks, the eligibility box, the "Jobs I can get" filter, the profile form, stale-job warnings, the stale filter, the sponsorship box, the sponsors filter, the resume fit and the best-match sort.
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
src/eligibility/              knockout rules from postings, verdicts and the eligibility filter
src/resume.ts                 PDF and text resume reading
src/db.ts, migrations/        PostgreSQL and PGlite drivers, migrations, demo seed
src/server.ts, limits.ts      server, file route, depth, cost and rate limits
web/src/                      React app (pages, components, GraphQL client)
test/, web/test/, web/e2e/    tests
scripts/                      import, benchmark, search and match evals, H-1B data build
models/                       the open-source embedding model, downloaded by npm run model
```
