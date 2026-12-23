import { useEffect, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { JobSummary, Q, gql } from "../api";
import { useSession } from "../auth";
import { JobCard } from "../components/JobCard";

export function SavedPage() {
  const { me, token, loading } = useSession();
  const nav = useNavigate();
  const [jobs, setJobs] = useState<JobSummary[] | null>(null);
  useEffect(() => { if (token) gql<{ me: { savedJobs: JobSummary[] } }>(Q.saved, {}, token).then((d) => setJobs(d.me.savedJobs)); }, [token]);
  if (!me) return loading ? null : <Navigate to="/login?next=/saved" />;
  return (
    <div className="narrow">
      <div className="page-head"><h1>Saved jobs</h1></div>
      {jobs?.length === 0 && <div className="card empty-state"><p>Nothing saved yet. Press Save on any job to keep it here. <Link to="/">Browse jobs</Link></p></div>}
      <ul className="job-list card">{jobs?.map((j) => <JobCard key={j.id} job={j} onSelect={() => nav(`/jobs/${j.id}`)} />)}</ul>
    </div>
  );
}
