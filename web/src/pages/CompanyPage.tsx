import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { CATEGORY_LABEL, Company, CompanySponsorship, JobSummary, Q, gql } from "../api";
import { useSession } from "../auth";
import { CompanyLogo } from "../components/CompanyLogo";
import { JobCard } from "../components/JobCard";

type Data = Company & { sponsorship: CompanySponsorship; jobs: { totalCount: number; pageInfo: { endCursor: string | null; hasNextPage: boolean }; edges: { node: JobSummary }[] } };

export function CompanyPage() {
  const { slug } = useParams();
  const { token } = useSession();
  const nav = useNavigate();
  const [company, setCompany] = useState<Data | null>(null);
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [missing, setMissing] = useState(false);

  async function load(after: string | null) {
    const d = await gql<{ company: Data | null }>(Q.company, { slug, after }, token);
    if (!d.company) return setMissing(true);
    setCompany(d.company);
    setJobs((prev) => (after ? [...prev, ...d.company!.jobs.edges.map((e) => e.node)] : d.company!.jobs.edges.map((e) => e.node)));
  }
  useEffect(() => { load(null); }, [slug, token]); // eslint-disable-line react-hooks/exhaustive-deps

  if (missing) return <div className="narrow empty-state"><p>We couldn't find that company.</p></div>;
  if (!company) return <div className="narrow"><div className="skeleton tall" /></div>;
  return (
    <div className="narrow">
      <div className="card company-head">
        <CompanyLogo name={company.name} website={company.website} size={72} />
        <div>
          <h1>{company.name}</h1>
          <p className="muted">{company.openJobs} open jobs{company.website && <> · <a href={company.website} target="_blank" rel="noopener noreferrer">{company.website.replace(/^https?:\/\/(www\.)?/, "")}</a></>}</p>
          {company.source === "adzuna" ? <p className="muted small">{company.name} has no public job feed, so its jobs come from Adzuna's licensed listings and refresh daily. Apply links go to {company.name}'s own site.</p>
            : company.source !== "employer" && <p className="muted small">Jobs come straight from {company.name}'s careers site and refresh daily.</p>}
        </div>
      </div>
      {company.about && <div className="card"><h2>About</h2><p className="pre">{company.about}</p></div>}
      {company.source !== "employer" && <SponsorshipCard name={company.name} s={company.sponsorship} />}
      <div className="card">
        <h2>Open jobs</h2>
        <ul className="job-list">{jobs.map((j) => <JobCard key={j.id} job={j} onSelect={() => nav(`/jobs/${j.id}`)} />)}</ul>
        {company.jobs.pageInfo.hasNextPage && <button className="btn ghost wide" onClick={() => load(company.jobs.pageInfo.endCursor)}>Show more</button>}
      </div>
    </div>
  );
}

function SponsorshipCard({ name, s }: { name: string; s: CompanySponsorship }) {
  const fy = `FY${s.fiscalYear} (Oct ${s.fiscalYear - 1} to Sep ${s.fiscalYear})`;
  return (
    <section className="card" aria-label="Visa sponsorship history">
      <h2>Visa sponsorship history</h2>
      {s.filings === 0 ? <p>No certified H-1B applications found for {name} in {fy}. It may file under another legal name, or not sponsor.</p> : (
        <>
          <p>{name} filed <b>{s.filings.toLocaleString("en-US")}</b> certified H-1B applications in {fy}, <b>{s.entryLevel.toLocaleString("en-US")}</b> at the entry wage level.
            Most common titles: {s.topTitles.join(", ")}.</p>
          <table className="sponsor-table">
            <thead><tr><th>Job family</th><th className="num">Filings</th><th className="num">Entry level</th><th className="num">Median wage</th></tr></thead>
            <tbody>
              {s.families.map((f) => (
                <tr key={f.category}><td>{CATEGORY_LABEL[f.category]}</td><td className="num">{f.filings.toLocaleString("en-US")}</td><td className="num">{f.entryLevel}</td>
                  <td className="num">{f.medianWage ? `$${Math.round(f.medianWage / 1000)}K` : "-"}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <p className="muted small">Certified H-1B Labor Condition Applications from the US Department of Labor{s.employerNames.length ? `, filed as ${s.employerNames.join(" and ")}` : ""}. A filing is the first step of an H-1B, not a guarantee.</p>
    </section>
  );
}
