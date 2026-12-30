import { FormEvent, ReactNode, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Q, Role, gql } from "../api";
import { useSession } from "../auth";

declare global {
  interface Window {
    google?: { accounts: { id: {
      initialize(o: { client_id: string; callback: (r: { credential: string }) => void; ux_mode?: string }): void;
      renderButton(el: HTMLElement, o: Record<string, unknown>): void;
    } } };
  }
}

let gsi: Promise<void> | null = null;
/** Loads Google's "Sign in with Google" script once. */
function loadGoogle() {
  gsi ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => { gsi = null; reject(new Error("Couldn't load Google sign-in")); };
    document.head.appendChild(s);
  });
  return gsi;
}

/** Google's own button. Shows nothing until the API says Google sign-in is set up. */
function GoogleButton({ text, onError }: { text: "signin_with" | "signup_with" | "continue_with"; onError: (m: string) => void }) {
  const { signIn } = useSession();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const ref = useRef<HTMLDivElement>(null);
  const [clientId, setClientId] = useState<string | null>(null);

  useEffect(() => {
    gql<{ authConfig: { googleClientId: string | null } }>(Q.authConfig).then((d) => setClientId(d.authConfig.googleClientId)).catch(() => {});
  }, []);

  useEffect(() => {
    if (!clientId) return;
    let live = true;
    loadGoogle().then(() => {
      if (!live || !ref.current || !window.google) return;
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: async ({ credential }) => {
          try {
            const d = await gql<{ googleSignIn: { token: string; newAccount: boolean } }>(Q.googleSignIn, { c: credential });
            await signIn(d.googleSignIn.token);
            nav(d.googleSignIn.newAccount ? "/profile?welcome=1" : params.get("next") ?? "/");
          } catch (e) {
            onError(e instanceof Error ? e.message : "Google sign-in failed");
          }
        },
      });
      window.google.accounts.id.renderButton(ref.current, { theme: "outline", size: "large", text, shape: "pill", width: Math.min(360, ref.current.offsetWidth || 360), logo_alignment: "center" });
    }).catch((e) => onError(e.message));
    return () => { live = false; };
  }, [clientId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!clientId) return null;
  return (
    <>
      <div ref={ref} className="google-btn" data-testid="google-button" />
      <div className="or" role="separator"><span>or</span></div>
    </>
  );
}

/** Two panes: why JobGraph on the left, the form on the right (stacked on phones). */
function AuthLayout({ children }: { children: ReactNode }) {
  const [stats, setStats] = useState<{ openJobs: number; companies: number } | null>(null);
  useEffect(() => { gql<{ stats: { openJobs: number; companies: number } }>(Q.stats).then((d) => setStats(d.stats)).catch(() => {}); }, []);
  return (
    <div className="auth">
      <aside className="auth-pitch">
        <h2>Find the jobs you can actually get.</h2>
        <ul>
          <li><b>Every posting checked for you.</b> Visa sponsorship, citizenship and graduation rules, with the exact sentence they came from.</li>
          <li><b>Ranked against your resume.</b> See your fit and the skills you're missing before you apply.</li>
          <li><b>Alerts when something new fits.</b> Save a search and new matches show up in your notifications.</li>
        </ul>
        {stats && <p className="auth-stats"><b>{stats.openJobs.toLocaleString()}</b> open jobs from <b>{stats.companies.toLocaleString()}</b> companies, refreshed daily</p>}
      </aside>
      <div className="card auth-card">{children}</div>
    </div>
  );
}

function PasswordField({ label, value, onChange, autoComplete, minLength }: { label: string; value: string; onChange: (v: string) => void; autoComplete: string; minLength?: number }) {
  const [show, setShow] = useState(false);
  return (
    <label>{label}
      <span className="pw">
        <input type={show ? "text" : "password"} required minLength={minLength} value={value} onChange={(e) => onChange(e.target.value)} autoComplete={autoComplete} />
        <button type="button" className="link small" onClick={() => setShow(!show)} aria-label={show ? "Hide password" : "Show password"}>{show ? "Hide" : "Show"}</button>
      </span>
    </label>
  );
}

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
    <AuthLayout>
      <h1>Welcome back</h1>
      <p className="muted small sub">Sign in to see your matches, saved jobs and applications.</p>
      <GoogleButton text="signin_with" onError={setError} />
      <form onSubmit={submit} className="auth-form">
        <label>Email<input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" /></label>
        <PasswordField label="Password" value={password} onChange={setPassword} autoComplete="current-password" />
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
      <p className="muted small center">New to JobGraph? <Link to={`/signup${params.get("next") ? `?next=${encodeURIComponent(params.get("next")!)}` : ""}`}>Create an account</Link></p>
      <div className="demo-box">
        <span className="small muted">Just looking? Fill in a demo account:</span>
        <div>
          <button type="button" className="link" onClick={() => demo("candidate")}>Job seeker demo</button>
          <button type="button" className="link" onClick={() => demo("employer")}>Employer demo</button>
        </div>
      </div>
    </AuthLayout>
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
    <AuthLayout>
      <h1>Create your account</h1>
      <div className="segmented" role="radiogroup" aria-label="Account type">
        <button type="button" role="radio" aria-checked={role === "CANDIDATE"} className={role === "CANDIDATE" ? "on" : ""} onClick={() => setRole("CANDIDATE")}>I'm looking for a job</button>
        <button type="button" role="radio" aria-checked={role === "EMPLOYER"} className={role === "EMPLOYER" ? "on" : ""} onClick={() => setRole("EMPLOYER")}>I'm hiring</button>
      </div>
      {role === "CANDIDATE" && <GoogleButton text="signup_with" onError={setError} />}
      <form onSubmit={submit} className="auth-form">
        <label>Full name<input required {...field("name")} autoComplete="name" /></label>
        <label>Email<input type="email" required {...field("email")} autoComplete="email" /></label>
        <PasswordField label="Password (8+ characters)" value={form.password} onChange={(v) => setForm({ ...form, password: v })} autoComplete="new-password" minLength={8} />
        {role === "EMPLOYER" && <label>Company<input required {...field("companyName")} autoComplete="organization" /></label>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn" disabled={busy}>{busy ? "Creating your account…" : "Create account"}</button>
      </form>
      <p className="muted small center">Already on JobGraph? <Link to="/login">Sign in</Link></p>
    </AuthLayout>
  );
}
