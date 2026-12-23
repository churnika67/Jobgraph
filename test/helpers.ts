import pg from "pg";
import type { PGliteInterface as PGlite } from "@electric-sql/pglite";
import { openDb, openPGlite, migrate, seed, type DB } from "../src/db.js";
import { importJobs } from "../src/ingest/run.js";
import { buildServer, type ServerOptions } from "../src/server.js";
import { FIXTURE_BOARDS, fixtureFetch, fixtureState } from "./fixtures.js";

// Tests run on a real PostgreSQL server when TEST_DATABASE_URL is set (CI does this),
// and on in-process PostgreSQL (PGlite) otherwise. Either way, the database is migrated,
// seeded and filled from the fixture boards once, and every test gets its own copy.
const SERVER = process.env.TEST_DATABASE_URL;

async function fill(db: DB) {
  await migrate(db);
  await seed(db);
  await importJobs(db, { boards: FIXTURE_BOARDS, fetchFn: fixtureFetch(fixtureState()) });
}

let serverTemplate: Promise<void> | undefined;
let copies = 0;
async function freshServerDb(): Promise<DB> {
  const admin = new pg.Client({ connectionString: SERVER });
  await admin.connect();
  const url = (name: string) => { const u = new URL(SERVER!); u.pathname = `/${name}`; return u.toString(); };
  // One template per test worker process, so parallel test files never touch each other's.
  const tpl = `jobgraph_template_${process.pid}`;
  serverTemplate ??= (async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${tpl} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${tpl}`);
    const t = await openDb(url(tpl));
    await fill(t);
    await t.close();
  })();
  await serverTemplate;
  const name = `jobgraph_test_${process.pid}_${++copies}`;
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${name} TEMPLATE ${tpl}`);
  await admin.end();
  const db = await openDb(url(name));
  db.queryCount = 0;
  return db;
}

let template: Promise<PGlite> | undefined;
async function freshDb(): Promise<DB> {
  if (SERVER) return freshServerDb();
  template ??= (async () => {
    const db = (await openPGlite()) as DB & { lite: PGlite };
    await fill(db);
    return db.lite;
  })();
  const db = await openPGlite(undefined, await (await template).clone());
  db.queryCount = 0;
  return db;
}

export type Gql = (query: string, variables?: Record<string, unknown>, token?: string) => Promise<{ data?: any; errors?: { message: string; extensions?: { code?: string } }[] }>;

export async function setup(opts: ServerOptions = {}) {
  const db = await freshDb();
  const yoga = buildServer(db, opts);
  const gql: Gql = async (query, variables = {}, token) => {
    const res = await yoga.fetch("http://test/graphql", {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ query, variables }),
    });
    return res.json() as any;
  };
  const loginAs = async (email: string, password = "demo-password") => {
    const r = await gql(`mutation($e:String!,$p:String!){ login(email:$e, password:$p){ token } }`, { e: email, p: password });
    if (!r.data) throw new Error(JSON.stringify(r.errors));
    return r.data.login.token as string;
  };
  const signUp = async (input: Record<string, unknown>) => {
    const r = await gql(`mutation($i:SignUpInput!){ signUp(input:$i){ token user { id } } }`, { i: { password: "password123", ...input } });
    if (!r.data) throw new Error(JSON.stringify(r.errors));
    return { token: r.data.signUp.token as string, id: r.data.signUp.user.id as string };
  };
  /** Sends a resume through the GraphQL multipart upload spec, like the browser does. */
  const upload = async (token: string, name: string, bytes: Uint8Array | string) => {
    const form = new FormData();
    form.append("operations", JSON.stringify({ query: "mutation($f: File!){ uploadResume(file: $f){ resume { filename skills } } }", variables: { f: null } }));
    form.append("map", JSON.stringify({ 0: ["variables.f"] }));
    form.append("0", new File([typeof bytes === "string" ? bytes : new Uint8Array(bytes)], name));
    const res = await yoga.fetch("http://test/graphql", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: form });
    return res.json() as Promise<any>;
  };
  return { db, gql, yoga, loginAs, signUp, upload, candidate: () => loginAs("candidate@example.com"), employer: () => loginAs("employer@example.com") };
}

export const code = (r: { errors?: { extensions?: { code?: string } }[] }) => r.errors?.[0]?.extensions?.code;

export const NESTED_JOBS = /* GraphQL */ `
  query { jobs(first: 50) { edges { node { id title company { name } skills applicationCount } } } }
`;
