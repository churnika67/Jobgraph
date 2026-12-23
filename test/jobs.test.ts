import { describe, it, expect } from "vitest";
import { setup, code } from "./helpers.js";
import { importJobs } from "../src/ingest/run.js";
import { FIXTURE_BOARDS, fixtureFetch, fixtureState } from "./fixtures.js";
import { categoryOf, levelFromTitle, salaryFromText, extractSkills, cleanHtml } from "../src/ingest/normalize.js";

const OPEN = 60 + 50 + 40 + 4; // fixture boards plus the demo employer's jobs

describe("importing real job boards", () => {
  it("imports every board into one shape, with company, salary, level and skills", async () => {
    const { gql } = await setup();
    const r = await gql(`{ stats { openJobs companies lastImportAt } companies { slug source openJobs } }`);
    expect(r.data.stats.openJobs).toBe(OPEN);
    expect(r.data.stats.companies).toBe(4);
    expect(r.data.stats.lastImportAt).toBeTruthy();
    expect(r.data.companies.find((c: any) => c.slug === "acme")).toMatchObject({ source: "greenhouse", openJobs: 60 });
    expect(r.data.companies.find((c: any) => c.slug === "initech")).toMatchObject({ source: "lever", openJobs: 40 });

    const j = await gql(`{ jobs(filter: { company: "globex", titleContains: "Machine Learning" }, first: 1) {
      edges { node { title level category salaryMin salaryMax remote easyApply applyUrl skills company { name } } } } }`);
    const node = j.data.jobs.edges[0].node;
    expect(node).toMatchObject({ title: "Machine Learning Engineer", level: "MID", category: "DATA_AI", easyApply: false, company: { name: "Globex" } });
    expect(node.applyUrl).toMatch(/^https:\/\/boards\.greenhouse\.io\/globex\/jobs\/\d+$/);
    expect(node.skills.length).toBeGreaterThan(0);
  });

  it("is safe to run again: unchanged jobs are left alone, missing ones close, returning ones reopen", async () => {
    const { db, gql } = await setup();
    const state = fixtureState();
    const again = await importJobs(db, { boards: FIXTURE_BOARDS, fetchFn: fixtureFetch(state) });
    expect(again).toMatchObject({ boards: 3, seen: 150, inserted: 0, updated: 0, closed: 0 });

    state.dropFirst.add("acme");
    state.jobs.globex = 51;
    const changed = await importJobs(db, { boards: FIXTURE_BOARDS, fetchFn: fixtureFetch(state) });
    expect(changed).toMatchObject({ inserted: 1, closed: 1 });
    expect((await gql(`{ stats { openJobs } }`)).data.stats.openJobs).toBe(OPEN);

    state.dropFirst.clear();
    const back = await importJobs(db, { boards: FIXTURE_BOARDS, fetchFn: fixtureFetch(state) });
    expect(back).toMatchObject({ updated: 1, closed: 0 });
  });

  it("records a failing board and keeps its jobs open, without stopping the other boards", async () => {
    const { db, gql } = await setup();
    const state = fixtureState();
    state.broken.add("globex");
    state.jobs.acme = 61;
    const r = await importJobs(db, { boards: FIXTURE_BOARDS, fetchFn: fixtureFetch(state) });
    expect(r.boards).toBe(2);
    expect(r.inserted).toBe(1);
    expect(r.errors).toEqual([expect.stringContaining("Globex")]);
    expect((await gql(`{ company(slug: "globex") { openJobs } }`)).data.company.openJobs).toBe(50);
  });

  it("strips scripts and event handlers from job descriptions", async () => {
    const { gql } = await setup();
    const r = await gql(`{ jobs(filter: { keywords: "zebrafish" }, first: 5) { edges { node { description } } } }`);
    expect(r.data.jobs.edges.length).toBe(3);
    for (const { node } of r.data.jobs.edges) {
      expect(node.description).toContain("zebrafish");
      expect(node.description).not.toMatch(/<script|onclick|alert/);
    }
  });
});

