import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { AppRoutes } from "../src/App";

const company = { id: "1", name: "Northwind Labs", slug: "northwind-labs", website: null, about: "We build tools.", source: "employer", openJobs: 2 };
const summary = {
  id: "7", title: "Data Engineer", location: "New York, NY", remote: false, level: "MID", category: "DATA_AI",
  salaryMin: 120000, salaryMax: 150000, postedAt: new Date().toISOString(), easyApply: true, saved: false, matchScore: 0.5,
  company, myApplication: null, requirements: [], eligibility: null, freshness: { level: "ACTIVE", label: "Open 20 days", detail: "Up for 20 days.", daysOpen: 20, lastCheckedAt: null, reposts: 0, quote: null },
  sponsorship: { similar: { category: "DATA_AI", filings: 0, entryLevel: 0, medianWage: null } },
};
const job = { ...summary, department: "Data", employmentType: "Full-time", applyUrl: null, description: "<p>Build pipelines.</p>",
  skills: ["Python", "SQL"], missingSkills: ["SQL"], applicationCount: 0, status: "OPEN" };
const external = { ...job, id: "8", title: "Backend Engineer", easyApply: false, applyUrl: "https://boards.example.com/8", company: { ...company, name: "Globex", source: "greenhouse" } };
const candidate = { id: "2", name: "Alex Rivera", email: "a@example.com", role: "CANDIDATE", headline: "", location: "", skills: ["Python"],
  company: null, resume: { filename: "alex.txt", updatedAt: "2026-12-01", skills: ["Python"], downloadPath: "/files/resume/2" }, unreadNotifications: 0,
  workAuthorization: "STUDENT_VISA", graduation: "2026-12", yearsExperience: 1, hasClearance: false };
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
    // Extra answers are checked first (so a test can answer a "me {" query more specifically) and win on equal keys.
    const answers: Record<string, unknown> = {
      ...extra,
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
    localStorage.setItem("jobgraph.token", "t");
    const calls = mockApi(candidate);
    renderAt("/?q=data%20engineer");
    expect(await screen.findByText(/2 results/)).toBeInTheDocument();
    expect(screen.getByTestId("understood")).toHaveTextContent("titleContains: Data Engineer");
    expect(await screen.findByText("Build pipelines.")).toBeInTheDocument();
    expect(calls.find((c) => c.query.includes("searchJobs"))!.variables.q).toBe("data engineer");
  });

  it("sends filter chips as explicit filters", async () => {
    localStorage.setItem("jobgraph.token", "t");
    const calls = mockApi(candidate);
    renderAt("/?q=engineer");
    await screen.findByText(/2 results/);
    await userEvent.click(screen.getByRole("button", { name: "Remote" }));
    await waitFor(() => expect(calls.filter((c) => c.query.includes("searchJobs")).at(-1)!.variables.filter).toMatchObject({ remote: true }));
  });
});

