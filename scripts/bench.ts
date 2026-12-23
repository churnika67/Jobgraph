// Compares the nested 50-job query with and without DataLoader batching.
// Reports SQL statements per request and median latency over many runs.
import { performance } from "node:perf_hooks";
import { openDb, seed } from "../src/db.js";
import { importJobs } from "../src/ingest/run.js";
import { FIXTURE_BOARDS, fixtureFetch, fixtureState } from "../test/fixtures.js";
import { buildServer } from "../src/server.js";
import { NESTED_JOBS } from "../test/helpers.js";

const RUNS = Number(process.env.RUNS ?? 300);

async function measure(batching: boolean) {
  const db = await openDb();
  if (!(await db.get<{ n: number }>("SELECT COUNT(*)::int AS n FROM jobs"))!.n) {
    await seed(db);
    await importJobs(db, { boards: FIXTURE_BOARDS, fetchFn: fixtureFetch(fixtureState()) });
  }
  const yoga = buildServer(db, { batching });
  const send = async () =>
    (await yoga.fetch("http://bench/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: NESTED_JOBS }),
    })).json();
  for (let i = 0; i < 30; i++) await send(); // warm-up
  db.queryCount = 0;
  await send();
  const queries = db.queryCount;
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t = performance.now();
    await send();
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  const pct = (p: number) => times[Math.floor(p * (times.length - 1))];
  return { queries, p50: pct(0.5), p95: pct(0.95) };
}

console.log(`Database: ${process.env.DATABASE_URL ? "PostgreSQL" : "PGlite (in-process PostgreSQL)"}`);
const naive = await measure(false);
const batched = await measure(true);
const fmt = (n: number) => n.toFixed(2);
console.log(`Nested query: 50 jobs, each with company, skills and applicationCount (${RUNS} runs)`);
console.log(`without DataLoader: ${naive.queries} SQL queries, p50 ${fmt(naive.p50)} ms, p95 ${fmt(naive.p95)} ms`);
console.log(`with DataLoader:    ${batched.queries} SQL queries, p50 ${fmt(batched.p50)} ms, p95 ${fmt(batched.p95)} ms`);
console.log(`queries cut ${(100 * (1 - batched.queries / naive.queries)).toFixed(1)}%, p50 latency cut ${(100 * (1 - batched.p50 / naive.p50)).toFixed(1)}%`);
