import { FormEvent, useState } from "react";
import { Q, gql } from "../api";

interface Props {
  onLogin: (s: { token: string; name: string; skills: string[] }) => void;
}

export function Login({ onLogin }: Props) {
  const [email, setEmail] = useState("user1@example.com");
  const [password, setPassword] = useState("demo-password");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const d = await gql<{ login: { token: string; user: { name: string; skills: string[] } } }>(Q.login, { email, password });
      onLogin({ token: d.login.token, name: d.login.user.name, skills: d.login.user.skills });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <form onSubmit={submit} className="card">
        <h1>JobGraph</h1>
        <p className="muted">Search jobs in plain English and track every application live.</p>
        <label>
          Email
          <input value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
        </label>
        <label>
          Password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        <p className="muted small">Demo accounts: user1@example.com to user5@example.com, password demo-password.</p>
      </form>
    </div>
  );
}