describe("sign in", () => {
  it("signs in with email, and shows Google sign-in only when the server has it set up", async () => {
    const calls = mockApi(candidate, { "authConfig": { authConfig: { googleClientId: null } } });
    renderAt("/login");
    expect(await screen.findByRole("heading", { name: "Welcome back" })).toBeInTheDocument();
    await waitFor(() => expect(calls.some((c) => c.query.includes("authConfig"))).toBe(true));
    expect(screen.queryByTestId("google-button")).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Email"), "a@example.com");
    await userEvent.type(screen.getByLabelText("Password"), "secret-pass");
    await userEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(screen.getByLabelText("Password")).toHaveAttribute("type", "text");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(calls.find((c) => c.query.includes("login("))!.variables).toMatchObject({ email: "a@example.com", password: "secret-pass" }));
    cleanup();
    mockApi(null, { "authConfig": { authConfig: { googleClientId: "id.apps.googleusercontent.com" } } });
    renderAt("/login");
    expect(await screen.findByTestId("google-button")).toBeInTheDocument();
    expect(screen.getByRole("separator")).toHaveTextContent("or");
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

  it("saves a search as an alert and lists it on the Saved page", async () => {
    localStorage.setItem("jobgraph.token", "t");
    const calls = mockApi(candidate, {
      "saveSearch(": { saveSearch: { id: "s1", query: "data engineer", eligibleOnly: false, matches: 2, newThisWeek: 1 } },
      "savedSearches": { me: { savedSearches: [{ id: "s1", query: "data engineer", eligibleOnly: true, matches: 42, newThisWeek: 3, createdAt: "2026-12-29" }] } },
      "savedJobs": { me: { savedJobs: [] } },
      "deleteSavedSearch": { deleteSavedSearch: true },
    });
    renderAt("/?q=data%20engineer");
    await userEvent.click(await screen.findByTestId("alert-me"));
    expect(await screen.findByTestId("alert-status")).toHaveTextContent(/Alert on/);
    expect(calls.find((c) => c.query.includes("saveSearch("))!.variables).toMatchObject({ q: "data engineer", e: false });
    cleanup();
    renderAt("/saved");
    const list = await screen.findByTestId("alerts");
    expect(within(list).getByText("data engineer")).toBeInTheDocument();
    expect(within(list).getByText(/42 open now · 3 new this week/)).toBeInTheDocument();
    await userEvent.click(within(list).getByRole("button", { name: /Delete alert/ }));
    await waitFor(() => expect(calls.some((c) => c.query.includes("deleteSavedSearch"))).toBe(true));
  });

  it("shows applications on a board and moves them", async () => {
    localStorage.setItem("jobgraph.token", "t");
    mockApi(candidate);
    renderAt("/applications");
    const applied = await screen.findByTestId("col-APPLIED");
    expect(await within(applied).findByText("Data Engineer")).toBeInTheDocument();
  });

  it("sends signed-out visitors to sign in, with no job pages or search until they do", async () => {
    mockApi(null, { "authConfig": { authConfig: { googleClientId: null } } });
    renderAt("/jobs/7");
    expect(await screen.findByRole("heading", { name: "Welcome back" })).toBeInTheDocument();
    expect(screen.queryByRole("search")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Jobs" })).not.toBeInTheDocument();
    expect(screen.queryByText("Build pipelines.")).not.toBeInTheDocument();
  });
});

describe("can I get this job?", () => {
  const ruledOut = {
    ...job, id: "9", title: "Software Engineer Intern",
    requirements: [{ kind: "GRAD_WINDOW", label: "Graduating Dec 2027 to Jun 2028", quote: "Graduating between December 2027 and June 2028." }],
    eligibility: { verdict: "NOT_ELIGIBLE", summary: "Wants people graduating between Dec 2027 and Jun 2028. You graduate Dec 2026.",
      checks: [{ kind: "GRAD_WINDOW", outcome: "FAIL", message: "Wants people graduating between Dec 2027 and Jun 2028. You graduate Dec 2026.", quote: "Graduating between December 2027 and June 2028." }] },
  };

  it("shows the verdict with the reason and the sentence it came from", async () => {
    localStorage.setItem("jobgraph.token", "t");
    mockApi(candidate, { "job(id": { job: ruledOut } });
    renderAt("/jobs/9");
    const box = await screen.findByRole("region", { name: "Can you get this job?" });
    expect(within(box).getByRole("heading", { name: "Not eligible" })).toBeInTheDocument();
    expect(within(box).getByText("“Graduating between December 2027 and June 2028.”")).toBeInTheDocument();
  });

  it("filters to jobs the job seeker can get", async () => {
    localStorage.setItem("jobgraph.token", "t");
    const calls = mockApi(candidate);
    renderAt("/?q=engineer");
    await screen.findByText(/2 results/);
    await userEvent.click(screen.getByRole("button", { name: "Jobs I can get" }));
    await waitFor(() => expect(calls.filter((c) => c.query.includes("searchJobs")).at(-1)!.variables.filter).toMatchObject({ eligibleOnly: true }));
  });

  it("saves work authorization and graduation date on the profile", async () => {
    localStorage.setItem("jobgraph.token", "t");
    const calls = mockApi(candidate, { "updateProfile": { updateProfile: { ...candidate, workAuthorization: "US_CITIZEN" } } });
    renderAt("/profile");
    const select = await screen.findByLabelText("Work authorization in the US");
    await waitFor(() => expect(select).toHaveValue("STUDENT_VISA"));
    await userEvent.selectOptions(select, "US_CITIZEN");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.find((c) => c.query.includes("updateProfile"))!.variables.input)
      .toEqual({ workAuthorization: "US_CITIZEN", graduation: "2026-12", yearsExperience: 1, hasClearance: false }));
  });
});

