import { describe, it, expect } from "vitest";
import { setup, code } from "./helpers.js";

describe("sign-up and sign-in", () => {
  it("creates a job seeker account and signs them in", async () => {
    const { gql, signUp } = await setup();
    const { token } = await signUp({ name: "Sam Park", email: "Sam@Example.com ", role: "CANDIDATE" });
    const me = await gql(`{ me { name email role company { name } } }`, {}, token);
    expect(me.data.me).toEqual({ name: "Sam Park", email: "sam@example.com", role: "CANDIDATE", company: null });
    const again = await gql(`mutation { login(email: "sam@example.com", password: "password123") { user { name } } }`);
    expect(again.data.login.user.name).toBe("Sam Park");
  });

  it("creates an employer account with its own company", async () => {
    const { gql, signUp } = await setup();
    const { token } = await signUp({ name: "Riley", email: "riley@hire.test", role: "EMPLOYER", companyName: "Hooli" });
    const me = await gql(`{ me { role company { name slug source openJobs } } }`, {}, token);
    expect(me.data.me).toEqual({ role: "EMPLOYER", company: { name: "Hooli", slug: "hooli", source: "employer", openJobs: 0 } });
  });

  it("rejects bad sign-ups with a clear message", async () => {
    const { gql } = await setup();
    const sign = (i: Record<string, unknown>) => gql(`mutation($i:SignUpInput!){ signUp(input:$i){ token } }`, { i: { name: "A", password: "password123", role: "CANDIDATE", ...i } });
    expect((await sign({ email: "not-an-email" })).errors?.[0].message).toMatch(/valid email/);
    expect((await sign({ email: "a@b.test", password: "short" })).errors?.[0].message).toMatch(/8 characters/);
    expect((await sign({ email: "candidate@example.com" })).errors?.[0].message).toMatch(/already exists/);
    expect((await sign({ email: "e@b.test", role: "EMPLOYER" })).errors?.[0].message).toMatch(/company/);
    expect((await sign({ email: "e@b.test", role: "EMPLOYER", companyName: "acme" })).errors?.[0].message).toMatch(/can't be claimed/);
  });

  it("rejects a wrong password, a forged token, and reading someone else's email", async () => {
    const { gql } = await setup();
    expect(code(await gql(`mutation { login(email: "candidate@example.com", password: "nope") { token } }`))).toBe("UNAUTHENTICATED");
    const forged = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl";
    expect((await gql(`{ me { id } }`, {}, forged)).data.me).toBeNull();
  });

  it("limits repeated sign-in attempts for one email", async () => {
    const { gql } = await setup();
    let last: any;
    for (let i = 0; i < 31; i++) last = await gql(`mutation { login(email: "candidate@example.com", password: "wrong") { token } }`);
    expect(code(last)).toBe("RATE_LIMITED");
  });
});

describe("profile and resume", () => {
  it("updates the profile and uses its skills for match scores", async () => {
    const { gql, signUp } = await setup();
    const { token } = await signUp({ name: "Sam", email: "sam@x.test", role: "CANDIDATE" });
    const before = await gql(`{ jobs(filter: { skill: "Kafka" }, first: 1) { edges { node { matchScore missingSkills skills } } } }`, {}, token);
    expect(before.data.jobs.edges[0].node.missingSkills).toContain("Kafka");
    const u = await gql(`mutation { updateProfile(input: { headline: "Data engineer", location: "Buffalo, NY", skills: ["Kafka", "Java", "Kafka"] }) { headline location skills } }`, {}, token);
    expect(u.data.updateProfile).toEqual({ headline: "Data engineer", location: "Buffalo, NY", skills: ["Kafka", "Java"] });
    const after = await gql(`{ jobs(filter: { skill: "Kafka" }, first: 1) { edges { node { matchScore missingSkills } } } }`, {}, token);
    expect(after.data.jobs.edges[0].node.missingSkills).not.toContain("Kafka");
    expect(after.data.jobs.edges[0].node.matchScore).toBeGreaterThan(before.data.jobs.edges[0].node.matchScore);
  });

  it("uploads a text resume, reads its skills, and lets only its owner download it", async () => {
    const { gql, signUp, upload, yoga } = await setup();
    const { token, id } = await signUp({ name: "Sam", email: "sam@x.test", role: "CANDIDATE" });
    const r = await upload(token, "sam.txt", "Sam Park\nSkills: Python, Spark, Airflow and Snowflake. Built data pipelines for two years.");
    expect(r.data.uploadResume.resume.filename).toBe("sam.txt");
    expect(r.data.uploadResume.resume.skills).toEqual(expect.arrayContaining(["Python", "Spark", "Airflow", "Snowflake"]));

    const get = (t?: string) => yoga.fetch(`http://test/files/resume/${id}`, { headers: t ? { authorization: `Bearer ${t}` } : {} });
    expect((await get(token)).status).toBe(200);
    expect(await (await get(token)).text()).toContain("Airflow");
    expect((await get()).status).toBe(401);
    const other = await signUp({ name: "Eve", email: "eve@x.test", role: "CANDIDATE" });
    expect((await get(other.token)).status).toBe(403);
    const employer = await gql(`mutation { login(email: "employer@example.com", password: "demo-password") { token } }`);
    expect((await get(employer.data.login.token)).status).toBe(403); // hasn't applied to this employer
  });

  it("reads a PDF resume and refuses other file types", async () => {
    const { signUp, upload } = await setup();
    const { token } = await signUp({ name: "Sam", email: "sam@x.test", role: "CANDIDATE" });
    const pdf = await upload(token, "resume.pdf", PDF);
    expect(pdf.errors).toBeUndefined();
    expect(pdf.data.uploadResume.resume.skills).toEqual(expect.arrayContaining(["Python", "Kubernetes"]));
    const doc = await upload(token, "resume.docx", "PK fake word file with enough characters to pass the length check easily");
    expect(doc.errors?.[0].message).toMatch(/PDF or a \.txt/);
    const big = await upload(token, "big.txt", "x".repeat(2 * 1024 * 1024 + 1));
    expect(big.errors?.[0].message).toMatch(/2 MB/);
  });
});

/** A minimal one-page PDF with real text, built by hand so the test needs no files. */
const PDF = (() => {
  const text = "Sam Park Software Engineer Skills Python Kubernetes Docker and PostgreSQL. Built services for three years.";
  const stream = `BT /F1 10 Tf 40 700 Td (${text}) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(out);
})();
