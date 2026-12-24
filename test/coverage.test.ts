import { describe, expect, it } from "vitest";
import { setup } from "./helpers.js";
import { fetchAshby, fetchGreenhouse, fetchSmartRecruiters, type Fetch } from "../src/ingest/boards.js";
import { isTechRole } from "../src/ingest/normalize.js";
import { importJobs } from "../src/ingest/run.js";
import { FIXTURE_BOARDS, fixtureFetch, fixtureState } from "./fixtures.js";
import { forgetCompanies } from "../src/search/companies.js";

const fake = (routes: Record<string, unknown>): Fetch & { calls: string[] } => {
  const calls: string[] = [];
  const f = (async (url: string) => {
    calls.push(url);
    const key = Object.keys(routes).find((k) => url.startsWith(k));
    return key ? { ok: true, status: 200, json: async () => routes[key] } : { ok: false, status: 404, json: async () => ({}) };
  }) as Fetch & { calls: string[] };
  f.calls = calls;
  return f;
};

describe("job coverage", () => {
  it("keeps IT, software, data, product and design roles only", () => {
    for (const t of ["Software Engineer, New Grad", "Data Analyst", "IT Support Specialist", "Network Engineer", "Solutions Architect", "Product Manager", "Product Designer", "QA Engineer"])
      expect(isTechRole(t), t).toBe(true);
    for (const t of ["Account Executive", "Recruiter", "Payroll Specialist", "Executive Assistant"])
      expect(isTechRole(t), t).toBe(false);
  });

  it("reads Ashby boards, with US salaries and remote flags", async () => {
    const f = fake({
      "https://api.ashbyhq.com/posting-api/job-board/acme": { jobs: [
        { id: "a1", title: "Software Engineer, New Grad", department: "Engineering", employmentType: "FullTime", location: "New York, NY", isListed: true,
          isRemote: false, publishedAt: "2026-12-01T10:00:00Z", jobUrl: "https://jobs.ashbyhq.com/acme/a1", applyUrl: "https://jobs.ashbyhq.com/acme/a1/application",
          descriptionHtml: "<p>Build APIs in Python and SQL.</p><script>x()</script>",
          compensation: { summaryComponents: [{ compensationType: "Salary", interval: "1 YEAR", currencyCode: "USD", minValue: 130000.5, maxValue: 160000 }] } },
        { id: "a2", title: "Account Executive", department: "Sales", publishedAt: "2026-12-01T10:00:00Z", jobUrl: "u", isListed: true },
        { id: "a3", title: "Data Engineer", department: "Data", publishedAt: "2026-12-01T10:00:00Z", jobUrl: "u", isListed: false },
      ] },
    });
    const { jobs } = await fetchAshby({ source: "ashby", token: "acme", name: "Acme", website: "" }, f, isTechRole);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ externalId: "a1", level: "ENTRY", salaryMin: 130001, salaryMax: 160000, remote: false, postedAt: "2026-12-01" });
    expect(jobs[0].descriptionHtml).not.toContain("script");
    expect(jobs[0].skills).toEqual(expect.arrayContaining(["Python", "SQL"]));
  });

  it("reads SmartRecruiters boards, fetching only kept US postings", async () => {
    const base = "https://api.smartrecruiters.com/v1/companies/Acme/postings";
    const f = fake({
      [`${base}?`]: { totalFound: 3, content: [
        { id: "1", name: "Data Scientist", releasedDate: "2026-12-02T00:00:00Z", location: { country: "us", fullLocation: "Boston, MA, United States" } },
        { id: "2", name: "Data Scientist", releasedDate: "2026-12-02T00:00:00Z", location: { country: "de", fullLocation: "Berlin, Germany" } },
        { id: "3", name: "Recruiter", releasedDate: "2026-12-02T00:00:00Z", location: { country: "us" } },
      ] },
      [`${base}/1`]: { postingUrl: "https://jobs.smartrecruiters.com/Acme/1", jobAd: { sections: { jobDescription: { title: "Role", text: "<p>Model churn in Python.</p>" } } } },
    });
    const { jobs } = await fetchSmartRecruiters({ source: "smartrecruiters", token: "Acme", name: "Acme", website: "" }, f, isTechRole);
    expect(jobs.map((j) => j.externalId)).toEqual(["1"]);
    expect(f.calls.filter((u) => /postings\/\d/.test(u))).toEqual([`${base}/1`]);
    expect(jobs[0].category).toBe("DATA_AI");
  });

  it("fetches very large Greenhouse boards job by job", async () => {
    const base = "https://boards-api.greenhouse.io/v1/boards/big";
    const f = fake({
      [`${base}/jobs/7`]: { id: 7, title: "Software Engineer", absolute_url: "u", updated_at: "2026-12-01", content: "&lt;p&gt;Go and Kubernetes&lt;/p&gt;" },
      [`${base}/jobs`]: { jobs: [{ id: 7, title: "Software Engineer", updated_at: "2026-12-01" }, { id: 8, title: "Technician, Welding", updated_at: "2026-12-01" }] },
      [base]: { content: "" },
    });
    const { jobs } = await fetchGreenhouse({ source: "greenhouse", token: "big", name: "Big", website: "", perJob: true }, f, isTechRole);
    expect(jobs.map((j) => j.title)).toEqual(["Software Engineer"]);
    expect(jobs[0].skills).toEqual(expect.arrayContaining(["Kubernetes"]));
    expect(f.calls.some((u) => u.includes("content=true"))).toBe(false);
  });

  it("closes and then removes roles outside the kept set, unless someone saved them", async () => {
    const { db, gql, candidate } = await setup();
    const me = await candidate();
    const ae = await db.get<{ id: number }>("SELECT id FROM jobs WHERE title = 'Account Executive' AND status = 'OPEN' ORDER BY id LIMIT 1");
    await gql(`mutation { saveJob(jobId: "${ae!.id}") { id } }`, {}, me);
    const r = await importJobs(db, { boards: FIXTURE_BOARDS, fetchFn: fixtureFetch(fixtureState()), keep: isTechRole });
    expect(r.closed).toBe(15);
    expect(r.pruned).toBe(14); // the saved one stays, closed
    const left = await db.all<{ status: string }>("SELECT status FROM jobs WHERE title = 'Account Executive'");
    expect(left).toEqual([{ status: "CLOSED" }]);
  });

  it("goes straight to a company named in the search, and links out for companies with no public feed", async () => {
    forgetCompanies();
    const { gql } = await setup();
    const q = `query($q: String!) { searchJobs(query: $q, first: 50) { filter { titleContains company { name } } elsewhere { name url } jobs { totalCount edges { node { title company { name } } } } } }`;
    const r = await gql(q, { q: "globex data engineer jobs" });
    expect(r.data.searchJobs.filter).toMatchObject({ titleContains: "Data Engineer", company: { name: "Globex" } });
    expect(r.data.searchJobs.jobs.edges.every((e: any) => e.node.company.name === "Globex")).toBe(true);
    expect(r.data.searchJobs.jobs.totalCount).toBeGreaterThan(0);

    const g = await gql(q, { q: "google data engineer" });
    expect(g.data.searchJobs.elsewhere).toEqual({ name: "Google", url: "https://www.google.com/about/careers/applications/jobs/results?q=data%20engineer" });
    expect(g.data.searchJobs.filter.company).toBeNull();
    expect(g.data.searchJobs.jobs.edges[0].node.title).toMatch(/Data Engineer/); // similar roles elsewhere

    const none = await gql(q, { q: "data engineer" });
    expect(none.data.searchJobs.elsewhere).toBeNull();
  });
});
