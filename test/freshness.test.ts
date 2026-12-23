import { describe, expect, it } from "vitest";
import { freshness, evergreenQuote } from "../src/eligibility/freshness.js";
import { importJobs } from "../src/ingest/run.js";
import { FIXTURE_BOARDS, fixtureFetch, fixtureState } from "./fixtures.js";
import { setup } from "./helpers.js";

const now = new Date("2026-12-23T12:00:00Z");
const job = (posted: string, reopened = 0) => ({ posted_at: posted, last_seen_at: "2026-12-23T10:00:00Z", source: "greenhouse", reopened });

describe("is this job real and current?", () => {
  it("grades jobs by how long they have been up", () => {
    expect(freshness(job("2026-12-23"), null, 0, now)).toMatchObject({ level: "NEW", label: "Posted today", daysOpen: 0 });
    expect(freshness(job("2026-11-23"), null, 0, now)).toMatchObject({ level: "ACTIVE", label: "Open 30 days" });
    expect(freshness(job("2026-09-01"), null, 0, now)).toMatchObject({ level: "LONG_OPEN", label: "Open 4 months" });
    expect(freshness(job("2026-01-15"), null, 0, now)).toMatchObject({ level: "STALE", label: "Open 11 months" });
    expect(freshness(job("2020-09-01"), null, 0, now)).toMatchObject({ level: "STALE", label: "Open 6 years" });
  });

  it("flags reposts and talent pools", () => {
    expect(freshness(job("2026-12-20", 1), null, 1, now)).toMatchObject({ level: "LONG_OPEN", label: "Reposted", reposts: 2 });
    expect(freshness(job("2026-12-20"), "Operations Associate - Join Our Talent Community", 0, now)).toMatchObject({ level: "EVERGREEN", label: "Talent pool" });
  });

  it("finds talent-pool postings without flagging ordinary hiring language", () => {
    expect(evergreenQuote("Operations Associate - Join Our Talent Community", [])).not.toBeNull();
    expect(evergreenQuote("Software Engineer", ["Once you apply, your profile goes directly into our internal talent community."])).not.toBeNull();
    expect(evergreenQuote("Software Engineer", ["Airbnb is committed to working with the broadest talent pool possible.",
      "We are always looking for people who will bring something new to the table!"])).toBeNull();
  });

  it("counts a job that disappears and comes back as reposted, and can hide stale jobs", async () => {
    const { db, gql } = await setup();
    const state = fixtureState();
    state.dropFirst.add("acme");
    await importJobs(db, { boards: FIXTURE_BOARDS, fetchFn: fixtureFetch(state) });
    state.dropFirst.delete("acme");
    await importJobs(db, { boards: FIXTURE_BOARDS, fetchFn: fixtureFetch(state) });
    const back = await db.get<{ id: number }>("SELECT id FROM jobs WHERE external_id = '1000' AND company_id = (SELECT id FROM companies WHERE slug = 'acme')");
    const r = await gql(`query($id: ID!) { job(id: $id) { freshness { level label reposts lastCheckedAt } } }`, { id: String(back!.id) });
    expect(r.data.job.freshness).toMatchObject({ label: "Reposted", reposts: 1 });
    expect(r.data.job.freshness.lastCheckedAt).toBeTruthy();

    // An earlier posting of the same role under another id, already closed, also counts.
    await db.run(`INSERT INTO jobs (company_id, company_name, source, external_id, title, location, remote, department, employment_type, level, category,
        posted_at, apply_url, description_html, description_text, status, first_seen_at)
      SELECT company_id, company_name, source, 'old-1000', title, location, remote, department, employment_type, level, category,
        posted_at - 90, apply_url, description_html, description_text, 'CLOSED', now() - interval '90 days' FROM jobs WHERE id = ?`, [back!.id]);
    const again = await gql(`query($id: ID!) { job(id: $id) { freshness { reposts } } }`, { id: String(back!.id) });
    expect(again.data.job.freshness.reposts).toBe(2);

    await db.run("UPDATE jobs SET posted_at = CURRENT_DATE - 400 WHERE id = ?", [back!.id]);
    const count = async (f: object) => (await gql(`query($f: JobFilter) { jobs(first: 1, filter: $f) { totalCount } }`, { f })).data.jobs.totalCount;
    expect(await count({ company: "acme", hideStale: true })).toBe((await count({ company: "acme" })) - 1);
  });
});
