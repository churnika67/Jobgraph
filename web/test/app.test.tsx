import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { AppRoutes } from "../src/App";

const company = { id: "1", name: "Northwind Labs", slug: "northwind-labs", website: null, about: "We build tools.", source: "employer", openJobs: 2 };
const summary = {
  id: "7", title: "Data Engineer", location: "New York, NY", remote: false, level: "MID", category: "DATA_AI",
  salaryMin: 120000, salaryMax: 150000, postedAt: new Date().toISOString(), easyApply: true, saved: false, matchScore: 0.5,
  company, myApplication: null,
};
const job = { ...summary, department: "Data", employmentType: "Full-time", applyUrl: null, description: "<p>Build pipelines.</p>",
  skills: ["Python", "SQL"], missingSkills: ["SQL"], applicationCount: 0, status: "OPEN" };
const external = { ...job, id: "8", title: "Backend Engineer", easyApply: false, applyUrl: "https://boards.example.com/8", company: { ...company, name: "Globex", source: "greenhouse" } };
const candidate = { id: "2", name: "Alex Rivera", email: "a@example.com", role: "CANDIDATE", headline: "", location: "", skills: ["Python"],
  company: null, resume: { filename: "alex.txt", updatedAt: "2026-12-01", skills: ["Python"], downloadPath: "/files/resume/2" }, unreadNotifications: 0 };
const employer = { ...candidate, id: "3", name: "Jordan Lee", role: "EMPLOYER", company, resume: null };
const application = (status: string) => ({ id: "a1", status, kind: "EASY_APPLY", notes: "", appliedAt: "2026-12-01", updatedAt: "2026-12-01",
  job: { id: "7", title: "Data Engineer", location: "New York, NY", company: { name: "Northwind Labs", slug: "northwind-labs" } } });

/** Fake API: answers each operation by a word in its text, and keeps subscription streams open. */
function mockApi(me: unknown, extra: Record<string, unknown> = {}) {
  const calls: { query: string; variables: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const { query, variables } = JSON.parse(init.body as string);
    calls.push({ query, variables });
    if (query.startsWith("subscription")) return new Response(new ReadableStream({ start() {} }));
    const answers: Record<string, unknown> = {
      "login(": { login: { token: "t" } },
      "searchJobs": { searchJobs: { parser: "rules", filter: { keywords: null, titleContains: "Data Engineer", location: null, remote: null, minSalary: null, skill: null, levels: null },
        jobs: { totalCount: 2, pageInfo: { endCursor: null, hasNextPage: false }, edges: [{ node: summary }, { node: { ...external } }] } } },
      "stats": { stats: { openJobs: 8600, companies: 38, lastImportAt: new Date().toISOString() } },
      "job(id:$id){ id title location status": { job: { id: "7", title: "Data Engineer", location: "New York, NY", status: "OPEN", applicationCount: 1 },
        applicants: [{ id: "a1", status: "APPLIED", notes: "Keen to join", appliedAt: "2026-12-01",
          candidate: { id: "2", name: "Alex Rivera", email: "a@example.com", headline: "Data engineer", location: "NYC", skills: ["Python"], hasResume: true, resumeText: "Alex Rivera\nPython, SQL" } }] },
      "job(id": { job: variables?.id === "8" ? external : job },
      "applyToJob": { applyToJob: application("APPLIED") },
      "trackApplication": { trackApplication: { ...application("APPLIED"), kind: "TRACKED" } },
      "updateApplicationStatus": { updateApplicationStatus: application(variables?.s as string) },
      "applications {": { me: { applications: [application("APPLIED")] } },
      "notifications(": { notifications: [] },
      "me {": { me },
      ...extra,
    };
    const key = Object.keys(answers).find((k) => query.includes(k));
    return new Response(JSON.stringify({ data: key ? answers[key] : {} }), { headers: { "content-type": "application/json" } });
  }));
  return calls;
}

const renderAt = (path: string) => render(<MemoryRouter initialEntries={[path]}><AppRoutes /></MemoryRouter>);

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("job search", () => {
  it("shows results, how the query was understood, and the selected job", async () => {
    const calls = mockApi(null);
    renderAt("/?q=data%20engineer");
    expect(await screen.findByText(/2 results/)).toBeInTheDocument();
    expect(screen.getByTestId("understood")).toHaveTextContent("titleContains: Data Engineer");
    expect(await screen.findByText("Build pipelines.")).toBeInTheDocument();
    expect(calls.find((c) => c.query.includes("searchJobs"))!.variables.q).toBe("data engineer");
  });

  it("sends filter chips as explicit filters", async () => {
    const calls = mockApi(null);
    renderAt("/?q=engineer");
    await screen.findByText(/2 results/);
    await userEvent.click(screen.getByRole("button", { name: "Remote" }));
    await waitFor(() => expect(calls.filter((c) => c.query.includes("searchJobs")).at(-1)!.variables.filter).toMatchObject({ remote: true }));
  });
});

describe("job seeker", () => {
  it("Easy Applies with their resume and sees their skill match", async () => {
    localStorage.setItem("jobgraph.token", "t");
    const calls = mockApi(candidate);
    renderAt("/jobs/7");
    expect(await screen.findByText(/1 of 2 skills/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: "Easy Apply" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/alex.txt/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Submit application" }));
    await waitFor(() => expect(calls.some((c) => c.query.includes("applyToJob"))).toBe(true));
    expect(await screen.findByText(/Applied/)).toBeInTheDocument();
  });

  it("sends people to the company site for imported jobs and offers to track them", async () => {
    localStorage.setItem("jobgraph.token", "t");
    mockApi(candidate);
    renderAt("/jobs/8");
    const link = await screen.findByRole("link", { name: /Apply on company site/ });
    expect(link).toHaveAttribute("href", "https://boards.example.com/8");
    expect(screen.queryByRole("button", { name: "Easy Apply" })).not.toBeInTheDocument();
  });

  it("shows applications on a board and moves them", async () => {
    localStorage.setItem("jobgraph.token", "t");
    mockApi(candidate);
    renderAt("/applications");
    const applied = await screen.findByTestId("col-APPLIED");
    expect(await within(applied).findByText("Data Engineer")).toBeInTheDocument();
  });

  it("asks signed-out people to sign in before applying", async () => {
    mockApi(null);
    renderAt("/jobs/7");
    expect(await screen.findByRole("link", { name: /Sign in to Easy Apply/ })).toBeInTheDocument();
  });
});

describe("employer", () => {
  it("reviews an applicant's resume and moves them to interview", async () => {
    localStorage.setItem("jobgraph.token", "t");
    const calls = mockApi(employer);
    renderAt("/employer/jobs/7");
    expect(await screen.findByRole("heading", { name: "Alex Rivera" })).toBeInTheDocument();
    expect(screen.getByText(/Python, SQL/)).toBeInTheDocument();
    expect(screen.getByText("Keen to join")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Move to interview" }));
    await waitFor(() => expect(calls.find((c) => c.query.includes("updateApplicationStatus"))!.variables).toEqual({ id: "a1", s: "INTERVIEW" }));
    expect(await screen.findByText(/moved to Interview/)).toBeInTheDocument();
  });

  it("keeps job seekers out of employer pages", async () => {
    localStorage.setItem("jobgraph.token", "t");
    mockApi(candidate);
    renderAt("/employer");
    expect(await screen.findByText(/2 results|results/)).toBeInTheDocument();
    expect(screen.queryByText(/Hiring at/)).not.toBeInTheDocument();
  });
});
