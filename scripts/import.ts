// Imports real jobs from the company boards in src/ingest/sources.ts into DATABASE_URL (or PGLITE_DIR).
import { openDb } from "../src/db.js";
import { importJobs } from "../src/ingest/run.js";
import { isTechRole } from "../src/ingest/normalize.js";

const db = await openDb();
const t = Date.now();
const r = await importJobs(db, { log: (m) => console.log(m), keep: isTechRole });
console.log(`\n${r.boards} boards, ${r.seen} jobs seen, ${r.inserted} new, ${r.updated} refreshed, ${r.closed} closed, ${r.pruned} removed in ${((Date.now() - t) / 1000).toFixed(1)}s`);
if (r.errors.length) console.log(`Errors:\n${r.errors.join("\n")}`);
await db.close();
