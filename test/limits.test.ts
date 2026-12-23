import { readdirSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { parse } from "graphql";
import { setup, code, NESTED_JOBS } from "./helpers.js";
import { RateLimiter, queryCost } from "../src/limits.js";
import { migrate } from "../src/db.js";

describe("N+1 queries", () => {
  it("keeps the SQL query count constant for a nested 50-job query", async () => {
    const batched = await setup();
    batched.db.queryCount = 0;
    expect((await batched.gql(NESTED_JOBS)).errors).toBeUndefined();
    const withLoaders = batched.db.queryCount;
    const naive = await setup({ batching: false });
    naive.db.queryCount = 0;
    await naive.gql(NESTED_JOBS);
    const without = naive.db.queryCount;
    expect(withLoaders).toBe(5); // count, page, companies, skills, application counts
    expect(without).toBe(2 + 50 * 3);
  });

  it("batches per-user fields too (match score, saved, my application)", async () => {
    const { gql, db, candidate } = await setup();
    const c = await candidate();
    db.queryCount = 0;
    await gql(`{ jobs(first: 50) { edges { node { matchScore missingSkills saved myApplication { status } } } } }`, {}, c);
    expect(db.queryCount).toBeLessThanOrEqual(6);
  });
});

describe("abuse limits", () => {
  it("rejects queries nested deeper than the limit", async () => {
    const { gql } = await setup();
    const r = await gql(`{ companies { jobs { edges { node { company { jobs { edges { node { id } } } } } } } } }`);
    expect(r.errors?.[0].message).toMatch(/exceeds maximum operation depth/);
  });

  it("rejects queries whose estimated cost is too high, before running them", async () => {
    const { gql, db } = await setup();
    db.queryCount = 0;
    const r = await gql(`{ companies { jobs(first: 50) { edges { node { id title skills location company { name } } } } } }`);
    expect(code(r)).toBe("QUERY_TOO_EXPENSIVE");
    expect(db.queryCount).toBe(0);
  });

  it("counts page sizes passed as variables", () => {
    const doc = parse(`query($n: Int) { jobs(first: $n) { edges { node { id } } } }`);
    expect(queryCost(doc, { n: 50 })).toBeGreaterThan(queryCost(doc, { n: 5 }));
  });

  it("rate limits each user's writes", async () => {
    const { gql, candidate } = await setup({ rateLimiter: new RateLimiter(3, 60_000) });
    const c = await candidate();
    const ids = (await gql(`{ jobs(filter: { company: "acme" }, first: 5) { edges { node { id } } } }`)).data.jobs.edges.map((e: any) => e.node.id);
    const results = [];
    for (const id of ids) results.push(await gql(`mutation($j:ID!){ trackApplication(jobId: $j) { id } }`, { j: id }, c));
    expect(results.slice(0, 2).every((r) => r.data?.trackApplication)).toBe(true);
    expect(code(results[4])).toBe("RATE_LIMITED");
  });

  it("frees the budget once the window passes", () => {
    let now = 0;
    const l = new RateLimiter(2, 1000, () => now);
    expect([l.take(1), l.take(1), l.take(1)]).toEqual([true, true, false]);
    now = 1001;
    expect(l.take(1)).toBe(true);
  });

  it("hides internal error details from clients", async () => {
    const { db, gql } = await setup();
    await db.exec("DROP TABLE job_skills");
    const r = await gql(`{ jobs(first: 1){ edges{ node{ skills } } } }`);
    expect(r.errors?.[0].extensions?.code).toBe("INTERNAL_SERVER_ERROR");
    expect(r.errors?.[0].message).not.toMatch(/job_skills|relation|does not exist/i);
  });
});

describe("migrations", () => {
  it("runs each migration once, even when called again", async () => {
    const { db } = await setup();
    expect(await migrate(db)).toEqual([]);
    const rows = await db.all<{ version: string }>("SELECT version FROM schema_migrations ORDER BY version");
    const files = readdirSync(new URL("../migrations", import.meta.url)).filter((f) => f.endsWith(".sql")).sort();
    expect(files.length).toBeGreaterThanOrEqual(6);
    expect(rows.map((r) => r.version)).toEqual(files);
  });
});
