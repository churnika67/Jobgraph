import type { Board } from "../src/ingest/sources.js";
import type { Fetch } from "../src/ingest/boards.js";

// Fake Greenhouse and Lever boards with deterministic jobs, so import and search tests never touch the network.

const TITLES = ["Software Engineer", "Senior Backend Engineer", "Data Engineer", "Machine Learning Engineer", "Product Designer",
  "Account Executive", "Software Engineer, New Grad", "Data Science Intern", "Engineering Manager", "Full Stack Engineer"];
const PLACES = ["New York, NY", "San Francisco, CA", "Remote - US", "Seattle, WA", "Austin, TX", "London, UK"];
const STACKS = ["Python, SQL and AWS", "TypeScript, React and Node.js", "Java, Kafka and Kubernetes", "Python, PyTorch and LLMs", "Go, Docker and PostgreSQL"];

export const FIXTURE_BOARDS: Board[] = [
  { source: "greenhouse", token: "acme", name: "Acme", website: "https://acme.test" },
  { source: "greenhouse", token: "globex", name: "Globex", website: "https://globex.test" },
  { source: "lever", token: "initech", name: "Initech", website: "https://initech.test" },
];

export type FixtureState = { jobs: Record<string, number>; broken: Set<string>; dropFirst: Set<string> };

/** Number of jobs per board, and boards that fail. Change it between imports to simulate the boards changing. */
export function fixtureState(): FixtureState {
  return { jobs: { acme: 60, globex: 50, initech: 40 }, broken: new Set(), dropFirst: new Set() };
}

/** Knockout rules written the way real postings write them, on a few Acme jobs (see test/eligibility.test.ts). */
export const KNOCKOUTS: Record<number, string> = {
  1: "<h3>What you bring</h3><ul><li>5+ years of experience building backend systems.</li></ul>",
  2: "<p>Please note that visa sponsorship is not available now or in the future for this position.</p>",
  3: "<p>Due to federal contract requirements, U.S. citizenship is required for this role.</p>",
  6: "<p>You will graduate between Fall 2026 and Summer 2027 with a bachelor's or master's degree.</p>",
  7: "<ul><li>Currently pursuing a degree, with a graduation date between December 2027 and June 2028.</li></ul>",
  12: "<p>The company may not be able to support future H-1B sponsorship at this time.</p>",
  13: "<p>Active TS/SCI security clearance required.</p>",
};

function job(board: string, i: number) {
  const title = TITLES[i % TITLES.length];
  const location = PLACES[(i * 7) % PLACES.length];
  const stack = STACKS[(i * 3) % STACKS.length];
  const salary = i % 3 === 0 ? null : { min: 100_000 + (i % 7) * 10_000, max: 140_000 + (i % 7) * 15_000 };
  const body = `<p>Join ${board} as a ${title}. You will build products with ${stack}.</p><ul><li>Ship features</li><li>Review code</li></ul>` +
    (i === 0 ? `<script>alert("x")</script><p onclick="steal()">Unique word: zebrafish.</p>` : "") +
    (board === "acme" ? KNOCKOUTS[i] ?? "" : "");
  return { i, title, location, salary, body };
}

export function fixtureFetch(state: FixtureState): Fetch {
  return async (url: string) => {
    const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => data });
    const m = url.match(/greenhouse\.io\/v1\/boards\/([^/?]+)(\/jobs)?/) ?? url.match(/lever\.co\/v0\/postings\/([^/?]+)/);
    if (!m) return { ok: false, status: 404, json: async () => ({}) };
    const token = m[1];
    if (state.broken.has(token)) return { ok: false, status: 500, json: async () => ({}) };
    const start = state.dropFirst.has(token) ? 1 : 0;
    const list = Array.from({ length: state.jobs[token] ?? 0 }, (_, i) => job(token, i)).slice(start);
    if (url.includes("greenhouse")) {
      if (!m[2]) return ok({ name: token, content: `&lt;p&gt;About ${token}.&lt;/p&gt;` });
      return ok({
        jobs: list.map((j) => ({
          id: 1000 + j.i, title: j.title, absolute_url: `https://boards.greenhouse.io/${token}/jobs/${1000 + j.i}`,
          updated_at: `2026-12-${String(1 + (j.i % 20)).padStart(2, "0")}T10:00:00-05:00`,
          first_published: `2026-12-${String(1 + (j.i % 20)).padStart(2, "0")}T09:00:00-05:00`,
          location: { name: j.location }, departments: [{ name: "Engineering" }],
          content: j.body.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
          pay_input_ranges: j.salary ? [{ min_cents: j.salary.min * 100, max_cents: j.salary.max * 100, currency_type: "USD" }] : [],
        })),
      });
    }
    return ok(list.map((j) => ({
      id: `${token}-${j.i}`, text: j.title, hostedUrl: `https://jobs.lever.co/${token}/${j.i}`, applyUrl: `https://jobs.lever.co/${token}/${j.i}/apply`,
      createdAt: Date.UTC(2026, 11, 1 + (j.i % 20)), workplaceType: j.location.startsWith("Remote") ? "remote" : "onsite",
      categories: { location: j.location, team: "Engineering", commitment: /intern/i.test(j.title) ? "Internship" : "Full-time" },
      description: j.body, lists: [], additional: "",
      salaryRange: j.salary ? { min: j.salary.min, max: j.salary.max, currency: "USD", interval: "per-year-salary" } : undefined,
    })));
  };
}
