import { openDb, seed, type DB } from "../src/db.js";
import { buildServer, type ServerOptions } from "../src/server.js";

export function setup(opts: ServerOptions = {}) {
  const db: DB = openDb();
  seed(db);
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
