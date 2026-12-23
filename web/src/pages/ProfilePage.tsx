import { FormEvent, useEffect, useRef, useState } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { Me, Q, ago, gql, openResume, upload } from "../api";
import { useSession } from "../auth";

export function ProfilePage() {
  const { me, token, setMe, toast, loading } = useSession();
  const [params] = useSearchParams();
  const [form, setForm] = useState({ name: "", headline: "", location: "", skills: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (me) setForm({ name: me.name, headline: me.headline, location: me.location, skills: me.skills.join(", ") });
  }, [me]);

  if (!me) return loading ? null : <Navigate to="/login?next=/profile" />;

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const skills = form.skills.split(",").map((s) => s.trim()).filter(Boolean);
      const d = await gql<{ updateProfile: Me }>(Q.updateProfile, { input: { name: form.name, headline: form.headline, location: form.location, skills } }, token);
      setMe(d.updateProfile);
      toast("Profile saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  async function onFile(f: File | undefined) {
    if (!f || !token) return;
    setBusy(true);
    setError(null);
    try {
      const d = await upload<{ uploadResume: Me }>(Q.uploadResume, f, token);
      setMe(d.uploadResume);
      toast(`Resume uploaded. We found ${d.uploadResume.resume?.skills.length ?? 0} skills in it.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setBusy(false);
      if (file.current) file.current.value = "";
    }
  }

  async function removeResume() {
    const d = await gql<{ deleteResume: Me }>(Q.deleteResume, {}, token);
    setMe(d.deleteResume);
  }

  return (
    <div className="narrow">
      {params.get("welcome") && <div className="card welcome"><h2>Welcome, {me.name.split(" ")[0]}!</h2><p>Add a headline and your skills, and upload your resume. Every job then shows how well you match.</p></div>}
      <div className="card profile-head">
        <span className="avatar big">{me.name.charAt(0).toUpperCase()}</span>
        <div>
          <h1>{me.name}</h1>
          <p>{me.headline || <span className="muted">No headline yet</span>}</p>
          <p className="muted small">{me.location || "Location not set"} · {me.email} · {me.role === "EMPLOYER" ? `Hiring at ${me.company?.name}` : "Job seeker"}</p>
        </div>
      </div>

      {me.role === "CANDIDATE" && (
        <div className="card">
          <h2>Resume</h2>
          {me.resume ? (
            <div className="resume-row">
              <div>
                <b>{me.resume.filename}</b>
                <p className="muted small">Uploaded {ago(me.resume.updatedAt)}. Employers you Easy Apply to can open it.</p>
                {me.resume.skills.length > 0 && <div className="skill-list">{me.resume.skills.map((s) => <span key={s} className="skill have">{s}</span>)}</div>}
              </div>
              <div className="stack">
                <button className="btn ghost" onClick={() => openResume(me.resume!.downloadPath, token!).catch((e) => toast(e.message))}>Open</button>
                <button className="btn ghost" disabled={busy} onClick={() => file.current?.click()}>Replace</button>
                <button className="link danger" onClick={removeResume}>Remove</button>
              </div>
            </div>
          ) : (
            <div className="dropzone" onClick={() => file.current?.click()} onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); onFile(e.dataTransfer.files[0]); }} role="button" tabIndex={0}>
              <b>{busy ? "Uploading…" : "Upload your resume"}</b>
              <span className="muted small">PDF or .txt, up to 2 MB. Drop it here or click to choose.</span>
            </div>
          )}
          <input ref={file} type="file" accept=".pdf,.txt,application/pdf,text/plain" hidden onChange={(e) => onFile(e.target.files?.[0])} aria-label="Resume file" />
        </div>
      )}

      <form className="card form" onSubmit={save}>
        <h2>Profile</h2>
        <label>Name<input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
        <label>Headline<input value={form.headline} maxLength={200} placeholder="e.g. Data engineer | Python, SQL, Spark" onChange={(e) => setForm({ ...form, headline: e.target.value })} /></label>
        <label>Location<input value={form.location} maxLength={100} placeholder="e.g. New York, NY" onChange={(e) => setForm({ ...form, location: e.target.value })} /></label>
        {me.role === "CANDIDATE" && (
          <label>Skills (comma separated)<input value={form.skills} placeholder="Python, SQL, React, AWS" onChange={(e) => setForm({ ...form, skills: e.target.value })} /></label>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn" disabled={busy}>Save profile</button>
      </form>
    </div>
  );
}
