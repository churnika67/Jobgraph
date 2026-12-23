import { describe, expect, it } from "vitest";
import { code, setup } from "./helpers.js";
import { Matcher } from "../src/match/matcher.js";
import { jobText, resumeChunks } from "../src/match/text.js";
import { localEmbedder } from "../src/match/embed.js";

const DESIGNER = `Morgan Diaz
morgan@example.com | linkedin.com/in/example
EXPERIENCE
Product Design Intern, Example Travel
- Designed the mobile booking flow in Figma, from wireframes to high fidelity prototypes.
- Ran usability tests with 12 travelers and cut checkout drop-off by redesigning the payment step.
- Contributed icons and components to the design system with accessibility guidelines.
SKILLS
Figma, prototyping, user research, interaction design, visual design, design systems`;

describe("resume matching", () => {
  it("embeds the part of a posting about the role, not the company boilerplate", () => {
    const t = jobText("Data Engineer", "We are a fast-growing company with great perks and a mission. About the role: build Spark pipelines. Qualifications: 2+ years of SQL.");
    expect(t).toMatch(/^Data Engineer\. build Spark pipelines/);
    expect(t).toContain("2+ years of SQL");
    expect(t).not.toContain("great perks");
  });

  it("splits a resume into passages and drops contact lines and headings", () => {
    const chunks = resumeChunks(DESIGNER);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks.join(" ")).not.toMatch(/morgan@example\.com|linkedin|^EXPERIENCE/);
    expect(chunks[0]).toMatch(/Designed the mobile booking flow/);
  });

  it("puts related text closer than unrelated text", async () => {
    const [a, b, c] = await localEmbedder(["Data engineer building Spark pipelines", "ETL pipelines in Airflow and Snowflake", "Senior account executive closing enterprise deals"]);
    const dot = (x: Float32Array, y: Float32Array) => x.reduce((s, v, i) => s + v * y[i], 0);
    expect(dot(a, b)).toBeGreaterThan(dot(a, c) + 0.2);
  });

  it("ranks jobs by resume fit, explains each, and only for the job seeker", async () => {
    let matcher!: Matcher;
    const s = await setup({ matcher: (db) => (matcher = new Matcher(db)) });
    const { token: me } = await s.signUp({ email: "morgan@example.com", name: "Morgan Diaz", role: "CANDIDATE" });

    const noResume = await s.gql(`{ jobs(first: 5, sort: BEST_MATCH) { totalCount } }`, {}, me);
    expect(code(noResume)).toBe("BAD_USER_INPUT");

    expect(await matcher.fill()).toBeGreaterThanOrEqual(150); // every open job
    expect(await matcher.fill()).toBe(0); // nothing left to embed
    expect((await s.upload(me, "morgan.txt", DESIGNER)).errors).toBeUndefined();

    const q = `{ jobs(first: 5, sort: BEST_MATCH) { totalCount edges { node { title fit { top percentile label reason } } } pageInfo { endCursor } } }`;
    const r = await s.gql(q, {}, me);
    expect(r.errors).toBeUndefined();
    const nodes = r.data.jobs.edges.map((e: any) => e.node);
    expect(nodes.map((n: any) => n.title)).toEqual(Array(5).fill("Product Designer"));
    expect(nodes[0].fit.label).toBe("Strong match");
    expect(nodes[0].fit.top).toBeLessThanOrEqual(5); // 15 near-identical designer jobs share the top
    expect(nodes[0].fit.reason).toMatch(/Figma|design/i);

    // The next page continues where the first stopped, still in order.
    const next = await s.gql(`{ jobs(first: 50, sort: BEST_MATCH, after: "${r.data.jobs.pageInfo.endCursor}") { edges { node { title fit { percentile } } } } }`, {}, me);
    const ps = next.data.jobs.edges.map((e: any) => e.node.fit.percentile);
    expect(ps).toEqual([...ps].sort((a: number, b: number) => b - a));
    expect(ps[0]).toBeLessThanOrEqual(nodes[4].fit.percentile);

    // Employers and signed-out visitors see no fit.
    const emp = await s.gql(`{ jobs(first: 1) { edges { node { fit { top } } } } }`, {}, await s.employer());
    expect(emp.data.jobs.edges[0].node.fit).toBeNull();
    const anon = await s.gql(`{ jobs(first: 1) { edges { node { fit { top } } } } }`);
    expect(anon.data.jobs.edges[0].node.fit).toBeNull();

    // Removing the resume removes the fit.
    await s.gql(`mutation { deleteResume { id } }`, {}, me);
    const gone = await s.gql(`{ jobs(first: 1) { edges { node { fit { top } } } } }`, {}, me);
    expect(gone.data.jobs.edges[0].node.fit).toBeNull();
  }, 60_000);
});
