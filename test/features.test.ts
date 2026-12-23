import { describe, it, expect } from "vitest";
import { parse } from "graphql";
import { setup } from "./helpers.js";
import { RateLimiter, queryCost } from "../src/limits.js";

const code = (r: any) => r.errors?.[0]?.extensions?.code;

/** Opens a GraphQL subscription over Server-Sent Events and returns a function that reads the next event. */
async function subscribe(yoga: Awaited<ReturnType<typeof setup>>["yoga"], token?: string) {
  const res = await yoga.fetch("http://test/graphql", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ query: "subscription { applicationUpdated { id status job { id } } }" }),
  });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  // Keep one read in flight; a timed-out read must not drop the chunk it later returns.
  let pending: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
  async function next(timeoutMs = 1000): Promise<any | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const match = buffer.match(/event: next\ndata: (.*)\n\n/);
      if (match) {
        buffer = buffer.slice(buffer.indexOf(match[0]) + match[0].length);
        return JSON.parse(match[1]);
      }
      pending ??= reader.read();
      const chunk = await Promise.race([
        pending,
        new Promise<null>((r) => setTimeout(() => r(null), Math.max(1, deadline - Date.now()))),
      ]);
      if (!chunk) continue;
      pending = null;
      if (chunk.done) return null;
      buffer += decoder.decode(chunk.value);
    }
    return null;
  }
  // The server starts the subscription once the stream is read; wait for its first chunk
  // (a keep-alive ping or an error) so events published right after this call are not missed.
  const firstChunk = await reader.read();
  if (!firstChunk.done) buffer += decoder.decode(firstChunk.value);
  return { next, close: () => reader.cancel() };
}

async function unappliedJob(gql: any, token: string) {
  const mine = await gql(`{ me { applications { job { id } } } }`, {}, token);
  const applied = new Set(mine.data.me.applications.map((a: any) => a.job.id));
  return [...Array(200).keys()].map((i) => String(i + 1)).find((id) => !applied.has(id))!;
}

describe("real-time subscription", () => {
  it("pushes the user's own application events as they happen", async () => {
    const { yoga, gql, login } = await setup();
    const token = await login(1);
    const sub = await subscribe(yoga, token);
    const jobId = await unappliedJob(gql, token);
    const created = await gql(`mutation($j:ID!){ applyToJob(jobId:$j){ id } }`, { j: jobId }, token);
    const first = await sub.next();
    expect(first.data.applicationUpdated).toMatchObject({ id: created.data.applyToJob.id, status: "APPLIED", job: { id: jobId } });

    await gql(`mutation($id:ID!){ updateApplicationStatus(id:$id, status: INTERVIEW){ id } }`, { id: created.data.applyToJob.id }, token);
    expect((await sub.next()).data.applicationUpdated.status).toBe("INTERVIEW");
    await sub.close();
  });

  it("does not leak one user's events to another user", async () => {
    const { yoga, gql, login } = await setup();
    const alice = await login(1);
    const bob = await login(2);
    const bobSub = await subscribe(yoga, bob);
    await gql(`mutation($j:ID!){ applyToJob(jobId:$j){ id } }`, { j: await unappliedJob(gql, alice) }, alice);
    expect(await bobSub.next(300)).toBeNull();
    // Bob's stream does work: his own event arrives.
    const created = await gql(`mutation($j:ID!){ applyToJob(jobId:$j){ id } }`, { j: await unappliedJob(gql, bob) }, bob);
    expect((await bobSub.next()).data.applicationUpdated.id).toBe(created.data.applyToJob.id);
    await bobSub.close();
  });

  it("requires sign-in", async () => {
    const { yoga } = await setup();
    const sub = await subscribe(yoga);
    // An unauthenticated subscription gets one error event instead of a stream.
    const res = await sub.next(300);
    expect(res).toMatchObject({ errors: [{ extensions: { code: "UNAUTHENTICATED" } }] });
    await sub.close();
  });
});

describe("my status on each job", () => {
  it("shows the signed-in user's status and null for jobs they have not applied to", async () => {
    const { gql, login } = await setup();
    const token = await login(1);
    const mine = await gql(`{ me { applications { status job { id } } } }`, {}, token);
    const byJob = new Map(mine.data.me.applications.map((a: any) => [a.job.id, a.status]));
    const r = await gql(`{ jobs(first: 50){ edges{ node{ id myStatus } } } }`, {}, token);
    for (const { node } of r.data.jobs.edges) expect(node.myStatus).toBe(byJob.get(node.id) ?? null);
    const anon = await gql(`{ jobs(first: 5){ edges{ node{ myStatus } } } }`);
    for (const { node } of anon.data.jobs.edges) expect(node.myStatus).toBeNull();
  });
});

