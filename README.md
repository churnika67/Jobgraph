# JobGraph

A full-stack job application tracker: a GraphQL API (TypeScript, Node.js, GraphQL Yoga, PostgreSQL) and a React web app with a live pipeline board.

**Live demo:** [jobgraph-eight.vercel.app](https://jobgraph-eight.vercel.app) (sign in as `user1@example.com` / `demo-password`). API: `https://jobgraph-api-ait0.onrender.com/graphql`. The free API server sleeps when idle, so the first request can take about a minute.

![Live pipeline board](docs/board.png)

Job seekers can search jobs in plain English, see how well each job matches their skills, apply, move each application through a hiring pipeline, and get live updates when an application changes. The project focuses on the problems that show up in real GraphQL APIs: N+1 queries, pagination, real-time updates, auth and ownership checks, input validation, abuse limits, and safe error handling.

## Highlights

- **N+1 fix with DataLoader.** A nested query for 50 jobs, each with its company, skills and application count, takes **5 SQL queries instead of 152** (96.7% fewer). On PostgreSQL 16, median latency drops from 8.5 ms to 3.1 ms (63% lower) over 200 requests, before any network latency between server and database, which makes the gap larger. A test fails if the query count ever regresses.
- **Cursor pagination** (Relay-style connections with `edges`, `pageInfo` and `totalCount`), with a page-size cap of 50 and rejection of tampered cursors.
- **Filtering** by title, location, remote, minimum salary and required skill, validated with Zod.
- **JWT auth** with scrypt password hashing. Mutations require sign-in, and users can only read or change their own applications.
- **Pipeline rules** for application status: APPLIED to INTERVIEW or REJECTED, INTERVIEW to OFFER or REJECTED, and OFFER and REJECTED are final.
- **Skill match score** per job for the signed-in user (share of the job's skills they have).
- **Real-time updates** with GraphQL subscriptions over Server-Sent Events. Each user listens on their own topic, and a test proves one user never receives another user's events.
- **Plain-English search** (`searchJobs(query: "remote python jobs over 150k")`). A free rules parser turns the sentence into a typed filter. The server also accepts a pluggable LLM parser (`llmParser` option) and falls back to the rules parser automatically if it fails. The response says which parser ran.
- **Search evals**: 55 labeled queries in 3 sets (see below), scored per field and per query by `npm run eval`.
- **Abuse limits**: query depth capped at 6; a query cost estimate (page sizes multiply) rejects expensive queries before any SQL runs; writes are rate limited per user (30 a minute).
- **Error handling**: client errors return a code (`BAD_USER_INPUT`, `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `RATE_LIMITED`, `QUERY_TOO_EXPENSIVE`). Anything else is masked as `INTERNAL_SERVER_ERROR` so SQL or stack details never leak.
- **PostgreSQL with versioned migrations** (`migrations/*.sql`, each applied once inside a transaction and recorded in `schema_migrations`). Constraints do the integrity work: `UNIQUE (user_id, job_id)` stops double applies even when two requests arrive together, and status moves are conditional updates (`WHERE status = <the status that was checked>`), so racing moves can't both win. Tests prove both.
- **36 integration tests** (Vitest) run against the real GraphQL server, on a real PostgreSQL 16 server in CI and on PGlite (PostgreSQL compiled to WebAssembly, run in-process) locally, so no database install is needed to run them. Each test gets its own copy of a migrated, seeded database. GitHub Actions CI runs type checking, both test runs, the production build, the search evals, the benchmark and the browser test.
- **Dockerfile** (multi-stage: compile TypeScript, then run with production dependencies only).


## Web app (`web/`)

React 19 + TypeScript + Vite, with a small hand-written GraphQL client (no client library) so the data flow is easy to follow.

- **Plain-English search** with a line that shows how the query was understood (for example `remote: true`, `minSalary: 150000`, `skill: Python`), the parser used, and a skill match score on every job.
- **Pipeline board** with Applied, Interview, Offer and Rejected columns. Buttons only offer the moves the API allows, and applying from search adds the card at once.
- **Live updates.** The app holds a GraphQL subscription open over Server-Sent Events. Open the app in two windows as the same user: a change in one appears in the other within a moment, with no reload.
- **Tests.** Component tests (Vitest + Testing Library) cover sign-in errors, search, apply and status moves. An end-to-end test (Playwright) signs in twice against the real API, applies and moves a job in one window, and checks that the other window updates live. Both run in CI.

```bash
npm run dev                  # API on :4000
cd web && npm install && npm run dev   # web app on :5173 (proxies /graphql to :4000)
```

Demo sign-in: `user1@example.com` to `user5@example.com`, password `demo-password`. Set `VITE_API_URL` to point the web app at a deployed API, and `CORS_ORIGIN` on the API to the web app's URL.

## Run it

```bash
npm install
npm run dev        # http://localhost:4000/graphql (opens GraphiQL in a browser)
npm test           # 36 tests (in-process PostgreSQL, nothing to install)
npm run bench      # DataLoader on vs off
npm run eval -- hard            # score the search parser on the hard set
npm run build && npm start      # production build
```

The database is seeded with deterministic synthetic data: 20 companies, 200 jobs, 5 users and about 300 applications. Every demo user signs in with the password `demo-password` (for example `user1@example.com`).

## Database and deployment

The API reads `DATABASE_URL`. With it, it connects to PostgreSQL (for example a free Neon database); without it, it runs an in-process PostgreSQL (PGlite), in memory or in `PGLITE_DIR`. Either way it applies pending migrations on start and seeds demo data into an empty database (`SEED=0` turns that off).

```bash
DATABASE_URL=postgres://user:pass@host/db npm run dev
TEST_DATABASE_URL=postgres://postgres@localhost/postgres npm test   # tests on a real server
```

Free hosting: the API on Render (`render.yaml`, Docker), PostgreSQL on Neon, and the web app on Vercel (`web/vercel.json`). In production the API refuses to start without `JWT_SECRET`, and `CORS_ORIGIN` limits browser access to the web app's address.

## Example

```graphql
mutation { login(email: "user1@example.com", password: "demo-password") { token } }
```

Send the token as `Authorization: Bearer <token>`, then:

```graphql
query {
  me { name skills }
  pipeline { status count }
  jobs(first: 5, filter: { remote: true, skill: "Python", minSalary: 120000 }) {
    totalCount
    pageInfo { endCursor hasNextPage }
    edges { node { title salaryMax company { name } skills matchScore applicationCount } }
  }
}
```

```graphql
mutation { applyToJob(jobId: "12", notes: "Referral from a classmate") { id status } }
mutation { updateApplicationStatus(id: "301", status: INTERVIEW) { status } }
```

## Search evals

The rules parser is fast, free and predictable, but it only understands phrasing it was written for. The eval sets show exactly where that breaks:

| Set | Queries | What it contains | Rules parser: exact match | Rules parser: field accuracy |
|---|---|---|---|---|
| `dev` | 20 | plain phrasing, used while writing the rules | 20/20 (100%) | 100% |
| `test` | 20 | plain phrasing, written separately | 20/20 (100%) | 100% |
| `hard` | 15 | typos, nicknames (Big Apple, Beantown), ranges, "six figures", negation, synonyms | 1/15 (6.7%) | 74.7% |

The `hard` set marks the limit of rule-based parsing and is the target for the next version of search (embedding-based matching).

```graphql
subscription { applicationUpdated { id status job { title } } }
```

## Project layout

```
src/schema.ts      GraphQL type definitions
src/resolvers.ts   queries, mutations, pagination, validation, pipeline rules
src/loaders.ts     DataLoader batching (and a naive version for the benchmark)
src/auth.ts        password hashing and JWT
src/db.ts          database layer (PostgreSQL + PGlite drivers), migration runner, seed data, SQL query counter
migrations/        versioned SQL migrations
src/server.ts      Yoga server, depth and cost limits, error masking
src/limits.ts      query cost estimate and per-user rate limiter
src/pubsub.ts      per-user subscription topics
src/search/        rules parser and shared vocabulary
eval/              labeled search queries (dev, test, hard)
scripts/           benchmark and search eval
test/              integration tests
scripts/bench.ts   N+1 benchmark
```

## Design notes

- **Why count SQL queries?** Latency on a laptop is noisy, but the number of database round trips is exact. The counter wraps every prepared statement, so the test can assert 5 queries, not "faster".
- **Why cursors, not offsets?** Offsets skip or repeat rows when new jobs are added between pages. Cursors continue from the last id seen.
- **Why a cost limit and a depth limit?** Depth alone misses short but huge queries like `companies { jobs(first: 50) { ... } }`. The cost estimate multiplies by page sizes, so it catches those before any SQL runs.
- **Why a rules parser?** It costs nothing, answers instantly, and keeps search working even when an optional LLM parser is down.
- **Why mask errors?** Resolver bugs and database errors can include table names or SQL. Only errors with a known public code reach the client.
