import { FormEvent, useEffect, useRef, useState } from "react";
import { Link, NavLink, useNavigate, useSearchParams } from "react-router-dom";
import { Notification, Q, ago, gql } from "../api";
import { useSession } from "../auth";

export function Header() {
  const { me, token, signOut, setMe, live } = useSession();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  useEffect(() => setQ(params.get("q") ?? ""), [params]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const next = new URLSearchParams(params);
    if (q.trim()) next.set("q", q.trim());
    else next.delete("q");
    nav(`/?${next.toString()}`);
  };

  return (
    <header className="top">
      <div className="top-inner">
        <Link to="/" className="brand">JobGraph</Link>
        <form onSubmit={submit} className="top-search" role="search">
          <input aria-label="Search jobs" placeholder="Search jobs, e.g. new grad data engineer in New York" value={q} onChange={(e) => setQ(e.target.value)} />
        </form>
        <nav className="top-nav">
          <NavLink to="/" end>Jobs</NavLink>
          {me?.role === "CANDIDATE" && <NavLink to="/applications">My jobs</NavLink>}
          {me?.role === "CANDIDATE" && <NavLink to="/saved">Saved</NavLink>}
          {me?.role === "EMPLOYER" && <NavLink to="/employer">Hiring</NavLink>}
          {me && token && <Bell token={token} unread={me.unreadNotifications} onRead={() => setMe({ ...me, unreadNotifications: 0 })} />}
          {me ? (
            <div className="menu">
              <NavLink to="/profile" className="me" title={live ? "Live updates on" : "Reconnecting"}>
                <span className="avatar">{me.name.charAt(0).toUpperCase()}</span>
                <span className={live ? "dot on" : "dot"} />
              </NavLink>
              <button className="link" onClick={() => { signOut(); nav("/"); }}>Sign out</button>
            </div>
          ) : (
            <>
              <NavLink to="/login">Sign in</NavLink>
              <Link to="/signup" className="btn">Join now</Link>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}

function Bell({ token, unread, onRead }: { token: string; unread: number; onRead: () => void }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Notification[] | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const nav = useNavigate();

  useEffect(() => {
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, []);

  async function toggle() {
    const next = !open;
    setOpen(next);
    if (next) {
      const d = await gql<{ notifications: Notification[] }>(Q.notifications, {}, token);
      setItems(d.notifications);
      if (unread) {
        await gql(Q.markRead, {}, token);
        onRead();
      }
    }
  }

  return (
    <div className="bell" ref={ref}>
      <button className="icon" aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`} onClick={toggle}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
          <path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.7 21a2 2 0 0 1-3.4 0" />
        </svg>
        {unread > 0 && <span className="badge">{unread}</span>}
      </button>
      {open && (
        <div className="dropdown" role="dialog" aria-label="Notifications">
          <h3>Notifications</h3>
          {!items ? <p className="muted pad">Loading…</p> : items.length === 0 ? <p className="muted pad">Nothing yet. Updates on your applications show up here.</p> : (
            <ul>
              {items.map((n) => (
                <li key={n.id} className={n.read ? "" : "unread"} onClick={() => { if (n.job) { setOpen(false); nav(`/jobs/${n.job.id}`); } }}>
                  <span>{n.message}</span>
                  <span className="muted small">{ago(n.createdAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