describe("normalizing job data", () => {
  it("reads the level from the title", () => {
    expect(levelFromTitle("Software Engineer, New Grad")).toBe("ENTRY");
    expect(levelFromTitle("Software Engineer I")).toBe("ENTRY");
    expect(levelFromTitle("Data Science Intern")).toBe("INTERN");
    expect(levelFromTitle("Staff Software Engineer")).toBe("SENIOR");
    expect(levelFromTitle("Engineering Manager, Payments")).toBe("MANAGER");
    expect(levelFromTitle("Product Manager")).toBe("MID");
    expect(levelFromTitle("Backend Engineer")).toBe("MID");
  });

  it("sorts jobs into families", () => {
    expect(categoryOf("Senior Data Engineer")).toBe("DATA_AI");
    expect(categoryOf("Software Engineer, iOS")).toBe("ENGINEERING");
    expect(categoryOf("Solutions Engineer")).toBe("SALES_MARKETING");
    expect(categoryOf("Product Designer")).toBe("DESIGN");
    expect(categoryOf("Senior Product Manager")).toBe("PRODUCT");
    expect(categoryOf("Recruiting Coordinator")).toBe("OPERATIONS");
  });

  it("finds yearly salary ranges in text and ignores hourly rates", () => {
    expect(salaryFromText("The range is $150,000 - $200,000 USD per year")).toEqual({ min: 150000, max: 200000 });
    expect(salaryFromText("Pay: $120K–$160K")).toEqual({ min: 120000, max: 160000 });
    expect(salaryFromText("$25 - $30 per hour")).toBeNull();
  });

  it("finds skills without mistaking everyday words for them", () => {
    expect(extractSkills("Backend Engineer", "We use Python, Go and PostgreSQL on AWS.")).toEqual(expect.arrayContaining(["Python", "Go", "PostgreSQL", "AWS"]));
    expect(extractSkills("Account Executive", "Go to market with us and go above and beyond.")).not.toContain("Go");
    expect(extractSkills("", "Experience with C++ and C#")).toEqual(expect.arrayContaining(["C++", "C#"]));
  });

  it("keeps links but makes them open safely", () => {
    expect(cleanHtml('<a href="https://x.test" onclick="y()">x</a><img src=x onerror=y()>')).toBe('<a href="https://x.test" target="_blank" rel="noopener noreferrer">x</a>');
  });
});

