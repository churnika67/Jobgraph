import type { PGliteInterface as PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { openDb, openPGlite, migrate, seed, type DB } from "../src/db.js";
import { buildServer, type ServerOptions } from "../src/server.js";

// Tests run on a real PostgreSQL server when TEST_DATABASE_URL is set (CI does this),
// and on in-process PostgreSQL (PGlite) otherwise. Either way, the database is migrated and
// seeded once, and every test gets its own copy, so tests never share state.
const SERVER = process.env.TEST_DATABASE_URL;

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
    await seed(t);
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
    await migrate(db);
    await seed(db);
    return db.lite;
  })();
  const db = await openPGlite(undefined, await (await template).clone());
  db.queryCount = 0;
  return db;
}

export async function setup(opts: ServerOptions = {}) {
  const db = await freshDb();
  const yoga = buildServer(db, opts);
  async function gql(query: string, variables: Record<string, unknown> = {}, token?: string) {
    const res = await yoga.fetch("http://test/graphql", {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ query, variables }),
    });
    return (await res.json()) as { data?: any; errors?: { message: string; extensions?: { code?: string } }[] };
  }
  async function login(n = 1) {
    const r = await gql(`mutation($e:String!){ login(email:$e, password:"demo-password"){ token } }`, { e: `user${n}@example.com` });
    return r.data.login.token as string;
  }
  return { db, gql, login, yoga };
}

export const NESTED_JOBS = /* GraphQL */ `
  query { jobs(first: 50) { edges { node { id title company { name industry } skills applicationCount } } } }
`;
