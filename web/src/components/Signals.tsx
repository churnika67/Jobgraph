import { JobSummary, VERDICT_LABEL } from "../api";

export type Tone = "go" | "check" | "stop" | "brand" | "na";
export interface Signal { key: string; name: string; tone: Tone; value: string; note: string }

/**
 * The four questions JobGraph answers for every job, each as a tone and a short value:
 * does it fit your resume, do the posting's rules allow you, does the company sponsor visas, is it still live.
 */
export function signalsFor(job: JobSummary): Signal[] {
  const fit: Signal = job.fit
    ? { key: "fit", name: "Fit", tone: job.fit.top <= 5 ? "go" : job.fit.top <= 25 ? "brand" : "na", value: `Top ${job.fit.top}%`, note: "for your resume" }
    : { key: "fit", name: "Fit", tone: "na", value: "–", note: "add a resume" };
  const v = job.eligibility?.verdict;
  const rules: Signal = v === "ELIGIBLE" ? { key: "rules", name: "Rules", tone: "go", value: "Clear", note: VERDICT_LABEL.ELIGIBLE }
    : v === "CHECK" ? { key: "rules", name: "Rules", tone: "check", value: "Check", note: "one rule to confirm" }
    : v === "NOT_ELIGIBLE" ? { key: "rules", name: "Rules", tone: "stop", value: "Blocked", note: "a rule rules you out" }
    : job.requirements.length ? { key: "rules", name: "Rules", tone: "na", value: `${job.requirements.length}`, note: job.requirements.length === 1 ? "rule in posting" : "rules in posting" }
    : { key: "rules", name: "Rules", tone: "na", value: "None", note: "no rules found" };
  const filings = job.sponsorship?.similar?.filings ?? 0;
  const visa: Signal = job.easyApply ? { key: "visa", name: "Visa", tone: "na", value: "–", note: "posted here" }
    : filings >= 5 ? { key: "visa", name: "Visa", tone: "go", value: `${filings}`, note: "H-1B filings, this role" }
    : filings > 0 ? { key: "visa", name: "Visa", tone: "check", value: `${filings}`, note: "H-1B filings, this role" }
    : { key: "visa", name: "Visa", tone: "stop", value: "0", note: "H-1B filings, this role" };
  const f = job.freshness?.level;
  const live: Signal = f === "STALE" || f === "EVERGREEN" ? { key: "live", name: "Live", tone: "stop", value: "Stale", note: job.freshness.label }
    : f === "LONG_OPEN" ? { key: "live", name: "Live", tone: "check", value: "Old", note: job.freshness.label }
    : { key: "live", name: "Live", tone: "go", value: f === "NEW" ? "New" : "Live", note: job.freshness?.label ?? "on the company's site" };
  return [fit, rules, visa, live];
}

/** Four small bars, read left to right: fit, rules, visa, live. */
export function SignalStrip({ job }: { job: JobSummary }) {
  const s = signalsFor(job);
  return (
    <span className="signals" role="img" aria-label={s.map((x) => `${x.name}: ${x.value}`).join(", ")} title={s.map((x) => `${x.name}: ${x.value} ${x.note}`).join("\n")}>
      {s.map((x) => <i key={x.key} className={x.tone} />)}
    </span>
  );
}

/** The same four answers, large, under a job's verdict. */
export function Answers({ job }: { job: JobSummary }) {
  return (
    <div className="answers" aria-label="JobGraph's four checks">
      {signalsFor(job).map((x) => (
        <div key={x.key} className={`answer ${x.tone}`}>
          <span>{x.name}</span>
          <b>{x.value}</b>
          <span>{x.note}</span>
        </div>
      ))}
    </div>
  );
}
