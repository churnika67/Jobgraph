import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { CATEGORY_LABEL, Category, JobSummary, LEVEL_LABEL, Level, Q, SavedSearch, ago, gql } from "../api";
import { useSession } from "../auth";
import { JobCard } from "../components/JobCard";
import { JobDetail } from "../components/JobDetail";

interface Result {
  parser: string;
  filter: Record<string, unknown>;
  elsewhere?: { name: string; url: string } | null;
  lookupName?: string | null;
  jobs: { totalCount: number; pageInfo: { endCursor: string | null; hasNextPage: boolean }; edges: { node: JobSummary }[] };
}

const LEVELS: Level[] = ["INTERN", "ENTRY", "MID", "SENIOR", "MANAGER"];
const CATEGORIES: Category[] = ["ENGINEERING", "DATA_AI", "PRODUCT", "DESIGN", "SALES_MARKETING", "OPERATIONS"];
const POSTED: [string, string][] = [["", "Any time"], ["1", "Past 24 hours"], ["7", "Past week"], ["30", "Past month"]];
const PAY: [string, string][] = [["", "Any salary"], ["80000", "$80K+"], ["120000", "$120K+"], ["150000", "$150K+"], ["200000", "$200K+"]];

export function JobsPage() {
  const { token, me } = useSession();
  const canRank = me?.role === "CANDIDATE" && !!me.resume;
  const [params, setParams] = useSearchParams();
  const [result, setResult] = useState<Result | null>(null);
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // A company JobGraph hasn't imported yet: looked up on the public job feeds, once per search.
  const [lookup, setLookup] = useState<{ q: string; name: string; state: "checking" | "found" | "none"; jobs?: number; company?: string } | null>(null);
  // "Alert me": saves this search so new matching jobs arrive as notifications after each daily import.
  const [alert, setAlert] = useState<{ q: string; elig: boolean; state: "saving" | "on" | "error"; message?: string } | null>(null);
  const [stats, setStats] = useState<{ openJobs: number; companies: number; lastImportAt: string | null } | null>(null);

  const q = params.get("q") ?? "";
  const levels = (params.get("level")?.split(",").filter(Boolean) ?? []) as Level[];
  const categories = (params.get("cat")?.split(",").filter(Boolean) ?? []) as Category[];
  const selected = params.get("job");

  const filter = useMemo(() => ({
    levels: levels.length ? levels : null,
    categories: categories.length ? categories : null,
    remote: params.get("remote") === "1" ? true : null,
    minSalary: params.get("pay") ? Number(params.get("pay")) : null,
    postedWithinDays: params.get("posted") ? Number(params.get("posted")) : null,
    easyApplyOnly: params.get("easy") === "1" ? true : null,
    location: params.get("loc") || null,
    eligibleOnly: params.get("elig") === "1" ? true : null,
    hideStale: params.get("fresh") === "1" ? true : null,
    sponsorsH1b: params.get("h1b") === "1" ? true : null,
  }), [params]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    next.delete("job");
    setParams(next);
  };
  const toggleList = (key: string, list: string[], v: string) => set(key, (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]).join(",") || null);

  async function saveAlert() {
    if (!token) return;
    const elig = filter.eligibleOnly === true;
    setAlert({ q, elig, state: "saving" });
    try {
      const d = await gql<{ saveSearch: SavedSearch }>(Q.saveSearch, { q, e: elig }, token);
      setAlert({ q, elig, state: "on", message: `Alert on. You'll get a notification when new jobs match${elig ? " that you can get" : ""}.` });
      void d;
    } catch (e) {
      setAlert({ q, elig, state: "error", message: e instanceof Error ? e.message : "Couldn't save the alert" });
    }
  }
  const alertHere = alert && alert.q === q && alert.elig === (filter.eligibleOnly === true) ? alert : null;

  async function load(after: string | null) {
    setLoading(true);
    setError(null);
    try {
      const d = await gql<{ searchJobs: Result }>(Q.search, { q, filter, sort: params.get("sort") || null, after }, token);
      setResult(d.searchJobs);
      const name = d.searchJobs.lookupName;
      if (!after && name && lookup?.q !== q) void findCompany(name);
      const page = d.searchJobs.jobs.edges.map((e) => e.node);
      setJobs((prev) => (after ? [...prev, ...page] : page));
      if (!after && !params.get("job") && page[0] && window.innerWidth > 900) {
        const next = new URLSearchParams(params);
        next.set("job", page[0].id);
        setParams(next, { replace: true });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Search failed");
    } finally {
      setLoading(false);
    }
  }

  async function findCompany(name: string) {
    setLookup({ q, name, state: "checking" });
    try {
      const d = await gql<{ lookupCompany: { status: string; jobs: number; company: { name: string } | null } }>(Q.lookup, { q }, token);
      const r = d.lookupCompany;
      setLookup({ q, name, state: r.status === "FOUND" ? "found" : "none", jobs: r.jobs, company: r.company?.name });
      if (r.status === "FOUND") void load(null);
    } catch {
      setLookup({ q, name, state: "none" });
    }
  }

  useEffect(() => { load(null); }, [q, filter, params.get("sort"), token]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { gql<{ stats: typeof stats }>(Q.stats).then((d) => setStats(d.stats)).catch(() => {}); }, []);

  // j / k move through the results, like an inbox.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement).tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key !== "j" && e.key !== "k") return;
      const i = jobs.findIndex((j) => j.id === selected);
      const next = jobs[Math.max(0, Math.min(jobs.length - 1, i + (e.key === "j" ? 1 : -1)))];
      if (next) {
        select(next.id);
        document.querySelector(`[data-job-id="${next.id}"]`)?.scrollIntoView({ block: "nearest" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const select = (id: string) => {
    const next = new URLSearchParams(params);
    next.set("job", id);
    setParams(next);
  };
  const understood = result
    ? Object.entries(result.filter).filter(([, v]) => v != null && !(Array.isArray(v) && !v.length))
    : [];

  return (
    <div className="jobs-page">
      {!q && stats && (
        <div className="hero">
          <h1>Jobs you can <em>actually get</em>.</h1>
          <div className="hero-stats">
            <div><b>{stats.openJobs.toLocaleString()}</b><span>open tech jobs</span></div>
            <div><b>{stats.companies}</b><span>companies' own sites</span></div>
            <div><b>4</b><span>checks on every job</span></div>
          </div>
        </div>
      )}
      <div className="filters" role="toolbar" aria-label="Filters">
        <p className="group">Can I get it?</p>
        {me?.role === "CANDIDATE" && (
          <button className={params.get("elig") === "1" ? "chip on elig" : "chip elig"} aria-pressed={params.get("elig") === "1"}
            title="Hide jobs whose posting rules you out: sponsorship, citizenship, clearance, graduation date or experience"
            onClick={() => set("elig", params.get("elig") === "1" ? null : "1")}>Jobs I can get</button>
        )}
        <button className={params.get("h1b") === "1" ? "chip on" : "chip"} aria-pressed={params.get("h1b") === "1"}
          title="Only companies that filed at least 5 H-1B applications for this kind of role last year"
          onClick={() => set("h1b", params.get("h1b") === "1" ? null : "1")}>H-1B sponsors</button>
        <button className={params.get("fresh") === "1" ? "chip on" : "chip"} aria-pressed={params.get("fresh") === "1"}
          title="Hide talent pools and jobs that have been up for more than 6 months"
          onClick={() => set("fresh", params.get("fresh") === "1" ? null : "1")}>Hide stale</button>
        <p className="group">Role</p>
        <Dropdown label={levels.length ? levels.map((l) => LEVEL_LABEL[l]).join(", ") : "Experience level"} active={!!levels.length}>
          {LEVELS.map((l) => (
            <label key={l} className="check"><input type="checkbox" checked={levels.includes(l)} onChange={() => toggleList("level", levels, l)} />{LEVEL_LABEL[l]}</label>
          ))}
        </Dropdown>
        <Dropdown label={categories.length ? categories.map((c) => CATEGORY_LABEL[c]).join(", ") : "Job family"} active={!!categories.length}>
          {CATEGORIES.map((c) => (
            <label key={c} className="check"><input type="checkbox" checked={categories.includes(c)} onChange={() => toggleList("cat", categories, c)} />{CATEGORY_LABEL[c]}</label>
          ))}
        </Dropdown>
        <p className="group">Pay and place</p>
        <select aria-label="Salary" value={params.get("pay") ?? ""} onChange={(e) => set("pay", e.target.value)} className={params.get("pay") ? "active" : ""}>
          {PAY.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <button className={params.get("remote") === "1" ? "chip on" : "chip"} aria-pressed={params.get("remote") === "1"} onClick={() => set("remote", params.get("remote") === "1" ? null : "1")}>Remote</button>
        <input className="loc" aria-label="Location" placeholder="City or state, then Enter" defaultValue={params.get("loc") ?? ""}
          onKeyDown={(e) => { if (e.key === "Enter") set("loc", (e.target as HTMLInputElement).value.trim() || null); }} />
        <p className="group">More</p>
        <select aria-label="Date posted" value={params.get("posted") ?? ""} onChange={(e) => set("posted", e.target.value)} className={params.get("posted") ? "active" : ""}>
          {POSTED.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <button className={params.get("easy") === "1" ? "chip on" : "chip"} aria-pressed={params.get("easy") === "1"} onClick={() => set("easy", params.get("easy") === "1" ? null : "1")}>Easy Apply</button>
        {(levels.length || categories.length || params.get("remote") || params.get("pay") || params.get("posted") || params.get("easy") || params.get("loc") || params.get("elig") || params.get("fresh") || params.get("h1b")) ? (
          <button className="link" onClick={() => setParams(q ? { q } : {})}>Reset filters</button>
        ) : null}
        <p className="muted small" style={{ margin: "14px 2px 0" }}>Bars on each job: <b>fit</b>, <b>rules</b>, <b>visa</b>, <b>live</b>. Keys: <kbd>j</kbd> <kbd>k</kbd> move, <kbd>/</kbd> search.</p>
      </div>

      <div className="split">
        <section className="results" aria-label="Results">
          <div className="results-head">
            {result ? (
              <>
                <strong>{result.jobs.totalCount.toLocaleString()} {q ? `results for “${q}”` : "open jobs"}</strong>
                {q && understood.length > 0 && (
                  <p className="muted small" data-testid="understood">Understood as {understood.map(([k, v]) => <code key={k}>{`${k}: ${Array.isArray(v) ? v.join("/") : typeof v === "object" ? (v as { name: string }).name : v}`}</code>)}</p>
                )}
                {!q && stats && (
                  <p className="muted small">Real jobs from {stats.companies} companies' career sites{stats.lastImportAt ? `, refreshed ${ago(stats.lastImportAt)}` : ""}.</p>
                )}
              </>
            ) : <strong>Searching…</strong>}
            {q && me?.role === "CANDIDATE" && (
              <button type="button" className={`small-btn ${alertHere?.state === "on" ? "" : "ghost"}`} data-testid="alert-me"
                onClick={saveAlert} disabled={alertHere?.state === "saving" || alertHere?.state === "on"}
                title="Get a notification when new jobs match this search">
                {alertHere?.state === "on" ? "Alert on" : alertHere?.state === "saving" ? "Saving…" : "Alert me"}
              </button>
            )}
            {(q || canRank) && (
              <select aria-label="Sort" value={params.get("sort") ?? ""} onChange={(e) => set("sort", e.target.value)}>
                <option value="">{q ? "Most relevant" : "Most recent"}</option>
                {q && <option value="NEWEST">Most recent</option>}
                {canRank && <option value="BEST_MATCH">Best match for my resume</option>}
              </select>
            )}
          </div>
          {result?.elsewhere && (
            <div className="elsewhere" role="note">
              <b>{result.elsewhere.name} posts its jobs only on its own careers site.</b>{" "}
              <a href={result.elsewhere.url} target="_blank" rel="noopener noreferrer">Search {result.elsewhere.name} careers ↗</a>
              <span className="muted small"> Below: similar roles at companies JobGraph covers.</span>
            </div>
          )}
          {lookup?.q === q && (
            <div className="elsewhere" role="status" data-testid="lookup">
              {lookup.state === "checking" && <b>Checking {lookup.name}'s careers page for open jobs…</b>}
              {lookup.state === "found" && <b>Added {lookup.company}: {lookup.jobs} open tech jobs from its careers page.</b>}
              {lookup.state === "none" && <span>No public job feed found for “{lookup.name}”.{" "}
                <a href={`https://www.google.com/search?q=${encodeURIComponent(`${lookup.name} careers jobs`)}`} target="_blank" rel="noopener noreferrer">Find {lookup.name}'s careers page ↗</a>
                <span className="muted small"> Below: the closest matches JobGraph has.</span></span>}
            </div>
          )}
          {alertHere?.message && (
            <p className={`small pad ${alertHere.state === "error" ? "error" : "muted"}`} role="status" data-testid="alert-status">
              {alertHere.message} {alertHere.state === "on" && <a href="/saved">Manage alerts</a>}
            </p>
          )}
          {error && <p className="error pad" role="alert">{error}</p>}
          {result && jobs.length === 0 && !loading && (
            <div className="empty-state"><p>No jobs match. Try fewer filters or different words.</p></div>
          )}
          <ul className="job-list">
            {jobs.map((j) => <JobCard key={j.id} job={j} active={j.id === selected} onSelect={() => select(j.id)} />)}
          </ul>
          {result?.jobs.pageInfo.hasNextPage && (
            <button className="btn ghost wide" disabled={loading} onClick={() => load(result.jobs.pageInfo.endCursor)}>{loading ? "Loading…" : "Show more jobs"}</button>
          )}
        </section>
        <section className={selected ? "detail-pane open" : "detail-pane"} aria-label="Job details">
          {selected ? (
            <>
              <button className="link back" onClick={() => set("job", null)}>← Back to results</button>
              <JobDetail id={selected} onChange={(p) => setJobs((all) => all.map((j) => (j.id === p.id ? { ...j, ...p } : j)))} />
            </>
          ) : <div className="empty-state"><p>Select a job to see the details.</p></div>}
        </section>
      </div>
    </div>
  );
}

function Dropdown({ label, active, children }: { label: string; active: boolean; children: React.ReactNode }) {
  return (
    <details className={active ? "dd active" : "dd"}>
      <summary>{label}</summary>
      <div className="dd-body">{children}</div>
    </details>
  );
}
