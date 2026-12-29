import { createServer } from "node:http";
import { openDb, seed } from "./db.js";
import { buildServer } from "./server.js";
import { importDue, importJobs } from "./ingest/run.js";
import { isTechRole } from "./ingest/normalize.js";
import { fillRequirements } from "./eligibility/fill.js";
import { linkCompanies, loadH1b } from "./h1b.js";
import { Matcher } from "./match/matcher.js";
import { checkSavedSearches } from "./alerts.js";
import { makePubSub } from "./pubsub.js";

if (process.env.NODE_ENV === "production" && !process.env.JWT_SECRET) {
  console.error("JWT_SECRET must be set in production.");
  process.exit(1);
}

// DATABASE_URL points at PostgreSQL (for example Neon). Without it, an in-process PostgreSQL
// (PGlite) is used, in memory or in PGLITE_DIR, so the app runs with no setup.
const db = await openDb();
const { n } = (await db.get<{ n: number }>("SELECT COUNT(*)::int AS n FROM users"))!;
if (n === 0 && process.env.SEED !== "0") {
  await seed(db);
  console.log("Created the demo accounts and demo employer.");
}

// Jobs read by an older version of the rules reader are read again.
await fillRequirements(db);
// Public H-1B filing data, loaded once per data year.
const h1b = await loadH1b(db);
if (h1b) console.log(`Loaded H-1B data for ${h1b} employers.`);
await linkCompanies(db);

// Real jobs: import from the company boards when the last import is more than 20 hours old.
// Checked at start-up and every hour while the server is awake. IMPORT=0 turns it off.
const pubsub = makePubSub();
let importing = false;
async function refreshJobs() {
  if (importing || process.env.IMPORT === "0") return;
  importing = true;
  try {
    if (await importDue(db)) {
      const r = await importJobs(db, { keep: isTechRole });
      console.log(`Imported jobs: ${r.boards} boards, ${r.seen} seen, ${r.inserted} new, ${r.updated} changed, ${r.closed} closed, ${r.pruned} removed.`);
      if (r.errors.length) console.log(`Import errors: ${r.errors.join("; ")}`);
      const a = await checkSavedSearches(db, (userId, n) => pubsub.publish("notificationAdded", userId, n));
      if (a.notified) console.log(`Saved-search alerts: ${a.notified} of ${a.searches} searches had new jobs.`);
    }
  } catch (e) {
    console.error("Job import failed:", e);
  } finally {
    importing = false;
  }
}
// Resume matching: embed jobs that have no vector yet, a small batch at a time so requests stay fast
// on a small server. MATCHING=0 turns it off.
const matcher = new Matcher(db);
let embedding = false;
async function embedJobs() {
  if (embedding || process.env.MATCHING === "0") return;
  embedding = true;
  try {
    const t = Date.now();
    let total = 0;
    for (let n; (n = await matcher.fill({ batch: 4, max: 200, dutyCycle: 0.5 })); ) total += n;
    if (total) console.log(`Embedded ${total} jobs for matching in ${Math.round((Date.now() - t) / 1000)} s (${matcher.size} ready).`);
  } catch (e) {
    console.error("Job embedding failed:", e);
  } finally {
    embedding = false;
  }
}
setTimeout(() => refreshJobs().then(embedJobs), 5_000);
setInterval(() => refreshJobs().then(embedJobs), 60 * 60 * 1000).unref();

const port = Number(process.env.PORT ?? 4000);
const server = createServer(buildServer(db, { matcher, pubsub })).listen(port, () => {
  console.log(`JobGraph API on http://localhost:${port}/graphql (${process.env.DATABASE_URL ? "PostgreSQL" : "PGlite"})`);
});

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    server.close();
    server.closeAllConnections();
    db.close().finally(() => process.exit(0));
  });
}
