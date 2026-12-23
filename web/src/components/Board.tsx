import { Application, NEXT, Q, STATUSES, Status, gql } from "../api";

interface Props {
  token: string;
  apps: Application[];
  flash: string | null;
  onChange: (a: Application) => void;
  onRemove: (id: string) => void;
}

const LABEL: Record<Status, string> = { APPLIED: "Applied", INTERVIEW: "Interview", OFFER: "Offer", REJECTED: "Rejected" };

export function Board({ token, apps, flash, onChange, onRemove }: Props) {
  async function move(a: Application, s: Status) {
    const d = await gql<{ updateApplicationStatus: Application }>(Q.move, { id: a.id, s }, token);
    onChange(d.updateApplicationStatus);
  }
  async function withdraw(a: Application) {
    await gql(Q.withdraw, { id: a.id }, token);
    onRemove(a.id);
  }

  return (
    <section className="panel board" aria-label="Application pipeline">
      {STATUSES.map((s) => {
        const col = apps.filter((a) => a.status === s);
        return (
          <div key={s} className="col" data-testid={`col-${s}`}>
            <h2>
              {LABEL[s]} <span className="count">{col.length}</span>
            </h2>
            {col.map((a) => (
              <article key={a.id} data-job-id={a.job.id} className={a.id === flash ? "app-card flash" : "app-card"}>
                <strong>{a.job.title}</strong>
                <span className="muted small">{a.job.company.name}</span>
                <div className="actions">
                  {NEXT[s].map((n) => (
                    <button key={n} className="small-btn" onClick={() => move(a, n)}>
                      {LABEL[n]}
                    </button>
                  ))}
                  {s === "APPLIED" && (
                    <button className="small-btn ghost" onClick={() => withdraw(a)}>
                      Withdraw
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        );
      })}
    </section>
  );
}
