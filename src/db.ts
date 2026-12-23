import { readdirSync, readFileSync } from "node:fs";
import { fillRequirements } from "./eligibility/fill.js";
import pg from "pg";
import { PGlite, type PGliteInterface } from "@electric-sql/pglite";
import { hashPassword } from "./auth.js";
import { categoryOf, extractSkills } from "./ingest/normalize.js";

/**
 * The one database interface the app uses. Two drivers implement it:
 * - PostgreSQL over the network (node-postgres), used in production (Neon) and in CI.
 * - PGlite, the same PostgreSQL engine compiled to WebAssembly and run in-process, used
 *   for local development and tests, so they run the exact SQL production runs, with no server.
 * SQL uses `?` placeholders; they are rewritten to PostgreSQL's `$1, $2, ...`.
 * Every statement is counted, so tests and the benchmark can prove what a GraphQL query costs.
 */
export interface DB {
  queryCount: number;
  all<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  /** Runs a statement and returns the number of rows it changed. */
  run(sql: string, params?: unknown[]): Promise<number>;
  /** Runs several statements with no parameters (used for migrations). */
  exec(sql: string): Promise<void>;
  /** Runs fn in one transaction: all of its statements commit together or none do. */
  tx<T>(fn: (db: DB) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const DATE_OID = 1082;

export function toPg(sql: string): string {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

type Runner = (sql: string, params: unknown[]) => Promise<{ rows: unknown[]; changed: number }>;

function wrap(run: Runner, exec: (sql: string) => Promise<void>, tx: DB["tx"], close: () => Promise<void>, counter: { n: number }): DB {
  const db: DB = {
    get queryCount() {
      return counter.n;
    },
    set queryCount(v: number) {
      counter.n = v;
    },
    async all<T>(sql: string, params: unknown[] = []) {
      counter.n++;
      return (await run(toPg(sql), params)).rows as T[];
    },
    async get<T>(sql: string, params: unknown[] = []) {
      counter.n++;
      return (await run(toPg(sql), params)).rows[0] as T | undefined;
    },
    async run(sql: string, params: unknown[] = []) {
      counter.n++;
      return (await run(toPg(sql), params)).changed;
    },
    exec,
    tx,
    close,
  };
  return db;
}

/** PostgreSQL over the network. Dates come back as 'YYYY-MM-DD' strings, not JS Dates. */
async function openPostgres(url: string): Promise<DB> {
  const pool = new pg.Pool({
    connectionString: url,
    max: Number(process.env.DB_POOL_SIZE ?? 5),
    types: { getTypeParser: ((oid: number, format?: "text" | "binary") => (oid === DATE_OID ? (v: string) => v : pg.types.getTypeParser(oid, format))) as typeof pg.types.getTypeParser },
  });
  const counter = { n: 0 };
  const runOn = (c: pg.Pool | pg.PoolClient): Runner => async (sql, params) => {
    const r = await c.query(sql, params);
    return { rows: r.rows, changed: r.rowCount ?? 0 };
  };
  const tx: DB["tx"] = async (fn) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const inner = wrap(runOn(client), async (s) => void (await client.query(s)), (f) => f(inner), async () => {}, counter);
      const out = await fn(inner);
      await client.query("COMMIT");
      return out;
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  };
  return wrap(runOn(pool), async (s) => void (await pool.query(s)), tx, () => pool.end(), counter);
}

/** In-process PostgreSQL (WebAssembly). dataDir: undefined for in-memory, or a folder to keep data. */
export async function openPGlite(dataDir?: string, from?: PGliteInterface): Promise<DB> {
  const lite = from ?? new PGlite(dataDir, { parsers: { [DATE_OID]: (v: string) => v } });
  return wrapPGlite(lite);
}

function wrapPGlite(lite: PGliteInterface): DB & { lite: PGliteInterface } {
  const counter = { n: 0 };
  type Q = { query: PGliteInterface["query"]; exec: PGliteInterface["exec"] };
  // Parsers are passed on every query because a cloned PGlite does not keep the ones it was created with.
  const runOn = (c: Q): Runner => async (sql, params) => {
    const r = await c.query(sql, params, { parsers: { [DATE_OID]: (v: string) => v } });
    return { rows: r.rows, changed: r.affectedRows ?? 0 };
  };
  const tx: DB["tx"] = (fn) =>
    lite.transaction(async (t) => {
      const inner = wrap(runOn(t as unknown as Q), async (s) => void (await t.exec(s)), (f) => f(inner), async () => {}, counter);
      return fn(inner);
    });
  const db = wrap(runOn(lite), async (s) => void (await lite.exec(s)), tx, () => lite.close(), counter);
  return Object.assign(db, { lite });
}

/** Opens the database named by DATABASE_URL (PostgreSQL), or an in-process one, and migrates it. */
export async function openDb(url = process.env.DATABASE_URL): Promise<DB> {
  const db = url ? await openPostgres(url) : await openPGlite(process.env.PGLITE_DIR);
  await migrate(db);
  db.queryCount = 0;
  return db;
}

const MIGRATIONS_DIR = new URL("../migrations/", import.meta.url);

/** Applies each migrations/NNN_*.sql file once, in order, each in its own transaction. */
export async function migrate(db: DB): Promise<string[]> {
  await db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");
  const done = new Set((await db.all<{ version: string }>("SELECT version FROM schema_migrations")).map((r) => r.version));
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => /^\d+_.*\.sql$/.test(f)).sort();
  const applied: string[] = [];
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = readFileSync(new URL(file, MIGRATIONS_DIR), "utf8");
    await db.tx(async (t) => {
      await t.exec(sql);
      await t.run("INSERT INTO schema_migrations (version) VALUES (?)", [file]);
    });
    applied.push(file);
  }
  return applied;
}

