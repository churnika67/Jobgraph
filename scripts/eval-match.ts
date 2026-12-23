// Compares ways of ranking open jobs for a resume. Each sample resume in scripts/match-eval/resumes
// names the job titles that count as relevant; the score is how many of the top 20 (and 50) are relevant.
// Run against a database with real jobs: DATABASE_URL=... npm run eval:match (PEEK=<ranker name> prints top titles)
import { readdirSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { openDb } from "../src/db.js";
import { extractSkills } from "../src/ingest/normalize.js";
import { DIMS, localEmbedder } from "../src/match/embed.js";
import { jobText, resumeChunks } from "../src/match/text.js";
import { fit } from "../src/match/score.js";

const db = await openDb();
const jobs = await db.all<{ id: number; title: string; description_text: string }>(
  "SELECT id, title, description_text FROM jobs WHERE status = 'OPEN' ORDER BY id");
const skillRows = await db.all<{ job_id: number; skill: string }>("SELECT job_id, skill FROM job_skills");
const jobSkills = new Map<number, string[]>();
for (const r of skillRows) jobSkills.set(r.job_id, [...(jobSkills.get(r.job_id) ?? []), r.skill]);

// Job vectors, cached between runs.
const cache = `/tmp/jobgraph-jobvecs-${jobs.length}-${jobs.at(-1)?.id}.bin`;
let vecs: Float32Array;
if (existsSync(cache)) vecs = new Float32Array(new Uint8Array(readFileSync(cache)).buffer);
else {
  vecs = new Float32Array(jobs.length * DIMS);
  const t = Date.now();
  for (let i = 0; i < jobs.length; i += 32) {
    const out = await localEmbedder(jobs.slice(i, i + 32).map((j) => jobText(j.title, j.description_text)));
    out.forEach((v, k) => vecs.set(v, (i + k) * DIMS));
  }
  console.log(`Embedded ${jobs.length} jobs in ${((Date.now() - t) / 1000).toFixed(0)} s.`);
  writeFileSync(cache, Buffer.from(vecs.buffer));
}
const jobVec = (i: number) => vecs.subarray(i * DIMS, (i + 1) * DIMS);

type Ranker = (resume: string) => Promise<number[]>; // scores, one per job
const rankers: Record<string, Ranker> = {
  "Skill overlap (current)": async (resume) => {
    const mine = new Set(extractSkills("", resume));
    return jobs.map((j) => { const s = jobSkills.get(j.id) ?? []; return s.length ? s.filter((x) => mine.has(x)).length / s.length : 0; });
  },
  "Full-text (resume words)": async (resume) => {
    const words = [...new Set(resume.toLowerCase().match(/[a-z][a-z+#.]{2,}/g) ?? [])].map((w) => w.replace(/[^a-z]/g, "")).filter((w) => w.length > 2);
    const rows = await db.all<{ id: number; r: number }>(
      "SELECT id, ts_rank(search, to_tsquery('english', ?)) AS r FROM jobs WHERE status = 'OPEN' ORDER BY id",
      [words.map((w) => `${w}:*`).join(" | ")]);
    return rows.map((r) => r.r);
  },
  "Embedding, whole resume": async (resume) => {
    const [v] = await localEmbedder([resume.slice(0, 2000)]);
    return jobs.map((_, i) => fit(jobVec(i), v, 1).score);
  },
  "Embedding, mean of passages": async (resume) => {
    const chunks = await localEmbedder(resumeChunks(resume));
    const m = new Float32Array(DIMS); for (const c of chunks) for (let d = 0; d < DIMS; d++) m[d] += c[d];
    const norm = Math.hypot(...m); for (let d = 0; d < DIMS; d++) m[d] /= norm;
    return jobs.map((_, i) => fit(jobVec(i), m, 1).score);
  },
  "Hybrid: mean passages + full-text": async (resume) => {
    const z = (a: number[]) => { const mu = a.reduce((s, x) => s + x, 0) / a.length; const sd = Math.sqrt(a.reduce((s, x) => s + (x - mu) ** 2, 0) / a.length) || 1; return a.map((x) => (x - mu) / sd); };
    const e = z(await rankers["Embedding, mean of passages"](resume)), t = z(await rankers["Full-text (resume words)"](resume));
    return e.map((x, i) => x + 0.5 * t[i]);
  },
  "Embedding, best passage": async (resume) => {
    const chunks = await localEmbedder(resumeChunks(resume));
    const flat = new Float32Array(chunks.length * DIMS); chunks.forEach((c, k) => flat.set(c, k * DIMS));
    return jobs.map((_, i) => fit(jobVec(i), flat, 1).score);
  },
  "Embedding, top 3 passages": async (resume) => {
    const chunks = await localEmbedder(resumeChunks(resume));
    const flat = new Float32Array(chunks.length * DIMS); chunks.forEach((c, k) => flat.set(c, k * DIMS));
    return jobs.map((_, i) => fit(jobVec(i), flat, 3).score);
  },
};

const dir = new URL("./match-eval/resumes/", import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith(".txt")).sort();
const results: Record<string, { p20: number[]; p50: number[] }> = {};
for (const f of files) {
  const raw = readFileSync(new URL(f, dir), "utf8");
  const relevant = new RegExp(raw.match(/^# relevant: (.+)$/m)![1], "i");
  const resume = raw.replace(/^#.*\n/, "");
  const base = jobs.filter((j) => relevant.test(j.title)).length;
  const line: string[] = [];
  for (const [name, rank] of Object.entries(rankers)) {
    const scores = await rank(resume);
    const order = jobs.map((_, i) => i).sort((a, b) => scores[b] - scores[a] || jobs[b].id - jobs[a].id);
    const at = (k: number) => order.slice(0, k).filter((i) => relevant.test(jobs[i].title)).length / k;
    (results[name] ??= { p20: [], p50: [] }).p20.push(at(20));
    results[name].p50.push(at(50));
    line.push(`${(at(20) * 100).toFixed(0)}%`);
    if (process.env.PEEK && name.startsWith(process.env.PEEK)) console.log(f, order.slice(0, 12).map((i) => jobs[i].title).join(" | "));
  }
  console.log(`${f.padEnd(22)} base rate ${((base / jobs.length) * 100).toFixed(1)}%  P@20: ${line.join("  ")}`);
}
const avg = (a: number[]) => (a.reduce((s, x) => s + x, 0) / a.length) * 100;
console.log("\nRanker                       P@20    P@50");
for (const [name, r] of Object.entries(results)) console.log(`${name.padEnd(28)} ${avg(r.p20).toFixed(1).padStart(5)}%  ${avg(r.p50).toFixed(1).padStart(5)}%`);
await db.close();
