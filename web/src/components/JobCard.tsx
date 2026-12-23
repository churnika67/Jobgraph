import { JobSummary, LEVEL_LABEL, STATUS_LABEL, ago, salary } from "../api";
import { CompanyLogo } from "./CompanyLogo";

export function JobCard({ job, active, onSelect }: { job: JobSummary; active?: boolean; onSelect: () => void }) {
  const pay = salary(job);
  return (
    <li className={active ? "job-card active" : "job-card"} data-job-id={job.id}>
      <button className="job-card-btn" onClick={onSelect} aria-current={active ? "true" : undefined}>
        <CompanyLogo name={job.company.name} />
        <div className="job-card-main">
          <strong className="job-title">{job.title}</strong>
          <span>{job.company.name}</span>
          <span className="muted">{job.location}{job.remote && !/remote/i.test(job.location) ? " (Remote)" : ""}</span>
          <div className="meta">
            {pay && <span className="pill">{pay}</span>}
            <span className="pill">{LEVEL_LABEL[job.level]}</span>
            {job.matchScore != null && <span className={`pill match ${job.matchScore >= 0.6 ? "high" : ""}`}>{Math.round(job.matchScore * 100)}% skills match</span>}
          </div>
          <span className="muted small">
            {job.myApplication ? <b className="applied">{job.myApplication.kind === "TRACKED" ? "Tracking" : "Applied"} · {STATUS_LABEL[job.myApplication.status]}</b> : ago(job.postedAt)}
            {job.easyApply && <span className="easy"> · Easy Apply</span>}
            {job.saved && " · Saved"}
          </span>
        </div>
      </button>
    </li>
  );
}
