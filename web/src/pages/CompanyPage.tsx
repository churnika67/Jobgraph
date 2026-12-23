import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Company, JobSummary, Q, gql } from "../api";
import { useSession } from "../auth";
import { CompanyLogo } from "../components/CompanyLogo";
import { JobCard } from "../components/JobCard";

type Data = Company & { jobs: { totalCount: number; pageInfo: { endCursor: string | null; hasNextPage: boolean }; edges: { node: JobSummary }[] } };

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
        <CompanyLogo name={company.name} size={72} />
        <div>
          <h1>{company.name}</h1>
          <p className="muted">{company.openJobs} open jobs{company.website && <> · <a href={company.website} target="_blank" rel="noopener noreferrer">{company.website.replace(/^https?:\/\/(www\.)?/, "")}</a></>}</p>
          {company.source !== "employer" && <p className="muted small">Jobs come straight from {company.name}'s careers site and refresh daily.</p>}
        </div>
      </div>
      {company.about && <div className="card"><h2>About</h2><p className="pre">{company.about}</p></div>}
      <div className="card">
        <h2>Open jobs</h2>
        <ul className="job-list">{jobs.map((j) => <JobCard key={j.id} job={j} onSelect={() => nav(`/jobs/${j.id}`)} />)}</ul>
        {company.jobs.pageInfo.hasNextPage && <button className="btn ghost wide" onClick={() => load(company.jobs.pageInfo.endCursor)}>Show more</button>}
      </div>
    </div>
  );
}
