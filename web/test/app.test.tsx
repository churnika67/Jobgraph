import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App";

const job = {
  id: "7", title: "Data Engineer", location: "New York", remote: false, salaryMin: 120000, salaryMax: 150000,
  skills: ["python", "sql"], matchScore: 0.5, myStatus: null, company: { name: "Acme" },
};
const app = (status: string) => ({ id: "a1", status, appliedAt: "2026-12-01", job: { id: "7", title: "Data Engineer", company: { name: "Acme" } } });

/** Fake API: answers each operation by its name, and keeps subscription streams open. */
function mockApi(overrides: Record<string, unknown> = {}) {
  const calls: { query: string; variables: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const { query, variables } = JSON.parse(init.body as string);
    calls.push({ query, variables });
    if (query.startsWith("subscription")) return new Response(new ReadableStream({ start() {} }));
    const pick = (): unknown => {
      if (query.includes("login(")) return { login: { token: "t", user: { name: "Demo User", skills: ["python"] } } };
      if (query.includes("me {")) return { me: { applications: [] } };
      if (query.includes("searchJobs")) return { searchJobs: { parser: "rules", filter: { titleContains: null, location: "New York", remote: null, minSalary: null, skill: null }, jobs: { totalCount: 1, pageInfo: { endCursor: null, hasNextPage: false }, edges: [{ node: job }] } } };
      if (query.includes("applyToJob")) return { applyToJob: app("APPLIED") };
      if (query.includes("updateApplicationStatus")) return { updateApplicationStatus: app(variables.s) };
      return {};
    };
    const key = Object.keys(overrides).find((k) => query.includes(k));
    const body = key ? overrides[key] : { data: pick() };
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }));
  return calls;
}

beforeEach(() => sessionStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function signIn() {
  render(<App />);
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByText("Sign out");
}

describe("JobGraph web", () => {
  it("shows the API's error message when sign-in fails", async () => {
    mockApi({ "login(": { errors: [{ message: "Wrong email or password", extensions: { code: "UNAUTHENTICATED" } }] } });
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Wrong email or password");
  });

  it("searches in plain English and shows how the query was understood", async () => {
    const calls = mockApi();
    await signIn();
    await userEvent.type(screen.getByLabelText("Search jobs"), "data engineer in New York");
    await userEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("Data Engineer")).toBeInTheDocument();
    expect(screen.getByText("50% match")).toBeInTheDocument();
    expect(screen.getByTestId("understood")).toHaveTextContent("location: New York");
    expect(calls.find((c) => c.query.includes("searchJobs"))?.variables.q).toBe("data engineer in New York");
  });

  it("applying adds the job to the Applied column, and moving it updates the board", async () => {
    mockApi();
    await signIn();
    await userEvent.click(screen.getByRole("button", { name: "react jobs in Austin" }));
    await userEvent.click(await screen.findByRole("button", { name: "Apply" }));
    const applied = screen.getByTestId("col-APPLIED");
    await waitFor(() => expect(within(applied).getByText("Data Engineer")).toBeInTheDocument());
    expect(screen.getByText("Applied", { selector: ".tag" })).toBeInTheDocument();

    await userEvent.click(within(applied).getByRole("button", { name: "Interview" }));
    const interview = screen.getByTestId("col-INTERVIEW");
    await waitFor(() => expect(within(interview).getByText("Data Engineer")).toBeInTheDocument());
    expect(within(applied).queryByText("Data Engineer")).toBeNull();
  });

  it("opens a live subscription with the user's token", async () => {
    const calls = mockApi();
    await signIn();
    await waitFor(() => expect(calls.some((c) => c.query.startsWith("subscription"))).toBe(true));
    expect(screen.getByText("Live")).toBeInTheDocument();
  });
});
