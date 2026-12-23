import { describe, it, expect } from "vitest";
import { setup, NESTED_JOBS } from "./helpers.js";

const code = (r: any) => r.errors?.[0]?.extensions?.code;

describe("jobs query", () => {
  it("pages through all jobs with cursors and no overlap", async () => {
    const { gql } = await setup();
    const q = `query($after:String){ jobs(first: 50, after: $after){ totalCount edges{ node{ id } } pageInfo{ endCursor hasNextPage } } }`;
    const seen = new Set<string>();
    let after: string | null = null;
    let pages = 0;
    do {
      const r = await gql(q, { after });
      for (const e of r.data.jobs.edges) seen.add(e.node.id);
      expect(r.data.jobs.totalCount).toBe(200);
      after = r.data.jobs.pageInfo.hasNextPage ? r.data.jobs.pageInfo.endCursor : null;
      pages++;
    } while (after);
    expect(pages).toBe(4);
    expect(seen.size).toBe(200);
  });

  it("rejects page sizes above the limit", async () => {
    const { gql } = await setup();
    expect(code(await gql(`{ jobs(first: 51){ totalCount } }`))).toBe("BAD_USER_INPUT");
    expect(code(await gql(`{ jobs(first: 0){ totalCount } }`))).toBe("BAD_USER_INPUT");
  });

  it("rejects a tampered cursor", async () => {
    const { gql } = await setup();
    expect(code(await gql(`{ jobs(after: "bm90LWEtY3Vyc29y"){ totalCount } }`))).toBe("BAD_USER_INPUT");
  });

  it("filters by remote, skill and minimum salary together", async () => {
    const { gql } = await setup();
    const r = await gql(`{ jobs(first: 50, filter:{ remote: true, skill: "Python", minSalary: 120000 }){
      totalCount edges{ node{ remote skills salaryMax } } } }`);
    expect(r.data.jobs.totalCount).toBeGreaterThan(0);
    for (const { node } of r.data.jobs.edges) {
      expect(node.remote).toBe(true);
      expect(node.skills).toContain("Python");
      expect(node.salaryMax).toBeGreaterThanOrEqual(120000);
    }
  });

  it("returns a company's jobs through the nested connection", async () => {
    const { gql } = await setup();
    const r = await gql(`{ companies { id jobs(first: 5){ totalCount edges{ node{ company{ id } } } } } }`);
    const total = r.data.companies.reduce((s: number, c: any) => s + c.jobs.totalCount, 0);
    expect(total).toBe(200);
    for (const c of r.data.companies) for (const e of c.jobs.edges) expect(e.node.company.id).toBe(c.id);
  });
});

describe("auth", () => {
  it("rejects a wrong password", async () => {
    const { gql } = await setup();
    const r = await gql(`mutation{ login(email:"user1@example.com", password:"nope"){ token } }`);
    expect(code(r)).toBe("UNAUTHENTICATED");
  });

  it("returns null for me without a token and the user with one", async () => {
    const { gql, login } = await setup();
    expect((await gql(`{ me { id } }`)).data.me).toBeNull();
    expect((await gql(`{ me { email } }`, {}, await login(2))).data.me.email).toBe("user2@example.com");
  });

  it("ignores a forged token", async () => {
    const { gql } = await setup();
    expect((await gql(`{ me { id } }`, {}, "not.a.jwt")).data.me).toBeNull();
  });

  it("requires sign-in to apply", async () => {
    const { gql } = await setup();
    expect(code(await gql(`mutation{ applyToJob(jobId: "1"){ id } }`))).toBe("UNAUTHENTICATED");
  });
});

