import { FormEvent, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Q, Role, gql } from "../api";
import { useSession } from "../auth";

export function LoginPage() {
  const { signIn } = useSession();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const d = await gql<{ login: { token: string } }>(Q.login, { email, password });
      await signIn(d.login.token);
      nav(params.get("next") ?? "/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed");
    } finally {
      setBusy(false);
    }
  }
  const demo = (who: "candidate" | "employer") => { setEmail(`${who}@example.com`); setPassword("demo-password"); };

  return (
    <div className="auth">
      <form onSubmit={submit} className="card auth-card">
        <h1>Sign in</h1>
        <label>Email<input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" /></label>
        <label>Password<input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        <p className="muted small">New to JobGraph? <Link to="/signup">Join now</Link></p>
        <div className="demo-box">
          <span className="small muted">Just looking? Try a demo account:</span>
          <div>
            <button type="button" className="link" onClick={() => demo("candidate")}>Job seeker demo</button>
            <button type="button" className="link" onClick={() => demo("employer")}>Employer demo</button>
          </div>
        </div>
      </form>
    </div>
  );
}

export function SignUpPage() {
  const { signIn } = useSession();
  const nav = useNavigate();
  const [role, setRole] = useState<Role>("CANDIDATE");
  const [form, setForm] = useState({ name: "", email: "", password: "", companyName: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = (k: keyof typeof form) => ({ value: form[k], onChange: (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value }) });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const input = { ...form, role, companyName: role === "EMPLOYER" ? form.companyName : null };
      const d = await gql<{ signUp: { token: string } }>(Q.signUp, { input });
      await signIn(d.signUp.token);
      nav(role === "EMPLOYER" ? "/employer" : "/profile?welcome=1");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-up failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <form onSubmit={submit} className="card auth-card">
        <h1>Join JobGraph</h1>
        <div className="segmented" role="radiogroup" aria-label="Account type">
          <button type="button" role="radio" aria-checked={role === "CANDIDATE"} className={role === "CANDIDATE" ? "on" : ""} onClick={() => setRole("CANDIDATE")}>I'm looking for a job</button>
          <button type="button" role="radio" aria-checked={role === "EMPLOYER"} className={role === "EMPLOYER" ? "on" : ""} onClick={() => setRole("EMPLOYER")}>I'm hiring</button>
        </div>
        <label>Full name<input required {...field("name")} autoComplete="name" /></label>
        <label>Email<input type="email" required {...field("email")} autoComplete="email" /></label>
        <label>Password (8+ characters)<input type="password" required minLength={8} {...field("password")} autoComplete="new-password" /></label>
        {role === "EMPLOYER" && <label>Company<input required {...field("companyName")} autoComplete="organization" /></label>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn" disabled={busy}>{busy ? "Creating your account…" : "Create account"}</button>
        <p className="muted small">Already on JobGraph? <Link to="/login">Sign in</Link></p>
      </form>
    </div>
  );
}
