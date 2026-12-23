import { useEffect, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { Application, NEXT, Q, STATUSES, STATUS_LABEL, Status, ago, gql, subscribe } from "../api";
import { useSession } from "../auth";
import { CompanyLogo } from "../components/CompanyLogo";

export function ApplicationsPage() {
  const { me, token, toast, loading } = useSession();
  const [apps, setApps] = useState<Application[] | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    gql<{ me: { applications: Application[] } }>(Q.myApps, {}, token).then((d) => setApps(d.me.applications));
    // Live: changes from other tabs, and employers moving your Easy Apply applications.
    return subscribe<{ applicationUpdated: Application }>(Q.liveApps, token, (d) => {
      const a = d.applicationUpdated;
      setApps((prev) => {
        const list = prev ?? [];
        return list.some((x) => x.id === a.id) ? list.map((x) => (x.id === a.id ? a : x)) : [a, ...list];
      });
      setFlash(a.id);
    });
  }, [token]);

  if (!me) return loading ? null : <Navigate to="/login?next=/applications" />;

  async function move(a: Application, s: Status) {
    try {
      const d = await gql<{ updateApplicationStatus: Application }>(Q.move, { id: a.id, s }, token);
      setApps((p) => p!.map((x) => (x.id === a.id ? d.updateApplicationStatus : x)));
    } catch (e) { toast(e instanceof Error ? e.message : "Could not move it"); }
  }
  async function withdraw(a: Application) {
    if (!confirmWithdraw(a)) return;
    await gql(Q.withdraw, { id: a.id }, token);
    setApps((p) => p!.filter((x) => x.id !== a.id));
  }

  return (
    <div className="wide">
      <div className="page-head">
        <h1>My jobs</h1>
        <p className="muted">Easy Apply applications move when the employer updates them. Jobs you applied to on company sites, you move yourself.</p>
      </div>
      {apps && apps.length === 0 && <div className="card empty-state"><p>No applications yet. <Link to="/">Find jobs</Link> and apply, or track ones you applied to elsewhere.</p></div>}
      <div className="board">
        {STATUSES.map((s) => {
          const col = (apps ?? []).filter((a) => a.status === s);
          return (
            <section key={s} className="col" data-testid={`col-${s}`} aria-label={STATUS_LABEL[s]}>
              <h2>{STATUS_LABEL[s]} <span className="count">{col.length}</span></h2>
              {col.map((a) => (
                <article key={a.id} data-job-id={a.job.id} className={a.id === flash ? "app-card flash" : "app-card"}>
                  <div className="app-top">
                    <CompanyLogo name={a.job.company.name} size={32} />
                    <div>
                      <Link to={`/jobs/${a.job.id}`} className="job-title">{a.job.title}</Link>
                      <span className="muted small">{a.job.company.name}</span>
                    </div>
                  </div>
                  <span className="muted small">{a.kind === "EASY_APPLY" ? "Easy Apply" : "Applied on company site"} · updated {ago(a.updatedAt)}</span>
                  <div className="actions">
                    {a.kind === "TRACKED" && NEXT[s].map((n) => <button key={n} className="small-btn" onClick={() => move(a, n)}>{STATUS_LABEL[n]}</button>)}
                    {(s === "APPLIED" || a.kind === "TRACKED") && <button className="small-btn ghost" onClick={() => withdraw(a)}>{a.kind === "TRACKED" ? "Remove" : "Withdraw"}</button>}
                  </div>
                </article>
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function confirmWithdraw(a: Application) {
  return a.kind === "TRACKED" || window.confirm(`Withdraw your application to ${a.job.company.name}?`);
}
