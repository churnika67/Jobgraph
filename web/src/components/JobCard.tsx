import { JobSummary, LEVEL_LABEL, STATUS_LABEL, VERDICT_LABEL, ago, salary } from "../api";
import { CompanyLogo } from "./CompanyLogo";
import { SignalStrip } from "./Signals";

export function JobCard({ job, active, onSelect }: { job: JobSummary; active?: boolean; onSelect: () => void }) {
  const pay = salary(job);
  return (
    <li className={active ? "job-card active" : "job-card"} data-job-id={job.id}>
      <button className="job-card-btn" onClick={onSelect} aria-current={active ? "true" : undefined}>
        <CompanyLogo name={job.company.name} size={40} />
        <div className="job-card-main">
          <strong className="job-title">{job.title}</strong>
          <span>{job.company.name}</span>
          <span className="muted">{job.location}{job.remote && !/remote/i.test(job.location) ? " (Remote)" : ""}</span>
          {job.eligibility ? (
            <span className={`verdict v-${job.eligibility.verdict.toLowerCase()}`} title={job.eligibility.summary}>
              {VERDICT_LABEL[job.eligibility.verdict]}{job.eligibility.verdict === "NOT_ELIGIBLE" || job.eligibility.verdict === "CHECK" ? `: ${short(job.eligibility.summary)}` : ""}
            </span>
          ) : job.requirements[0] && <span className="verdict rule">{job.requirements.slice(0, 2).map((r) => r.label).join(" · ")}</span>}
          <div className="meta">
            {pay && <span className="pill">{pay}</span>}
            {job.sponsorship && job.sponsorship.similar.filings >= 5 && !job.easyApply && (
              <span className="pill sponsor" title={`${job.sponsorship.similar.filings} H-1B applications for similar roles last year`}>H-1B sponsor</span>
            )}
            <span className="pill">{LEVEL_LABEL[job.level]}</span>
            {!job.fit && job.matchScore != null && <span className={`pill match ${job.matchScore >= 0.6 ? "high" : ""}`}>{Math.round(job.matchScore * 100)}% skills match</span>}
          </div>
          <span className="muted small">
            {job.myApplication ? <b className="applied">{job.myApplication.kind === "TRACKED" ? "Tracking" : "Applied"} · {STATUS_LABEL[job.myApplication.status]}</b> : ago(job.postedAt)}
            {job.easyApply && <span className="easy"> · Easy Apply</span>}
            {job.saved && " · Saved"}
            {job.freshness && job.freshness.level !== "ACTIVE" && !job.easyApply && (
              <span className={`fresh ${job.freshness.level.toLowerCase()}`}> · {job.freshness.label}</span>
            )}
          </span>
        </div>
        <div className="job-side">
          {job.fit ? (
            <span className="fit-ring" style={{ "--p": 100 - job.fit.top } as React.CSSProperties} title={job.fit.label}>
              <span>{job.fit.top}%</span>
            </span>
          ) : null}
          <SignalStrip job={job} />
        </div>
      </button>
    </li>
  );
}

/** First clause of a verdict, short enough for a card: "Requires US citizenship." -> "Requires US citizenship". */
function short(s: string) {
  const first = s.split(/(?<=\.)\s|, and |; /)[0].replace(/\.$/, "");
  return first.length > 70 ? `${first.slice(0, 67)}…` : first;
}
