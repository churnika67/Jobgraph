import { describe, expect, it } from "vitest";
import { extractRequirements } from "../src/eligibility/extract.js";
import { checkEligibility, type Profile } from "../src/eligibility/check.js";
import { setup } from "./helpers.js";

// Sentences copied from real postings (company names removed), with the rule each one states.
const kinds = (text: string) => extractRequirements(text).items.map((r) => ("strength" in r ? `${r.kind}:${r.strength}` : r.kind));

describe("reading knockout rules from postings", () => {
  it.each([
    ["Please note that visa sponsorship is not available for this position.", ["NO_SPONSORSHIP:HARD"]],
    ["We will not sponsor applicants for work visas for this role.", ["NO_SPONSORSHIP:HARD"]],
    ["This position is not eligible for immigration sponsorship.", ["NO_SPONSORSHIP:HARD"]],
    ["Legally authorized to work in the United States on a continuing and permanent basis without company sponsorship.", ["NO_SPONSORSHIP:HARD"]],
    ["Please note the Company may not be able to employ candidates who have United States work authorization related to certain U.S. visa categories, or support future H-1B sponsorship at this time.", ["NO_SPONSORSHIP:SOFT"]],
    ["We sponsor visas for the right candidate.", ["SPONSORS"]],
    ["Due to customer requirements, you must be a United States Citizen to fill this position.", ["US_CITIZEN"]],
    ["Must be a US citizen or green card holder", ["US_PERSON"]],
    ["Active TS/SCI clearance", ["CLEARANCE"]],
    ["Currently pursuing a PhD in Computer Science, and returning to your program after the internship.", ["ENROLLED"]],
    ["5+ years of experience writing and shipping software that runs in production.", ["MIN_YEARS"]],
  ])("%s", (text, expected) => {
    expect(kinds(text)).toEqual(expected);
  });

  it.each([
    "You'll advise executive sponsors and coach volunteer leads.",
    "Review, advise on, and support sponsorship and marketing efforts.",
    "If you are a national of a listed country, an export license may be required, and we hire without sponsorship for an export license.",
    "Flexport provides an employer-sponsored program at no cost to you.",
    "Active US Security clearance, or eligibility and willingness to obtain one, is beneficial but not required.",
    "Applicants have rights under the Employee Polygraph Protection Act (EPPA) Poster.",
    "Partner with Legal and Public Trust teams on acceptance criteria.",
    "Founded 12 years ago, our company serves 5,000 customers.",
    "4+ years of industry experience in ocean freight is encouraged.",
    "Two years of university education or equivalent experience.",
    "We have been named a Top 10 Best Workplace for 5 years in a row.",
    "Currently enrolled as a 2nd or 3rd year student, or recently graduated.",
  ])("ignores: %s", (text) => {
    expect(kinds(text)).toEqual([]);
  });

  it("takes the main experience bar, not a narrower one after it", () => {
    const years = (t: string) => extractRequirements(t).items.find((r) => r.kind === "MIN_YEARS");
    expect(years("Experience: 8+ years of hands-on payroll processing experience, including 4+ years working directly in Workday.")).toMatchObject({ years: 8 });
    expect(years("1-3 years of experience in technical writing, including internships.")).toMatchObject({ years: 1 });
  });

  it("reads graduation windows", () => {
    const window = (t: string) => extractRequirements(t).items.find((r) => r.kind === "GRAD_WINDOW");
    expect(window("graduating between December 2027 - June 2028 with the following background")).toMatchObject({ from: "2027-12", to: "2028-06" });
    expect(window("You will graduate in fall 2027 or spring 2028 with a degree in Computer Science")).toMatchObject({ from: "2027-12", to: "2028-05" });
    expect(window("On track to graduate with a Bachelor's in Computer Science by June 2028")).toMatchObject({ from: null, to: "2028-06" });
    expect(window("with an expected graduation date in Spring 2027 or later")).toMatchObject({ from: "2027-05", to: null });
    expect(window("Must be planning on graduating in 2027 or 2028.")).toMatchObject({ from: "2027-01", to: "2028-12" });
  });

  it("splits run-on text and quotes the rule, not the whole paragraph", () => {
    const text = "USA base pay range per year: $89,000 - $109,000Please note that visa sponsorship is not available for this position.#LI-Remote";
    const r = extractRequirements(text).items[0];
    expect(r.quote).toBe("Please note that visa sponsorship is not available for this position.");
  });
});

