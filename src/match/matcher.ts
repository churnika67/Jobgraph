import type { DB } from "../db.js";
import { DIMS, type Embedder, fromBytes, localEmbedder, toBytes } from "./embed.js";
import { fit } from "./score.js";
import { jobText, resumeChunks } from "./text.js";

/** Bump when jobText or the model changes, so every job is embedded again. */
export const MATCH_VERSION = 1;
/** Weight of the keyword (full-text) score next to the embedding score. Chosen with scripts/eval-match.ts. */
const KEYWORD_WEIGHT = 0.5;

type UserScores = { key: string; byJob: Map<number, number>; sorted: Float64Array; chunks: string[]; vectors: Float32Array };
export type JobFit = { percentile: number; top: number; label: string; reason: string | null };

function flat(vs: Float32Array[]): Float32Array {
  const out = new Float32Array(vs.length * DIMS);
  vs.forEach((v, i) => out.set(v, i * DIMS));
  return out;
}

function zscores(a: number[]): number[] {
  const mu = a.reduce((s, x) => s + x, 0) / (a.length || 1);
  const sd = Math.sqrt(a.reduce((s, x) => s + (x - mu) ** 2, 0) / (a.length || 1)) || 1;
  return a.map((x) => (x - mu) / sd);
}

/** Words from the resume, for a keyword (full-text) query over the same jobs. */
export function resumeQuery(text: string): string | null {
  const words = [...new Set((text.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) ?? []))].slice(0, 300);
  return words.length ? words.map((w) => `${w}:*`).join(" | ") : null;
}

export const fitLabel = (p: number) => (p >= 95 ? "Strong match" : p >= 80 ? "Good match" : p >= 50 ? "Some overlap" : "Weak match");

/**
 * Ranks open jobs for a resume. Job vectors live in memory (8,700 jobs x 384 floats is about 13 MB),
 * and each user's scores are computed once per resume and job-set version, then reused.
 */
export class Matcher {
  private vecs = new Map<number, Float32Array>();
  private loading: Promise<void> | null = null;
  private version = 0;
  private users = new Map<number, UserScores>();
  private filling: Promise<number> | null = null;

  constructor(private db: DB, private embed: Embedder = localEmbedder) {}

  /** Loads stored job vectors. */
  ready(): Promise<void> {
    return (this.loading ??= (async () => {
      const rows = await this.db.all<{ id: number; embedding: Uint8Array }>(
        "SELECT id, embedding FROM jobs WHERE status = 'OPEN' AND embedding_v = ?", [MATCH_VERSION]);
      for (const r of rows) this.vecs.set(r.id, fromBytes(r.embedding));
      this.version++;
    })());
  }

  get size() { return this.vecs.size; }

  /** Embeds open jobs that have no vector yet (or one from an older version). Returns how many it embedded. */
  fill(opts: { batch?: number; max?: number; pauseMs?: number; dutyCycle?: number } = {}): Promise<number> {
    return (this.filling ??= this.doFill(opts).finally(() => { this.filling = null; }));
  }

  private async doFill({ batch = 16, max = Infinity, pauseMs = 0, dutyCycle = 1 }: { batch?: number; max?: number; pauseMs?: number; dutyCycle?: number }) {
    await this.ready();
    let done = 0;
    while (done < max) {
      const rows = await this.db.all<{ id: number; title: string; description_text: string }>(
        `SELECT id, title, description_text FROM jobs WHERE status = 'OPEN' AND (embedding_v IS DISTINCT FROM ?)
         ORDER BY posted_at DESC, id DESC LIMIT ?`, [MATCH_VERSION, Math.min(batch, max - done)]);
      if (!rows.length) break;
      const started = Date.now();
      const out = await this.embed(rows.map((r) => jobText(r.title, r.description_text)));
      // On a small shared CPU, rest in proportion to the work so requests stay responsive.
      const rest = dutyCycle < 1 ? ((Date.now() - started) * (1 - dutyCycle)) / dutyCycle : 0;
      for (let i = 0; i < rows.length; i++) {
        await this.db.run("UPDATE jobs SET embedding = ?, embedding_v = ? WHERE id = ?", [toBytes(out[i]), MATCH_VERSION, rows[i].id]);
        this.vecs.set(rows[i].id, out[i]);
      }
      done += rows.length;
      if (pauseMs || rest) await new Promise((r) => setTimeout(r, pauseMs + rest));
    }
    // Closed jobs drop out.
    if (done) {
      const open = new Set((await this.db.all<{ id: number }>("SELECT id FROM jobs WHERE status = 'OPEN'")).map((r) => r.id));
      for (const id of this.vecs.keys()) if (!open.has(id)) this.vecs.delete(id);
      this.version++;
    }
    return done;
  }

