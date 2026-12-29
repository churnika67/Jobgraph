import { useEffect, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { JobSummary, Q, SavedSearch, gql } from "../api";
import { useSession } from "../auth";
import { JobCard } from "../components/JobCard";

export function SavedPage() {
  const { me, token, loading } = useSession();
  const nav = useNavigate();
  const [jobs, setJobs] = useState<JobSummary[] | null>(null);
  const [searches, setSearches] = useState<SavedSearch[] | null>(null);
  useEffect(() => {
    if (!token) return;
    gql<{ me: { savedJobs: JobSummary[] } }>(Q.saved, {}, token).then((d) => setJobs(d.me.savedJobs));
    gql<{ me: { savedSearches: SavedSearch[] } }>(Q.savedSearches, {}, token).then((d) => setSearches(d.me.savedSearches)).catch(() => setSearches([]));
  }, [token]);
  if (!me) return loading ? null : <Navigate to="/login?next=/saved" />;

  async function remove(id: string) {
    setSearches((s) => s?.filter((x) => x.id !== id) ?? null);
    await gql(Q.deleteSearch, { id }, token);
  }
  const href = (s: SavedSearch) => `/?q=${encodeURIComponent(s.query)}${s.eligibleOnly ? "&elig=1" : ""}`;

  return (
    <div className="narrow">
      <div className="page-head"><h1>Saved</h1></div>
      <h2 className="section-title">Job alerts</h2>
      {searches?.length === 0 && (
        <div className="card empty-state"><p>No alerts yet. Search for something, then press <b>Alert me</b>. After each daily refresh, new matching jobs show up in your notifications.</p></div>
      )}
      {!!searches?.length && (
        <ul className="card alert-list" data-testid="alerts">
          {searches.map((s) => (
            <li key={s.id}>
              <div>
                <Link to={href(s)}><b>{s.query}</b></Link>
                {s.eligibleOnly && <span className="tag">Only jobs I can get</span>}
                <p className="muted small">{s.matches.toLocaleString()} open now{s.newThisWeek ? ` · ${s.newThisWeek} new this week` : ""}</p>
              </div>
              <button type="button" className="small-btn ghost" onClick={() => remove(s.id)} aria-label={`Delete alert for ${s.query}`}>Delete</button>
            </li>
          ))}
        </ul>
      )}
      <h2 className="section-title">Saved jobs</h2>
      {jobs?.length === 0 && <div className="card empty-state"><p>Nothing saved yet. Press Save on any job to keep it here. <Link to="/">Browse jobs</Link></p></div>}
      {!!jobs?.length && <ul className="job-list card">{jobs.map((j) => <JobCard key={j.id} job={j} onSelect={() => nav(`/jobs/${j.id}`)} />)}</ul>}
    </div>
  );
}