describe("checking a candidate against the rules", () => {
  const now = new Date("2026-12-23");
  const f1: Profile = { workAuthorization: "STUDENT_VISA", graduation: "2026-12", yearsExperience: 1, hasClearance: false };
  const check = (text: string, p: Profile = f1) => checkEligibility(extractRequirements(text), p, now);

  it("rules out an F-1 student when sponsorship is refused now or later, and warns when it is only for H-1B", () => {
    expect(check("Visa sponsorship is not available now or in the future.").verdict).toBe("NOT_ELIGIBLE");
    expect(check("We will not sponsor applicants for work visas for this role.").verdict).toBe("CHECK");
    expect(check("We will not sponsor applicants for work visas for this role.", { ...f1, workAuthorization: "US_CITIZEN" }).verdict).toBe("ELIGIBLE");
  });

  it("explains a graduation window with both dates", () => {
    const e = check("Graduating between December 2027 and June 2028.");
    expect(e.verdict).toBe("NOT_ELIGIBLE");
    expect(e.summary).toBe("Wants people graduating between Dec 2027 and Jun 2028. You graduate Dec 2026.");
    expect(check("You will graduate between Fall 2026 and Summer 2027.").verdict).toBe("ELIGIBLE");
  });

  it("treats a small experience gap as a stretch and a big one as a knockout", () => {
    expect(check("2+ years of experience with Python.").verdict).toBe("CHECK");
    expect(check("5+ years of experience with Python.").verdict).toBe("NOT_ELIGIBLE");
  });

  it("asks for the missing profile facts instead of guessing", () => {
    const e = check("Must be a US citizen.", { workAuthorization: null, graduation: null, yearsExperience: null, hasClearance: false });
    expect(e.verdict).toBe("NEEDS_PROFILE");
    expect(e.summary).toMatch(/Add your work authorization/);
  });

  it("needs US citizenship for a US clearance someone would have to obtain", () => {
    expect(check("Eligibility and willingness to obtain a US Security clearance.").verdict).toBe("NOT_ELIGIBLE");
    expect(check("Eligibility and willingness to obtain a US Security clearance.", { ...f1, workAuthorization: "US_CITIZEN" }).verdict).toBe("ELIGIBLE");
  });

  it("rules out students-only roles once the candidate has graduated, and warns just before", () => {
    expect(check("Currently pursuing a Master's degree.").summary).toBe("Requires a current student, and you graduate Dec 2026.");
    expect(check("Currently pursuing a Master's degree.", { ...f1, graduation: "2027-05" }).verdict).toBe("CHECK");
    expect(check("Currently pursuing a Master's degree.", { ...f1, graduation: "2028-05" }).verdict).toBe("ELIGIBLE");
  });

  it("calls a posting with no rules eligible", () => {
    expect(check("Build great products with a friendly team.")).toMatchObject({ verdict: "ELIGIBLE", checks: [] });
  });
});