describe("plain-English search", () => {
  it("turns a sentence into a filter and returns matching jobs", async () => {
    const { gql } = await setup();
    const r = await gql(`{ searchJobs(query: "remote python jobs over 120k", first: 50){
      parser filter{ remote skill minSalary location titleContains }
      jobs{ totalCount edges{ node{ remote skills salaryMax } } } } }`);
    const s = r.data.searchJobs;
    expect(s.parser).toBe("rules");
    expect(s.filter).toEqual({ remote: true, skill: "Python", minSalary: 120000, location: null, titleContains: null });
    expect(s.jobs.totalCount).toBeGreaterThan(0);
    for (const { node } of s.jobs.edges) {
      expect(node.remote).toBe(true);
      expect(node.skills).toContain("Python");
      expect(node.salaryMax).toBeGreaterThanOrEqual(120000);
    }
  });

  it("uses the LLM parser when it is on", async () => {
    const { gql } = await setup({ llmParser: async () => ({ location: "Austin", titleContains: null, remote: null, minSalary: null, skill: null }) });
    const r = await gql(`{ searchJobs(query: "jobs in the Texas capital"){ parser filter{ location } jobs{ edges{ node{ location } } } } }`);
    expect(r.data.searchJobs.parser).toBe("llm");
    for (const e of r.data.searchJobs.jobs.edges) expect(e.node.location).toBe("Austin");
  });

  it("falls back to the rules parser when the LLM call fails", async () => {
    const { gql } = await setup({ llmParser: async () => { throw new Error("API down"); } });
    const r = await gql(`{ searchJobs(query: "remote kafka jobs"){ parser filter{ remote skill } } }`);
    expect(r.data.searchJobs).toMatchObject({ parser: "rules-fallback", filter: { remote: true, skill: "Kafka" } });
  });

  it("rejects an empty or very long search", async () => {
    const { gql } = await setup();
    expect(code(await gql(`{ searchJobs(query: "   "){ parser } }`))).toBe("BAD_USER_INPUT");
    expect(code(await gql(`query($q:String!){ searchJobs(query: $q){ parser } }`, { q: "x".repeat(301) }))).toBe("BAD_USER_INPUT");
  });
});

describe("abuse limits", () => {
  it("rate limits each user's writes", async () => {
    const { gql, login } = await setup({ rateLimiter: new RateLimiter(3, 60_000) });
    const token = await login(4);
    const results = [];
    for (const j of ["190", "191", "192", "193"]) results.push(await gql(`mutation($j:ID!){ applyToJob(jobId:$j){ id } }`, { j }, token));
    expect(results.slice(0, 3).every((r) => !r.errors || code(r) !== "RATE_LIMITED")).toBe(true);
    expect(code(results[3])).toBe("RATE_LIMITED");
    // Another user has their own budget.
    const other = await login(5);
    expect(code(await gql(`mutation{ applyToJob(jobId:"194"){ id } }`, {}, other))).not.toBe("RATE_LIMITED");
  });

  it("frees the budget once the window passes", () => {
    let now = 0;
    const limiter = new RateLimiter(2, 1000, () => now);
    expect([limiter.take(1), limiter.take(1), limiter.take(1)]).toEqual([true, true, false]);
    now = 1001;
    expect(limiter.take(1)).toBe(true);
  });

  it("rejects queries whose estimated cost is too high, before running them", async () => {
    const { gql, db } = await setup();
    db.queryCount = 0;
    const r = await gql(`{ companies { jobs(first: 50) { edges { node { id title skills company { name } } } } } }`);
    expect(code(r)).toBe("QUERY_TOO_EXPENSIVE");
    expect(db.queryCount).toBe(0);
  });

  it("counts page sizes passed as variables", () => {
    const doc = parse(`query($n:Int){ jobs(first: $n){ edges { node { id } } } }`);
    expect(queryCost(doc, { n: 50 })).toBeGreaterThan(queryCost(doc, { n: 5 }));
    expect(queryCost(parse(`{ jobs(first: 10){ edges { node { id } } } }`))).toBe(1 + 10 + 10 + 10);
  });
});

describe("PostgreSQL integrity", () => {
  it("runs each migration once, even when called again", async () => {
    const { db } = await setup();
    const { migrate } = await import("../src/db.js");
    expect(await migrate(db)).toEqual([]);
    const rows = await db.all<{ version: string }>("SELECT version FROM schema_migrations");
    expect(rows.map((r) => r.version)).toContain("001_init.sql");
  });

  it("lets only one of two simultaneous applies to the same job succeed", async () => {
    const { gql, login, db } = await setup();
    const token = await login(2);
    const free = await db.get<{ id: number }>(
      "SELECT id FROM jobs WHERE id NOT IN (SELECT job_id FROM applications WHERE user_id = 2) ORDER BY id LIMIT 1");
    const apply = () => gql(`mutation($id:ID!){ applyToJob(jobId:$id){ id } }`, { id: String(free!.id) }, token);
    const results = await Promise.all([apply(), apply(), apply()]);
    expect(results.filter((r) => r.data?.applyToJob).length).toBe(1);
    expect(results.filter((r) => code(r) === "BAD_USER_INPUT").length).toBe(2);
  });

  it("applies the same status move only once when two arrive together", async () => {
    const { gql, login } = await setup();
    const token = await login(1);
    const mine = await gql(`{ me { applications(status: APPLIED) { id } } }`, {}, token);
    const id = mine.data.me.applications[0].id;
    const move = (s: string) => gql(`mutation($id:ID!,$s:ApplicationStatus!){ updateApplicationStatus(id:$id,status:$s){ status } }`, { id, s }, token);
    const [a, b] = await Promise.all([move("INTERVIEW"), move("INTERVIEW")]);
    expect([a, b].filter((r) => r.data?.updateApplicationStatus).length).toBe(1);
  });

  it("rejects ids that are not valid integers", async () => {
    const { gql } = await setup();
    const r = await gql(`{ job(id: "abc") { id } }`);
    expect(code(r)).toBe("BAD_USER_INPUT");
  });
});
