import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Application, CATEGORY_LABEL, Job, LEVEL_LABEL, Q, STATUS_LABEL, ago, gql, salary } from "../api";
import { useSession } from "../auth";
import { CompanyLogo } from "./CompanyLogo";

interface Props {
  id: string;
  /** Called after save, apply or track, so a list can update its card. */
  onChange?: (job: Partial<Job> & { id: string }) => void;
  full?: boolean;
}

export function JobDetail({ id, onChange, full }: Props) {
  const { token, me, toast, pulse } = useSession();
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let stale = false;
    setError(null);
    gql<{ job: Job | null }>(Q.job, { id }, token)
      .then((d) => { if (!stale) { if (d.job) setJob(d.job); else setError("This job no longer exists."); } })
      .catch((e) => !stale && setError(e.message));
    return () => { stale = true; };
  }, [id, token, pulse]);

  if (error) return <div className="detail empty-state"><p>{error}</p></div>;
  if (!job || job.id !== id) return <div className="detail"><div className="skeleton tall" /><div className="skeleton" /><div className="skeleton" /></div>;

  const update = (patch: Partial<Job>) => {
    const next = { ...job, ...patch };
    setJob(next);
    onChange?.({ id: job.id, ...patch });
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } catch (e) { toast(e instanceof Error ? e.message : "Something went wrong"); } finally { setBusy(false); }
  };
  const toggleSave = () => run(async () => {
    const d = await gql<{ saveJob?: { saved: boolean }; unsaveJob?: { saved: boolean } }>(job.saved ? Q.unsave : Q.save, { id: job.id }, token);
    update({ saved: (d.saveJob ?? d.unsaveJob)!.saved });
  });
  const track = () => run(async () => {
    const d = await gql<{ trackApplication: Application }>(Q.track, { id: job.id }, token);
    update({ myApplication: { id: d.trackApplication.id, status: d.trackApplication.status, kind: "TRACKED" } });
    toast("Added to My jobs. Move it along as you hear back.", "/applications");
  });

  const pay = salary(job);
  const matched = job.skills.filter((s) => !job.missingSkills.includes(s));
  const isCandidate = me?.role === "CANDIDATE";
  const ownsJob = me?.role === "EMPLOYER" && me.company?.id === job.company.id;

  return (
    <article className={full ? "detail full" : "detail"} aria-label={job.title}>
      <div className="detail-head">
        <CompanyLogo name={job.company.name} size={56} />
        <div>
          <Link to={`/companies/${job.company.slug}`} className="company-link">{job.company.name}</Link>
          <h1>{full ? job.title : <Link to={`/jobs/${job.id}`}>{job.title}</Link>}</h1>
          <p className="muted">
            {job.location}{job.remote && !/remote/i.test(job.location) ? " (Remote)" : ""} · {ago(job.postedAt)} · {job.applicationCount} {job.applicationCount === 1 ? "applicant" : "applicants"} on JobGraph
          </p>
        </div>
      </div>
      <div className="facts">
        {pay && <span className="pill">{pay}</span>}
        <span className="pill">{LEVEL_LABEL[job.level]}</span>
        <span className="pill">{job.employmentType}</span>
        <span className="pill">{CATEGORY_LABEL[job.category]}</span>
        {job.department && <span className="pill">{job.department}</span>}
      </div>

      {job.status === "CLOSED" ? <p className="notice">This job is closed and no longer taking applications.</p> : (
        <div className="actions-row">
          {ownsJob ? (
            <Link className="btn" to={`/employer/jobs/${job.id}`}>View applicants</Link>
          ) : job.myApplication ? (
            <Link className="btn ghost" to="/applications">
              {job.myApplication.kind === "TRACKED" ? "Tracking" : "Applied"} · {STATUS_LABEL[job.myApplication.status]}
            </Link>
          ) : job.easyApply ? (
            me ? (isCandidate && <button className="btn" disabled={busy} onClick={() => setApplying(true)}>Easy Apply</button>)
              : <Link className="btn" to={`/login?next=/jobs/${job.id}`}>Sign in to Easy Apply</Link>
          ) : (
            <>
              <a className="btn" href={job.applyUrl ?? "#"} target="_blank" rel="noopener noreferrer">Apply on company site ↗</a>
              {isCandidate && <button className="btn ghost" disabled={busy} onClick={track}>I applied, track it</button>}
            </>
          )}
          {isCandidate && <button className="btn ghost" disabled={busy} onClick={toggleSave} aria-pressed={job.saved}>{job.saved ? "Saved" : "Save"}</button>}
          {!me && <Link className="btn ghost" to={`/login?next=/jobs/${job.id}`}>Save</Link>}
        </div>
      )}

      {isCandidate && job.skills.length > 0 && (
        <section className="match-box">
          <h2>How you match</h2>
          <p className="muted small">{matched.length} of {job.skills.length} skills in this job appear in your profile or resume.</p>
          <div className="skill-list">
            {matched.map((s) => <span key={s} className="skill have">✓ {s}</span>)}
            {job.missingSkills.map((s) => <span key={s} className="skill missing">{s}</span>)}
          </div>
          {!me?.resume && <p className="small"><Link to="/profile">Upload your resume</Link> for a better match.</p>}
        </section>
      )}

      <section>
        <h2>About the job</h2>
        <div className="description" dangerouslySetInnerHTML={{ __html: job.description }} />
      </section>
      {job.company.about && (
        <section className="about-company">
          <h2>About {job.company.name}</h2>
          <p>{job.company.about.length > 600 ? `${job.company.about.slice(0, 600)}…` : job.company.about}</p>
          <Link to={`/companies/${job.company.slug}`}>See all {job.company.openJobs} jobs at {job.company.name}</Link>
        </section>
      )}

      {applying && <EasyApply job={job} onClose={() => setApplying(false)} onDone={(a) => {
        setApplying(false);
        update({ myApplication: { id: a.id, status: a.status, kind: "EASY_APPLY" }, applicationCount: job.applicationCount + 1 });
        toast(`Application sent to ${job.company.name}.`, "/applications");
      }} />}
    </article>
  );
}

function EasyApply({ job, onClose, onDone }: { job: Job; onClose: () => void; onDone: (a: Application) => void }) {
  const { token, me } = useSession();
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const d = await gql<{ applyToJob: Application }>(Q.apply, { id: job.id, notes: notes || null }, token);
      onDone(d.applyToJob);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not apply");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={`Apply to ${job.company.name}`} onClick={(e) => e.stopPropagation()}>
        <h2>Apply to {job.company.name}</h2>
        <p className="muted">{job.title}</p>
        <div className="apply-who">
          <strong>{me?.name}</strong>
          <span className="muted">{me?.headline || "Add a headline on your profile"}</span>
          <span className="muted">{me?.email}</span>
        </div>
        {me?.resume ? (
          <p className="resume-line">Resume: <b>{me.resume.filename}</b> <Link to="/profile" className="small">Change</Link></p>
        ) : (
          <p className="notice">You need a resume to apply. <Link to="/profile">Upload one</Link>, then come back.</p>
        )}
        <label>
          Note to the hiring team (optional)
          <textarea rows={4} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Why this role, in a sentence or two" />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={busy || !me?.resume} onClick={send}>{busy ? "Sending…" : "Submit application"}</button>
        </div>
      </div>
    </div>
  );
}
