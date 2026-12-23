import { FormEvent, useEffect, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import { LEVEL_LABEL, Level, NEXT, Q, STATUSES, STATUS_LABEL, Status, ago, gql, openResume, salary } from "../api";
import { useSession } from "../auth";

interface MyJob { id: string; title: string; location: string; remote: boolean; level: Level; status: "OPEN" | "CLOSED"; postedAt: string; applicationCount: number; salaryMin: number | null; salaryMax: number | null }

function useEmployer() {
  const s = useSession();
  const redirect = !s.loading && (!s.me ? <Navigate to="/login?next=/employer" /> : s.me.role !== "EMPLOYER" ? <Navigate to="/" /> : null);
  return { ...s, redirect };
}

export function EmployerDashboard() {
  const { me, token, redirect, pulse } = useEmployer();
  const [jobs, setJobs] = useState<MyJob[] | null>(null);
  useEffect(() => { if (token && me?.role === "EMPLOYER") gql<{ myJobs: MyJob[] }>(Q.myJobs, {}, token).then((d) => setJobs(d.myJobs)); }, [token, me?.role, pulse]);
  if (redirect) return redirect;
  if (!me) return null;
  const open = jobs?.filter((j) => j.status === "OPEN") ?? [];
  const total = jobs?.reduce((n, j) => n + j.applicationCount, 0) ?? 0;
  return (
    <div className="narrow">
      <div className="page-head row">
        <div>
          <h1>Hiring at {me.company?.name}</h1>
          <p className="muted">{open.length} open jobs · {total} applicants in total</p>
        </div>
        <Link className="btn" to="/employer/new">Post a job</Link>
      </div>
      {jobs?.length === 0 && <div className="card empty-state"><p>You haven't posted a job yet. Jobs you post get Easy Apply, so candidates apply with their profile and resume and you review them here.</p></div>}
      <ul className="card list">
        {jobs?.map((j) => (
          <li key={j.id} className="list-row">
            <div>
              <Link to={`/employer/jobs/${j.id}`} className="job-title">{j.title}</Link>
              <p className="muted small">{j.location}{j.remote ? " (Remote)" : ""} · {LEVEL_LABEL[j.level]}{salary(j) ? ` · ${salary(j)}` : ""} · posted {ago(j.postedAt)}</p>
            </div>
            <div className="row-end">
              {j.status === "CLOSED" ? <span className="pill">Closed</span> : <Link to={`/jobs/${j.id}`} className="small">View posting</Link>}
              <Link className="btn ghost" to={`/employer/jobs/${j.id}`}>{j.applicationCount} {j.applicationCount === 1 ? "applicant" : "applicants"}</Link>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function PostJobPage() {
  const { token, redirect, toast } = useEmployer();
  const nav = useNavigate();
  const [f, setF] = useState({ title: "", location: "", remote: false, level: "ENTRY" as Level, employmentType: "Full-time", department: "", salaryMin: "", salaryMax: "", description: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (redirect) return redirect;
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setF({ ...f, [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const input = { ...f, salaryMin: f.salaryMin ? Number(f.salaryMin) : null, salaryMax: f.salaryMax ? Number(f.salaryMax) : null };
      const d = await gql<{ postJob: { id: string } }>(Q.postJob, { input }, token);
      toast("Your job is live.");
      nav(`/jobs/${d.postJob.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not post");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="narrow">
      <form className="card form" onSubmit={submit}>
        <h1>Post a job</h1>
        <label>Job title<input required value={f.title} onChange={set("title")} placeholder="e.g. Software Engineer, New Grad" /></label>
        <div className="two">
          <label>Location<input required value={f.location} onChange={set("location")} placeholder="e.g. New York, NY" /></label>
          <label>Experience level
            <select value={f.level} onChange={set("level")}>{(Object.keys(LEVEL_LABEL) as Level[]).map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}</select>
          </label>
        </div>
        <label className="check"><input type="checkbox" checked={f.remote} onChange={set("remote")} />Remote</label>
        <div className="two">
          <label>Employment type
            <select value={f.employmentType} onChange={set("employmentType")}>{["Full-time", "Part-time", "Contract", "Internship"].map((t) => <option key={t}>{t}</option>)}</select>
          </label>
          <label>Team (optional)<input value={f.department} onChange={set("department")} placeholder="e.g. Platform" /></label>
        </div>
        <div className="two">
          <label>Salary from (USD/yr, optional)<input type="number" min={0} value={f.salaryMin} onChange={set("salaryMin")} /></label>
          <label>Salary to (USD/yr, optional)<input type="number" min={0} value={f.salaryMax} onChange={set("salaryMax")} /></label>
        </div>
        <label>Description
          <textarea required rows={12} value={f.description} onChange={set("description")}
            placeholder={"What the role is, what they'll do and what you look for.\n\nLines that start with - become bullet points."} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="modal-actions">
          <Link to="/employer" className="btn ghost">Cancel</Link>
          <button className="btn" disabled={busy}>{busy ? "Posting…" : "Post job"}</button>
        </div>
      </form>
    </div>
  );
}

interface Applicant {
  id: string; status: Status; notes: string; appliedAt: string;
  candidate: { id: string; name: string; email: string; headline: string; location: string; skills: string[]; hasResume: boolean; resumeText: string | null };
}
interface JobInfo { id: string; title: string; location: string; status: "OPEN" | "CLOSED"; applicationCount: number }

export function ApplicantsPage() {
  const { id } = useParams();
  const { token, redirect, toast, pulse } = useEmployer();
  const [job, setJob] = useState<JobInfo | null>(null);
  const [apps, setApps] = useState<Applicant[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    gql<{ job: JobInfo; applicants: Applicant[] }>(Q.applicants, { id }, token)
      .then((d) => { setJob(d.job); setApps(d.applicants); setSelected((s) => s ?? d.applicants[0]?.id ?? null); })
      .catch((e) => setError(e.message));
  }, [id, token, pulse]);

  if (redirect) return redirect;
  if (error) return <div className="narrow empty-state"><p>{error}</p></div>;
  if (!job || !apps) return <div className="narrow"><div className="skeleton tall" /></div>;

  const current = apps.find((a) => a.id === selected) ?? null;
  async function move(a: Applicant, s: Status) {
    try {
      await gql(Q.move, { id: a.id, s }, token);
      setApps((p) => p!.map((x) => (x.id === a.id ? { ...x, status: s } : x)));
      toast(`${a.candidate.name} moved to ${STATUS_LABEL[s]}. They've been notified.`);
    } catch (e) { toast(e instanceof Error ? e.message : "Could not move"); }
  }
  async function close() {
    if (!window.confirm("Close this job? It stops taking applications.")) return;
    await gql(Q.closeJob, { id: job!.id }, token);
    setJob({ ...job!, status: "CLOSED" });
  }

  return (
    <div className="wide">
      <div className="page-head row">
        <div>
          <Link to="/employer" className="small">← All jobs</Link>
          <h1>{job.title}</h1>
          <p className="muted">{job.location} · {apps.length} {apps.length === 1 ? "applicant" : "applicants"} · {job.status === "OPEN" ? "Open" : "Closed"}</p>
        </div>
        {job.status === "OPEN" && <button className="btn ghost" onClick={close}>Close job</button>}
      </div>
      {apps.length === 0 ? <div className="card empty-state"><p>No applicants yet. You'll get a notification the moment someone applies.</p></div> : (
        <div className="split applicants">
          <div className="results">
            {STATUSES.map((s) => {
              const group = apps.filter((a) => a.status === s);
              if (!group.length) return null;
              return (
                <section key={s}>
                  <h2 className="group-head">{STATUS_LABEL[s]} · {group.length}</h2>
                  <ul className="job-list">
                    {group.map((a) => (
                      <li key={a.id} className={a.id === selected ? "job-card active" : "job-card"}>
                        <button className="job-card-btn" onClick={() => setSelected(a.id)}>
                          <span className="avatar">{a.candidate.name.charAt(0)}</span>
                          <div className="job-card-main">
                            <strong>{a.candidate.name}</strong>
                            <span className="muted small">{a.candidate.headline || "No headline"}</span>
                            <span className="muted small">Applied {ago(a.appliedAt)}</span>
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
          {current && (
            <article className="detail">
              <div className="detail-head">
                <span className="avatar big">{current.candidate.name.charAt(0)}</span>
                <div>
                  <h1>{current.candidate.name}</h1>
                  <p>{current.candidate.headline}</p>
                  <p className="muted small">{current.candidate.location && <>{current.candidate.location} · </>}<a href={`mailto:${current.candidate.email}`}>{current.candidate.email}</a></p>
                </div>
              </div>
              <div className="actions-row">
                <span className="pill">{STATUS_LABEL[current.status]}</span>
                {NEXT[current.status].map((n) => (
                  <button key={n} className={n === "REJECTED" ? "btn ghost" : "btn"} onClick={() => move(current, n)}>
                    {n === "INTERVIEW" ? "Move to interview" : n === "OFFER" ? "Make offer" : "Reject"}
                  </button>
                ))}
                {current.candidate.hasResume && (
                  <button className="btn ghost" onClick={() => openResume(`/files/resume/${current.candidate.id}`, token!).catch((e) => toast(e.message))}>Open resume</button>
                )}
              </div>
              {current.notes && <section><h2>Their note</h2><p className="pre">{current.notes}</p></section>}
              {current.candidate.skills.length > 0 && (
                <section><h2>Skills</h2><div className="skill-list">{current.candidate.skills.map((s) => <span key={s} className="skill">{s}</span>)}</div></section>
              )}
              {current.candidate.resumeText && <section><h2>Resume</h2><pre className="resume-text">{current.candidate.resumeText}</pre></section>}
            </article>
          )}
        </div>
      )}
    </div>
  );
}
