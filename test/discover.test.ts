import { describe, expect, it } from "vitest";
import { setup } from "./helpers.js";
import { fetchAmazon, fetchWorkday, type Fetch } from "../src/ingest/boards.js";
import { isTechRole } from "../src/ingest/normalize.js";
import { allBoards } from "../src/ingest/run.js";
import { candidatePhrases } from "../src/search/discover.js";
import { forgetCompanies } from "../src/search/companies.js";

type Routes = Record<string, unknown | ((init?: { method?: string; body?: string }) => unknown)>;
const fake = (routes: Routes): Fetch & { calls: string[] } => {
  const calls: string[] = [];
  const f = (async (url: string, init?: { method?: string; body?: string }) => {
    calls.push(url);
    const key = Object.keys(routes).sort((a, b) => b.length - a.length).find((k) => url.startsWith(k));
    if (!key) return { ok: false, status: 404, json: async () => ({}) };
    const v = routes[key];
    const body = typeof v === "function" ? (v as (i?: typeof init) => unknown)(init) : v;
    return { ok: true, status: 200, json: async () => body };
  }) as Fetch & { calls: string[] };
  f.calls = calls;
  return f;
};

const GH = "https://boards-api.greenhouse.io/v1/boards";
const ghJob = (id: number, title: string) => ({
  id, title, absolute_url: `https://boards.greenhouse.io/zephyr/jobs/${id}`, updated_at: "2026-12-20T00:00:00Z",
  first_published: "2026-12-20T00:00:00Z", location: { name: "New York, NY" }, content: "&lt;p&gt;Build data pipelines in Python and SQL.&lt;/p&gt;",
  departments: [{ name: "Engineering" }],
});
const zephyr = {
  [`${GH}/zephyr/jobs`]: { jobs: [ghJob(1, "Data Engineer"), ghJob(2, "Software Engineer, New Grad"), ghJob(3, "Recruiter")] },
  [`${GH}/zephyr`]: { name: "Zephyr Labs", content: "" },
};

