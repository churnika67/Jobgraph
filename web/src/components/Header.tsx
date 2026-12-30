import { FormEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, NavLink, useNavigate, useSearchParams } from "react-router-dom";
import { Notification, Q, ago, gql } from "../api";
import { useSession } from "../auth";

export function Header() {
  const { me, token, signOut, setMe, live, loading } = useSession();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  useEffect(() => setQ(params.get("q") ?? ""), [params]);

  const [palette, setPalette] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // "/" focuses search, Cmd/Ctrl+K opens the command palette, as in most developer tools.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = /INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement).tagName);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((p) => !p); }
      else if (e.key === "/" && !typing) { e.preventDefault(); input.current?.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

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
        <Link to="/" className="brand" aria-label="JobGraph home"><Mark />JobGraph</Link>
        {me && <form onSubmit={submit} className="top-search" role="search">
          <svg className="glass" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <input ref={input} aria-label="Search jobs" placeholder="Try “new grad data engineer, sponsors visas” or any company" value={q} onChange={(e) => setQ(e.target.value)} />
          <kbd>/</kbd>
        </form>}
        <nav className="top-nav">
          {me && <NavLink to="/" end>Jobs</NavLink>}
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
              <button className="link" onClick={() => { signOut(); nav("/login"); }}>Sign out</button>
            </div>
          ) : loading ? null : (
            <>
              <NavLink to="/login">Sign in</NavLink>
              <Link to="/signup" className="btn">Join now</Link>
            </>
          )}
        </nav>
      </div>
      {/* Rendered on the body: the header's blur would otherwise trap a fixed overlay inside it. */}
      {palette && createPortal(<Palette onClose={() => setPalette(false)} onSearch={(text) => { setPalette(false); nav(`/?q=${encodeURIComponent(text)}`); }} />, document.body)}
    </header>
  );
}

/** The logo: three connected nodes, the "graph" in JobGraph. */
function Mark() {
  return (
    <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden>
      <rect width="26" height="26" rx="7" fill="var(--brand)" />
      <path d="M8 17.5 13 8.5l5 9" stroke="#fff" strokeWidth="2" fill="none" strokeLinecap="round" />
      <circle cx="8" cy="17.5" r="2.6" fill="#fff" /><circle cx="13" cy="8.5" r="2.6" fill="#fff" /><circle cx="18" cy="17.5" r="2.6" fill="#d4ff3a" />
    </svg>
  );
}

const SUGGESTIONS = [
  "new grad software engineer, sponsors visas",
  "data engineer intern",
  "remote ml engineer over 150k",
  "entry level data analyst in New York",
  "backend engineer python",
];

/** Cmd/Ctrl+K: type anything, or pick a suggested search. Arrow keys move, Enter runs, Escape closes. */
function Palette({ onClose, onSearch }: { onClose: () => void; onSearch: (q: string) => void }) {
  const [text, setText] = useState("");
  const [i, setI] = useState(0);
  const items = text.trim() ? [text.trim(), ...SUGGESTIONS.filter((s) => s.includes(text.toLowerCase()) && s !== text.trim())] : SUGGESTIONS;
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") onClose();
    else if (e.key === "ArrowDown") { e.preventDefault(); setI((n) => Math.min(n + 1, items.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setI((n) => Math.max(n - 1, 0)); }
    else if (e.key === "Enter" && items[i]) onSearch(items[i]);
  };
  return (
    <div className="palette-back" onClick={onClose}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search" onClick={(e) => e.stopPropagation()}>
        <input autoFocus value={text} onChange={(e) => { setText(e.target.value); setI(0); }} onKeyDown={key}
          placeholder="Search a role, a skill or any company" aria-label="Search a role, a skill or any company" />
        <ul role="listbox">
          {items.map((s, n) => (
            <li key={s}><button role="option" aria-selected={n === i} onMouseEnter={() => setI(n)} onClick={() => onSearch(s)}>
              <span>{s}</span><span className="muted">{n === 0 && text.trim() ? "Search" : "Suggested"}</span>
            </button></li>
          ))}
        </ul>
        <footer><span><kbd>↑</kbd> <kbd>↓</kbd> move</span><span><kbd>Enter</kbd> search</span><span><kbd>Esc</kbd> close</span></footer>
      </div>
    </div>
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
          {!items ? <p className="muted pad">Loading…</p> : items.length === 0 ? <p className="muted pad">Nothing yet. Updates on your applications and new jobs from your alerts show up here.</p> : (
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
