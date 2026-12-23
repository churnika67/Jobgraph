import { describe, it, expect } from "vitest";
import { setup, code, type Gql } from "./helpers.js";
import { subscribe } from "./sse.js";

const APP = `id status kind job { id title } candidate { name email skills hasResume }`;

async function demoJobId(gql: Gql, title = "Software Engineer, New Grad") {
  const r = await gql(`{ jobs(filter: { easyApplyOnly: true }, first: 10) { edges { node { id title } } } }`);
  return r.data.jobs.edges.find((e: any) => e.node.title === title).node.id as string;
}
async function importedJobId(gql: Gql) {
  const r = await gql(`{ jobs(filter: { company: "acme" }, first: 1) { edges { node { id } } } }`);
  return r.data.jobs.edges[0].node.id as string;
}

describe("Easy Apply (jobs posted on JobGraph)", () => {
  it("sends the application to the employer, who sees the candidate and gets notified", async () => {
    const { gql, candidate, employer } = await setup();
    const [c, e] = await Promise.all([candidate(), employer()]);
    const jobId = await demoJobId(gql);
    const applied = await gql(`mutation($j:ID!){ applyToJob(jobId: $j, notes: "Excited about this role") { ${APP} } }`, { j: jobId }, c);
    expect(applied.data.applyToJob).toMatchObject({ status: "APPLIED", kind: "EASY_APPLY", candidate: { name: "Alex Rivera", hasResume: true } });

    const list = await gql(`query($j:ID!){ applicants(jobId: $j) { ${APP} notes } }`, { j: jobId }, e);
    expect(list.data.applicants).toHaveLength(1);
    expect(list.data.applicants[0].candidate.skills).toEqual(expect.arrayContaining(["Python", "React"]));
    const n = await gql(`{ me { unreadNotifications } notifications { kind message read } }`, {}, e);
    expect(n.data.me.unreadNotifications).toBe(1);
    expect(n.data.notifications[0]).toMatchObject({ kind: "NEW_APPLICANT", message: expect.stringContaining("Alex Rivera"), read: false });
    expect((await gql(`mutation { markNotificationsRead }`, {}, e)).data.markNotificationsRead).toBe(1);

    const job = await gql(`query($j:ID!){ job(id: $j) { applicationCount myApplication { status } } }`, { j: jobId }, c);
    expect(job.data.job).toEqual({ applicationCount: 1, myApplication: { status: "APPLIED" } });
  });

  it("lets the employer move the candidate, and notifies the candidate live", async () => {
    const { gql, yoga, candidate, employer } = await setup();
    const [c, e] = await Promise.all([candidate(), employer()]);
    const jobId = await demoJobId(gql);
    const app = (await gql(`mutation($j:ID!){ applyToJob(jobId: $j) { id } }`, { j: jobId }, c)).data.applyToJob;
    const live = await subscribe(yoga, c, "subscription { notificationAdded { kind message } }");
    const moved = await gql(`mutation($id:ID!){ updateApplicationStatus(id: $id, status: INTERVIEW) { status } }`, { id: app.id }, e);
    expect(moved.data.updateApplicationStatus.status).toBe("INTERVIEW");
    const event = await live.next(2000);
    expect(event.data.notificationAdded).toEqual({ kind: "STATUS_CHANGED", message: "Northwind Labs (demo) moved you to the interview stage for Software Engineer, New Grad." });
    await live.close();
  });

  it("keeps decisions with the employer: the candidate can only withdraw", async () => {
    const { gql, candidate } = await setup();
    const c = await candidate();
    const app = (await gql(`mutation($j:ID!){ applyToJob(jobId: $j) { id } }`, { j: await demoJobId(gql) }, c)).data.applyToJob;
    const self = await gql(`mutation($id:ID!){ updateApplicationStatus(id: $id, status: OFFER) { status } }`, { id: app.id }, c);
    expect(code(self)).toBe("FORBIDDEN");
    expect(self.errors?.[0].message).toMatch(/withdraw/);
    expect((await gql(`mutation($id:ID!){ withdrawApplication(id: $id) }`, { id: app.id }, c)).data.withdrawApplication).toBe(true);
  });

  it("stops other companies from seeing or moving the applicant", async () => {
    const { gql, candidate, signUp, yoga } = await setup();
    const c = await candidate();
    const jobId = await demoJobId(gql);
    const app = (await gql(`mutation($j:ID!){ applyToJob(jobId: $j) { id } }`, { j: jobId }, c)).data.applyToJob;
    const other = await signUp({ name: "Mallory", email: "m@evil.test", role: "EMPLOYER", companyName: "Evil Corp" });
    expect(code(await gql(`query($j:ID!){ applicants(jobId: $j) { id } }`, { j: jobId }, other.token))).toBe("FORBIDDEN");
    expect(code(await gql(`mutation($id:ID!){ updateApplicationStatus(id: $id, status: REJECTED) { status } }`, { id: app.id }, other.token))).toBe("FORBIDDEN");
    const me = await gql(`{ me { id } }`, {}, c);
    const file = await yoga.fetch(`http://test/files/resume/${me.data.me.id}`, { headers: { authorization: `Bearer ${other.token}` } });
    expect(file.status).toBe(403);
  });

  it("lets the hiring employer download the applicant's resume", async () => {
    const { gql, yoga, candidate, employer } = await setup();
    const [c, e] = await Promise.all([candidate(), employer()]);
    await gql(`mutation($j:ID!){ applyToJob(jobId: $j) { id } }`, { j: await demoJobId(gql) }, c);
    const me = await gql(`{ me { id } }`, {}, c);
    const file = await yoga.fetch(`http://test/files/resume/${me.data.me.id}`, { headers: { authorization: `Bearer ${e}` } });
    expect(file.status).toBe(200);
    expect(await file.text()).toContain("Alex Rivera");
  });

  it("requires a resume, an open job and a job seeker account", async () => {
    const { gql, signUp, employer } = await setup();
    const jobId = await demoJobId(gql);
    const fresh = await signUp({ name: "Sam", email: "sam@x.test", role: "CANDIDATE" });
    expect((await gql(`mutation($j:ID!){ applyToJob(jobId: $j) { id } }`, { j: jobId }, fresh.token)).errors?.[0].message).toMatch(/Upload your resume/);
    expect(code(await gql(`mutation($j:ID!){ applyToJob(jobId: $j) { id } }`, { j: jobId }, await employer()))).toBe("FORBIDDEN");
    expect(code(await gql(`mutation($j:ID!){ applyToJob(jobId: $j) { id } }`, { j: jobId }))).toBe("UNAUTHENTICATED");
  });

  it("sends imported jobs to the company's own site instead", async () => {
    const { gql, candidate } = await setup();
    const r = await gql(`mutation($j:ID!){ applyToJob(jobId: $j) { id } }`, { j: await importedJobId(gql) }, await candidate());
    expect(r.errors?.[0].message).toMatch(/company's site/);
  });

  it("lets only one of several simultaneous applies succeed", async () => {
    const { gql, candidate } = await setup();
    const c = await candidate();
    const jobId = await demoJobId(gql);
    const results = await Promise.all([1, 2, 3].map(() => gql(`mutation($j:ID!){ applyToJob(jobId: $j) { id } }`, { j: jobId }, c)));
    expect(results.filter((r) => r.data?.applyToJob).length).toBe(1);
    expect(results.filter((r) => code(r) === "BAD_USER_INPUT").length).toBe(2);
  });

  it("applies the same status move only once when two arrive together", async () => {
    const { gql, candidate, employer } = await setup();
    const [c, e] = await Promise.all([candidate(), employer()]);
    const app = (await gql(`mutation($j:ID!){ applyToJob(jobId: $j) { id } }`, { j: await demoJobId(gql) }, c)).data.applyToJob;
    const move = () => gql(`mutation($id:ID!){ updateApplicationStatus(id: $id, status: INTERVIEW) { status } }`, { id: app.id }, e);
    const both = await Promise.all([move(), move()]);
    expect(both.filter((r) => r.data?.updateApplicationStatus).length).toBe(1);
  });
});

describe("tracking applications made on company sites", () => {
  it("tracks the job and lets the candidate move it through their own pipeline", async () => {
    const { gql, candidate } = await setup();
    const c = await candidate();
    const t = await gql(`mutation($j:ID!){ trackApplication(jobId: $j) { id status kind } }`, { j: await importedJobId(gql) }, c);
    expect(t.data.trackApplication).toMatchObject({ status: "APPLIED", kind: "TRACKED" });
    const id = t.data.trackApplication.id;
    const ok = await gql(`mutation($id:ID!){ updateApplicationStatus(id: $id, status: INTERVIEW) { status } }`, { id }, c);
    expect(ok.data.updateApplicationStatus.status).toBe("INTERVIEW");
    const bad = await gql(`mutation($id:ID!){ updateApplicationStatus(id: $id, status: APPLIED) { status } }`, { id }, c);
    expect(bad.errors?.[0].message).toMatch(/Cannot move/);
    const p = await gql(`{ pipeline { status count } }`, {}, c);
    expect(p.data.pipeline.find((s: any) => s.status === "INTERVIEW").count).toBe(1);
  });

  it("pushes the candidate's own application events live, and nobody else's", async () => {
    const { gql, yoga, candidate, signUp } = await setup();
    const c = await candidate();
    const other = await signUp({ name: "Eve", email: "eve@x.test", role: "CANDIDATE" });
    const mine = await subscribe(yoga, c);
    const theirs = await subscribe(yoga, other.token);
    const jobId = await importedJobId(gql);
    await gql(`mutation($j:ID!){ trackApplication(jobId: $j) { id } }`, { j: jobId }, c);
    expect((await mine.next(2000)).data.applicationUpdated).toMatchObject({ status: "APPLIED", job: { id: jobId } });
    expect(await theirs.next(300)).toBeNull();
    await mine.close();
    await theirs.close();
  });

  it("requires sign-in to subscribe", async () => {
    const { yoga } = await setup();
    const res = await yoga.fetch("http://test/graphql", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify({ query: "subscription { applicationUpdated { id } }" }),
    });
    expect(await res.text()).toMatch(/UNAUTHENTICATED/);
  });
});