describe("search any company", () => {
  it("reads the company name out of a search, leaving the job words", () => {
    expect(candidatePhrases("robinhood data engineer")).toEqual(["robinhood"]);
    expect(candidatePhrases("goldman sachs new grad software")).toEqual(["goldman sachs"]);
    expect(candidatePhrases("jobs at capital one")).toEqual(["capital one"]);
    expect(candidatePhrases("amazon sde new grad")).toEqual(["amazon"]);
    expect(candidatePhrases("salesforce")).toEqual(["salesforce"]);
    // Job words alone are never treated as a company.
    expect(candidatePhrases("remote python developer")).toEqual([]);
    expect(candidatePhrases("new grad software engineer in new york")).toEqual([]);
  });

  it("finds an unknown company on Greenhouse, imports its tech jobs, and keeps it for daily imports", async () => {
    const f = fake(zephyr);
    const { gql, db } = await setup({ fetchFn: f });
    const before = await gql(`{ searchJobs(query: "zephyr data engineer") { lookupName jobs { totalCount } } }`);
    expect(before.data.searchJobs.lookupName).toBe("zephyr");

    const r = await gql(`mutation { lookupCompany(query: "zephyr data engineer") { status jobs company { name slug source } } }`);
    expect(r.data.lookupCompany).toEqual({ status: "FOUND", jobs: 2, company: { name: "Zephyr Labs", slug: "zephyr", source: "greenhouse" } });

    forgetCompanies();
    const after = await gql(`{ searchJobs(query: "zephyr data engineer") { lookupName filter { company { name } } jobs { edges { node { title } } } } }`);
    expect(after.data.searchJobs.lookupName).toBeNull();
    expect(after.data.searchJobs.filter.company.name).toBe("Zephyr Labs");
    expect(after.data.searchJobs.jobs.edges.map((e: any) => e.node.title)).toEqual(["Data Engineer"]);
    expect((await allBoards(db)).some((b) => b.token === "zephyr" && b.source === "greenhouse")).toBe(true);
  });

  it("doesn't take a board whose name doesn't match, and doesn't ask again for a day", async () => {
    const f = fake({ [`${GH}/nimbus/jobs`]: { jobs: [ghJob(9, "Data Engineer")] }, [`${GH}/nimbus`]: { name: "Totally Different Inc" } });
    const { gql } = await setup({ fetchFn: f });
    const q = `mutation { lookupCompany(query: "nimbus") { status company { name } } }`;
    expect((await gql(q)).data.lookupCompany).toEqual({ status: "NOT_FOUND", company: null });
    const calls = f.calls.length;
    expect((await gql(q)).data.lookupCompany.status).toBe("NOT_FOUND");
    expect(f.calls.length).toBe(calls);
  });

  it("reads amazon.jobs, US technical jobs with full text", async () => {
    const f = fake({
      "https://www.amazon.jobs/en/search.json": { hits: 2, jobs: [
        { id_icims: "101", title: "Software Development Engineer I", job_path: "/en/jobs/101/sde-i", posted_date: "December 23, 2026",
          normalized_location: "Seattle, Washington, USA", job_category: "Software Development", job_schedule_type: "full-time",
          description: "Build services in Java.", basic_qualifications: "- Bachelor's degree<br/>- 1+ years of programming", preferred_qualifications: "AWS" },
        { id_icims: "102", title: "Recruiter", job_path: "/en/jobs/102/r", posted_date: "December 22, 2026", job_category: "Recruiting" },
      ] },
    });
    const { jobs } = await fetchAmazon({ source: "amazon", token: "amazon", name: "Amazon", website: "" }, f, isTechRole);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ externalId: "101", level: "ENTRY", location: "Seattle, Washington, USA", postedAt: "2026-12-23",
      applyUrl: "https://www.amazon.jobs/en/jobs/101/sde-i" });
    expect(jobs[0].descriptionText).toContain("1+ years of programming");
    expect(f.calls[0]).toContain("country=USA");
  });

  it("reads Workday sites: pages of 20, then each kept US job on its own", async () => {
    const api = "https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/Careers";
    const posting = (n: number, title: string) => ({ title, externalPath: `/job/x/${n}`, locationsText: "x" });
    const f = fake({
      [`${api}/jobs`]: (init?: { body?: string }) => {
        const offset = JSON.parse(init?.body ?? "{}").offset;
        return offset === 0 ? { total: 23, jobPostings: [...Array.from({ length: 19 }, (_, i) => posting(i, "Account Executive")), posting(20, "Data Scientist")] }
          : offset === 20 ? { total: 0, jobPostings: [posting(21, "Software Engineer"), posting(22, "Software Engineer")] } : { total: 0, jobPostings: [] };
      },
      [`${api}/job/x/20`]: { jobPostingInfo: { id: "w20", jobReqId: "R20", title: "Data Scientist", location: "California - San Francisco",
        startDate: "2026-12-10", timeType: "Full time", jobDescription: "<p>Python and SQL.</p>", externalUrl: "https://acme.wd5.myworkdayjobs.com/Careers/job/x/20",
        jobRequisitionLocation: { country: { alpha2Code: "US" } } } },
      [`${api}/job/x/21`]: { jobPostingInfo: { id: "w21", jobReqId: "R21", title: "Software Engineer", location: "Israel - Tel Aviv",
        startDate: "2026-12-10", jobRequisitionLocation: { country: { alpha2Code: "IL" } } } },
      [`${api}/job/x/22`]: { jobPostingInfo: { id: "w22", jobReqId: "R22", title: "Software Engineer", location: "Remote - United States",
        startDate: "2026-12-11", remoteType: "Fully Remote", jobRequisitionLocation: { country: { alpha2Code: "" } } } },
    });
    const { jobs } = await fetchWorkday({ source: "workday", token: "acme|wd5|Careers", name: "Acme", website: "" }, f, isTechRole);
    expect(jobs.map((j) => j.externalId)).toEqual(["R20", "R22"]);
    expect(jobs[0]).toMatchObject({ category: "DATA_AI", postedAt: "2026-12-10", applyUrl: "https://acme.wd5.myworkdayjobs.com/Careers/job/x/20" });
    expect(jobs[1].remote).toBe(true);
    expect(f.calls.filter((u) => u.includes("/job/x/")).length).toBe(3);
  });
});
