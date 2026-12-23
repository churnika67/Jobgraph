import { FormEvent, useState } from "react";
import { Application, Job, Q, gql, money } from "../api";

interface Props {
  token: string;
  apps: Application[];
  onApplied: (a: Application) => void;
}
interface Result {
  parser: string;
  filter: Record<string, string | number | boolean | null>;
  jobs: { totalCount: number; pageInfo: { endCursor: string | null; hasNextPage: boolean }; edges: { node: Job }[] };
}

const EXAMPLES = ["remote python jobs over 150k", "data engineer in New York", "react jobs in Austin"];

export function Search({ token, apps, onApplied }: Props) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const applied = new Set(apps.map((a) => a.job.id));

  async function run(q: string, after: string | null = null) {
    setBusy(true);
    setError(null);
    try {
      const d = await gql<{ searchJobs: Result }>(Q.search, { q, after }, token);
      setResult(d.searchJobs);
      const page = d.searchJobs.jobs.edges.map((e) => e.node);
      setJobs((prev) => (after ? [...prev, ...page] : page));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Search failed");
    } finally {
      setBusy(false);
    }
  }

  async function apply(job: Job) {
    try {
      const d = await gql<{ applyToJob: Application }>(Q.apply, { id: job.id }, token);
      onApplied(d.applyToJob);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not apply");
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (query.trim()) run(query.trim());
  };
  const filterChips = result ? Object.entries(result.filter).filter(([, v]) => v !== null) : [];

  return (
    <section className="panel" aria-label="Job search">
      <form onSubmit={submit} className="searchbar">
        <input
          aria-label="Search jobs"
          placeholder="Try: remote python jobs over 150k"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button disabled={busy}>Search</button>
      </form>
      <div className="examples">
        {EXAMPLES.map((ex) => (
          <button key={ex} className="chip" onClick={() => { setQuery(ex); run(ex); }}>
            {ex}
          </button>
        ))}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {result && (
        <p className="muted small" data-testid="understood">
          Understood as{" "}
          {filterChips.length ? filterChips.map(([k, v]) => <code key={k}>{`${k}: ${v}`}</code>) : <code>any job</code>} ·{" "}
          {result.jobs.totalCount} jobs · parser: {result.parser}
        </p>
      )}
      <ul className="jobs">
        {jobs.map((j) => (
          <li key={j.id} className="job" data-job-id={j.id}>
            <div className="job-main">
              <strong>{j.title}</strong>
              <span className="muted">
                {j.company.name} · {j.remote ? "Remote" : j.location} · {money(j.salaryMin)}–{money(j.salaryMax)}
              </span>
              <span className="skills">{j.skills.map((s) => <em key={s}>{s}</em>)}</span>
            </div>
            {j.matchScore !== null && (
              <span className="score" title="Share of the job's skills you have">
                {Math.round(j.matchScore * 100)}% match
              </span>
            )}
            {applied.has(j.id) || j.myStatus ? (
              <span className="tag">Applied</span>
            ) : (
              <button onClick={() => apply(j)}>Apply</button>
            )}
          </li>
        ))}
      </ul>
      {result?.jobs.pageInfo.hasNextPage && (
        <button className="ghost" disabled={busy} onClick={() => run(query, result.jobs.pageInfo.endCursor)}>
          Load more
        </button>
      )}
    </section>
  );
}