describe("saved jobs", () => {
  it("saves and unsaves jobs", async () => {
    const { gql, candidate } = await setup();
    const c = await candidate();
    const id = await importedJobId(gql);
    await gql(`mutation($j:ID!){ saveJob(jobId: $j) { saved } }`, { j: id }, c);
    await gql(`mutation($j:ID!){ saveJob(jobId: $j) { saved } }`, { j: id }, c);
    let me = await gql(`{ me { savedJobs { id saved } } }`, {}, c);
    expect(me.data.me.savedJobs).toEqual([{ id, saved: true }]);
    await gql(`mutation($j:ID!){ unsaveJob(jobId: $j) { id } }`, { j: id }, c);
    me = await gql(`{ me { savedJobs { id } } }`, {}, c);
    expect(me.data.me.savedJobs).toEqual([]);
  });
});

describe("employers posting jobs", () => {
  const JOB = { title: "Backend Engineer", location: "Buffalo, NY", remote: false, level: "ENTRY", salaryMin: 100000, salaryMax: 130000,
    description: "Build APIs in Python and PostgreSQL for our hiring platform.\n\nYou will:\n- Design REST APIs\n- Write tests\n- Ship weekly" };

  it("publishes a job that job seekers can find and Easy Apply to", async () => {
    const { gql, signUp, candidate } = await setup();
    const emp = await signUp({ name: "Riley", email: "riley@hire.test", role: "EMPLOYER", companyName: "Hooli" });
    const posted = await gql(`mutation($i:JobInput!){ postJob(input: $i) { id easyApply company { name } skills description category } }`, { i: JOB }, emp.token);
    expect(posted.data.postJob).toMatchObject({ easyApply: true, company: { name: "Hooli" }, category: "ENGINEERING" });
    expect(posted.data.postJob.skills).toEqual(expect.arrayContaining(["Python", "PostgreSQL", "REST APIs"]));
    expect(posted.data.postJob.description).toContain("<li>Design REST APIs</li>");
    const found = await gql(`{ searchJobs(query: "hooli backend") { jobs { edges { node { id } } } } }`);
    expect(found.data.searchJobs.jobs.edges.map((e: any) => e.node.id)).toContain(posted.data.postJob.id);
    const app = await gql(`mutation($j:ID!){ applyToJob(jobId: $j) { status } }`, { j: posted.data.postJob.id }, await candidate());
    expect(app.data.applyToJob.status).toBe("APPLIED");
    const mine = await gql(`{ myJobs { title applicationCount status } }`, {}, emp.token);
    expect(mine.data.myJobs).toEqual([{ title: "Backend Engineer", applicationCount: 1, status: "OPEN" }]);
  });

  it("escapes HTML in descriptions and validates the form", async () => {
    const { gql, employer } = await setup();
    const e = await employer();
    const x = await gql(`mutation($i:JobInput!){ postJob(input: $i) { description } }`, { i: { ...JOB, description: JOB.description + "\n\n<script>alert(1)</script>" } }, e);
    expect(x.data.postJob.description).not.toContain("<script>");
    const bad = await gql(`mutation($i:JobInput!){ postJob(input: $i) { id } }`, { i: { ...JOB, salaryMin: 200000 } }, e);
    expect(bad.errors?.[0].message).toMatch(/minimum salary/);
    const short = await gql(`mutation($i:JobInput!){ postJob(input: $i) { id } }`, { i: { ...JOB, description: "Too short." } }, e);
    expect(short.errors?.[0].message).toMatch(/few sentences/);
  });

  it("closes a job so it stops taking applications", async () => {
    const { gql, employer, candidate } = await setup();
    const e = await employer();
    const jobId = await demoJobId(gql, "Data Engineer");
    expect((await gql(`mutation($id:ID!){ closeJob(id: $id) { status } }`, { id: jobId }, e)).data.closeJob.status).toBe("CLOSED");
    const r = await gql(`mutation($j:ID!){ applyToJob(jobId: $j) { id } }`, { j: jobId }, await candidate());
    expect(r.errors?.[0].message).toMatch(/no longer accepting/);
    const list = await gql(`{ jobs(filter: { easyApplyOnly: true }, first: 10) { edges { node { id } } } }`);
    expect(list.data.jobs.edges.map((x: any) => x.node.id)).not.toContain(jobId);
  });

  it("stops job seekers and other companies from posting or closing jobs", async () => {
    const { gql, candidate, signUp } = await setup();
    expect(code(await gql(`mutation($i:JobInput!){ postJob(input: $i) { id } }`, { i: JOB }, await candidate()))).toBe("FORBIDDEN");
    const other = await signUp({ name: "M", email: "m@x.test", role: "EMPLOYER", companyName: "Other" });
    expect(code(await gql(`mutation($id:ID!){ closeJob(id: $id) { id } }`, { id: await demoJobId(gql) }, other.token))).toBe("NOT_FOUND");
    expect(code(await gql(`mutation($id:ID!){ closeJob(id: $id) { id } }`, { id: await importedJobId(gql) }, other.token))).toBe("NOT_FOUND");
  });
});