describe("browsing jobs", () => {
  it("pages through every open job, newest first, with no overlap", async () => {
    const { gql } = await setup();
    const seen: string[] = [];
    let after: string | null = null;
    let last = "9999-12-31";
    for (;;) {
      const r: any = await gql(`query($a:String){ jobs(first: 50, after: $a){ totalCount pageInfo { endCursor hasNextPage } edges { node { id postedAt } } } }`, { a: after });
      for (const { node } of r.data.jobs.edges) {
        expect(node.postedAt <= last).toBe(true);
        last = node.postedAt;
        seen.push(node.id);
      }
      expect(r.data.jobs.totalCount).toBe(OPEN);
      if (!r.data.jobs.pageInfo.hasNextPage) break;
      after = r.data.jobs.pageInfo.endCursor;
    }
    expect(seen.length).toBe(OPEN);
    expect(new Set(seen).size).toBe(OPEN);
  });

  it("rejects page sizes above the limit and tampered cursors", async () => {
    const { gql } = await setup();
    expect(code(await gql(`{ jobs(first: 51) { totalCount } }`))).toBe("BAD_USER_INPUT");
    expect(code(await gql(`{ jobs(first: 5, after: "bm90LWEtY3Vyc29y") { totalCount } }`))).toBe("BAD_USER_INPUT");
  });

  it("combines filters: remote, level, category, salary and skill", async () => {
    const { gql } = await setup();
    const r = await gql(`{ jobs(filter: { remote: true, minSalary: 150000, categories: [ENGINEERING, DATA_AI] }, first: 50) {
      totalCount edges { node { remote salaryMax category } } } }`);
    expect(r.data.jobs.totalCount).toBeGreaterThan(0);
    for (const { node } of r.data.jobs.edges) {
      expect(node.remote).toBe(true);
      expect(node.salaryMax).toBeGreaterThanOrEqual(150000);
      expect(["ENGINEERING", "DATA_AI"]).toContain(node.category);
    }
    const interns = await gql(`{ jobs(filter: { levels: [INTERN] }, first: 50) { edges { node { title level } } } }`);
    expect(interns.data.jobs.edges.every((e: any) => e.node.level === "INTERN")).toBe(true);
    const py = await gql(`{ jobs(filter: { skill: "PyTorch" }, first: 50) { edges { node { skills } } } }`);
    expect(py.data.jobs.edges.every((e: any) => e.node.skills.includes("PyTorch"))).toBe(true);
  });

  it("ranks full-text matches by relevance and pages them by offset", async () => {
    const { gql } = await setup();
    const r = await gql(`{ jobs(filter: { keywords: "kafka kubernetes" }, first: 5) { totalCount pageInfo { endCursor hasNextPage } edges { node { id } } } }`);
    expect(r.data.jobs.totalCount).toBeGreaterThan(5);
    const p2 = await gql(`query($a:String){ jobs(filter: { keywords: "kafka kubernetes" }, first: 5, after: $a) { edges { node { id } } } }`, { a: r.data.jobs.pageInfo.endCursor });
    const ids = new Set(r.data.jobs.edges.map((e: any) => e.node.id));
    expect(p2.data.jobs.edges.some((e: any) => ids.has(e.node.id))).toBe(false);
  });

  it("shows a job with its description and company, or null for an unknown id", async () => {
    const { gql } = await setup();
    const r = await gql(`{ job(id: "1") { title description snippet company { name about } } missing: job(id: "999999") { id } }`);
    expect(r.data.job.description).toContain("<");
    expect(r.data.job.snippet.length).toBeLessThanOrEqual(225);
    expect(r.data.missing).toBeNull();
    expect(code(await gql(`{ job(id: "abc") { id } }`))).toBe("BAD_USER_INPUT");
  });
});

describe("plain-English search", () => {
  it("turns a sentence into filters and keywords", async () => {
    const { gql } = await setup();
    const r = await gql(`{ searchJobs(query: "new grad software engineer in New York") { parser filter { titleContains levels location keywords } jobs { totalCount edges { node { title level location } } } } }`);
    expect(r.data.searchJobs.parser).toBe("rules");
    expect(r.data.searchJobs.filter).toEqual({ titleContains: "Software Engineer", levels: ["ENTRY"], location: "New York", keywords: null });
    for (const { node } of r.data.searchJobs.jobs.edges) {
      expect(node.level).toBe("ENTRY");
      expect(node.location).toMatch(/New York/);
    }
    expect(r.data.searchJobs.jobs.edges.some((e: any) => e.node.title === "Software Engineer, New Grad")).toBe(true);
  });

  it("lets filters picked in the page override the sentence", async () => {
    const { gql } = await setup();
    const r = await gql(`{ searchJobs(query: "remote data engineer", filter: { remote: false }) { jobs { edges { node { remote } } } } }`);
    expect(r.data.searchJobs.jobs.edges.every((e: any) => e.node.remote === false)).toBe(true);
  });

  it("uses a pluggable LLM parser when one is set, and falls back to rules if it fails", async () => {
    const llm = await setup({ llmParser: async () => ({ location: "Austin" }) });
    const a = await llm.gql(`{ searchJobs(query: "jobs in the Texas capital") { parser jobs { edges { node { location } } } } }`);
    expect(a.data.searchJobs.parser).toBe("llm");
    expect(a.data.searchJobs.jobs.edges.every((e: any) => /Austin/.test(e.node.location))).toBe(true);
    const down = await setup({ llmParser: async () => { throw new Error("API down"); } });
    expect((await down.gql(`{ searchJobs(query: "remote") { parser } }`)).data.searchJobs.parser).toBe("rules-fallback");
  });

  it("rejects a very long search", async () => {
    const { gql } = await setup();
    expect(code(await gql(`query($q:String!){ searchJobs(query: $q) { parser } }`, { q: "x".repeat(301) }))).toBe("BAD_USER_INPUT");
  });
});