export const DEMO_PASSWORD = "demo-password";

const DEMO_RESUME = `Alex Rivera
Software engineer, recent computer science graduate. alex@example.com

Skills: Python, TypeScript, React, Node.js, SQL, PostgreSQL, AWS, Docker, Git

Experience
Software Engineering Intern, Brightline Analytics (Jun 2025 - Aug 2025)
- Built REST APIs in Node.js and TypeScript backed by PostgreSQL
- Wrote data pipelines in Python and SQL that load daily usage data

Projects
- Job tracker web app in React with a GraphQL API
- Image classifier in Python and PyTorch

Education
B.S. Computer Science, 2025`;

const DEMO_JOBS = [
  { title: "Software Engineer, New Grad", level: "ENTRY", location: "New York, NY", remote: false, dept: "Engineering", min: 120000, max: 150000,
    body: "Join our product engineering team and ship features used by thousands of small businesses.\n\nWhat you'll do:\n- Build features end to end with React, TypeScript and Node.js\n- Design PostgreSQL schemas and GraphQL APIs\n- Write tests and review code with senior engineers\n\nWhat we look for:\n- A degree in computer science or similar, or equivalent experience\n- Projects that show you can build and ship software\n- Curiosity and clear communication" },
  { title: "Data Engineer", level: "MID", location: "Remote, United States", remote: true, dept: "Data", min: 135000, max: 170000,
    body: "Own the pipelines that power our analytics and machine learning.\n\nWhat you'll do:\n- Build batch and streaming pipelines with Python, SQL, Spark and Kafka\n- Model data in Snowflake with dbt\n- Keep data quality high with tests and monitoring\n\nWhat we look for:\n- 2+ years building data pipelines\n- Strong SQL and Python\n- Experience with AWS or GCP" },
  { title: "Machine Learning Engineer Intern", level: "INTERN", location: "San Francisco, CA", remote: false, dept: "Machine Learning", min: null, max: null,
    body: "Spend the summer building machine learning features that reach real customers.\n\nWhat you'll do:\n- Train and evaluate models in Python and PyTorch\n- Work on retrieval and LLM features (RAG)\n- Present your results to the team\n\nWhat we look for:\n- Currently pursuing a degree in computer science, data science or similar\n- Coursework or projects in machine learning" },
  { title: "Full Stack Engineer", level: "MID", location: "Austin, TX", remote: false, dept: "Engineering", min: 140000, max: 180000,
    body: "Build the customer dashboard from the database to the browser.\n\nWhat you'll do:\n- Ship React and TypeScript front ends backed by Node.js services\n- Improve performance of PostgreSQL queries\n- Deploy with Docker on AWS\n\nWhat we look for:\n- 3+ years of full stack experience\n- Comfort owning features end to end" },
] as const;

/** Creates the demo accounts and a demo employer with a few Easy Apply jobs. Safe to run once on an empty database. */
export async function seed(db: DB) {
  const hash = hashPassword(DEMO_PASSWORD);
  await db.tx(async (t) => {
    const company = (await t.get<{ id: number }>(
      `INSERT INTO companies (name, slug, source, website, about) VALUES ('Northwind Labs (demo)', 'northwind-labs', 'employer', NULL,
       'A demo company. Its jobs use Easy Apply, so you can try applying and the employer side of JobGraph.') RETURNING id`,
    ))!;
    const employer = (await t.get<{ id: number }>(
      `INSERT INTO users (name, email, password_hash, role, company_id, headline) VALUES ('Jordan Lee', 'employer@example.com', ?, 'EMPLOYER', ?, 'Recruiter at Northwind Labs') RETURNING id`,
      [hash, company.id],
    ))!;
    await t.run(
      `INSERT INTO users (name, email, password_hash, role, headline, location, skills, resume_text, resume_filename, resume_file, resume_updated_at,
         work_authorization, graduation, years_experience)
       VALUES ('Alex Rivera', 'candidate@example.com', ?, 'CANDIDATE', 'Software engineer, new grad', 'New York, NY', 'Python,TypeScript,React,SQL', ?, 'alex-rivera-resume.txt', ?, now(),
         'STUDENT_VISA', '2027-05', 1)`,
      [hash, DEMO_RESUME, Buffer.from(DEMO_RESUME)],
    );
    for (const j of DEMO_JOBS) {
      const html = j.body.split("\n\n").map((b) => b.split("\n").some((l) => l.startsWith("- "))
        ? `<p>${b.split("\n")[0]}</p><ul>${b.split("\n").slice(1).map((l) => `<li>${l.slice(2)}</li>`).join("")}</ul>` : `<p>${b}</p>`).join("");
      const job = (await t.get<{ id: number }>(
        `INSERT INTO jobs (company_id, company_name, title, location, remote, level, department, salary_min, salary_max, posted_at, source,
           description_html, description_text, posted_by, category) VALUES (?, 'Northwind Labs (demo)', ?, ?, ?, ?, ?, ?, ?, CURRENT_DATE, 'employer', ?, ?, ?, ?) RETURNING id`,
        [company.id, j.title, j.location, j.remote, j.level, j.dept, j.min, j.max, html, j.body, employer.id, categoryOf(j.title, j.dept)],
      ))!;
      const skills = extractSkills(j.title, j.body);
      if (skills.length) await t.run(`INSERT INTO job_skills (job_id, skill) VALUES ${skills.map(() => "(?, ?)").join(", ")}`, skills.flatMap((s) => [job.id, s]));
    }
  });
  await fillRequirements(db);
  db.queryCount = 0;
}
