import Database from "better-sqlite3";
import { hashPassword } from "./auth.js";

export type DB = Database.Database & { queryCount: number };

/** Opens a database and counts every SQL statement that runs, so tests and the
 * benchmark can prove how many round trips a GraphQL query costs. */
export function openDb(file = ":memory:"): DB {
  const raw = new Database(file) as DB;
  raw.queryCount = 0;
  const prepare = raw.prepare.bind(raw);
  raw.prepare = ((sql: string) => {
    const stmt = prepare(sql);
    for (const m of ["get", "all", "run"] as const) {
      const fn = (stmt as any)[m].bind(stmt);
      (stmt as any)[m] = (...args: unknown[]) => {
        raw.queryCount++;
        return fn(...args);
      };
    }
    return stmt;
  }) as typeof raw.prepare;
  raw.pragma("foreign_keys = ON");
  migrate(raw);
  return raw;
}

function migrate(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL, skills TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS companies (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, industry TEXT NOT NULL, hq_city TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS jobs (
      id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id),
      title TEXT NOT NULL, location TEXT NOT NULL, remote INTEGER NOT NULL,
      salary_min INTEGER NOT NULL, salary_max INTEGER NOT NULL, posted_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS job_skills (
      job_id INTEGER NOT NULL REFERENCES jobs(id), skill TEXT NOT NULL, PRIMARY KEY (job_id, skill)
    );
    CREATE TABLE IF NOT EXISTS applications (
      id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
      job_id INTEGER NOT NULL REFERENCES jobs(id), status TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '', applied_at TEXT NOT NULL,
      UNIQUE (user_id, job_id)
    );
    CREATE INDEX IF NOT EXISTS idx_jobs_company ON jobs(company_id);
    CREATE INDEX IF NOT EXISTS idx_apps_user ON applications(user_id);
    CREATE INDEX IF NOT EXISTS idx_apps_job ON applications(job_id);
  `);
}

/** Small deterministic PRNG so every seed run produces the same data. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const INDUSTRIES = ["Fintech", "Healthcare", "E-commerce", "AI Infrastructure", "Logistics", "Media"];
const CITIES = ["New York", "San Francisco", "Seattle", "Austin", "Boston", "Chicago"];
const TITLES = ["Software Engineer", "Data Engineer", "ML Engineer", "Backend Engineer", "Full Stack Engineer", "Data Scientist", "AI Engineer"];
const SKILLS = ["Python", "TypeScript", "React", "Node.js", "SQL", "GraphQL", "AWS", "Docker", "Kubernetes", "Java", "Spark", "PyTorch", "LLMs", "RAG", "PostgreSQL", "Kafka"];
const STATUSES = ["APPLIED", "INTERVIEW", "OFFER", "REJECTED"];

export const DEMO_PASSWORD = "demo-password";

export function seed(db: DB, opts = { companies: 20, jobs: 200, users: 5, applications: 300 }) {
  const r = rng(42);
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
  const tx = db.transaction(() => {
    const addCompany = db.prepare("INSERT INTO companies (name, industry, hq_city) VALUES (?, ?, ?)");
    for (let i = 1; i <= opts.companies; i++) addCompany.run(`Company ${i}`, pick(INDUSTRIES), pick(CITIES));

    const addJob = db.prepare(
      "INSERT INTO jobs (company_id, title, location, remote, salary_min, salary_max, posted_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    );
    const addSkill = db.prepare("INSERT OR IGNORE INTO job_skills (job_id, skill) VALUES (?, ?)");
    for (let i = 1; i <= opts.jobs; i++) {
      const min = 80 + Math.floor(r() * 60);
      const day = String(1 + Math.floor(r() * 28)).padStart(2, "0");
      addJob.run(1 + Math.floor(r() * opts.companies), pick(TITLES), pick(CITIES), r() < 0.3 ? 1 : 0,
        min * 1000, (min + 20 + Math.floor(r() * 40)) * 1000, `2026-11-${day}`);
      const n = 3 + Math.floor(r() * 3);
      for (let k = 0; k < n; k++) addSkill.run(i, pick(SKILLS));
    }

    const addUser = db.prepare("INSERT INTO users (name, email, password_hash, skills) VALUES (?, ?, ?, ?)");
    const hash = hashPassword(DEMO_PASSWORD);
    for (let i = 1; i <= opts.users; i++) {
      const skills = new Set<string>();
      while (skills.size < 5) skills.add(pick(SKILLS));
      addUser.run(`User ${i}`, `user${i}@example.com`, hash, [...skills].join(","));
    }

    const addApp = db.prepare(
      "INSERT OR IGNORE INTO applications (user_id, job_id, status, applied_at) VALUES (?, ?, ?, ?)"
    );
    for (let i = 0; i < opts.applications; i++) {
      const day = String(1 + Math.floor(r() * 28)).padStart(2, "0");
      addApp.run(1 + Math.floor(r() * opts.users), 1 + Math.floor(r() * opts.jobs), pick(STATUSES), `2026-12-${day}`);
    }
  });
  tx();
  db.queryCount = 0;
}