describe("application workflow", () => {
  async function freshApplication() {
    const ctx = await setup();
    const token = await ctx.login(1);
    const mine = await ctx.gql(`{ me { applications { job { id } } } }`, {}, token);
    const applied = new Set(mine.data.me.applications.map((a: any) => a.job.id));
    const jobId = [...Array(200).keys()].map((i) => String(i + 1)).find((id) => !applied.has(id))!;
    const r = await ctx.gql(`mutation($j:ID!){ applyToJob(jobId:$j, notes:"referral"){ id status notes } }`, { j: jobId }, token);
    return { ...ctx, token, jobId, app: r.data.applyToJob };
  }

  it("creates an application in APPLIED status", async () => {
    const { app } = await freshApplication();
    expect(app).toMatchObject({ status: "APPLIED", notes: "referral" });
  });

  it("blocks applying twice to the same job", async () => {
    const { gql, token, jobId } = await freshApplication();
    expect(code(await gql(`mutation($j:ID!){ applyToJob(jobId:$j){ id } }`, { j: jobId }, token))).toBe("BAD_USER_INPUT");
  });

  it("returns NOT_FOUND for a missing job", async () => {
    const { gql, login } = await setup();
    expect(code(await gql(`mutation{ applyToJob(jobId:"9999"){ id } }`, {}, await login(1)))).toBe("NOT_FOUND");
  });

  it("allows only valid status moves", async () => {
    const { gql, token, app } = await freshApplication();
    const move = (status: string) =>
      gql(`mutation($id:ID!,$s:ApplicationStatus!){ updateApplicationStatus(id:$id, status:$s){ status } }`, { id: app.id, s: status }, token);
    expect((await move("INTERVIEW")).data.updateApplicationStatus.status).toBe("INTERVIEW");
    expect(code(await move("APPLIED"))).toBe("BAD_USER_INPUT");
    expect((await move("OFFER")).data.updateApplicationStatus.status).toBe("OFFER");
    expect(code(await move("REJECTED"))).toBe("BAD_USER_INPUT");
  });

  it("forbids changing another user's application", async () => {
    const { gql, login, app } = await freshApplication();
    const other = await login(2);
    const r = await gql(`mutation($id:ID!){ updateApplicationStatus(id:$id, status: REJECTED){ id } }`, { id: app.id }, other);
    expect(code(r)).toBe("FORBIDDEN");
    expect(code(await gql(`mutation($id:ID!){ withdrawApplication(id:$id) }`, { id: app.id }, other))).toBe("FORBIDDEN");
  });

  it("withdraws an application", async () => {
    const { gql, token, app } = await freshApplication();
    expect((await gql(`mutation($id:ID!){ withdrawApplication(id:$id) }`, { id: app.id }, token)).data.withdrawApplication).toBe(true);
    expect(code(await gql(`mutation($id:ID!){ withdrawApplication(id:$id) }`, { id: app.id }, token))).toBe("NOT_FOUND");
  });

  it("pipeline counts match the user's applications", async () => {
    const { gql, login } = await setup();
    const token = await login(3);
    const r = await gql(`{ pipeline { status count } me { applications { id } } }`, {}, token);
    const sum = r.data.pipeline.reduce((s: number, p: any) => s + p.count, 0);
    expect(r.data.pipeline).toHaveLength(4);
    expect(sum).toBe(r.data.me.applications.length);
  });
});

describe("match score", () => {
  it("is null when signed out and between 0 and 1 when signed in", async () => {
    const { gql, login } = await setup();
    const q = `{ jobs(first: 20){ edges{ node{ matchScore } } } }`;
    for (const e of (await gql(q)).data.jobs.edges) expect(e.node.matchScore).toBeNull();
    for (const e of (await gql(q, {}, await login(1))).data.jobs.edges) {
      expect(e.node.matchScore).toBeGreaterThanOrEqual(0);
      expect(e.node.matchScore).toBeLessThanOrEqual(1);
    }
  });
});

describe("safety limits", () => {
  it("rejects queries nested deeper than the limit", async () => {
    const { gql } = await setup();
    const deep = `{ companies { jobs { edges { node { company { jobs { edges { node { id } } } } } } } } }`;
    const r = await gql(deep);
    expect(r.errors?.[0].message).toMatch(/exceeds maximum operation depth/);
  });
});

describe("N+1 batching", () => {
  it("keeps the SQL query count constant for a nested 50-job query", async () => {
    const batched = await setup();
    batched.db.queryCount = 0;
    const r = await batched.gql(NESTED_JOBS);
    expect(r.data.jobs.edges).toHaveLength(50);
    const withLoaders = batched.db.queryCount;

    const naive = await setup({ batching: false });
    naive.db.queryCount = 0;
    await naive.gql(NESTED_JOBS);
    const without = naive.db.queryCount;

    expect(withLoaders).toBe(5);
    expect(without).toBe(152);
  });
});

describe("error masking", () => {
  it("hides internal error details from clients", async () => {
    const { db, gql } = await setup();
    await db.exec("DROP TABLE job_skills");
    const r = await gql(`{ jobs(first: 1){ edges{ node{ skills } } } }`);
    expect(r.errors?.[0].extensions?.code).toBe("INTERNAL_SERVER_ERROR");
    expect(r.errors?.[0].message).not.toMatch(/job_skills|relation|does not exist/i);
  });
});