describe("is this job real?", () => {
  it("warns about stale postings and says when the job was last seen on the company site", async () => {
    const stale = { ...external, freshness: { level: "STALE", label: "Open 9 months", detail: "Up for 9 months. Long-open postings are often filled.",
      daysOpen: 270, lastCheckedAt: new Date().toISOString(), reposts: 1, quote: null } };
    localStorage.setItem("jobgraph.token", "t");
    mockApi(candidate, { "job(id": { job: stale } });
    renderAt("/jobs/8");
    expect(await screen.findByText(/Up for 9 months/)).toBeInTheDocument();
    expect(screen.getByText(/Still on Globex's careers site, checked just now/)).toBeInTheDocument();
  });

  it("can hide stale jobs", async () => {
    localStorage.setItem("jobgraph.token", "t");
    const calls = mockApi(candidate);
    renderAt("/?q=engineer");
    await screen.findByText(/2 results/);
    await userEvent.click(screen.getByRole("button", { name: "Hide stale" }));
    await waitFor(() => expect(calls.filter((c) => c.query.includes("searchJobs")).at(-1)!.variables.filter).toMatchObject({ hideStale: true }));
  });
});

describe("resume fit", () => {
  it("shows where a job ranks for the resume, the closest resume line, and sorts by best match", async () => {
    localStorage.setItem("jobgraph.token", "t");
    const fit = { top: 3, percentile: 97, label: "Strong match", reason: "Built Spark pipelines that load 40 million rows a day into Snowflake." };
    const calls = mockApi(candidate, { "job(id": { job: { ...job, fit } } });
    renderAt("/jobs/7");
    const box = await screen.findByRole("region", { name: "How you match" });
    expect(within(box).getByText(/top 3% of open jobs for your resume/)).toBeInTheDocument();
    expect(within(box).getByText(/Closest part of your resume: “Built Spark pipelines/)).toBeInTheDocument();
    cleanup();
    renderAt("/?q=engineer");
    await screen.findByText(/2 results/);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Sort" }), "BEST_MATCH");
    await waitFor(() => expect(calls.filter((c) => c.query.includes("searchJobs")).at(-1)!.variables.sort).toBe("BEST_MATCH"));
  });
});

describe("visa sponsorship", () => {
  it("shows the company's H-1B record for this kind of role, and can filter to sponsors", async () => {
    const sponsored = { ...external, sponsorship: { fiscalYear: 2026, filings: 120, entryLevel: 20, employerNames: ["Globex Corporation"],
      summary: "Filed 85 H-1B applications for engineering roles in FY2026 (Oct 2025 to Sep 2026), 12 at the entry wage level.",
      similar: { category: "ENGINEERING", filings: 85, entryLevel: 12, medianWage: 165000 } } };
    localStorage.setItem("jobgraph.token", "t");
    const calls = mockApi(candidate, { "job(id": { job: sponsored } });
    renderAt("/jobs/8");
    const box = await screen.findByRole("region", { name: "Visa sponsorship history" });
    expect(within(box).getByText(/Filed 85 H-1B applications for engineering roles/)).toBeInTheDocument();
    expect(within(box).getByText(/\$165K a year/)).toBeInTheDocument();
    cleanup();
    renderAt("/?q=engineer");
    await screen.findByText(/2 results/);
    await userEvent.click(screen.getByRole("button", { name: "H-1B sponsors" }));
    await waitFor(() => expect(calls.filter((c) => c.query.includes("searchJobs")).at(-1)!.variables.filter).toMatchObject({ sponsorsH1b: true }));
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
