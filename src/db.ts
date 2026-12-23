import { readdirSync, readFileSync } from "node:fs";
import pg from "pg";
import { PGlite, type PGliteInterface } from "@electric-sql/pglite";
import { hashPassword } from "./auth.js";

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
  const runOn = (c: Q): Runner => async (sql, params) => {
    const r = await c.query(sql, params);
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

/** Inserts rows in one multi-row statement. */
async function insertMany(db: DB, head: string, rows: unknown[][], tail = "") {
  if (!rows.length) return;
  const one = `(${rows[0].map(() => "?").join(", ")})`;
  await db.run(`${head} VALUES ${rows.map(() => one).join(", ")} ${tail}`, rows.flat());
}

/** Fills an empty database with the same demo data every time. */
export async function seed(db: DB, opts = { companies: 20, jobs: 200, users: 5, applications: 300 }) {
  const r = rng(42);
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
  const companies: unknown[][] = [];
  for (let i = 1; i <= opts.companies; i++) companies.push([`Company ${i}`, pick(INDUSTRIES), pick(CITIES)]);
  const jobs: unknown[][] = [];
  const skills: unknown[][] = [];
  for (let i = 1; i <= opts.jobs; i++) {
    const min = 80 + Math.floor(r() * 60);
    const day = String(1 + Math.floor(r() * 28)).padStart(2, "0");
    jobs.push([1 + Math.floor(r() * opts.companies), pick(TITLES), pick(CITIES), r() < 0.3,
      min * 1000, (min + 20 + Math.floor(r() * 40)) * 1000, `2026-11-${day}`]);
    const n = 3 + Math.floor(r() * 3);
    for (let k = 0; k < n; k++) skills.push([i, pick(SKILLS)]);
  }
  const hash = hashPassword(DEMO_PASSWORD);
  const users: unknown[][] = [];
  for (let i = 1; i <= opts.users; i++) {
    const s = new Set<string>();
    while (s.size < 5) s.add(pick(SKILLS));
    users.push([`User ${i}`, `user${i}@example.com`, hash, [...s].join(",")]);
  }
  const apps: unknown[][] = [];
  for (let i = 0; i < opts.applications; i++) {
    const day = String(1 + Math.floor(r() * 28)).padStart(2, "0");
    apps.push([1 + Math.floor(r() * opts.users), 1 + Math.floor(r() * opts.jobs), pick(STATUSES), `2026-12-${day}`]);
  }
  await db.tx(async (t) => {
    await insertMany(t, "INSERT INTO companies (name, industry, hq_city)", companies);
    await insertMany(t, "INSERT INTO jobs (company_id, title, location, remote, salary_min, salary_max, posted_at)", jobs);
    await insertMany(t, "INSERT INTO job_skills (job_id, skill)", skills, "ON CONFLICT DO NOTHING");
    await insertMany(t, "INSERT INTO users (name, email, password_hash, skills)", users);
    await insertMany(t, "INSERT INTO applications (user_id, job_id, status, applied_at)", apps, "ON CONFLICT DO NOTHING");
  });
  db.queryCount = 0;
}