  /** Splits and embeds a resume, for storing with the user. */
  async embedResume(text: string): Promise<{ chunks: string[]; vectors: Buffer } | null> {
    const chunks = resumeChunks(text);
    if (!chunks.length) return null;
    return { chunks, vectors: toBytes(flat(await this.embed(chunks))) };
  }

  private warned = false;

  /** Scores for every open job with a vector, or null without a resume (or if the model can't run). */
  async scores(userId: number): Promise<UserScores | null> {
    try {
      return await this.computeScores(userId);
    } catch (e) {
      // Matching is an extra: a missing or broken model must never break job pages.
      if (!this.warned) console.error("Resume matching unavailable:", e);
      this.warned = true;
      return null;
    }
  }

  private async computeScores(userId: number): Promise<UserScores | null> {
    await this.ready();
    const u = await this.db.get<{ resume_text: string | null; resume_updated_at: string | Date | null; resume_chunks: string[] | null; resume_vectors: Uint8Array | null }>(
      "SELECT resume_text, resume_updated_at, resume_chunks, resume_vectors FROM users WHERE id = ?", [userId]);
    if (!u?.resume_text || !this.vecs.size) return null;
    const key = `${new Date(u.resume_updated_at ?? 0).getTime()}:${this.version}`;
    const cached = this.users.get(userId);
    if (cached?.key === key) return cached;

    let chunks = u.resume_chunks, vectors = u.resume_vectors ? fromBytes(u.resume_vectors) : null;
    if (!chunks || !vectors) { // resumes uploaded before matching existed
      const e = await this.embedResume(u.resume_text);
      if (!e) return null;
      await this.db.run("UPDATE users SET resume_chunks = ?::jsonb, resume_vectors = ? WHERE id = ?", [JSON.stringify(e.chunks), e.vectors, userId]);
      chunks = e.chunks; vectors = fromBytes(e.vectors);
    }
    // Meaning: the job's similarity to the resume as a whole (the normalized mean of its passages).
    const mean = new Float32Array(DIMS);
    for (let i = 0; i < vectors.length; i++) mean[i % DIMS] += vectors[i];
    const norm = Math.hypot(...mean) || 1;
    for (let d = 0; d < DIMS; d++) mean[d] /= norm;
    const ids = [...this.vecs.keys()];
    const semantic = ids.map((id) => fit(this.vecs.get(id)!, mean, 1).score);
    // Words: PostgreSQL full-text rank of the job for the resume's words.
    const q = resumeQuery(u.resume_text);
    const ranks = new Map<number, number>();
    if (q) for (const r of await this.db.all<{ id: number; r: number }>(
      "SELECT id, ts_rank(search, to_tsquery('english', ?)) AS r FROM jobs WHERE status = 'OPEN'", [q])) ranks.set(r.id, r.r);
    const zs = zscores(semantic), zk = zscores(ids.map((id) => ranks.get(id) ?? 0));
    const byJob = new Map(ids.map((id, i) => [id, zs[i] + KEYWORD_WEIGHT * zk[i]]));
    const s: UserScores = { key, byJob, sorted: Float64Array.from(byJob.values()).sort(), chunks, vectors };
    this.users.set(userId, s);
    if (this.users.size > 500) this.users.delete(this.users.keys().next().value!);
    return s;
  }

  /** Where a job ranks among all open jobs for this resume, and the resume passage closest to it. */
  async fitFor(userId: number, jobId: number): Promise<JobFit | null> {
    const s = await this.scores(userId);
    const score = s?.byJob.get(jobId);
    if (!s || score == null) return null;
    let lo = 0, hi = s.sorted.length; // jobs scoring below this one
    while (lo < hi) { const m = (lo + hi) >> 1; if (s.sorted[m] < score) lo = m + 1; else hi = m; }
    const percentile = Math.floor((lo / s.sorted.length) * 100);
    const { best } = fit(this.vecs.get(jobId)!, s.vectors, 1);
    return { percentile, top: Math.max(1, 100 - percentile), label: fitLabel(percentile), reason: s.chunks[best] ?? null };
  }

  forget(userId: number) { this.users.delete(userId); }
}
