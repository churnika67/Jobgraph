import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Application, CATEGORY_LABEL, Job, LEVEL_LABEL, Q, STATUS_LABEL, VERDICT_LABEL, ago, gql, salary } from "../api";
import { useSession } from "../auth";
import { CompanyLogo } from "./CompanyLogo";
import { Answers } from "./Signals";

const ICON = { PASS: "✓", WARN: "!", FAIL: "✕", UNKNOWN: "?" } as const;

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
        {job.employmentType && job.employmentType !== LEVEL_LABEL[job.level] && <span className="pill">{job.employmentType}</span>}
        <span className="pill">{CATEGORY_LABEL[job.category]}</span>
        {job.department && ![LEVEL_LABEL[job.level], job.employmentType].includes(job.department) && <span className="pill">{job.department}</span>}
      </div>

      {job.eligibility ? (
        <section className={`elig-box v-${job.eligibility.verdict.toLowerCase()}`} aria-label="Can you get this job?">
          <h2>{VERDICT_LABEL[job.eligibility.verdict]}</h2>
          {(!job.eligibility.checks?.length || job.eligibility.verdict === "ELIGIBLE") && <p>{job.eligibility.summary}</p>}
          {job.eligibility.checks && job.eligibility.checks.length > 0 && (
            <ul className="checks">
              {job.eligibility.checks.map((c, i) => (
                <li key={i} className={c.outcome.toLowerCase()}>
                  <span className="icon-dot" aria-hidden="true">{ICON[c.outcome]}</span>
                  <div>
                    <p>{c.message}</p>
                    <blockquote>“{c.quote}”</blockquote>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {job.eligibility.verdict === "NEEDS_PROFILE" && <p className="small"><Link to="/profile#eligibility">Add your work authorization, graduation date and experience</Link> so every job gets a verdict.</p>}
          <p className="muted small">Read from the posting by JobGraph. Rules can change, so confirm anything important with the recruiter.</p>
        </section>
      ) : job.requirements.length > 0 && (
        <section className="elig-box rule" aria-label="Rules in this posting">
          <h2>Rules in this posting</h2>
          <ul className="checks">
            {job.requirements.map((r, i) => (
              <li key={i} className="unknown"><span className="icon-dot" aria-hidden="true">•</span><div><p><b>{r.label}</b></p><blockquote>“{r.quote}”</blockquote></div></li>
            ))}
          </ul>
          {!me && <p className="small"><Link to="/signup">Create a free account</Link> to see whether these rule you out.</p>}
        </section>
      )}

      <Answers job={job} />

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

      {!job.easyApply && job.freshness && (
        <p className={`fresh-line ${job.freshness.level.toLowerCase()}`}>
          <b>{job.freshness.label}.</b> {job.freshness.detail}
          {job.freshness.lastCheckedAt && <> Still {job.company.source === "adzuna" ? "listed on Adzuna" : `on ${job.company.name}'s careers site`}, checked {ago(job.freshness.lastCheckedAt)}.</>}
          {job.freshness.quote && job.freshness.quote !== job.title && <blockquote>“{job.freshness.quote}”</blockquote>}
        </p>
      )}

      {!job.easyApply && job.sponsorship?.summary && (
        <section className="sponsor-box" aria-label="Visa sponsorship history">
          <h2>Visa sponsorship history</h2>
          <p>{job.sponsorship.summary}</p>
          {job.sponsorship.similar.medianWage && job.sponsorship.similar.filings > 0 && (
            <p className="muted small">Median offered wage on those filings: ${Math.round(job.sponsorship.similar.medianWage / 1000)}K a year.</p>
          )}
          <p className="muted small">
            From certified H-1B Labor Condition Applications (US Department of Labor){job.sponsorship.employerNames?.length ? `, filed as ${job.sponsorship.employerNames.join(" and ")}` : ""}.
            A filing is the first step of an H-1B, not a guarantee.
          </p>
        </section>
      )}

      {isCandidate && (job.skills.length > 0 || job.fit) && (
        <section className="match-box" aria-label="How you match">
          <h2>How you match</h2>
          {job.fit && (
            <div className="fit-line">
              <p><b>{job.fit.label}.</b> This job is in the top {job.fit.top}% of open jobs for your resume.</p>
              {job.fit.reason && <blockquote className="quote">Closest part of your resume: “{job.fit.reason}”</blockquote>}
            </div>
          )}
          {job.skills.length > 0 && <p className="muted small">{matched.length} of {job.skills.length} skills in this job appear in your profile or resume.</p>}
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