describe("eligibility in the API", () => {
  const Q = `query($f: JobFilter, $after: String) { jobs(first: 50, filter: $f, after: $after) { totalCount pageInfo { endCursor hasNextPage }
    edges { node { id title requirements { kind label quote } eligibility { verdict summary checks { kind outcome message quote } } } } } }`;
  /** Every page of a job list, as { totalCount, edges }. */
  const all = async (gql: any, f: unknown, token: string) => {
    let after: string | null = null;
    const edges: any[] = [];
    let totalCount = 0;
    do {
      const r: any = (await gql(Q, { f, after }, token)).data.jobs;
      edges.push(...r.edges);
      totalCount = r.totalCount;
      after = r.pageInfo.hasNextPage ? r.pageInfo.endCursor : null;
    } while (after);
    return { totalCount, edges };
  };
  const profile = { workAuthorization: "STUDENT_VISA", graduation: "2026-12", yearsExperience: 1, hasClearance: false };

  it("shows each job's rules with quotes, and a verdict for the signed-in job seeker", async () => {
    const { gql, candidate } = await setup();
    const token = await candidate();
    await gql(`mutation($i: ProfileInput!) { updateProfile(input: $i) { id } }`, { i: profile }, token);
    const jobs = (await all(gql, { company: "acme" }, token)).edges.map((e: any) => e.node);
    const byText = (s: string) => jobs.find((j: any) => j.requirements.some((q: any) => q.quote.includes(s)));
    const noVisa = byText("now or in the future");
    expect(noVisa.requirements[0]).toMatchObject({ kind: "NO_SPONSORSHIP", label: "No visa sponsorship" });
    expect(noVisa.eligibility.verdict).toBe("NOT_ELIGIBLE");
    expect(byText("U.S. citizenship").eligibility.summary).toBe("Requires US citizenship.");
    expect(byText("December 2027").eligibility.verdict).toBe("NOT_ELIGIBLE");
    expect(byText("Fall 2026").eligibility.verdict).toBe("ELIGIBLE");
    expect(byText("H-1B").eligibility.verdict).toBe("CHECK");
    expect(byText("TS/SCI").requirements[0].label).toBe("Active clearance required");
    expect(byText("5+ years").eligibility.verdict).toBe("NOT_ELIGIBLE");
  });

  it("filters to jobs the job seeker isn't ruled out of, and agrees with the verdicts", async () => {
    const { gql, candidate } = await setup();
    const token = await candidate();
    await gql(`mutation($i: ProfileInput!) { updateProfile(input: $i) { id } }`, { i: profile }, token);
    const every = await all(gql, { company: "acme" }, token);
    const ok = await all(gql, { company: "acme", eligibleOnly: true }, token);
    const ruledOut = every.edges.filter((e: any) => e.node.eligibility.verdict === "NOT_ELIGIBLE");
    expect(ruledOut.length).toBeGreaterThanOrEqual(5);
    expect(ok.totalCount).toBe(every.totalCount - ruledOut.length);
    expect(ok.edges.every((e: any) => e.node.eligibility.verdict !== "NOT_ELIGIBLE")).toBe(true);
  });

  it("keeps profile facts private and hides verdicts from signed-out people", async () => {
    const { gql, candidate, signUp } = await setup();
    const token = await candidate();
    const me = await gql(`mutation($i: ProfileInput!) { updateProfile(input: $i) { workAuthorization graduation yearsExperience } }`, { i: profile }, token);
    expect(me.data.updateProfile).toEqual({ workAuthorization: "STUDENT_VISA", graduation: "2026-12", yearsExperience: 1 });
    const cleared = await gql(`mutation { updateProfile(input: { graduation: null }) { graduation workAuthorization } }`, {}, token);
    expect(cleared.data.updateProfile).toEqual({ graduation: null, workAuthorization: "STUDENT_VISA" });
    const bad = await gql(`mutation { updateProfile(input: { graduation: "Dec 2026" }) { id } }`, {}, token);
    expect(bad.errors?.[0].extensions?.code).toBe("BAD_USER_INPUT");
    const anon = await gql(`{ jobs(first: 1) { edges { node { eligibility { verdict } requirements { kind } } } } }`);
    expect(anon.data.jobs.edges[0].node.eligibility).toBeNull();
    const other = await signUp({ name: "Other", email: "other@example.com", role: "CANDIDATE" });
    const filtered = await gql(`{ jobs(first: 1, filter: { eligibleOnly: true }) { totalCount } }`, {}, other.token);
    expect(filtered.data.jobs.totalCount).toBeGreaterThan(0); // an empty profile filters nothing
  });
});
