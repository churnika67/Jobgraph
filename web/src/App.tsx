import { useCallback, useEffect, useState } from "react";
import { Application, Q, gql, subscribe } from "./api";
import { Login } from "./components/Login";
import { Search } from "./components/Search";
import { Board } from "./components/Board";

interface Session {
  token: string;
  name: string;
  skills: string[];
}

export function App() {
  const [session, setSession] = useState<Session | null>(() => {
    const s = sessionStorage.getItem("jobgraph");
    return s ? (JSON.parse(s) as Session) : null;
  });
  const [apps, setApps] = useState<Application[]>([]);
  const [live, setLive] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);

  const signIn = (s: Session) => {
    sessionStorage.setItem("jobgraph", JSON.stringify(s));
    setSession(s);
  };
  const signOut = () => {
    sessionStorage.removeItem("jobgraph");
    setSession(null);
    setApps([]);
  };

  /** Insert or replace one application; used by mutations and by live events. */
  const upsert = useCallback((a: Application) => {
    setApps((prev) => {
      const i = prev.findIndex((p) => p.id === a.id);
      if (i < 0) return [a, ...prev];
      const next = prev.slice();
      next[i] = a;
      return next;
    });
  }, []);

  useEffect(() => {
    if (!session) return;
    gql<{ me: { applications: Application[] } }>(Q.myApps, {}, session.token)
      .then((d) => setApps(d.me.applications))
      .catch(() => signOut());
    const close = subscribe<{ applicationUpdated: Application }>(
      Q.live,
      session.token,
      (d) => {
        setLive(true);
        upsert(d.applicationUpdated);
        setFlash(d.applicationUpdated.id);
      },
      () => setLive(false),
    );
    setLive(true);
    return () => {
      close();
      setLive(false);
    };
  }, [session, upsert]);

  if (!session) return <Login onLogin={signIn} />;

  return (
    <div className="app">
      <header className="top">
        <h1>JobGraph</h1>
        <span className={live ? "live on" : "live"} title="Real-time updates over GraphQL subscriptions">
          {live ? "Live" : "Offline"}
        </span>
        <span className="who">
          {session.name} · skills: {session.skills.join(", ")}
        </span>
        <button className="ghost" onClick={signOut}>
          Sign out
        </button>
      </header>
      <main className="grid">
        <Search token={session.token} apps={apps} onApplied={upsert} />
        <Board
          token={session.token}
          apps={apps}
          flash={flash}
          onChange={upsert}
          onRemove={(id) => setApps((p) => p.filter((a) => a.id !== id))}
        />
      </main>
    </div>
  );
}
